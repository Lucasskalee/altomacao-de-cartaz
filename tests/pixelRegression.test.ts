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
  type ScantechDirectExportIo,
} from '../src/features/scantech/directExport';
import { resolveFontFamily, resolveFontWeight } from '../src/components/editor/importedRenderer';
import { serialize, deserialize } from '../src/features/cartazes/serialization';
import type { ImportedArtwork } from '../src/features/cartazes/types';
import type { ScantechExportJob } from '../src/features/scantech/types';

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
