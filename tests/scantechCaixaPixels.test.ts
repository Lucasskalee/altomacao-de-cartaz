// PS5 — Scantech COM caixa (integração 2026-12-22, geometria G2
// "empilhar", aprovada pelo Lucas pelos mockups): espelho prévia × PSD
// exportado em três casos:
//   PS5a) template oficial Scantech (validade NATIVA) + caixa;
//   PS5b) Amstel 269ML — PSD importado SEM camada de validade
//         (validade DINÂMICA) + caixa 12 → 33,48 + validade 01/03;
//   PS5c) Achocolatado real do Lucas (8,95, caixa 12 → 107,40,
//         validade 30/12) — o caso que encostava na divisória;
//   PS5d) controles: caixa desligada = sem faixa; caixa ligada com
//         validade vazia = faixa sem linha de validade.
// Geometria G2 no canvas 1178×1770: divisória em 1330 (não mais 1453),
// faixa da caixa terminando em ≈1617, validade INTOCADA (nativa
// 1599–1695; dinâmica 1682–1754). Roda na suíte de pixels.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCanvas } from '@napi-rs/canvas';
import { readPsd, writePsd, type Layer, type Psd } from 'ag-psd';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createOfficialDocument,
  getOfficialArtwork,
  switchPosterModel,
} from '../src/features/psd/templateService';
import { analyzePsd, buildArtwork } from '../src/features/psd/importer';
import { artworkHasValidityPart, drawImported } from '../src/components/editor/importedRenderer';
import {
  buildCompositeCanvasFromLayers,
  exportDerivedPsdDirect,
  extractArtworkOriginalTexts,
  extractArtworkPartBounds,
  extractArtworkPartTransforms,
  extractLayerAdjustmentsForExport,
} from '../src/features/scantech/directExport';
import { deserialize } from '../src/features/cartazes/serialization';
import type { Cartaz, ImportedArtwork } from '../src/features/cartazes/types';

const TEMPLATE_PATH = join(process.cwd(), 'public', 'templates', 'modelo_scantech.psd');
const ACHO_PSD_PATH = join(
  process.cwd(),
  '..',
  'user',
  'files',
  'achocolatado_em_p__3_cora__es_LATA_350g.psd'
);
const ACHO_SKCARTAZ_PATH = join(
  process.cwd(),
  '..',
  'user',
  'files',
  'achocolatado_em_p__3_cora__es_LATA_350g.skcartaz'
);
const DIVIDER_Y = 1330;

function readArrayBuffer(path: string): ArrayBuffer {
  const raw = readFileSync(path);
  return raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
}

function isDark(d: Uint8ClampedArray, i: number): boolean {
  return d[i] < 60 && d[i + 1] < 60 && d[i + 2] < 60;
}

function darkFraction(canvas: any, x0: number, y0: number, x1: number, y1: number): number {
  const img = canvas.getContext('2d').getImageData(x0, y0, x1 - x0, y1 - y0);
  let dark = 0;
  for (let i = 0; i < img.data.length; i += 4) {
    if (isDark(img.data, i)) dark++;
  }
  return dark / (img.width * img.height);
}

function regionInkBox(
  canvas: any,
  region: { x0: number; y0: number; x1: number; y1: number }
): { left: number; top: number; right: number; bottom: number; count: number } | null {
  const img = canvas
    .getContext('2d')
    .getImageData(region.x0, region.y0, region.x1 - region.x0, region.y1 - region.y0);
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity, count = 0;
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const i = (y * img.width + x) * 4;
      // Tinta = pixel visível e NÃO branco: o fundo das artes montadas
      // via buildArtwork é branco opaco (alfa 255 em tudo), então alfa
      // sozinho não serve; glifos são terracota/preto, nunca brancos.
      if (img.data[i + 3] > 32 && (img.data[i] < 200 || img.data[i + 1] < 200 || img.data[i + 2] < 200)) {
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
        count++;
      }
    }
  }
  if (count === 0) return null;
  return {
    left: region.x0 + left,
    top: region.y0 + top,
    right: region.x0 + right + 1,
    bottom: region.y0 + bottom + 1,
    count,
  };
}

