// Preparação do Expositor 2×2 pelo DRIVER Epson (2026-12-15,
// proposta aprovada pelo Lucas com as decisões D1–D8 —
// ~/workspace/proposta-expositor-driver-2026-12-15/
// PROPOSTA-EXPOSITOR-DRIVER.md). Cobre a bateria ED-* da proposta:
//   ED-01 (plano): canvas-alvo exato por PPI (300/450/600), fator
//       uniforme, arte centrada, margens em mm, DPI efetivo = PPI/2;
//   ED-02 (arquivo): canvas exato, ResolutionInfo no PPI-alvo,
//       tamanho físico 297 × 420 mm, fonte intocada (hash);
//   ED-05 (ajustes manuais): dx/dy escalam; scale/rotação intactos;
//   ED-06 (impressão): posição SEMPRE gravada para A3 (100%, Top 0,
//       Left calculado) e 1083 sincronizado no PPI-alvo — desde
//       2026-12-16 ("configuração de impressão pronta", autorização
//       do Lucas) inclusive com mídia A4 ou sem DEVMODE na fonte; o
//       dmPaperSize do 1085 é gravado para A3 com todos os outros
//       bytes do bloco idênticos; sem blocos de impressão → fallback
//       com checklist e nenhum bloco inventado. (Até 2026-12-15 a
//       regra D6 só gravava com mídia A3 na fonte e preservava o
//       1085 byte a byte em todos os casos.)
//   ED-07 (registro): `expositorDriver` presente, `conversion`
//       ausente, retrato pré-ajuste guardado, reexecução no mesmo PPI
//       é no-op, registro malformado degrada isolado, v1 omite;
//   elegibilidade (retrato, fonte por caminho) e nome D2.
// As provas com pixels reais (ED-03 tinta e ED-04 círculo) vivem na
// suíte de pixels (P62+), porque esta suíte roda com canvas simulado.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { initializeCanvas, readPsd, writePsd, type Psd } from 'ag-psd';
import {
  computeExpositorDriverPlan,
  expositorDriverMarginsMm,
  prepareExpositorDriverPsdDirect,
  readPsdHeaderLight,
  EXPOSITOR_DRIVER_CHECKLIST,
} from '../src/features/scantech/expositorDriverPrep';
import {
  attachSkaleeMetadataToPsd,
  parseSkaleeMetadataJson,
  readSkaleeMetadataFromPsd,
  type SkaleeExpositorDriverRecord,
} from '../src/features/scantech/skaleePsdMetadata';
import type { ScantechDirectExportIo } from '../src/features/scantech/directExport';
import { locateDevModeBase } from '../src/features/scantech/formatConversion';
import {
  buildExpositorDriverPsdFileName,
  getExpositorDriverEligibility,
} from '../src/hooks/useCartaz';
import { createDocument } from '../src/features/cartazes/serialization';

const pixel =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const fakeCanvas = (w = 100, h = 100): any => ({
  width: w,
  height: h,
  getContext: () => ({
    clearRect() {}, save() {}, restore() {}, drawImage() {}, putImageData() {},
    fillRect() {}, fillText() {}, strokeText() {},
    transform() {}, scale() {}, translate() {}, setTransform() {}, rotate() {},
    measureText: (txt: string) => ({ width: txt.length * 10 }),
    getImageData: (_x: number, _y: number, cw: number, ch: number) => ({
      data: new Uint8ClampedArray(cw * ch * 4),
      width: cw,
      height: ch,
    }),
    createImageData: (cw: number, ch: number) => ({
      data: new Uint8ClampedArray(cw * ch * 4),
      width: cw,
      height: ch,
    }),
  }),
  toDataURL: () => pixel,
});
initializeCanvas(fakeCanvas, (w, h) => ({
  data: new Uint8ClampedArray(w * h * 4),
  width: w,
  height: h,
} as any));

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength
  ) as ArrayBuffer;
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

// --- Fixtures sintéticas (mesmo desenho das provas IMP-*) -------------------

const PRINT_SCALE_FIXTURE = 1.3994910717010498; // float32 de 139,95%
const SRC_BOUNDS = { left: 100, top: 200, right: 400, bottom: 700 };
const SRC_TRANSFORM: [number, number, number, number, number, number] = [8.7, 0, 0, 8.7, 100, 200];

