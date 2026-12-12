// Piloto "A6 no topo da folha A4" (2026-12-12, plano aprovado
// PLANO-A6-TOPO-A4.md §5.1 itens 1–12, §10.3, §11.3 + cuidados do
// Lucas: margens físicas a 100% no arquivo, referências internas da
// folha de calibração, transparência/fundo branco/bounds da camada).
//
// A suíte roda na suíte oficial (canvas simulado do ag-psd), então os
// testes de exportação injetam uma fábrica de canvas RGBA em memória
// (implementação mínima e determinística, vizinho-mais-próximo) — o
// MESMO código de produção roda; só a superfície de desenho muda, como
// já acontece com o initializeCanvas simulado das demais suítes. A
// leitura de volta usa readPsd(useImageData) — pixels reais decodifica-
// dos dos bytes gravados, sem depender de canvas.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readPsd, writePsd } from 'ag-psd';
import type { MountingState, PrintableArea } from '../src/features/montagem/types';
import {
  acceptSmallerSize,
  applyArtFormat,
  applyScaleMode,
  computeOverflow,
  createMountingState,
  describeScale,
  detectConflict,
  dragArt,
  hasOverflow,
  mountingToPixels,
  moveArtTo,
  naturalSizeMm,
  printableAreaFromCalibration,
  resizeArtByCorner,
  unvalidatedPrintableArea,
} from '../src/features/montagem/geometry';
import {
  loadMontagemPreset,
  saveMontagemPreset,
  upsertCalibration,
  findCalibrationForKey,
  MONTAGEM_PRESET_STORAGE_KEY,
  type StorageLike,
} from '../src/features/montagem/persistence';
import {
  buildCalibrationKey,
  createCalibrationRecord,
  exportCalibrationSheetPsd,
  DEFAULT_SETTINGS_FINGERPRINT,
} from '../src/features/montagem/calibration';
import {
  buildArtCompositeCanvas,
  buildMontagemFileName,
  exportMontagemPsd,
} from '../src/features/montagem/exportMontagem';
import type { ScantechDirectExportIo } from '../src/features/scantech/directExport';

// ---------------------------------------------------------------------------
// Canvas RGBA em memória (superfície de teste determinística)
// ---------------------------------------------------------------------------

function parseColor(style: string): [number, number, number, number] {
  const s = String(style).trim();
  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (hex.length === 3) {
      return [
        parseInt(hex[0] + hex[0], 16),
        parseInt(hex[1] + hex[1], 16),
        parseInt(hex[2] + hex[2], 16),
        255,
      ];
    }
    return [
      parseInt(hex.slice(0, 2), 16),
      parseInt(hex.slice(2, 4), 16),
      parseInt(hex.slice(4, 6), 16),
      255,
    ];
  }
  const m = s.match(/rgba?\(([^)]+)\)/);
  if (m) {
    const parts = m[1].split(',').map(v => Number(v.trim()));
    return [parts[0] || 0, parts[1] || 0, parts[2] || 0, Math.round((parts[3] ?? 1) * 255)];
  }
  return [0, 0, 0, 255];
}

class TestCanvasContext {
  fillStyle = '#000000';
  globalAlpha = 1;
  globalCompositeOperation = 'source-over';
  shadowOffsetX = 0;
  shadowOffsetY = 0;
  shadowBlur = 0;
  shadowColor = 'rgba(0,0,0,0)';
  font = '';
  private stack: Array<{ fillStyle: string; globalAlpha: number; globalCompositeOperation: string }> = [];
  constructor(private canvas: TestCanvas) {}
  save() {
    this.stack.push({
      fillStyle: this.fillStyle,
      globalAlpha: this.globalAlpha,
      globalCompositeOperation: this.globalCompositeOperation,
    });
  }
  restore() {
    const s = this.stack.pop();
    if (s) {
      this.fillStyle = s.fillStyle;
      this.globalAlpha = s.globalAlpha;
      this.globalCompositeOperation = s.globalCompositeOperation;
    }
  }
  private blend(dx: number, dy: number, sr: number, sg: number, sb: number, sa: number) {
    if (dx < 0 || dy < 0 || dx >= this.canvas.width || dy >= this.canvas.height) return;
    const data = this.canvas.pixels;
    const i = (dy * this.canvas.width + dx) * 4;
    const srcA = (sa / 255) * this.globalAlpha;
    if (this.globalCompositeOperation === 'source-in') {
      const dstA = data[i + 3] / 255;
      data[i] = sr;
      data[i + 1] = sg;
      data[i + 2] = sb;
      data[i + 3] = Math.round(255 * srcA * dstA);
      return;
    }
    // source-over
    const dstA = data[i + 3] / 255;
    const outA = srcA + dstA * (1 - srcA);
    if (outA <= 0) {
      data[i + 3] = 0;
      return;
    }
    data[i] = Math.round((sr * srcA + data[i] * dstA * (1 - srcA)) / outA);
    data[i + 1] = Math.round((sg * srcA + data[i + 1] * dstA * (1 - srcA)) / outA);
    data[i + 2] = Math.round((sb * srcA + data[i + 2] * dstA * (1 - srcA)) / outA);
    data[i + 3] = Math.round(255 * outA);
  }
  fillRect(x: number, y: number, w: number, h: number) {
    const [r, g, b, a] = parseColor(this.fillStyle);
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.canvas.width, Math.ceil(x + w));
    const y1 = Math.min(this.canvas.height, Math.ceil(y + h));
    for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) this.blend(xx, yy, r, g, b, a);
  }
  clearRect(x: number, y: number, w: number, h: number) {
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.canvas.width, Math.ceil(x + w));
    const y1 = Math.min(this.canvas.height, Math.ceil(y + h));
    for (let yy = y0; yy < y1; yy++) {
      for (let xx = x0; xx < x1; xx++) {
        const i = (yy * this.canvas.width + xx) * 4;
        this.canvas.pixels[i] = 0;
        this.canvas.pixels[i + 1] = 0;
        this.canvas.pixels[i + 2] = 0;
        this.canvas.pixels[i + 3] = 0;
      }
    }
  }
  drawImage(src: any, dx: number, dy: number, dw?: number, dh?: number) {
    const sw = src.width as number;
    const sh = src.height as number;
    const targetW = dw ?? sw;
    const targetH = dh ?? sh;
    const srcPixels: Uint8ClampedArray =
      src instanceof TestCanvas ? src.pixels : src.imageData?.data ?? src.data;
    if (!srcPixels) return;
    for (let ty = 0; ty < targetH; ty++) {
      const sy = Math.min(sh - 1, Math.floor(((ty + 0.5) * sh) / targetH));
      for (let tx = 0; tx < targetW; tx++) {
        const sx = Math.min(sw - 1, Math.floor(((tx + 0.5) * sw) / targetW));
        const si = (sy * sw + sx) * 4;
        this.blend(
          Math.round(dx) + tx,
          Math.round(dy) + ty,
          srcPixels[si],
          srcPixels[si + 1],
          srcPixels[si + 2],
          srcPixels[si + 3]
        );
      }
    }
  }
  putImageData(img: { data: Uint8ClampedArray; width: number; height: number }, dx: number, dy: number) {
    for (let y = 0; y < img.height; y++) {
      for (let x = 0; x < img.width; x++) {
        const tx = dx + x;
        const ty = dy + y;
        if (tx < 0 || ty < 0 || tx >= this.canvas.width || ty >= this.canvas.height) continue;
        const si = (y * img.width + x) * 4;
        const di = (ty * this.canvas.width + tx) * 4;
        this.canvas.pixels[di] = img.data[si];
        this.canvas.pixels[di + 1] = img.data[si + 1];
        this.canvas.pixels[di + 2] = img.data[si + 2];
        this.canvas.pixels[di + 3] = img.data[si + 3];
      }
    }
  }
  getImageData(x: number, y: number, w: number, h: number) {
    const data = new Uint8ClampedArray(w * h * 4);
    for (let yy = 0; yy < h; yy++) {
      for (let xx = 0; xx < w; xx++) {
        const sx = x + xx;
        const sy = y + yy;
        if (sx < 0 || sy < 0 || sx >= this.canvas.width || sy >= this.canvas.height) continue;
        const si = (sy * this.canvas.width + sx) * 4;
        const di = (yy * w + xx) * 4;
        data[di] = this.canvas.pixels[si];
        data[di + 1] = this.canvas.pixels[si + 1];
        data[di + 2] = this.canvas.pixels[si + 2];
        data[di + 3] = this.canvas.pixels[si + 3];
      }
    }
    return { data, width: w, height: h };
  }
  fillText() {}
  measureText(txt: string) {
    return { width: txt.length * 10 };
  }
}