/** Caixa de tinta escura que existe em `a` e NÃO em `b`, a partir de y0. */
function diffInkBox(
  a: any,
  b: any,
  y0: number
): { left: number; top: number; right: number; bottom: number; count: number } | null {
  const w = a.width, h = a.height;
  const ia = a.getContext('2d').getImageData(0, y0, w, h - y0);
  const ib = b.getContext('2d').getImageData(0, y0, w, h - y0);
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity, count = 0;
  for (let y = 0; y < ia.height; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (isDark(ia.data, i) && !isDark(ib.data, i)) {
        if (x < left) left = x;
        if (x > right) right = x;
        if (y0 + y < top) top = y0 + y;
        if (y0 + y > bottom) bottom = y0 + y;
        count++;
      }
    }
  }
  if (count === 0) return null;
  return { left, top, right: right + 1, bottom: bottom + 1, count };
}

/**
 * Primeira linha em [y0,y1] com fração escura > limiar na faixa [x0,x1]:
 * a divisória da caixa é uma barra horizontal sólida (~84% da largura).
 */
function dividerTopRow(canvas: any, x0: number, x1: number, y0: number, y1: number): number {
  const img = canvas.getContext('2d').getImageData(x0, y0, x1 - x0, y1 - y0);
  for (let y = 0; y < img.height; y++) {
    let dark = 0;
    for (let x = 0; x < img.width; x++) {
      if (isDark(img.data, (y * img.width + x) * 4)) dark++;
    }
    if (dark / img.width > 0.6) return y0 + y;
  }
  return -1;
}

/** Última linha com tinta (visível e não-branca) na faixa [x0,x1), entre y0 e y1. */
function lastInkRowIn(canvas: any, x0: number, x1: number, y0: number, y1: number): number {
  const img = canvas.getContext('2d').getImageData(x0, y0, x1 - x0, y1 - y0);
  let last = -1;
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const i = (y * img.width + x) * 4;
      if (img.data[i + 3] > 32 && (img.data[i] < 200 || img.data[i + 1] < 200 || img.data[i + 2] < 200)) {
        last = y0 + y;
        break;
      }
    }
  }
  return last;
}

async function withNapiImage<T>(fn: () => Promise<T>): Promise<T> {
  const { Image: NapiImage } = await import('@napi-rs/canvas');
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'Image');
  Object.defineProperty(globalThis, 'Image', { configurable: true, value: NapiImage });
  try {
    return await fn();
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'Image', descriptor);
    else delete (globalThis as any).Image;
  }
}

type ExportCase = {
  sourceBuffer: ArrayBuffer;
  outputName: string;
  category: string;
  title: string;
  complement: string;
  packaging: string;
  whole: string;
  fraction: string;
  validityText: string;
  boxWhole?: string;
  boxFraction?: string;
  artwork: ImportedArtwork;
};

