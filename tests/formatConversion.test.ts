// Ajuste de impressão da conversão (2026-12-12, decisões do Lucas —
// adendo ao plano D1–D7): a cópia nasce SEMPRE preparada para
// imprimir em tamanho real (100%, sem fit, topo, centrada); o ajuste
// ÷f que dividia a escala gravada pelo fator foi REMOVIDO por
// completo na decisão posterior do mesmo dia, junto com a caixa de
// opção do diálogo. As provas IMP-* abaixo usam um PSD sintético com
// os blocos de impressão do fixture (1062/1083/1085 + flags) e um
// DEVMODE sintético A4; as provas sobre o fixture REAL vivem na
// suíte de pixels (P60/P61).
// Conversão de formato A6→A5 (2026-12-12, plano aprovado D1–D7).
// Cobre a parte da bateria de provas que roda sem pixels reais:
//   T1 (plano): canvas-alvo exato do caso real (1748×2480), fator
//       uniforme = min(fx, fy), arte centrada, margens de 48 px;
//   D2/D3: canvas-alvo = tabela × DPI do documento; DPI preservado;
//   mapeamentos puros (caixa, transform, ajuste — dx/dy escalam,
//       scale/rotação/customText intactos: ajuste manual nunca é
//       normalizado);
//   T6 (parcial): conversão para o formato atual é recusada como no-op
//       e a guarda de mesmo caminho impede sobrescrever a fonte;
//   T8 (parcial): metadados — registro `conversion` grava em v2, é
//       OMITIDO na cópia compatível v1, e um registro malformado degrada
//       (some) sem derrubar a restauração do bloco;
//   T4 (geometria): ida e volta em PSD sintético — a volta restaura
//       canvas e originais BIT A BIT a partir do registro;
//   T9: documento clássico é inelegível para a ação.
// As provas com pixels reais (tinta, ciclos, Scantech) vivem na suíte
// de pixels (P54+), porque esta suíte roda com canvas simulado.
import test from 'node:test';
import assert from 'node:assert/strict';
import { initializeCanvas, readPsd, writePsd, type Psd } from 'ag-psd';
import {
  applyRealSizePrintSettings,
  computeConversionPlan,
  computeRestorePlan,
  convertPsdFormatDirect,
  mapAdjustmentSpecWithPlan,
  mapBoxWithPlan,
  mapTransformWithPlan,
  readPrintMediaFromDevMode,
} from '../src/features/scantech/formatConversion';
import {
  attachSkaleeMetadataToPsd,
  parseSkaleeMetadataJson,
  readSkaleeMetadataFromPsd,
  type SkaleeFormatConversionRecord,
} from '../src/features/scantech/skaleePsdMetadata';
import type { ScantechDirectExportIo } from '../src/features/scantech/directExport';
import {
  buildConvertedPsdFileName,
  buildRestoredPsdFileName,
  getFormatConversionEligibility,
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

const A5_PORTRAIT = { paper: 'A5', orientation: 'portrait' } as const;
const A6_PORTRAIT = { paper: 'A6', orientation: 'portrait' } as const;

test('T1/plano: caso real 1179×1770 → A5 a 300 dpi (fator = fy, margens de 48 px)', () => {
  const plan = computeConversionPlan({ width: 1179, height: 1770 }, A5_PORTRAIT, 300);
  assert.deepEqual(plan.targetCanvas, { width: 1748, height: 2480 });
  assert.ok(Math.abs(plan.fx - 1748 / 1179) < 1e-9);
  assert.ok(Math.abs(plan.fy - 2480 / 1770) < 1e-9);
  assert.equal(plan.factor, plan.fy, 'fator uniforme é o MENOR dos dois (D1)');
  assert.ok(Math.abs(plan.factor - 1.4011) < 0.0001);
  assert.equal(plan.scaledWidth, 1652);
  assert.equal(plan.scaledHeight, 2480);
  assert.equal(plan.offsetX, 48, 'sobra de 96 px dividida: 48 de cada lado');
  assert.equal(plan.offsetY, 0);
  assert.equal(plan.isNoop, false);
  assert.equal(plan.ppi, 300);
});

test('D2/D3: canvas-alvo sai da tabela × DPI do documento (150 dpi NÃO vira 300)', () => {
  const plan150 = computeConversionPlan({ width: 590, height: 885 }, A5_PORTRAIT, 150);
  assert.deepEqual(plan150.targetCanvas, { width: 874, height: 1240 });
  assert.equal(plan150.ppi, 150);
  // A6 exato a 300 dpi seria 1240×1748 — a fonte real (1179×1770) NÃO é
  // presumida A6: o plano mede a fonte, não o rótulo.
  const planA6 = computeConversionPlan({ width: 1179, height: 1770 }, A6_PORTRAIT, 300);
  assert.deepEqual(planA6.targetCanvas, { width: 1240, height: 1748 });
  assert.equal(planA6.isNoop, false, 'fonte real ≠ A6 nominal: converter para "A6" não é no-op');
});

test('T6/plano: alvo igual ao canvas atual é no-op', () => {
  const plan = computeConversionPlan({ width: 1748, height: 2480 }, A5_PORTRAIT, 300);
  assert.equal(plan.isNoop, true);
  assert.equal(plan.factor, 1);
  assert.equal(plan.offsetX, 0);
  assert.equal(plan.offsetY, 0);
});

test('mapeamentos: caixa e transform seguem p′ = f·p + o com f único', () => {
  const plan = computeConversionPlan({ width: 1179, height: 1770 }, A5_PORTRAIT, 300);
  const box = mapBoxWithPlan({ left: 100, top: 200, right: 400, bottom: 700 }, plan);
  assert.deepEqual(box, { left: 188, top: 280, right: 608, bottom: 981 });
  const t = mapTransformWithPlan([8.7, 0, 0, 8.7, 100, 200], plan);
  assert.ok(Math.abs(t[0] - 8.7 * plan.factor) < 1e-9);
  assert.ok(Math.abs(t[3] - 8.7 * plan.factor) < 1e-9, 'mesmo fator nos dois eixos (sem anisotropia)');
  assert.ok(Math.abs(t[4] - (100 * plan.factor + 48)) < 1e-9);
  assert.ok(Math.abs(t[5] - 200 * plan.factor) < 1e-9);
});

test('ajuste manual: dx/dy escalam; scale, scaleX, rotação e textos NUNCA mudam', () => {
  const plan = computeConversionPlan({ width: 1179, height: 1770 }, A5_PORTRAIT, 300);
  const mapped = mapAdjustmentSpecWithPlan(
    {
      layerId: '0',
      dx: 10,
      dy: -5,
      scale: 2.5,
      scaleX: 1.3,
      rotation: 15,
      customText: 'TEXTO DO OPERADOR',
      origBounds: { left: 100, top: 200, right: 400, bottom: 700 },
      origTransform: [8.7, 0, 0, 8.7, 100, 200],
    },
    plan
  );
  assert.equal(mapped.dx, 14);
  assert.equal(mapped.dy, -7);
  assert.equal(mapped.scale, 2.5, 'o ×2,5 do operador continua ×2,5');
  assert.equal(mapped.scaleX, 1.3);
  assert.equal(mapped.rotation, 15);
  assert.equal(mapped.customText, 'TEXTO DO OPERADOR');
  assert.deepEqual(mapped.origBounds, { left: 188, top: 280, right: 608, bottom: 981 });
});

test('D4/D5: nomes da cópia e da restauração seguem a convenção do sufixo', () => {
  assert.equal(
    buildConvertedPsdFileName('achocolatado em pó 3 corações lata 350g.psd', 'A5'),
    'achocolatado em pó 3 corações lata 350g a5.psd'
  );
  const record = {
    fromPaper: 'A6',
    toPaper: 'A5',
  } as SkaleeFormatConversionRecord;
  assert.equal(
    buildRestoredPsdFileName('achocolatado em pó 3 corações lata 350g a5.psd', record),
    'achocolatado em pó 3 corações lata 350g a6.psd'
  );
});

test('T9: documento clássico é inelegível; importado sem fonte também', () => {
  const classic = createDocument();
  const eligibility = getFormatConversionEligibility(classic);
  assert.equal(eligibility.ok, false);
  const importedDoc = {
    ...classic,
    layout: {
      template: 'imported-psd',
      paper: 'A6',
      orientation: 'portrait',
      artwork: { source: { fileName: 'x.psd', sha256: 'abc', sourcePath: null } },
    },
  } as any;
  assert.equal(getFormatConversionEligibility(importedDoc).ok, false);
  importedDoc.layout.artwork.source.sourcePath = 'C:\\loja\\x.psd';
  assert.equal(getFormatConversionEligibility(importedDoc).ok, true);
});

// --- PSD sintético para a ida e volta -------------------------------------

const SRC_BOUNDS = { left: 100, top: 200, right: 400, bottom: 700 };
const SRC_TRANSFORM: [number, number, number, number, number, number] = [8.7, 0, 0, 8.7, 100, 200];

function buildSourcePsdBuffer(): ArrayBuffer {
  const psd = {
    width: 1179,
    height: 1770,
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
        top: 1600,
        right: 1179,
        bottom: 1770,
        canvas: fakeCanvas(1179, 170),
      },
    ],
  };
  const buffer = writePsd(psd as any, { invalidateTextLayers: true }) as ArrayBuffer;
  return buffer.slice(0);
}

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