class TestCanvas {
  pixels: Uint8ClampedArray;
  private ctx: TestCanvasContext;
  constructor(
    public width: number,
    public height: number
  ) {
    this.pixels = new Uint8ClampedArray(width * height * 4);
    this.ctx = new TestCanvasContext(this);
  }
  getContext(kind: string) {
    return kind === '2d' ? this.ctx : null;
  }
  toDataURL() {
    return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  }
}

function makeFactory() {
  const created: TestCanvas[] = [];
  const factory = (w: number, h: number) => {
    const c = new TestCanvas(w, h);
    created.push(c);
    return c;
  };
  return { factory, created };
}

function pxAt(source: { pixels?: Uint8ClampedArray; data?: Uint8ClampedArray; width: number }, x: number, y: number) {
  const data = (source.pixels ?? source.data)!;
  const i = (y * source.width + x) * 4;
  return [data[i], data[i + 1], data[i + 2], data[i + 3]];
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const REAL_ART_PX = { width: 1179, height: 1770 };
const REAL_PPI = 300;
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** DEVMODE sintético A4 (mesma construção da suíte de conversão). */
function buildSyntheticDevMode(): Uint8Array {
  const prefix = new Uint8Array([2, 0, 0, 0, 0x6e, 0x69, 0x57, 0x20, 1, 0, 0, 0]);
  const dm = new Uint8Array(220);
  const view = new DataView(dm.buffer);
  const name = 'EPSON L14150';
  for (let i = 0; i < name.length; i += 1) view.setUint16(i * 2, name.charCodeAt(i), true);
  view.setUint16(64, 0x0401, true);
  view.setUint16(66, 0x0401, true);
  view.setUint16(68, 220, true);
  view.setUint16(70, 0, true);
  view.setUint32(72, 0x00002f0f, true);
  view.setInt16(76, 1, true);
  view.setInt16(78, 9, true);
  view.setInt16(80, 2970, true);
  view.setInt16(82, 2100, true);
  view.setInt16(84, 100, true);
  const out = new Uint8Array(prefix.length + dm.length);
  out.set(prefix);
  out.set(dm, prefix.length);
  return out;
}

/** Arte da loja: fundo vermelho, janela transparente, faixas finas
 * (texto pequeno) e um bloco azul — 1179×1770 px. */
function buildSourceArtCanvas(): TestCanvas {
  const c = new TestCanvas(REAL_ART_PX.width, REAL_ART_PX.height);
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#C81E1E';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.clearRect(100, 100, 200, 150); // janela transparente
  for (let x = 400; x < 500; x += 2) {
    ctx.fillStyle = (x / 2) % 2 === 0 ? '#000000' : '#FFFFFF';
    ctx.fillRect(x, 800, 2, 20);
  }
  ctx.fillStyle = '#1D4ED8';
  ctx.fillRect(600, 1200, 120, 80);
  return c;
}

function buildSourcePsdBuffer(opts?: { withPrintBlocks?: boolean }): ArrayBuffer {
  const psd = {
    width: REAL_ART_PX.width,
    height: REAL_ART_PX.height,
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
      ...(opts?.withPrintBlocks
        ? {
            printScale: { style: 'user defined', x: 1.25, y: 0, scale: 1.3994910717010498 },
            printStyle: {
              pagePosition: 'PgPs.userDefined',
              left: { value: 90, units: 'Distance' },
              top: { value: 0, units: 'Distance' },
              scale: 1.3994910717010498,
              resolution: { value: 300, units: 'Pixels' },
              vectorData: true,
              cropWhenPrinting: false,
              cropRect: { top: 0, left: 0, bottom: 825, right: 579 },
            },
            windowsDevMode: buildSyntheticDevMode(),
          }
        : {}),
    },
    children: [
      {
        name: 'arte',
        left: 0,
        top: 0,
        right: REAL_ART_PX.width,
        bottom: REAL_ART_PX.height,
        canvas: buildSourceArtCanvas(),
      },
    ],
  };
  const buffer = writePsd(psd as any) as ArrayBuffer;
  return buffer.slice(0);
}