async function exportCase(k: ExportCase): Promise<any> {
  const part = (roles: ImportedArtwork['priceParts'], role: string) =>
    roles.find(p => p.role === role)?.layerId;
  const res = await exportDerivedPsdDirect({
    sourcePsdBuffer: k.sourceBuffer,
    outputPsdPath: k.outputName,
    allowSamePath: true,
    category: k.category,
    title: k.title,
    complement: k.complement,
    packaging: k.packaging,
    whole: k.whole,
    fraction: k.fraction,
    validityText: k.validityText,
    hasBoxPrice: Boolean(k.boxWhole),
    boxQuantity: 12,
    boxUnitLabel: 'UND.',
    boxWhole: k.boxWhole,
    boxFraction: k.boxFraction,
    posterModel: 'scantech',
    layerAdjustments: extractLayerAdjustmentsForExport(k.artwork, false),
    artworkBounds: extractArtworkPartBounds(k.artwork),
    artworkTransforms: extractArtworkPartTransforms(k.artwork),
    artworkOriginalTexts: extractArtworkOriginalTexts(k.artwork),
    roles: {
      wholeLayerId: part(k.artwork.priceParts, 'whole'),
      fractionLayerId: part(k.artwork.priceParts, 'fraction'),
      decimalLayerId: part(k.artwork.priceParts, 'decimal'),
      fractionRuleLayerId: part(k.artwork.priceParts, 'fractionRule'),
      categoryLayerId: part(k.artwork.templateParts ?? [], 'category'),
      titleLayerId: part(k.artwork.templateParts ?? [], 'title'),
      complementLayerId: part(k.artwork.templateParts ?? [], 'complement'),
      packagingLayerId: part(k.artwork.templateParts ?? [], 'packaging'),
      validityLayerId: part(k.artwork.priceParts, 'validity'),
    },
  });
  assert.equal(res.ok, true, res.ok ? '' : res.error);
  const psd = readPsd(Buffer.from(res.bytes!), {
    useImageData: true,
    throwForMissingFeatures: false,
  }) as Psd;
  const composite = buildCompositeCanvasFromLayers(psd) as any;
  assert.ok(composite, 'composite do PSD exportado deve ser reconstruído');
  return { composite, psd };
}

/**
 * Caixa envolvente dos knots do vectorMask de uma camada de forma do
 * PSD exportado. É a geometria que o Photoshop rasteriza — os campos
 * top/left da camada de forma injetada NÃO são atualizados pelo
 * exportador (comportamento pré-existente, igual em todos os modelos:
 * conferido com posterModel 'oferta', divisória comum em 1453) e o
 * composite do harness não rasteriza camadas de forma sem canvas.
 */
function shapeLayerKnotBox(
  psd: Psd,
  name: string
): { left: number; top: number; right: number; bottom: number } | null {
  let found: Layer | undefined;
  const walk = (layers?: Layer[]) => {
    for (const l of layers ?? []) {
      if (l.name === name) found = l;
      if (l.children) walk(l.children);
    }
  };
  walk(psd.children);
  const knots = found?.vectorMask?.paths?.flatMap(p => p.knots ?? []) ?? [];
  if (knots.length === 0) return null;
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const knot of knots) {
    const pts = knot.points ?? [];
    for (let i = 0; i + 1 < pts.length; i += 2) {
      left = Math.min(left, pts[i]);
      right = Math.max(right, pts[i]);
      top = Math.min(top, pts[i + 1]);
      bottom = Math.max(bottom, pts[i + 1]);
    }
  }
  return { left, top, right, bottom };
}

/** Topo da divisória da caixa no PSD exportado (knots da forma). */
function exportedDividerTop(psd: Psd): number {
  const box = shapeLayerKnotBox(psd, 'Rectangle 2 cópia');
  assert.ok(box, 'PSD: a camada da divisória (Rectangle 2 cópia) deve existir com vectorMask');
  assert.ok(
    Math.abs(box!.bottom - box!.top - 18) <= 6,
    `PSD: espessura da divisória ≈18px (veio ${(box!.bottom - box!.top).toFixed(1)})`
  );
  assert.ok(
    Math.abs(box!.left - 77) <= 8 && Math.abs(box!.right - 1063) <= 8,
    `PSD: divisória cobre x≈77–1063 (veio ${box!.left.toFixed(0)}–${box!.right.toFixed(0)})`
  );
  return box!.top;
}

const BOX_TEXTS = {
  hasBoxPrice: true,
  boxPrice: '33,48',
  boxQuantity: 12,
  boxUnitLabel: 'UND.',
  boxPackageType: 'caixa' as const,
};

