import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readPsd } from 'ag-psd';
import { createDocument } from '../src/features/cartazes/serialization';
import {
  applyBoxQuantityToProduct,
  applyManualBoxPriceToProduct,
  applyToggleBoxPriceToProduct,
  applyUnitPriceToProduct,
  calculateBoxPriceCents,
  effectiveHasBoxPrice,
  isBoxPriceSuppressedForDocument,
  isBoxPriceSuppressedForPaper,
  productWithEffectiveBoxPrice,
  recalculateBoxPriceForProduct,
  resolveEffectiveBoxPriceCents,
} from '../src/features/cartazes/boxPrice';
import { formatCentsBr, posterFromDocument } from '../src/features/cartazes/presentation';
import { applyProductFieldChange } from '../src/hooks/useCartaz';
import { buildScheduledDocument, buildScheduledPoster } from '../src/features/ofertas/service';
import { buildDynamicBoxParts } from '../src/components/editor/importedRenderer';
import {
  exportDerivedPsdDirect,
  extractArtworkOriginalTexts,
  extractArtworkPartBounds,
  extractArtworkPartTransforms,
  extractLayerAdjustmentsForExport,
} from '../src/features/scantech/directExport';
import { analyzePsd, buildArtwork } from '../src/features/psd/importer';
import type { Cartaz, ImportedArtwork } from '../src/features/cartazes/types';

function makeBoxDoc(overrides?: Partial<Cartaz['product']>): Cartaz {
  const doc = createDocument();
  doc.product = {
    ...doc.product,
    name: 'CERVEJA AMSTEL',
    complement: 'LATA 269ML',
    unit: 'UN',
    priceCents: 539,
    hasBoxPrice: true,
    boxQuantity: 12,
    boxUnitLabel: 'UND.',
    boxPriceCents: 6468,
    ...overrides,
  };
  return doc;
}

function makeMockArtwork(withNativeBox: boolean): ImportedArtwork {
  const pixel =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  return {
    kind: 'imported-psd',
    compatibility: 'ready',
    source: { fileName: 'caixa.psd', sha256: 'a'.repeat(64) },
    canvas: { width: 886, height: 1240, resolutionPpi: 150, fit: 'contain' },
    staticBackground: pixel,
    originalPreview: pixel,
    priceParts: [
      { role: 'whole', layerId: '0/0', bounds: { left: 100, top: 500, right: 400, bottom: 750 }, color: '#c74624', fontSize: 180, originalText: '5' },
      { role: 'fraction', layerId: '0/1', bounds: { left: 410, top: 500, right: 620, bottom: 650 }, color: '#c74624', fontSize: 110, originalText: '39' },
    ],
    ...(withNativeBox
      ? {
          boxParts: [
            { role: 'boxLabel', layerId: '1/0', bounds: { left: 100, top: 900, right: 320, bottom: 950 }, color: '#242343', originalText: 'CAIXA COM' },
            { role: 'boxQuantity', layerId: '1/1', bounds: { left: 100, top: 960, right: 320, bottom: 1020 }, color: '#242343', originalText: '12 UND.' },
            { role: 'boxWhole', layerId: '1/2', bounds: { left: 360, top: 900, right: 560, bottom: 1080 }, color: '#c74624', originalText: '64' },
            { role: 'boxFraction', layerId: '1/3', bounds: { left: 570, top: 900, right: 700, bottom: 1000 }, color: '#c74624', originalText: '68' },
          ],
        }
      : {}),
    layers: [],
    warnings: [],
    posterModel: 'caixa',
  };
}

test('boxPrice: editar preço unitário recalcula automaticamente preço da caixa (inclusive em documento legado)', () => {
  const legacyDoc = makeBoxDoc({ boxPriceManual: undefined });
  const r1 = applyProductFieldChange(legacyDoc, '5,39', 'price', '4,99');

  assert.equal(r1.document.product.priceCents, 499);
  assert.equal(r1.document.product.boxPriceCents, 5988);
  assert.equal(r1.document.product.boxPriceManual, false);

  const poster = posterFromDocument(r1.document);
  assert.equal(poster.price, '4,99');
  assert.equal(poster.boxPrice, '59,88');

  // Alterar quantidade também recalcula automaticamente
  const r2 = applyProductFieldChange(r1.document, '4,99', 'boxQuantity', 6);
  assert.equal(r2.document.product.boxQuantity, 6);
  assert.equal(r2.document.product.boxPriceCents, 2994);
  assert.equal(posterFromDocument(r2.document).boxPrice, '29,94');
});