function memoryIo(source: ArrayBuffer) {
  const written = new Map<string, Uint8Array>();
  const io: ScantechDirectExportIo = {
    readSourcePsd: async () => source,
    writeOutputPsd: async (outputPath, _src, bytes) => {
      written.set(outputPath, bytes);
      return { fileSize: bytes.length };
    },
  };
  return { io, written };
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function approx(actual: number, expected: number, tol: number, label: string) {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${label}: esperado ${expected} ±${tol}, obtido ${actual}`
  );
}

const realState = (area?: PrintableArea): MountingState =>
  createMountingState({ artNaturalPx: REAL_ART_PX, ppi: REAL_PPI, area });

// ---------------------------------------------------------------------------
// Item 1 — geometria do encaixe (tabela de proporções)
// ---------------------------------------------------------------------------

test('montagem M1: encaixe proporcional — tabela de proporções sem cortar nem esticar', () => {
  // ppi 254 ⇒ 10 px por mm (números limpos)
  const cases: Array<{
    nome: string;
    px: { width: number; height: number };
    esperado: { w: number; h: number };
  }> = [
    { nome: 'A6 exata', px: { width: 1050, height: 1480 }, esperado: { w: 105, h: 148 } },
    { nome: 'quadrada 100×100', px: { width: 1000, height: 1000 }, esperado: { w: 105, h: 105 } },
    { nome: 'paisagem 148×105', px: { width: 1480, height: 1050 }, esperado: { w: 105, h: 74.49 } },
    { nome: 'menor que a caixa (amplia)', px: { width: 500, height: 500 }, esperado: { w: 105, h: 105 } },
    { nome: 'maior que a caixa (reduz)', px: { width: 2000, height: 3000 }, esperado: { w: 98.67, h: 148 } },
  ];
  for (const c of cases) {
    const s = createMountingState({ artNaturalPx: c.px, ppi: 254 });
    const nat = naturalSizeMm(s);
    approx(s.art.widthMm, c.esperado.w, 0.01, `${c.nome} largura`);
    approx(s.art.heightMm, c.esperado.h, 0.01, `${c.nome} altura`);
    assert.ok(
      Math.abs(s.art.widthMm / s.art.heightMm - nat.widthMm / nat.heightMm) < 1e-9,
      `${c.nome}: proporção preservada`
    );
    assert.ok(s.art.widthMm <= 105 + 1e-9 && s.art.heightMm <= 148 + 1e-9, `${c.nome}: dentro da caixa`);
  }
  // Caso real da loja (plano §3.2): 99,82×149,86 → 98,58×148,00, left 55,71
  const real = realState();
  const nat = naturalSizeMm(real);
  approx(nat.widthMm, 99.82, 0.01, 'natural largura');
  approx(nat.heightMm, 149.86, 0.01, 'natural altura');
  approx(real.art.widthMm, 98.58, 0.01, 'real largura ocupada');
  approx(real.art.heightMm, 148.0, 0.01, 'real altura ocupada');
  approx(real.leftMm, 55.71, 0.01, 'real esquerda');
  assert.equal(real.topMm, 0);
  assert.equal(real.scaleMode, 'fit-box');
});

// ---------------------------------------------------------------------------
// Item 2 — posição inicial do preset (com e sem calibração)
// ---------------------------------------------------------------------------

test('montagem M2: posição inicial — centro/topo da área, com calibração assimétrica desloca', () => {
  const semCalib = realState();
  approx(semCalib.leftMm, (210 - semCalib.art.widthMm) / 2, 1e-9, 'centro na folha');
  assert.equal(semCalib.topMm, 0);

  const record = createCalibrationRecord({
    key: buildCalibrationKey({ printerLabel: 'EPSON L14150' }),
    marginsMm: { top: 5, right: 30, bottom: 15, left: 10 },
  });
  const area = printableAreaFromCalibration(record);
  assert.deepEqual(
    { l: area.leftMm, t: area.topMm, w: area.widthMm, h: area.heightMm },
    { l: 10, t: 5, w: 170, h: 277 }
  );
  const comCalib = realState(area);
  approx(comCalib.leftMm, 10 + (170 - comCalib.art.widthMm) / 2, 1e-9, 'centro na área medida');
  approx(comCalib.leftMm, 45.71, 0.01, 'centro deslocado pelas margens');
  assert.equal(comCalib.topMm, 5, 'topo = margem superior medida');
});

// ---------------------------------------------------------------------------
// Item 4 — arrastar / redimensionar / snap
// ---------------------------------------------------------------------------

test('montagem M4: arrastar e redimensionar — proporção invariante, âncora fixa, clamp e snap', () => {
  const s0 = realState();
  const area = unvalidatedPrintableArea();
  const off = { snapEnabled: false, area };
  const on = { snapEnabled: true, area };

  // Redimensionar: altura deriva da proporção; canto superior esquerdo fixo (D3)
  const resized = resizeArtByCorner(s0, 60, off);
  approx(resized.art.widthMm, 60, 1e-9, 'largura redimensionada');
  approx(
    resized.art.heightMm,
    60 * (149.86 / 99.82),
    0.01,
    'altura proporcional'
  );
  assert.equal(resized.leftMm, s0.leftMm, 'âncora: esquerda fixa');
  assert.equal(resized.topMm, s0.topMm, 'âncora: topo fixo');
  assert.equal(resized.scaleMode, 'manual');

  // Arrastar além da folha: clamp rígido
  const dragged = dragArt(s0, 500, 500, off);
  approx(dragged.leftMm, 210 - s0.art.widthMm, 1e-9, 'clamp direita');
  approx(dragged.topMm, 297 - s0.art.heightMm, 1e-9, 'clamp base');
  const draggedNeg = dragArt(s0, -500, -500, off);
  assert.equal(draggedNeg.leftMm, 0);
  assert.equal(draggedNeg.topMm, 0);

  // Snap (D7): a ≤1 mm do centro/topo encaixa; fora da faixa, não
  const snapped = dragArt(s0, 0.8, 0.5, on);
  approx(snapped.leftMm, s0.leftMm, 1e-9, 'snap devolve ao centro');
  assert.equal(snapped.topMm, 0, 'snap devolve ao topo');
  const notSnapped = dragArt(s0, 1.5, 2, on);
  approx(notSnapped.leftMm, s0.leftMm + 1.5, 1e-9, 'fora da faixa não encaixa (esquerda)');
  approx(notSnapped.topMm, 2, 1e-9, 'fora da faixa não encaixa (topo)');

  // Snap no redimensionar: largura a ≤1 mm da caixa encaixa na caixa
  const snappedWidth = resizeArtByCorner(s0, 104.5, on);
  approx(snappedWidth.art.widthMm, 105, 1e-9, 'snap na largura da caixa');
  const freeWidth = resizeArtByCorner(s0, 103, on);
  approx(freeWidth.art.widthMm, 103, 1e-9, 'fora da faixa mantém a largura');

  // Campos numéricos: mover para valores exatos
  const moved = moveArtTo(s0, 20, 30, off);
  assert.equal(moved.leftMm, 20);
  assert.equal(moved.topMm, 30);
});

// ---------------------------------------------------------------------------
// Item 8 — modos de escala
// ---------------------------------------------------------------------------

test('montagem M8: modos de escala — physical é o natural (s=1) mesmo acima da caixa', () => {
  const area = unvalidatedPrintableArea();
  const s0 = realState(area);
  const physical = applyScaleMode(s0, 'physical', area);
  const nat = naturalSizeMm(s0);
  approx(physical.art.widthMm, nat.widthMm, 1e-9, 'physical largura = natural');
  approx(physical.art.heightMm, nat.heightMm, 1e-9, 'physical altura = natural');
  approx(physical.art.widthMm, 99.82, 0.01, 'physical 99,82');
  approx(physical.art.heightMm, 149.86, 0.01, 'physical 149,86 (acima da caixa A6)');
  assert.ok(physical.art.heightMm > physical.box.heightMm, 'a caixa NÃO força redução no physical');
  assert.equal(describeScale(physical).percent, 100);
  approx(physical.leftMm, (210 - nat.widthMm) / 2, 1e-9, 'physical mantém a âncora');
  assert.equal(physical.topMm, 0);

  // Trocar de modo recalcula a partir do natural: a volta é exata
  const back = applyScaleMode(physical, 'fit-box', area);
  assert.deepEqual(back, s0);

  // Manual: o rótulo muda, a geometria não
  const manual = dragArt(s0, 5, 5, { snapEnabled: false, area });
  assert.equal(manual.scaleMode, 'manual');
  const relabeled = applyScaleMode(manual, 'manual', area);
  assert.deepEqual(relabeled, manual);
});

// ---------------------------------------------------------------------------
// Item 5 — persistência (round-trip, degradação, preset após reinício)
// ---------------------------------------------------------------------------

class MemoryStorage implements StorageLike {
  private map = new Map<string, string>();
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.map.set(k, v);
  }
}

test('montagem M5: persistência — round-trip, degradação tolerante e preset após reiniciar', () => {
  const storage = new MemoryStorage();
  const record = createCalibrationRecord({
    key: buildCalibrationKey({ printerLabel: 'EPSON L14150' }),
    marginsMm: { top: 4, right: 6, bottom: 8, left: 5 },
  });
  saveMontagemPreset(
    {
      version: 1,
      artFormat: 'A5',
      snapEnabled: false,
      calibrations: [record],
      lastState: {
        artFormat: 'A5',
        scaleMode: 'manual',
        artNaturalPx: { ...REAL_ART_PX },
        leftMm: 30,
        topMm: 2,
        artWidthMm: 120,
      },
    },
    storage
  );
  const loaded = loadMontagemPreset(storage);
  assert.equal(loaded.artFormat, 'A5');
  assert.equal(loaded.snapEnabled, false);
  assert.equal(loaded.calibrations.length, 1);
  assert.deepEqual(loaded.calibrations[0].marginsMm, { top: 4, right: 6, bottom: 8, left: 5 });
  assert.equal(loaded.lastState?.artWidthMm, 120);

  // "Reiniciar o aplicativo": nova leitura do mesmo armazenamento
  // devolve o formato A5 salvo — sem voltar a A6 por padrão escondido.
  const afterRestart = loadMontagemPreset(storage);
  assert.equal(afterRestart.artFormat, 'A5');
  const state = createMountingState({
    artNaturalPx: REAL_ART_PX,
    ppi: REAL_PPI,
    artFormat: afterRestart.artFormat,
  });
  assert.deepEqual(state.box, { widthMm: 148, heightMm: 210 });

  // JSON malformado degrada para o padrão, sem erro
  storage.setItem(MONTAGEM_PRESET_STORAGE_KEY, '{isso nao e json');
  const degraded = loadMontagemPreset(storage);
  assert.equal(degraded.artFormat, 'A6');
  assert.equal(degraded.snapEnabled, true);
  assert.equal(degraded.calibrations.length, 0);
});

// ---------------------------------------------------------------------------
// Item 9 — calibração por chave (matriz)
// ---------------------------------------------------------------------------

test('montagem M9: calibração por chave — matriz de compatibilidade e coexistência', () => {
  const baseKey = buildCalibrationKey({ printerLabel: 'EPSON L14150' });
  const record = createCalibrationRecord({
    key: baseKey,
    marginsMm: { top: 5, right: 5, bottom: 5, left: 5 },
  });
  let preset = upsertCalibration(loadMontagemPreset(new MemoryStorage()), record);

  // Chave idêntica (caixa do rótulo não importa) ⇒ reutiliza
  assert.ok(
    findCalibrationForKey(preset, buildCalibrationKey({ printerLabel: 'epson l14150' })),
    'mesma chave encontra o registro'
  );
  // Qualquer campo diferente ⇒ NÃO reutiliza (volta a "não validada")
  assert.equal(
    findCalibrationForKey(preset, buildCalibrationKey({ printerLabel: 'HP LaserJet' })),
    null,
    'outra impressora não reutiliza'
  );
  assert.equal(
    findCalibrationForKey(preset, { ...baseKey, paperFormat: 'A3' }),
    null,
    'outro papel não reutiliza'
  );
  assert.equal(
    findCalibrationForKey(preset, { ...baseKey, orientation: 'landscape' }),
    null,
    'outra orientação não reutiliza'
  );
  assert.equal(
    findCalibrationForKey(preset, { ...baseKey, settingsFingerprint: 'escala 100%, com ajustar à mídia' }),
    null,
    'outras configurações não reutilizam'
  );
  // O formato da ARTE não faz parte da chave (§11.4)
  assert.ok(!('artFormat' in baseKey), 'artFormat fora da chave');
  assert.deepEqual(Object.keys(baseKey).sort(), [
    'orientation',
    'paperFormat',
    'printerLabel',
    'settingsFingerprint',
  ]);
  assert.equal(DEFAULT_SETTINGS_FINGERPRINT, 'escala 100%, sem ajustar à mídia');

  // Registros de chaves diferentes coexistem; mesma chave substitui
  const other = createCalibrationRecord({
    key: buildCalibrationKey({ printerLabel: 'HP LaserJet' }),
    marginsMm: { top: 3, right: 3, bottom: 3, left: 3 },
  });
  preset = upsertCalibration(preset, other);
  assert.equal(preset.calibrations.length, 2);
  const updated = createCalibrationRecord({
    key: baseKey,
    marginsMm: { top: 9, right: 9, bottom: 9, left: 9 },
  });
  preset = upsertCalibration(preset, updated);
  assert.equal(preset.calibrations.length, 2, 'mesma chave substitui, não duplica');
  assert.equal(
    findCalibrationForKey(preset, baseKey)?.marginsMm.top,
    9,
    'o registro vigente é o mais recente da chave'
  );

  // Medição impossível é recusada com mensagem clara (folha menor
  // que a soma das margens medidas)
  assert.throws(
    () =>
      createCalibrationRecord({
        key: buildCalibrationKey({ printerLabel: 'X' }),
        marginsMm: { top: 0, right: 80, bottom: 0, left: 80 },
        sheet: { widthMm: 150, heightMm: 200 },
      }),
    /fecham a largura/
  );
  assert.throws(
    () =>
      createCalibrationRecord({
        key: buildCalibrationKey({ printerLabel: '  ' }),
        marginsMm: { top: 0, right: 0, bottom: 0, left: 0 },
      }),
    /rótulo da impressora/
  );
});

// ---------------------------------------------------------------------------
// Itens 3/6/10/11 + cuidados 1 e 3 — exportação
// ---------------------------------------------------------------------------

test('montagem M3: identidade prévia × exportação (A6) — camada e canvas exatos do plano', async () => {
  const source = buildSourcePsdBuffer();
  const { io, written } = memoryIo(source);
  const { factory } = makeFactory();
  const state = realState();
  const pixels = mountingToPixels(state);
  assert.deepEqual(pixels.canvas, { width: 2480, height: 3508 });
  assert.deepEqual(pixels.layer, { left: 658, top: 0, width: 1164, height: 1748 });

  const res = await exportMontagemPsd(
    {
      sourcePsdPath: 'C:\\loja\\achocolatado.psd',
      outputPsdPath: 'C:\\loja\\achocolatado-montagem-a4.psd',
      state,
      printableArea: unvalidatedPrintableArea(),
      createCanvas: factory,
    },
    io
  );
  assert.equal(res.ok, true, res.error);
  assert.deepEqual(res.canvasPx, { width: 2480, height: 3508 });
  assert.deepEqual(res.layerPx, { left: 658, top: 0, width: 1164, height: 1748 });
  assert.equal(res.areaWarning, 'área imprimível não validada', 'D6: exportação de teste declarada');
  assert.equal(res.upscaleWarning, undefined, 'sem ampliação (s<1), sem aviso');

  const bytes = written.get('C:\\loja\\achocolatado-montagem-a4.psd');
  assert.ok(bytes);
  const back = readPsd(toArrayBuffer(bytes!), { useImageData: true, throwForMissingFeatures: false });
  assert.equal(back.width, 2480);
  assert.equal(back.height, 3508);
  assert.equal(back.children?.length, 1, 'D1: uma única camada de imagem');
  const layer = back.children![0];
  assert.equal(layer.left, 658);
  assert.equal(layer.top, 0);
  assert.equal(layer.right, 658 + 1164);
  assert.equal(layer.bottom, 1748);
  assert.equal(buildMontagemFileName('achocolatado.psd'), 'achocolatado-montagem-a4.psd');
});

test('montagem M6: exportação segura — guarda anti-fonte, hash intacto e impressão a 100% gravada', async () => {
  const source = buildSourcePsdBuffer({ withPrintBlocks: true });
  const sourceHashBefore = sha256(new Uint8Array(source));
  const { io, written } = memoryIo(source);
  const { factory } = makeFactory();
  const state = realState();

  // Guarda: destino igual à fonte é recusado e nada é gravado
  const guard = await exportMontagemPsd(
    {
      sourcePsdPath: 'C:\\loja\\cartaz.psd',
      outputPsdPath: 'c:\\LOJA\\CARTAZ.PSD',
      state,
      printableArea: unvalidatedPrintableArea(),
      createCanvas: factory,
    },
    io
  );
  assert.equal(guard.ok, false);
  assert.match(guard.error ?? '', /nunca sobrescreve/);
  assert.equal(written.size, 0);

  // Com DevMode A4 na fonte: nasce a 100%, sem fit, Left=0/Top=0
  // (cuidado 1 — margens físicas a 100% no que o arquivo controla)
  const res = await exportMontagemPsd(
    {
      sourcePsdPath: 'C:\\loja\\cartaz.psd',
      outputPsdPath: 'C:\\loja\\cartaz-montagem-a4.psd',
      state,
      printableArea: unvalidatedPrintableArea(),
      createCanvas: factory,
    },
    io
  );
  assert.equal(res.ok, true, res.error);
  assert.equal(res.printPrep?.mode, 'realSize');
  assert.equal(res.printPrep?.positionWritten, true, 'posição gravada pelo mecanismo');
  assert.equal(res.printPrep?.scaleAfter, 1);
  const bytes = written.get('C:\\loja\\cartaz-montagem-a4.psd')!;
  const back = readPsd(toArrayBuffer(bytes), { throwForMissingFeatures: false });
  assert.equal(back.imageResources?.printScale?.style, 'user defined');
  assert.equal(back.imageResources?.printScale?.scale, 1, 'escala gravada = 100%');
  assert.equal(back.imageResources?.printScale?.x, 0, 'Left = 0 (a imagem é a folha inteira)');
  assert.equal(back.imageResources?.printScale?.y, 0, 'Top = 0');
  assert.ok(back.imageResources?.windowsDevMode, 'DevMode da fonte preservado na montagem');

  // O PSD-fonte não foi tocado (hash idêntico)
  assert.equal(sha256(new Uint8Array(source)), sourceHashBefore);

  // Sem blocos de impressão nem DevMode na fonte: fallback honesto —
  // nada é inventado e o ajuste manual no CS6 é exposto
  const bareSource = buildSourcePsdBuffer();
  const bare = memoryIo(bareSource);
  const resBare = await exportMontagemPsd(
    {
      sourcePsdPath: 'C:\\loja\\simples.psd',
      outputPsdPath: 'C:\\loja\\simples-montagem-a4.psd',
      state,
      printableArea: unvalidatedPrintableArea(),
      createCanvas: factory,
    },
    bare.io
  );
  assert.equal(resBare.ok, true, resBare.error);
  assert.equal(resBare.printPrep?.positionFallback, true);
  assert.match(resBare.printPrep?.manualSteps ?? '', /Esquerda/);
});

test('montagem M10: nitidez — camada no tamanho final exato, PPI efetivo e reamostragem direta', async () => {
  const source = buildSourcePsdBuffer();
  const { io } = memoryIo(source);
  const { factory } = makeFactory();
  const state = realState();
  const res = await exportMontagemPsd(
    {
      sourcePsdPath: 'C:\\loja\\cartaz.psd',
      outputPsdPath: 'C:\\loja\\cartaz-montagem-a4.psd',
      state,
      printableArea: unvalidatedPrintableArea(),
      createCanvas: factory,
    },
    io
  );
  assert.equal(res.ok, true, res.error);
  // Dimensões da camada = round(mm ÷ 25,4 × ppi) com Δ = 0
  const pixels = mountingToPixels(state);
  assert.equal(res.layerPx?.width, pixels.layer.width);
  assert.equal(res.layerPx?.height, pixels.layer.height);
  approx(res.effectivePpi!, 300 / (148 / 149.86), 0.5, 'PPI efetivo na redução');

  // Sem cadeia intermediária: a camada gravada confere, pixel a pixel
  // (amostragem), com o composite-fonte reamostrado DIRETAMENTE no
  // tamanho final pela mesma superfície.
  const srcPsd = readPsd(source.slice(0), { useImageData: true, throwForMissingFeatures: false });
  const { factory: refFactory } = makeFactory();
  const composite = buildArtCompositeCanvas(srcPsd as any, refFactory);
  assert.ok(composite);
  const reference = new TestCanvas(pixels.layer.width, pixels.layer.height);
  reference.getContext('2d')!.drawImage(composite, 0, 0, pixels.layer.width, pixels.layer.height);

  const back = readPsd(toArrayBuffer(res.bytes!), { useImageData: true, throwForMissingFeatures: false });
  const layerData = back.children![0].imageData!;
  assert.equal(layerData.width, pixels.layer.width, 'largura da camada gravada (Δ=0)');
  assert.equal(layerData.height, pixels.layer.height, 'altura da camada gravada (Δ=0)');
  let compared = 0;
  for (let y = 0; y < pixels.layer.height; y += 37) {
    for (let x = 0; x < pixels.layer.width; x += 37) {
      assert.deepEqual(
        pxAt(layerData as any, x, y),
        pxAt(reference, x, y),
        `pixel (${x},${y}) igual à reamostragem direta de referência`
      );
      compared++;
    }
  }
  assert.ok(compared > 500, `amostragem ampla (${compared} pontos)`);
});

test('montagem M11: proteção contra cortes — portão D4, declaração e estado intocado', async () => {
  const source = buildSourcePsdBuffer();
  const { io, written } = memoryIo(source);
  const { factory } = makeFactory();
  const record = createCalibrationRecord({
    key: buildCalibrationKey({ printerLabel: 'EPSON L14150' }),
    marginsMm: { top: 20, right: 20, bottom: 20, left: 20 },
  });
  const area = printableAreaFromCalibration(record);
  const base = realState(area);
  assert.equal(detectConflict(base, area), null, 'preset cabe na área validada');

  // Arrastar para fora da área validada ⇒ conflito e portão
  const out = dragArt(base, -40, 0, { snapEnabled: false, area });
  const overflow = computeOverflow(out, area);
  assert.ok(hasOverflow(overflow));
  // left sai de 55,71 para 15,71; a área validada começa em 20 ⇒ 4,29 mm fora
  approx(overflow.left, 4.29, 0.01, 'transbordo à esquerda');
  assert.ok(detectConflict(out, area));

  const stateBefore = JSON.stringify(out);
  const blocked = await exportMontagemPsd(
    {
      sourcePsdPath: 'C:\\loja\\cartaz.psd',
      outputPsdPath: 'C:\\loja\\cartaz-montagem-a4.psd',
      state: out,
      printableArea: area,
      createCanvas: factory,
    },
    io
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.blockedByConflict, true, 'D4: exportação bloqueada');
  assert.equal(written.size, 0, 'nada foi gravado');
  assert.ok(blocked.overflowsAreaMm && hasOverflow(blocked.overflowsAreaMm), 'transbordo declarado');
  assert.equal(JSON.stringify(out), stateBefore, 'exportar (mesmo bloqueada) não muda o estado');

  // Aceite explícito de tamanho menor resolve o conflito e libera
  const accepted = acceptSmallerSize(out, area);
  assert.equal(detectConflict(accepted, area), null);
  const acceptedBefore = JSON.stringify(accepted);
  const okRes = await exportMontagemPsd(
    {
      sourcePsdPath: 'C:\\loja\\cartaz.psd',
      outputPsdPath: 'C:\\loja\\cartaz-montagem-a4.psd',
      state: accepted,
      printableArea: area,
      createCanvas: factory,
    },
    io
  );
  assert.equal(okRes.ok, true, okRes.error);
  assert.equal(okRes.printableAreaValidated, true);
  assert.equal(okRes.areaWarning, undefined, 'área validada: sem aviso D6');
  assert.deepEqual(okRes.overflowsAreaMm, { left: 0, top: 0, right: 0, bottom: 0 }, 'declaração: sem transbordo');
  assert.equal(JSON.stringify(accepted), acceptedBefore, 'exportar com sucesso também não muda o estado');
});

test('montagem cuidado 3: transparência preservada na camada, folha sobre branco, bounds exatos', async () => {
  const source = buildSourcePsdBuffer();
  const { io } = memoryIo(source);
  const { factory, created } = makeFactory();
  const state = realState();
  const res = await exportMontagemPsd(
    {
      sourcePsdPath: 'C:\\loja\\cartaz.psd',
      outputPsdPath: 'C:\\loja\\cartaz-montagem-a4.psd',
      state,
      printableArea: unvalidatedPrintableArea(),
      createCanvas: factory,
    },
    io
  );
  assert.equal(res.ok, true, res.error);

  const back = readPsd(toArrayBuffer(res.bytes!), { useImageData: true, throwForMissingFeatures: false });
  const layer = back.children![0];
  // Bounds da camada gravada = os da prévia (montagemToPixels)
  const pixels = mountingToPixels(state);
  assert.deepEqual(
    { left: layer.left, top: layer.top, right: layer.right, bottom: layer.bottom },
    {
      left: pixels.layer.left,
      top: pixels.layer.top,
      right: pixels.layer.left + pixels.layer.width,
      bottom: pixels.layer.top + pixels.layer.height,
    }
  );
  // Transparência: a janela transparente da arte continua transparente
  // NA CAMADA (o branco é da folha, não da camada). Janela da fonte:
  // (100..300, 100..250) → na camada ≈ (99..296, 99..247).
  const layerData = layer.imageData!;
  assert.equal(pxAt(layerData as any, 150, 150)[3], 0, 'alfa 0 dentro da janela transparente');
  const red = pxAt(layerData as any, 700, 900);
  assert.equal(red[3], 255, 'fundo da arte opaco');
  assert.ok(red[0] > 150 && red[1] < 80, 'cor do fundo preservada');

  // Composição sobre o fundo branco: no canvas da folha (o que o
  // ag-psd codifica como composite do arquivo), a janela aparece
  // branca e a arte aparece com a sua cor.
  const sheetCanvas = created.find(c => c.width === 2480 && c.height === 3508 && c !== created[0]);
  assert.ok(sheetCanvas, 'canvas da folha localizado');
  assert.deepEqual(
    pxAt(sheetCanvas!, pixels.layer.left + 150, pixels.layer.top + 150),
    [255, 255, 255, 255],
    'janela transparente compõe sobre o branco da folha'
  );
  const sheetRed = pxAt(sheetCanvas!, pixels.layer.left + 700, pixels.layer.top + 900);
  assert.ok(sheetRed[0] > 150 && sheetRed[3] === 255, 'arte visível sobre a folha');
});

// ---------------------------------------------------------------------------
// Item 12 — seletor de formato da arte (evolução §11)
// ---------------------------------------------------------------------------

test('montagem M12: seletor A6→A5→A6 sem deriva, ampliação, conflito e preservação manual', async () => {
  const area = unvalidatedPrintableArea();
  const s0 = realState(area);

  // Alternância: A5 amplia proporcionalmente a partir do natural
  const a5 = applyArtFormat(s0, 'A5', area);
  assert.equal(a5.artFormat, 'A5');
  assert.deepEqual(a5.box, { widthMm: 148, heightMm: 210 });
  approx(a5.art.widthMm, 139.88, 0.01, 'A5 largura ocupada');
  approx(a5.art.heightMm, 210.0, 0.01, 'A5 altura ocupada');
  approx(a5.leftMm, 35.06, 0.01, 'A5 esquerda');
  assert.equal(a5.topMm, 0);
  const nat = naturalSizeMm(s0);
  assert.ok(
    Math.abs(a5.art.widthMm / a5.art.heightMm - nat.widthMm / nat.heightMm) < 1e-9,
    'ampliação sem deformação'
  );
  assert.ok(a5.art.widthMm <= 148 + 1e-9 && a5.art.heightMm <= 210 + 1e-9, 'dentro da caixa A5');

  // Estado geométrico atualizado no ato: escala e PPI efetivo novos
  const desc = describeScale(a5);
  approx(desc.percent, 140.13, 0.01, 'escala % em A5');
  assert.equal(Math.round(desc.effectivePpi), 214, 'PPI efetivo ≈ 214 em A5');
  assert.equal(desc.upscaled, true, 'aviso de perda de resolução cabe em A5');
  assert.equal(describeScale(s0).upscaled, false, 'em A6 não há aviso');

  // Ida e volta SEM deriva: igualdade exata de estado
  const backToA6 = applyArtFormat(a5, 'A6', area);
  assert.deepEqual(backToA6, s0, 'A6→A5→A6 devolve exatamente o estado inicial');

  // Prévia × exportação em A5: camada 1652×2480 px em (414, 0)
  const source = buildSourcePsdBuffer();
  const sourceHashBefore = sha256(new Uint8Array(source));
  const { io } = memoryIo(source);
  const { factory } = makeFactory();
  const resA5 = await exportMontagemPsd(
    {
      sourcePsdPath: 'C:\\loja\\cartaz.psd',
      outputPsdPath: 'C:\\loja\\cartaz-montagem-a4.psd',
      state: a5,
      printableArea: area,
      createCanvas: factory,
    },
    io
  );
  assert.equal(resA5.ok, true, resA5.error);
  assert.deepEqual(resA5.layerPx, { left: 414, top: 0, width: 1652, height: 2480 });
  assert.match(resA5.upscaleWarning ?? '', /PPI efetivo ≈ 214/, 'aviso de ampliação na exportação A5');
  assert.equal(
    sha256(new Uint8Array(source)),
    sourceHashBefore,
    'alternar e exportar em A5 não toca no PSD original'
  );

  // Conflitos com a área imprimível: registro com altura útil < 210 mm
  const lowRecord = createCalibrationRecord({
    key: buildCalibrationKey({ printerLabel: 'EPSON L14150' }),
    marginsMm: { top: 50, right: 0, bottom: 50, left: 0 },
  });
  const lowArea = printableAreaFromCalibration(lowRecord); // altura 197
  const a5Low = applyArtFormat(realState(lowArea), 'A5', lowArea);
  assert.ok(detectConflict(a5Low, lowArea), 'A5 (210 mm) conflita com área de 197 mm');
  const a6Low = realState(lowArea);
  assert.equal(detectConflict(a6Low, lowArea), null, 'A6 (148 mm) não conflita com a mesma área');

  // Preservação dos ajustes manuais: nada que não seja seleção
  // explícita recalcula — nem "reabrir" (recriar a partir do preset),
  // nem exportar.
  const manual = dragArt(s0, 7, 9, { snapEnabled: false, area });
  const manualSnapshot = JSON.stringify(manual);
  const srcB = buildSourcePsdBuffer();
  const mem = memoryIo(srcB);
  const { factory: f2 } = makeFactory();
  const expManual = await exportMontagemPsd(
    {
      sourcePsdPath: 'C:\\loja\\cartaz.psd',
      outputPsdPath: 'C:\\loja\\cartaz-montagem-a4.psd',
      state: manual,
      printableArea: area,
      createCanvas: f2,
    },
    mem.io
  );
  assert.equal(expManual.ok, true, expManual.error);
  assert.equal(JSON.stringify(manual), manualSnapshot, 'exportar não recalcula o ajuste manual');
  // E a seleção explícita de formato recalcula (é o único gesto que descarta o ajuste)
  const recalculated = applyArtFormat(manual, 'A5', area);
  assert.notEqual(recalculated.leftMm, manual.leftMm);
  assert.equal(recalculated.scaleMode, 'fit-box');
});

// ---------------------------------------------------------------------------
// Folha de calibração — referências internas mensuráveis (cuidado 2)
// ---------------------------------------------------------------------------

test('montagem calibração: folha com referências internas mensuráveis e 100% gravado', async () => {
  const source = buildSourcePsdBuffer({ withPrintBlocks: true });
  const { io, written } = memoryIo(source);
  const { factory, created } = makeFactory();
  const res = await exportCalibrationSheetPsd(
    {
      sourcePsdPath: 'C:\\loja\\cartaz.psd',
      outputPsdPath: 'C:\\loja\\folha-calibracao-montagem-a4.psd',
      ppi: 300,
      createCanvas: factory,
    },
    io
  );
  assert.equal(res.ok, true, res.error);
  // Com o DevMode A4 da fonte, a folha nasce a 100% na origem
  assert.equal(res.printPrep?.positionWritten, true);
  assert.equal(res.printPrep?.scaleAfter, 1);

  const bytes = written.get('C:\\loja\\folha-calibracao-montagem-a4.psd')!;
  const back = readPsd(toArrayBuffer(bytes), { throwForMissingFeatures: false });
  assert.equal(back.width, 2480);
  assert.equal(back.height, 3508);
  assert.equal(back.children?.length, 1);

  // Marcas: canvas das marcas é o primeiro criado (2480×3508)
  const marks = created.find(c => c.width === 2480 && c.height === 3508);
  assert.ok(marks);
  const mmPx = (mm: number) => Math.round((mm / 25.4) * 300);
  const inkAt = (xMm: number, yMm: number) => pxAt(marks!, mmPx(xMm), mmPx(yMm))[3] > 0;
  // Referências INTERNAS (sobrevivem ao corte das bordas):
  assert.ok(inkAt(10, 100), 'moldura interna: linha esquerda a 10 mm da borda');
  assert.ok(inkAt(100, 10), 'moldura interna: linha superior a 10 mm da borda');
  assert.ok(inkAt(105, 148.5), 'cruz do centro da folha');
  assert.ok(inkAt(60, 60), 'cruz interna da grade de 50 mm');
  // Réguas das bordas também existem:
  assert.ok(inkAt(50, 2), 'régua da borda superior (marca de 50 mm)');
  // E um ponto interno qualquer, longe de qualquer marca, está vazio:
  assert.ok(!inkAt(30, 30), 'interior fora das marcas permanece vazio');

  // Sem fonte/DevMode: nasce mesmo assim, com o fallback declarado
  const bare = memoryIo(new ArrayBuffer(0));
  const { factory: f2 } = makeFactory();
  const resBare = await exportCalibrationSheetPsd(
    {
      outputPsdPath: 'C:\\loja\\folha-calibracao-montagem-a4.psd',
      ppi: 300,
      createCanvas: f2,
    },
    bare.io
  );
  assert.equal(resBare.ok, true, resBare.error);
  assert.equal(resBare.printPrep?.positionFallback, true);
  assert.match(resBare.printPrep?.manualSteps ?? '', /Esquerda/);
});