test('PS5a. Scantech (template oficial) + caixa: faixa G2 na prévia e no PSD, validade nativa intacta', async () => {
  await withNapiImage(async () => {
    const artwork = await getOfficialArtwork('scantech');
    assert.equal(artworkHasValidityPart(artwork), true);

    const renderPreview = async (validityText: string) => {
      const preview = createCanvas(1178, 1770) as any;
      await drawImported(preview, artwork, '2,79', 1178, 1770, validityText, {
        category: 'CERVEJA',
        name: 'AMSTEL',
        complement: 'LAGER',
        unit: '269ML',
        ...BOX_TEXTS,
      });
      return preview;
    };

    const preview = await renderPreview('01/03');
    const previewSemValidade = await renderPreview('');

    // Divisória G2 (1330), não a comum (1453).
    const divPreview = dividerTopRow(preview, 100, 1080, 1250, 1420);
    assert.ok(
      Math.abs(divPreview - DIVIDER_Y) <= 8,
      `prévia: divisória G2 em ~${DIVIDER_Y} (veio ${divPreview})`
    );
    // A faixa da caixa existe e TERMINA em ≈1617 (nunca invade o pé).
    // Medida no render SEM validade: a linha nativa (1599–1695) fica
    // logo abaixo da faixa e contaminaria a base da tinta.
    const boxWhole = regionInkBox(previewSemValidade, { x0: 480, y0: 1330, x1: 1120, y1: 1660 });
    assert.ok(boxWhole && boxWhole.count > 500, 'prévia: inteiro da caixa deve existir na faixa');
    assert.ok(
      boxWhole!.bottom <= 1630,
      `prévia: a faixa da caixa termina em ≈1617 (base da tinta=${boxWhole!.bottom})`
    );
    // O preço unitário fica ACIMA da divisória, com folga.
    const priceBottom = lastInkRowIn(preview, 90, 560, 800, DIVIDER_Y);
    assert.ok(
      priceBottom > 0 && DIVIDER_Y - priceBottom >= 8,
      `prévia: folga preço×divisória ≥ 8px (base=${priceBottom}, folga=${DIVIDER_Y - priceBottom})`
    );
    // Validade NATIVA intacta na faixa de sempre (1599–1695): a tinta
    // que só existe COM a data fica nessa faixa — não desceu pro pé.
    const valBox = diffInkBox(preview, previewSemValidade, 1500);
    assert.ok(valBox, 'prévia: a linha de validade nativa deve aparecer com a data');
    assert.ok(
      valBox!.top >= 1580 && valBox!.bottom <= 1705,
      `prévia: validade nativa na faixa 1599–1695 (veio ${JSON.stringify(valBox)})`
    );

    const { composite: exported, psd: exportedPsd } = await exportCase({
      sourceBuffer: readArrayBuffer(TEMPLATE_PATH),
      outputName: 'scantech-caixa-template.psd',
      category: 'CERVEJA',
      title: 'AMSTEL',
      complement: 'LAGER',
      packaging: '269ML',
      whole: '2',
      fraction: '79',
      validityText: '01/03',
      boxWhole: '33',
      boxFraction: '48',
      artwork,
    });
    const { composite: exportedSemValidade } = await exportCase({
      sourceBuffer: readArrayBuffer(TEMPLATE_PATH),
      outputName: 'scantech-caixa-template-sem-validade.psd',
      category: 'CERVEJA',
      title: 'AMSTEL',
      complement: 'LAGER',
      packaging: '269ML',
      whole: '2',
      fraction: '79',
      validityText: '',
      boxWhole: '33',
      boxFraction: '48',
      artwork,
    });

    const divExported = exportedDividerTop(exportedPsd);
    assert.ok(
      Math.abs(divExported - DIVIDER_Y) <= 8,
      `PSD: divisória G2 em ~${DIVIDER_Y} (veio ${divExported.toFixed(1)})`
    );
    assert.ok(
      Math.abs(divExported - divPreview) <= 6,
      `paridade prévia × PSD: divisória difere ${Math.abs(divExported - divPreview)}px`
    );
    const boxWholePsd = regionInkBox(exportedSemValidade, { x0: 480, y0: 1330, x1: 1120, y1: 1660 });
    assert.ok(boxWholePsd && boxWholePsd.count > 500, 'PSD: inteiro da caixa deve existir na faixa');
    assert.ok(
      boxWholePsd!.bottom <= 1630,
      `PSD: a faixa da caixa termina em ≈1617 (base da tinta=${boxWholePsd!.bottom})`
    );
    const valBoxPsd = diffInkBox(exported, exportedSemValidade, 1500);
    assert.ok(valBoxPsd, 'PSD: a linha de validade nativa deve aparecer com a data');
    assert.ok(
      valBoxPsd!.top >= 1580 && valBoxPsd!.bottom <= 1705,
      `PSD: validade nativa na faixa 1599–1695 (veio ${JSON.stringify(valBoxPsd)})`
    );
    console.log(
      `[PS5a] divisória prévia=${divPreview} psd=${divExported} caixa prévia=${JSON.stringify(boxWhole)} psd=${JSON.stringify(boxWholePsd)} ` +
        `validade prévia=${JSON.stringify(valBox)} psd=${JSON.stringify(valBoxPsd)} preço-base=${priceBottom}`
    );
  });
});

