// Pixels do modelo Scantech no editor (profundidade A, 2026-12-21):
// espelho prévia x PSD exportado sobre o template oficial
// public/templates/modelo_scantech.psd (arte doadora Skol 269ML).
//   PS1) sem validade no documento: a faixa da camada de validade fica SEM
//        tinta na prévia e no composite do PSD exportado (no composite da
//        FONTE ela tem tinta — controle), e o grupo do preço/textos ocupa a
//        mesma caixa de tinta na prévia e no PSD (tolerância de 4 px);
//   PS2) com validade no documento: a linha solta aparece na prévia e no
//        PSD exportado, na mesma faixa.
// Roda na suíte de pixels (npm run test:pixels), com canvas/fontes reais.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCanvas } from '@napi-rs/canvas';
import { readPsd, type Psd } from 'ag-psd';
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
import type { Cartaz, ImportedArtwork } from '../src/features/cartazes/types';

const TEMPLATE_PATH = join(process.cwd(), 'public', 'templates', 'modelo_scantech.psd');
const ACHO_PATH = join(
  process.cwd(),
  '..',
  'user',
  'files',
  'achocolatado_em_p__3_cora__es_LATA_350g.psd'
);
// Faixa da camada de validade do template (bounds 179,1599 - 962,1695).
const VAL_BAND = { x0: 190, y0: 1605, x1: 950, y1: 1690 };
// Região do inteiro do preço (bounds da camada 100,840 - 529,1572).
const WHOLE_REGION = { x0: 60, y0: 800, x1: 560, y1: 1600 };

function readArrayBuffer(path: string): ArrayBuffer {
  const raw = readFileSync(path);
  return raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
}