test('boxPrice: preço de caixa manual é preservado até o operador clicar em Calcular', () => {
  const doc = makeBoxDoc({ boxPriceManual: false });

  // Operador define preço promocional manual de R$ 60,00 para a caixa
  const manual = applyProductFieldChange(doc, '5,39', 'boxPriceCents', 6000);
  assert.equal(manual.document.product.boxPriceCents, 6000);
  assert.equal(manual.document.product.boxPriceManual, true);

  // Ao alterar preço unitário ou quantidade, o preço manual permanece travado em R$ 60,00
  const afterUnit = applyProductFieldChange(manual.document, '5,39', 'price', '5,19');
  assert.equal(afterUnit.document.product.priceCents, 519);
  assert.equal(afterUnit.document.product.boxPriceCents, 6000);
  assert.equal(afterUnit.document.product.boxPriceManual, true);
  assert.equal(posterFromDocument(afterUnit.document).boxPrice, '60,00');

  const afterQty = applyProductFieldChange(afterUnit.document, '5,19', 'boxQuantity', 10);
  assert.equal(afterQty.document.product.boxPriceCents, 6000);
  assert.equal(afterQty.document.product.boxPriceManual, true);

  // Botão "Calcular" destrava modo manual e retoma cálculo automático
  const recalculated = {
    ...afterQty.document,
    product: recalculateBoxPriceForProduct(afterQty.document.product),
  };
  assert.equal(recalculated.product.boxPriceCents, 5190);
  assert.equal(recalculated.product.boxPriceManual, false);

  // Próxima mudança de preço unitário volta a recalcular automaticamente
  const afterNextUnit = applyProductFieldChange(recalculated, '5,19', 'price', '4,50');
  assert.equal(afterNextUnit.document.product.boxPriceCents, 4500);
  assert.equal(afterNextUnit.document.product.boxPriceManual, false);
});

test('boxPrice: Pastas de Ofertas recalcula caixa automaticamente na projeção e preserva modo manual', () => {
  const autoLibraryDoc = makeBoxDoc({ priceCents: 539, boxQuantity: 12, boxPriceCents: 6468 });
  const scheduled = buildScheduledDocument(autoLibraryDoc, 449, '10/12');
  const scheduledPoster = buildScheduledPoster(autoLibraryDoc, 449, '10/12');

  assert.equal(scheduled.product.priceCents, 449);
  assert.equal(scheduled.product.boxPriceCents, 5388);
  assert.equal(scheduledPoster.price, '4,49');
  assert.equal(scheduledPoster.boxPrice, '53,88');
  // Documento da biblioteca não sofre mutação
  assert.equal(autoLibraryDoc.product.priceCents, 539);
  assert.equal(autoLibraryDoc.product.boxPriceCents, 6468);

  // Cartaz com preço de caixa explicitamente manual preserva o valor manual
  const manualLibraryDoc = makeBoxDoc({ priceCents: 539, boxQuantity: 12, boxPriceCents: 5500, boxPriceManual: true });
  const manualScheduledPoster = buildScheduledPoster(manualLibraryDoc, 449);
  assert.equal(manualScheduledPoster.price, '4,49');
  assert.equal(manualScheduledPoster.boxPrice, '55,00');
});

test('boxPrice: integração com camadas nativas e virtuais na prévia e no priceOverride', () => {
  const docVirtual = makeBoxDoc({ priceCents: 539, boxQuantity: 12, boxPriceCents: 6468 });
  docVirtual.layout = { template: 'imported-psd', paper: 'A5', orientation: 'portrait', artwork: makeMockArtwork(false) };

  const posterOverride = posterFromDocument(docVirtual, '4,99');
  assert.equal(posterOverride.boxPrice, '59,88');

  const virtualParts = buildDynamicBoxParts(docVirtual.layout.artwork, {
    hasBoxPrice: true,
    boxPrice: posterOverride.boxPrice,
    boxQuantity: posterOverride.boxQuantity,
    boxUnitLabel: posterOverride.boxUnitLabel,
  });
  const wholePart = virtualParts.find(p => p.role === 'boxWhole');
  const fracPart = virtualParts.find(p => p.role === 'boxFraction');
  assert.ok(wholePart, 'deve gerar camada virtual boxWhole');
  assert.ok(fracPart, 'deve gerar camada virtual boxFraction');

  // Camadas nativas: preserva valor original do PSD antes da edição e recalcula ao alterar preço
  const docNative = makeBoxDoc({ priceCents: 539, boxQuantity: 12, boxPriceCents: 6000, boxPriceManual: undefined });
  docNative.layout = { template: 'imported-psd', paper: 'A5', orientation: 'portrait', artwork: makeMockArtwork(true) };
  assert.equal(posterFromDocument(docNative).boxPrice, '60,00');
  const editedNative = applyProductFieldChange(docNative, '5,39', 'price', '4,99').document;
  assert.equal(posterFromDocument(editedNative).boxPrice, '59,88');
});

