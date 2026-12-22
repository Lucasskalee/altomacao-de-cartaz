import test from 'node:test';
import assert from 'node:assert/strict';
import { createCanvas, GlobalFonts, Canvas as NapiCanvas, ImageData as NapiImageData } from '@napi-rs/canvas';
import { initializeCanvas, readPsd, writePsd, type Layer, type Psd } from 'ag-psd';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  renderTextLayerToBitmap,
  buildCompositeCanvasFromLayers,
  exportDerivedPsdDirect,
  executeScantechDirectExportJob,
  extractLayerAdjustmentsFromArtwork,
  extractArtworkPartBounds,
  extractArtworkPartTransforms,
  extractArtworkOriginalTexts,
  measureTextLayerInkBounds,
  collectOffPagePriceWarnings,
  type ScantechDirectExportIo,
} from '../src/features/scantech/directExport';
import {
  readSkaleeMetadataFromPsd,
  readSkaleeMetadataFromXmp,
  resolveLayerByPathId,
} from '../src/features/scantech/skaleePsdMetadata';
import {
  convertPsdFormatDirect,
  computeConversionPlan,
  mapBoxWithPlan,
} from '../src/features/scantech/formatConversion';
import { prepareExpositorDriverPsdDirect } from '../src/features/scantech/expositorDriverPrep';
import { resolveFontFamily, resolveFontWeight } from '../src/components/editor/importedRenderer';
import { serialize, deserialize } from '../src/features/cartazes/serialization';
import type { ImportedArtwork } from '../src/features/cartazes/types';
import type { ScantechExportJob } from '../src/features/scantech/types';
import './scantechPilotBattery.test';
import './scantechModeloPixels.test';
import './scantechCaixaPixels.test';

// ============================================================================
// Suíte de regressão com RENDERIZAÇÃO REAL DE PIXELS (canvas Skia).
//
// Motivação (diagnóstico 2026-12-08, ~/workspace/diagnostico-corte-camada-
// rotacionada.md): a suíte oficial roda com canvas simulado (fillText no-op,
// measureText = len*10) e compara fórmulas contra fórmulas — foi assim que o
// corte de 45% do dígito "8" rotacionado a 180° passou nos 207 testes. Aqui
// o canvas é real (@napi-rs/canvas), a fonte é a Zullia de produção
// (public/fonts) e as asserções são sobre PIXELS rasterizados: o bitmap
// gravado de cada camada precisa cobrir o glifo que a geometria editável
// (TySh) descreve, sem depender de recálculo manual no Photoshop.
//
// Rodar com: npm run test:pixels (scripts/test-pixels.mjs). NÃO faz parte do
// bundle da suíte oficial porque o módulo nativo não pode ser embutido.
// ============================================================================

const REPO = process.cwd();
const FIXTURE_DIR =
  process.env.SKALEE_PIXEL_FIXTURE_DIR ?? join(REPO, '..', 'user', 'files');
const FIXTURE_PSD = join(FIXTURE_DIR, 'achocolatado_em_p__3_cora__es_LATA_350g.psd');
const FIXTURE_SKCARTAZ = join(FIXTURE_DIR, 'achocolatado_em_p__3_cora__es_LATA_350g.skcartaz');
const EVIDENCE_DIR = process.env.SKALEE_PIXEL_EVIDENCE ?? join(REPO, '..', 'pixel-evidence');
const HAS_FIXTURE = existsSync(FIXTURE_PSD) && existsSync(FIXTURE_SKCARTAZ);

// ---- Ambiente de canvas real ------------------------------------------------
GlobalFonts.registerFromPath(join(REPO, 'public/fonts/Zullia.ttf'), 'Zullia');
GlobalFonts.registerFromPath(join(REPO, 'public/fonts/BrushHandNew.ttf'), 'Brush Hand New');
GlobalFonts.registerFromPath(join(REPO, 'public/fonts/ARIAL.TTF'), 'Arial');
GlobalFonts.registerFromPath(join(REPO, 'public/fonts/ARIALBD.TTF'), 'Arial');

const scratchCtx = createCanvas(1, 1).getContext('2d');
initializeCanvas(
  createCanvas as any,
  ((w: number, h: number) => scratchCtx.createImageData(w, h)) as any
);
Object.defineProperty(globalThis, 'document', {
  configurable: true,
  value: {
    createElement: (tag: string) => {
      if (tag !== 'canvas') throw new Error(`shim de testes só cria canvas (pedido: ${tag})`);
      return createCanvas(8, 8);
    },
  },
});
Object.defineProperty(globalThis, 'HTMLCanvasElement', { configurable: true, value: NapiCanvas });
if (NapiImageData) {
  Object.defineProperty(globalThis, 'ImageData', { configurable: true, value: NapiImageData });
}

// ---- Helpers de máscara/pixels ----------------------------------------------
type Mask = { data: Uint8ClampedArray; width: number; height: number };
type Box = { left: number; top: number; right: number; bottom: number };

function alphaMask(canvas: any): Mask {
  const ctx = canvas.getContext('2d');
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return { data: img.data as Uint8ClampedArray, width: canvas.width, height: canvas.height };
}

function alphaBBox(mask: Mask, threshold: number): (Box & { count: number }) | null {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity, count = 0;
  for (let y = 0; y < mask.height; y++) {
    for (let x = 0; x < mask.width; x++) {
      if (mask.data[(y * mask.width + x) * 4 + 3] > threshold) {
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
        count++;
      }
    }
  }
  return count === 0 ? null : { left, top, right: right + 1, bottom: bottom + 1, count };
}

/** Pixels do núcleo do glifo de referência que o bitmap gravado NÃO cobre. */
function countLostPixels(
  ref: Mask,
  bmp: Mask,
  bmpLeft: number,
  bmpTop: number,
  refThreshold = 200,
  bmpThreshold = 16
): { lost: number; total: number; lostBox: Box | null } {
  let lost = 0, total = 0;
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (let y = 0; y < ref.height; y++) {
    for (let x = 0; x < ref.width; x++) {
      if (ref.data[(y * ref.width + x) * 4 + 3] <= refThreshold) continue;
      total++;
      const lx = x - bmpLeft;
      const ly = y - bmpTop;
      const covered =
        lx >= 0 && ly >= 0 && lx < bmp.width && ly < bmp.height &&
        bmp.data[(ly * bmp.width + lx) * 4 + 3] > bmpThreshold;
      if (!covered) {
        lost++;
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
      }
    }
  }
  return { lost, total, lostBox: lost === 0 ? null : { left, top, right: right + 1, bottom: bottom + 1 } };
}

function saveEvidence(name: string, canvas: any, extra?: Record<string, unknown>): void {
  try {
    mkdirSync(EVIDENCE_DIR, { recursive: true });
    const buf = (canvas as any).toBuffer?.('image/png');
    if (buf) writeFileSync(join(EVIDENCE_DIR, name), buf);
    if (extra) {
      const jsonPath = join(EVIDENCE_DIR, 'pixel-summary.json');
      let all: Record<string, unknown> = {};
      if (existsSync(jsonPath)) {
        try { all = JSON.parse(readFileSync(jsonPath, 'utf8')); } catch { all = {}; }
      }
      all[name.replace(/\.png$/, '')] = extra;
      writeFileSync(jsonPath, JSON.stringify(all, null, 2));
    }
  } catch {
    // evidência é apoio ao relatório; nunca derruba o teste
  }
}

// ---- Renderização de referência (independente do cálculo de bounds) ---------
// Reproduz SOMENTE a semântica de desenho da produção (mesma fonte, mesma
// matriz, mesmo alinhamento/baseline de renderTextLayerToBitmap), mas num
// canvas do tamanho do documento inteiro — sem nenhuma caixa intermediária.
// É a "geometria TySh rasterizada": o que o Photoshop mostra após recalcular
// a camada, e o que o bitmap gravado precisa conter desde a abertura.
function drawTextLikeProduction(ctx: any, layer: Layer, text: string): void {
  const transform = layer.text?.transform;
  if (!Array.isArray(transform) || transform.length !== 6) return;
  const style = layer.text?.style ?? layer.text?.styleRuns?.[0]?.style;
  const hScale =
    typeof style?.horizontalScale === 'number' && style.horizontalScale > 0 ? style.horizontalScale : 1;
  const vScale =
    typeof style?.verticalScale === 'number' && style.verticalScale > 0 ? style.verticalScale : 1;
  const lines = text
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter((l, idx, arr) => l.length > 0 || arr.length === 1);
  const fontName = style?.font?.name ?? 'Zullia';
  const fontFamily = resolveFontFamily(fontName, '"Brush Hand New", Arial, Impact, sans-serif');
  const fontWeight = style?.fauxBold ? '700' : resolveFontWeight(fontName, '400');
  const fontStyle = style?.fauxItalic ? 'italic ' : '';
  const fontSize = typeof style?.fontSize === 'number' && style.fontSize > 0 ? style.fontSize : 50;
  const effLeading =
    style?.autoLeading === false && typeof style.leading === 'number' && style.leading > 0
      ? style.leading
      : fontSize * 1.1;
  const justification =
    layer.text?.paragraphStyle?.justification ?? layer.text?.paragraphStyleRuns?.[0]?.style?.justification;
  ctx.save();
  ctx.fillStyle = '#000000';
  const [a, b, c, d, tx, ty] = transform;
  ctx.setTransform(a * hScale, b * hScale, c * vScale, d * vScale, tx, ty);
  ctx.textAlign =
    justification === 'left' || justification === 'justify-left'
      ? 'left'
      : justification === 'right' || justification === 'justify-right'
        ? 'right'
        : 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.font = `${fontStyle}${fontWeight} ${fontSize}px ${fontFamily}`;
  lines.forEach((lineText, idx) => ctx.fillText(lineText, 0, idx * effLeading));
  ctx.restore();
}

function renderReference(docW: number, docH: number, layer: Layer, text: string): Mask {
  const canvas = createCanvas(docW, docH);
  drawTextLikeProduction(canvas.getContext('2d'), layer, text);
  return alphaMask(canvas);
}

function toArrayBuffer(buf: Buffer): ArrayBuffer {
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}

function writeAndReread(psd: Psd): Psd {
  const out: any = writePsd(psd, { invalidateTextLayers: true });
  const bytes = Buffer.isBuffer(out) ? out : Buffer.from(out as ArrayBuffer);
  return readPsd(toArrayBuffer(bytes), { throwForMissingFeatures: false });
}

function findLayer(psd: Psd, name: string): Layer {
  const layer = (psd.children ?? []).find(l => l.name === name);
  assert.ok(layer, `camada "${name}" deve existir no PSD`);
  return layer!;
}

/** Asserção central da suíte: o bitmap gravado cobre o glifo da geometria. */
function assertBitmapCoversGlyph(
  label: string,
  refMask: Mask,
  exportedLayer: Layer,
  evidenceName?: string
): { lost: number; total: number; refBox: Box; bmpBox: Box } {
  assert.ok(exportedLayer.canvas, `${label}: camada exportada deve ter canvas`);
  const bmpMask = alphaMask(exportedLayer.canvas);
  const refBox = alphaBBox(refMask, 32);
  assert.ok(refBox, `${label}: referência deve ter pixels`);
  const bmpLocal = alphaBBox(bmpMask, 32);
  assert.ok(bmpLocal, `${label}: bitmap exportado deve ter pixels`);
  const bmpBox: Box = {
    left: (exportedLayer.left ?? 0) + bmpLocal.left,
    top: (exportedLayer.top ?? 0) + bmpLocal.top,
    right: (exportedLayer.left ?? 0) + bmpLocal.right,
    bottom: (exportedLayer.top ?? 0) + bmpLocal.bottom,
  };
  const { lost, total, lostBox } = countLostPixels(refMask, bmpMask, exportedLayer.left ?? 0, exportedLayer.top ?? 0);
  if (evidenceName) {
    const refCanvas = createCanvas(refMask.width, refMask.height);
    const rctx = refCanvas.getContext('2d');
    const img = rctx.createImageData(refMask.width, refMask.height);
    img.data.set(refMask.data);
    rctx.putImageData(img, 0, 0);
    saveEvidence(`${evidenceName}-referencia.png`, refCanvas);
    saveEvidence(`${evidenceName}-bitmap.png`, exportedLayer.canvas, {
      refBox, bmpBox, lostPixels: lost, totalCorePixels: total, lostBox,
      layerBounds: { left: exportedLayer.left, top: exportedLayer.top, right: exportedLayer.right, bottom: exportedLayer.bottom },
    });
  }
  const TOL = 2; // tolerância de antialiasing, em px
  assert.ok(
    bmpBox.left <= refBox!.left + TOL && bmpBox.top <= refBox!.top + TOL &&
    bmpBox.right >= refBox!.right - TOL && bmpBox.bottom >= refBox!.bottom - TOL,
    `${label}: caixa de pixels do bitmap (${JSON.stringify(bmpBox)}) deve conter a caixa do glifo de referência (${JSON.stringify(refBox)})`
  );
  assert.equal(
    lost, 0,
    `${label}: ${lost} de ${total} pixels do núcleo do glifo fora do bitmap gravado (caixa perdida: ${JSON.stringify(lostBox)})`
  );
  return { lost, total, refBox: refBox!, bmpBox };
}

// ============================================================================
// P1/P2/P3 — Fixture real do Achocolatado (arquivos locais da loja)
// ============================================================================

test('P1. Fixture real: bitmap do "8" rotacionado a 180° cobre o glifo inteiro (reproduz o corte)', { skip: !HAS_FIXTURE }, () => {
  const psd = readPsd(toArrayBuffer(readFileSync(FIXTURE_PSD)), { throwForMissingFeatures: false });
  const layer = findLayer(psd, '8');
  // Geometria final gravada no PSD exportado pelo app (= o que o Photoshop
  // usa ao recalcular a camada). A rotação de 180° é intencional e a
  // referência nasce dela, sem normalizar nada.
  const refMask = renderReference(psd.width, psd.height, layer, '8');
  renderTextLayerToBitmap(layer, '8', psd.width, psd.height);
  const reloaded = writeAndReread(psd);
  const out = findLayer(reloaded, '8');
  const res = assertBitmapCoversGlyph('fixture "8" 180°', refMask, out, 'p1-achocolatado-8');
  console.log(`[P1] "8" 180°: perdidos=${res.lost}/${res.total} refBox=${JSON.stringify(res.refBox)} bmpBox=${JSON.stringify(res.bmpBox)}`);
});

test('P2. Fixture real (controle): bitmap dos centavos "95" sem rotação manual cobre o glifo', { skip: !HAS_FIXTURE }, () => {
  const psd = readPsd(toArrayBuffer(readFileSync(FIXTURE_PSD)), { throwForMissingFeatures: false });
  const layer = findLayer(psd, '95');
  const refMask = renderReference(psd.width, psd.height, layer, '95');
  renderTextLayerToBitmap(layer, '95', psd.width, psd.height);
  const reloaded = writeAndReread(psd);
  const out = findLayer(reloaded, '95');
  const res = assertBitmapCoversGlyph('fixture "95" controle', refMask, out, 'p2-achocolatado-95');
  console.log(`[P2] "95": perdidos=${res.lost}/${res.total} refBox=${JSON.stringify(res.refBox)} bmpBox=${JSON.stringify(res.bmpBox)}`);
});

test('P3. Fixture real: imagem composta (composite) mostra o "8" inteiro, sem depender de recálculo', { skip: !HAS_FIXTURE }, () => {
  const psd = readPsd(toArrayBuffer(readFileSync(FIXTURE_PSD)), { throwForMissingFeatures: false });
  const layer = findLayer(psd, '8');
  const refMask = renderReference(psd.width, psd.height, layer, '8');
  renderTextLayerToBitmap(layer, '8', psd.width, psd.height);
  const reloaded = writeAndReread(psd);
  const composite = buildCompositeCanvasFromLayers(reloaded);
  assert.ok(composite, 'composite deve ser reconstruído a partir das camadas');
  saveEvidence('p3-composite.png', composite);
  const comp = alphaMask(composite);
  // No composite o fundo é branco opaco: "tinta" = pixel não-branco. Para cada
  // pixel do núcleo do glifo, deve haver tinta nele ou a até 2px (sombra/AA).
  let lost = 0, total = 0;
  const isInk = (x: number, y: number): boolean => {
    if (x < 0 || y < 0 || x >= comp.width || y >= comp.height) return false;
    const i = (y * comp.width + x) * 4;
    return comp.data[i] < 235 || comp.data[i + 1] < 235 || comp.data[i + 2] < 235;
  };
  for (let y = 0; y < refMask.height; y++) {
    for (let x = 0; x < refMask.width; x++) {
      if (refMask.data[(y * refMask.width + x) * 4 + 3] <= 200) continue;
      total++;
      let ok = false;
      for (let dy = -2; dy <= 2 && !ok; dy++) {
        for (let dx = -2; dx <= 2 && !ok; dx++) {
          if (isInk(x + dx, y + dy)) ok = true;
        }
      }
      if (!ok) lost++;
    }
  }
  console.log(`[P3] composite: pixels do glifo sem tinta=${lost}/${total}`);
  assert.equal(lost, 0, `composite: ${lost} de ${total} pixels do glifo do "8" sem tinta (composite herdou o corte do bitmap)`);
});

// ============================================================================
// P4 — Matriz de transformações sintéticas sobre renderTextLayerToBitmap
// ============================================================================

type Mat3 = [number, number, number, number, number, number];
const IDENTITY: Mat3 = [1, 0, 0, 1, 0, 0];
function mul(m1: Mat3, m2: Mat3): Mat3 {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}
function rotateAbout(m: Mat3, deg: number, px: number, py: number): Mat3 {
  const rad = (deg * Math.PI) / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  const r: Mat3 = [cos, sin, -sin, cos, 0, 0];
  return mul(mul([1, 0, 0, 1, px, py], r), mul([1, 0, 0, 1, -px, -py], m));
}
function scaleAbout(m: Mat3, sx: number, sy: number, px: number, py: number): Mat3 {
  return mul(mul([1, 0, 0, 1, px, py], [sx, 0, 0, sy, 0, 0]), mul([1, 0, 0, 1, -px, -py], m));
}
function translate(m: Mat3, dx: number, dy: number): Mat3 {
  return [m[0], m[1], m[2], m[3], m[4] + dx, m[5] + dy];
}

function makeSynthLayer(opts: {
  text: string;
  transform: Mat3;
  font?: string;
  fontSize?: number;
  effects?: Layer['effects'];
}): Layer {
  return {
    name: `synth-${opts.text}`,
    left: 0, top: 0, right: 10, bottom: 10,
    text: {
      text: opts.text,
      transform: [...opts.transform],
      style: {
        font: { name: opts.font ?? 'Zullia' },
        fontSize: opts.fontSize ?? 50,
        fillColor: { r: 200, g: 60, b: 30 },
      },
      paragraphStyle: { justification: 'center' },
    },
    effects: opts.effects,
  } as unknown as Layer;
}

const DOC_W = 1179;
const DOC_H = 1770;
// Transform base de um inteiro de preço de loja (mesma ordem de grandeza do
// Achocolatado original): escala ~14,8 x 21,9 com shear 3,25.
const basePrice = (tx: number, ty: number): Mat3 => [14.8, 0.02, 3.25, 21.9, tx, ty];

function runSynthCase(label: string, layer: Layer, text: string): void {
  const refMask = renderReference(DOC_W, DOC_H, layer, text);
  renderTextLayerToBitmap(layer, text, DOC_W, DOC_H);
  assertBitmapCoversGlyph(label, refMask, layer);
}

test('P4. Matriz de transformações: rotações, escalas, deslocamentos, combinações e bordas', () => {
  const cases: Array<{ label: string; layer: Layer; text: string }> = [];
  for (const deg of [-45, -15, 0, 15, 45, 90, 180]) {
    const t = rotateAbout(basePrice(500, 900), deg, 500, 900);
    cases.push({ label: `rotação ${deg}°`, layer: makeSynthLayer({ text: '8', transform: t }), text: '8' });
  }
  for (const s of [0.5, 1.5, 2]) {
    const t = scaleAbout(basePrice(500, 900), s, s, 500, 900);
    cases.push({ label: `escala ${s}x`, layer: makeSynthLayer({ text: '8', transform: t }), text: '8' });
  }
  cases.push({ label: 'escala só X 1,66x', layer: makeSynthLayer({ text: '8', transform: scaleAbout(basePrice(500, 900), 1.66, 1, 500, 900) }), text: '8' });
  cases.push({ label: 'escala só Y 0,6x', layer: makeSynthLayer({ text: '8', transform: scaleAbout(basePrice(500, 900), 1, 0.6, 500, 900) }), text: '8' });
  cases.push({ label: 'deslocamento +180/−120', layer: makeSynthLayer({ text: '8', transform: translate(basePrice(500, 900), 180, -120) }), text: '8' });
  cases.push({ label: 'rotação 45° + escala 1,5x + deslocamento', layer: makeSynthLayer({ text: '8', transform: translate(scaleAbout(rotateAbout(basePrice(500, 900), 45, 500, 900), 1.5, 1.5, 500, 900), 120, -80) }), text: '8' });
  cases.push({ label: 'rotação −45° + escala só X 2x', layer: makeSynthLayer({ text: '95', transform: scaleAbout(rotateAbout(basePrice(600, 900), -45, 600, 900), 2, 1, 600, 900) }), text: '95' });
  // Bordas: parte do glifo fora da página é corte INTENCIONAL de página; o
  // que está dentro da página precisa estar coberto.
  cases.push({ label: 'borda esquerda, rotação 45°', layer: makeSynthLayer({ text: '8', transform: rotateAbout(basePrice(70, 900), 45, 70, 900) }), text: '8' });
  cases.push({ label: 'borda superior, rotação −45°', layer: makeSynthLayer({ text: '8', transform: rotateAbout(basePrice(500, 80), -45, 500, 80) }), text: '8' });
  cases.push({ label: 'borda direita, rotação 15°', layer: makeSynthLayer({ text: '8', transform: rotateAbout(basePrice(1110, 900), 15, 1110, 900) }), text: '8' });
  cases.push({ label: 'borda inferior, rotação 180°', layer: makeSynthLayer({ text: '8', transform: rotateAbout(basePrice(500, 1690), 180, 500, 1690) }), text: '8' });
  // Outras camadas de texto editáveis
  cases.push({ label: 'vírgula rotacionada 180°', layer: makeSynthLayer({ text: ',', transform: rotateAbout([10.9, 0, 0, 12.4, 605, 1530] as Mat3, 180, 605, 1530) }), text: ',' });
  cases.push({ label: 'unidade 350G com shear + rotação −15°', layer: makeSynthLayer({ text: '350G', font: 'BrushHandNew', transform: rotateAbout([2.46, 0, 0.57, 4.58, 865, 1601] as Mat3, -15, 865, 1601) }), text: '350G' });
  cases.push({ label: 'título multilinha rotação 30°', layer: makeSynthLayer({ text: 'CAIXA COM\n12 UND', font: 'ArialMT', transform: rotateAbout([0.75, 0, 0, 1.68, 300, 600] as Mat3, 30, 300, 600) }), text: 'CAIXA COM\n12 UND' });
  cases.push({ label: 'título longo rotação 90°', layer: makeSynthLayer({ text: 'ACHOCOLATADO', font: 'ArialMT', transform: rotateAbout([1.61, 0, 0, 4.38, 587, 585] as Mat3, 90, 587, 585) }), text: 'ACHOCOLATADO' });

  for (const c of cases) {
    runSynthCase(`P4 ${c.label}`, c.layer, c.text);
    console.log(`[P4] ${c.label}: OK bounds=${c.layer.left},${c.layer.top} → ${c.layer.right},${c.layer.bottom}`);
  }

  // Caso com sombra: o bitmap em si não desenha a sombra (quem aplica é o
  // composite/Photoshop), mas os BOUNDS gravados precisam comportar o glifo
  // deslocado pela sombra + blur — é a margem de efeitos da correção.
  const shadowLayer = makeSynthLayer({
    text: '8',
    transform: rotateAbout(basePrice(500, 900), 180, 500, 900),
    effects: {
      dropShadow: [{ enabled: true, angle: 120, distance: { value: 15, units: 'Pixels' } as any, size: { value: 2, units: 'Pixels' } as any, color: { r: 0, g: 0, b: 0 } }],
    } as Layer['effects'],
  });
  const refMask = renderReference(DOC_W, DOC_H, shadowLayer, '8');
  renderTextLayerToBitmap(shadowLayer, '8', DOC_W, DOC_H);
  const refBox = alphaBBox(refMask, 32)!;
  // Sombra do composite: dx = −cos(120°)·15 = +7,5; dy = sin(120°)·15 = +13; blur 2.
  // A exigência é glifo+sombra DENTRO da página: o que cai fora do documento
  // é corte intencional de página e os bounds são limitados a ele.
  const need = {
    left: Math.max(0, refBox.left + 7 - 2),
    top: Math.max(0, refBox.top + 13 - 2),
    right: Math.min(DOC_W, refBox.right + 8 + 2),
    bottom: Math.min(DOC_H, refBox.bottom + 13 + 2),
  };
  assert.ok(
    (shadowLayer.left ?? 0) <= need.left && (shadowLayer.top ?? 0) <= need.top &&
    (shadowLayer.right ?? 0) >= need.right && (shadowLayer.bottom ?? 0) >= need.bottom,
    `P4 sombra: bounds gravados (${shadowLayer.left},${shadowLayer.top} → ${shadowLayer.right},${shadowLayer.bottom}) devem comportar glifo+sombra (${JSON.stringify(need)})`
  );
  assertBitmapCoversGlyph('P4 sombra (pixels do glifo)', refMask, shadowLayer);
});

// ============================================================================
// P5/P6 — Ponta a ponta: exportação individual x lote sobre PSD sintético
// ============================================================================

const SYNTH_W = 886;
const SYNTH_H = 1240;
const cmykRed = { c: 34, m: 216, y: 252, k: 8 };

function buildSyntheticPsdBuffer(): ArrayBuffer {
  const blank = (w: number, h: number) => createCanvas(Math.max(1, w), Math.max(1, h));
  const textLayer = (name: string, text: string, transform: Mat3, bounds: Box, font = 'Zullia') => ({
    name,
    left: bounds.left, top: bounds.top, right: bounds.right, bottom: bounds.bottom,
    canvas: blank(bounds.right - bounds.left, bounds.bottom - bounds.top),
    text: { text, transform: [...transform], style: { font: { name: font }, fontSize: 50, fillColor: cmykRed } },
  });
  const psd: any = {
    width: SYNTH_W, height: SYNTH_H, channels: 3, bitsPerChannel: 8, colorMode: 3,
    children: [
      textLayer('4', '4', [7.35, 0.04, 2.53, 8.65, 346.25, 994.98], { left: 0, top: 509, right: 696, bottom: 759 }),
      textLayer('99', '99', [4.86, -0.04, 1.05, 4.42, 598.9, 829.82], { left: 159, top: 511, right: 886, bottom: 971 }),
      textLayer(',', ',', [0.8, 0, 0, 1.2, 540, 1150], { left: 500, top: 1100, right: 620, bottom: 1240 }),
      textLayer('TRAÇO', '-', [1, 0, 0, 1, 560, 1120], { left: 520, top: 1100, right: 700, bottom: 1140 }),
      textLayer('350G', '350G', [2.46, 0, 0.57, 4.58, 700, 1150], { left: 620, top: 1050, right: 880, bottom: 1240 }, 'BrushHandNew'),
    ],
  };
  const out: any = writePsd(psd);
  return toArrayBuffer(Buffer.isBuffer(out) ? out : Buffer.from(out as ArrayBuffer));
}

function syntheticArtwork(): ImportedArtwork {
  const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  return {
    kind: 'imported-psd',
    compatibility: 'ready',
    source: { fileName: 'sintetico.psd', sha256: 'b'.repeat(64), sourcePath: null },
    canvas: { width: SYNTH_W, height: SYNTH_H, resolutionPpi: 300, fit: 'contain' },
    staticBackground: pixel,
    originalPreview: pixel,
    priceParts: [
      // Inteiro com a rotação intencional de 180° (o caso do Lucas).
      { role: 'whole', layerId: '0', bounds: { left: 0, top: 509, right: 696, bottom: 759 }, fontSize: 50, fontFamily: 'Zullia', originalText: '4', color: '#e97858', transform: [7.35, 0.04, 2.53, 8.65, 346.25, 994.98], adjustments: { rotation: 180 } },
      // Grupo do Lucas (centavos + vírgula + traço + unidade): mesmo dx/dy
      // aplicado a várias camadas selecionadas juntas.
      { role: 'fraction', layerId: '1', bounds: { left: 159, top: 511, right: 886, bottom: 971 }, fontSize: 50, fontFamily: 'Zullia', originalText: '99', color: '#e97858', transform: [4.86, -0.04, 1.05, 4.42, 598.9, 829.82], adjustments: { dx: 40, dy: -25 } },
      { role: 'decimal', layerId: '2', bounds: { left: 500, top: 1100, right: 620, bottom: 1240 }, fontSize: 50, fontFamily: 'Zullia', originalText: ',', color: '#e97858', transform: [0.8, 0, 0, 1.2, 540, 1150], adjustments: { dx: 40, dy: -25 } },
      { role: 'fractionRule', layerId: '3', bounds: { left: 520, top: 1100, right: 700, bottom: 1140 }, fontSize: 50, fontFamily: 'Zullia', originalText: '-', color: '#e97858', transform: [1, 0, 0, 1, 560, 1120], adjustments: { dx: 40, dy: -25 } },
    ],
    templateParts: [
      { role: 'packaging', layerId: '4', bounds: { left: 620, top: 1050, right: 880, bottom: 1240 }, fontSize: 50, fontFamily: 'BrushHandNew', originalText: '350G', color: '#e97858', transform: [2.46, 0, 0.57, 4.58, 700, 1150], adjustments: { dx: 40, dy: -25 } },
    ],
    layers: [],
    warnings: [],
  } as unknown as ImportedArtwork;
}

async function exportIndividual(buf: ArrayBuffer, adjustments: Record<string, unknown>): Promise<Psd> {
  const res = await exportDerivedPsdDirect({
    sourcePsdBuffer: buf.slice(0),
    outputPsdPath: 'C:/fake/pixel-individual.psd',
    allowSamePath: true,
    title: '',
    whole: '8',
    fraction: '95',
    roles: { wholeLayerId: '0', fractionLayerId: '1', decimalLayerId: '2', packagingLayerId: '4' },
    layerAdjustments: adjustments as any,
  });
  assert.equal(res.ok, true, res.ok ? '' : res.error);
  return readPsd(toArrayBuffer(Buffer.from(res.bytes!)), { throwForMissingFeatures: false });
}