test('T4/T8: ida grava originais convertidos + registro; volta restaura bit a bit', async () => {
  const source = buildSourcePsdBuffer();
  const { io, written } = memoryIo(source);

  const ida = await convertPsdFormatDirect(
    {
      sourcePsdPath: 'C:\\loja\\cartaz.psd',
      outputPsdPath: 'C:\\loja\\cartaz a5.psd',
      mode: 'oferta',
      targetConfig: A5_PORTRAIT,
      fromPaper: 'A6',
      ...ARTWORK_INPUT,
    },
    io
  );
  assert.equal(ida.ok, true, ida.error);
  assert.equal(ida.plan?.targetCanvas.width, 1748);
  assert.equal(ida.plan?.targetCanvas.height, 2480);
  const convertedBytes = written.get('C:\\loja\\cartaz a5.psd');
  assert.ok(convertedBytes, 'a cópia foi gravada');

  const convertedPsd = readPsd(toArrayBuffer(convertedBytes!), {
    throwForMissingFeatures: false,
  }) as Psd;
  assert.equal(convertedPsd.width, 1748, 'T1: canvas da cópia é EXATAMENTE o alvo');
  assert.equal(convertedPsd.height, 2480);

  const metaRead = readSkaleeMetadataFromPsd(convertedPsd);
  assert.equal(metaRead.status, 'ok');
  if (metaRead.status !== 'ok') return;
  const meta = metaRead.metadata;
  assert.equal(meta.version, 2, 'D7: sem bump de versão');
  assert.deepEqual(meta.page, { width: 1748, height: 2480 });

  const record = meta.conversion;
  assert.ok(record, 'registro de conversão presente na cópia');
  assert.equal(record!.fromPaper, 'A6');
  assert.equal(record!.toPaper, 'A5');
  assert.deepEqual(record!.fromCanvas, { width: 1179, height: 1770 });
  assert.deepEqual(record!.toCanvas, { width: 1748, height: 2480 });
  assert.equal(record!.ppi, 300);
  assert.ok(Math.abs(record!.factor - 2480 / 1770) < 1e-9);
  assert.equal(record!.offsetX, 48);
  assert.equal(record!.offsetY, 0);

  // Originais da cópia = geometria CONVERTIDA (canvas e originais juntos)
  const wholeConverted = meta.parts.find(p => p.layerId === '0');
  assert.ok(wholeConverted);
  assert.deepEqual(wholeConverted!.originalBounds, { left: 188, top: 280, right: 608, bottom: 981 });
  assert.ok(Math.abs((wholeConverted!.originalTransform?.[0] ?? 0) - 8.7 * (2480 / 1770)) < 0.01);
  assert.equal(wholeConverted!.adjustment?.dx, 14);
  assert.equal(wholeConverted!.adjustment?.dy, -7);
  assert.equal(wholeConverted!.adjustment?.scale, 2.5, 'T7: scale do ajuste preservada na conversão');
  assert.equal(wholeConverted!.adjustment?.rotation, 15);

  // Retrato pré-conversão no registro = valores ORIGINAIS, sem mapeamento
  const sourceEntry = record!.sourceOriginals.find(e => e.layerId === '0');
  assert.ok(sourceEntry);
  assert.deepEqual(sourceEntry!.originalBounds, SRC_BOUNDS);
  assert.deepEqual(sourceEntry!.originalTransform, SRC_TRANSFORM);
  assert.equal(sourceEntry!.adjustment?.dx, 10);
  assert.equal(sourceEntry!.adjustment?.scale, 2.5);
  assert.equal(sourceEntry!.originalText, '8');

  // VOLTA: inversa pelo registro — sem recomputar fator de rótulos
  const volta = await convertPsdFormatDirect(
    {
      sourcePsdPath: 'C:\\loja\\cartaz a5.psd',
      outputPsdPath: 'C:\\loja\\cartaz a6.psd',
      mode: 'oferta',
      restoreFrom: record!,
    },
    {
      readSourcePsd: async () => toArrayBuffer(convertedBytes!),
      writeOutputPsd: async (outputPath, _src, bytes) => {
        written.set(outputPath, bytes);
        return { fileSize: bytes.length };
      },
    }
  );
  assert.equal(volta.ok, true, volta.error);
  const restoredBytes = written.get('C:\\loja\\cartaz a6.psd');
  assert.ok(restoredBytes);
  const restoredPsd = readPsd(toArrayBuffer(restoredBytes!), {
    throwForMissingFeatures: false,
  }) as Psd;
  assert.equal(restoredPsd.width, 1179, 'T4: canvas volta ao original');
  assert.equal(restoredPsd.height, 1770);
  const restoredMeta = readSkaleeMetadataFromPsd(restoredPsd);
  assert.equal(restoredMeta.status, 'ok');
  if (restoredMeta.status !== 'ok') return;
  assert.equal(
    restoredMeta.metadata.conversion,
    undefined,
    'o arquivo restaurado NÃO carrega registro novo: volta a ser "o original"'
  );
  const wholeRestored = restoredMeta.metadata.parts.find(p => p.layerId === '0');
  assert.ok(wholeRestored);
  assert.deepEqual(wholeRestored!.originalBounds, SRC_BOUNDS, 'T4: bounds bit a bit');
  assert.deepEqual(wholeRestored!.originalTransform, SRC_TRANSFORM, 'T4: transform bit a bit');
  assert.equal(wholeRestored!.adjustment?.dx, 10);
  assert.equal(wholeRestored!.adjustment?.dy, -5);
  assert.equal(wholeRestored!.adjustment?.scale, 2.5);
  assert.equal(wholeRestored!.originalText, '8', 'T4: texto igual');
});