/** Template SEM a camada de validade (simula o PSD importado do Amstel). */
function templateBufferWithoutValidityLayer(): ArrayBuffer {
  const psd = readPsd(readArrayBuffer(TEMPLATE_PATH), {
    useImageData: true,
    throwForMissingFeatures: false,
  }) as Psd;
  const strip = (layers?: Layer[]): Layer[] =>
    (layers ?? []).filter(l => {
      const text = `${l.text?.text ?? ''} ${l.name ?? ''}`;
      if (/oferta\s+v[aá]lida/i.test(text)) return false;
      if (l.children) l.children = strip(l.children);
      return true;
    });
  psd.children = strip(psd.children);
  // writePsd devolve o ArrayBuffer direto (convenção dos demais testes).
  return writePsd(psd) as unknown as ArrayBuffer;
}

async function buildAmstelArtwork(): Promise<ImportedArtwork> {
  const analysis = await analyzePsd(
    readArrayBuffer(TEMPLATE_PATH),
    'modelo_scantech.psd',
    TEMPLATE_PATH
  );
  const built = buildArtwork(analysis, analysis.suggested, analysis.templateSuggested);
  const artwork: ImportedArtwork = {
    ...built,
    priceParts: built.priceParts.filter(p => p.role !== 'validity'),
    source: {
      ...built.source,
      fileName: 'amstel_269ml_lager.psd',
      sourcePath: 'C:\\artes\\amstel_269ml_lager.psd',
    },
  };
  const base = await createOfficialDocument('oferta', {
    name: 'AMSTEL',
    complement: 'LAGER',
    category: 'CERVEJA',
    unit: '269ML',
    priceCents: 279,
  });
  const docImportado: Cartaz = {
    ...base,
    product: { ...base.product, posterModel: 'oferta', validityText: '' },
    layout: { template: 'imported-psd', paper: 'A5', orientation: 'portrait', artwork },
  };
  const docScantech = await switchPosterModel(docImportado, 'scantech');
  if (docScantech.layout.template !== 'imported-psd') throw new Error('documento PSD esperado');
  const result = docScantech.layout.artwork;
  assert.equal(result.posterModel, 'scantech');
  assert.equal(artworkHasValidityPart(result), false);
  return result;
}