test('boxPrice: utilitários puros (toggle, limites e resolução)', () => {
  const base = createDocument().product;
  base.priceCents = 350;
  const enabled = applyToggleBoxPriceToProduct(base, true);
  assert.equal(enabled.hasBoxPrice, true);
  assert.equal(enabled.boxQuantity, 12);
  assert.equal(enabled.boxPriceCents, 4200);
  assert.equal(enabled.boxPriceManual, false);

  const manual = applyManualBoxPriceToProduct(enabled, 3990);
  assert.equal(manual.boxPriceManual, true);
  const disabled = applyToggleBoxPriceToProduct(manual, false);
  assert.equal(disabled.hasBoxPrice, false);
  assert.equal(resolveEffectiveBoxPriceCents(disabled), undefined);

  const reenabled = applyToggleBoxPriceToProduct(disabled, true);
  assert.equal(reenabled.boxPriceCents, 3990);
  assert.equal(reenabled.boxPriceManual, true);

  assert.equal(calculateBoxPriceCents(269, 12), 3228);
  assert.equal(applyUnitPriceToProduct(enabled, 400).boxPriceCents, 4800);
  assert.equal(applyBoxQuantityToProduct(enabled, 6).boxPriceCents, 2100);
});

test('boxPrice: exportação PSD oficial (modelo_caixa.psd) grava novo preço de caixa recalculado sem alterar dimensões', async () => {
  const templatePath = join(process.cwd(), 'public', 'templates', 'modelo_caixa.psd');
  assert.ok(existsSync(templatePath), 'public/templates/modelo_caixa.psd deve existir');
  const rawBuf = readFileSync(templatePath);
  const arrayBuf = rawBuf.buffer.slice(rawBuf.byteOffset, rawBuf.byteOffset + rawBuf.byteLength);

  const analysis = await analyzePsd(arrayBuf, 'modelo_caixa.psd', null);
  const artwork = buildArtwork(analysis, analysis.suggested, analysis.templateSuggested);
  const doc = makeBoxDoc({ priceCents: 269, boxQuantity: 12, boxPriceCents: 3228, boxPriceManual: false });
  doc.layout = { template: 'imported-psd', paper: 'A5', orientation: 'portrait', artwork };

  const edited = applyProductFieldChange(doc, '2,69', 'price', '4,99').document;
  const effBox = resolveEffectiveBoxPriceCents(edited.product)!;
  assert.equal(effBox, 5988);
  const [boxWhole, boxFraction] = formatCentsBr(effBox).split(',');

  const exp = await exportDerivedPsdDirect({
    sourcePsdBuffer: arrayBuf,
    outputPsdPath: 'caixa-recalculada.psd',
    allowSamePath: true,
    title: edited.product.name,
    complement: edited.product.complement,
    packaging: edited.product.unit,
    whole: '4',
    fraction: '99',
    hasBoxPrice: true,
    boxQuantity: 12,
    boxUnitLabel: 'UND.',
    boxWhole,
    boxFraction,
    posterModel: 'caixa',
    roles: {
      wholeLayerId: artwork.priceParts.find(p => p.role === 'whole')?.layerId,
      fractionLayerId: artwork.priceParts.find(p => p.role === 'fraction')?.layerId,
      boxWholeLayerId: artwork.boxParts?.find(p => p.role === 'boxWhole')?.layerId,
      boxFractionLayerId: artwork.boxParts?.find(p => p.role === 'boxFraction')?.layerId,
      boxQtyLayerId: artwork.boxParts?.find(p => p.role === 'boxQuantity')?.layerId,
    },
  });

  assert.equal(exp.ok, true, exp.ok ? '' : exp.error);
  assert.ok(exp.bytes && exp.bytes.byteLength > 1000);
  const parsed = readPsd(Buffer.from(exp.bytes!), { skipLayerImageData: true, skipCompositeImageData: true });
  assert.equal(parsed.width, analysis.width);
  assert.equal(parsed.height, analysis.height);

  const allTexts: string[] = [];
  const collect = (nodes?: typeof parsed.children) => {
    for (const n of nodes ?? []) {
      if (n.text?.text) allTexts.push(n.text.text.trim());
      if (n.children) collect(n.children);
    }
  };
  collect(parsed.children);
  assert.ok(allTexts.includes('59'), `PSD exportado deve conter inteiro da caixa '59', encontrado: ${allTexts.join(', ')}`);
  assert.ok(allTexts.includes('88'), `PSD exportado deve conter centavos da caixa '88', encontrado: ${allTexts.join(', ')}`);
});