async function exportBatch(buf: ArrayBuffer, adjustments: Record<string, unknown>): Promise<Psd> {
  let captured: Uint8Array | null = null;
  const io: ScantechDirectExportIo = {
    readSourcePsd: async () => buf.slice(0),
    writeOutputPsd: async (_out, _src, bytes) => {
      captured = bytes;
      return { fileSize: bytes.length };
    },
  };
  const job = {
    itemId: 'pixel-1', f7: '12345', description: 'SINTÉTICO',
    sourcePsdPath: 'C:/fake/sintetico.psd', outputPsdPath: 'C:/fake/pixel-lote.psd',
    wholeLayerId: '0', fractionLayerId: '1', decimalLayerId: '2', fractionRuleLayerId: '3',
    wholeValue: '8', fractionValue: '95', validityText: null,
    rotateDeltaDeg: 0, skewDeltaDeg: 0, horizontalScale: 1, normalizedTransform: null,
    allowSamePath: true,
    layerAdjustments: adjustments,
  } as unknown as ScantechExportJob;
  const res = await executeScantechDirectExportJob(job, io);
  assert.equal(res.ok, true, res.error ?? '');
  assert.ok(captured, 'lote deve gravar os bytes do PSD');
  return readPsd(toArrayBuffer(Buffer.from(captured!)), { throwForMissingFeatures: false });
}

function layerByIndex(psd: Psd, idx: number): Layer {
  const layer = (psd.children ?? [])[idx];
  assert.ok(layer, `camada índice ${idx} deve existir`);
  return layer!;
}

function assertTransformClose(label: string, a: number[], b: number[]): void {
  for (let i = 0; i < 4; i++) {
    const tol = Math.max(0.35, Math.abs(b[i]) * 0.02);
    assert.ok(Math.abs(a[i] - b[i]) <= tol, `${label}: componente [${i}] individual=${a[i].toFixed(3)} lote=${b[i].toFixed(3)}`);
  }
  assert.ok(Math.abs(a[4] - b[4]) <= 3 && Math.abs(a[5] - b[5]) <= 3, `${label}: âncora individual=(${a[4].toFixed(1)},${a[5].toFixed(1)}) lote=(${b[4].toFixed(1)},${b[5].toFixed(1)})`);
}

test('P5. Ponta a ponta individual: inteiro rotacionado a 180° sai com bitmap íntegro e geometria preservada', async () => {
  const buf = buildSyntheticPsdBuffer();
  const adjustments = extractLayerAdjustmentsFromArtwork(syntheticArtwork());
  assert.equal(adjustments['0']?.rotation, 180);
  const out = await exportIndividual(buf, adjustments);
  const whole = layerByIndex(out, 0);
  const t = whole.text!.transform!;
  assert.ok(t[0] < 0 && t[3] < 0, `rotação de 180° deve ser preservada na geometria (a=${t[0].toFixed(2)}, d=${t[3].toFixed(2)}) — não pode ser normalizada`);
  assert.ok(t[0] * t[3] - t[1] * t[2] > 0, 'determinante positivo: rotação pura, sem espelhamento');
  const refMask = renderReference(SYNTH_W, SYNTH_H, whole, '8');
  const res = assertBitmapCoversGlyph('P5 inteiro 180° (individual)', refMask, whole, 'p5-individual-8');
  console.log(`[P5] perdidos=${res.lost}/${res.total}`);
});

test('P6. Lote preserva os ajustes manuais exatamente uma vez e bate com a exportação individual', async () => {
  const buf = buildSyntheticPsdBuffer();
  const adjustments = extractLayerAdjustmentsFromArtwork(syntheticArtwork());
  const individual = await exportIndividual(buf, adjustments);
  const batch = await exportBatch(buf, adjustments);

  // Inteiro: mesma geometria final nos dois caminhos (se o lote aplicasse a
  // rotação duas vezes, voltaria a 0°; se ignorasse, ficaria sem rotação).
  const wholeInd = layerByIndex(individual, 0).text!.transform!;
  const wholeBatch = layerByIndex(batch, 0).text!.transform!;
  assert.ok(wholeBatch[0] < 0 && wholeBatch[3] < 0, 'lote: rotação de 180° do inteiro preservada');
  assertTransformClose('inteiro individual x lote', wholeInd, wholeBatch);

  // Grupo (centavos, vírgula, traço, unidade): mesmo estado final nos dois
  // caminhos — dx/dy aplicados uma única vez.
  for (const idx of [1, 2, 3, 4]) {
    const ti = layerByIndex(individual, idx).text!.transform!;
    const tb = layerByIndex(batch, idx).text!.transform!;
    assertTransformClose(`camada ${idx} individual x lote`, ti, tb);
  }
  // E o deslocamento do grupo é exatamente (+40, −25) sobre a âncora original.
  const fracBatch = layerByIndex(batch, 1).text!.transform!;
  assert.ok(Math.abs(fracBatch[4] - (598.9 + 40)) <= 3, `centavos no lote: âncora x=${fracBatch[4].toFixed(1)} esperada ≈ 638,9`);
  assert.ok(Math.abs(fracBatch[5] - (829.82 - 25)) <= 3, `centavos no lote: âncora y=${fracBatch[5].toFixed(1)} esperada ≈ 804,8`);

  // Pixels do inteiro no lote: bitmap íntegro como no individual.
  const wholeBatchLayer = layerByIndex(batch, 0);
  const refMask = renderReference(SYNTH_W, SYNTH_H, wholeBatchLayer, '8');
  const res = assertBitmapCoversGlyph('P6 inteiro 180° (lote)', refMask, wholeBatchLayer, 'p6-lote-8');
  console.log(`[P6] perdidos=${res.lost}/${res.total}`);
});

// ============================================================================
// P7 — Persistência: salvar (.skcartaz) → reabrir → ajustes idênticos
// ============================================================================

test('P7. Persistência: ajustes do .skcartaz real sobrevivem a salvar/reabrir e à extração', { skip: !HAS_FIXTURE }, () => {
  const raw = readFileSync(FIXTURE_SKCARTAZ, 'utf8');
  const doc = deserialize(raw);
  assert.equal(doc.layout.template, 'imported-psd');
  if (doc.layout.template !== 'imported-psd') throw new Error('template PSD esperado');
  const before = extractLayerAdjustmentsFromArtwork(doc.layout.artwork);
  const whole = before['11'];
  assert.ok(whole, 'ajuste do inteiro (camada 11) deve ser extraído');
  assert.equal(whole!.rotation, 180, 'rotação intencional de 180° preservada na extração');
  assert.equal(whole!.scaleX, 1.66);
  assert.equal(whole!.dx, -173);
  assert.equal(whole!.dy, -12);
  // Grupo editado junto (centavos 9, vírgula 8, unidade 5): mesmo dy/scaleX.
  for (const id of ['9', '8', '5']) {
    assert.ok(before[id], `ajuste da camada ${id} (grupo) deve existir`);
    assert.equal(before[id]!.dy, -12, `camada ${id}: dy do grupo preservado`);
  }
  // Salvar de novo e reabrir: extração idêntica.
  const reopened = deserialize(serialize(doc));
  if (reopened.layout.template !== 'imported-psd') throw new Error('template PSD esperado após reabrir');
  const after = extractLayerAdjustmentsFromArtwork(reopened.layout.artwork);
  assert.deepEqual(after, before, 'salvar → reabrir deve preservar todos os ajustes manuais');
  console.log(`[P7] ajustes extraídos: ${Object.keys(before).join(', ')}`);
});

// ============================================================================
// P8 — Rodapé de vencimento substitui o "OFERTA VÁLIDA ATÉ" (PSD real Guaraná)
// Decisão do Lucas (2026-12-09): em cartazes de oferta importados, o texto
// solto "OFERTA VÁLIDA ATÉ <data>" some e entra o rodapé (faixa branca +
// linha + "VENCIMENTO <data>", SEM avisos). O Guaraná lata 350ML é o caso
// das duplicadas empilhadas: visível "13 / 12", oculta "14/09" — vale a
// visível. As asserções são diferenciais: mesma região medida no composite
// ORIGINAL (com o texto solto) e na prévia nova (com o rodapé).
// ============================================================================

const GUARANA_PSD = join(FIXTURE_DIR, 'REFRIGERANTE_GUARAN__ANTARCTICA_LATA_350ML.psd');
const HAS_GUARANA = existsSync(GUARANA_PSD);

test('P8. Guaraná real: rodapé de vencimento renderizado, texto solto ausente, duplicada usa a visível', { skip: !HAS_GUARANA }, async () => {
  const { analyzePsd, buildArtwork } = await import('../src/features/psd/importer');
  const { drawImported, resolveOfertaValidityFooterDate } = await import(
    '../src/components/editor/importedRenderer'
  );
  const { Image: NapiImage } = await import('@napi-rs/canvas');
  const imageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'Image');
  Object.defineProperty(globalThis, 'Image', { configurable: true, value: NapiImage });

  try {
    const raw = readFileSync(GUARANA_PSD);
    const buffer = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;

    // Controle: composite do PSD original, com o texto solto visível.
    const sourcePsd = readPsd(buffer, { useImageData: true, throwForMissingFeatures: false }) as Psd;
    const sourceComposite = buildCompositeCanvasFromLayers(sourcePsd) as any;
    assert.ok(sourceComposite, 'composite do PSD original deve ser reconstruído');

    // Importação pelo caminho real do app.
    const analysis = await analyzePsd(buffer, 'REFRIGERANTE_GUARAN__ANTARCTICA_LATA_350ML.psd');
    const artwork = buildArtwork(analysis, analysis.suggested);
    assert.notEqual(artwork.posterModel, 'vencimento');
    const validityPart = artwork.priceParts.find(p => p.role === 'validity');
    assert.ok(validityPart, 'camada de validade deve ser mapeada pelo importador');
    assert.equal(
      validityPart!.originalText,
      'OFERTA VÁLIDA ATÉ 13 / 12',
      'a camada mapeada é a VISÍVEL (13/12), não a duplicada oculta (14/09)'
    );
    assert.equal(resolveOfertaValidityFooterDate(artwork, undefined), '13/12');

    // Prévia real (canvas Skia) no tamanho nativo do PSD.
    const preview = createCanvas(1179, 1770) as any;
    await drawImported(preview, artwork, '2,99', 1179, 1770, undefined, undefined);
    saveEvidence('p8-guarana-rodape-vencimento', preview, { guara: 'preview' });
    saveEvidence('p8-guarana-original-controle', sourceComposite, { guara: 'source' });

    const darkFraction = (canvas: any, x0: number, y0: number, x1: number, y1: number) => {
      const img = canvas.getContext('2d').getImageData(x0, y0, x1 - x0, y1 - y0);
      let dark = 0;
      for (let i = 0; i < img.data.length; i += 4) {
        if (img.data[i] < 60 && img.data[i + 1] < 60 && img.data[i + 2] < 60) dark++;
      }
      return dark / (img.width * img.height);
    };
    const whiteFraction = (canvas: any, x0: number, y0: number, x1: number, y1: number) => {
      const img = canvas.getContext('2d').getImageData(x0, y0, x1 - x0, y1 - y0);
      let white = 0;
      for (let i = 0; i < img.data.length; i += 4) {
        if (img.data[i] > 245 && img.data[i + 1] > 245 && img.data[i + 2] > 245) white++;
      }
      return white / (img.width * img.height);
    };

    // 1. Linha divisória do rodapé: faixa preta sólida em y≈1572 (0,888×1770).
    const lineDark = darkFraction(preview, 200, 1572, 900, 1585);
    assert.ok(lineDark > 0.9, `linha divisória deve ser sólida (escuros=${(lineDark * 100).toFixed(1)}%)`);

    // 2. Título do rodapé presente à esquerda ("VENCIMENTO 13/12", baseline 1632).
    const headingDark = darkFraction(preview, 77, 1588, 480, 1645);
    assert.ok(headingDark > 0.05, `título do rodapé deve ter tinta (escuros=${(headingDark * 100).toFixed(1)}%)`);

    // 3. Texto solto ausente: na metade direita da caixa do texto original
    // (116..1051 × 1616..1689), o original tem glifos de "ATÉ 13 / 12" e a
    // prévia nova tem só a faixa branca.
    const looseRegionSource = darkFraction(sourceComposite, 700, 1620, 1000, 1680);
    const looseRegionPreview = darkFraction(preview, 700, 1620, 1000, 1680);
    assert.ok(
      looseRegionSource > 0.02,
      `controle: o PSD original TEM texto solto na região (escuros=${(looseRegionSource * 100).toFixed(1)}%)`
    );
    assert.ok(
      looseRegionPreview < 0.01,
      `prévia nova NÃO pode ter o texto solto na região (escuros=${(looseRegionPreview * 100).toFixed(2)}%)`
    );

    // 4. Faixa branca cobre o canto inferior direito (fundo da arte era colorido).
    const bandWhite = whiteFraction(preview, 950, 1700, 1100, 1760);
    assert.ok(bandWhite > 0.99, `faixa branca do rodapé deve cobrir a base (brancos=${(bandWhite * 100).toFixed(1)}%)`);

    console.log(
      `[P8] linha=${(lineDark * 100).toFixed(1)}% título=${(headingDark * 100).toFixed(1)}% ` +
        `solto fonte=${(looseRegionSource * 100).toFixed(1)}% solto prévia=${(looseRegionPreview * 100).toFixed(2)}% faixa=${(bandWhite * 100).toFixed(1)}%`
    );
  } finally {
    if (imageDescriptor) Object.defineProperty(globalThis, 'Image', imageDescriptor);
    else delete (globalThis as any).Image;
  }
});

// ============================================================================
// P9/P10/P11 — Correção do corte em caixa/destaque (2026-12-09)
// Diagnóstico: ~/workspace/diagnostico-corte-caixa-destaque.md. A causa raiz
// não era o bitmap (0,00% de perda) e sim a reaplicação NÃO idempotente dos
// ajustes + layouts de grupo calculados de bounds pós-render: salvar duas
// vezes desfazia a rotação de 180° do inteiro, alargava-o 1,66× e jogava
// 71,45% do glifo para fora da página; o espelho prévia×PSD quebrava no
// caixa (base +61px, faixa 87px mais estreita) e no destaque (inteiro
// 430–810px acima da prévia). P9 prova a idempotência, P10 o espelho e
// P11 o scaleX da vírgula no caixa.
// ============================================================================

function findLayerDeep(psd: Psd, name: string): Layer {
  const walk = (layers?: Layer[]): Layer | undefined => {
    for (const l of layers ?? []) {
      if (l.name === name) return l;
      const found = walk(l.children);
      if (found) return found;
    }
    return undefined;
  };
  const layer = walk(psd.children);
  assert.ok(layer, `camada "${name}" deve existir no PSD`);
  return layer!;
}

/** Caixa de tinta do bitmap gravado da camada (canvas + posição no documento). */
function layerInkBox(layer: Layer): (Box & { count: number }) | null {
  if (!layer.canvas) return null;
  const local = alphaBBox(alphaMask(layer.canvas), 32);
  if (!local) return null;
  return {
    left: (layer.left ?? 0) + local.left,
    top: (layer.top ?? 0) + local.top,
    right: (layer.left ?? 0) + local.right,
    bottom: (layer.top ?? 0) + local.bottom,
    count: local.count,
  };
}

/** Caixa do glifo a partir da geometria TySh final (rasterização independente). */
function layerGlyphBox(psd: Psd, layer: Layer): (Box & { count: number }) | null {
  const text = (layer.text?.text ?? '').trim();
  if (!text) return null;
  return alphaBBox(renderReference(psd.width, psd.height, layer, text), 32);
}

function knotExtremes(layer: Layer): Box | null {
  const paths = layer.vectorMask?.paths;
  if (!paths?.length) return null;
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const path of paths) {
    for (const knot of path.knots ?? []) {
      const pts = knot.points ?? [];
      for (let i = 0; i < pts.length; i += 2) {
        if (Number.isFinite(pts[i]) && Number.isFinite(pts[i + 1])) {
          left = Math.min(left, pts[i]);
          right = Math.max(right, pts[i]);
          top = Math.min(top, pts[i + 1]);
          bottom = Math.max(bottom, pts[i + 1]);
        }
      }
    }
  }
  return Number.isFinite(left) ? { left, top, right, bottom } : null;
}

function assertBoxClose(label: string, a: Box, b: Box, tol: number): void {
  for (const edge of ['left', 'top', 'right', 'bottom'] as const) {
    assert.ok(
      Math.abs(a[edge] - b[edge]) <= tol,
      `${label}: borda ${edge} difere ${(a[edge] - b[edge]).toFixed(1)}px (a=${JSON.stringify(a)} b=${JSON.stringify(b)} tol=${tol})`
    );
  }
}

function fixtureArtworkAndSource(): { artwork: ImportedArtwork; source: ArrayBuffer } {
  const doc = deserialize(readFileSync(FIXTURE_SKCARTAZ, 'utf8'));
  if (doc.layout.template !== 'imported-psd') throw new Error('template PSD esperado');
  const raw = readFileSync(FIXTURE_PSD);
  return {
    artwork: doc.layout.artwork as ImportedArtwork,
    source: raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer,
  };
}

function fixtureCaixaPayload(sourcePsdBuffer: ArrayBuffer, artwork: ImportedArtwork, outputPsdPath: string) {
  return {
    sourcePsdBuffer,
    outputPsdPath,
    title: '3 CORAÇÕES',
    complement: 'LATA',
    category: 'ACHOCOLATADO EM PÓ',
    packaging: '350G',
    whole: '8',
    fraction: '95',
    hasBoxPrice: true,
    boxQuantity: 12,
    boxUnitLabel: 'UND.',
    boxWhole: '107',
    boxFraction: '40',
    boxPackageType: 'caixa' as const,
    posterModel: 'caixa',
    layerAdjustments: extractLayerAdjustmentsFromArtwork(artwork),
    artworkBounds: extractArtworkPartBounds(artwork),
    artworkTransforms: extractArtworkPartTransforms(artwork),
    artworkOriginalTexts: extractArtworkOriginalTexts(artwork),
    roles: {
      wholeLayerId: '11',
      fractionLayerId: '9',
      decimalLayerId: '8',
      fractionRuleLayerId: '7',
      categoryLayerId: '2',
      titleLayerId: '12',
      complementLayerId: '4',
      packagingLayerId: '5',
    },
  };
}

async function exportFixtureCaixa(source: ArrayBuffer, artwork: ImportedArtwork, out: string) {
  const res = await exportDerivedPsdDirect(fixtureCaixaPayload(source.slice(0), artwork, out) as any);
  assert.equal(res.ok, true, res.ok ? '' : res.error);
  return res.bytes!;
}

test('P9. Idempotência: exportar 2× seguidas (caixa, fixture real) = mesma geometria e mesmos pixels', { skip: !HAS_FIXTURE }, async () => {
  const { artwork, source } = fixtureArtworkAndSource();
  const e1 = await exportFixtureCaixa(source, artwork, 'C:/fake/p9-e1.psd');
  const e2 = await exportFixtureCaixa(toArrayBuffer(Buffer.from(e1)), artwork, 'C:/fake/p9-e2.psd');
  const e3 = await exportFixtureCaixa(toArrayBuffer(Buffer.from(e2)), artwork, 'C:/fake/p9-e3.psd');
  const psd1 = readPsd(toArrayBuffer(Buffer.from(e1)), { throwForMissingFeatures: false });
  const psd2 = readPsd(toArrayBuffer(Buffer.from(e2)), { throwForMissingFeatures: false });
  const psd3 = readPsd(toArrayBuffer(Buffer.from(e3)), { throwForMissingFeatures: false });

  const textLayers = ['8', '95', ', ', '350G', '46', '68', ',  cópia 3', 'CAIXA COM ', '12 UND. '];
  for (const name of textLayers) {
    const l1 = findLayerDeep(psd1, name);
    const l2 = findLayerDeep(psd2, name);
    const l3 = findLayerDeep(psd3, name);
    const t1 = l1.text!.transform!;
    const t2 = l2.text!.transform!;
    const t3 = l3.text!.transform!;
    for (let i = 0; i < 6; i++) {
      const tol = i < 4 ? 0.6 : 2;
      assert.ok(
        Math.abs(t1[i] - t2[i]) <= tol && Math.abs(t2[i] - t3[i]) <= tol,
        `P9 "${name}": transform deve ser idêntico entre exportações (componente ${i}: E1=${t1[i].toFixed(2)} E2=${t2[i].toFixed(2)} E3=${t3[i].toFixed(2)})`
      );
    }
    const ink1 = layerInkBox(l1);
    const ink2 = layerInkBox(l2);
    assert.ok(ink1 && ink2, `P9 "${name}": bitmaps devem existir`);
    assertBoxClose(`P9 "${name}" tinta E1×E2`, ink1!, ink2!, 2);
  }

  // Rotação de 180° do inteiro preservada em TODAS as exportações.
  const wholeT = findLayerDeep(psd2, '8').text!.transform!;
  assert.ok(wholeT[0] < 0 && wholeT[3] < 0, `P9: rotação de 180° preservada em E2 (a=${wholeT[0].toFixed(2)}, d=${wholeT[3].toFixed(2)})`);

  // Régua dos centavos (forma vetorial): os knots — a geometria real da
  // forma — ficam estáveis (os bounds gravados de formas são derivados do
  // canvas herdado pelo ag-psd, comportamento pré-existente).
  const rule1 = knotExtremes(findLayerDeep(psd1, 'Rectangle 3'));
  const rule2 = knotExtremes(findLayerDeep(psd2, 'Rectangle 3'));
  assert.ok(rule1 && rule2, 'P9: régua deve ter knots');
  assertBoxClose('P9 régua knots E1×E2', rule1!, rule2!, 4);

  // Pixels finais: composites de E1 e E2 praticamente idênticos.
  const comp1 = buildCompositeCanvasFromLayers(psd1) as any;
  const comp2 = buildCompositeCanvasFromLayers(psd2) as any;
  assert.ok(comp1 && comp2, 'P9: composites devem ser reconstruídos');
  const m1 = alphaMask(comp1);
  const m2 = alphaMask(comp2);
  let diff = 0;
  const totalPx = m1.width * m1.height;
  for (let i = 0; i < m1.data.length; i += 4) {
    if (
      Math.abs(m1.data[i] - m2.data[i]) > 24 ||
      Math.abs(m1.data[i + 1] - m2.data[i + 1]) > 24 ||
      Math.abs(m1.data[i + 2] - m2.data[i + 2]) > 24
    ) {
      diff++;
    }
  }
  const diffPct = (diff / totalPx) * 100;
  console.log(`[P9] composite E1×E2: pixels diferentes=${diff}/${totalPx} (${diffPct.toFixed(3)}%)`);
  assert.ok(diffPct <= 1, `P9: composite E1×E2 deve ser quase idêntico (${diffPct.toFixed(3)}% diferentes)`);

  // E o inteiro rotacionado continua ÍNTEGRO em E1 (bitmap cobre o glifo
  // dentro da página; o que passa da borda é o ajuste manual do usuário).
  const whole1 = findLayerDeep(psd1, '8');
  const refMask = renderReference(psd1.width, psd1.height, whole1, '8');
  const res = assertBitmapCoversGlyph('P9 inteiro 180° em E1', refMask, whole1, 'p9-e1-8');
  console.log(`[P9] "8" E1: perdidos=${res.lost}/${res.total}`);
});

// ---- P10: espelho prévia × PSD ---------------------------------------------

/** Componentes conexos de pixels "magenta" (cor sentinela das partes de preço). */
function magentaComponents(canvas: any): Array<Box & { count: number; cx: number; cy: number }> {
  const ctx = canvas.getContext('2d');
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const W = canvas.width;
  const H = canvas.height;
  const mask = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) {
    const r = img.data[i * 4];
    const g = img.data[i * 4 + 1];
    const b = img.data[i * 4 + 2];
    if (r > 200 && b > 200 && g < 150) mask[i] = 1;
  }
  const visited = new Uint8Array(W * H);
  const comps: Array<Box & { count: number; cx: number; cy: number }> = [];
  const stack: number[] = [];
  for (let start = 0; start < W * H; start++) {
    if (!mask[start] || visited[start]) continue;
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity, count = 0;
    stack.length = 0;
    stack.push(start);
    visited[start] = 1;
    while (stack.length > 0) {
      const p = stack.pop()!;
      const x = p % W;
      const y = (p / W) | 0;
      count++;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
      if (x > 0 && mask[p - 1] && !visited[p - 1]) { visited[p - 1] = 1; stack.push(p - 1); }
      if (x < W - 1 && mask[p + 1] && !visited[p + 1]) { visited[p + 1] = 1; stack.push(p + 1); }
      if (y > 0 && mask[p - W] && !visited[p - W]) { visited[p - W] = 1; stack.push(p - W); }
      if (y < H - 1 && mask[p + W] && !visited[p + W]) { visited[p + W] = 1; stack.push(p + W); }
    }
    if (count >= 8) {
      comps.push({
        left, top, right: right + 1, bottom: bottom + 1, count,
        cx: (left + right + 1) / 2, cy: (top + bottom + 1) / 2,
      });
    }
  }
  return comps;
}

function magentaArtwork(artwork: ImportedArtwork): ImportedArtwork {
  const clone = JSON.parse(JSON.stringify(artwork)) as ImportedArtwork;
  for (const part of [...(clone.priceParts ?? []), ...(clone.templateParts ?? []), ...(clone.boxParts ?? [])]) {
    (part as any).color = '#ff00ff';
  }
  return clone;
}

/** Caixa de TODOS os pixels magenta do canvas (prévia isolada de uma parte). */
function magentaBBoxAll(canvas: any, yMin = 0): { left: number; top: number; right: number; bottom: number } | null {
  const ctx = canvas.getContext('2d');
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity, count = 0;
  for (let y = yMin; y < canvas.height; y++) {
    for (let x = 0; x < canvas.width; x++) {
      const i = (y * canvas.width + x) * 4;
      if (img.data[i] > 200 && img.data[i + 2] > 200 && img.data[i + 1] < 150) {
        count++;
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
      }
    }
  }
  return count >= 8 ? { left, top, right: right + 1, bottom: bottom + 1 } : null;
}

/**
 * Espelho de UMA parte usando uma prévia ISOLADA (só ela visível): no
 * destaque ampliado as partes se encostam (a vírgula toca o "8") e a
 * segmentação por componentes da prévia completa funde vizinhos — o
 * isolamento mede a mesma geometria sem contaminação, pois o layout de
 * grupo não depende da visibilidade das partes.
 */
function assertMirrorIsolated(
  label: string,
  exported: Psd,
  previewCanvas: any,
  part: { layerName: string; text: string },
  tol = 8,
  yMin = 0
): void {
  const layer = findLayerDeep(exported, part.layerName);
  const glyph = layerGlyphBox(exported, layer);
  assert.ok(glyph, `${label} "${part.text}": glifo exportado deve existir`);
  const box = magentaBBoxAll(previewCanvas, yMin);
  assert.ok(box, `${label} "${part.text}": prévia isolada deve ter pixels magenta`);
  const delta = {
    left: Math.abs(box!.left - glyph!.left),
    top: Math.abs(box!.top - glyph!.top),
    right: Math.abs(box!.right - glyph!.right),
    bottom: Math.abs(box!.bottom - glyph!.bottom),
  };
  console.log(
    `[P10] ${label} "${part.text}": Δ esq=${delta.left} topo=${delta.top} dir=${delta.right} base=${delta.bottom} (prévia ${box!.left},${box!.top}→${box!.right},${box!.bottom} × PSD ${glyph!.left},${glyph!.top}→${glyph!.right},${glyph!.bottom})`
  );
  assert.ok(
    delta.left <= tol && delta.top <= tol && delta.right <= tol && delta.bottom <= tol,
    `${label} "${part.text}": espelho prévia×PSD deve ficar dentro de ~${tol}px (${JSON.stringify(delta)})`
  );
}

function assertMirrorBoxes(
  label: string,
  exported: Psd,
  previewCanvas: any,
  parts: Array<{ layerName: string; text: string; tol?: number }>
): void {
  const comps = magentaComponents(previewCanvas);
  assert.ok(comps.length >= 1, `${label}: prévia deve ter componentes magenta`);
  for (const part of parts) {
    const layer = findLayerDeep(exported, part.layerName);
    const glyph = layerGlyphBox(exported, layer);
    assert.ok(glyph, `${label} "${part.text}": glifo exportado deve existir`);
    // Uma parte pode ter VÁRIOS glifos ("95", "350G", "107"): o espelho é
    // a UNIÃO dos componentes da prévia que sobrepõem a caixa do glifo
    // exportado (sobreposição ≥ 20% da área do próprio componente, para
    // vizinhos que só encostam na caixa não contaminarem a união).
    const overlapping = comps.filter(comp => {
      const ix = Math.max(0, Math.min(comp.right, glyph!.right) - Math.max(comp.left, glyph!.left));
      const iy = Math.max(0, Math.min(comp.bottom, glyph!.bottom) - Math.max(comp.top, glyph!.top));
      const inter = ix * iy;
      const area = (comp.right - comp.left) * (comp.bottom - comp.top);
      return area > 0 && inter / area >= 0.2;
    });
    assert.ok(
      overlapping.length > 0,
      `${label} "${part.text}": nenhum componente da prévia sobrepõe o glifo do PSD (${glyph!.left},${glyph!.top}→${glyph!.right},${glyph!.bottom})`
    );
    const union = {
      left: Math.min(...overlapping.map(c => c.left)),
      top: Math.min(...overlapping.map(c => c.top)),
      right: Math.max(...overlapping.map(c => c.right)),
      bottom: Math.max(...overlapping.map(c => c.bottom)),
    };
    const delta = {
      left: Math.abs(union.left - glyph!.left),
      top: Math.abs(union.top - glyph!.top),
      right: Math.abs(union.right - glyph!.right),
      bottom: Math.abs(union.bottom - glyph!.bottom),
    };
    console.log(
      `[P10] ${label} "${part.text}": Δ esq=${delta.left} topo=${delta.top} dir=${delta.right} base=${delta.bottom} (prévia ${union.left},${union.top}→${union.right},${union.bottom} × PSD ${glyph!.left},${glyph!.top}→${glyph!.right},${glyph!.bottom})`
    );
    const tol = part.tol ?? 8;
    assert.ok(
      delta.left <= tol && delta.top <= tol && delta.right <= tol && delta.bottom <= tol,
      `${label} "${part.text}": espelho prévia×PSD deve ficar dentro de ~${tol}px (${JSON.stringify(delta)})`
    );
  }
}