test('PS5b. Amstel (importado sem validade) + caixa: G2 com a linha dinâmica intacta no pé', async () => {
  await withNapiImage(async () => {
    const artwork = await buildAmstelArtwork();

    const renderPreview = async (validityText: string) => {
      const preview = createCanvas(1178, 1770) as any;
      await drawImported(preview, artwork, '2,79', 1178, 1770, validityText, {
        category: 'CERVEJA',
        name: 'AMSTEL',
        complement: 'LAGER',
        unit: '269ML',
        ...BOX_TEXTS,
      });
      return preview;
    };

    const preview = await renderPreview('01/03');
    const previewSemValidade = await renderPreview('');

    const divPreview = dividerTopRow(preview, 100, 1080, 1250, 1420);
    assert.ok(Math.abs(divPreview - DIVIDER_Y) <= 8, `prévia: divisória G2 (veio ${divPreview})`);
    const boxWhole = regionInkBox(preview, { x0: 480, y0: 1330, x1: 1120, y1: 1660 });
    assert.ok(boxWhole && boxWhole.count > 500, 'prévia: inteiro da caixa deve existir');
    assert.ok(boxWhole!.bottom <= 1630, `prévia: faixa termina em ≈1617 (veio ${boxWhole!.bottom})`);
    const priceBottom = lastInkRowIn(preview, 90, 560, 800, DIVIDER_Y);
    assert.ok(
      priceBottom > 0 && DIVIDER_Y - priceBottom >= 8,
      `prévia: folga preço×divisória ≥ 8px (base=${priceBottom}, folga=${DIVIDER_Y - priceBottom})`
    );
    // Linha dinâmica INTOCADA no pé (1682–1754), como no PS4.
    const lineBox = diffInkBox(preview, previewSemValidade, 1500);
    assert.ok(lineBox, 'prévia: a linha dinâmica deve aparecer com a data');
    assert.ok(lineBox!.top >= 1670, `prévia: linha no pé do cartaz (topo=${lineBox!.top})`);
    assert.ok(
      lineBox!.bottom >= 1735 && lineBox!.bottom <= 1762,
      `prévia: linha termina no pé (base=${lineBox!.bottom})`
    );
    // Folga faixa da caixa × validade: a base da faixa fica ACIMA do topo da linha.
    assert.ok(
      boxWhole!.bottom < lineBox!.top,
      `prévia: faixa da caixa (${boxWhole!.bottom}) acima da validade (${lineBox!.top})`
    );

    const sourceBuffer = templateBufferWithoutValidityLayer();
    const { composite: exported, psd: exportedPsd } = await exportCase({
      sourceBuffer,
      outputName: 'scantech-caixa-amstel.psd',
      category: 'CERVEJA',
      title: 'AMSTEL',
      complement: 'LAGER',
      packaging: '269ML',
      whole: '2',
      fraction: '79',
      validityText: '01/03',
      boxWhole: '33',
      boxFraction: '48',
      artwork,
    });
    const { composite: exportedSemValidade } = await exportCase({
      sourceBuffer,
      outputName: 'scantech-caixa-amstel-sem-validade.psd',
      category: 'CERVEJA',
      title: 'AMSTEL',
      complement: 'LAGER',
      packaging: '269ML',
      whole: '2',
      fraction: '79',
      validityText: '',
      boxWhole: '33',
      boxFraction: '48',
      artwork,
    });

    const divExported = exportedDividerTop(exportedPsd);
    assert.ok(Math.abs(divExported - DIVIDER_Y) <= 8, `PSD: divisória G2 (veio ${divExported.toFixed(1)})`);
    assert.ok(Math.abs(divExported - divPreview) <= 6, 'paridade prévia × PSD: divisória');
    const boxWholePsd = regionInkBox(exported, { x0: 480, y0: 1330, x1: 1120, y1: 1660 });
    assert.ok(boxWholePsd && boxWholePsd.count > 500, 'PSD: inteiro da caixa deve existir');
    assert.ok(boxWholePsd!.bottom <= 1630, `PSD: faixa termina em ≈1617 (veio ${boxWholePsd!.bottom})`);
    const lineBoxPsd = diffInkBox(exported, exportedSemValidade, 1500);
    assert.ok(lineBoxPsd, 'PSD: a camada nova de validade deve aparecer com a data');
    for (const edge of ['top', 'bottom'] as const) {
      const delta = Math.abs(lineBoxPsd![edge] - lineBox![edge]);
      assert.ok(delta <= 6, `paridade prévia × PSD: borda ${edge} da linha difere ${delta}px`);
    }
    console.log(
      `[PS5b] divisória prévia=${divPreview} psd=${divExported} caixa prévia=${JSON.stringify(boxWhole)} psd=${JSON.stringify(boxWholePsd)} ` +
        `linha prévia=${JSON.stringify(lineBox)} psd=${JSON.stringify(lineBoxPsd)} preço-base=${priceBottom}`
    );
  });
});