test('T6: no-op recusado sem gravar; guarda impede sobrescrever a fonte', async () => {
  // Fonte já em A5 (1748×2480): converter para A5 não gera arquivo
  const psdA5 = {
    width: 1748,
    height: 2480,
    colorMode: 3,
    bitsPerChannel: 8,
    children: [{ name: '8', left: 10, top: 10, right: 100, bottom: 100, text: { text: '8' } }],
  };
  const buffer = writePsd(psdA5 as any) as ArrayBuffer;
  const source = buffer.slice(0);
  const { io, written } = memoryIo(source);
  const noop = await convertPsdFormatDirect(
    {
      sourcePsdPath: 'C:\\loja\\a5.psd',
      outputPsdPath: 'C:\\loja\\a5 a5.psd',
      mode: 'oferta',
      targetConfig: A5_PORTRAIT,
      ppi: 300,
    },
    io
  );
  assert.equal(noop.ok, false);
  assert.equal(noop.noop, true);
  assert.equal(written.size, 0, 'nenhum arquivo foi gravado no no-op');

  const guard = await convertPsdFormatDirect(
    {
      sourcePsdPath: 'C:\\loja\\cartaz.psd',
      outputPsdPath: 'c:\\LOJA\\CARTAZ.PSD',
      mode: 'oferta',
      targetConfig: A5_PORTRAIT,
      ppi: 300,
    },
    io
  );
  assert.equal(guard.ok, false);
  assert.match(guard.error ?? '', /nunca sobrescreve/);
});