test('P10a. Espelho prévia×PSD no CAIXA (fixture real): posições do grupo do preço e da faixa', { skip: !HAS_FIXTURE }, async () => {
  const { drawImported } = await import('../src/components/editor/importedRenderer');
  const { Image: NapiImage } = await import('@napi-rs/canvas');
  const imageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'Image');
  Object.defineProperty(globalThis, 'Image', { configurable: true, value: NapiImage });
  try {
    const { artwork, source } = fixtureArtworkAndSource();
    const preview = createCanvas(1179, 1770) as any;
    await drawImported(preview, magentaArtwork(artwork), '8,95', 1179, 1770, undefined, {
      hasBoxPrice: true,
      boxPrice: '107,40',
      boxQuantity: 12,
      boxUnitLabel: 'UND.',
      boxPackageType: 'caixa',
    });
    saveEvidence('p10a-previa-caixa', preview);
    const e1 = await exportFixtureCaixa(source, artwork, 'C:/fake/p10a.psd');
    const exported = readPsd(toArrayBuffer(Buffer.from(e1)), { throwForMissingFeatures: false });
    assertMirrorBoxes('caixa', exported, preview, [
      { layerName: '8', text: '8 (inteiro)' },
      { layerName: '95', text: '95 (centavos)' },
      { layerName: ', ', text: ', (vírgula)' },
      // Embalagem: tolerância de 12px. A prévia desenha textos de template
      // centrando a TINTA na caixa de tinta original (drawTextLayer), e a
      // rasterização de referência centra a tinta na ÂNCORA do transform;
      // na Brush Hand, os bearings assimétricos do "350G" deslocam a tinta
      // em ~9px entre os dois critérios — a geometria do transform (âncora,
      // escalas, layout de grupo) é idêntica dos dois lados.
      { layerName: '350G', text: '350G (embalagem)', tol: 12 },
    ]);
    // Faixa da caixa em prévias ISOLADAS por parte: na prévia completa a
    // faixa é desenhada duas vezes (seção da caixa + overlay das partes
    // editáveis) e a união de componentes mistura as duas renderizações.
    const bandPreview = async (keepRole: string) => {
      const clone = magentaArtwork(artwork);
      for (const part of clone.boxParts ?? []) {
        if (part.role !== keepRole) (part as any).hidden = true;
      }
      const canvas = createCanvas(1179, 1770) as any;
      await drawImported(canvas, clone, '8,95', 1179, 1770, undefined, {
        hasBoxPrice: true,
        boxPrice: '107,40',
        boxQuantity: 12,
        boxUnitLabel: 'UND.',
        boxPackageType: 'caixa',
      });
      return canvas;
    };
    assertMirrorIsolated('caixa', exported, await bandPreview('boxWhole'), { layerName: '46', text: '107 (inteiro da caixa)' }, 8, 1440);
    assertMirrorIsolated('caixa', exported, await bandPreview('boxFraction'), { layerName: '68', text: '40 (centavos da caixa)' }, 8, 1440);
    assertMirrorIsolated('caixa', exported, await bandPreview('boxDecimal'), { layerName: ',  cópia 3', text: ', (vírgula da caixa)' }, 8, 1440);
  } finally {
    if (imageDescriptor) Object.defineProperty(globalThis, 'Image', imageDescriptor);
    else delete (globalThis as any).Image;
  }
});

function destaqueArtwork(): ImportedArtwork {
  const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  return {
    kind: 'imported-psd',
    compatibility: 'ready',
    source: { fileName: 'destaque-sintetico.psd', sha256: 'c'.repeat(64), sourcePath: null },
    canvas: { width: 1179, height: 1770, resolutionPpi: 300, fit: 'contain' },
    staticBackground: pixel,
    originalPreview: pixel,
    posterModel: 'destaque',
    priceParts: [
      { role: 'whole', layerId: '3', bounds: { left: 128, top: 815, right: 525, bottom: 1695 }, fontSize: 50, fontFamily: 'Zullia', originalText: '8', color: '#e97858', transform: [14.7974, 0.0205, 3.2519, 21.9053, 388.3, 1693.28], adjustments: { dx: 10, scale: 1.1 } },
      { role: 'fraction', layerId: '4', bounds: { left: 544, top: 815, right: 1027, bottom: 1349 }, fontSize: 50, fontFamily: 'Zullia', originalText: '95', color: '#e97858', transform: [7.8557, 0.0125, 1.5918, 13.306, 824.03, 1351.93], adjustments: { dx: 10 } },
      { role: 'decimal', layerId: '5', bounds: { left: 562, top: 1443, right: 639, bottom: 1572 }, fontSize: 50, fontFamily: 'Zullia', originalText: ',', color: '#e97858', transform: [10.8996, 0, 0, 12.4026, 605.47, 1530.2], adjustments: { scaleX: 1.5 } },
      { role: 'fractionRule', layerId: '6', bounds: { left: 559, top: 1385, right: 972, bottom: 1417 }, fontSize: 50, fontFamily: 'Zullia', originalText: '-', color: '#e97858', transform: [8, 0, 0, 2, 765.5, 1410] },
    ],
    templateParts: [
      { role: 'category', layerId: '0', bounds: { left: 112, top: 388, right: 1058, bottom: 588 }, fontSize: 50, fontFamily: 'ArialMT', originalText: 'ACHOCOLATADO EM PÓ', color: '#000000', transform: [1.2, 0, 0, 2.2, 585, 560] },
      { role: 'title', layerId: '1', bounds: { left: 156, top: 591, right: 726, bottom: 767 }, fontSize: 50, fontFamily: 'Zullia', originalText: '3 CORAÇÕES', color: '#000000', transform: [2.33, 0, 0, 2.52, 441, 750] },
      { role: 'complement', layerId: '2', bounds: { left: 766, top: 633, right: 1033, bottom: 724 }, fontSize: 50, fontFamily: 'Zullia', originalText: 'LATA', color: '#000000', transform: [2.33, 0, 0, 2.52, 895.55, 724.02] },
      { role: 'packaging', layerId: '7', bounds: { left: 737, top: 1448, right: 978, bottom: 1603 }, fontSize: 50, fontFamily: 'BrushHandNew', originalText: '350G', color: '#e97858', transform: [2.4557, 0, 0.5699, 4.5757, 865.83, 1601.34], adjustments: { dx: 10 } },
    ],
    layers: [],
    warnings: [],
  } as unknown as ImportedArtwork;
}

function buildDestaquePsdBuffer(artwork: ImportedArtwork): ArrayBuffer {
  const blank = (w: number, h: number) => createCanvas(Math.max(1, w), Math.max(1, h));
  const all = [...(artwork.templateParts ?? []), ...(artwork.priceParts ?? [])]
    .slice()
    .sort((a, b) => Number(a.layerId) - Number(b.layerId));
  const psd: any = {
    width: 1179, height: 1770, channels: 3, bitsPerChannel: 8, colorMode: 3,
    children: all.map(part => ({
      name: part.originalText,
      left: part.bounds.left, top: part.bounds.top, right: part.bounds.right, bottom: part.bounds.bottom,
      canvas: blank(part.bounds.right - part.bounds.left, part.bounds.bottom - part.bounds.top),
      text: {
        text: part.originalText,
        transform: [...(part.transform as number[])],
        style: { font: { name: part.fontFamily ?? 'Zullia' }, fontSize: 50, fillColor: cmykRed },
        // PSDs reais de loja (fixture do Achocolatado) têm as camadas de
        // texto com justificação CENTRALIZADA; sem isto o ag-psd assume
        // "left" ao gravar/ler e a renderização do PSD ancora o glifo na
        // esquerda da âncora, divergindo da prévia (que ancora no centro).
        paragraphStyle: { justification: 'center' },
      },
    })),
  };
  const out: any = writePsd(psd);
  return toArrayBuffer(Buffer.isBuffer(out) ? out : Buffer.from(out as ArrayBuffer));
}

test('P10b. Espelho prévia×PSD no DESTAQUE (sintético): posições do grupo do preço', async () => {
  const { drawImported } = await import('../src/components/editor/importedRenderer');
  const { Image: NapiImage } = await import('@napi-rs/canvas');
  const imageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'Image');
  Object.defineProperty(globalThis, 'Image', { configurable: true, value: NapiImage });
  try {
    const artwork = destaqueArtwork();
    const preview = createCanvas(1179, 1770) as any;
    await drawImported(preview, magentaArtwork(artwork), '8,95', 1179, 1770, undefined, undefined);
    saveEvidence('p10b-previa-destaque', preview);

    const res = await exportDerivedPsdDirect({
      sourcePsdBuffer: buildDestaquePsdBuffer(artwork),
      outputPsdPath: 'C:/fake/p10b.psd',
      title: '3 CORAÇÕES',
      complement: 'LATA',
      category: 'ACHOCOLATADO EM PÓ',
      packaging: '350G',
      whole: '8',
      fraction: '95',
      posterModel: 'destaque',
      layerAdjustments: extractLayerAdjustmentsFromArtwork(artwork),
      artworkBounds: extractArtworkPartBounds(artwork),
      artworkTransforms: extractArtworkPartTransforms(artwork),
      roles: {
        wholeLayerId: '3',
        fractionLayerId: '4',
        decimalLayerId: '5',
        fractionRuleLayerId: '6',
        categoryLayerId: '0',
        titleLayerId: '1',
        complementLayerId: '2',
        packagingLayerId: '7',
      },
    } as any);
    assert.equal(res.ok, true, res.ok ? '' : res.error);
    const exported = readPsd(toArrayBuffer(Buffer.from(res.bytes!)), { throwForMissingFeatures: false });
    // Prévias ISOLADAS por parte: no destaque ampliado, a vírgula encosta
    // no "8" e a segmentação por componentes fundiria os dois.
    const isolatedPreview = async (keepRole: string) => {
      const clone = magentaArtwork(artwork);
      for (const part of [...(clone.priceParts ?? []), ...(clone.templateParts ?? [])]) {
        if (part.role !== keepRole) (part as any).hidden = true;
      }
      const canvas = createCanvas(1179, 1770) as any;
      await drawImported(canvas, clone, '8,95', 1179, 1770, undefined, undefined);
      return canvas;
    };
    assertMirrorIsolated('destaque', exported, await isolatedPreview('whole'), { layerName: '8', text: '8 (inteiro)' });
    assertMirrorIsolated('destaque', exported, await isolatedPreview('fraction'), { layerName: '95', text: '95 (centavos)' });
    assertMirrorIsolated('destaque', exported, await isolatedPreview('decimal'), { layerName: ',', text: ', (vírgula)' });
    assertMirrorIsolated('destaque', exported, await isolatedPreview('packaging'), { layerName: '350G', text: '350G (embalagem)' }, 12);
  } finally {
    if (imageDescriptor) Object.defineProperty(globalThis, 'Image', imageDescriptor);
    else delete (globalThis as any).Image;
  }
});

test('P11. Caixa: vírgula unitária preserva o scaleX manual (1,66×) na exportação', { skip: !HAS_FIXTURE }, async () => {
  const { artwork, source } = fixtureArtworkAndSource();
  const e1 = await exportFixtureCaixa(source, artwork, 'C:/fake/p11.psd');
  const exported = readPsd(toArrayBuffer(Buffer.from(e1)), { throwForMissingFeatures: false });
  const comma = findLayerDeep(exported, ', ');
  const t = comma.text!.transform!;
  // Matriz esperada: a = 10,8996 (original) × 1,66 (scaleX manual) × 0,64
  // (layout do caixa) = 11,58; d = 12,4026 × 0,64 = 7,94 (scaleY = 1).
  // Antes da correção a vírgula recebia só o deslocamento: a ficava 10,9×0,64.
  const expectedA = 10.8996 * 1.66 * 0.64;
  const expectedD = 12.4026 * 0.64;
  console.log(`[P11] vírgula: a=${t[0].toFixed(2)} (esperado ≈${expectedA.toFixed(2)}) d=${t[3].toFixed(2)} (esperado ≈${expectedD.toFixed(2)})`);
  assert.ok(Math.abs(t[0] - expectedA) <= 0.35, `P11: scaleX da vírgula deve estar na matriz (a=${t[0].toFixed(2)}, esperado ≈${expectedA.toFixed(2)})`);
  assert.ok(Math.abs(t[3] - expectedD) <= 0.35, `P11: d da vírgula deve ser o layout puro (d=${t[3].toFixed(2)}, esperado ≈${expectedD.toFixed(2)})`);
  const ratio = t[0] / (10.8996 * 0.64);
  assert.ok(Math.abs(ratio - 1.66) <= 0.05, `P11: razão a/(original×layout) deve ser o scaleX 1,66 (obtido ${ratio.toFixed(3)})`);
  // E o bitmap da vírgula cobre o glifo da geometria final.
  const refMask = renderReference(exported.width, exported.height, comma, ',');
  const res = assertBitmapCoversGlyph('P11 vírgula do caixa', refMask, comma, 'p11-virgula');
  console.log(`[P11] vírgula: perdidos=${res.lost}/${res.total}`);
});

// ============================================================================
// Correção pós-homologação 2026-12-10 — F-02 (procedência/idempotência após
// reimportação), F-01 (medição pela tinta real) e L-01 (geometria final no
// lote). Fixture principal: Achocolatado real (uso local apenas).
// ============================================================================

const RED_BULL_250_PSD = join(FIXTURE_DIR, 'ENERG_TICO_RED_BULL_TRADICIONAL_-_SABORES_250ML.psd');
const HAS_RED_BULL = existsSync(RED_BULL_250_PSD);

function bytesToAb(bytes: Uint8Array): ArrayBuffer {
  return toArrayBuffer(Buffer.from(bytes));
}

/** Busca camada pelo TEXTO (o nome da camada não muda quando o texto muda). */
function findLayerByTextDeep(psd: Psd, text: string): Layer {
  let found: Layer | null = null;
  const walk = (nodes: Layer[] | undefined): void => {
    if (!nodes || found) return;
    for (const node of nodes) {
      if ((node.text?.text ?? '') === text) { found = node; return; }
      if (node.children) walk(node.children);
      if (found) return;
    }
  };
  walk(psd.children);
  assert.ok(found, `camada com texto "${text}" deve existir no PSD`);
  return found!;
}

function readExported(bytes: Uint8Array): Psd {
  return readPsd(bytesToAb(bytes), { throwForMissingFeatures: false });
}

/** Reimportação EFETIVA: analyzePsd + buildArtwork sobre os bytes de um PSD. */
async function reimportArtwork(bytes: Uint8Array, fileName: string) {
  const { analyzePsd, buildArtwork } = await import('../src/features/psd/importer');
  const analysis = await analyzePsd(bytesToAb(bytes), fileName);
  const artwork = buildArtwork(analysis, analysis.suggested, analysis.templateSuggested, analysis.boxSuggested);
  return { analysis, artwork };
}

type AppPayloadOpts = {
  posterModel: string;
  whole: string;
  fraction: string;
  hasBoxPrice: boolean;
  boxQuantity?: number;
  boxWhole?: string;
  boxFraction?: string;
};

/** Payload individual montado a partir do artwork, igual ao App (App.tsx). */
function appPayloadFromArtwork(
  artwork: ImportedArtwork,
  sourcePsdBuffer: ArrayBuffer,
  outputPsdPath: string,
  opts: AppPayloadOpts
) {
  const part = (parts: ImportedArtwork['priceParts'] | undefined, role: string) =>
    parts?.find(p => p.role === role);
  const wholePart = part(artwork.priceParts, 'whole');
  const fractionPart = part(artwork.priceParts, 'fraction');
  const realBoxId = (role: string) => {
    const found = part(artwork.boxParts, role);
    return found && !found.layerId.startsWith('__virtual') ? found.layerId : undefined;
  };
  return {
    sourcePsdBuffer,
    outputPsdPath,
    title: part(artwork.templateParts, 'title')?.originalText ?? '3 CORAÇÕES',
    complement: part(artwork.templateParts, 'complement')?.originalText ?? 'LATA',
    category: part(artwork.templateParts, 'category')?.originalText ?? 'ACHOCOLATADO EM PÓ',
    packaging: part(artwork.templateParts, 'packaging')?.originalText ?? '350G',
    whole: opts.whole,
    fraction: opts.fraction,
    hasBoxPrice: opts.hasBoxPrice,
    boxQuantity: opts.boxQuantity,
    boxUnitLabel: 'UND.',
    boxWhole: opts.boxWhole,
    boxFraction: opts.boxFraction,
    boxPackageType: 'caixa' as const,
    posterModel: opts.posterModel,
    layerAdjustments: extractLayerAdjustmentsFromArtwork(artwork),
    artworkBounds: extractArtworkPartBounds(artwork),
    artworkTransforms: extractArtworkPartTransforms(artwork),
    artworkOriginalTexts: extractArtworkOriginalTexts(artwork),
    roles: {
      wholeLayerId: wholePart?.layerId,
      fractionLayerId: fractionPart?.layerId,
      decimalLayerId: part(artwork.priceParts, 'decimal')?.layerId,
      fractionRuleLayerId: part(artwork.priceParts, 'fractionRule')?.layerId,
      categoryLayerId: part(artwork.templateParts, 'category')?.layerId,
      titleLayerId: part(artwork.templateParts, 'title')?.layerId,
      complementLayerId: part(artwork.templateParts, 'complement')?.layerId,
      packagingLayerId: part(artwork.templateParts, 'packaging')?.layerId,
      boxDividerLayerId: realBoxId('boxDivider'),
      boxLabelLayerId: realBoxId('boxLabel'),
      boxQtyLayerId: realBoxId('boxQuantity'),
      boxWholeLayerId: realBoxId('boxWhole'),
      boxFractionLayerId: realBoxId('boxFraction'),
      boxFractionRuleLayerId: realBoxId('boxFractionRule'),
      boxDecimalLayerId: realBoxId('boxDecimal'),
    },
  };
}

async function exportFromArtwork(
  artwork: ImportedArtwork,
  sourceBytes: Uint8Array,
  out: string,
  opts: AppPayloadOpts
): Promise<Uint8Array> {
  const res = await exportDerivedPsdDirect(
    appPayloadFromArtwork(artwork, bytesToAb(sourceBytes), out, opts) as any
  );
  assert.equal(res.ok, true, res.ok ? '' : res.error);
  return res.bytes!;
}

const CHAIN_TEXT_LAYERS = ['8', '95', ', ', '350G', '46', '68', ',  cópia 3', 'CAIXA COM ', '12 UND. '];

/** Compara transforms e tinta de duas exportações da cadeia (régua do P9). */
function assertChainStable(
  label: string,
  psdA: Psd,
  psdB: Psd,
  names: string[],
  inkTolByName: Record<string, number> = {}
): void {
  for (const name of names) {
    const la = findLayerDeep(psdA, name);
    const lb = findLayerDeep(psdB, name);
    const ta = la.text!.transform!;
    const tb = lb.text!.transform!;
    for (let i = 0; i < 6; i++) {
      const tol = i < 4 ? 0.6 : 2;
      assert.ok(
        Math.abs(ta[i] - tb[i]) <= tol,
        `${label} "${name}": transform estável (componente ${i}: A=${ta[i].toFixed(2)} B=${tb[i].toFixed(2)})`
      );
    }
    const inkA = layerInkBox(la);
    const inkB = layerInkBox(lb);
    assert.ok(inkA && inkB, `${label} "${name}": bitmaps devem existir`);
    // Tolerância de tinta: 2px (régua do P9). Exceção documentada: o
    // packaging "350G" (Brush Hand) tem 12px, como no P10a — a
    // resserialização do estilo de texto pelo ag-psd desloca o bearing do
    // glifo em ~6px UMA vez (E1→E2), com o transform idêntico e E2..E5
    // estáveis; não é deriva geométrica.
    assertBoxClose(`${label} "${name}" tinta`, inkA!, inkB!, inkTolByName[name] ?? 2);
    assert.ok(
      inkB!.count >= inkA!.count * 0.9,
      `${label} "${name}": tinta não pode encolher (A=${inkA!.count} B=${inkB!.count})`
    );
  }
}

test('P12. Cadeia PSD caixa E1→E5 com reimportação efetiva a cada ciclo (F-02)', { skip: !HAS_FIXTURE }, async () => {
  const { artwork, source } = fixtureArtworkAndSource();
  const opts: AppPayloadOpts = {
    posterModel: 'caixa', whole: '8', fraction: '95', hasBoxPrice: true,
    boxQuantity: 12, boxWhole: '107', boxFraction: '40',
  };
  const e1 = await exportFixtureCaixa(source, artwork, 'C:/fake/p12-e1.psd');
  const snapshots: Psd[] = [readExported(e1)];
  let current = e1;
  for (let cycle = 2; cycle <= 5; cycle++) {
    const { artwork: reArtwork } = await reimportArtwork(current, `p12-e${cycle - 1}.psd`);
    assert.ok(
      reArtwork.provenance?.kind === 'skalee' || reArtwork.provenance?.kind === 'skalee-stale',
      `P12 ciclo ${cycle}: PSD exportado pelo Skalee deve ser reconhecido (kind=${reArtwork.provenance?.kind})`
    );
    assert.ok(
      reArtwork.provenance?.restoredLayerIds.includes('11'),
      `P12 ciclo ${cycle}: inteiro (camada 11) deve ter a geometria original restaurada (restauradas: ${reArtwork.provenance?.restoredLayerIds.join(',')}; divergentes: ${reArtwork.provenance?.staleLayerIds.join(',')})`
    );
    current = await exportFromArtwork(reArtwork, current, `C:/fake/p12-e${cycle}.psd`, opts);
    snapshots.push(readExported(current));
  }
  // Sem redução acumulativa, deslocamento ou perda de rotação: E5 == E1.
  assertChainStable('P12 E1×E5', snapshots[0], snapshots[4], CHAIN_TEXT_LAYERS);
  assertChainStable('P12 E1×E2', snapshots[0], snapshots[1], CHAIN_TEXT_LAYERS);
  const wholeT = findLayerDeep(snapshots[4], '8').text!.transform!;
  assert.ok(wholeT[0] < 0 && wholeT[3] < 0, `P12: rotação de 180° preservada em E5 (a=${wholeT[0].toFixed(2)}, d=${wholeT[3].toFixed(2)})`);
});

test('P13. Cadeia PSD destaque E1→E5 com reimportação efetiva a cada ciclo (F-02)', { skip: !HAS_FIXTURE }, async () => {
  const { artwork, source } = fixtureArtworkAndSource();
  const opts: AppPayloadOpts = { posterModel: 'destaque', whole: '8', fraction: '95', hasBoxPrice: false };
  const sourceAb = source.slice(0) as ArrayBuffer;
  const e1Res = await exportDerivedPsdDirect({ ...fixtureCaixaPayload(sourceAb, artwork, 'C:/fake/p13-e1.psd'), posterModel: 'destaque', hasBoxPrice: false, boxWhole: undefined, boxFraction: undefined } as any);
  assert.equal(e1Res.ok, true, e1Res.ok ? '' : e1Res.error);
  let current = e1Res.bytes!;
  const snapshots: Psd[] = [readExported(current)];
  for (let cycle = 2; cycle <= 5; cycle++) {
    const { artwork: reArtwork } = await reimportArtwork(current, `p13-e${cycle - 1}.psd`);
    assert.ok(
      reArtwork.provenance?.restoredLayerIds.includes('11'),
      `P13 ciclo ${cycle}: inteiro deve ter a geometria original restaurada`
    );
    current = await exportFromArtwork(reArtwork, current, `C:/fake/p13-e${cycle}.psd`, opts);
    snapshots.push(readExported(current));
  }
  assertChainStable('P13 E1×E5', snapshots[0], snapshots[4], ['8', '95', ', ', '350G'], { '350G': 12 });
});

test('P14. Alteração de preço após reimportação não deforma a geometria (F-02)', { skip: !HAS_FIXTURE }, async () => {
  const { artwork, source } = fixtureArtworkAndSource();
  const caixa: AppPayloadOpts = { posterModel: 'caixa', whole: '8', fraction: '95', hasBoxPrice: true, boxQuantity: 12, boxWhole: '107', boxFraction: '40' };
  const e1 = await exportFixtureCaixa(source, artwork, 'C:/fake/p14-e1.psd');
  const { artwork: reArtwork } = await reimportArtwork(e1, 'p14-e1.psd');
  const changed: AppPayloadOpts = { ...caixa, whole: '9', fraction: '90', boxWhole: '118', boxFraction: '80' };
  const e2 = await exportFromArtwork(reArtwork, e1, 'C:/fake/p14-e2.psd', changed);
  const psd2 = readExported(e2);
  const whole2 = findLayerByTextDeep(psd2, '9');
  assert.equal((whole2.text?.text ?? '').trim(), '9', 'P14: novo inteiro aplicado');
  const t2 = whole2.text!.transform!;
  assert.ok(t2[0] < 0 && t2[3] < 0, 'P14: rotação de 180° preservada após a troca de preço');
  // Critério F-02 da troca de preço: o resultado via reimportação deve ser
  // o MESMO da troca feita a partir do documento original (o fit encolhe
  // o "9" para 13,94 nos dois fluxos — comportamento legítimo do motor,
  // não deformação da cadeia).
  const docChange = await exportFromArtwork(artwork, new Uint8Array(source), 'C:/fake/p14-doc.psd', changed);
  const docWhole = findLayerByTextDeep(readExported(docChange), '9');
  assertTransformClose('P14 inteiro 9 (documento × reimportado)', docWhole.text!.transform!, t2);
  // E o novo preço também é idempotente na cadeia seguinte. (A busca é
  // pelo NOME da camada — '8'/'95' — que não muda com o texto.)
  const { artwork: reArtwork2 } = await reimportArtwork(e2, 'p14-e2.psd');
  const e3 = await exportFromArtwork(reArtwork2, e2, 'C:/fake/p14-e3.psd', changed);
  assertChainStable('P14 E2×E3', psd2, readExported(e3), ['8', '95', ', ', '350G']);
});

test('P15. Mudança de quantidade da caixa após reimportação (F-02)', { skip: !HAS_FIXTURE }, async () => {
  const { artwork, source } = fixtureArtworkAndSource();
  const e1 = await exportFixtureCaixa(source, artwork, 'C:/fake/p15-e1.psd');
  const { artwork: reArtwork } = await reimportArtwork(e1, 'p15-e1.psd');
  const changed: AppPayloadOpts = { posterModel: 'caixa', whole: '8', fraction: '95', hasBoxPrice: true, boxQuantity: 24, boxWhole: '214', boxFraction: '80' };
  const e2 = await exportFromArtwork(reArtwork, e1, 'C:/fake/p15-e2.psd', changed);
  const psd2 = readExported(e2);
  const qtyLayer = findLayerByTextDeep(psd2, '24 UND. ');
  assert.ok((qtyLayer.text?.text ?? '').includes('24'), 'P15: quantidade da caixa atualizada para 24');
  const boxWhole = findLayerByTextDeep(psd2, '214');
  assert.equal((boxWhole.text?.text ?? '').trim(), '214', 'P15: inteiro da caixa atualizado');
  const { artwork: reArtwork2 } = await reimportArtwork(e2, 'p15-e2.psd');
  const e3 = await exportFromArtwork(reArtwork2, e2, 'C:/fake/p15-e3.psd', changed);
  assertChainStable('P15 E2×E3', psd2, readExported(e3), ['8', '95', ', ', '350G', 'CAIXA COM ', '12 UND. ']);
});

test('P16. Alternância entre modos após reimportação: caixa → oferta → caixa (F-02)', { skip: !HAS_FIXTURE }, async () => {
  const { artwork, source } = fixtureArtworkAndSource();
  const caixa: AppPayloadOpts = { posterModel: 'caixa', whole: '8', fraction: '95', hasBoxPrice: true, boxQuantity: 12, boxWhole: '107', boxFraction: '40' };
  const e1 = await exportFixtureCaixa(source, artwork, 'C:/fake/p16-e1.psd');
  // Referência: oferta direta a partir do artwork/documento original.
  const oferta: AppPayloadOpts = { posterModel: 'oferta', whole: '8', fraction: '95', hasBoxPrice: false };
  const refOferta = await exportFromArtwork(artwork, new Uint8Array(source), 'C:/fake/p16-ref.psd', oferta);
  // Caixa reimportado → oferta: deve coincidir com a oferta de referência.
  const { artwork: reCaixa } = await reimportArtwork(e1, 'p16-e1.psd');
  const e2 = await exportFromArtwork(reCaixa, e1, 'C:/fake/p16-e2.psd', oferta);
  assertChainStable('P16 oferta(ref)×oferta(reimportado)', readExported(refOferta), readExported(e2), ['8', '95', ', ', '350G']);
  // Oferta reimportada → caixa de novo: deve coincidir com o E1.
  const { artwork: reOferta } = await reimportArtwork(e2, 'p16-e2.psd');
  const e3 = await exportFromArtwork(reOferta, e2, 'C:/fake/p16-e3.psd', caixa);
  assertChainStable('P16 E1×E3 (volta ao caixa)', readExported(e1), readExported(e3), CHAIN_TEXT_LAYERS);
});

test('P17. PSD sem metadados do Skalee é tratado como externo (F-02)', { skip: !HAS_FIXTURE }, async () => {
  const { artwork, source } = fixtureArtworkAndSource();
  const original = readPsd(source.slice(0) as ArrayBuffer, { throwForMissingFeatures: false });
  assert.equal(readSkaleeMetadataFromPsd(original).status, 'absent', 'P17: PSD original da loja não tem metadados do Skalee');
  const { artwork: extArtwork } = await reimportArtwork(new Uint8Array(source), 'original.psd');
  assert.equal(extArtwork.provenance?.kind, 'external', 'P17: procedência externa para PSD sem metadados');
  assert.equal(extArtwork.provenance?.restoredLayerIds.length, 0, 'P17: nada é restaurado num PSD externo');
  // E a exportação a partir dele PASSA a carregar os metadados.
  const e1 = await exportFixtureCaixa(source, artwork, 'C:/fake/p17-e1.psd');
  const meta = readSkaleeMetadataFromPsd(readExported(e1));
  assert.equal(meta.status, 'ok', 'P17: PSD exportado pelo app carrega metadados legíveis');
  if (meta.status === 'ok') {
    // Versão 2 desde a regra de expansão horizontal (2026-12-11): o bloco
    // passa a carregar o registro da expansão (§3.2 da proposta). A
    // leitura de blocos v1 continua coberta pelo P19.
    assert.equal(meta.metadata.version, 2, 'P17: versão dos metadados = 2 (com o registro da expansão)');
    assert.ok(meta.metadata.parts.length >= 8, `P17: partes registradas (${meta.metadata.parts.length})`);
  }
});