test(
  'PS5c. Achocolatado real (8,95, caixa 107,40, validade 30/12): G2 sem encostar na divisória',
  { skip: !(existsSync(ACHO_PSD_PATH) && existsSync(ACHO_SKCARTAZ_PATH)) },
  async () => {
    await withNapiImage(async () => {
      // Mesmo preparo dos mockups aprovados (caso 2): fora os ajustes
      // manuais antigos do modo Caixa e as partes virtuais antigas —
      // mede-se a geometria pura G2 sobre a arte real.
      const docOriginal = deserialize(readFileSync(ACHO_SKCARTAZ_PATH, 'utf8'));
      if (docOriginal.layout.template !== 'imported-psd') throw new Error('documento PSD esperado');
      const cleanArtwork: ImportedArtwork = {
        ...docOriginal.layout.artwork,
        priceParts: docOriginal.layout.artwork.priceParts.map(p => ({ ...p, adjustments: undefined })),
        templateParts: (docOriginal.layout.artwork.templateParts ?? []).map(p => ({
          ...p,
          adjustments: undefined,
        })),
        boxParts: [],
      };
      const docLimpo: Cartaz = {
        ...docOriginal,
        product: { ...docOriginal.product, validityText: '30/12' },
        layout: { ...docOriginal.layout, artwork: cleanArtwork },
      };
      const docScantech = await switchPosterModel(docLimpo, 'scantech');
      assert.equal(docScantech.product.hasBoxPrice, true);
      assert.equal(docScantech.product.boxPriceCents, 10740);
      if (docScantech.layout.template !== 'imported-psd') throw new Error('documento PSD esperado');
      const artwork = docScantech.layout.artwork;
      assert.equal(artworkHasValidityPart(artwork), false);

      const texts = {
        category: 'ACHOCOLATADO EM PÓ',
        name: '3 CORAÇÕES',
        complement: 'LATA',
        unit: '350G',
        hasBoxPrice: true,
        boxPrice: '107,40',
        boxQuantity: 12,
        boxUnitLabel: 'UND.',
        boxPackageType: 'caixa' as const,
      };
      const renderPreview = async (validityText: string) => {
        const preview = createCanvas(1179, 1770) as any;
        await drawImported(preview, artwork, '8,95', 1179, 1770, validityText, texts);
        return preview;
      };
      const preview = await renderPreview('30/12');
      const previewSemValidade = await renderPreview('');

      const divPreview = dividerTopRow(preview, 100, 1080, 1250, 1420);
      assert.ok(Math.abs(divPreview - DIVIDER_Y) <= 8, `prévia: divisória G2 (veio ${divPreview})`);
      // O "8" NÃO encosta na divisória (no mockup G2 sem a geometria
      // final ele invadia ~11px; aqui a folga tem que ser > 0).
      const priceBottom = lastInkRowIn(preview, 100, 560, 700, DIVIDER_Y);
      assert.ok(
        priceBottom > 0 && DIVIDER_Y - priceBottom > 0,
        `prévia: folga preço×divisória > 0 (base=${priceBottom}, folga=${DIVIDER_Y - priceBottom})`
      );
      const boxWhole = regionInkBox(preview, { x0: 430, y0: 1330, x1: 1130, y1: 1660 });
      assert.ok(boxWhole && boxWhole.count > 500, 'prévia: inteiro da caixa (107) deve existir');
      assert.ok(boxWhole!.bottom <= 1630, `prévia: faixa termina em ≈1617 (veio ${boxWhole!.bottom})`);
      const lineBox = diffInkBox(preview, previewSemValidade, 1500);
      assert.ok(lineBox, 'prévia: a linha dinâmica deve aparecer com a data');
      assert.ok(lineBox!.top >= 1670, `prévia: linha no pé (topo=${lineBox!.top})`);

      const { composite: exported, psd: exportedPsd } = await exportCase({
        sourceBuffer: readArrayBuffer(ACHO_PSD_PATH),
        outputName: 'scantech-caixa-achocolatado.psd',
        category: 'ACHOCOLATADO EM PÓ',
        title: '3 CORAÇÕES',
        complement: 'LATA',
        packaging: '350G',
        whole: '8',
        fraction: '95',
        validityText: '30/12',
        boxWhole: '107',
        boxFraction: '40',
        artwork,
      });
      const divExported = exportedDividerTop(exportedPsd);
      assert.ok(Math.abs(divExported - DIVIDER_Y) <= 8, `PSD: divisória G2 (veio ${divExported.toFixed(1)})`);
      assert.ok(Math.abs(divExported - divPreview) <= 6, 'paridade prévia × PSD: divisória');
      const boxWholePsd = regionInkBox(exported, { x0: 430, y0: 1330, x1: 1130, y1: 1660 });
      assert.ok(boxWholePsd && boxWholePsd.count > 500, 'PSD: inteiro da caixa (107) deve existir');
      assert.ok(boxWholePsd!.bottom <= 1630, `PSD: faixa termina em ≈1617 (veio ${boxWholePsd!.bottom})`);
      const priceBottomPsd = lastInkRowIn(exported, 100, 560, 700, DIVIDER_Y);
      assert.ok(
        priceBottomPsd > 0 && DIVIDER_Y - priceBottomPsd > 0,
        `PSD: folga preço×divisória > 0 (base=${priceBottomPsd}, folga=${DIVIDER_Y - priceBottomPsd})`
      );
      console.log(
        `[PS5c] divisória prévia=${divPreview} psd=${divExported} preço-base prévia=${priceBottom} (folga ${DIVIDER_Y - priceBottom}) psd=${priceBottomPsd} (folga ${DIVIDER_Y - priceBottomPsd}) ` +
          `caixa prévia=${JSON.stringify(boxWhole)} psd=${JSON.stringify(boxWholePsd)} linha=${JSON.stringify(lineBox)}`
      );
    });
  }
);