test('computeRestorePlan: inversa exata do plano gravado', () => {
  const record = {
    fromPaper: 'A6',
    toPaper: 'A5',
    fromCanvas: { width: 1179, height: 1770 },
    toCanvas: { width: 1748, height: 2480 },
    ppi: 300,
    factor: 2480 / 1770,
    offsetX: 48,
    offsetY: 0,
    convertedAt: '2026-12-12T00:00:00.000Z',
    sourceOriginals: [],
  } satisfies SkaleeFormatConversionRecord;
  const restore = computeRestorePlan(record);
  assert.deepEqual(restore.targetCanvas, { width: 1179, height: 1770 });
  assert.ok(Math.abs(restore.factor * record.factor - 1) < 1e-12);
  // Ponto convertido volta ao ponto original: (f·x + o − o)/f = x
  const mapped = mapBoxWithPlan({ left: 100, top: 200, right: 400, bottom: 700 }, {
    ...restore,
    factor: 2480 / 1770,
    offsetX: 48,
    offsetY: 0,
  } as any);
  const back = mapBoxWithPlan(mapped, restore);
  assert.ok(Math.abs(back.left - 100) <= 1 && Math.abs(back.top - 200) <= 1);
});

test('T8/metadados: v1 omite o registro; registro malformado degrada sem derrubar o bloco', () => {
  const psd = {
    width: 1748,
    height: 2480,
    children: [
      { name: '8', left: 188, top: 280, right: 608, bottom: 981, text: { text: '8' } },
    ],
  } as unknown as Psd;
  const record: SkaleeFormatConversionRecord = {
    fromPaper: 'A6',
    toPaper: 'A5',
    fromCanvas: { width: 1179, height: 1770 },
    toCanvas: { width: 1748, height: 2480 },
    ppi: 300,
    factor: 2480 / 1770,
    offsetX: 48,
    offsetY: 0,
    convertedAt: '2026-12-12T00:00:00.000Z',
    sourceOriginals: [
      {
        layerId: '0',
        role: 'whole',
        originalBounds: { ...SRC_BOUNDS },
        originalTransform: [...SRC_TRANSFORM],
        originalText: '8',
        adjustment: null,
      },
    ],
  };
  const originals = [
    {
      layerId: '0',
      role: 'whole',
      bounds: { left: 188, top: 280, right: 608, bottom: 981 },
      transform: [...SRC_TRANSFORM] as [number, number, number, number, number, number],
      adjustment: null,
      originalText: '8',
    },
  ];

  const v2 = attachSkaleeMetadataToPsd(psd, { mode: 'oferta', originals, conversion: record });
  assert.ok(v2?.conversion, 'v2 grava o registro');
  assert.equal(v2?.version, 2);

  const v1 = attachSkaleeMetadataToPsd(psd, {
    mode: 'oferta',
    originals,
    conversion: record,
    version: 1,
  });
  assert.equal(v1?.version, 1);
  assert.equal(v1?.conversion, undefined, 'cópia compatível v1 OMITE o registro (como omite expansion)');

  // Registro malformado: o parser descarta SÓ o campo e mantém o bloco
  // válido — a restauração de geometria (F-02) não pode ser derrubada
  // por um campo opcional que a build nem usa para restaurar.
  const malformed = parseSkaleeMetadataJson({
    app: 'skalee-cartaz',
    version: 2,
    appVersion: '0.11.9',
    exportedAt: '2026-12-12T00:00:00.000Z',
    mode: 'oferta',
    page: { width: 1748, height: 2480 },
    fingerprint: 'x',
    parts: [
      {
        layerId: '0',
        role: 'whole',
        originalBounds: { left: 188, top: 280, right: 608, bottom: 981 },
        originalTransform: null,
        originalText: '8',
        adjustment: null,
        finalBounds: { left: 188, top: 280, right: 608, bottom: 981 },
        finalText: '8',
      },
    ],
    conversion: { fromPaper: 42, factor: 'não é número' },
  });
  assert.equal(malformed.status, 'ok');
  if (malformed.status === 'ok') {
    assert.equal(malformed.metadata.conversion, undefined);
    assert.equal(malformed.metadata.parts.length, 1, 'as partes continuam restauráveis');
  }
});

// --- Ajuste de impressão: ÷f padrão + opção "tamanho real" -----------------

const PRINT_SCALE_FIXTURE = 1.3994910717010498; // float32 de 139,95% do fixture real

/** DEVMODE sintético: prefixo de 12 B (forma do Photoshop) + DEVMODEW
 * A4 (2100×2970 em 0,1 mm), escala do driver 100 inativa. */