test('P18. Ajustes manuais preservados após reimportação (F-02)', { skip: !HAS_FIXTURE }, async () => {
  const { artwork, source } = fixtureArtworkAndSource();
  const e1 = await exportFixtureCaixa(source, artwork, 'C:/fake/p18-e1.psd');
  const { artwork: reArtwork } = await reimportArtwork(e1, 'p18-e1.psd');
  const whole = reArtwork.priceParts.find(p => p.role === 'whole')!;
  assert.equal(whole.adjustments?.dx, -173, `P18: dx manual do inteiro restaurado (obtido ${whole.adjustments?.dx})`);
  assert.equal(whole.adjustments?.rotation, 180, `P18: rotação manual do inteiro restaurada (obtido ${whole.adjustments?.rotation})`);
  const comma = reArtwork.priceParts.find(p => p.role === 'decimal')!;
  assert.equal(comma.adjustments?.scaleX, 1.66, `P18: scaleX manual da vírgula restaurado (obtido ${comma.adjustments?.scaleX})`);
  // A re-extração dos specs (o que a exportação seguinte usaria) reproduz
  // os specs originais do documento.
  const before = extractLayerAdjustmentsFromArtwork(artwork);
  const after = extractLayerAdjustmentsFromArtwork(reArtwork);
  for (const layerId of ['11', '8']) {
    const b = before[layerId];
    const a = after[layerId];
    assert.ok(b && a, `P18: spec da camada ${layerId} existe antes e depois`);
    assert.equal(a.dx, b.dx, `P18 camada ${layerId}: dx`);
    assert.equal(a.dy, b.dy, `P18 camada ${layerId}: dy`);
    assert.equal(a.scale, b.scale, `P18 camada ${layerId}: scale`);
    assert.equal(a.scaleX, b.scaleX, `P18 camada ${layerId}: scaleX`);
    assert.equal(a.rotation, b.rotation, `P18 camada ${layerId}: rotation`);
    assert.deepEqual(a.origBounds, b.origBounds, `P18 camada ${layerId}: origBounds`);
    assert.deepEqual(a.origTransform, b.origTransform, `P18 camada ${layerId}: origTransform`);
  }
});