test('PS5d. Controles: sem caixa não há faixa G2; com caixa e validade vazia não há linha', async () => {
  await withNapiImage(async () => {
    const artwork = await getOfficialArtwork('scantech');

    // Caixa DESLIGADA: nenhuma barra sólida na janela da divisória G2.
    const semCaixa = createCanvas(1178, 1770) as any;
    await drawImported(semCaixa, artwork, '2,79', 1178, 1770, '01/03', {
      category: 'CERVEJA',
      name: 'AMSTEL',
      complement: 'LAGER',
      unit: '269ML',
      hasBoxPrice: false,
    });
    const divOff = dividerTopRow(semCaixa, 100, 1080, 1250, 1420);
    assert.equal(divOff, -1, `sem caixa não pode existir divisória (veio linha ${divOff})`);

    // Caixa LIGADA + validade VAZIA (arte sem camada de validade):
    // faixa presente, linha de validade ausente no pé.
    const amstel = await buildAmstelArtwork();
    const renderVazia = async () => {
      const preview = createCanvas(1178, 1770) as any;
      await drawImported(preview, amstel, '2,79', 1178, 1770, '', {
        category: 'CERVEJA',
        name: 'AMSTEL',
        complement: 'LAGER',
        unit: '269ML',
        ...BOX_TEXTS,
      });
      return preview;
    };
    const vazia = await renderVazia();
    const divOn = dividerTopRow(vazia, 100, 1080, 1250, 1420);
    assert.ok(Math.abs(divOn - DIVIDER_Y) <= 8, `com caixa a divisória G2 existe (veio ${divOn})`);
    const footInk = darkFraction(vazia, 120, 1640, 1060, 1768);
    assert.ok(
      footInk < 0.01,
      `validade vazia: nenhuma linha no pé (tinta=${(footInk * 100).toFixed(2)}%)`
    );
    console.log(`[PS5d] sem-caixa divisória=${divOff} com-caixa divisória=${divOn} pé-vazio=${(footInk * 100).toFixed(2)}%`);
  });
});