function buildSyntheticDevMode(): Uint8Array {
  const prefix = new Uint8Array([2, 0, 0, 0, 0x6e, 0x69, 0x57, 0x20, 1, 0, 0, 0]);
  const dm = new Uint8Array(220);
  const view = new DataView(dm.buffer);
  const name = 'EPSON L14150';
  for (let i = 0; i < name.length; i += 1) view.setUint16(i * 2, name.charCodeAt(i), true);
  view.setUint16(64, 0x0401, true); // dmSpecVersion
  view.setUint16(66, 0x0401, true); // dmDriverVersion
  view.setUint16(68, 220, true); // dmSize
  view.setUint16(70, 0, true); // dmDriverExtra
  // fields: ORIENTATION|PAPERSIZE|PAPERLENGTH|PAPERWIDTH|COPIES|
  // PRINTQUALITY|COLOR|YRESOLUTION — DM_SCALE (0x10) FORA.
  view.setUint32(72, 0x00002f0f, true);
  view.setInt16(76, 1, true); // retrato
  view.setInt16(78, 9, true); // A4
  view.setInt16(80, 2970, true); // dmPaperLength
  view.setInt16(82, 2100, true); // dmPaperWidth
  view.setInt16(84, 100, true); // dmScale
  const out = new Uint8Array(prefix.length + dm.length);
  out.set(prefix);
  out.set(dm, prefix.length);
  return out;
}

function buildPrintPsdBuffer(opts?: {
  printScaleStyle?: string;
  includeDevMode?: boolean;
}): ArrayBuffer {
  const style = opts?.printScaleStyle ?? 'user defined';
  const psd = {
    width: 1179,
    height: 1770,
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
      printScale: { style, x: 1.25, y: 0, scale: PRINT_SCALE_FIXTURE },
      printStyle: {
        pagePosition: style === 'user defined' ? 'PgPs.userDefined' : 'centered',
        left: { value: 90, units: 'Distance' },
        top: { value: 0, units: 'Distance' },
        scale: PRINT_SCALE_FIXTURE,
        resolution: { value: 300, units: 'Pixels' },
        vectorData: true,
        cropWhenPrinting: false,
        cropRect: { top: 0, left: 0, bottom: 825, right: 579 },
      },
      printFlags: { centerCropMarks: true },
      printFlagsInformation: { version: 1, centerCropMarks: true, bleedWidth: 0, bleedWidthScale: 2 },
      ...(opts?.includeDevMode === false ? {} : { windowsDevMode: buildSyntheticDevMode() }),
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
        top: 1600,
        right: 1179,
        bottom: 1770,
        canvas: fakeCanvas(1179, 170),
      },
    ],
  };
  const buffer = writePsd(psd as any, { invalidateTextLayers: true }) as ArrayBuffer;
  return buffer.slice(0);
}

/** Extrator cru de image resource (cabeçalho PSD de 26 B) — compara
 * os BYTES gravados, não os valores parseados. */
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
  assert.ok(
    Buffer.from(a!).equals(Buffer.from(b!)),
    `${label}: bytes idênticos (${a!.length} B)`
  );
}

test('IMP-mídia: DEVMODE sintético é localizado por validação e lido (A4, driver 100 inativo)', () => {
  const media = readPrintMediaFromDevMode(buildSyntheticDevMode());
  assert.ok(media);
  assert.equal(media!.paperWidthMm, 210);
  assert.equal(media!.paperHeightMm, 297);
  assert.equal(media!.source, 'devmode-fields');
  assert.equal(media!.driverScale, 100);
  assert.equal(media!.driverScaleActive, false);
  assert.equal(readPrintMediaFromDevMode(undefined), null);
  assert.equal(readPrintMediaFromDevMode(new Uint8Array(300)), null, 'lixo não valida como DEVMODE');
});