/** DEVMODE sintético parametrizável (prefixo Photoshop + DEVMODEW). */
function buildDevMode(paper: 'A3' | 'A4'): Uint8Array {
  const prefix = new Uint8Array([2, 0, 0, 0, 0x6e, 0x69, 0x57, 0x20, 1, 0, 0, 0]);
  const dm = new Uint8Array(220);
  const view = new DataView(dm.buffer);
  const name = 'EPSON L14150';
  for (let i = 0; i < name.length; i += 1) view.setUint16(i * 2, name.charCodeAt(i), true);
  view.setUint16(64, 0x0401, true); // dmSpecVersion
  view.setUint16(66, 0x0401, true); // dmDriverVersion
  view.setUint16(68, 220, true); // dmSize
  view.setUint16(70, 0, true); // dmDriverExtra
  view.setUint32(72, 0x00002f0f, true); // fields sem DM_SCALE
  view.setInt16(76, 1, true); // retrato
  if (paper === 'A3') {
    view.setInt16(78, 8, true); // DMPAPER_A3
    view.setInt16(80, 4200, true); // dmPaperLength (0,1 mm)
    view.setInt16(82, 2970, true); // dmPaperWidth
  } else {
    view.setInt16(78, 9, true); // DMPAPER_A4
    view.setInt16(80, 2970, true);
    view.setInt16(82, 2100, true);
  }
  view.setInt16(84, 100, true); // dmScale
  const out = new Uint8Array(prefix.length + dm.length);
  out.set(prefix);
  out.set(dm, prefix.length);
  return out;
}

function buildExpositorSourceBuffer(opts?: {
  width?: number;
  height?: number;
  ppi?: number;
  devMode?: 'A3' | 'A4' | null;
  printBlocks?: boolean;
}): ArrayBuffer {
  const width = opts?.width ?? 1179;
  const height = opts?.height ?? 1770;
  const ppi = opts?.ppi ?? 300;
  const withPrint = opts?.printBlocks !== false;
  const psd = {
    width,
    height,
    colorMode: 3,
    bitsPerChannel: 8,
    imageResources: {
      resolutionInfo: {
        horizontalResolution: ppi,
        horizontalResolutionUnit: 1,
        widthUnit: 2,
        verticalResolution: ppi,
        verticalResolutionUnit: 1,
        heightUnit: 2,
      },
      ...(withPrint
        ? {
            printScale: { style: 'user defined', x: 1.25, y: 0, scale: PRINT_SCALE_FIXTURE },
            printStyle: {
              pagePosition: 'PgPs.userDefined',
              left: { value: 90, units: 'Distance' },
              top: { value: 0, units: 'Distance' },
              scale: PRINT_SCALE_FIXTURE,
              resolution: { value: ppi, units: 'Pixels' },
              vectorData: true,
              cropWhenPrinting: false,
              cropRect: { top: 0, left: 0, bottom: 825, right: 579 },
            },
            printFlags: { centerCropMarks: true },
            printFlagsInformation: { version: 1, centerCropMarks: true, bleedWidth: 0, bleedWidthScale: 2 },
            ...(opts?.devMode ? { windowsDevMode: buildDevMode(opts.devMode) } : {}),
          }
        : {}),
    },
    children: [
      {
        name: '8',
        left: SRC_BOUNDS.left,
        top: SRC_BOUNDS.top,
        right: SRC_BOUNDS.right,
        bottom: SRC_BOUNDS.bottom,
        text: {
          text: '8',
          transform: [...SRC_TRANSFORM],
          style: { font: { name: 'Zullia' }, fontSize: 120 },
        },
      },
      {
        name: 'fundo',
        left: 0,
        top: height - 170,
        right: width,
        bottom: height,
        canvas: fakeCanvas(width, 170),
      },
    ],
  };
  const buffer = writePsd(psd as any, { invalidateTextLayers: true }) as ArrayBuffer;
  return buffer.slice(0);
}

const ARTWORK_INPUT = {
  artworkBounds: {
    '0': { ...SRC_BOUNDS },
    '1': { left: 0, top: 1600, right: 1179, bottom: 1770 },
  },
  artworkTransforms: { '0': [...SRC_TRANSFORM] as [number, number, number, number, number, number] },
  artworkOriginalTexts: { '0': '8' },
  layerAdjustments: {
    '0': {
      layerId: '0',
      dx: 10,
      dy: -5,
      scale: 2.5,
      rotation: 15,
      origBounds: { ...SRC_BOUNDS },
      origTransform: [...SRC_TRANSFORM] as [number, number, number, number, number, number],
    },
  },
  rolesByLayerId: new Map([
    ['0', 'whole'],
    ['1', 'extraGraphic'],
  ]),
};