test('boxPrice: regra de formato — A6 nunca mostra caixa; A5 e A4 mantêm (Lucas, 2026-12-17)', () => {
  assert.equal(isBoxPriceSuppressedForPaper('A6'), true);
  assert.equal(isBoxPriceSuppressedForPaper('A5'), false);
  assert.equal(isBoxPriceSuppressedForPaper('A4'), false);
  assert.equal(isBoxPriceSuppressedForPaper('A3'), false);
  assert.equal(isBoxPriceSuppressedForPaper('expositor-a3-2x2'), false);
  assert.equal(isBoxPriceSuppressedForPaper('custom'), false);
  assert.equal(isBoxPriceSuppressedForPaper(undefined), false);

  const product = makeBoxDoc().product;
  assert.equal(effectiveHasBoxPrice(product, 'A6'), false);
  assert.equal(effectiveHasBoxPrice(product, 'A5'), true);
  assert.equal(effectiveHasBoxPrice(product, 'A4'), true);
  assert.equal(effectiveHasBoxPrice({ hasBoxPrice: false }, 'A5'), false);
  assert.equal(isBoxPriceSuppressedForDocument(product, 'A6'), true);
  assert.equal(isBoxPriceSuppressedForDocument(product, 'A5'), false);
  assert.equal(isBoxPriceSuppressedForDocument({ hasBoxPrice: false }, 'A6'), false);

  // A visão efetiva NÃO altera o produto original: os dados de caixa ficam.
  const suppressed = productWithEffectiveBoxPrice(product, 'A6');
  assert.equal(suppressed.hasBoxPrice, false);
  assert.equal(suppressed.boxPriceCents, product.boxPriceCents);
  assert.equal(suppressed.boxQuantity, product.boxQuantity);
  assert.equal(product.hasBoxPrice, true);
  // Sem supressão, devolve o próprio objeto (nada muda nos outros formatos).
  assert.equal(productWithEffectiveBoxPrice(product, 'A5'), product);
  assert.equal(resolveEffectiveBoxPriceCents(suppressed), undefined);

  // Prévia/impressão (posterFromDocument): A6 sem faixa, A5 e A4 com faixa.
  const docA6 = makeBoxDoc();
  docA6.layout = { ...docA6.layout, paper: 'A6' };
  const posterA6 = posterFromDocument(docA6);
  assert.equal(posterA6.hasBoxPrice, false);
  assert.equal(posterA6.boxPrice, undefined);
  assert.equal(posterA6.price, '5,39');

  const docA5 = makeBoxDoc();
  docA5.layout = { ...docA5.layout, paper: 'A5' };
  const posterA5 = posterFromDocument(docA5);
  assert.equal(posterA5.hasBoxPrice, true);
  assert.equal(posterA5.boxPrice, '64,68');

  const docA4 = makeBoxDoc();
  docA4.layout = { ...docA4.layout, paper: 'A4' };
  assert.equal(posterFromDocument(docA4).hasBoxPrice, true);
  assert.equal(posterFromDocument(docA4).boxPrice, '64,68');

  // O documento A6 continua guardando os dados de caixa.
  assert.equal(docA6.product.hasBoxPrice, true);
  assert.equal(docA6.product.boxPriceCents, 6468);
});