test('IMP-padrão: conversão (sem opção — o ÷f foi removido) grava tamanho real nos DOIS blocos; DevMode intacto; registro guarda os originais', async () => {
  const source = buildPrintPsdBuffer();
  const sourceBytes = new Uint8Array(source);
  const { io, written } = memoryIo(source);
  const ida = await convertPsdFormatDirect(
    {
      sourcePsdPath: 'C:\\loja\\cartaz.psd',
      outputPsdPath: 'C:\\loja\\cartaz a5.psd',
      mode: 'oferta',
      targetConfig: A5_PORTRAIT,
      fromPaper: 'A6',
      ...ARTWORK_INPUT,
    },
    io
  );
  assert.equal(ida.ok, true, ida.error);
  assert.equal(ida.printPrep?.mode, 'realSize');
  assert.equal(ida.printPrep?.scaleAdjusted, true);
  assert.ok(Math.abs((ida.printPrep?.scaleBefore ?? 0) - PRINT_SCALE_FIXTURE) < 1e-12);
  assert.equal(ida.printPrep?.scaleAfter, 1, 'a escala NÃO é mais dividida pelo fator: é fixada em 100%');
  assert.equal(ida.printPrep?.positionWritten, true);
  assert.equal(ida.printPrep?.positionFallback, false);

  const convertedBytes = written.get('C:\\loja\\cartaz a5.psd')!;
  const converted = readPsd(toArrayBuffer(convertedBytes), { throwForMissingFeatures: false }) as Psd;
  const ps = converted.imageResources?.printScale;
  assert.equal(ps?.style, 'user defined');
  assert.equal(ps?.scale, 1, '1062 gravado = 100% (float32 exato), não mais 139,95% ÷ f');
  assert.equal(ps?.y, 0, 'topo');
  // Imagem A5 @300dpi = 1748 px = 147,9963 mm; Left = (210 − 147,9963)/2
  const imageWidthMm = (1748 / 300) * 25.4;
  const expectedLeftMm = (210 - imageWidthMm) / 2;
  assert.ok(Math.abs((ps?.x ?? 0) - expectedLeftMm / 25.4) < 1e-6, 'x = Left CALCULADO da mídia');
  const st = converted.imageResources?.printStyle;
  assert.equal(st?.scale, 1, '1083 gravado = 100% (double)');
  assert.equal(st?.top?.value, 0);
  assert.ok(
    Math.abs((st?.left?.value ?? 0) - (expectedLeftMm / 25.4) * 72) < 0.05,
    'Left do 1083 = mesmo Left calculado'
  );
  assertRawEqual(
    rawImageResource(sourceBytes, 1085),
    rawImageResource(convertedBytes, 1085),
    '1085 DevMode'
  );

  // Tamanho físico da ARTE impressa: à escala gravada (100%), a arte
  // sai no tamanho do NOVO formato — não mais no tamanho antigo (÷f)
  const mm = (px: number) => (px / 300) * 25.4;
  assert.ok(Math.abs(mm(1652) - 139.87) < 0.01, 'largura da arte a 100% = 139,87 mm');
  assert.ok(Math.abs(mm(2480) - 209.97) < 0.01, 'altura da arte a 100% = 209,97 mm');

  const meta = readSkaleeMetadataFromPsd(converted);
  assert.equal(meta.status, 'ok');
  if (meta.status !== 'ok') return;
  const snapshot = meta.metadata.conversion?.sourcePrintSettings;
  assert.ok(snapshot, 'registro guarda o retrato pré-ajuste');
  assert.equal(snapshot!.printScale?.scale, PRINT_SCALE_FIXTURE, 'retrato = escala ORIGINAL');
  assert.equal(snapshot!.printScale?.x, 1.25);
  assert.ok(
    Math.abs((snapshot!.printStyle?.scale ?? 0) - PRINT_SCALE_FIXTURE) < 1e-12,
    'retrato do 1083 = escala original (double, via percentual)'
  );
  assert.equal(snapshot!.printStyle?.left?.value, 90);
});

test('IMP-volta: ida (tamanho real) e volta restaura 1062/1083/1085 byte a byte', async () => {
  const source = buildPrintPsdBuffer();
  const sourceBytes = new Uint8Array(source);
  const { io, written } = memoryIo(source);
  const ida = await convertPsdFormatDirect(
    {
      sourcePsdPath: 'C:\\loja\\cartaz.psd',
      outputPsdPath: 'C:\\loja\\cartaz a5.psd',
      mode: 'oferta',
      targetConfig: A5_PORTRAIT,
      fromPaper: 'A6',
      ...ARTWORK_INPUT,
    },
    io
  );
  assert.equal(ida.ok, true, ida.error);
  const convertedBytes = written.get('C:\\loja\\cartaz a5.psd')!;
  const converted = readPsd(toArrayBuffer(convertedBytes), { throwForMissingFeatures: false }) as Psd;
  const meta = readSkaleeMetadataFromPsd(converted);
  assert.equal(meta.status, 'ok');
  if (meta.status !== 'ok') return;
  const record = meta.metadata.conversion!;
  const volta = await convertPsdFormatDirect(
    {
      sourcePsdPath: 'C:\\loja\\cartaz a5.psd',
      outputPsdPath: 'C:\\loja\\cartaz a6.psd',
      mode: 'oferta',
      restoreFrom: record,
    },
    {
      readSourcePsd: async () => toArrayBuffer(convertedBytes),
      writeOutputPsd: async (outputPath, _src, bytes) => {
        written.set(outputPath, bytes);
        return { fileSize: bytes.length };
      },
    }
  );
  assert.equal(volta.ok, true, volta.error);
  const restoredBytes = written.get('C:\\loja\\cartaz a6.psd')!;
  for (const id of [1062, 1083, 1085]) {
    assertRawEqual(rawImageResource(sourceBytes, id), rawImageResource(restoredBytes, id), `bloco ${id}`);
  }
  const restored = readPsd(toArrayBuffer(restoredBytes), { throwForMissingFeatures: false }) as Psd;
  assert.equal(restored.imageResources?.printScale?.scale, PRINT_SCALE_FIXTURE);
});