function darkFraction(canvas: any, x0: number, y0: number, x1: number, y1: number): number {
  const img = canvas.getContext('2d').getImageData(x0, y0, x1 - x0, y1 - y0);
  let dark = 0;
  for (let i = 0; i < img.data.length; i += 4) {
    if (img.data[i] < 60 && img.data[i + 1] < 60 && img.data[i + 2] < 60) dark++;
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
      if (img.data[(y * img.width + x) * 4 + 3] > 32) {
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

/** Caixa de tinta dos pixels escuros que existem em `a` e NÃO em `b` (a linha nova, isolada). */
function diffInkBox(
  a: any,
  b: any,
  y0: number
): { left: number; top: number; right: number; bottom: number; count: number } | null {
  const w = a.width, h = a.height;
  const ia = a.getContext('2d').getImageData(0, y0, w, h - y0);
  const ib = b.getContext('2d').getImageData(0, y0, w, h - y0);
  const isDark = (d: Uint8ClampedArray, i: number) => d[i] < 60 && d[i + 1] < 60 && d[i + 2] < 60;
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

/** Última linha com tinta escura na faixa vertical [x0,x1), a partir de y0. */
function lastDarkRow(canvas: any, x0: number, x1: number, y0: number): number {
  const w = canvas.width, h = canvas.height;
  const img = canvas.getContext('2d').getImageData(0, y0, w, h - y0);
  let last = -1;
  for (let y = 0; y < img.height; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * w + x) * 4;
      if (img.data[i] < 60 && img.data[i + 1] < 60 && img.data[i + 2] < 60) { last = y0 + y; break; }
    }
  }
  return last;
}

async function exportScantech(artwork: ImportedArtwork, validityText: string): Promise<any> {
  const part = (roles: ImportedArtwork['priceParts'], role: string) =>
    roles.find(p => p.role === role)?.layerId;
  const res = await exportDerivedPsdDirect({
    sourcePsdBuffer: readArrayBuffer(TEMPLATE_PATH),
    outputPsdPath: 'scantech-modelo-pixels.psd',
    allowSamePath: true,
    category: 'CERVEJA',
    title: 'SKOL',
    complement: 'PILSEN',
    packaging: '269ML',
    whole: '2',
    fraction: '99',
    validityText,
    hasBoxPrice: false,
    posterModel: 'scantech',
    layerAdjustments: extractLayerAdjustmentsForExport(artwork, false),
    artworkBounds: extractArtworkPartBounds(artwork),
    artworkTransforms: extractArtworkPartTransforms(artwork),
    artworkOriginalTexts: extractArtworkOriginalTexts(artwork),
    roles: {
      wholeLayerId: part(artwork.priceParts, 'whole'),
      fractionLayerId: part(artwork.priceParts, 'fraction'),
      decimalLayerId: part(artwork.priceParts, 'decimal'),
      fractionRuleLayerId: part(artwork.priceParts, 'fractionRule'),
      categoryLayerId: part(artwork.templateParts ?? [], 'category'),
      titleLayerId: part(artwork.templateParts ?? [], 'title'),
      complementLayerId: part(artwork.templateParts ?? [], 'complement'),
      packagingLayerId: part(artwork.templateParts ?? [], 'packaging'),
      validityLayerId: part(artwork.priceParts, 'validity'),
    },
  });
  assert.equal(res.ok, true, res.ok ? '' : res.error);
  const psd = readPsd(Buffer.from(res.bytes!), {
    useImageData: true,
    throwForMissingFeatures: false,
  }) as Psd;
  const composite = buildCompositeCanvasFromLayers(psd) as any;
  assert.ok(composite, 'composite do PSD exportado deve ser reconstruído');
  return composite;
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

test('PS1. Scantech (template oficial): sem validade, faixa limpa na prévia e no PSD; preço espelhado', async () => {
  await withNapiImage(async () => {
    const artwork = await getOfficialArtwork('scantech');
    assert.equal(artwork.canvas.width, 1178);
    assert.equal(artwork.canvas.height, 1770);

    // Controle: o composite da FONTE (template) tem a linha de validade.
    const sourcePsd = readPsd(readArrayBuffer(TEMPLATE_PATH), {
      useImageData: true,
      throwForMissingFeatures: false,
    }) as Psd;
    const sourceComposite = buildCompositeCanvasFromLayers(sourcePsd) as any;
    const sourceBand = darkFraction(sourceComposite, VAL_BAND.x0, VAL_BAND.y0, VAL_BAND.x1, VAL_BAND.y1);
    assert.ok(sourceBand > 0.02, `controle: a fonte TEM a linha de validade (escuros=${(sourceBand * 100).toFixed(1)}%)`);

    // Prévia do editor com o documento sem validade.
    const preview = createCanvas(1178, 1770) as any;
    await drawImported(preview, artwork, '2,99', 1178, 1770, '', {
      category: 'CERVEJA',
      name: 'SKOL',
      complement: 'PILSEN',
      unit: '269ML',
    });
    const previewBand = darkFraction(preview, VAL_BAND.x0, VAL_BAND.y0, VAL_BAND.x1, VAL_BAND.y1);
    assert.ok(
      previewBand < 0.005,
      `prévia sem validade não pode mostrar a data do template (escuros=${(previewBand * 100).toFixed(2)}%)`
    );

    // PSD exportado do mesmo documento.
    const exported = await exportScantech(artwork, '');
    const exportedBand = darkFraction(exported, VAL_BAND.x0, VAL_BAND.y0, VAL_BAND.x1, VAL_BAND.y1);
    assert.ok(
      exportedBand < 0.005,
      `PSD exportado sem validade não pode mostrar a data do template (escuros=${(exportedBand * 100).toFixed(2)}%)`
    );

    // Espelho prévia x PSD: caixa de tinta do inteiro do preço.
    const previewWhole = regionInkBox(preview, WHOLE_REGION);
    const exportedWhole = regionInkBox(exported, WHOLE_REGION);
    assert.ok(previewWhole && previewWhole.count > 1000, 'prévia deve ter o inteiro do preço');
    assert.ok(exportedWhole && exportedWhole.count > 1000, 'PSD deve ter o inteiro do preço');
    for (const edge of ['left', 'top', 'right', 'bottom'] as const) {
      const delta = Math.abs(previewWhole![edge] - exportedWhole![edge]);
      assert.ok(
        delta <= 4,
        `espelho prévia x PSD: borda ${edge} do inteiro difere ${delta}px (prévia=${JSON.stringify(previewWhole)} psd=${JSON.stringify(exportedWhole)})`
      );
    }
    console.log(
      `[PS1] faixa fonte=${(sourceBand * 100).toFixed(1)}% prévia=${(previewBand * 100).toFixed(2)}% psd=${(exportedBand * 100).toFixed(2)}% ` +
        `inteiro prévia=${JSON.stringify(previewWhole)} psd=${JSON.stringify(exportedWhole)}`
    );
  });
});

test('PS2. Scantech (template oficial): com validade do documento, a linha solta aparece na prévia e no PSD', async () => {
  await withNapiImage(async () => {
    const artwork = await getOfficialArtwork('scantech');
    const validityText = 'OFERTA VÁLIDA ATÉ 31/12';

    const preview = createCanvas(1178, 1770) as any;
    await drawImported(preview, artwork, '2,99', 1178, 1770, validityText, {
      category: 'CERVEJA',
      name: 'SKOL',
      complement: 'PILSEN',
      unit: '269ML',
    });
    const previewBand = darkFraction(preview, VAL_BAND.x0, VAL_BAND.y0, VAL_BAND.x1, VAL_BAND.y1);
    assert.ok(
      previewBand > 0.02,
      `prévia com validade deve mostrar a linha (escuros=${(previewBand * 100).toFixed(1)}%)`
    );

    const exported = await exportScantech(artwork, validityText);
    const exportedBand = darkFraction(exported, VAL_BAND.x0, VAL_BAND.y0, VAL_BAND.x1, VAL_BAND.y1);
    assert.ok(
      exportedBand > 0.02,
      `PSD com validade deve mostrar a linha (escuros=${(exportedBand * 100).toFixed(1)}%)`
    );
    console.log(`[PS2] faixa prévia=${(previewBand * 100).toFixed(1)}% psd=${(exportedBand * 100).toFixed(1)}%`);
  });
});

test('PS3. Scantech (template oficial): data sozinha no documento rende a linha completa, igual ao texto inteiro', async () => {
  await withNapiImage(async () => {
    const artwork = await getOfficialArtwork('scantech');
    // Caso do Lucas (2026-12-22): o documento guarda só a data ('02/12',
    // vinda do campo do modelo Vencimento). Antes da correção a prévia
    // desenhava só a data solta, pequena — a linha "OFERTA VÁLIDA ATÉ"
    // não aparecia. Com a composição, data sozinha e linha completa
    // precisam rasterizar a MESMA linha, na prévia e no PSD exportado.
    const band = { x0: 100, y0: 1560, x1: 1080, y1: 1740 };

    const renderPreview = async (validityText: string) => {
      const preview = createCanvas(1178, 1770) as any;
      await drawImported(preview, artwork, '2,99', 1178, 1770, validityText, {
        category: 'CERVEJA',
        name: 'SKOL',
        complement: 'PILSEN',
        unit: '269ML',
      });
      return preview;
    };

    const fromDate = await renderPreview('02/12');
    const fromFull = await renderPreview('OFERTA VÁLIDA ATÉ 02/12');
    const dateBand = darkFraction(fromDate, VAL_BAND.x0, VAL_BAND.y0, VAL_BAND.x1, VAL_BAND.y1);
    const fullBand = darkFraction(fromFull, VAL_BAND.x0, VAL_BAND.y0, VAL_BAND.x1, VAL_BAND.y1);
    assert.ok(dateBand > 0.02, `prévia com a data deve mostrar a linha (escuros=${(dateBand * 100).toFixed(1)}%)`);
    assert.ok(
      Math.abs(dateBand - fullBand) < 0.01,
      `data sozinha x linha completa: tinta na faixa deve ser a mesma (data=${(dateBand * 100).toFixed(2)}% cheia=${(fullBand * 100).toFixed(2)}%)`
    );
    const dateBox = regionInkBox(fromDate, band);
    const fullBox = regionInkBox(fromFull, band);
    assert.ok(dateBox && fullBox, 'as duas prévias devem ter tinta na faixa da validade');
    for (const edge of ['left', 'top', 'right', 'bottom'] as const) {
      const delta = Math.abs(dateBox![edge] - fullBox![edge]);
      assert.ok(delta <= 6, `caixa de tinta da linha: borda ${edge} difere ${delta}px (data=${JSON.stringify(dateBox)} cheia=${JSON.stringify(fullBox)})`);
    }

    const exported = await exportScantech(artwork, '02/12');
    const exportedBand = darkFraction(exported, VAL_BAND.x0, VAL_BAND.y0, VAL_BAND.x1, VAL_BAND.y1);
    assert.ok(
      exportedBand > 0.02,
      `PSD exportado com a data deve mostrar a linha completa (escuros=${(exportedBand * 100).toFixed(1)}%)`
    );
    console.log(
      `[PS3] faixa data=${(dateBand * 100).toFixed(2)}% cheia=${(fullBand * 100).toFixed(2)}% psd-data=${(exportedBand * 100).toFixed(2)}% caixa=${JSON.stringify(dateBox)}`
    );
  });
});

async function exportImportedScantech(artwork: ImportedArtwork, validityText: string): Promise<any> {
  const part = (roles: ImportedArtwork['priceParts'], role: string) =>
    roles.find(p => p.role === role)?.layerId;
  const res = await exportDerivedPsdDirect({
    sourcePsdBuffer: readArrayBuffer(ACHO_PATH),
    outputPsdPath: 'scantech-importado-pixels.psd',
    allowSamePath: true,
    category: 'ACHOCOLATADO EM PÓ',
    title: '3 CORAÇÕES',
    complement: 'LATA',
    packaging: '350G',
    whole: '8',
    fraction: '95',
    validityText,
    hasBoxPrice: false,
    posterModel: 'scantech',
    layerAdjustments: extractLayerAdjustmentsForExport(artwork, false),
    artworkBounds: extractArtworkPartBounds(artwork),
    artworkTransforms: extractArtworkPartTransforms(artwork),
    artworkOriginalTexts: extractArtworkOriginalTexts(artwork),
    roles: {
      wholeLayerId: part(artwork.priceParts, 'whole'),
      fractionLayerId: part(artwork.priceParts, 'fraction'),
      decimalLayerId: part(artwork.priceParts, 'decimal'),
      fractionRuleLayerId: part(artwork.priceParts, 'fractionRule'),
      categoryLayerId: part(artwork.templateParts ?? [], 'category'),
      titleLayerId: part(artwork.templateParts ?? [], 'title'),
      complementLayerId: part(artwork.templateParts ?? [], 'complement'),
      packagingLayerId: part(artwork.templateParts ?? [], 'packaging'),
      validityLayerId: part(artwork.priceParts, 'validity'),
    },
  });
  assert.equal(res.ok, true, res.ok ? '' : res.error);
  const psd = readPsd(Buffer.from(res.bytes!), {
    useImageData: true,
    throwForMissingFeatures: false,
  }) as Psd;
  const composite = buildCompositeCanvasFromLayers(psd) as any;
  assert.ok(composite, 'composite do PSD exportado deve ser reconstruído');
  return composite;
}

test(
  'PS4. Scantech (PSD importado sem camada de validade): a linha nasce na prévia e no PSD só com a data preenchida',
  { skip: !existsSync(ACHO_PATH) },
  async () => {
    await withNapiImage(async () => {
      // O caso real do Lucas (2026-12-22): PSD importado do Achocolatado
      // (1179×1770, sem parte `validity`) trocado pra Scantech. A troca
      // preserva a arte; a linha do rodapé é dinâmica na prévia e camada
      // nova no PSD. A asserção é por DIFERENÇA de tinta na faixa do
      // rodapé (com data − sem data): os dois renders são idênticos fora
      // a linha, então a diferença a isola de outras tintas da faixa
      // (ex.: a base do "350G").
      const analysis = await analyzePsd(
        readArrayBuffer(ACHO_PATH),
        'achocolatado_em_p__3_cora__es_LATA_350g.psd',
        ACHO_PATH
      );
      const imported = buildArtwork(analysis, analysis.suggested, analysis.templateSuggested);
      assert.equal(artworkHasValidityPart(imported), false);

      const base = await createOfficialDocument('oferta', {
        name: '3 CORAÇÕES',
        complement: 'LATA',
        category: 'ACHOCOLATADO EM PÓ',
        unit: '350G',
        priceCents: 895,
      });
      const docImportado: Cartaz = {
        ...base,
        product: { ...base.product, posterModel: 'oferta', validityText: '' },
        layout: { template: 'imported-psd', paper: 'A5', orientation: 'portrait', artwork: imported },
      };
      const docScantech = await switchPosterModel(docImportado, 'scantech');
      if (docScantech.layout.template !== 'imported-psd') throw new Error('documento PSD esperado');
      const artwork = docScantech.layout.artwork;
      assert.equal(artwork.posterModel, 'scantech');
      assert.equal(artworkHasValidityPart(artwork), false);
      assert.equal(artwork.canvas.width, 1179);
      assert.equal(artwork.canvas.height, 1770);

      // Faixa do rodapé DEPOIS do ajuste fino de 2026-12-22: a linha
      // dinâmica desceu pro pé extremo do cartaz (faixa y 1682–1754 no
      // canvas 1178×1770, altura 72px; antes 1599–1695/96px, colada na
      // unidade). A faixa medida envolve a nova posição com margem.
      const BAND = { x0: 120, y0: 1640, x1: 1060, y1: 1768 };
      const bandInk = (canvas: any) => darkFraction(canvas, BAND.x0, BAND.y0, BAND.x1, BAND.y1);

      const renderPreview = async (validityText: string) => {
        const preview = createCanvas(1179, 1770) as any;
        await drawImported(preview, artwork, '8,95', 1179, 1770, validityText, {
          category: 'ACHOCOLATADO EM PÓ',
          name: '3 CORAÇÕES',
          complement: 'LATA',
          unit: '350G',
        });
        return preview;
      };

      const previewWith = await renderPreview('30/12');
      const previewWithout = await renderPreview('');
      const previewDelta = bandInk(previewWith) - bandInk(previewWithout);
      assert.ok(
        previewDelta > 0.01,
        `prévia: a linha deve acrescentar tinta na faixa do rodapé (delta=${(previewDelta * 100).toFixed(2)}%)`
      );

      // Posição da linha (caixa da tinta que só existe COM a data):
      // desceu pro pé (topo ≥1670 — na geometria antiga era ≈1606) e
      // termina no pé do cartaz, sem vazar do canvas; e fica ABAIXO da
      // base da unidade "350G" (zona x≥626), que no render sem validade
      // termina em ≈1601 — folga visível, sem encostar.
      const lineBox = diffInkBox(previewWith, previewWithout, 1500);
      assert.ok(lineBox, 'prévia: a linha deve existir como tinta nova no rodapé');
      assert.ok(
        lineBox!.top >= 1670,
        `prévia: a linha deve nascer no pé do cartaz (topo=${lineBox!.top}; geometria antiga ≈1606)`
      );
      assert.ok(
        lineBox!.bottom >= 1735 && lineBox!.bottom <= 1762,
        `prévia: a linha deve terminar no pé, dentro do canvas (base=${lineBox!.bottom})`
      );
      const unitBottom = lastDarkRow(previewWithout, 626, 1179, 1500);
      assert.ok(
        unitBottom > 0 && unitBottom < lineBox!.top,
        `prévia: a base da unidade (${unitBottom}) deve ficar ACIMA do topo da linha (${lineBox!.top}), sem encostar`
      );

      const exportedWith = await exportImportedScantech(artwork, '30/12');
      const exportedWithout = await exportImportedScantech(artwork, '');
      const exportedDelta = bandInk(exportedWith) - bandInk(exportedWithout);
      assert.ok(
        exportedDelta > 0.01,
        `PSD exportado: a camada nova deve acrescentar tinta na faixa do rodapé (delta=${(exportedDelta * 100).toFixed(2)}%)`
      );
      // Paridade de posição prévia x PSD: a camada criada cai na mesma
      // faixa da linha da prévia (tolerância de 6px, como no PS3).
      const exportedLineBox = diffInkBox(exportedWith, exportedWithout, 1500);
      assert.ok(exportedLineBox, 'PSD: a camada nova deve existir como tinta nova no rodapé');
      for (const edge of ['top', 'bottom'] as const) {
        const delta = Math.abs(exportedLineBox![edge] - lineBox![edge]);
        assert.ok(
          delta <= 6,
          `paridade prévia x PSD: borda ${edge} da linha difere ${delta}px (prévia=${JSON.stringify(lineBox)} psd=${JSON.stringify(exportedLineBox)})`
        );
      }
      console.log(
        `[PS4] faixa prévia com=${(bandInk(previewWith) * 100).toFixed(2)}% sem=${(bandInk(previewWithout) * 100).toFixed(2)}% ` +
          `psd com=${(bandInk(exportedWith) * 100).toFixed(2)}% sem=${(bandInk(exportedWithout) * 100).toFixed(2)}% ` +
          `linha prévia=${JSON.stringify(lineBox)} psd=${JSON.stringify(exportedLineBox)} unidade-base=${unitBottom}`
      );
    });
  }
);