test('P19. Metadados ausentes, incompatíveis e desatualizados (F-02)', { skip: !HAS_FIXTURE }, async () => {
  const { artwork, source } = fixtureArtworkAndSource();
  const e1 = await exportFixtureCaixa(source, artwork, 'C:/fake/p19-e1.psd');

  // (a) Metadados REMOVIDOS → comporta-se como PSD externo, sem erro.
  const stripped = readExported(e1);
  if (stripped.imageResources) delete (stripped.imageResources as any).xmpMetadata;
  const strippedBytes = (() => {
    const out: any = writePsd(stripped, { invalidateTextLayers: true });
    return new Uint8Array(Buffer.isBuffer(out) ? out : Buffer.from(out as ArrayBuffer));
  })();
  const { artwork: extArtwork } = await reimportArtwork(strippedBytes, 'p19-sem-metadados.psd');
  assert.equal(extArtwork.provenance?.kind, 'external', 'P19a: sem metadados → externo');

  // (b) Versão incompatível (futura) → 'incompatible' + aviso, sem erro.
  const futureJson = Buffer.from(JSON.stringify({ app: 'skalee-cartaz', version: 99, parts: [] }), 'utf8').toString('base64');
  const futureXmp = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><skalee:cartaz xmlns:skalee="https://skalee.dev/ns/cartaz/1.0/">${futureJson}</skalee:cartaz></rdf:RDF></x:xmpmeta>`;
  assert.equal(readSkaleeMetadataFromXmp(futureXmp).status, 'incompatible', 'P19b: versão futura é incompatível');
  const futurePsd = readExported(e1);
  futurePsd.imageResources = futurePsd.imageResources ?? {};
  futurePsd.imageResources.xmpMetadata = futureXmp;
  const futureBytes = (() => {
    const out: any = writePsd(futurePsd, { invalidateTextLayers: true });
    return new Uint8Array(Buffer.isBuffer(out) ? out : Buffer.from(out as ArrayBuffer));
  })();
  const { analysis: futureAnalysis, artwork: futureArtwork } = await reimportArtwork(futureBytes, 'p19-futuro.psd');
  assert.equal(futureArtwork.provenance?.kind, 'external', 'P19b: incompatível → externo');
  assert.ok(
    futureAnalysis.warnings.some(w => /Metadados do Skalee/i.test(w)),
    'P19b: aviso de metadados ilegíveis é emitido'
  );

  // (c) Edição externa posterior (Photoshop): inteiro movido + texto
  // trocado → a parte é 'stale' (adota a geometria atual) e as demais
  // partes continuam restauradas.
  const edited = readExported(e1);
  const wholeLayer = findLayerDeep(edited, '8');
  wholeLayer.text!.text = '7';
  wholeLayer.left = (wholeLayer.left ?? 0) + 40;
  wholeLayer.right = (wholeLayer.right ?? 0) + 40;
  const editedBytes = (() => {
    const out: any = writePsd(edited, { invalidateTextLayers: true });
    return new Uint8Array(Buffer.isBuffer(out) ? out : Buffer.from(out as ArrayBuffer));
  })();
  const { artwork: staleArtwork } = await reimportArtwork(editedBytes, 'p19-editado.psd');
  assert.equal(staleArtwork.provenance?.kind, 'skalee-stale', `P19c: edição externa detectada (kind=${staleArtwork.provenance?.kind})`);
  assert.ok(staleArtwork.provenance?.staleLayerIds.includes('11'), 'P19c: inteiro marcado como divergente');
  const staleWhole = staleArtwork.priceParts.find(p => p.role === 'whole')!;
  const editedWholeInfo = (() => {
    const psd = readExported(editedBytes);
    return findLayerByTextDeep(psd, '7');
  })();
  assert.equal(staleWhole.bounds.left, editedWholeInfo.left, 'P19c: parte divergente adota a geometria atual');
  const fraction = staleArtwork.priceParts.find(p => p.role === 'fraction')!;
  const originalFraction = artwork.priceParts.find(p => p.role === 'fraction')!;
  assert.deepEqual(fraction.bounds, originalFraction.bounds, 'P19c: parte consistente continua restaurada ao original');
});

test('P20. Individual × lote após reimportação: mesmos transforms e mesmos avisos (F-02/L-01)', { skip: !HAS_FIXTURE }, async () => {
  const { artwork, source } = fixtureArtworkAndSource();
  const e1 = await exportFixtureCaixa(source, artwork, 'C:/fake/p20-e1.psd');
  const { artwork: reArtwork } = await reimportArtwork(e1, 'p20-e1.psd');
  const oferta: AppPayloadOpts = { posterModel: 'oferta', whole: '8', fraction: '95', hasBoxPrice: false };
  const indRes = await exportDerivedPsdDirect(appPayloadFromArtwork(reArtwork, bytesToAb(e1), 'C:/fake/p20-ind.psd', oferta) as any);
  assert.equal(indRes.ok, true, indRes.ok ? '' : indRes.error);

  let captured: Uint8Array | null = null;
  const io: ScantechDirectExportIo = {
    readSourcePsd: async () => bytesToAb(e1),
    writeOutputPsd: async (_out, _src, bytes) => { captured = bytes; return { fileSize: bytes.length }; },
  };
  const part = (role: string) => reArtwork.priceParts.find(p => p.role === role);
  const job = {
    itemId: 'p20', f7: '12345', description: 'CADEIA',
    sourcePsdPath: 'C:/fake/p20-e1.psd', outputPsdPath: 'C:/fake/p20-lote.psd',
    wholeLayerId: part('whole')!.layerId, fractionLayerId: part('fraction')!.layerId,
    decimalLayerId: part('decimal')?.layerId, fractionRuleLayerId: part('fractionRule')?.layerId,
    wholeValue: '8', fractionValue: '95', validityText: null,
    rotateDeltaDeg: 0, skewDeltaDeg: 0, horizontalScale: 1, normalizedTransform: null,
    allowSamePath: true,
    layerAdjustments: extractLayerAdjustmentsFromArtwork(reArtwork),
    artworkBounds: extractArtworkPartBounds(reArtwork),
    artworkTransforms: extractArtworkPartTransforms(reArtwork),
    artworkOriginalTexts: extractArtworkOriginalTexts(reArtwork),
  } as unknown as ScantechExportJob;
  const batchRes = await executeScantechDirectExportJob(job, io);
  assert.equal(batchRes.ok, true, batchRes.error ?? '');
  assert.ok(captured, 'P20: lote grava bytes');

  const indPsd = readExported(indRes.bytes!);
  const batchPsd = readExported(captured!);
  for (const name of ['8', '95']) {
    const ti = findLayerDeep(indPsd, name).text!.transform!;
    const tb = findLayerDeep(batchPsd, name).text!.transform!;
    assertTransformClose(`P20 "${name}"`, ti, tb);
  }
  assert.deepEqual(
    [...(batchRes.warnings ?? [])].sort(),
    [...(indRes.warnings ?? [])].sort(),
    `P20: avisos idênticos nos dois fluxos (individual=${JSON.stringify(indRes.warnings ?? [])} lote=${JSON.stringify(batchRes.warnings ?? [])})`
  );
});

test('P21. Red Bull 250: sem falso positivo na rede de segurança (F-01)', { skip: !HAS_RED_BULL }, async () => {
  const { analyzePsd, buildArtwork } = await import('../src/features/psd/importer');
  const raw = readFileSync(RED_BULL_250_PSD);
  const buffer = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
  const analysis = await analyzePsd(buffer, 'ENERG_TICO_RED_BULL_TRADICIONAL_-_SABORES_250ML.psd');
  const whole = analysis.runtime.get(analysis.suggested.whole!);
  const fraction = analysis.runtime.get(analysis.suggested.fraction!);
  assert.ok(whole && fraction, 'P21: papéis de preço identificados no Red Bull');
  const ink = measureTextLayerInkBounds(whole!);
  console.log(`[P21] tinta real do inteiro (Red Bull 250): ${JSON.stringify(ink)} (página ${analysis.width}×${analysis.height})`);
  assert.ok(ink, 'P21: tinta do inteiro deve ser mensurável');
  assert.ok(
    ink!.left >= 0 && ink!.top >= 0 && ink!.right <= analysis.width && ink!.bottom <= analysis.height,
    `P21: a tinta do inteiro está DENTRO da página (${JSON.stringify(ink)}) — a estimativa antiga acusava −71px`
  );
  const warnings = collectOffPagePriceWarnings(analysis.psd, [
    { layer: whole, label: 'inteiro do preço' },
    { layer: fraction, label: 'centavos do preço' },
  ]);
  assert.deepEqual(warnings, [], `P21: nenhum aviso para o Red Bull 250 (obtidos: ${JSON.stringify(warnings)})`);

  // E na exportação de verdade (mesmo preço), o resultado sai sem avisos
  // de inteiro/centavos.
  const artwork = buildArtwork(analysis, analysis.suggested, analysis.templateSuggested, analysis.boxSuggested);
  const wholeText = (whole!.text?.text ?? '2').trim();
  const fractionText = (fraction!.text?.text ?? '99').trim();
  const res = await exportDerivedPsdDirect(
    appPayloadFromArtwork(artwork, buffer, 'C:/fake/p21.psd', {
      posterModel: 'oferta', whole: wholeText, fraction: fractionText, hasBoxPrice: false,
    }) as any
  );
  assert.equal(res.ok, true, res.ok ? '' : res.error);
  const priceWarnings = (res.warnings ?? []).filter(w => /inteiro do preço|centavos do preço/.test(w));
  assert.deepEqual(priceWarnings, [], `P21: exportação do Red Bull sem avisos de preço (obtidos: ${JSON.stringify(res.warnings ?? [])})`);
});

test('P22. Achocolatado: avisos da rede de segurança conferem com a tinta real (F-01)', { skip: !HAS_FIXTURE }, async () => {
  const { artwork, source } = fixtureArtworkAndSource();
  const res = await exportDerivedPsdDirect(fixtureCaixaPayload(source.slice(0) as ArrayBuffer, artwork, 'C:/fake/p22.psd') as any);
  assert.equal(res.ok, true, res.ok ? '' : res.error);
  const exported = readExported(res.bytes!);
  const warnings = res.warnings ?? [];
  console.log(`[P22] avisos da exportação caixa: ${JSON.stringify(warnings)}`);
  // Para cada camada candidata rotulada, o aviso existe SE E SOMENTE SE a
  // tinta real ultrapassa a página em mais de 2px — nada de falso positivo
  // (nem de falso negativo).
  const candidates: Array<{ name: string; label: string }> = [
    { name: '8', label: 'inteiro do preço' },
    { name: '95', label: 'centavos do preço' },
    { name: ', ', label: 'vírgula do preço' },
  ];
  for (const { name, label } of candidates) {
    const layer = findLayerDeep(exported, name);
    const ink = measureTextLayerInkBounds(layer);
    assert.ok(ink, `P22 "${name}": tinta mensurável`);
    const crosses =
      ink!.left < -2 || ink!.top < -2 || ink!.right > exported.width + 2 || ink!.bottom > exported.height + 2;
    const warned = warnings.some(w => w.includes(label));
    console.log(`[P22] ${label}: tinta=${JSON.stringify(ink)} cruza=${crosses} avisado=${warned}`);
    assert.equal(warned, crosses, `P22 ${label}: aviso deve corresponder à tinta real (tinta=${JSON.stringify(ink)}, avisos=${JSON.stringify(warnings)})`);
  }
});

test('P23. Texto propositalmente fora da página gera aviso verdadeiro (F-01)', () => {
  const layer = makeSynthLayer({ text: '8', transform: [14.8, 0, 3.25, 21.9, 1500, 900] });
  const psd = { width: DOC_W, height: DOC_H, children: [layer] } as unknown as Psd;
  const ink = measureTextLayerInkBounds(layer);
  assert.ok(ink && ink.right > DOC_W, `P23: tinta além da borda direita (${JSON.stringify(ink)})`);
  const warnings = collectOffPagePriceWarnings(psd, [{ layer, label: 'inteiro do preço' }]);
  assert.equal(warnings.length, 1, `P23: exatamente um aviso (obtidos: ${JSON.stringify(warnings)})`);
});

test('P24. Texto rotacionado próximo à borda: medição pela tinta, sem falso positivo (F-01)', { skip: !HAS_FIXTURE }, async () => {
  // Caso real: o inteiro do Achocolatado no PSD ORIGINAL (rotação de 180°
  // na própria matriz) tem a tinta colada na borda esquerda, mas dentro
  // da página.
  const raw = readFileSync(FIXTURE_PSD);
  const psd = readPsd(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer, { throwForMissingFeatures: false });
  const whole = findLayerDeep(psd, '8');
  const ink = measureTextLayerInkBounds(whole);
  console.log(`[P24] tinta do inteiro rotacionado (PSD original): ${JSON.stringify(ink)}`);
  assert.ok(ink, 'P24: tinta mensurável');
  assert.ok(
    ink!.left >= 0 && ink!.top >= 0 && ink!.right <= psd.width && ink!.bottom <= psd.height,
    `P24: tinta do glifo rotacionado está dentro da página (${JSON.stringify(ink)})`
  );
  const warnings = collectOffPagePriceWarnings(psd, [{ layer: whole, label: 'inteiro do preço' }]);
  assert.deepEqual(warnings, [], `P24: sem aviso para o glifo rotacionado dentro da página (obtidos: ${JSON.stringify(warnings)})`);

  // E um glifo rotacionado SINTÉTICO a 180°: a decisão de avisar segue a
  // tinta medida, qualquer que seja o lado da borda em que ela caia.
  const rotated = makeSynthLayer({ text: '8', transform: rotateAbout(basePrice(500, 900), 180, 500, 900) });
  const synthPsd = { width: DOC_W, height: DOC_H, children: [rotated] } as unknown as Psd;
  const rInk = measureTextLayerInkBounds(rotated);
  assert.ok(rInk, 'P24: tinta do sintético rotacionado mensurável');
  const crosses = rInk!.left < -2 || rInk!.top < -2 || rInk!.right > DOC_W + 2 || rInk!.bottom > DOC_H + 2;
  const rWarnings = collectOffPagePriceWarnings(synthPsd, [{ layer: rotated, label: 'inteiro do preço' }]);
  assert.equal(rWarnings.length, crosses ? 1 : 0, `P24: aviso segue a tinta (tinta=${JSON.stringify(rInk)}, avisos=${JSON.stringify(rWarnings)})`);
});

test('P25. Bitmap com margem transparente extensa não gera aviso (F-01)', () => {
  const layer = makeSynthLayer({ text: '8', transform: basePrice(500, 900) });
  // Caixa do bitmap muito maior que a tinta e estourando a página: a
  // medição antiga (caixa do bitmap) avisaria; a tinta está no centro.
  (layer as any).left = -400;
  (layer as any).top = -300;
  (layer as any).right = 1400;
  (layer as any).bottom = 1500;
  const ink = measureTextLayerInkBounds(layer);
  assert.ok(ink && ink.left >= 0 && ink.top >= 0 && ink.right <= DOC_W && ink.bottom <= DOC_H, `P25: tinta no centro da página (${JSON.stringify(ink)})`);
  const psd = { width: DOC_W, height: DOC_H, children: [layer] } as unknown as Psd;
  const warnings = collectOffPagePriceWarnings(psd, [{ layer, label: 'inteiro do preço' }]);
  assert.deepEqual(warnings, [], `P25: margem transparente não é tinta (avisos: ${JSON.stringify(warnings)})`);
});

test('P26. Camada vazia ou totalmente transparente: sem medição, sem aviso (F-01)', () => {
  const emptyText = makeSynthLayer({ text: '', transform: basePrice(500, 900) });
  const spacesText = makeSynthLayer({ text: '   ', transform: basePrice(500, 900) });
  assert.equal(measureTextLayerInkBounds(emptyText), null, 'P26: texto vazio → sem tinta');
  assert.equal(measureTextLayerInkBounds(spacesText), null, 'P26: só espaços → sem tinta');
  const psd = { width: DOC_W, height: DOC_H, children: [emptyText, spacesText] } as unknown as Psd;
  const warnings = collectOffPagePriceWarnings(psd, [
    { layer: emptyText, label: 'inteiro do preço' },
    { layer: spacesText, label: 'centavos do preço' },
  ]);
  assert.deepEqual(warnings, [], 'P26: camadas vazias não geram avisos');
});

test('L01. Lote × individual com geometria do artwork no job: transforms e avisos iguais (L-01)', async () => {
  const buf = buildSyntheticPsdBuffer();
  const artwork = syntheticArtwork();
  const adjustments = extractLayerAdjustmentsFromArtwork(artwork);
  const artworkBounds = extractArtworkPartBounds(artwork);
  const artworkTransforms = extractArtworkPartTransforms(artwork);

  const indRes = await exportDerivedPsdDirect({
    sourcePsdBuffer: buf.slice(0),
    outputPsdPath: 'C:/fake/l01-ind.psd',
    allowSamePath: true,
    title: '',
    whole: '8',
    fraction: '95',
    roles: { wholeLayerId: '0', fractionLayerId: '1', decimalLayerId: '2', packagingLayerId: '4' },
    layerAdjustments: adjustments,
    artworkBounds,
    artworkTransforms,
    artworkOriginalTexts: extractArtworkOriginalTexts(artwork),
  });
  assert.equal(indRes.ok, true, indRes.ok ? '' : indRes.error);

  let captured: Uint8Array | null = null;
  const io: ScantechDirectExportIo = {
    readSourcePsd: async () => buf.slice(0),
    writeOutputPsd: async (_out, _src, bytes) => { captured = bytes; return { fileSize: bytes.length }; },
  };
  const job = {
    itemId: 'l01', f7: '12345', description: 'SINTÉTICO',
    sourcePsdPath: 'C:/fake/sintetico.psd', outputPsdPath: 'C:/fake/l01-lote.psd',
    wholeLayerId: '0', fractionLayerId: '1', decimalLayerId: '2', fractionRuleLayerId: '3',
    wholeValue: '8', fractionValue: '95', validityText: null,
    rotateDeltaDeg: 0, skewDeltaDeg: 0, horizontalScale: 1, normalizedTransform: null,
    allowSamePath: true,
    layerAdjustments: adjustments,
    artworkBounds,
    artworkTransforms,
    artworkOriginalTexts: extractArtworkOriginalTexts(artwork),
  } as unknown as ScantechExportJob;
  const batchRes = await executeScantechDirectExportJob(job, io);
  assert.equal(batchRes.ok, true, batchRes.error ?? '');
  assert.ok(captured, 'L01: lote grava bytes');

  const indPsd = readExported(indRes.bytes!);
  const batchPsd = readExported(captured!);
  for (const idx of [0, 1]) {
    const ti = layerByIndex(indPsd, idx).text!.transform!;
    const tb = layerByIndex(batchPsd, idx).text!.transform!;
    assertTransformClose(`L01 camada ${idx}`, ti, tb);
  }
  assert.deepEqual(
    [...(batchRes.warnings ?? [])].sort(),
    [...(indRes.warnings ?? [])].sort(),
    `L01: avisos iguais (individual=${JSON.stringify(indRes.warnings ?? [])} lote=${JSON.stringify(batchRes.warnings ?? [])})`
  );
  // O PSD do lote também carrega os metadados de procedência.
  assert.equal(readSkaleeMetadataFromPsd(batchPsd).status, 'ok', 'L01: PSD do lote carrega metadados do Skalee');
  assert.equal(readSkaleeMetadataFromPsd(indPsd).status, 'ok', 'L01: PSD individual carrega metadados do Skalee');
});



test('P27. Guarda F-03: campos de caixa com hasBoxPrice=false são ignorados pelo motor', { skip: !HAS_FIXTURE }, async () => {
  const { artwork, source } = fixtureArtworkAndSource();
  const clean: AppPayloadOpts = { posterModel: 'oferta', whole: '8', fraction: '95', hasBoxPrice: false };
  const dirty: AppPayloadOpts = { ...clean, boxQuantity: 12, boxWhole: '107', boxFraction: '40' };
  // Exportação direta: o payload "sujo" (campos de caixa preenchidos com a
  // caixa desligada) deve produzir a MESMA geometria do payload limpo —
  // antes da guarda, a presença de boxWhole/boxFraction ligava a geometria
  // de caixa e aplicava a escala de grupo 0,64 sobre o preço unitário.
  const ref = await exportFromArtwork(artwork, new Uint8Array(source), 'C:/fake/p27-ref.psd', clean);
  const got = await exportFromArtwork(artwork, new Uint8Array(source), 'C:/fake/p27-dirty.psd', dirty);
  assertChainStable('P27 limpo×sujo', readExported(ref), readExported(got), ['8', '95', ', ', '350G'], { '350G': 12 });
  // Cadeia de reimportação com o payload sujo: bit-estável entre ciclos,
  // sem o encolhimento ×0,64 por ciclo medido no achado F-03.
  let current = got;
  let prev = readExported(got);
  for (let cycle = 2; cycle <= 5; cycle++) {
    const { artwork: reArtwork } = await reimportArtwork(current, `p27-e${cycle - 1}.psd`);
    current = await exportFromArtwork(reArtwork, current, `C:/fake/p27-e${cycle}.psd`, dirty);
    const snap = readExported(current);
    assertChainStable(`P27 E${cycle - 1}×E${cycle}`, prev, snap, ['8', '95', ', ', '350G'], { '350G': 12 });
    prev = snap;
  }
});

// ============================================================================
// P28–P40 — Homologação V4 (2026-12-10): F-03 (defesa do motor contra campos
// residuais de caixa) e F-04 (paridade individual × lote).
//
// Correspondência com a numeração do Lucas no protocolo V4:
//   Lucas P27 (oferta c/ residuais)      → P27 desta suíte (já existia)
//   Lucas P28 (destaque c/ residuais)    → P28
//   Lucas P29 (vencimento c/ residuais)  → P29
//   Lucas P30 (alternância caixa/oferta) → P30
//   Lucas P31 (5 ciclos contraditórios)  → P31
//   Lucas P32 (individual × lote c/ res.)→ P32
//   Lucas P33 (caixa legítimo funciona)  → P33
//   Lucas P34 (retorno à caixa preserva) → P34
//   Lucas P35 (Red Bull ind × lote)      → P35
//   Lucas P36 (rotação + skew)           → P36
//   Lucas P37 (escala não uniforme)      → P37
//   Lucas P38 (troca de preço rotac.)    → P38
//   Lucas P39 (exportações repetidas)    → P39
//   Lucas P40 (todos os PSDs reais)      → P40
// ============================================================================

const RED_BULL_473_PSD = join(FIXTURE_DIR, 'ENERG_TICO_RED_BULL_TRADICIONAL_-_SABORES_473ML.psd');
const GUARANA_ZERO_PSD = join(FIXTURE_DIR, 'REFRIGERANTE_GUARAN__ANTARCTICA_ZERO_350ML.psd');
const H2OH_PSD = join(FIXTURE_DIR, 'REFRIGERANTE_H2OH_500ML.psd');
const SUKITA_PSD = join(FIXTURE_DIR, 'REFRIGERANTE_SUKITA_SABORES_2L.psd');
const HAS_SUKITA = existsSync(SUKITA_PSD);

async function artworkFromPsdFile(path: string, name: string) {
  const { analyzePsd, buildArtwork } = await import('../src/features/psd/importer');
  const raw = readFileSync(path);
  const buffer = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
  const analysis = await analyzePsd(buffer, name);
  const artwork = buildArtwork(analysis, analysis.suggested, analysis.templateSuggested, analysis.boxSuggested);
  return { analysis, artwork, buffer, bytes: new Uint8Array(raw) };
}

function findTextDeepOrNull(psd: Psd, text: string): Layer | null {
  let found: Layer | null = null;
  const walk = (nodes: Layer[] | undefined): void => {
    if (!nodes || found) return;
    for (const node of nodes) {
      if ((node.text?.text ?? '') === text) { found = node; return; }
      if (node.children) walk(node.children);
      if (found) return;
    }
  };
  walk(psd.children);
  return found;
}

/**
 * Job de lote no formato REAL do ScantechCreator (ScantechCreator.tsx):
 * inclui titleLayerId/complementLayerId e a geometria do artwork (L-01).
 * É este formato — e não um job reduzido — que define a paridade de
 * produção entre lote e individual (achado F-04 da V4).
 */
async function exportBatchReal(
  artwork: ImportedArtwork,
  sourceBytes: Uint8Array,
  whole: string,
  fraction: string
): Promise<{ res: any; bytes: Uint8Array }> {
  let captured: Uint8Array | null = null;
  const io: ScantechDirectExportIo = {
    readSourcePsd: async () => bytesToAb(sourceBytes),
    writeOutputPsd: async (_out, _src, bytes) => { captured = bytes; return { fileSize: bytes.length }; },
  };
  const part = (role: string) => artwork.priceParts.find(p => p.role === role);
  const tPart = (role: string) => artwork.templateParts?.find(p => p.role === role);
  const job = {
    itemId: 'v4', f7: '12345', description: 'HOMOLOGACAO V4',
    sourcePsdPath: 'C:/fake/v4-fonte.psd', outputPsdPath: 'C:/fake/v4-lote.psd',
    wholeLayerId: part('whole')!.layerId, fractionLayerId: part('fraction')!.layerId,
    decimalLayerId: part('decimal')?.layerId, fractionRuleLayerId: part('fractionRule')?.layerId,
    validityLayerId: part('validity')?.layerId ?? null,
    titleLayerId: tPart('title')?.layerId ?? null,
    complementLayerId: tPart('complement')?.layerId ?? null,
    wholeValue: whole, fractionValue: fraction, validityText: null,
    rotateDeltaDeg: 0, skewDeltaDeg: 0, horizontalScale: 1, normalizedTransform: null,
    allowSamePath: true,
    layerAdjustments: extractLayerAdjustmentsFromArtwork(artwork),
    artworkBounds: extractArtworkPartBounds(artwork),
    artworkTransforms: extractArtworkPartTransforms(artwork),
    artworkOriginalTexts: extractArtworkOriginalTexts(artwork),
  } as unknown as ScantechExportJob;
  const res = await executeScantechDirectExportJob(job, io);
  assert.equal(res.ok, true, res.error ?? '');
  assert.ok(captured, 'lote deve gravar os bytes do PSD');
  return { res, bytes: captured! };
}

function withWholeAdjustment(artwork: ImportedArtwork, adjustment: Record<string, unknown>): ImportedArtwork {
  return {
    ...artwork,
    priceParts: artwork.priceParts.map(p =>
      p.role === 'whole' ? { ...p, adjustments: { ...(p.adjustments ?? {}), ...adjustment } as any } : p
    ),
  } as ImportedArtwork;
}

const RESIDUOS_CAIXA = { boxQuantity: 12, boxWhole: '107', boxFraction: '40' } as const;

// ---- F-03: campos residuais de caixa com hasBoxPrice=false ------------------

test('P28. Destaque com campos residuais de caixa = destaque limpo (F-03)', { skip: !HAS_FIXTURE }, async () => {
  const { artwork, source } = fixtureArtworkAndSource();
  const clean: AppPayloadOpts = { posterModel: 'destaque', whole: '8', fraction: '95', hasBoxPrice: false };
  const dirty: AppPayloadOpts = { ...clean, ...RESIDUOS_CAIXA };
  const ref = await exportFromArtwork(artwork, new Uint8Array(source), 'C:/fake/p28-limpo.psd', clean);
  const got = await exportFromArtwork(artwork, new Uint8Array(source), 'C:/fake/p28-sujo.psd', dirty);
  // Antes da guarda, boxWhole presente DESLIGAVA o layout de destaque
  // (condição !boxWhole && !boxFraction) e ligava o bloco de caixa.
  assertChainStable('P28 destaque limpo×sujo', readExported(ref), readExported(got), ['8', '95', ', ', '350G'], { '350G': 12 });
});

test('P29. Vencimento (rodapé) com campos residuais de caixa = vencimento limpo (F-03)', { skip: !HAS_GUARANA }, async () => {
  const { artwork, buffer } = await artworkFromPsdFile(GUARANA_PSD, 'REFRIGERANTE_GUARAN__ANTARCTICA_LATA_350ML.psd');
  const validityPart = artwork.priceParts.find(p => p.role === 'validity');
  const base = appPayloadFromArtwork(artwork, buffer, 'C:/fake/p29.psd', {
    posterModel: 'oferta', whole: '2', fraction: '99', hasBoxPrice: false,
  }) as any;
  base.validityText = 'OFERTA VÁLIDA ATÉ 13 / 12';
  base.roles = { ...base.roles, validityLayerId: validityPart?.layerId };
  const cleanRes = await exportDerivedPsdDirect({ ...base, outputPsdPath: 'C:/fake/p29-limpo.psd' });
  assert.equal(cleanRes.ok, true, cleanRes.ok ? '' : cleanRes.error);
  const dirtyRes = await exportDerivedPsdDirect({
    ...base, outputPsdPath: 'C:/fake/p29-sujo.psd',
    boxQuantity: RESIDUOS_CAIXA.boxQuantity, boxWhole: RESIDUOS_CAIXA.boxWhole, boxFraction: RESIDUOS_CAIXA.boxFraction,
  });
  assert.equal(dirtyRes.ok, true, dirtyRes.ok ? '' : dirtyRes.error);
  const cleanPsd = readExported(cleanRes.bytes!);
  const dirtyPsd = readExported(dirtyRes.bytes!);
  // O rodapé de vencimento existe e é idêntico nos dois (o resíduo não pode
  // suprimir nem deslocar o rodapé).
  const footerClean = findTextDeepOrNull(cleanPsd, 'VENCIMENTO 13/12');
  const footerDirty = findTextDeepOrNull(dirtyPsd, 'VENCIMENTO 13/12');
  assert.ok(footerClean && footerDirty, 'P29: rodapé VENCIMENTO 13/12 presente nas duas exportações');
  assertChainStable('P29 preço limpo×sujo', cleanPsd, dirtyPsd, ['2', '99']);
});

test('P30. Alternância repetida caixa → oferta (sujo) → caixa: geometria preservada (F-03)', { skip: !HAS_FIXTURE }, async () => {
  const { artwork, source } = fixtureArtworkAndSource();
  const e1 = await exportFixtureCaixa(source, artwork, 'C:/fake/p30-e1.psd');
  const ofertaLimpa: AppPayloadOpts = { posterModel: 'oferta', whole: '8', fraction: '95', hasBoxPrice: false };
  const ofertaSuja: AppPayloadOpts = { ...ofertaLimpa, ...RESIDUOS_CAIXA };
  for (let round = 1; round <= 2; round++) {
    const fonteAtual = round === 1 ? e1 : await exportFixtureCaixa(source, artwork, 'C:/fake/p30-base.psd');
    const { artwork: artCaixa } = await reimportArtwork(fonteAtual, `p30-r${round}.psd`);
    const refOferta = await exportFromArtwork(artCaixa, fonteAtual, `C:/fake/p30-r${round}-oferta-limpa.psd`, ofertaLimpa);
    const gotOferta = await exportFromArtwork(artCaixa, fonteAtual, `C:/fake/p30-r${round}-oferta-suja.psd`, ofertaSuja);
    assertChainStable(`P30 rodada ${round} oferta limpa×suja`, readExported(refOferta), readExported(gotOferta), ['8', '95', ', ', '350G'], { '350G': 12 });
    // Volta à caixa a partir da oferta suja: a faixa renasce idêntica à E1.
    const { artwork: artOferta } = await reimportArtwork(gotOferta, `p30-r${round}-oferta.psd`);
    const volta = await exportFromArtwork(artOferta, gotOferta, `C:/fake/p30-r${round}-volta.psd`, {
      posterModel: 'caixa', whole: '8', fraction: '95', hasBoxPrice: true, ...RESIDUOS_CAIXA,
    });
    assertChainStable(`P30 rodada ${round} volta à caixa × E1`, readExported(e1), readExported(volta), CHAIN_TEXT_LAYERS);
  }
});

test('P31. Cinco ciclos alternando oferta/destaque com payload contraditório = cadeia limpa (F-03)', { skip: !HAS_FIXTURE }, async () => {
  const { artwork, source } = fixtureArtworkAndSource();
  const modes: Array<'oferta' | 'destaque'> = ['destaque', 'oferta', 'destaque', 'oferta', 'destaque'];
  let cleanBytes: Uint8Array | null = null;
  let dirtyBytes: Uint8Array | null = null;
  let cleanArt = artwork;
  let dirtyArt = artwork;
  let cleanSrc = new Uint8Array(source);
  let dirtySrc = new Uint8Array(source);
  for (let i = 0; i < modes.length; i++) {
    const mode = modes[i];
    const cleanOpts: AppPayloadOpts = { posterModel: mode, whole: '8', fraction: '95', hasBoxPrice: false };
    const dirtyOpts: AppPayloadOpts = { ...cleanOpts, ...RESIDUOS_CAIXA };
    cleanBytes = await exportFromArtwork(cleanArt, cleanSrc, `C:/fake/p31-limpo-${i}.psd`, cleanOpts);
    dirtyBytes = await exportFromArtwork(dirtyArt, dirtySrc, `C:/fake/p31-sujo-${i}.psd`, dirtyOpts);
    assertChainStable(`P31 ciclo ${i + 1} (${mode}) limpo×sujo`, readExported(cleanBytes), readExported(dirtyBytes), ['8', '95', ', ', '350G'], { '350G': 12 });
    if (i < modes.length - 1) {
      cleanArt = (await reimportArtwork(cleanBytes, `p31-limpo-${i}.psd`)).artwork;
      dirtyArt = (await reimportArtwork(dirtyBytes, `p31-sujo-${i}.psd`)).artwork;
      cleanSrc = cleanBytes;
      dirtySrc = dirtyBytes;
    }
  }
});

test('P32. Individual sujo × individual limpo × lote após reimportação (F-03)', { skip: !HAS_FIXTURE }, async () => {
  const { artwork, source } = fixtureArtworkAndSource();
  const e1 = await exportFixtureCaixa(source, artwork, 'C:/fake/p32-e1.psd');
  const { artwork: reArtwork } = await reimportArtwork(e1, 'p32-e1.psd');
  const cleanOpts: AppPayloadOpts = { posterModel: 'oferta', whole: '8', fraction: '95', hasBoxPrice: false };
  const dirtyOpts: AppPayloadOpts = { ...cleanOpts, ...RESIDUOS_CAIXA };
  const cleanRes = await exportDerivedPsdDirect(appPayloadFromArtwork(reArtwork, bytesToAb(e1), 'C:/fake/p32-limpo.psd', cleanOpts) as any);
  assert.equal(cleanRes.ok, true, cleanRes.ok ? '' : cleanRes.error);
  const dirtyRes = await exportDerivedPsdDirect(appPayloadFromArtwork(reArtwork, bytesToAb(e1), 'C:/fake/p32-sujo.psd', dirtyOpts) as any);
  assert.equal(dirtyRes.ok, true, dirtyRes.ok ? '' : dirtyRes.error);
  assertChainStable('P32 individual limpo×sujo', readExported(cleanRes.bytes!), readExported(dirtyRes.bytes!), ['8', '95', ', ', '350G'], { '350G': 12 });
  assert.deepEqual([...(dirtyRes.warnings ?? [])].sort(), [...(cleanRes.warnings ?? [])].sort(), 'P32: avisos do individual sujo = limpo');

  const lote = await exportBatchReal(reArtwork, e1, '8', '95');
  const cleanPsd = readExported(cleanRes.bytes!);
  const lotePsd = readExported(lote.bytes);
  for (const name of ['8', '95']) {
    assertTransformClose(`P32 lote × individual "${name}"`, findLayerDeep(cleanPsd, name).text!.transform!, findLayerDeep(lotePsd, name).text!.transform!);
  }
  assert.deepEqual([...(lote.res.warnings ?? [])].sort(), [...(cleanRes.warnings ?? [])].sort(), 'P32: avisos do lote = individual');
});

test('P33. Modo caixa legítimo continua funcionando após a guarda (F-03)', { skip: !HAS_FIXTURE }, async () => {
  const { artwork, source } = fixtureArtworkAndSource();
  const caixa = await exportFixtureCaixa(source, artwork, 'C:/fake/p33-caixa.psd');
  const caixaPsd = readExported(caixa);
  for (const texto of ['107', '40', 'CAIXA COM ', '12 UND. ']) {
    assert.ok(findTextDeepOrNull(caixaPsd, texto), `P33: faixa da caixa contém "${texto}"`);
  }
  const oferta = await exportFromArtwork(artwork, new Uint8Array(source), 'C:/fake/p33-oferta.psd', {
    posterModel: 'oferta', whole: '8', fraction: '95', hasBoxPrice: false,
  });
  const ofertaPsd = readExported(oferta);
  assert.equal(findTextDeepOrNull(ofertaPsd, 'CAIXA COM '), null, 'P33: oferta NÃO tem faixa de caixa');
  assert.equal(findTextDeepOrNull(ofertaPsd, '12 UND. '), null, 'P33: oferta NÃO tem quantidade da caixa');
});

test('P34. Retorno ao modo caixa preserva as configurações do usuário (F-03)', { skip: !HAS_FIXTURE }, async () => {
  const { switchPosterModel } = await import('../src/features/psd/templateService');
  const { resolveEffectiveBoxPriceCents } = await import('../src/features/cartazes/boxPrice');
  const docOriginal = deserialize(readFileSync(FIXTURE_SKCARTAZ, 'utf8'));
  const prod0: any = docOriginal.product;
  assert.equal(prod0.hasBoxPrice, true, 'P34: fixture começa em caixa');
  const docOferta: any = await switchPosterModel(docOriginal, 'oferta');
  assert.equal(docOferta.product.hasBoxPrice, false, 'P34: oferta desliga a caixa');
  assert.equal(docOferta.product.boxPriceCents, prod0.boxPriceCents, 'P34: boxPriceCents NÃO é destruído ao sair da caixa');
  assert.equal(docOferta.product.boxQuantity, prod0.boxQuantity, 'P34: boxQuantity preservada');
  const reaberto: any = deserialize(serialize(docOferta));
  const docVolta: any = await switchPosterModel(reaberto, 'caixa');
  assert.equal(docVolta.product.hasBoxPrice, true, 'P34: retorno reativa a caixa');
  assert.equal(docVolta.product.boxQuantity, prod0.boxQuantity, 'P34: quantidade restaurada');
  assert.equal(
    resolveEffectiveBoxPriceCents(docVolta.product),
    resolveEffectiveBoxPriceCents(prod0),
    'P34: preço efetivo da caixa idêntico ao original após ida e volta'
  );
  // E a exportação da volta reproduz a faixa original.
  const { artwork, source } = fixtureArtworkAndSource();
  const volta = await exportFromArtwork(docVolta.layout.artwork as ImportedArtwork, new Uint8Array(source), 'C:/fake/p34-volta.psd', {
    posterModel: 'caixa', whole: '8', fraction: '95', hasBoxPrice: true,
    boxQuantity: docVolta.product.boxQuantity,
    boxWhole: String(Math.floor(resolveEffectiveBoxPriceCents(docVolta.product)! / 100)),
    boxFraction: String(resolveEffectiveBoxPriceCents(docVolta.product)! % 100).padStart(2, '0'),
  });
  const original = await exportFixtureCaixa(source, artwork, 'C:/fake/p34-original.psd');
  assertChainStable('P34 volta à caixa × exportação original', readExported(original), readExported(volta), CHAIN_TEXT_LAYERS);
});

// ---- F-04: paridade individual × lote (job no formato real) -----------------

test('P35. Red Bull 250: individual × lote idênticos com o job real (F-04)', { skip: !HAS_RED_BULL }, async () => {
  const { artwork, bytes } = await artworkFromPsdFile(RED_BULL_250_PSD, 'ENERG_TICO_RED_BULL_TRADICIONAL_-_SABORES_250ML.psd');
  // Fonte original da loja.
  const indRes = await exportDerivedPsdDirect(appPayloadFromArtwork(artwork, bytesToAb(bytes), 'C:/fake/p35-ind.psd', {
    posterModel: 'oferta', whole: '11', fraction: '99', hasBoxPrice: false,
  }) as any);
  assert.equal(indRes.ok, true, indRes.ok ? '' : indRes.error);
  const lote = await exportBatchReal(artwork, bytes, '11', '99');
  assertChainStable('P35 fonte original', readExported(indRes.bytes!), readExported(lote.bytes), ['11', '99']);
  assert.deepEqual([...(lote.res.warnings ?? [])].sort(), [...(indRes.warnings ?? [])].sort(), 'P35: avisos iguais (fonte original)');
  // Fonte = E1 (PSD já exportado uma vez — o cenário exato da medição da V3).
  const { artwork: artE1 } = await reimportArtwork(indRes.bytes!, 'p35-e1.psd');
  const ind2Res = await exportDerivedPsdDirect(appPayloadFromArtwork(artE1, bytesToAb(indRes.bytes!), 'C:/fake/p35-ind2.psd', {
    posterModel: 'oferta', whole: '11', fraction: '99', hasBoxPrice: false,
  }) as any);
  assert.equal(ind2Res.ok, true, ind2Res.ok ? '' : ind2Res.error);
  const lote2 = await exportBatchReal(artE1, indRes.bytes!, '11', '99');
  assertChainStable('P35 fonte E1', readExported(ind2Res.bytes!), readExported(lote2.bytes), ['11', '99']);
  assert.deepEqual([...(lote2.res.warnings ?? [])].sort(), [...(ind2Res.warnings ?? [])].sort(), 'P35: avisos iguais (fonte E1)');
});

test('P36. Inteiro com rotação manual sobre rotação/skew nativos: paridade ind × lote (F-04)', { skip: !HAS_RED_BULL }, async () => {
  const { artwork, bytes } = await artworkFromPsdFile(RED_BULL_250_PSD, 'ENERG_TICO_RED_BULL_TRADICIONAL_-_SABORES_250ML.psd');
  const ajustado = withWholeAdjustment(artwork, { rotation: 20 });
  const indRes = await exportDerivedPsdDirect(appPayloadFromArtwork(ajustado, bytesToAb(bytes), 'C:/fake/p36-ind.psd', {
    posterModel: 'oferta', whole: '11', fraction: '99', hasBoxPrice: false,
  }) as any);
  assert.equal(indRes.ok, true, indRes.ok ? '' : indRes.error);
  const lote = await exportBatchReal(ajustado, bytes, '11', '99');
  assertChainStable('P36 rotação+skew', readExported(indRes.bytes!), readExported(lote.bytes), ['11', '99']);
});

test('P37. Inteiro com escala não uniforme (scaleX 1,25 / scaleY 0,8): paridade ind × lote (F-04)', { skip: !HAS_RED_BULL }, async () => {
  const { artwork, bytes } = await artworkFromPsdFile(RED_BULL_250_PSD, 'ENERG_TICO_RED_BULL_TRADICIONAL_-_SABORES_250ML.psd');
  const ajustado = withWholeAdjustment(artwork, { scaleX: 1.25, scaleY: 0.8 });
  const indRes = await exportDerivedPsdDirect(appPayloadFromArtwork(ajustado, bytesToAb(bytes), 'C:/fake/p37-ind.psd', {
    posterModel: 'oferta', whole: '11', fraction: '99', hasBoxPrice: false,
  }) as any);
  assert.equal(indRes.ok, true, indRes.ok ? '' : indRes.error);
  const lote = await exportBatchReal(ajustado, bytes, '11', '99');
  assertChainStable('P37 escala não uniforme', readExported(indRes.bytes!), readExported(lote.bytes), ['11', '99']);
});

test('P38. Troca de preço em template rotacionado (11,99 → 9,90): paridade ind × lote (F-04)', { skip: !HAS_RED_BULL }, async () => {
  const { artwork, bytes } = await artworkFromPsdFile(RED_BULL_250_PSD, 'ENERG_TICO_RED_BULL_TRADICIONAL_-_SABORES_250ML.psd');
  const indRes = await exportDerivedPsdDirect(appPayloadFromArtwork(artwork, bytesToAb(bytes), 'C:/fake/p38-ind.psd', {
    posterModel: 'oferta', whole: '9', fraction: '90', hasBoxPrice: false,
  }) as any);
  assert.equal(indRes.ok, true, indRes.ok ? '' : indRes.error);
  const lote = await exportBatchReal(artwork, bytes, '9', '90');
  // Os NOMES das camadas não mudam com o texto ('11'/'99' exibem '9'/'90').
  assertChainStable('P38 troca de preço', readExported(indRes.bytes!), readExported(lote.bytes), ['11', '99']);
  assert.equal((findLayerDeep(readExported(lote.bytes), '11').text?.text ?? '').trim(), '9', 'P38: lote aplicou o novo inteiro');
});

test('P39. Exportações repetidas do mesmo PSD: determinismo nos dois fluxos (F-04)', { skip: !HAS_RED_BULL }, async () => {
  const { artwork, bytes } = await artworkFromPsdFile(RED_BULL_250_PSD, 'ENERG_TICO_RED_BULL_TRADICIONAL_-_SABORES_250ML.psd');
  const inds: Psd[] = [];
  for (let i = 0; i < 3; i++) {
    const r = await exportDerivedPsdDirect(appPayloadFromArtwork(artwork, bytesToAb(bytes), `C:/fake/p39-ind-${i}.psd`, {
      posterModel: 'oferta', whole: '11', fraction: '99', hasBoxPrice: false,
    }) as any);
    assert.equal(r.ok, true, r.ok ? '' : r.error);
    inds.push(readExported(r.bytes!));
  }
  const lotes: Psd[] = [];
  for (let i = 0; i < 3; i++) {
    const l = await exportBatchReal(artwork, bytes, '11', '99');
    lotes.push(readExported(l.bytes));
  }
  assertChainStable('P39 individual 1×2', inds[0], inds[1], ['11', '99']);
  assertChainStable('P39 individual 1×3', inds[0], inds[2], ['11', '99']);
  assertChainStable('P39 lote 1×2', lotes[0], lotes[1], ['11', '99']);
  assertChainStable('P39 lote 1×3', lotes[0], lotes[2], ['11', '99']);
  assertChainStable('P39 individual × lote', inds[0], lotes[0], ['11', '99']);
});

test('P40. Todos os PSDs reais da loja: tinta e transforms ind × lote (F-04)', async () => {
  const arquivos: Array<{ nome: string; caminho: string }> = [
    { nome: 'achocolatado_em_p__3_cora__es_LATA_350g.psd', caminho: FIXTURE_PSD },
    { nome: 'ENERG_TICO_RED_BULL_TRADICIONAL_-_SABORES_250ML.psd', caminho: RED_BULL_250_PSD },
    { nome: 'ENERG_TICO_RED_BULL_TRADICIONAL_-_SABORES_473ML.psd', caminho: RED_BULL_473_PSD },
    { nome: 'REFRIGERANTE_GUARAN__ANTARCTICA_LATA_350ML.psd', caminho: GUARANA_PSD },
    { nome: 'REFRIGERANTE_GUARAN__ANTARCTICA_ZERO_350ML.psd', caminho: GUARANA_ZERO_PSD },
    { nome: 'REFRIGERANTE_H2OH_500ML.psd', caminho: H2OH_PSD },
    { nome: 'REFRIGERANTE_SUKITA_SABORES_2L.psd', caminho: SUKITA_PSD },
  ];
  let aplicados = 0;
  for (const arq of arquivos) {
    if (!existsSync(arq.caminho)) { console.log(`[P40] ausente: ${arq.nome}`); continue; }
    const { analysis, artwork, bytes } = await artworkFromPsdFile(arq.caminho, arq.nome);
    const wholePart = artwork.priceParts.find(p => p.role === 'whole');
    const fractionPart = artwork.priceParts.find(p => p.role === 'fraction');
    if (!wholePart || !fractionPart) { console.log(`[P40] sem partes de preço mapeadas: ${arq.nome}`); continue; }
    const wholeText = String(wholePart.originalText ?? '').replace(/\D/g, '');
    const fractionText = String(fractionPart.originalText ?? '').replace(/\D/g, '');
    const wholeName = analysis.runtime.get(analysis.suggested.whole!)?.name ?? wholeText;
    const fractionName = analysis.runtime.get(analysis.suggested.fraction!)?.name ?? fractionText;
    const indRes = await exportDerivedPsdDirect(appPayloadFromArtwork(artwork, bytesToAb(bytes), `C:/fake/p40-ind.psd`, {
      posterModel: 'oferta', whole: wholeText, fraction: fractionText, hasBoxPrice: false,
    }) as any);
    assert.equal(indRes.ok, true, `${arq.nome}: ${indRes.ok ? '' : indRes.error}`);
    const lote = await exportBatchReal(artwork, bytes, wholeText, fractionText);
    assertChainStable(`P40 ${arq.nome}`, readExported(indRes.bytes!), readExported(lote.bytes), [wholeName, fractionName]);
    assert.deepEqual([...(lote.res.warnings ?? [])].sort(), [...(indRes.warnings ?? [])].sort(), `P40 ${arq.nome}: avisos iguais`);
    console.log(`[P40] OK: ${arq.nome} (inteiro "${wholeText}", fração "${fractionText}")`);
    aplicados++;
  }
  assert.ok(aplicados >= 5, `P40: ao menos 5 PSDs reais exercitados (obtidos ${aplicados})`);
});

// ---------------------------------------------------------------------------
// P41–P45 — Correção da FAIXA VIRTUAL do modo caixa (2026-12-11, autorizada
// pelo Lucas): a síntese de buildDynamicBoxParts usava tamanhos fixos por
// canvas e escala isotrópica; as proporções passam a ser as do template
// oficial (modelo_caixa.psd): vírgula com fonte pelo sy do template e
// centro fixo em relação à régua, rótulo "CAIXA COM" comprimido (sx/sy
// ≈ 0,5009) sem colidir com o preço, quantidade "12 UND." com sx/sy
// ≈ 0,7349. Inteiro e fração da faixa NÃO mudam. Os testes usam a fixture
// real SEM os ajustes manuais do operador (que são preservados pelo app e
// se aplicam sobre a nova base — ver P45b).
// Alvos no canvas 1179×1770 (template × u, u = 1,3307):
//   vírgula: transform (4,838; 4,592), tinta ≈ 35×48 (antes 15×20)
//   rótulo:  transform (1,017; 2,029), tinta ≈ 278×76 (antes 455×60)
//   quantid.: transform (1,862; 2,534), tinta ≈ 269×105 no Photoshop
//             (neste ambiente, sem a fonte Impact, o bitmap embutido lê
//             262×87 — a geometria TySh é a referência estável)
// ---------------------------------------------------------------------------

function fixtureArtworkSemAjustesDaFaixa(): { artwork: ImportedArtwork; source: ArrayBuffer } {
  const { artwork, source } = fixtureArtworkAndSource();
  const clone = JSON.parse(JSON.stringify(artwork)) as ImportedArtwork;
  for (const part of clone.boxParts ?? []) delete (part as any).adjustments;
  return { artwork: clone, source };
}

function transformScale(layer: Layer): { sx: number; sy: number } {
  const t = layer.text!.transform!;
  return { sx: Math.hypot(t[0], t[1]), sy: Math.hypot(t[2], t[3]) };
}

test('P41. Faixa virtual: vírgula da caixa com a proporção do modelo (fonte e centro)', { skip: !HAS_FIXTURE }, async () => {
  const { artwork, source } = fixtureArtworkSemAjustesDaFaixa();
  const res = await exportDerivedPsdDirect(fixtureCaixaPayload(source.slice(0), artwork, 'C:/fake/p41.psd') as any);
  assert.equal(res.ok, true, res.ok ? '' : res.error);
  const psd = readPsd(toArrayBuffer(Buffer.from(res.bytes!)), { throwForMissingFeatures: false });
  const comma = findLayerDeep(psd, ',  cópia 3');
  const { sx, sy } = transformScale(comma);
  // Expansão horizontal (regra 2026-12-11, posterior a esta calibração):
  // a faixa virtual nasce dos dados e, sem ajustes manuais, o conjunto da
  // caixa EXPANDE — o sx final é o sx do template × fator de expansão.
  // A proporção do modelo é conferida SOB a expansão (sx ÷ fator) e o sy
  // (fonte) permanece intocado, pois a regra não muda alturas.
  const f = res.expansion?.box.factor ?? 1;
  assert.ok(f > 1, `P41: conjunto da caixa deve expandir nesta exportação (fator=${f})`);
  assert.ok(Math.abs(sx / f - 4.838) <= 0.15 && Math.abs(sy - 4.592) <= 0.15,
    `P41: transform da vírgula deve ser o do template × u sob a expansão (sx=${sx.toFixed(3)}, sy=${sy.toFixed(3)}, fator=${f.toFixed(3)})`);
  const ink = layerInkBox(comma);
  const inkW = ink ? ink.right - ink.left : 0;
  const inkH = ink ? ink.bottom - ink.top : 0;
  assert.ok(ink && inkW / f >= 29 && inkW / f <= 42 && inkH >= 40 && inkH <= 56,
    `P41: tinta da vírgula ≈35×48 sob a expansão (antes 15×20); obtido ${ink ? `${inkW}x${inkH}` : 'null'} com fator ${f.toFixed(3)}`);
  // Centro da tinta a ~30px da borda esquerda da régua (0,02566 × largura):
  // sob a expansão em torno do pivô do conjunto, a DISTÂNCIA centro↔régua
  // escala pelo mesmo fator.
  const ruleBox = knotExtremes(findLayerDeep(psd, 'Rectangle 3 cópia 2'));
  assert.ok(ruleBox, 'P41: régua da fração da caixa deve ter knots');
  const centro = ink!.left + inkW / 2;
  assert.ok(Math.abs(centro - (ruleBox!.left + 30 * f)) <= 8 * f + 2,
    `P41: centro da vírgula ≈ régua+30×fator (centro=${centro.toFixed(1)}, régua=${ruleBox!.left}, fator=${f.toFixed(3)})`);
});

test('P42. Faixa virtual: rótulo "CAIXA COM" comprimido e sem colisão com o preço', { skip: !HAS_FIXTURE }, async () => {
  const { artwork, source } = fixtureArtworkSemAjustesDaFaixa();
  const e1 = await exportFixtureCaixa(source, artwork, 'C:/fake/p42.psd');
  const psd = readPsd(toArrayBuffer(Buffer.from(e1)), { throwForMissingFeatures: false });
  const label = findLayerDeep(psd, 'CAIXA COM ');
  const { sx, sy } = transformScale(label);
  assert.ok(Math.abs(sx - 1.017) <= 0.06 && Math.abs(sy - 2.029) <= 0.06,
    `P42: transform do rótulo deve ser o do template × u (sx=${sx.toFixed(3)}, sy=${sy.toFixed(3)})`);
  const ink = layerInkBox(label);
  const inkW = ink ? ink.right - ink.left : 0;
  const inkH = ink ? ink.bottom - ink.top : 0;
  assert.ok(ink && inkW >= 255 && inkW <= 315 && inkH >= 64 && inkH <= 88,
    `P42: tinta do rótulo ≈278×76 (antes 455×60); obtido ${ink ? `${inkW}x${inkH}` : 'null'}`);
  const wholeInk = layerInkBox(findLayerDeep(psd, '46'));
  assert.ok(ink && wholeInk && wholeInk.left - ink.right >= 40,
    `P42: sem colisão — folga rótulo→preço ≥40px (obtido ${ink && wholeInk ? wholeInk.left - ink.right : 'null'})`);
});

test('P43. Faixa virtual: quantidade "12 UND." sem achatamento (sx/sy do modelo)', { skip: !HAS_FIXTURE }, async () => {
  const { artwork, source } = fixtureArtworkSemAjustesDaFaixa();
  const e1 = await exportFixtureCaixa(source, artwork, 'C:/fake/p43.psd');
  const psd = readPsd(toArrayBuffer(Buffer.from(e1)), { throwForMissingFeatures: false });
  const qty = findLayerDeep(psd, '12 UND. ');
  const { sx, sy } = transformScale(qty);
  assert.ok(Math.abs(sx - 1.862) <= 0.06 && Math.abs(sy - 2.534) <= 0.06,
    `P43: transform da quantidade deve ser o do template × u (sx=${sx.toFixed(3)}, sy=${sy.toFixed(3)})`);
  assert.ok(Math.abs(sx / sy - 0.7349) <= 0.04,
    `P43: razão sx/sy ≈ 0,7349 (antes 1,0 isotrópica); obtido ${(sx / sy).toFixed(4)}`);
  const ink = layerInkBox(qty);
  const inkW = ink ? ink.right - ink.left : 0;
  const inkH = ink ? ink.bottom - ink.top : 0;
  assert.ok(ink && inkW <= 290 && inkH >= 82,
    `P43: tinta da quantidade mais estreita e mais alta que os 313×77 antigos; obtido ${ink ? `${inkW}x${inkH}` : 'null'}`);
});

test('P44. Faixa virtual: geometria das partes dinâmicas calibrada (buildDynamicBoxParts)', { skip: !HAS_FIXTURE }, async () => {
  const { buildDynamicBoxParts } = await import('../src/components/editor/importedRenderer');
  const { artwork } = fixtureArtworkSemAjustesDaFaixa();
  const parts = buildDynamicBoxParts(artwork, {
    hasBoxPrice: true, boxPrice: '107,40', boxQuantity: 12, boxUnitLabel: 'UND.', boxPackageType: 'caixa',
  });
  const byRole = new Map(parts.map(p => [p.role, p]));
  const label = byRole.get('boxLabel')!;
  const qty = byRole.get('boxQuantity')!;
  const comma = byRole.get('boxDecimal')!;
  const whole = byRole.get('boxWhole')!;
  const rule = byRole.get('boxFractionRule')!;
  assert.equal(label.fontSize, 101, 'P44: fonte do rótulo = 50 × sy do template × u');
  assert.ok(Math.abs((label.horizontalScale ?? 1) - 0.5009) <= 0.01, 'P44: horizontalScale do rótulo ≈ 0,5009');
  assert.equal(qty.fontSize, 127, 'P44: fonte da quantidade = 50 × sy do template × u');
  assert.ok(Math.abs((qty.horizontalScale ?? 1) - 0.7349) <= 0.01, 'P44: horizontalScale da quantidade ≈ 0,7349');
  assert.equal(comma.fontSize, 230, 'P44: fonte da vírgula = 50 × sy do template × u');
  assert.ok(Math.abs((comma.horizontalScale ?? 1) - 1.0536) <= 0.01, 'P44: horizontalScale da vírgula ≈ 1,0536');
  const centroVirgula = (comma.bounds.left + comma.bounds.right) / 2;
  assert.ok(Math.abs(centroVirgula - rule.bounds.left - 30) <= 3,
    `P44: centro da vírgula = régua + 30 (obtido ${(centroVirgula - rule.bounds.left).toFixed(1)})`);
  assert.ok(label.bounds.right < whole.bounds.left,
    `P44: bounds do rótulo (${label.bounds.right}) não invadem o inteiro da caixa (${whole.bounds.left})`);
  // Inteiro e fração intactos
  assert.equal(whole.fontSize, 279, 'P44: fonte do inteiro inalterada');
  assert.equal(byRole.get('boxFraction')!.fontSize, 133, 'P44: fonte da fração inalterada');
});

function notWhiteInkBox(canvas: any, crop: { x0: number; y0: number; x1: number; y1: number }): { left: number; top: number; w: number; h: number } | null {
  const ctx = canvas.getContext('2d');
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity, count = 0;
  for (let y = crop.y0; y < crop.y1; y++) {
    for (let x = crop.x0; x < crop.x1; x++) {
      const i = (y * canvas.width + x) * 4;
      if (img.data[i + 3] > 32 && !(img.data[i] > 245 && img.data[i + 1] > 245 && img.data[i + 2] > 245)) {
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
        count++;
      }
    }
  }
  return count === 0 ? null : { left, top, w: right - left + 1, h: bottom - top + 1 };
}

test('P45. Faixa virtual: prévia acompanha a nova geometria (rótulo, vírgula, quantidade)', { skip: !HAS_FIXTURE }, async () => {
  const { drawImported } = await import('../src/components/editor/importedRenderer');
  const { Image: NapiImage } = await import('@napi-rs/canvas');
  const imageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'Image');
  Object.defineProperty(globalThis, 'Image', { configurable: true, value: NapiImage });
  try {
    const { artwork } = fixtureArtworkSemAjustesDaFaixa();
    const white = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=';
    const { buildDynamicBoxParts } = await import('../src/components/editor/importedRenderer');
    const isolated = async (keepRole: string) => {
      const synth = {
        ...artwork,
        staticBackground: white,
        originalPreview: white,
        priceParts: [],
        templateParts: [],
        layers: [],
        extraParts: [],
        boxParts: buildDynamicBoxParts(artwork, {
          hasBoxPrice: true, boxPrice: '107,40', boxQuantity: 12, boxUnitLabel: 'UND.', boxPackageType: 'caixa',
        }).map(p => ({ ...p, hidden: p.role !== keepRole })),
      } as unknown as ImportedArtwork;
      const canvas = createCanvas(1179, 1770) as any;
      await drawImported(canvas, synth, '8,95', 1179, 1770, undefined, {
        hasBoxPrice: true, boxPrice: '107,40', boxQuantity: 12, boxUnitLabel: 'UND.', boxPackageType: 'caixa',
      });
      return notWhiteInkBox(canvas, { x0: 0, y0: 1400, x1: 1179, y1: 1770 });
    };
    const labelInk = await isolated('boxLabel');
    assert.ok(labelInk && labelInk.w >= 255 && labelInk.w <= 315 && labelInk.h >= 64 && labelInk.h <= 88,
      `P45: prévia do rótulo ≈278×76; obtido ${labelInk ? `${labelInk.w}x${labelInk.h}` : 'null'}`);
    const qtyInk = await isolated('boxQuantity');
    assert.ok(qtyInk && qtyInk.w / qtyInk.h <= 4.1,
      `P45: prévia da quantidade sem achatamento — razão w/h ≤ 4,1 (antes ≈5,0); obtido ${qtyInk ? (qtyInk.w / qtyInk.h).toFixed(2) : 'null'}`);
    const commaInk = await isolated('boxDecimal');
    assert.ok(commaInk && commaInk.w >= 36 && commaInk.h >= 50,
      `P45: prévia da vírgula bem maior que os 22×30 antigos (sombra incluída); obtido ${commaInk ? `${commaInk.w}x${commaInk.h}` : 'null'}`);
  } finally {
    if (imageDescriptor) Object.defineProperty(globalThis, 'Image', imageDescriptor);
    else delete (globalThis as any).Image;
  }
});

// ---------------------------------------------------------------------------
// P46–P49 — EXPANSÃO HORIZONTAL dos conjuntos de preço (regra aprovada
// pelo Lucas em 2026-12-11): ocupação-alvo 92% da região, âncora no centro
// do conjunto, teto de distorção 0,95, teto absoluto 1,45, vírgula
// acompanha o grupo, ajuste manual suprime, nada na importação, registro
// nos metadados XMP v2 e idempotência no ciclo exportar → reimportar.
// ---------------------------------------------------------------------------

test('P46. Expansão: ciclo exportar → reimportar ×5 sem multiplicar o fator e sem deriva da fração (Sukita real)', { skip: !HAS_SUKITA }, async () => {
  // Fixture: Sukita 2L (preço original 7,19; o conjunto ocupa ~83% da
  // região, então a edição para 21,98 expande de verdade, fator ≈1,10).
  // O Guaraná Lata não serve aqui: o conjunto dele já ocupa 92,4% da
  // região e a regra, corretamente, devolve fator 1 (already-full).
  const { analysis, artwork, bytes } = await artworkFromPsdFile(
    SUKITA_PSD,
    'REFRIGERANTE_SUKITA_SABORES_2L.psd'
  );
  const { readSkaleeMetadataFromPsd } = await import('../src/features/scantech/skaleePsdMetadata');
  const wholePart = artwork.priceParts.find(p => p.role === 'whole');
  const fractionPart = artwork.priceParts.find(p => p.role === 'fraction');
  assert.ok(wholePart && fractionPart, 'P46: partes de preço mapeadas');
  const origWhole = (wholePart!.originalText ?? '').replace(/\D/g, '');
  const edited = origWhole === '21'
    ? { whole: '22', fraction: '98' }
    : { whole: '21', fraction: '98' };
  const wholeName = analysis.runtime.get(analysis.suggested.whole!)?.name ?? edited.whole;
  const fractionName = analysis.runtime.get(analysis.suggested.fraction!)?.name ?? edited.fraction;
  const opts = { posterModel: 'oferta', whole: edited.whole, fraction: edited.fraction, hasBoxPrice: false };

  const r1 = await exportDerivedPsdDirect(
    appPayloadFromArtwork(artwork, bytesToAb(bytes), 'C:/fake/p46-e1.psd', opts) as any
  );
  assert.equal(r1.ok, true, r1.ok ? '' : r1.error);
  const f1 = r1.expansion?.main.factor ?? 1;
  assert.ok(f1 > 1.05, `P46: preço editado (${edited.whole},${edited.fraction}) deve expandir; fator=${f1.toFixed(3)}`);
  const meta1 = readSkaleeMetadataFromPsd(readExported(r1.bytes!));
  assert.equal(meta1.status, 'ok', 'P46: PSD exportado deve carregar os metadados Skalee');
  if (meta1.status === 'ok') {
    assert.equal(meta1.metadata.version, 2, 'P46: metadados na versão 2 (com o registro da expansão)');
    assert.ok(Math.abs((meta1.metadata.expansion?.main ?? 0) - f1) < 0.001,
      `P46: fator registrado nos metadados (${meta1.metadata.expansion?.main}) = fator aplicado (${f1})`);
    assert.equal(meta1.metadata.expansion?.box, 1, 'P46: sem caixa, o registro da caixa é 1');
  }

  let currentBytes = r1.bytes!;
  // 5 ciclos (correção 2026-12-11, Ponto 2): a exceção de 6px da tinta
  // da fração no ciclo 3 foi REMOVIDA — a causa raiz era a trava
  // vertical reaplicada sobre o transform preservado da fração, que
  // encolhia ×0,99610 por ciclo (topo da tinta +2px/ciclo, sem
  // estabilizar). Com o rebase da fração a partir da geometria
  // original, TODOS os ciclos voltam à tolerância padrão de 2px do
  // assertChainStable, e o componente `a` da fração é conferido
  // explicitamente a cada ciclo (a deriva antiga o reduzia 0,034/ciclo).
  const e1FractionA = findLayerDeep(readExported(r1.bytes!), fractionName).text!.transform![0];
  for (let cycle = 2; cycle <= 5; cycle++) {
    const { artwork: reArtwork } = await reimportArtwork(currentBytes, `p46-e${cycle - 1}.psd`);
    const r = await exportDerivedPsdDirect(
      appPayloadFromArtwork(reArtwork, bytesToAb(currentBytes), `C:/fake/p46-e${cycle}.psd`, opts) as any
    );
    assert.equal(r.ok, true, r.ok ? '' : r.error);
    const f = r.expansion?.main.factor ?? 1;
    assert.ok(Math.abs(f - f1) < 0.005,
      `P46 ciclo ${cycle}: fator estável (${f.toFixed(3)} vs ${f1.toFixed(3)}) — sem multiplicação`);
    assertChainStable(
      `P46 E1×E${cycle}`,
      readExported(r1.bytes!),
      readExported(r.bytes!),
      [wholeName, fractionName]
    );
    const cycleFractionA = findLayerDeep(readExported(r.bytes!), fractionName).text!.transform![0];
    assert.ok(
      Math.abs(cycleFractionA - e1FractionA) <= 0.6,
      `P46 ciclo ${cycle}: componente a da fração sem deriva progressiva (E1=${e1FractionA.toFixed(4)} E${cycle}=${cycleFractionA.toFixed(4)})`
    );
    currentBytes = r.bytes!;
  }
});

test('P47. Expansão: espelho prévia × PSD com preço editado (Sukita real)', { skip: !HAS_SUKITA }, async () => {
  const { drawImported } = await import('../src/components/editor/importedRenderer');
  const { Image: NapiImage } = await import('@napi-rs/canvas');
  const imageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'Image');
  Object.defineProperty(globalThis, 'Image', { configurable: true, value: NapiImage });
  try {
    const { analysis, artwork, bytes } = await artworkFromPsdFile(
      SUKITA_PSD,
      'REFRIGERANTE_SUKITA_SABORES_2L.psd'
    );
    const wholePart = artwork.priceParts.find(p => p.role === 'whole');
    const origWhole = (wholePart?.originalText ?? '').replace(/\D/g, '');
    const edited = origWhole === '21'
      ? { whole: '22', fraction: '98' }
      : { whole: '21', fraction: '98' };
    const wholeName = analysis.runtime.get(analysis.suggested.whole!)?.name ?? edited.whole;
    const fractionName = analysis.runtime.get(analysis.suggested.fraction!)?.name ?? edited.fraction;
    const srcPsd = readExported(bytes);
    const canvasW = srcPsd.width ?? 1179;
    const canvasH = srcPsd.height ?? 1770;

    const preview = createCanvas(canvasW, canvasH) as any;
    await drawImported(
      preview,
      magentaArtwork(artwork),
      `${edited.whole},${edited.fraction}`,
      canvasW,
      canvasH,
      undefined,
      undefined
    );
    const res = await exportDerivedPsdDirect(
      appPayloadFromArtwork(artwork, bytesToAb(bytes), 'C:/fake/p47.psd', {
        posterModel: 'oferta', whole: edited.whole, fraction: edited.fraction, hasBoxPrice: false,
      }) as any
    );
    assert.equal(res.ok, true, res.ok ? '' : res.error);
    const f = res.expansion?.main.factor ?? 1;
    assert.ok(f > 1.05, `P47: a expansão deve estar ativa neste caso (fator=${f.toFixed(3)})`);
    // Paridade EXATA do plano (§3.3 da proposta): prévia e exportação
    // calculam o mesmo fator e o mesmo pivô a partir dos mesmos números.
    const { computeArtworkExpansionPlan } = await import('../src/components/editor/importedRenderer');
    const previewPlan = computeArtworkExpansionPlan(artwork, undefined, edited.whole, edited.fraction);
    assert.ok(previewPlan, 'P47: plano da prévia deve existir');
    assert.equal(previewPlan!.main.factor, f, 'P47: fator da prévia = fator da exportação');
    assert.equal(previewPlan!.main.pivotX, res.expansion?.main.pivotX, 'P47: pivô da prévia = pivô da exportação');
    // Espelho de tinta com a tolerância do fit: os dois caminhos de
    // renderização do inteiro editado (fit medido em canvas × fit da
    // exportação) têm uma folga própria pré-existente de até ~16px na
    // âncora/baseline neste fixture — medida neste caso: Δ ≤ 16px. Uma
    // expansão ausente ou dobrada deslocaria as caixas em ≥ 40px
    // ((f−1) × distância ao pivô), muito acima desta tolerância.
    assertMirrorBoxes('expansão', readExported(res.bytes!), preview, [
      { layerName: wholeName, text: `${edited.whole} (inteiro expandido)`, tol: 20 },
      { layerName: fractionName, text: `${edited.fraction} (centavos expandidos)`, tol: 20 },
    ]);
  } finally {
    if (imageDescriptor) Object.defineProperty(globalThis, 'Image', imageDescriptor);
    else delete (globalThis as any).Image;
  }
});

test('P48. Expansão: ajuste manual na vírgula da caixa suprime a faixa; sem ajuste, expande (fixture real)', { skip: !HAS_FIXTURE }, async () => {
  const { artwork, source } = fixtureArtworkAndSource();
  const res = await exportDerivedPsdDirect(fixtureCaixaPayload(source.slice(0), artwork, 'C:/fake/p48.psd') as any);
  assert.equal(res.ok, true, res.ok ? '' : res.error);
  assert.equal(res.expansion?.box.factor, 1,
    'P48: com o ajuste manual do operador na vírgula da caixa (×2,5), a faixa NÃO expande');

  const { artwork: semAjustes, source: source2 } = fixtureArtworkSemAjustesDaFaixa();
  const res2 = await exportDerivedPsdDirect(fixtureCaixaPayload(source2.slice(0), semAjustes, 'C:/fake/p48b.psd') as any);
  assert.equal(res2.ok, true, res2.ok ? '' : res2.error);
  assert.ok((res2.expansion?.box.factor ?? 1) > 1.05,
    `P48: sem ajustes manuais, a mesma faixa expande (fator=${res2.expansion?.box.factor?.toFixed(3)})`);
});

test('P49. Expansão: matriz de valores da proposta (§5.2) em cenários medidos reais', { skip: !HAS_SUKITA || !HAS_GUARANA || !HAS_FIXTURE }, async () => {
  // A matriz da proposta é de CENÁRIOS (cada preço no seu cartaz), não de
  // dígitos trocados num cartaz só: pela regra (§3.3), o fator responde à
  // geometria do conjunto contra a sua região — o fit existente já
  // normaliza o texto editado para a largura de referência do conjunto.
  // Cenários (todos medidos neste ambiente, fonte Zullia real):
  //   7,99 e 21,98 — plano real da prévia sobre a Sukita 2L (conjunto a
  //     83,2% da região): expandem até a ocupação-alvo, limitados pela
  //     região. Os dois valores dão o mesmo fator porque, pós-fit, a
  //     largura do conjunto é a da referência — é o comportamento da
  //     regra sobre este cartaz.
  //   129,90 — plano real sobre o Guaraná Lata (conjunto a 92,4% da
  //     região): fator 1, already-full — a regra nunca encolhe.
  //   39,90 — total de faixa com a distorção do par medida na referência
  //     aprovada Budweiser (0,935; proposta §2.3) sobre as caixas da
  //     síntese real da faixa: quase não expande (teto de distorção).
  //   39,90 / 263,76 / 1.199,90 — totais da faixa virtual pela EXPORTAÇÃO
  //     real (fixture Achocolatado sem ajustes): os fatores seguem a
  //     geometria que a própria síntese produz com a fonte real — com a
  //     Zullia registrada, o conjunto do 263,76 já nasce a ≥92% da região
  //     (fator 1) e o do 1.199,90 nasce estreito (a síntese submede o
  //     separador de milhar) e expande. A tabela da proposta (§5.2) foi
  //     escrita para a faixa NATIVA do template (Budweiser); na faixa
  //     virtual quem manda é a geometria sintetizada — as invariantes da
  //     regra (fator em [1; 1,45], nunca encolhe, ocupação ≤ 92% quando
  //     expande) valem em todos os casos.
  const { computePriceGroupExpansion } = await import('../src/features/scantech/priceLayout');
  const { computeArtworkExpansionPlan, buildDynamicBoxParts } = await import('../src/components/editor/importedRenderer');
  type Row = { label: string; factor: number; occupancy: number; limitedBy: string };
  const results: Row[] = [];
  const log = (label: string, plan: { factor: number; occupancyAfter: number; limitedBy: string; regionLeft: number; regionRight: number }) => {
    results.push({ label, factor: plan.factor, occupancy: plan.occupancyAfter, limitedBy: plan.limitedBy });
    console.log(
      `[P49] ${label}: fator=${plan.factor.toFixed(3)} ocupação=${(plan.occupancyAfter * 100).toFixed(1)}% ` +
      `limitadoPor=${plan.limitedBy} região=[${Math.round(plan.regionLeft)}, ${Math.round(plan.regionRight)}]`
    );
  };

  const { artwork: sukita } = await artworkFromPsdFile(SUKITA_PSD, 'REFRIGERANTE_SUKITA_SABORES_2L.psd');
  const plan799 = computeArtworkExpansionPlan(sukita, undefined, '7', '99');
  assert.ok(plan799?.mainTriggered, 'P49: edição 7,19 → 7,99 deve disparar o gatilho');
  log('7,99 (Sukita)', plan799!.main);
  const plan2198 = computeArtworkExpansionPlan(sukita, undefined, '21', '98');
  assert.ok(plan2198?.mainTriggered, 'P49: edição 7,19 → 21,98 deve disparar o gatilho');
  log('21,98 (Sukita)', plan2198!.main);

  const { artwork: guarana } = await artworkFromPsdFile(GUARANA_PSD, 'REFRIGERANTE_GUARAN__ANTARCTICA_LATA_350ML.psd');
  const plan12990 = computeArtworkExpansionPlan(guarana, undefined, '129', '90');
  assert.ok(plan12990?.mainTriggered, 'P49: edição 2,99 → 129,90 deve disparar o gatilho');
  log('129,90 (Guaraná Lata)', plan12990!.main);

  // Cenários de faixa sobre a síntese real do app (fixture Achocolatado
  // sem os ajustes manuais da faixa).
  const { artwork: achocolatado } = fixtureArtworkSemAjustesDaFaixa();
  const bandInputs = (boxPrice: string) => {
    const parts = buildDynamicBoxParts(achocolatado, {
      hasBoxPrice: true, boxPrice, boxQuantity: 12, boxUnitLabel: 'UND.', boxPackageType: 'caixa',
    }, null);
    const memberIds = new Set([
      ...(achocolatado.priceParts ?? []).map(p => p.layerId),
      ...(achocolatado.boxParts ?? []).map(p => p.layerId),
    ]);
    const obstacles = [
      ...(achocolatado.layers ?? [])
        .filter(l => l.visible && l.type !== 'group' && !memberIds.has(l.id))
        .map(l => ({ ...l.bounds, visible: true })),
      ...parts
        .filter(p => (p.role === 'boxLabel' || p.role === 'boxQuantity' || p.role === 'boxDivider') && !p.hidden)
        .map(p => ({ ...p.bounds, visible: true })),
    ];
    const priceParts = parts.filter(p =>
      p.role === 'boxWhole' || p.role === 'boxFraction' || p.role === 'boxDecimal' || p.role === 'boxFractionRule'
    );
    return { parts, priceParts, obstacles };
  };
  const toInput = (p: ImportedPricePart, distortion: number | null) => ({
    role: p.role,
    box: p.bounds,
    distortion,
    hasManualAdjustment: false,
    visible: !p.hidden,
  });

  {
    const { priceParts, obstacles } = bandInputs('39,90');
    const plan = computePriceGroupExpansion({
      canvasW: 1179,
      parts: priceParts.map(p =>
        toInput(p, p.role === 'boxWhole' || p.role === 'boxFraction' ? 0.935 : null)
      ),
      obstacles,
    });
    log('39,90 (faixa, distorção Budweiser)', plan);
  }
  // Totais da faixa pela exportação real de ponta a ponta (mesma fixture
  // do P48, sem os ajustes manuais): o fator lido é o do plano aplicado.
  const { source: bandSource } = fixtureArtworkSemAjustesDaFaixa();
  const exportBandTotal = async (boxWhole: string, boxFraction: string) => {
    const payload = {
      ...fixtureCaixaPayload(bandSource.slice(0), achocolatado, `C:/fake/p49-${boxWhole}.psd`),
      boxWhole,
      boxFraction,
    };
    const res = await exportDerivedPsdDirect(payload as any);
    assert.equal(res.ok, true, res.ok ? '' : res.error);
    return res.expansion?.box.factor ?? 1;
  };
  const bandResults: Array<{ label: string; factor: number }> = [];
  for (const [label, w, f] of [['39,90', '39', '90'], ['263,76', '263', '76'], ['1.199,90', '1.199', '90']] as const) {
    const factor = await exportBandTotal(w, f);
    bandResults.push({ label, factor });
    console.log(`[P49] ${label} (faixa virtual, exportação real): fatorCaixa=${factor.toFixed(3)}`);
    assert.ok(factor >= 1 && factor <= 1.45, `P49 ${label}: fator da caixa dentro de [1; 1,45] (${factor})`);
  }
  const bandByLabel = new Map(bandResults.map(r => [r.label, r.factor]));
  assert.ok((bandByLabel.get('39,90') ?? 0) > 1.01 && (bandByLabel.get('39,90') ?? 9) < 1.08,
    `P49 39,90 (exportação): expande moderado (fator=${bandByLabel.get('39,90')?.toFixed(3)})`);
  assert.equal(bandByLabel.get('263,76'), 1,
    'P49 263,76 (exportação): a síntese com a fonte real já nasce ≥92% da região — fator 1');
  assert.ok((bandByLabel.get('1.199,90') ?? 0) > 1.15 && (bandByLabel.get('1.199,90') ?? 9) < 1.32,
    `P49 1.199,90 (exportação): a síntese nasce estreita e a regra expande (fator=${bandByLabel.get('1.199,90')?.toFixed(3)})`);

  const byLabel = new Map(results.map(r => [r.label, r]));
  for (const r of results) {
    assert.ok(r.factor >= 1 && r.factor <= 1.45, `P49 ${r.label}: fator dentro de [1; 1,45] (${r.factor})`);
    if (r.factor > 1) {
      assert.ok(r.occupancy <= 0.921, `P49 ${r.label}: ocupação após expandir ≤ 92% (${(r.occupancy * 100).toFixed(1)}%)`);
    }
  }
  const s799 = byLabel.get('7,99 (Sukita)')!;
  assert.ok(s799.factor > 1.08 && s799.factor < 1.13 && s799.limitedBy === 'region',
    `P49 7,99: expande limitado pela região (fator=${s799.factor.toFixed(3)}, ${s799.limitedBy})`);
  const s2198 = byLabel.get('21,98 (Sukita)')!;
  assert.ok(s2198.factor > 1.08 && s2198.factor < 1.13 && s2198.limitedBy === 'region',
    `P49 21,98: expande limitado pela região (fator=${s2198.factor.toFixed(3)}, ${s2198.limitedBy})`);
  const s12990 = byLabel.get('129,90 (Guaraná Lata)')!;
  assert.equal(s12990.factor, 1, 'P49 129,90: conjunto já ocupa a região — fator 1');
  assert.equal(s12990.limitedBy, 'already-full', 'P49 129,90: limitedBy already-full');
  const s3990 = byLabel.get('39,90 (faixa, distorção Budweiser)')!;
  assert.ok(s3990.factor > 1.005 && s3990.factor < 1.03 && s3990.limitedBy === 'distortion',
    `P49 39,90: quase não expande — teto de distorção (fator=${s3990.factor.toFixed(3)}, ${s3990.limitedBy})`);
});

// ---------------------------------------------------------------------------
// P50–P53 — CORREÇÕES DOS 3 PONTOS da expansão horizontal (aprovadas pelo
// Lucas em 2026-12-11): P50 = rebase da fração no LOTE (ciclo ×5); P51 =
// geometria única render × interação; P52 = Vencimento na costura comum
// (primeira exportação idêntica, sem acúmulo); P53 = cópia compatível v1
// (abrir → editar → reexportar pela semântica v1, v2 intacto).
// ---------------------------------------------------------------------------

test('P50. Lote: ciclo exportar → reimportar ×5 sem deriva da fração (Sukita real)', { skip: !HAS_SUKITA }, async () => {
  const { analysis, artwork, bytes } = await artworkFromPsdFile(
    SUKITA_PSD,
    'REFRIGERANTE_SUKITA_SABORES_2L.psd'
  );
  const wholeName = analysis.runtime.get(analysis.suggested.whole!)?.name ?? '21';
  const fractionName = analysis.runtime.get(analysis.suggested.fraction!)?.name ?? '98';

  const runBatch = async (
    art: ImportedArtwork,
    sourceBytes: Uint8Array,
    outPath: string
  ): Promise<Uint8Array> => {
    let captured: Uint8Array | null = null;
    const io: ScantechDirectExportIo = {
      readSourcePsd: async () => bytesToAb(sourceBytes),
      writeOutputPsd: async (_out, _src, outBytes) => {
        captured = outBytes;
        return { fileSize: outBytes.length };
      },
    };
    const part = (role: string) => art.priceParts.find(p => p.role === role);
    const tPart = (role: string) => art.templateParts?.find(p => p.role === role);
    const job = {
      itemId: 'p50', f7: '12345', description: 'CICLO LOTE',
      sourcePsdPath: 'C:/fake/p50-fonte.psd', outputPsdPath: outPath,
      wholeLayerId: part('whole')!.layerId, fractionLayerId: part('fraction')!.layerId,
      decimalLayerId: part('decimal')?.layerId, fractionRuleLayerId: part('fractionRule')?.layerId,
      titleLayerId: tPart('title')?.layerId, complementLayerId: tPart('complement')?.layerId,
      wholeValue: '21', fractionValue: '98', validityText: null,
      rotateDeltaDeg: 0, skewDeltaDeg: 0, horizontalScale: 1, normalizedTransform: null,
      allowSamePath: true,
      layerAdjustments: extractLayerAdjustmentsFromArtwork(art),
      artworkBounds: extractArtworkPartBounds(art),
      artworkTransforms: extractArtworkPartTransforms(art),
      artworkOriginalTexts: extractArtworkOriginalTexts(art),
    } as unknown as ScantechExportJob;
    const res = await executeScantechDirectExportJob(job, io);
    assert.equal(res.ok, true, res.error ?? '');
    assert.ok(captured, 'P50: lote grava bytes');
    return captured!;
  };

  const b1 = await runBatch(artwork, bytes, 'C:/fake/p50-e1.psd');
  const b1FractionA = findLayerDeep(readExported(b1), fractionName).text!.transform![0];
  let current = b1;
  for (let cycle = 2; cycle <= 5; cycle++) {
    const { artwork: reArtwork } = await reimportArtwork(current, `p50-e${cycle - 1}.psd`);
    current = await runBatch(reArtwork, current, `C:/fake/p50-e${cycle}.psd`);
    assertChainStable(`P50 E1×E${cycle}`, readExported(b1), readExported(current), [wholeName, fractionName]);
    const cycleFractionA = findLayerDeep(readExported(current), fractionName).text!.transform![0];
    assert.ok(
      Math.abs(cycleFractionA - b1FractionA) <= 0.6,
      `P50 ciclo ${cycle}: componente a da fração do lote sem deriva (E1=${b1FractionA.toFixed(4)} E${cycle}=${cycleFractionA.toFixed(4)})`
    );
  }
});

test('P51. Geometria única: moldura, hit-test e tinta seguem a geometria expandida (Sukita real)', { skip: !HAS_SUKITA }, async () => {
  const {
    drawImported,
    computeArtworkExpansionPlan,
    getUnrotatedPartBoxInArtwork,
    getEffectivePartBoundsInArtwork,
    getUnionPartBounds,
    isPointInPartBounds,
    getPartKey,
  } = await import('../src/components/editor/importedRenderer');
  const { expandBoxAroundPivotX } = await import('../src/features/scantech/priceLayout');
  const { Image: NapiImage } = await import('@napi-rs/canvas');
  const imageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'Image');
  Object.defineProperty(globalThis, 'Image', { configurable: true, value: NapiImage });
  try {
    const { analysis, artwork, bytes } = await artworkFromPsdFile(SUKITA_PSD, 'REFRIGERANTE_SUKITA_SABORES_2L.psd');
    const plan = computeArtworkExpansionPlan(artwork, undefined, '21', '98', scratchCtx as any);
    assert.ok(plan, 'P51: plano da prévia deve existir');
    const factor = plan!.main.factor;
    const pivotX = plan!.main.pivotX;
    assert.ok(factor > 1.05, `P51: o caso precisa expandir de verdade (fator=${factor.toFixed(3)})`);

    const wholePart = artwork.priceParts.find(p => p.role === 'whole')!;
    const fractionPart = artwork.priceParts.find(p => p.role === 'fraction')!;
    // (a) Unitário: a caixa de interação COM o plano é exatamente a
    // caixa sem plano mapeada por expandBoxAroundPivotX — a mesma
    // função que a exportação usa nos transforms.
    for (const part of [wholePart, fractionPart]) {
      const semPlano = getUnrotatedPartBoxInArtwork(part, artwork);
      const comPlano = getUnrotatedPartBoxInArtwork(part, artwork, undefined, plan);
      const esperado = expandBoxAroundPivotX(semPlano, factor, pivotX);
      assert.ok(Math.abs(comPlano.left - esperado.left) < 0.001, `P51 ${part.role}: left expandido`);
      assert.ok(Math.abs(comPlano.right - esperado.right) < 0.001, `P51 ${part.role}: right expandido`);
      assert.equal(comPlano.top, semPlano.top, `P51 ${part.role}: top intacto`);
      assert.equal(comPlano.bottom, semPlano.bottom, `P51 ${part.role}: bottom intacto`);
      const effSem = getEffectivePartBoundsInArtwork(part, artwork);
      const effCom = getEffectivePartBoundsInArtwork(part, artwork, undefined, plan);
      const effEsperado = expandBoxAroundPivotX(effSem, factor, pivotX);
      assert.ok(Math.abs(effCom.left - effEsperado.left) < 0.001, `P51 ${part.role}: AABB left expandido`);
      assert.ok(Math.abs(effCom.right - effEsperado.right) < 0.001, `P51 ${part.role}: AABB right expandido`);
    }
    // (b) União do conjunto: a borda direita é a da fração expandida.
    const groupParts = artwork.priceParts.filter(p =>
      ['whole', 'fraction', 'decimal', 'fractionRule'].includes(p.role)
    );
    const unionSem = getUnionPartBounds(groupParts, artwork)!;
    const unionCom = getUnionPartBounds(groupParts, artwork, undefined, plan)!;
    const unionEsperada = expandBoxAroundPivotX(unionSem, factor, pivotX);
    assert.ok(Math.abs(unionCom.right - unionEsperada.right) < 0.001, 'P51: união expandida (right)');
    assert.ok(Math.abs(unionCom.left - unionEsperada.left) < 0.001, 'P51: união expandida (left)');

    // (c) Hit-test: um ponto 5px dentro da borda direita EXPANDIDA da
    // fração acerta com o plano e erra sem ele (a borda antiga ficava
    // >40px para dentro neste caso — era o clique perdido do diagnóstico).
    const fracSem = getUnrotatedPartBoxInArtwork(fractionPart, artwork);
    const fracCom = getUnrotatedPartBoxInArtwork(fractionPart, artwork, undefined, plan);
    assert.ok(fracCom.right - fracSem.right > 40,
      `P51: magnitude do defeito antigo (Δ=${(fracCom.right - fracSem.right).toFixed(1)}px)`);
    const pt = { x: fracCom.right - 5, y: (fracCom.top + fracCom.bottom) / 2 };
    assert.equal(isPointInPartBounds(pt, fractionPart, 0, artwork, undefined, plan), true,
      'P51: ponto na borda expandida acerta com o plano');
    assert.equal(isPointInPartBounds(pt, fractionPart, 0, artwork, undefined, null), false,
      'P51: o mesmo ponto errava sem o plano (geometria antiga)');

    // (d) Pixel: a moldura de seleção desenhada sobre a arte COMPLETA
    // cai sobre a caixa expandida (±3px), e a tinta da fração no PSD
    // exportado ultrapassa a borda direita da moldura ANTIGA — o
    // defeito visual do diagnóstico. (Uma primeira versão isolava a
    // fração escondendo as irmãs, mas parte oculta sai do conjunto do
    // plano — o desenho isolado expandia em torno de outro pivô. A
    // medição correta é sobre a arte completa, filtrando o azul da
    // moldura por coluna com massa mínima, para ruído da arte não
    // contar.)
    const selCanvas = createCanvas(1179, 1770) as any;
    await drawImported(selCanvas, artwork, '21,98', 1179, 1770, undefined, {
      selectedPartKey: getPartKey(fractionPart),
    });
    const selCtx = selCanvas.getContext('2d');
    const selImg = selCtx.getImageData(0, 0, 1179, 1770);
    const bandTop = Math.floor(fracCom.top);
    const bandBottom = Math.ceil(fracCom.bottom);
    const colBlue = new Array<number>(1179).fill(0);
    for (let y = bandTop; y < bandBottom; y++) {
      for (let x = 0; x < 1179; x++) {
        const i = (y * 1179 + x) * 4;
        const r = selImg.data[i], g = selImg.data[i + 1], b = selImg.data[i + 2], a = selImg.data[i + 3];
        if (a > 200 && Math.abs(r - 37) < 25 && Math.abs(g - 99) < 25 && Math.abs(b - 235) < 25) {
          colBlue[x]++;
        }
      }
    }
    let frameLeft = Infinity, frameRight = -Infinity;
    for (let x = 0; x < 1179; x++) {
      if (colBlue[x] >= 10) {
        if (x < frameLeft) frameLeft = x;
        if (x > frameRight) frameRight = x;
      }
    }
    assert.ok(Number.isFinite(frameLeft) && frameRight > 0, 'P51: moldura de seleção desenhada');
    // Na faixa vertical da fração, quem avança além da moldura (caixa ±
    // pad ≈ 7,07) é a alça de meio-borda: handleSize 21 × 0,85 ≈ 18 →
    // 9px além da borda. As alças de canto ficam fora da faixa.
    const pad = Math.max(4, 1179 * 0.006);
    const outerRight = fracCom.right + pad + 9;
    const outerLeft = fracCom.left - pad - 9;
    assert.ok(Math.abs(frameRight - outerRight) <= 3,
      `P51: borda direita da moldura sobre a caixa expandida (medido=${frameRight} esperado≈${outerRight.toFixed(1)})`);
    assert.ok(Math.abs(frameLeft - outerLeft) <= 3,
      `P51: borda esquerda da moldura sobre a caixa expandida (medido=${frameLeft} esperado≈${outerLeft.toFixed(1)})`);
    assert.ok(frameRight - (fracSem.right + pad + 9) > 40,
      'P51: a moldura nova passa >40px da borda onde a moldura antiga terminava');

    // Tinta no PSD exportado com o mesmo preço editado: a fração
    // rasterizada fica na posição expandida, muito além da borda da
    // moldura antiga — era esse desencontro que o operador via.
    const fractionName = analysis.runtime.get(analysis.suggested.fraction!)?.name ?? '98';
    const exp = await exportDerivedPsdDirect(
      appPayloadFromArtwork(artwork, bytesToAb(bytes), 'C:/fake/p51-e1.psd', {
        posterModel: 'oferta', whole: '21', fraction: '98', hasBoxPrice: false,
      }) as any
    );
    assert.equal(exp.ok, true, exp.ok ? '' : exp.error);
    const ink = layerInkBox(findLayerDeep(readExported(exp.bytes!), fractionName));
    assert.ok(ink, 'P51: tinta da fração mensurável no PSD exportado');
    assert.ok(ink!.right > fracSem.right + 20,
      `P51: tinta da fração no PSD (right=${ink!.right}) muito além da moldura antiga (${fracSem.right.toFixed(1)})`);
    // A tinta do PSD inclui a sombra projetada e o avanço do glifo além
    // da caixa TySh: neste cartaz o excesso medido é de ~26px (o bitmap
    // vai a 1110 com a caixa em 1083,6 — o mesmo excesso aparece no
    // espelho prévia × PSD do P10/P47). A margem de 40px cobre esse
    // excesso estrutural; o que a asserção guarda é a tinta NÃO estar
    // na posição antiga (estaria em ≈1062, caixa antiga + sombra).
    assert.ok(ink!.right <= fracCom.right + 40,
      `P51: tinta da fração contida pela caixa expandida + sombra (right=${ink!.right} caixa=${fracCom.right.toFixed(1)})`);
  } finally {
    if (imageDescriptor) Object.defineProperty(globalThis, 'Image', imageDescriptor);
    else delete (globalThis as any).Image;
  }
});

test('P52. Vencimento (costura comum): primeira exportação mantém a geometria e reexportações não acumulam (Guaraná Lata real)', { skip: !HAS_GUARANA }, async () => {
  const { analysis, artwork, bytes } = await artworkFromPsdFile(
    GUARANA_PSD,
    'REFRIGERANTE_GUARAN__ANTARCTICA_LATA_350ML.psd'
  );
  const wholePart = artwork.priceParts.find(p => p.role === 'whole')!;
  const fractionPart = artwork.priceParts.find(p => p.role === 'fraction')!;
  const wholeName = analysis.runtime.get(analysis.suggested.whole!)?.name ?? wholePart.originalText ?? '';
  const fractionName = analysis.runtime.get(analysis.suggested.fraction!)?.name ?? fractionPart.originalText ?? '';
  const opts = {
    posterModel: 'vencimento',
    whole: (wholePart.originalText ?? '').replace(/\D/g, '') || '7',
    fraction: (fractionPart.originalText ?? '').replace(/\D/g, '') || '99',
    hasBoxPrice: false,
  };

  const r1 = await exportDerivedPsdDirect(
    appPayloadFromArtwork(artwork, bytesToAb(bytes), 'C:/fake/p52-e1.psd', opts) as any
  );
  assert.equal(r1.ok, true, r1.ok ? '' : r1.error);
  // Vencimento congelado na expansão: o plano é nulo neste modelo.
  assert.equal(r1.expansion, null, 'P52: Vencimento não expande (plano nulo)');
  const meta1 = readSkaleeMetadataFromPsd(readExported(r1.bytes!));
  assert.equal(meta1.status, 'ok', 'P52: metadados gravados');
  const storedFraction = meta1.status === 'ok'
    ? meta1.metadata.parts.find(p => p.layerId === fractionPart.layerId)
    : undefined;
  assert.ok(storedFraction?.originalTransform, 'P52: original da fração registrado nos metadados');
  const aOrig = storedFraction!.originalTransform![0];
  const aE1 = findLayerDeep(readExported(r1.bytes!), fractionName).text!.transform![0];
  const ratio1 = aE1 / aOrig;
  assert.ok(ratio1 <= 1 && ratio1 > 0.98,
    `P52: primeira exportação aplica no máximo a trava, uma única vez (razão=${ratio1.toFixed(5)})`);

  // Determinismo da primeira exportação: mesmas entradas → mesmo transform.
  const r1b = await exportDerivedPsdDirect(
    appPayloadFromArtwork(artwork, bytesToAb(bytes), 'C:/fake/p52-e1b.psd', opts) as any
  );
  assert.equal(r1b.ok, true, r1b.ok ? '' : r1b.error);
  const aE1b = findLayerDeep(readExported(r1b.bytes!), fractionName).text!.transform![0];
  assert.equal(aE1b, aE1, 'P52: primeira exportação é determinística');

  let current = r1.bytes!;
  for (let cycle = 2; cycle <= 5; cycle++) {
    const { artwork: reArtwork } = await reimportArtwork(current, `p52-e${cycle - 1}.psd`);
    const r = await exportDerivedPsdDirect(
      appPayloadFromArtwork(reArtwork, bytesToAb(current), `C:/fake/p52-e${cycle}.psd`, opts) as any
    );
    assert.equal(r.ok, true, r.ok ? '' : r.error);
    assertChainStable(`P52 E1×E${cycle}`, readExported(r1.bytes!), readExported(r.bytes!), [wholeName, fractionName]);
    const aEn = findLayerDeep(readExported(r.bytes!), fractionName).text!.transform![0];
    assert.ok(
      Math.abs(aEn / aOrig - ratio1) <= 0.002,
      `P52 ciclo ${cycle}: trava aplicada exatamente uma vez (razão=${(aEn / aOrig).toFixed(5)} vs ${ratio1.toFixed(5)})`
    );
    current = r.bytes!;
  }
});

test('P53. Cópia compatível v1: abre com restauração, edita e reexporta pela semântica v1; o v2 fica intacto (Sukita real)', { skip: !HAS_SUKITA }, async () => {
  const { createHash } = await import('node:crypto');
  const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
  const { analysis, artwork, bytes } = await artworkFromPsdFile(
    SUKITA_PSD,
    'REFRIGERANTE_SUKITA_SABORES_2L.psd'
  );
  const wholePart = artwork.priceParts.find(p => p.role === 'whole')!;
  const fractionPart = artwork.priceParts.find(p => p.role === 'fraction')!;
  const wholeName = analysis.runtime.get(analysis.suggested.whole!)?.name ?? '21';
  const fractionName = analysis.runtime.get(analysis.suggested.fraction!)?.name ?? '98';
  const opts = { posterModel: 'oferta', whole: '21', fraction: '98', hasBoxPrice: false };

  // PSD v2 "original" (com expansão): é o arquivo que a cópia NÃO pode tocar.
  const rV2 = await exportDerivedPsdDirect(
    appPayloadFromArtwork(artwork, bytesToAb(bytes), 'C:/fake/p53-v2.psd', opts) as any
  );
  assert.equal(rV2.ok, true, rV2.ok ? '' : rV2.error);
  const bytesV2 = rV2.bytes!;
  const hashV2 = sha256(bytesV2);
  const metaV2 = readSkaleeMetadataFromPsd(readExported(bytesV2));
  assert.equal(metaV2.status, 'ok');
  assert.equal(metaV2.status === 'ok' ? metaV2.metadata.version : 0, 2, 'P53: o original é v2');

  // A cópia compatível: mesmo payload + metadataVersion 1.
  const rC1 = await exportDerivedPsdDirect(
    { ...appPayloadFromArtwork(artwork, bytesToAb(bytes), 'C:/fake/p53-copia-v1.psd', opts), metadataVersion: 1 } as any
  );
  assert.equal(rC1.ok, true, rC1.ok ? '' : rC1.error);
  const bytesC1 = rC1.bytes!;
  const metaC1 = readSkaleeMetadataFromPsd(readExported(bytesC1));
  assert.equal(metaC1.status, 'ok', 'P53: a cópia é legível pelo parser corrente (semântica v1)');
  if (metaC1.status === 'ok' && metaV2.status === 'ok') {
    assert.equal(metaC1.metadata.version, 1, 'P53: bloco da cópia é versão 1');
    assert.equal(metaC1.metadata.expansion, undefined, 'P53: cópia NÃO carrega o registro de expansão');
    // Originais idênticos aos do bloco v2: a restauração tem o que restaurar.
    const origOf = (m: typeof metaC1.metadata, id: string) => m.parts.find(p => p.layerId === id);
    for (const id of [wholePart.layerId, fractionPart.layerId]) {
      const fromV2 = origOf(metaV2.metadata, id);
      const fromC1 = origOf(metaC1.metadata, id);
      assert.ok(fromV2 && fromC1, `P53: parte ${id} presente nos dois blocos`);
      assert.deepEqual(fromC1!.originalTransform, fromV2!.originalTransform, `P53: originalTransform de ${id} idêntico`);
      assert.deepEqual(fromC1!.originalBounds, fromV2!.originalBounds, `P53: originalBounds de ${id} idênticos`);
    }
  }
  // A arte da cópia é a mesma arte do v2 (a geometria final já inclui a expansão).
  assertChainStable('P53 v2×cópia v1', readExported(bytesV2), readExported(bytesC1), [wholeName, fractionName]);

  // Abrir a cópia: restauração ATIVA (proveniência skalee, originais restaurados).
  const { artwork: copyArtwork } = await reimportArtwork(bytesC1, 'p53-copia-v1.psd');
  assert.equal(copyArtwork.provenance?.kind, 'skalee',
    `P53: a cópia abre COM restauração (kind=${copyArtwork.provenance?.kind})`);
  assert.ok(copyArtwork.provenance?.restoredLayerIds.includes(wholePart.layerId),
    'P53: inteiro restaurado ao abrir a cópia');
  assert.ok(copyArtwork.provenance?.restoredLayerIds.includes(fractionPart.layerId),
    'P53: fração restaurada ao abrir a cópia');

  // Editar (inteiro 21 → 22) e REEXPORTAR pela semântica v1 (a build
  // antiga gravaria o bloco como v1 de novo): sem perda de metadados e
  // sem deformação — a fração, com o texto inalterado, fica estável.
  const rC2 = await exportDerivedPsdDirect(
    {
      ...appPayloadFromArtwork(copyArtwork, bytesToAb(bytesC1), 'C:/fake/p53-copia-v1-e2.psd', {
        posterModel: 'oferta', whole: '22', fraction: '98', hasBoxPrice: false,
      }),
      metadataVersion: 1,
    } as any
  );
  assert.equal(rC2.ok, true, rC2.ok ? '' : rC2.error);
  const metaC2 = readSkaleeMetadataFromPsd(readExported(rC2.bytes!));
  assert.equal(metaC2.status, 'ok', 'P53: a reexportação v1 mantém os metadados legíveis');
  if (metaC2.status === 'ok' && metaC1.status === 'ok') {
    assert.equal(metaC2.metadata.version, 1, 'P53: a reexportação continua v1');
    assert.equal(metaC2.metadata.expansion, undefined, 'P53: sem registro de expansão na reexportação');
    const fracC1 = metaC1.metadata.parts.find(p => p.layerId === fractionPart.layerId);
    const fracC2 = metaC2.metadata.parts.find(p => p.layerId === fractionPart.layerId);
    assert.deepEqual(fracC2!.originalTransform, fracC1!.originalTransform,
      'P53: o original da fração sobrevive ao ciclo abrir → editar → reexportar');
    assert.deepEqual(fracC2!.originalBounds, fracC1!.originalBounds,
      'P53: os bounds originais da fração sobrevivem ao ciclo');
  }
  assertChainStable('P53 cópia E1×E2 (fração)', readExported(bytesC1), readExported(rC2.bytes!), [fractionName]);

  // O PSD v2 original nunca foi tocado pelo fluxo da cópia.
  assert.equal(sha256(bytesV2), hashV2, 'P53: bytes do PSD v2 intactos ao fim do fluxo');
});

// ============================================================================
// P54–P59 — Conversão de formato A6→A5 (plano aprovado 2026-12-12)
// Ação explícita "Converter formato…": gera uma CÓPIA em canvas novo
// (A5 @300dpi = 1748×2480), fator uniforme min(fx, fy) com a arte
// centrada, registro `conversion` nos metadados v2 e volta exata pelo
// registro. O original nunca é tocado (IO em memória nestes testes).
// ============================================================================

const A5_TARGET_CFG = { paper: 'A5' as const, orientation: 'portrait' as const };

function fixtureDocArtwork(): ImportedArtwork {
  const doc = deserialize(readFileSync(FIXTURE_SKCARTAZ, 'utf8'));
  if (doc.layout.template !== 'imported-psd') throw new Error('template PSD esperado');
  return doc.layout.artwork;
}

function conversionMapsFromArtwork(artwork: ImportedArtwork) {
  const rolesByLayerId = new Map<string, string>();
  for (const group of [artwork.priceParts, artwork.templateParts, artwork.boxParts, artwork.extraParts]) {
    for (const part of group ?? []) rolesByLayerId.set(part.layerId, part.role);
  }
  return {
    layerAdjustments: extractLayerAdjustmentsFromArtwork(artwork),
    artworkBounds: extractArtworkPartBounds(artwork),
    artworkTransforms: extractArtworkPartTransforms(artwork),
    artworkOriginalTexts: extractArtworkOriginalTexts(artwork),
    rolesByLayerId,
  };
}

async function convertFixtureToA5() {
  const artwork = fixtureDocArtwork();
  const sourceBytes = readFileSync(FIXTURE_PSD);
  const written = new Map<string, Uint8Array>();
  const result = await convertPsdFormatDirect(
    {
      sourcePsdBuffer: toArrayBuffer(sourceBytes),
      outputPsdPath: 'C:/fake/achocolatado a5.psd',
      mode: artwork.posterModel ?? 'caixa',
      targetConfig: A5_TARGET_CFG,
      fromPaper: 'A6',
      ppi: 300,
      ...conversionMapsFromArtwork(artwork),
    },
    {
      readSourcePsd: async () => { throw new Error('buffer fornecido'); },
      writeOutputPsd: async (path: string, _sourcePath: string, outBytes: Uint8Array) => {
        written.set(path, outBytes);
      },
    } as any
  );
  assert.equal(result.ok, true, result.ok ? '' : result.error);
  const bytes = written.get('C:/fake/achocolatado a5.psd');
  assert.ok(bytes && bytes.length > 0, 'a cópia convertida deve ser gravada');
  assert.deepEqual(bytes, result.bytes, 'os bytes gravados são os bytes retornados');
  return { artwork, result, bytes: bytes! };
}

test('P54. Conversão A6→A5 (Achocolatado real): canvas exato 1748×2480, DPI preservado, glifos × f ±2px (T1/T2)', { skip: !HAS_FIXTURE }, async () => {
  const { artwork, result, bytes } = await convertFixtureToA5();
  const plan = result.plan!;
  assert.ok(Math.abs(plan.factor - 2480 / 1770) < 0.0001, `P54: fator = fy (${plan.factor})`);
  assert.equal(plan.offsetX, 48, 'P54: margem lateral de 48px (D1)');
  assert.equal(plan.offsetY, 0, 'P54: sem margem vertical (D1)');

  // T1 — canvas exato e DPI do documento preservado (D2/D3).
  const converted = readExported(bytes);
  assert.equal(converted.width, 1748, 'P54/T1: largura exata do canvas A5 @300dpi');
  assert.equal(converted.height, 2480, 'P54/T1: altura exata do canvas A5 @300dpi');
  assert.equal(
    (converted as any).imageResources?.resolutionInfo?.horizontalResolution,
    300,
    'P54/T1: resolutionInfo preserva os 300 dpi do documento'
  );

  // T2 — a caixa do glifo (TySh rasterizada) de cada parte de texto real
  // da cópia é f × caixa original + offset, com desvio ≤ 2px por aresta.
  const source = readPsd(toArrayBuffer(readFileSync(FIXTURE_PSD)), { throwForMissingFeatures: false });
  let checked = 0;
  let maxDev = 0;
  for (const group of [artwork.priceParts, artwork.templateParts, artwork.boxParts]) {
    for (const part of group ?? []) {
      if (part.layerId.startsWith('__virtual')) continue;
      const srcLayer = resolveLayerByPathId(source.children, part.layerId);
      const dstLayer = resolveLayerByPathId(converted.children, part.layerId);
      if (!srcLayer?.text || !dstLayer?.text) continue;
      const srcGlyph = layerGlyphBox(source, srcLayer);
      const dstGlyph = layerGlyphBox(converted, dstLayer);
      assert.ok(srcGlyph && dstGlyph, `P54/T2 ${part.role}: glifos devem existir`);
      const expected = mapBoxWithPlan(srcGlyph!, plan);
      for (const edge of ['left', 'top', 'right', 'bottom'] as const) {
        const dev = Math.abs(dstGlyph![edge] - expected[edge]);
        if (dev > maxDev) maxDev = dev;
        assert.ok(
          dev <= 2,
          `P54/T2 ${part.role} (${part.layerId}): aresta ${edge} esperada ${expected[edge]}, obtida ${dstGlyph![edge]} (desvio ${dev}px)`
        );
      }
      checked++;
    }
  }
  assert.ok(checked >= 5, `P54/T2: partes de texto conferidas (${checked})`);
  console.log(`[P54] canvas 1748×2480 @300dpi; ${checked} partes de texto com glifo × f (desvio máx. ${maxDev}px)`);
});

test('P55. Conversão: razão de tinta vírgula÷inteiro preservada (T3)', { skip: !HAS_FIXTURE }, async () => {
  const { artwork, bytes } = await convertFixtureToA5();
  const source = readPsd(toArrayBuffer(readFileSync(FIXTURE_PSD)), { throwForMissingFeatures: false });
  const converted = readExported(bytes);
  const wholeId = artwork.priceParts.find(p => p.role === 'whole')!.layerId;
  const decimalId = artwork.priceParts.find(p => p.role === 'decimal')!.layerId;
  // A tinta é medida sobre o GLIFO TySh rasterizado pela referência de
  // produção (layerGlyphBox), dos DOIS lados: o bitmap GRAVADO no PSD da
  // loja diverge da geometria TySh da própria camada (a vírgula gravada
  // pelo Photoshop mede o dobro da altura do glifo — bitmap 0,2945 ×
  // glifo 0,1455), então comparar bitmap gravado × bitmap re-renderizado
  // mediria essa divergência pré-existente, não a conversão. A geometria
  // convertida é a mesma conferida caixa a caixa no P54.
  const ratioOf = (psd: Psd) => {
    const wholeGlyph = layerGlyphBox(psd, resolveLayerByPathId(psd.children, wholeId)!)!;
    const decGlyph = layerGlyphBox(psd, resolveLayerByPathId(psd.children, decimalId)!)!;
    assert.ok(wholeGlyph && decGlyph, 'P55: glifos do inteiro e da vírgula devem existir');
    return {
      area: decGlyph.count / wholeGlyph.count,
      height: (decGlyph.bottom - decGlyph.top) / (wholeGlyph.bottom - wholeGlyph.top),
    };
  };
  const before = ratioOf(source);
  const after = ratioOf(converted);
  console.log(
    `[P55] tinta vírgula÷inteiro (glifo TySh) — área ${before.area.toFixed(4)} → ${after.area.toFixed(4)}; altura ${before.height.toFixed(4)} → ${after.height.toFixed(4)}`
  );
  assert.ok(
    Math.abs(after.area - before.area) <= 0.01,
    `P55/T3: razão de área preservada (antes ${before.area.toFixed(4)}, depois ${after.area.toFixed(4)})`
  );
  assert.ok(
    Math.abs(after.height - before.height) <= 0.02,
    `P55/T3: razão de altura preservada (antes ${before.height.toFixed(4)}, depois ${after.height.toFixed(4)})`
  );
});

test('P56. Conversão: cópia reimporta consistente e 5 ciclos de exportação sem deriva (T5/T8)', { skip: !HAS_FIXTURE }, async () => {
  const { bytes } = await convertFixtureToA5();

  // T8 — a cópia reimporta com proveniência skalee, TODAS as partes dos
  // metadados restauradas, nenhuma obsoleta/ausente, e o registro de
  // conversão presente no artwork (é ele que habilita a volta guiada).
  const meta = readSkaleeMetadataFromPsd(readExported(bytes));
  assert.equal(meta.status, 'ok', 'P56/T8: metadados da cópia legíveis');
  const { artwork: convertedArtwork } = await reimportArtwork(bytes, 'achocolatado a5.psd');
  assert.equal(convertedArtwork.provenance?.kind, 'skalee', 'P56/T8: proveniência skalee');
  assert.deepEqual(convertedArtwork.provenance?.staleLayerIds, [], 'P56/T8: nenhuma parte obsoleta');
  if (meta.status === 'ok') {
    for (const stored of meta.metadata.parts) {
      assert.ok(
        convertedArtwork.provenance!.restoredLayerIds.includes(stored.layerId),
        `P56/T8: parte ${stored.layerId} restaurada na reimportação`
      );
    }
    assert.ok(meta.metadata.conversion, 'P56/T8: registro de conversão nos metadados');
    assert.equal(meta.metadata.conversion!.toPaper, 'A5');
  }
  assert.ok(convertedArtwork.conversion, 'P56/T8: artwork carrega o registro de conversão');

  // T5 — 5 ciclos exportar → reimportar a partir da cópia convertida:
  // canvas estável em A5 e geometria/tinta sem deriva (régua do P9).
  const opts = {
    posterModel: 'caixa', whole: '8', fraction: '95', hasBoxPrice: true,
    boxQuantity: 12, boxWhole: '107', boxFraction: '40',
  };
  let currentBytes = bytes;
  let currentArtwork = convertedArtwork;
  let firstExport: Psd | null = null;
  let firstFractionA = 0;
  for (let cycle = 1; cycle <= 5; cycle++) {
    const out = await exportFromArtwork(currentArtwork, currentBytes, `C:/fake/p56-e${cycle}.psd`, opts);
    const exported = readExported(out);
    assert.equal(exported.width, 1748, `P56/T5 ciclo ${cycle}: canvas continua A5`);
    assert.equal(exported.height, 2480, `P56/T5 ciclo ${cycle}: canvas continua A5`);
    if (cycle === 1) {
      firstExport = exported;
      firstFractionA = findLayerDeep(exported, '95').text!.transform![0];
    } else {
      assertChainStable(`P56 E1×E${cycle}`, firstExport!, exported, ['8', '95', ', ', '350G']);
      const fractionA = findLayerDeep(exported, '95').text!.transform![0];
      assert.ok(
        Math.abs(fractionA - firstFractionA) <= 0.6,
        `P56/T5 ciclo ${cycle}: componente a da fração sem deriva (E1=${firstFractionA.toFixed(4)} E${cycle}=${fractionA.toFixed(4)})`
      );
    }
    if (cycle < 5) {
      const next = await reimportArtwork(out, `p56-e${cycle}.psd`);
      currentArtwork = next.artwork;
      currentBytes = out;
    }
  }
  console.log('[P56] cópia consistente (T8) e 5 ciclos estáveis em 1748×2480 (T5)');
});

test('P57. Conversão: ajustes manuais preservados — só dx/dy × f, escala/rotação intactos (T7)', { skip: !HAS_FIXTURE }, async () => {
  const { result, bytes } = await convertFixtureToA5();
  const f = result.plan!.factor;
  const meta = readSkaleeMetadataFromPsd(readExported(bytes));
  assert.equal(meta.status, 'ok');
  if (meta.status !== 'ok') return;

  // Inteiro (camada 11): rotação intencional de 180° e scaleX 1,66 do
  // documento real NÃO podem ser normalizados pela conversão.
  const whole = meta.metadata.parts.find(p => p.layerId === '11');
  assert.ok(whole?.adjustment, 'P57: ajuste do inteiro presente nos metadados da cópia');
  assert.equal(whole!.adjustment!.rotation, 180, 'P57/T7: rotação manual de 180° intacta');
  assert.equal(whole!.adjustment!.scaleX, 1.66, 'P57/T7: scaleX manual intacto');
  assert.equal(whole!.adjustment!.dx, Math.round(-173 * f), 'P57/T7: dx reescalado por f');
  assert.equal(whole!.adjustment!.dy, Math.round(-12 * f), 'P57/T7: dy reescalado por f');

  // Vírgula da faixa virtual: o ajuste manual ×2,5 do Lucas continua 2,5
  // sobre a nova base — a conversão não o zera nem o "corrige".
  const boxDecimal = (meta.metadata.virtualParts ?? []).find(p => p.layerId === '__virtual_box_decimal__');
  assert.ok(boxDecimal?.adjustment, 'P57: ajuste da vírgula virtual presente');
  assert.equal(boxDecimal!.adjustment!.scale, 2.5, 'P57/T7: scale manual ×2,5 preservado');
  assert.equal(boxDecimal!.adjustment!.scaleX, 2.5, 'P57/T7: scaleX manual ×2,5 preservado');
  assert.equal(boxDecimal!.adjustment!.dx, Math.round(-15 * f), 'P57/T7: dx da vírgula reescalado');
  assert.equal(boxDecimal!.adjustment!.dy, Math.round(-41 * f), 'P57/T7: dy da vírgula reescalado');

  // E a reimportação devolve os mesmos ajustes ao documento.
  const { artwork: reArtwork } = await reimportArtwork(bytes, 'achocolatado a5.psd');
  const reWhole = reArtwork.priceParts.find(p => p.role === 'whole');
  assert.equal(reWhole?.adjustments?.rotation, 180, 'P57/T7: rotação restaurada na reimportação');
  const reBoxDecimal = (reArtwork.boxParts ?? []).find(p => p.role === 'boxDecimal');
  assert.equal(reBoxDecimal?.adjustments?.scale, 2.5, 'P57/T7: ×2,5 restaurado na reimportação');
  console.log(`[P57] ajustes preservados com f=${f.toFixed(4)} (rotação 180°, scaleX 1,66, vírgula ×2,5)`);
});

test('P58. Conversão: cópia compatível v1 da cópia convertida omite o registro e restaura (T8)', { skip: !HAS_FIXTURE }, async () => {
  const { bytes } = await convertFixtureToA5();
  const { artwork: convertedArtwork } = await reimportArtwork(bytes, 'achocolatado a5.psd');
  const metaV2 = readSkaleeMetadataFromPsd(readExported(bytes));
  assert.equal(metaV2.status, 'ok');

  const rV1 = await exportDerivedPsdDirect(
    {
      ...appPayloadFromArtwork(convertedArtwork, bytesToAb(bytes), 'C:/fake/p58-copia-v1.psd', {
        posterModel: 'caixa', whole: '8', fraction: '95', hasBoxPrice: true,
        boxQuantity: 12, boxWhole: '107', boxFraction: '40',
      }),
      metadataVersion: 1,
    } as any
  );
  assert.equal(rV1.ok, true, rV1.ok ? '' : rV1.error);
  const metaV1 = readSkaleeMetadataFromPsd(readExported(rV1.bytes!));
  assert.equal(metaV1.status, 'ok', 'P58/T8: a cópia v1 é legível');
  if (metaV1.status === 'ok' && metaV2.status === 'ok') {
    assert.equal(metaV1.metadata.version, 1, 'P58/T8: bloco da cópia é versão 1');
    assert.equal(metaV1.metadata.conversion, undefined, 'P58/T8: cópia v1 NÃO carrega o registro de conversão (D7)');
    assert.equal(metaV1.metadata.expansion, undefined, 'P58/T8: cópia v1 NÃO carrega o registro de expansão');
    const wholeId = convertedArtwork.priceParts.find(p => p.role === 'whole')!.layerId;
    const fromV2 = metaV2.metadata.parts.find(p => p.layerId === wholeId);
    const fromV1 = metaV1.metadata.parts.find(p => p.layerId === wholeId);
    assert.ok(fromV2 && fromV1, 'P58/T8: inteiro presente nos dois blocos');
    assert.deepEqual(fromV1!.originalBounds, fromV2!.originalBounds, 'P58/T8: originais (convertidos) idênticos');
    assert.deepEqual(fromV1!.originalTransform, fromV2!.originalTransform, 'P58/T8: transforms originais idênticos');
  }
  const { artwork: v1Artwork } = await reimportArtwork(rV1.bytes!, 'p58-copia-v1.psd');
  assert.equal(v1Artwork.provenance?.kind, 'skalee', 'P58/T8: a cópia v1 abre COM restauração');
  assert.equal(v1Artwork.conversion, undefined, 'P58/T8: sem registro, a volta guiada não é oferecida na cópia v1');
  console.log('[P58] cópia v1 da convertida: sem registro de conversão, com restauração de geometria');
});

test('P59. Conversão Scantech (Sukita real): converte sem criar rodapé de vencimento (T10)', { skip: !HAS_SUKITA }, async () => {
  const { artwork, bytes } = await artworkFromPsdFile(SUKITA_PSD, 'REFRIGERANTE_SUKITA_SABORES_2L.psd');
  const written = new Map<string, Uint8Array>();
  const result = await convertPsdFormatDirect(
    {
      sourcePsdBuffer: bytesToAb(bytes),
      outputPsdPath: 'C:/fake/sukita a5.psd',
      mode: 'oferta',
      targetConfig: A5_TARGET_CFG,
      fromPaper: 'A6',
      ppi: artwork.canvas.resolutionPpi,
      ...conversionMapsFromArtwork(artwork),
    },
    {
      readSourcePsd: async () => { throw new Error('buffer fornecido'); },
      writeOutputPsd: async (path: string, _sourcePath: string, outBytes: Uint8Array) => {
        written.set(path, outBytes);
      },
    } as any
  );
  assert.equal(result.ok, true, result.ok ? '' : result.error);
  const converted = readExported(written.get('C:/fake/sukita a5.psd')!);
  assert.equal(converted.width, 1748, 'P59/T10: canvas A5');
  assert.equal(converted.height, 2480, 'P59/T10: canvas A5');

  const texts: string[] = [];
  const walk = (layers?: Layer[]): void => {
    for (const layer of layers ?? []) {
      if (layer.text?.text) texts.push(layer.text.text);
      walk(layer.children);
    }
  };
  walk(converted.children);
  assert.ok(
    !texts.some(t => /^VENCIMENTO\b/.test(t.trim())),
    'P59/T10: nenhum rodapé "VENCIMENTO …" pode ser criado pela conversão'
  );
  const validity = texts.find(t => t.includes('OFERTA VÁLIDA ATÉ'));
  assert.ok(validity, 'P59/T10: a linha solta de validade do modelo Scantech continua presente, apenas reescalada');
  const meta = readSkaleeMetadataFromPsd(converted);
  assert.equal(meta.status, 'ok');
  assert.ok(meta.status === 'ok' && meta.metadata.conversion, 'P59/T10: registro de conversão presente');
  console.log(`[P59] Sukita convertido para 1748×2480; linha de validade preservada ("${validity}"), sem rodapé criado`);
});

// ============================================================================
// P60–P61 — Preparação de impressão da conversão (2026-12-12, decisões
// do Lucas): a cópia nasce SEMPRE em tamanho real (100%, sem fit,
// topo, centrada) — o ÷f que dividia a escala gravada foi removido
// por completo na decisão posterior do mesmo dia, junto com a caixa
// de opção do diálogo. Sobre o fixture REAL (que carrega
// 1062/1082/1083/1085/1011/10000 do Photoshop).
// ============================================================================

/** Extrator cru de image resource (cabeçalho PSD de 26 B). */
function rawPsdResource(bytes: Uint8Array, wantedId: number): Uint8Array | null {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let p = 26;
  const colorModeLen = buf.readUInt32BE(p);
  p += 4 + colorModeLen;
  const resourcesLen = buf.readUInt32BE(p);
  p += 4;
  const resourcesEnd = p + resourcesLen;
  while (p < resourcesEnd) {
    if (buf.toString('ascii', p, p + 4) !== '8BIM') break;
    const id = buf.readUInt16BE(p + 4);
    let q = p + 6;
    const nameLen = buf[q];
    const nameField = 1 + nameLen;
    q += nameField + (nameField % 2);
    const size = buf.readUInt32BE(q);
    q += 4;
    if (id === wantedId) return new Uint8Array(buf.subarray(q, q + size));
    p = q + size + (size % 2 === 1 ? 1 : 0);
  }
  return null;
}

async function restoreFromConvertedBytes(convertedBytes: Uint8Array, outPath: string) {
  const meta = readSkaleeMetadataFromPsd(readExported(convertedBytes));
  assert.equal(meta.status, 'ok', 'metadados da cópia legíveis para a volta');
  if (meta.status !== 'ok') throw new Error('sem metadados');
  const record = meta.metadata.conversion;
  assert.ok(record, 'registro de conversão presente');
  const written = new Map<string, Uint8Array>();
  const volta = await convertPsdFormatDirect(
    {
      sourcePsdBuffer: bytesToAb(convertedBytes),
      outputPsdPath: outPath,
      mode: 'caixa',
      restoreFrom: record!,
    },
    {
      readSourcePsd: async () => { throw new Error('buffer fornecido'); },
      writeOutputPsd: async (path: string, _sourcePath: string, outBytes: Uint8Array) => {
        written.set(path, outBytes);
      },
    } as any
  );
  assert.equal(volta.ok, true, volta.ok ? '' : volta.error);
  const bytes = written.get(outPath);
  assert.ok(bytes, 'arquivo restaurado gravado');
  return bytes!;
}

const FIXTURE_PRINT_SCALE = 1.3994910717010498;

test('P60. Conversão (tamanho real, caminho único): 100%, sem fit, topo e Left calculado no fixture real; original intacto; volta com os seis blocos byte a byte', { skip: !HAS_FIXTURE }, async () => {
  const fixtureBytes = new Uint8Array(readFileSync(FIXTURE_PSD));
  const { result, bytes } = await convertFixtureToA5();
  const pp = result.printPrep!;
  assert.equal(pp.mode, 'realSize', 'P60: sem nenhuma opção, a cópia nasce em tamanho real (o ÷f foi removido)');
  assert.equal(pp.scaleAdjusted, true);
  assert.ok(Math.abs((pp.scaleBefore ?? 0) - FIXTURE_PRINT_SCALE) < 1e-12, `P60: antes = ${pp.scaleBefore}`);
  assert.equal(pp.scaleAfter, 1, 'P60: escala gravada = 100% (não mais 139,95% ÷ f)');
  assert.equal(pp.positionWritten, true, 'P60: posição calculada gravada (sem fallback)');
  assert.equal(pp.mediaWidthMm, 210, 'P60: mídia A4 lida do DevMode do próprio arquivo');
  const mmPerPx = 25.4 / 300;
  const imageWidthMm = 1748 * mmPerPx; // 147,9963 mm
  const expectedLeftMm = (210 - imageWidthMm) / 2; // 31,0019 mm
  assert.ok(Math.abs((pp.leftMm ?? 0) - expectedLeftMm) < 1e-6, `P60: Left calculado = ${pp.leftMm} mm`);

  const converted = readExported(bytes);
  const ps = converted.imageResources?.printScale;
  assert.equal(ps?.style, 'user defined', 'P60: fit desligado (estilo explícito)');
  assert.equal(ps?.scale, 1, 'P60: 1062 gravado = 100% (float32 exato)');
  assert.equal(ps?.y, 0, 'P60: topo (y = 0)');
  assert.ok(Math.abs((ps?.x ?? 0) - expectedLeftMm / 25.4) < 1e-6, 'P60: x = Left calculado em polegadas');
  const st = converted.imageResources?.printStyle;
  assert.ok(Math.abs((st?.scale ?? 0) - 1) < 1e-12, 'P60: 1083 gravado = 100% (double)');
  assert.equal(st?.top?.value, 0, 'P60: Top = 0');
  assert.ok(Math.abs((st?.left?.value ?? 0) - (expectedLeftMm / 25.4) * 72) < 0.05, 'P60: Left do 1083 em pontos');

  // Tamanho físico impresso à escala gravada (100%): o canvas sai no
  // tamanho do NOVO formato (não mais no tamanho antigo, como no ÷f)
  const printedW = 1748 * mmPerPx * (pp.scaleAfter ?? 1);
  const printedH = 2480 * mmPerPx * (pp.scaleAfter ?? 1);
  assert.ok(Math.abs(printedW - imageWidthMm) < 0.01, `P60: largura impressa = ${printedW.toFixed(3)} mm`);
  assert.ok(Math.abs(printedH - 209.973) < 0.01, `P60: altura impressa = ${printedH.toFixed(3)} mm`);
  console.log(`[P60] tamanho real: ${(FIXTURE_PRINT_SCALE * 100).toFixed(2)}% → 100,00%; imagem 1748×2480 = ${imageWidthMm.toFixed(2)}×209,97 mm; Left = ${expectedLeftMm.toFixed(2)} mm em folha A4`);

  // O fixture em disco segue intacto, com os 139,95% dele
  const fixtureNow = readPsd(toArrayBuffer(readFileSync(FIXTURE_PSD)), { throwForMissingFeatures: false });
  assert.equal(fixtureNow.imageResources?.printScale?.scale, FIXTURE_PRINT_SCALE, 'P60: original intocado');

  // Volta guiada: TODOS os blocos de impressão byte a byte como no fixture
  const restoredBytes = await restoreFromConvertedBytes(bytes, 'C:/fake/achocolatado a6.psd');
  for (const id of [1062, 1082, 1083, 1085, 1011, 10000]) {
    const a = rawPsdResource(fixtureBytes, id);
    const b = rawPsdResource(restoredBytes, id);
    assert.ok(a && b, `P60: bloco ${id} presente nos dois`);
    assert.ok(Buffer.from(a!).equals(Buffer.from(b!)), `P60: bloco ${id} byte a byte (${a!.length} B)`);
  }
  console.log('[P60] volta: 1062/1082/1083/1085/1011/10000 byte a byte iguais ao fixture');
});

test('P61. Conversão (tamanho real): 100%, sem fit, topo e Left calculado em folha A4; original intacto; volta byte a byte', { skip: !HAS_FIXTURE }, async () => {
  const fixtureBytes = new Uint8Array(readFileSync(FIXTURE_PSD));
  const artwork = fixtureDocArtwork();
  const written = new Map<string, Uint8Array>();
  const result = await convertPsdFormatDirect(
    {
      sourcePsdBuffer: toArrayBuffer(readFileSync(FIXTURE_PSD)),
      outputPsdPath: 'C:/fake/achocolatado a5 real.psd',
      mode: artwork.posterModel ?? 'caixa',
      targetConfig: A5_TARGET_CFG,
      fromPaper: 'A6',
      ppi: 300,
      ...conversionMapsFromArtwork(artwork),
    },
    {
      readSourcePsd: async () => { throw new Error('buffer fornecido'); },
      writeOutputPsd: async (path: string, _sourcePath: string, outBytes: Uint8Array) => {
        written.set(path, outBytes);
      },
    } as any
  );
  assert.equal(result.ok, true, result.ok ? '' : result.error);
  const bytes = written.get('C:/fake/achocolatado a5 real.psd')!;
  const pp = result.printPrep!;
  assert.equal(pp.mode, 'realSize');
  assert.equal(pp.positionWritten, true, 'P61: posição calculada foi gravada (sem fallback)');
  assert.equal(pp.positionFallback, false);
  assert.equal(pp.mediaWidthMm, 210, 'P61: mídia A4 lida do DevMode do próprio arquivo');
  const imageWidthMm = (1748 / 300) * 25.4; // 147,9963 mm
  const expectedLeftMm = (210 - imageWidthMm) / 2; // 31,0019 mm
  assert.ok(Math.abs((pp.leftMm ?? 0) - expectedLeftMm) < 1e-6, `P61: Left calculado = ${pp.leftMm} mm`);
  assert.equal(pp.scaleAfter, 1);

  const converted = readExported(bytes);
  assert.equal(converted.width, 1748);
  assert.equal(converted.height, 2480);
  const ps = converted.imageResources?.printScale;
  assert.equal(ps?.style, 'user defined', 'P61: fit desligado (estilo explícito)');
  assert.equal(ps?.scale, 1, 'P61: escala gravada = 100%');
  assert.equal(ps?.y, 0, 'P61: topo (y = 0)');
  assert.ok(Math.abs((ps?.x ?? 0) - expectedLeftMm / 25.4) < 1e-6, 'P61: x = Left calculado em polegadas');
  const st = converted.imageResources?.printStyle;
  assert.equal(st?.pagePosition, 'PgPs.userDefined');
  assert.ok(Math.abs((st?.scale ?? 0) - 1) < 1e-12, 'P61: Scl do 1083 = 100%');
  assert.equal(st?.top?.value, 0, 'P61: Top = 0');
  assert.ok(Math.abs((st?.left?.value ?? 0) - (expectedLeftMm / 25.4) * 72) < 0.05, 'P61: Left do 1083 em pontos');
  assert.equal(st?.left?.units, 'Distance');
  assert.equal(
    converted.imageResources?.printInformation?.printerName,
    'EPSON L14150',
    'P61: os demais dados de impressão são preservados'
  );
  const devA = rawPsdResource(fixtureBytes, 1085);
  const devB = rawPsdResource(bytes, 1085);
  assert.ok(devA && devB && Buffer.from(devA).equals(Buffer.from(devB)), 'P61: DevMode byte a byte (só lido)');
  console.log(`[P61] tamanho real: 100%, Left = ${expectedLeftMm.toFixed(2)} mm (${((expectedLeftMm / 25.4) * 72).toFixed(2)} pt) em folha A4; imagem 1748×2480 = ${(imageWidthMm).toFixed(2)}×210,00 mm`);

  const fixtureNow = readPsd(toArrayBuffer(readFileSync(FIXTURE_PSD)), { throwForMissingFeatures: false });
  assert.equal(fixtureNow.imageResources?.printScale?.scale, FIXTURE_PRINT_SCALE, 'P61: original continua com 139,95%');

  const restoredBytes = await restoreFromConvertedBytes(bytes, 'C:/fake/achocolatado a6 real.psd');
  for (const id of [1062, 1083]) {
    const a = rawPsdResource(fixtureBytes, id);
    const b = rawPsdResource(restoredBytes, id);
    assert.ok(a && b && Buffer.from(a).equals(Buffer.from(b)), `P61: volta da cópia restaura o bloco ${id} byte a byte`);
  }
  console.log('[P61] volta: 1062/1083 byte a byte iguais ao fixture');
});

// ============================================================================
// P62–P63 — Expositor 2×2 pelo driver Epson (proposta aprovada
// 2026-12-15, D1–D8): a cópia A3 exata no PPI-alvo carrega a arte do
// fixture real com a MESMA álgebra da conversão (ED-03) e sem
// distorção anisotrópica (ED-04). ED-01/02/05/06/07 vivem na suíte
// oficial (tests/expositorDriver.test.ts).
// ============================================================================

test('P62. Expositor/driver ED-03 (Achocolatado real → A3 @450): canvas 5262×7441, PPI 450 gravado, transform exato e glifos × f', { skip: !HAS_FIXTURE }, async () => {
  const artwork = fixtureDocArtwork();
  const written = new Map<string, Uint8Array>();
  const result = await prepareExpositorDriverPsdDirect(
    {
      sourcePsdBuffer: toArrayBuffer(readFileSync(FIXTURE_PSD)),
      outputPsdPath: 'C:/fake/achocolatado expositor-driver-a3-450.psd',
      mode: artwork.posterModel ?? 'caixa',
      targetPpi: 450,
      sourcePpi: 300,
      ...conversionMapsFromArtwork(artwork),
    },
    {
      readSourcePsd: async () => { throw new Error('buffer fornecido'); },
      writeOutputPsd: async (path: string, _sourcePath: string, outBytes: Uint8Array) => {
        written.set(path, outBytes);
      },
    } as any
  );
  assert.equal(result.ok, true, result.ok ? '' : result.error);
  const plan = result.plan!;
  assert.deepEqual(plan.targetCanvas, { width: 5262, height: 7441 });
  assert.equal(plan.factor, plan.fy, 'P62: o fator é o menor dos dois (a altura limita)');
  const bytes = written.get('C:/fake/achocolatado expositor-driver-a3-450.psd')!;
  const copy = readExported(bytes);
  assert.equal(copy.width, 5262, 'P62: largura exata do A3 @450');
  assert.equal(copy.height, 7441, 'P62: altura exata do A3 @450');
  assert.equal(
    (copy as any).imageResources?.resolutionInfo?.horizontalResolution,
    450,
    'P62: o ResolutionInfo da cópia é o PPI-ALVO (a fonte é 300 — vazar 300 era a armadilha medida)'
  );
  // Os blocos que a preparação não edita sobrevivem byte a byte no
  // fixture real (1011/10000 não são tocados). O 1085 tem UMA exceção
  // autorizada (2026-12-16, "configuração de impressão pronta"): o
  // campo dmPaperSize é gravado para A3 na cópia — todos os outros
  // bytes do bloco, idênticos. (Até 2026-12-15 o 1085 era só lido e
  // este teste exigia igualdade total.)
  const fixtureBytes = new Uint8Array(readFileSync(FIXTURE_PSD));
  for (const id of [1011, 10000]) {
    const a = rawPsdResource(fixtureBytes, id);
    const b = rawPsdResource(bytes, id);
    assert.ok(a && b && Buffer.from(a).equals(Buffer.from(b)), `P62: bloco ${id} byte a byte igual ao fixture`);
  }
  {
    const { locateDevModeBase } = await import('../src/features/scantech/formatConversion');
    const a = rawPsdResource(fixtureBytes, 1085);
    const b = rawPsdResource(bytes, 1085);
    assert.ok(a && b, 'P62: bloco 1085 presente no fixture e na cópia');
    assert.equal(b!.length, a!.length, 'P62: o 1085 não muda de tamanho');
    const baseOff = locateDevModeBase(new Uint8Array(a!));
    assert.ok(baseOff !== null, 'P62: base do DEVMODE localizada no fixture real');
    const copyView = new DataView(b!.buffer, b!.byteOffset, b!.byteLength);
    assert.equal(copyView.getInt16(baseOff! + 78, true), 8, 'P62: dmPaperSize da cópia = A3 (DMPAPER_A3)');
    assert.equal(result.printPrep?.paperSizeWritten, true, 'P62: o relatório confirma a gravação do papel');
    for (let i = 0; i < a!.length; i += 1) {
      if (i === baseOff! + 78 || i === baseOff! + 79) continue;
      assert.equal(b![i], a![i], `P62: byte ${i} do 1085 fora do dmPaperSize deve ser idêntico ao fixture`);
    }
  }

  // Paridade prévia×PSD (ED-03) em duas camadas:
  // (a) GEOMETRIA GRAVADA — a prova dura: o transform TySh de cada
  //     parte na cópia é EXATAMENTE f × transform da fonte + offset
  //     (desvio medido: 0,000 em todas as partes);
  // (b) TINTA RASTERIZADA — a caixa do glifo re-renderizado segue a
  //     mesma álgebra, com tolerância de quantização da rasterização:
  //     1 px de arredondamento na fonte é amplificado pelo fator e
  //     soma 1 px no alvo → ⌈f⌉ + 1 px. A tabela plana da proposta
  //     (3 px @450) foi cumprida por 6 de 7 partes; a categoria
  //     (ArialMT) mediu 5 px de desvio de RASTERIZAÇÃO com o transform
  //     gravado exato — por isso a tolerância é consciente de escala,
  //     com a geometria provada em (a).
  const source = readPsd(toArrayBuffer(readFileSync(FIXTURE_PSD)), { throwForMissingFeatures: false });
  const planForMap = { factor: plan.factor, offsetX: plan.offsetX, offsetY: plan.offsetY } as any;
  const { mapTransformWithPlan } = await import('../src/features/scantech/formatConversion');
  const glyphTolerance = Math.ceil(plan.factor) + 1;
  let checked = 0;
  let maxDev = 0;
  for (const group of [artwork.priceParts, artwork.templateParts, artwork.boxParts]) {
    for (const part of group ?? []) {
      if (part.layerId.startsWith('__virtual')) continue;
      const srcLayer = resolveLayerByPathId(source.children, part.layerId);
      const dstLayer = resolveLayerByPathId(copy.children, part.layerId);
      if (!srcLayer?.text || !dstLayer?.text) continue;
      const expectedTransform = mapTransformWithPlan(srcLayer.text.transform as any, planForMap);
      dstLayer.text.transform!.forEach((value, i) => {
        assert.ok(
          Math.abs(value - expectedTransform[i]) <= 0.5,
          `P62 ${part.role} (${part.layerId}): transform[${i}] esperado ${expectedTransform[i]}, obtido ${value} — a geometria gravada deve ser exata`
        );
      });
      const srcGlyph = layerGlyphBox(source, srcLayer);
      const dstGlyph = layerGlyphBox(copy, dstLayer);
      assert.ok(srcGlyph && dstGlyph, `P62 ${part.role}: glifos devem existir`);
      const expected = mapBoxWithPlan(srcGlyph!, planForMap);
      for (const edge of ['left', 'top', 'right', 'bottom'] as const) {
        const dev = Math.abs(dstGlyph![edge] - expected[edge]);
        if (dev > maxDev) maxDev = dev;
        assert.ok(
          dev <= glyphTolerance,
          `P62 ${part.role} (${part.layerId}): aresta ${edge} esperada ${expected[edge]}, obtida ${dstGlyph![edge]} (desvio ${dev}px > ${glyphTolerance}px de quantização)`
        );
      }
      checked++;
    }
  }
  assert.ok(checked >= 5, `P62: partes de texto conferidas (${checked})`);
  console.log(`[P62] cópia A3 @450 do fixture real; ${checked} partes: transform exato (0,000) e glifo × f (desvio máx. ${maxDev}px, tolerância de quantização ${glyphTolerance}px)`);
});

test('P63. Expositor/driver ED-04: círculo raster continua círculo na cópia @450 (sem anisotropia)', async () => {
  // Fonte sintética com pixels reais: círculo preto (r = 100) sobre
  // branco, 300×400 @300 PPI, numa única camada bitmap de tela cheia.
  const srcCanvas = createCanvas(300, 400);
  const sctx = srcCanvas.getContext('2d');
  sctx.fillStyle = '#ffffff';
  sctx.fillRect(0, 0, 300, 400);
  sctx.fillStyle = '#000000';
  sctx.beginPath();
  sctx.arc(150, 200, 100, 0, Math.PI * 2);
  sctx.fill();
  const srcPsd = {
    width: 300,
    height: 400,
    colorMode: 3,
    bitsPerChannel: 8,
    imageResources: {
      resolutionInfo: {
        horizontalResolution: 300,
        horizontalResolutionUnit: 1,
        widthUnit: 2,
        verticalResolution: 300,
        verticalResolutionUnit: 1,
        heightUnit: 2,
      },
    },
    children: [
      { name: 'circulo', left: 0, top: 0, right: 300, bottom: 400, canvas: srcCanvas },
    ],
  };
  const srcBuffer = writePsd(srcPsd as any, {}) as ArrayBuffer;
  const written = new Map<string, Uint8Array>();
  const result = await prepareExpositorDriverPsdDirect(
    {
      sourcePsdBuffer: srcBuffer.slice(0),
      outputPsdPath: 'C:/fake/circulo expositor-driver-a3-450.psd',
      mode: 'oferta',
      targetPpi: 450,
    },
    {
      readSourcePsd: async () => { throw new Error('buffer fornecido'); },
      writeOutputPsd: async (path: string, _sourcePath: string, outBytes: Uint8Array) => {
        written.set(path, outBytes);
      },
    } as any
  );
  assert.equal(result.ok, true, result.ok ? '' : result.error);
  const plan = result.plan!;
  const copy = readExported(written.get('C:/fake/circulo expositor-driver-a3-450.psd')!);
  const composite = (copy as any).canvas;
  assert.ok(composite, 'P63: a cópia carrega a imagem composta');
  const ctx = composite.getContext('2d');
  const img = ctx.getImageData(0, 0, composite.width, composite.height);
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const i = (y * img.width + x) * 4;
      if (img.data[i] < 128 && img.data[i + 3] > 128) {
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
      }
    }
  }
  assert.ok(left !== Infinity, 'P63: o círculo aparece na cópia');
  const w = right + 1 - left;
  const h = bottom + 1 - top;
  const ratio = w / h;
  assert.ok(
    ratio >= 0.999 && ratio <= 1.001,
    `P63: razão largura/altura do círculo = ${ratio.toFixed(4)} (esperado 0,999–1,001 — sem distorção anisotrópica)`
  );
  const expectedDiameter = 200 * plan.factor;
  assert.ok(
    Math.abs(w - expectedDiameter) <= 8 && Math.abs(h - expectedDiameter) <= 8,
    `P63: diâmetro ${w}×${h} ≈ ${expectedDiameter.toFixed(1)} px (f × 200)`
  );
  const centerX = (left + right + 1) / 2;
  const centerY = (top + bottom + 1) / 2;
  assert.ok(Math.abs(centerX - (150 * plan.factor + plan.offsetX)) <= 8, `P63: centro X ${centerX}`);
  assert.ok(Math.abs(centerY - (200 * plan.factor + plan.offsetY)) <= 8, `P63: centro Y ${centerY}`);
  console.log(`[P63] círculo 200px → ${w}×${h}px (razão ${ratio.toFixed(4)}), centro (${centerX.toFixed(1)}, ${centerY.toFixed(1)})`);
});

// ---------- Piloto Scantech (2026-12-18) — portão do fluxo no job ----------
// Com standardProfile, a conversão de rodapé do build 127 NÃO se aplica
// (a linha solta "OFERTA VÁLIDA ATÉ" fica visível com o texto confirmado
// e nenhum rodapé "VENCIMENTO" é criado) e a sombra fixada do perfil é
// gravada nas camadas de preço. O mesmo job SEM o marcador (controle)
// converte — prova de que o portão é o marcador do piloto.
function buildGatePsdBuffer(): ArrayBuffer {
  const blank = (w: number, h: number) => createCanvas(Math.max(1, w), Math.max(1, h));
  const textLayer = (
    name: string,
    text: string,
    bounds: { left: number; top: number; right: number; bottom: number }
  ) => ({
    name,
    left: bounds.left, top: bounds.top, right: bounds.right, bottom: bounds.bottom,
    canvas: blank(bounds.right - bounds.left, bounds.bottom - bounds.top),
    text: {
      text,
      transform: [1, 0, 0, 1, bounds.left, bounds.top],
      style: { font: { name: 'Zullia' }, fontSize: 50, fillColor: cmykRed },
    },
  });
  const psd: any = {
    width: SYNTH_W, height: SYNTH_H, channels: 3, bitsPerChannel: 8, colorMode: 3,
    children: [
      textLayer('4', '4', { left: 65, top: 418, right: 408, bottom: 899 }),
      textLayer('99', '99', { left: 436, top: 414, right: 798, bottom: 657 }),
      textLayer(',', ',', { left: 462, top: 735, right: 533, bottom: 829 }),
      textLayer('OFERTA', 'OFERTA VÁLIDA ATÉ 13 / 12', { left: 119, top: 1100, right: 800, bottom: 1160 }),
    ],
  };
  const out: any = writePsd(psd);
  return toArrayBuffer(Buffer.isBuffer(out) ? out : Buffer.from(out as ArrayBuffer));
}

async function runGateJob(standardProfile: boolean): Promise<Psd> {
  const buf = buildGatePsdBuffer();
  let captured: Uint8Array | null = null;
  const io: ScantechDirectExportIo = {
    readSourcePsd: async () => buf.slice(0),
    writeOutputPsd: async (_out, _src, bytes) => {
      captured = bytes;
      return { fileSize: bytes.length };
    },
  };
  const job = {
    itemId: 'gate-1', f7: '12345', description: 'PORTÃO',
    sourcePsdPath: 'C:/fake/fonte.psd', outputPsdPath: 'C:/fake/saida.psd',
    wholeLayerId: '0', fractionLayerId: '1', decimalLayerId: '2', fractionRuleLayerId: null,
    validityLayerId: '3',
    wholeValue: '4', fractionValue: '99',
    validityText: 'OFERTA VÁLIDA ATÉ 20/12',
    rotateDeltaDeg: 0, skewDeltaDeg: 0, horizontalScale: 1, normalizedTransform: null,
    allowSamePath: true,
    ...(standardProfile
      ? { standardProfile: 'scantech-v1' as const, standardShadow: { dx: 22.1, dy: 23.7, blur: 4.1 } }
      : {}),
  } as unknown as ScantechExportJob;
  const res = await executeScantechDirectExportJob(job, io);
  assert.equal(res.ok, true, res.error ?? '');
  assert.ok(captured, 'job deve gravar os bytes do PSD');
  return readPsd(toArrayBuffer(Buffer.from(captured!)), { throwForMissingFeatures: false });
}

function collectLayers(psd: Psd): Layer[] {
  const out: Layer[] = [];
  const walk = (children?: Layer[]) => {
    for (const l of children ?? []) {
      out.push(l);
      if (l.children) walk(l.children);
    }
  };
  walk(psd.children);
  return out;
}

test('P64 piloto Scantech: com standardProfile a linha solta fica e a sombra é gravada; sem, converte (controle)', async () => {
  const pilot = await runGateJob(true);
  const pilotLayers = collectLayers(pilot);
  const loosePilot = pilotLayers.find(l => l.text?.text?.includes('OFERTA VÁLIDA ATÉ'));
  assert.ok(loosePilot, 'linha solta de validade existe no piloto');
  assert.notEqual(loosePilot.hidden, true, 'linha solta NÃO é ocultada no piloto');
  assert.ok(
    loosePilot.text?.text?.includes('20/12'),
    `texto confirmado aplicado na linha solta: ${loosePilot.text?.text}`
  );
  assert.ok(
    !pilotLayers.some(l => /^VENCIMENTO\b/.test(l.text?.text ?? '') || l.name === 'Rodapé Vencimento (faixa)'),
    'nenhum rodapé de vencimento é criado no piloto'
  );
  const wholePilot = pilotLayers.find(l => l.name === '4');
  const shadow = wholePilot?.effects?.dropShadow?.find(s => s.enabled !== false);
  assert.ok(shadow, 'inteiro carrega dropShadow no piloto');
  const dist = typeof shadow.distance === 'number' ? shadow.distance : shadow.distance?.value;
  const size = typeof shadow.size === 'number' ? shadow.size : shadow.size?.value;
  assert.equal(dist, Math.round(Math.hypot(22.1, 23.7)), `distância da sombra: ${dist}`);
  assert.equal(size, 4, `blur da sombra: ${size}`);

  const legacy = await runGateJob(false);
  const legacyLayers = collectLayers(legacy);
  const looseLegacy = legacyLayers.find(
    l => l.text?.text?.includes('OFERTA VÁLIDA ATÉ') && l.name === 'OFERTA'
  );
  assert.equal(looseLegacy?.hidden, true, 'controle: fora do piloto a linha solta é ocultada');
  assert.ok(
    legacyLayers.some(l => /^VENCIMENTO\b/.test(l.text?.text ?? '')),
    'controle: fora do piloto o rodapé VENCIMENTO é criado'
  );
  const wholeLegacy = legacyLayers.find(l => l.name === '4');
  assert.ok(
    !wholeLegacy?.effects?.dropShadow?.length,
    'controle: sem marcador, nenhuma sombra do padrão é gravada'
  );
});