test('IMP-fit: estilo calculado (size to fit) é SUBSTITUÍDO pela configuração explícita de tamanho real; o retrato guarda o estilo original', async () => {
  // Comportamento definido para o caminho único de tamanho real (o
  // mesmo que a antiga opção já aplicava): um estilo calculado do
  // Photoshop ('size to fit'/'centered') faria o Photoshop encaixar
  // a imagem na folha, o que contradiz "nascer pronta em tamanho
  // real" — por isso a cópia grava a configuração explícita (100%,
  // sem fit, topo, centrada). O estilo ORIGINAL sobrevive no retrato
  // do registro, e a volta o restaura byte a byte.
  const source = buildPrintPsdBuffer({ printScaleStyle: 'size to fit' });
  const { io, written } = memoryIo(source);
  const ida = await convertPsdFormatDirect(
    {
      sourcePsdPath: 'C:\\loja\\cartaz.psd',
      outputPsdPath: 'C:\\loja\\cartaz a5.psd',
      mode: 'oferta',
      targetConfig: A5_PORTRAIT,
      fromPaper: 'A6',
      ...ARTWORK_INPUT,
    },
    io
  );
  assert.equal(ida.ok, true, ida.error);
  assert.equal(ida.printPrep?.scaleAdjusted, true, 'a preparação de tamanho real reescreve a configuração');
  assert.equal(ida.printPrep?.positionWritten, true);
  const convertedBytes = written.get('C:\\loja\\cartaz a5.psd')!;
  const converted = readPsd(toArrayBuffer(convertedBytes), { throwForMissingFeatures: false }) as Psd;
  assert.equal(converted.imageResources?.printScale?.style, 'user defined', 'estilo calculado vira explícito');
  assert.equal(converted.imageResources?.printScale?.scale, 1, '100%');
  assert.equal(converted.imageResources?.printScale?.y, 0, 'topo');
  assert.equal(converted.imageResources?.printStyle?.pagePosition, 'PgPs.userDefined');
  assert.equal(converted.imageResources?.printStyle?.scale, 1, '1083 também em 100%');
  const meta = readSkaleeMetadataFromPsd(converted);
  assert.equal(meta.status, 'ok');
  if (meta.status === 'ok') {
    assert.equal(
      meta.metadata.conversion?.sourcePrintSettings?.printScale?.style,
      'size to fit',
      'retrato preserva o estilo calculado ORIGINAL para a volta'
    );
  }
});

test('IMP-real: conversão grava 100%, sem fit, topo 0 e Left calculado da mídia (A4); volta restaura byte a byte', async () => {
  const source = buildPrintPsdBuffer();
  const sourceBytes = new Uint8Array(source);
  const { io, written } = memoryIo(source);
  const ida = await convertPsdFormatDirect(
    {
      sourcePsdPath: 'C:\\loja\\cartaz.psd',
      outputPsdPath: 'C:\\loja\\cartaz a5.psd',
      mode: 'oferta',
      targetConfig: A5_PORTRAIT,
      fromPaper: 'A6',
      ...ARTWORK_INPUT,
    },
    io
  );
  assert.equal(ida.ok, true, ida.error);
  const pp = ida.printPrep!;
  assert.equal(pp.mode, 'realSize');
  assert.equal(pp.positionWritten, true);
  assert.equal(pp.positionFallback, false);
  assert.equal(pp.mediaWidthMm, 210);
  // Imagem A5 @300dpi = 1748 px = 147,9963 mm; Left = (210 − 147,9963)/2
  const imageWidthMm = (1748 / 300) * 25.4;
  const expectedLeftMm = (210 - imageWidthMm) / 2;
  assert.ok(Math.abs((pp.leftMm ?? 0) - expectedLeftMm) < 1e-9, 'Left é CALCULADO, não constante');
  assert.equal(pp.scaleAfter, 1);

  const convertedBytes = written.get('C:\\loja\\cartaz a5.psd')!;
  const converted = readPsd(toArrayBuffer(convertedBytes), { throwForMissingFeatures: false }) as Psd;
  assert.equal(converted.width, 1748);
  assert.equal(converted.height, 2480);
  const ps = converted.imageResources?.printScale;
  assert.equal(ps?.style, 'user defined', 'fit desligado = estilo explícito');
  assert.equal(ps?.scale, 1, '100%');
  assert.equal(ps?.y, 0, 'topo');
  assert.ok(Math.abs((ps?.x ?? 0) - expectedLeftMm / 25.4) < 1e-6, 'x em polegadas = Left calculado');
  const st = converted.imageResources?.printStyle;
  assert.equal(st?.pagePosition, 'PgPs.userDefined');
  assert.equal(st?.scale, 1);
  assert.equal(st?.top?.value, 0);
  assert.ok(
    Math.abs((st?.left?.value ?? 0) - (expectedLeftMm / 25.4) * 72) < 0.05,
    'Left do 1083 em pontos = mesmo Left calculado'
  );
  assert.equal(st?.left?.units, 'Distance', 'unidade original do campo preservada');
  assertRawEqual(
    rawImageResource(sourceBytes, 1085),
    rawImageResource(convertedBytes, 1085),
    '1085 DevMode (só lido, nunca reescrito)'
  );

  // Volta a partir da cópia: blocos originais byte a byte
  const meta = readSkaleeMetadataFromPsd(converted);
  assert.equal(meta.status, 'ok');
  if (meta.status !== 'ok') return;
  const volta = await convertPsdFormatDirect(
    {
      sourcePsdPath: 'C:\\loja\\cartaz a5.psd',
      outputPsdPath: 'C:\\loja\\cartaz a6.psd',
      mode: 'oferta',
      restoreFrom: meta.metadata.conversion!,
    },
    {
      readSourcePsd: async () => toArrayBuffer(convertedBytes),
      writeOutputPsd: async (outputPath, _src, bytes) => {
        written.set(outputPath, bytes);
        return { fileSize: bytes.length };
      },
    }
  );
  assert.equal(volta.ok, true, volta.error);
  const restoredBytes = written.get('C:\\loja\\cartaz a6.psd')!;
  for (const id of [1062, 1083]) {
    assertRawEqual(rawImageResource(sourceBytes, id), rawImageResource(restoredBytes, id), `bloco ${id} (volta da opção)`);
  }
});