test('boxPrice: exportação PSD em A6 esconde TODAS as camadas nativas da faixa e mantém o preço unitário', async () => {
  const templatePath = join(process.cwd(), 'public', 'templates', 'modelo_caixa.psd');
  assert.ok(existsSync(templatePath), 'public/templates/modelo_caixa.psd deve existir');
  const rawBuf = readFileSync(templatePath);
  const arrayBuf = rawBuf.buffer.slice(rawBuf.byteOffset, rawBuf.byteOffset + rawBuf.byteLength);

  const analysis = await analyzePsd(arrayBuf, 'modelo_caixa.psd', null);
  const artwork = buildArtwork(analysis, analysis.suggested, analysis.templateSuggested);
  const doc = makeBoxDoc({ priceCents: 269, boxQuantity: 12, boxPriceCents: 3228, boxPriceManual: false });
  doc.layout = { template: 'imported-psd', paper: 'A6', orientation: 'portrait', artwork };

  const edited = applyProductFieldChange(doc, '2,69', 'price', '4,99').document;
  // Payload montado como os fluxos reais montam para um documento A6:
  // produto com a caixa efetivamente desligada + ajustes escondendo a faixa.
  const boxProduct = productWithEffectiveBoxPrice(edited.product, edited.layout.paper);
  assert.equal(boxProduct.hasBoxPrice, false);
  const effBox = resolveEffectiveBoxPriceCents(boxProduct);
  assert.equal(effBox, undefined);
  const suppressed = isBoxPriceSuppressedForDocument(edited.product, edited.layout.paper);
  assert.equal(suppressed, true);

  const exp = await exportDerivedPsdDirect({
    sourcePsdBuffer: arrayBuf,
    outputPsdPath: 'caixa-a6-sem-faixa.psd',
    allowSamePath: true,
    title: edited.product.name,
    complement: edited.product.complement,
    packaging: edited.product.unit,
    whole: '4',
    fraction: '99',
    hasBoxPrice: Boolean(boxProduct.hasBoxPrice),
    boxQuantity: 12,
    boxUnitLabel: 'UND.',
    boxWhole: undefined,
    boxFraction: undefined,
    posterModel: 'caixa',
    layerAdjustments: extractLayerAdjustmentsForExport(artwork, suppressed),
    artworkBounds: extractArtworkPartBounds(artwork),
    artworkTransforms: extractArtworkPartTransforms(artwork),
    artworkOriginalTexts: extractArtworkOriginalTexts(artwork),
    roles: {
      wholeLayerId: artwork.priceParts.find(p => p.role === 'whole')?.layerId,
      fractionLayerId: artwork.priceParts.find(p => p.role === 'fraction')?.layerId,
      boxDividerLayerId: artwork.boxParts?.find(p => p.role === 'boxDivider')?.layerId,
      boxLabelLayerId: artwork.boxParts?.find(p => p.role === 'boxLabel')?.layerId,
      boxQtyLayerId: artwork.boxParts?.find(p => p.role === 'boxQuantity')?.layerId,
      boxWholeLayerId: artwork.boxParts?.find(p => p.role === 'boxWhole')?.layerId,
      boxFractionLayerId: artwork.boxParts?.find(p => p.role === 'boxFraction')?.layerId,
      boxFractionRuleLayerId: artwork.boxParts?.find(p => p.role === 'boxFractionRule')?.layerId,
      boxDecimalLayerId: artwork.boxParts?.find(p => p.role === 'boxDecimal')?.layerId,
    },
  });

  assert.equal(exp.ok, true, exp.ok ? '' : exp.error);
  assert.ok(exp.bytes && exp.bytes.byteLength > 1000);
  const parsed = readPsd(Buffer.from(exp.bytes!), { skipLayerImageData: true, skipCompositeImageData: true });

  const layers: { name: string; hidden: boolean; text?: string }[] = [];
  const collect = (nodes?: typeof parsed.children) => {
    for (const n of nodes ?? []) {
      layers.push({ name: n.name ?? '', hidden: Boolean(n.hidden), text: n.text?.text });
      if (n.children) collect(n.children);
    }
  };
  collect(parsed.children);
  const byName = (name: string) => layers.find(l => l.name === name);

  // Faixa inteira oculta no PSD A6 (rótulo, quantidade, preço da caixa,
  // divisor e vírgula da caixa) — nada de "CAIXA COM 12 UND." solto sem preço.
  assert.equal(byName('CAIXA COM ')?.hidden, true, 'rótulo da caixa deve ficar oculto no A6');
  assert.equal(byName('12 UND. ')?.hidden, true, 'quantidade da caixa deve ficar oculta no A6');
  assert.equal(byName('32')?.hidden, true, 'inteiro da caixa deve ficar oculto no A6');
  assert.equal(byName('28')?.hidden, true, 'centavos da caixa devem ficar ocultos no A6');
  assert.equal(byName('Rectangle 2 cópia')?.hidden, true, 'divisor da faixa deve ficar oculto no A6');
  assert.equal(byName(',  cópia 3')?.hidden, true, 'vírgula da caixa deve ficar oculta no A6');

  // Preço unitário atualizado e visível.
  const whole = layers.find(l => l.text === '4');
  const fraction = layers.find(l => l.text === '99' && !l.hidden);
  assert.ok(whole && !whole.hidden, 'inteiro unitário deve estar visível com o novo preço');
  assert.ok(fraction, 'centavos unitários devem estar visíveis com o novo preço');

  // Nenhum texto visível da faixa restou.
  const visibleTexts = layers.filter(l => !l.hidden).map(l => (l.text ?? '').trim());
  assert.ok(!visibleTexts.some(t => /caixa\s+com/i.test(t)), 'nenhum texto visível de caixa no A6');
});