/** Extrator cru de image resource — compara BYTES, não valores. */
function rawImageResource(bytes: Uint8Array, wantedId: number): Uint8Array | null {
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

function assertRawEqual(a: Uint8Array | null, b: Uint8Array | null, label: string) {
  assert.ok(a && b, `${label}: bloco presente nos dois arquivos`);
  assert.ok(Buffer.from(a!).equals(Buffer.from(b!)), `${label}: bytes idênticos (${a!.length} B)`);
}

// --- ED-01: plano ------------------------------------------------------------

test('ED-01/plano: canvas-alvo exato por PPI sai da tabela A3 × PPI-alvo', () => {
  const src = { width: 1179, height: 1770 };
  assert.deepEqual(computeExpositorDriverPlan(src, 300, 300).targetCanvas, { width: 3508, height: 4961 });
  assert.deepEqual(computeExpositorDriverPlan(src, 300, 450).targetCanvas, { width: 5262, height: 7441 });
  assert.deepEqual(computeExpositorDriverPlan(src, 300, 600).targetCanvas, { width: 7016, height: 9921 });
  const p450 = computeExpositorDriverPlan(src, 300, 450);
  assert.equal(p450.sourcePpi, 300);
  assert.equal(p450.targetPpi, 450);
  assert.equal(p450.effectiveDriverPpi, 225, 'DPI efetivo = PPI-alvo / 2 (o driver amplia ×2)');
  assert.equal(p450.factor, Math.min(p450.fx, p450.fy), 'fator uniforme é o menor dos dois');
  assert.equal(p450.factor, p450.fy);
  assert.equal(p450.scaledHeight, 7441);
  assert.equal(p450.scaledWidth, Math.round(1179 * p450.factor));
  assert.equal(p450.offsetX, Math.round((5262 - p450.scaledWidth) / 2));
  assert.equal(p450.offsetY, 0);
  assert.equal(p450.isNoop, false);
  const margins = expositorDriverMarginsMm(p450);
  assert.ok(Math.abs(margins.horizontalMm - ((5262 - p450.scaledWidth) / 450) * 25.4 / 2) < 1e-9);
  assert.equal(margins.verticalMm, 0);
});

test('ED-01/plano: fonte 150 PPI (Cenoura) e fonte quase-A3 (Melão) — fator, centragem e margens', () => {
  const cenoura = computeExpositorDriverPlan({ width: 886, height: 1240 }, 150, 450);
  assert.equal(cenoura.factor, cenoura.fx, 'a largura limita (886 é estreita para o A3)');
  assert.equal(cenoura.scaledWidth, 5262);
  assert.equal(cenoura.offsetX, 0);
  assert.ok(cenoura.offsetY > 0, 'sobra vertical dividida dos dois lados');
  const cm = expositorDriverMarginsMm(cenoura);
  assert.ok(cm.verticalMm > 1 && cm.verticalMm < 5, 'margem vertical ~2,1 mm: abaixo do limiar D5');

  // "Melão Sapo" medido no CS6: 29,67 × 41,98 cm ≈ 3504×4958 @300.
  const melao = computeExpositorDriverPlan({ width: 3504, height: 4958 }, 300, 450);
  assert.ok(Math.abs(melao.factor - 1.5008) < 0.001);
  const mm = expositorDriverMarginsMm(melao);
  assert.ok(mm.horizontalMm < 0.2 && mm.verticalMm < 0.2, 'margens submilimétricas: a arte já é quase o A3');

  // No-op exige canvas E PPI iguais ao alvo.
  assert.equal(computeExpositorDriverPlan({ width: 3508, height: 4961 }, 300, 300).isNoop, true);
  assert.equal(
    computeExpositorDriverPlan({ width: 3508, height: 4961 }, 450, 300).isNoop,
    false,
    'mesmo canvas com PPI diferente NÃO é no-op: o tamanho físico muda'
  );
});

// --- ED-02: arquivo gerado ----------------------------------------------------

test('ED-02: cópia a 450 tem canvas exato, ResolutionInfo 450, físico 297×420 mm e fonte intocada', async () => {
  const source = buildExpositorSourceBuffer({ devMode: 'A3' });
  const sourceBytes = new Uint8Array(source);
  const sourceHash = sha256(sourceBytes);
  const { io, written } = memoryIo(source);
  const res = await prepareExpositorDriverPsdDirect(
    {
      sourcePsdPath: 'C:\\loja\\achocolatado.psd',
      outputPsdPath: 'C:\\loja\\achocolatado expositor-driver-a3-450.psd',
      mode: 'oferta',
      targetPpi: 450,
      ...ARTWORK_INPUT,
    },
    io
  );
  assert.equal(res.ok, true, res.error);
  assert.equal(res.sourceUnchanged, true, 'a orquestração conferiu o hash da fonte após gravar');
  assert.equal(written.has('C:\\loja\\achocolatado.psd'), false, 'a fonte nunca é destino de escrita');
  assert.equal(sha256(new Uint8Array(source)), sourceHash, 'buffer da fonte byte a byte igual');

  const copyBytes = written.get('C:\\loja\\achocolatado expositor-driver-a3-450.psd')!;
  const copy = readPsd(toArrayBuffer(copyBytes), { throwForMissingFeatures: false }) as Psd;
  assert.equal(copy.width, 5262);
  assert.equal(copy.height, 7441);
  assert.equal(
    copy.imageResources?.resolutionInfo?.horizontalResolution,
    450,
    'a armadilha da proposta: o PPI da FONTE (300) NÃO pode vazar para a cópia'
  );
  assert.equal(copy.imageResources?.resolutionInfo?.verticalResolution, 450);
  const widthMm = (copy.width / 450) * 25.4;
  const heightMm = (copy.height / 450) * 25.4;
  assert.ok(Math.abs(widthMm - 297) < 0.1, `largura física ${widthMm} mm ≈ 297`);
  assert.ok(Math.abs(heightMm - 420) < 0.1, `altura física ${heightMm} mm ≈ 420`);

  // A validação leve (a mesma da orquestração) enxerga o arquivo cru.
  const light = readPsdHeaderLight(copyBytes);
  assert.ok(light);
  assert.equal(light!.width, 5262);
  assert.equal(light!.height, 7441);
  assert.equal(light!.horizontalPpi, 450);
  assert.equal(light!.verticalPpi, 450);
});

test('ED-02: cópias a 300 e 600 nascem com o canvas e o PPI exatos de cada alvo', async () => {
  for (const [ppi, w, h] of [
    [300, 3508, 4961],
    [600, 7016, 9921],
  ] as const) {
    const source = buildExpositorSourceBuffer({});
    const { io, written } = memoryIo(source);
    const res = await prepareExpositorDriverPsdDirect(
      {
        sourcePsdPath: 'C:\\loja\\cartaz.psd',
        outputPsdPath: `C:\\loja\\cartaz expositor-driver-a3-${ppi}.psd`,
        mode: 'oferta',
        targetPpi: ppi,
        ...ARTWORK_INPUT,
      },
      io
    );
    assert.equal(res.ok, true, `${ppi}: ${res.error}`);
    const light = readPsdHeaderLight(written.get(`C:\\loja\\cartaz expositor-driver-a3-${ppi}.psd`)!);
    assert.equal(light!.width, w, `${ppi}: largura`);
    assert.equal(light!.height, h, `${ppi}: altura`);
    assert.equal(light!.horizontalPpi, ppi, `${ppi}: ResolutionInfo`);
  }
});

// --- ED-05: ajustes manuais ----------------------------------------------------

test('ED-05: ajuste manual escala dx/dy pelo fator e preserva scale/rotação; originais mapeados', async () => {
  const source = buildExpositorSourceBuffer({});
  const { io, written } = memoryIo(source);
  const res = await prepareExpositorDriverPsdDirect(
    {
      sourcePsdPath: 'C:\\loja\\cartaz.psd',
      outputPsdPath: 'C:\\loja\\cartaz expositor-driver-a3-450.psd',
      mode: 'oferta',
      targetPpi: 450,
      ...ARTWORK_INPUT,
    },
    io
  );
  assert.equal(res.ok, true, res.error);
  const f = res.plan!.factor;
  const copy = readPsd(toArrayBuffer(written.get('C:\\loja\\cartaz expositor-driver-a3-450.psd')!), {
    throwForMissingFeatures: false,
  }) as Psd;
  const meta = readSkaleeMetadataFromPsd(copy);
  assert.equal(meta.status, 'ok');
  if (meta.status !== 'ok') return;
  const whole = meta.metadata.parts.find(p => p.layerId === '0');
  assert.ok(whole);
  assert.equal(whole!.adjustment?.dx, Math.round(10 * f));
  assert.equal(whole!.adjustment?.dy, Math.round(-5 * f));
  assert.equal(whole!.adjustment?.scale, 2.5, 'ajuste manual é liberdade do operador: NUNCA normalizado');
  assert.equal(whole!.adjustment?.rotation, 15);
  assert.deepEqual(whole!.originalBounds, {
    left: Math.round(100 * f + res.plan!.offsetX),
    top: Math.round(200 * f + res.plan!.offsetY),
    right: Math.round(400 * f + res.plan!.offsetX),
    bottom: Math.round(700 * f + res.plan!.offsetY),
  });
});

// --- ED-06: preparação de impressão ---------------------------------------------

test('ED-06/A3: mídia A3 grava 100%, Top 0, Left calculado, 1083 no PPI-alvo e 1085 intacto', async () => {
  const source = buildExpositorSourceBuffer({ devMode: 'A3' });
  const sourceBytes = new Uint8Array(source);
  const { io, written } = memoryIo(source);
  const res = await prepareExpositorDriverPsdDirect(
    {
      sourcePsdPath: 'C:\\loja\\cartaz.psd',
      outputPsdPath: 'C:\\loja\\cartaz expositor-driver-a3-450.psd',
      mode: 'oferta',
      targetPpi: 450,
      ...ARTWORK_INPUT,
    },
    io
  );
  assert.equal(res.ok, true, res.error);
  const pp = res.printPrep!;
  assert.equal(pp.positionWritten, true);
  assert.equal(pp.mediaIsA3Portrait, true);
  assert.equal(pp.paperSizeWritten, true, 'dmPaperSize gravado (a fonte já era A3: o valor não muda)');
  assert.equal(pp.paperSizeManualStep, undefined);
  assert.equal(pp.mediaWidthMm, 297);
  // A imagem É a folha (297,02 mm de canvas arredondado): Left ≈ 0.
  assert.ok(Math.abs(pp.leftMm ?? 0) < 0.05, `Left calculado ≈ 0 (veio ${pp.leftMm})`);
  assert.equal(pp.driverChecklist, EXPOSITOR_DRIVER_CHECKLIST);

  const copyBytes = written.get('C:\\loja\\cartaz expositor-driver-a3-450.psd')!;
  const copy = readPsd(toArrayBuffer(copyBytes), { throwForMissingFeatures: false }) as Psd;
  const ps = copy.imageResources?.printScale;
  assert.equal(ps?.style, 'user defined');
  assert.equal(ps?.scale, 1, '100%');
  assert.equal(ps?.y, 0, 'topo');
  assert.ok(Math.abs(ps?.x ?? 0) < 0.001, 'x = Left calculado em polegadas');
  const st = copy.imageResources?.printStyle;
  assert.equal(st?.scale, 1);
  assert.equal(st?.top?.value, 0);
  assert.equal(
    st?.resolution?.value,
    450,
    'o 1083 declara a resolução NOVA (sem a sincronização, o CS6 leria 300 com canvas de 450)'
  );
  assertRawEqual(rawImageResource(sourceBytes, 1085), rawImageResource(copyBytes, 1085), '1085 DevMode (só lido)');
  // 1011/10000: o ag-psd não os modela a partir deste objeto sintético
  // (a escrita os omite já na FIXTURE) — a preservação byte a byte
  // desses blocos é provada sobre o fixture REAL em P60 (conversão) e
  // P62 (esta preparação), que usam o mesmo caminho de escrita.
});

// COMPORTAMENTO NOVO (2026-12-16, autorizado pelo Lucas — substitui
// o antigo teste "ED-06/A4 e sem DevMode: fallback NÃO força
// posição…", que afirmava a regra D6 original): a cópia do Expositor
// nasce com a configuração de impressão pronta para A3 MESMO quando
// a fonte traz A4 gravado — foi o caso real dele no CS6 em
// 2026-12-16 (origem A4 → ele configurou A3/100% na mão).
test('ED-06/A4 (config pronta 2026-12-16): origem A4 grava posição para A3 e dmPaperSize=A3, resto do 1085 idêntico', async () => {
  const source = buildExpositorSourceBuffer({ devMode: 'A4' });
  const sourceBytes = new Uint8Array(source);
  const { io, written } = memoryIo(source);
  const res = await prepareExpositorDriverPsdDirect(
    {
      sourcePsdPath: 'C:\\loja\\cartaz.psd',
      outputPsdPath: 'C:\\loja\\cartaz expositor-driver-a3-450.psd',
      mode: 'oferta',
      targetPpi: 450,
      ...ARTWORK_INPUT,
    },
    io
  );
  assert.equal(res.ok, true, res.error);
  const pp = res.printPrep!;
  assert.equal(pp.positionWritten, true, 'a posição é gravada mesmo com A4 na fonte');
  assert.equal(pp.positionFallback, false);
  assert.equal(pp.mediaIsA3Portrait, true);
  assert.equal(pp.mediaWidthMm, 297, 'a mídia do cálculo é a folha-alvo A3');
  assert.ok(Math.abs(pp.leftMm ?? 0) < 0.05, `Left centrado para A3 ≈ 0 (veio ${pp.leftMm})`);
  assert.equal(pp.paperSizeWritten, true, 'dmPaperSize gravado para A3');
  assert.equal(pp.paperSizeManualStep, undefined);
  assert.ok(
    (pp.warnings ?? []).some(w => /folha gravada no arquivo era 210/.test(w)),
    'a divergência com a folha da fonte vira aviso, não bloqueio'
  );
  assert.equal(res.record?.printPrep.status, 'written');

  const copyBytes = written.get('C:\\loja\\cartaz expositor-driver-a3-450.psd')!;
  const copy = readPsd(toArrayBuffer(copyBytes), { throwForMissingFeatures: false }) as Psd;
  const ps = copy.imageResources?.printScale;
  assert.equal(ps?.style, 'user defined');
  assert.equal(ps?.scale, 1, '100% gravado');
  assert.equal(ps?.y, 0, 'Top 0 gravado');
  assert.ok(Math.abs(ps?.x ?? 0) < 0.001, 'x = Left centrado para A3 (NÃO o 1,25 verbatim da fonte)');
  assert.equal(copy.imageResources?.printStyle?.resolution?.value, 450, '1083 no PPI-alvo');

  // 1085: SOMENTE o campo dmPaperSize muda (9/A4 → 8/A3); todos os
  // demais bytes do bloco — inclusive os privados do driver — são
  // idênticos aos da fonte.
  const srcDm = rawImageResource(sourceBytes, 1085)!;
  const copyDm = rawImageResource(copyBytes, 1085)!;
  assert.ok(srcDm && copyDm, '1085 presente nos dois arquivos');
  assert.equal(copyDm.length, srcDm.length, 'o bloco não muda de tamanho');
  const baseOff = locateDevModeBase(new Uint8Array(srcDm));
  assert.ok(baseOff !== null, 'base do DEVMODE localizada na fixture');
  const srcView = new DataView(srcDm.buffer, srcDm.byteOffset, srcDm.byteLength);
  const copyView = new DataView(copyDm.buffer, copyDm.byteOffset, copyDm.byteLength);
  assert.equal(srcView.getInt16(baseOff! + 78, true), 9, 'a fonte trazia DMPAPER_A4');
  assert.equal(copyView.getInt16(baseOff! + 78, true), 8, 'a cópia sai com DMPAPER_A3');
  for (let i = 0; i < srcDm.length; i += 1) {
    if (i === baseOff! + 78 || i === baseOff! + 79) continue;
    assert.equal(copyDm[i], srcDm[i], `byte ${i} do 1085 fora do dmPaperSize deve ser idêntico`);
  }
});

test('ED-06/sem DevMode (config pronta 2026-12-16): posição gravada para A3; papel cai no fallback reportado', async () => {
  const source = buildExpositorSourceBuffer({ devMode: null });
  const { io, written } = memoryIo(source);
  const res = await prepareExpositorDriverPsdDirect(
    {
      sourcePsdPath: 'C:\\loja\\cartaz.psd',
      outputPsdPath: 'C:\\loja\\cartaz expositor-driver-a3-450.psd',
      mode: 'oferta',
      targetPpi: 450,
      ...ARTWORK_INPUT,
    },
    io
  );
  assert.equal(res.ok, true, res.error);
  const pp = res.printPrep!;
  assert.equal(pp.positionWritten, true, 'sem DEVMODE a posição AINDA é gravada (folha-alvo forçada)');
  assert.equal(pp.positionFallback, false);
  assert.equal(pp.paperSizeWritten, false, 'sem DEVMODE não há onde gravar o tamanho do papel');
  assert.match(pp.paperSizeManualStep ?? '', /A3/, 'o passo manual restante é informado no resultado');
  const copy = readPsd(toArrayBuffer(written.get('C:\\loja\\cartaz expositor-driver-a3-450.psd')!), {
    throwForMissingFeatures: false,
  }) as Psd;
  assert.equal(copy.imageResources?.printScale?.scale, 1);
  assert.ok(Math.abs(copy.imageResources?.printScale?.x ?? 0) < 0.001, 'Left centrado para A3');
  assert.equal(copy.imageResources?.windowsDevMode, undefined, 'nenhum DEVMODE é inventado');
});

test('ED-06/sem-blocos: PSD sem blocos de impressão gera a cópia sem ganhá-los', async () => {
  const source = buildExpositorSourceBuffer({ printBlocks: false });
  const { io, written } = memoryIo(source);
  const res = await prepareExpositorDriverPsdDirect(
    {
      sourcePsdPath: 'C:\\loja\\cartaz.psd',
      outputPsdPath: 'C:\\loja\\cartaz expositor-driver-a3-300.psd',
      mode: 'oferta',
      targetPpi: 300,
      ...ARTWORK_INPUT,
    },
    io
  );
  assert.equal(res.ok, true, res.error);
  assert.equal(res.printPrep?.positionWritten, false, 'sem blocos, a posição continua em fallback (nada é inventado)');
  assert.match(res.printPrep?.manualSteps ?? '', /100%/, 'o passo manual da posição é reportado');
  assert.equal(res.printPrep?.paperSizeWritten, false, 'sem DEVMODE, o tamanho do papel também cai no fallback');
  assert.match(res.printPrep?.paperSizeManualStep ?? '', /A3/, 'o passo manual do papel é reportado');
  const copy = readPsd(toArrayBuffer(written.get('C:\\loja\\cartaz expositor-driver-a3-300.psd')!), {
    throwForMissingFeatures: false,
  }) as Psd;
  assert.equal(copy.imageResources?.printScale, undefined, 'nenhum 1062 criado');
  assert.equal(copy.imageResources?.printStyle, undefined, 'nenhum 1083 criado');
  assert.equal(copy.imageResources?.windowsDevMode, undefined, 'nenhum 1085 criado');
  assert.equal(copy.imageResources?.resolutionInfo?.horizontalResolution, 300, 'o ResolutionInfo, esse sim, é gravado');
});

// --- ED-07: registro --------------------------------------------------------------

test('ED-07: registro expositorDriver completo, SEM conversion, com o retrato pré-ajuste; reexecução é no-op', async () => {
  const source = buildExpositorSourceBuffer({ devMode: 'A3' });
  const { io, written } = memoryIo(source);
  const out = 'C:\\loja\\cartaz expositor-driver-a3-450.psd';
  const res = await prepareExpositorDriverPsdDirect(
    {
      sourcePsdPath: 'C:\\loja\\cartaz.psd',
      outputPsdPath: out,
      mode: 'oferta',
      targetPpi: 450,
      ...ARTWORK_INPUT,
    },
    io
  );
  assert.equal(res.ok, true, res.error);
  const copyBytes = written.get(out)!;
  const copy = readPsd(toArrayBuffer(copyBytes), { throwForMissingFeatures: false }) as Psd;
  const meta = readSkaleeMetadataFromPsd(copy);
  assert.equal(meta.status, 'ok');
  if (meta.status !== 'ok') return;
  assert.equal(meta.metadata.conversion, undefined, 'D4: a cópia NÃO é uma conversão — sem volta guiada');
  const record = meta.metadata.expositorDriver;
  assert.ok(record, 'registro do Expositor presente');
  assert.equal(record!.kind, 'epson-2x2-driver-a3');
  assert.deepEqual(record!.sourceCanvas, { width: 1179, height: 1770 });
  assert.equal(record!.sourcePpi, 300);
  assert.deepEqual(record!.targetCanvas, { width: 5262, height: 7441 });
  assert.equal(record!.targetPpi, 450);
  assert.equal(record!.effectiveDriverPpi, 225);
  assert.equal(record!.factor, res.plan!.factor);
  assert.equal(record!.offsetX, res.plan!.offsetX);
  assert.equal(record!.printPrep.status, 'written');
  assert.equal(record!.printPrep.positionWritten, true);
  assert.equal(
    record!.sourcePrintSettings?.printScale?.scale,
    PRINT_SCALE_FIXTURE,
    'o retrato guarda a escala PRÉ-ajuste (139,95%), não a gravada (100%)'
  );
  assert.equal(record!.sourcePrintSettings?.printScale?.x, 1.25);

  // Reexecutar sobre a própria cópia, no mesmo PPI: no-op honesto.
  const again = await prepareExpositorDriverPsdDirect(
    {
      sourcePsdPath: out,
      outputPsdPath: 'C:\\loja\\outra.psd',
      mode: 'oferta',
      targetPpi: 450,
      ...ARTWORK_INPUT,
    },
    {
      readSourcePsd: async () => toArrayBuffer(copyBytes),
      writeOutputPsd: async () => {
        throw new Error('no-op não pode gravar');
      },
    }
  );
  assert.equal(again.ok, false);
  assert.equal(again.noop, true);
});

test('ED-07/metadados: registro malformado degrada isolado e a cópia v1 omite o registro', () => {
  const parsed = parseSkaleeMetadataJson({
    app: 'skalee-cartaz',
    version: 2,
    appVersion: '0.11.9',
    exportedAt: '2026-12-15T00:00:00.000Z',
    mode: 'oferta',
    page: { width: 5262, height: 7441 },
    fingerprint: 'x',
    parts: [
      {
        layerId: '0',
        role: 'whole',
        originalBounds: { left: 1, top: 2, right: 3, bottom: 4 },
        originalTransform: null,
        originalText: '8',
        adjustment: null,
        finalBounds: { left: 1, top: 2, right: 3, bottom: 4 },
        finalText: '8',
      },
    ],
    expositorDriver: { kind: 'epson-2x2-driver-a3', targetPpi: 'quatrocentos' },
  });
  assert.equal(parsed.status, 'ok');
  if (parsed.status === 'ok') {
    assert.equal(parsed.metadata.expositorDriver, undefined, 'só o registro malformado some');
    assert.equal(parsed.metadata.parts.length, 1, 'a restauração de geometria não é derrubada');
  }

  const record: SkaleeExpositorDriverRecord = {
    kind: 'epson-2x2-driver-a3',
    preparedAt: '2026-12-15T00:00:00.000Z',
    sourceCanvas: { width: 1179, height: 1770 },
    sourcePpi: 300,
    targetCanvas: { width: 5262, height: 7441 },
    targetPpi: 450,
    effectiveDriverPpi: 225,
    factor: 1.5,
    offsetX: 10,
    offsetY: 0,
    printPrep: { status: 'written', positionWritten: true },
  };
  const originals = [
    {
      layerId: '0',
      role: 'whole',
      bounds: { left: 1, top: 2, right: 3, bottom: 4 },
      transform: null,
      adjustment: null,
      originalText: '8',
    },
  ];
  const psd = {
    width: 5262,
    height: 7441,
    children: [
      {
        name: '8',
        left: 1,
        top: 2,
        right: 3,
        bottom: 4,
        text: { text: '8', transform: [1, 0, 0, 1, 0, 0] },
      },
    ],
  } as unknown as Psd;
  const v2 = attachSkaleeMetadataToPsd(psd, { mode: 'oferta', originals, expositorDriver: record });
  assert.ok(v2?.expositorDriver, 'v2 grava o registro');
  const v1 = attachSkaleeMetadataToPsd(psd, {
    mode: 'oferta',
    originals,
    expositorDriver: record,
    version: 1,
  });
  assert.equal(v1?.expositorDriver, undefined, 'a cópia compatível v1 OMITE o registro (como omite conversion)');
});

// --- Guardas, elegibilidade e nome -------------------------------------------------

test('guardas: mesmo caminho é recusado, PPI fora da lista é recusado e paisagem é recusada', async () => {
  const source = buildExpositorSourceBuffer({});
  const { io, written } = memoryIo(source);
  const samePath = await prepareExpositorDriverPsdDirect(
    {
      sourcePsdPath: 'C:\\loja\\cartaz.psd',
      outputPsdPath: 'c:\\LOJA\\cartaz.psd',
      mode: 'oferta',
      targetPpi: 450,
      ...ARTWORK_INPUT,
    },
    io
  );
  assert.equal(samePath.ok, false);
  assert.match(samePath.error ?? '', /nunca sobrescreve/);
  assert.equal(written.size, 0, 'nada foi gravado');

  const badPpi = await prepareExpositorDriverPsdDirect(
    {
      sourcePsdPath: 'C:\\loja\\cartaz.psd',
      outputPsdPath: 'C:\\loja\\saida.psd',
      mode: 'oferta',
      targetPpi: 200,
      ...ARTWORK_INPUT,
    },
    io
  );
  assert.equal(badPpi.ok, false);
  assert.match(badPpi.error ?? '', /PPI-alvo inválido/);

  const landscape = buildExpositorSourceBuffer({ width: 1770, height: 1179 });
  const landIo = memoryIo(landscape);
  const land = await prepareExpositorDriverPsdDirect(
    {
      sourcePsdPath: 'C:\\loja\\paisagem.psd',
      outputPsdPath: 'C:\\loja\\saida.psd',
      mode: 'oferta',
      targetPpi: 450,
    },
    landIo.io
  );
  assert.equal(land.ok, false);
  assert.match(land.error ?? '', /paisagem/);
});

test('elegibilidade e nome D2: retrato com fonte por caminho; sufixo não empilha', () => {
  const classic = createDocument();
  assert.equal(getExpositorDriverEligibility(classic).ok, false, 'documento clássico fora');
  const importedDoc = {
    ...classic,
    layout: {
      template: 'imported-psd',
      paper: 'A6',
      orientation: 'portrait',
      artwork: {
        canvas: { width: 1179, height: 1770 },
        source: { fileName: 'x.psd', sha256: 'abc', sourcePath: null },
      },
    },
  } as any;
  assert.equal(getExpositorDriverEligibility(importedDoc).ok, false, 'sem fonte acessível');
  importedDoc.layout.artwork.source.sourcePath = 'C:\\loja\\x.psd';
  assert.equal(getExpositorDriverEligibility(importedDoc).ok, true, 'retrato com fonte: elegível');
  importedDoc.layout.artwork.canvas = { width: 1770, height: 1179 };
  const land = getExpositorDriverEligibility(importedDoc);
  assert.equal(land.ok, false);
  assert.match(land.ok === false ? land.reason : '', /paisagem/);
  importedDoc.layout.artwork.canvas = { width: 1179, height: 1770 };
  importedDoc.layout.artwork.source.sourcePath = '/templates/skalee/psd/modelo.psd';
  assert.equal(getExpositorDriverEligibility(importedDoc).ok, false, 'modelo embutido fora na v1');

  assert.equal(
    buildExpositorDriverPsdFileName('melão sapo 4,99 kg.psd', 450),
    'melão sapo 4,99 kg expositor-driver-a3-450.psd'
  );
  assert.equal(
    buildExpositorDriverPsdFileName('melão sapo 4,99 kg expositor-driver-a3-450.psd', 300),
    'melão sapo 4,99 kg expositor-driver-a3-300.psd',
    'repreparar troca o sufixo em vez de empilhar'
  );
});

// --- Edições atuais aplicadas sobre a cópia -----------------------------------------

test('edições: o pipeline normal aplica o preço atual SOBRE a cópia e o registro viaja junto', async () => {
  const source = buildExpositorSourceBuffer({ devMode: 'A3' });
  const { io, written } = memoryIo(source);
  const out = 'C:\\loja\\cartaz expositor-driver-a3-450.psd';
  const res = await prepareExpositorDriverPsdDirect(
    {
      sourcePsdPath: 'C:\\loja\\cartaz.psd',
      outputPsdPath: out,
      mode: 'oferta',
      targetPpi: 450,
      ...ARTWORK_INPUT,
      edits: {
        title: 'PRODUTO TESTE',
        whole: '9',
        fraction: '99',
        roles: { wholeLayerId: '0' },
      },
    },
    io
  );
  assert.equal(res.ok, true, res.error);
  const copyBytes = written.get(out)!;
  const copy = readPsd(toArrayBuffer(copyBytes), { throwForMissingFeatures: false }) as Psd;
  assert.equal(copy.width, 5262, 'a etapa de edições não muda o canvas-alvo');
  assert.equal(copy.height, 7441);
  const layer = (copy.children ?? []).find(l => l.name === '8');
  assert.equal((layer as any)?.text?.text, '9', 'o dígito atual do editor foi aplicado sobre a cópia');
  const meta = readSkaleeMetadataFromPsd(copy);
  assert.equal(meta.status, 'ok');
  if (meta.status === 'ok') {
    assert.equal(
      meta.metadata.expositorDriver?.targetPpi,
      450,
      'a procedência do Expositor sobrevive à aplicação das edições'
    );
    assert.equal(meta.metadata.conversion, undefined);
  }
  const light = readPsdHeaderLight(copyBytes);
  assert.equal(light!.horizontalPpi, 450, 'o ResolutionInfo continua no alvo após as edições');
});