test('IMP-real-fallback: sem DevMode legível, posição fica VERBATIM, escala viva vai a 100% e o manual é exposto', async () => {
  const source = buildPrintPsdBuffer({ includeDevMode: false });
  const { io, written } = memoryIo(source);
  const ida = await convertPsdFormatDirect(
    {
      sourcePsdPath: 'C:\\loja\\cartaz.psd',
      outputPsdPath: 'C:\\loja\\cartaz a5.psd',
      mode: 'oferta',
      targetConfig: A5_PORTRAIT,
      fromPaper: 'A6',
      ...ARTWORK_INPUT,
    },
    io
  );
  assert.equal(ida.ok, true, ida.error);
  const pp = ida.printPrep!;
  assert.equal(pp.positionWritten, false);
  assert.equal(pp.positionFallback, true);
  assert.match(pp.manualSteps ?? '', /Esquerda/);
  assert.match(pp.manualSteps ?? '', /100%/);
  const convertedBytes = written.get('C:\\loja\\cartaz a5.psd')!;
  const converted = readPsd(toArrayBuffer(convertedBytes), { throwForMissingFeatures: false }) as Psd;
  const ps = converted.imageResources?.printScale;
  assert.equal(ps?.x, 1.25, 'posição verbatim: x intacto');
  assert.equal(ps?.y, 0);
  assert.equal(ps?.scale, 1, 'a escala (viva, estilo explícito) vai a 100%');
  assert.equal(converted.imageResources?.printStyle?.left?.value, 90, 'Left verbatim');
  assert.equal(converted.imageResources?.printStyle?.scale, 1);
});

test('IMP-sem-blocos: PSD sem blocos de impressão converte sem ganhá-los (e o fallback expõe o manual)', async () => {
  const source = buildSourcePsdBuffer(); // só resolutionInfo
  const { io, written } = memoryIo(source);
  const ida = await convertPsdFormatDirect(
    {
      sourcePsdPath: 'C:\\loja\\cartaz.psd',
      outputPsdPath: 'C:\\loja\\cartaz a5.psd',
      mode: 'oferta',
      targetConfig: A5_PORTRAIT,
      fromPaper: 'A6',
      ...ARTWORK_INPUT,
    },
    io
  );
  assert.equal(ida.ok, true, ida.error);
  const convertedBytes = written.get('C:\\loja\\cartaz a5.psd')!;
  const converted = readPsd(toArrayBuffer(convertedBytes), { throwForMissingFeatures: false }) as Psd;
  assert.equal(converted.imageResources?.printScale, undefined, 'nenhum 1062 criado');
  assert.equal(converted.imageResources?.printStyle, undefined, 'nenhum 1083 criado');
  const meta = readSkaleeMetadataFromPsd(converted);
  assert.equal(meta.status, 'ok');
  if (meta.status === 'ok') {
    assert.equal(
      meta.metadata.conversion?.sourcePrintSettings,
      undefined,
      'sem blocos na fonte, sem retrato no registro'
    );
  }
  assert.equal(ida.printPrep?.mode, 'realSize');
  assert.equal(ida.printPrep?.positionFallback, true);
  assert.ok(ida.printPrep?.manualSteps, 'fallback expõe o ajuste manual');
});

test('IMP-unidades: tamanho real sobre objetos crus (portas de segurança)', () => {
  const semBlocos = { width: 10, height: 10 } as unknown as Psd;
  const realSemBlocos = applyRealSizePrintSettings(semBlocos, { imageWidthMm: 148, ppi: 300 });
  assert.equal(realSemBlocos.mode, 'realSize');
  assert.equal(realSemBlocos.positionFallback, true);
  assert.ok(realSemBlocos.manualSteps);
  assert.equal((semBlocos as Psd).imageResources?.printScale, undefined, 'nada foi criado');
});

test('IMP-metadados: retrato de impressão malformado degrada sem derrubar o registro', () => {
  const parsed = parseSkaleeMetadataJson({
    app: 'skalee-cartaz',
    version: 2,
    appVersion: '0.11.9',
    exportedAt: '2026-12-12T00:00:00.000Z',
    mode: 'oferta',
    page: { width: 1748, height: 2480 },
    fingerprint: 'x',
    parts: [],
    conversion: {
      fromPaper: 'A6',
      toPaper: 'A5',
      fromCanvas: { width: 1179, height: 1770 },
      toCanvas: { width: 1748, height: 2480 },
      ppi: 300,
      factor: 2480 / 1770,
      offsetX: 48,
      offsetY: 0,
      convertedAt: '2026-12-12T00:00:00.000Z',
      sourceOriginals: [],
      sourcePrintSettings: { printScale: { style: 42, x: 'um e vinte e cinco' }, printStyle: null },
    },
  });
  assert.equal(parsed.status, 'ok');
  if (parsed.status === 'ok') {
    assert.ok(parsed.metadata.conversion, 'o registro sobrevive');
    assert.equal(
      parsed.metadata.conversion?.sourcePrintSettings,
      undefined,
      'só o retrato malformado é descartado'
    );
  }
});
