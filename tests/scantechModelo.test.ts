// Scantech como quinto modelo do editor (profundidade A, plano de
// 2026-12-18, autorizado pelo Lucas em 2026-12-21). Cobre:
//   (a) o template oficial modelo_scantech.psd carrega e mapeia os papéis
//       (tipo/marca/descrição/unidade + preço + validade), sem faixa de caixa;
//   (b) a troca Oferta -> Scantech -> Oferta preserva os dados do produto e
//       os ajustes por papel (canvas 1178x1770, o mesmo de Oferta/Vencimento);
//   (c) a validade do Scantech é a do documento: campo vazio = NENHUMA linha
//       de validade na prévia nem no PSD exportado (a data gravada na arte
//       do template nunca é usada), e a conversão para o rodapé de
//       vencimento nunca se aplica ao Scantech;
//   (d) regressão: os quatro modelos atuais mantêm arquivo de template,
//       fallback de validade e comportamento de sempre.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readPsd } from 'ag-psd';
import {
  createOfficialDocument,
  getOfficialArtwork,
  getPosterModel,
  getTemplateFileName,
  switchPosterModel,
} from '../src/features/psd/templateService';
import { analyzePsd, buildArtwork } from '../src/features/psd/importer';
import { posterFromDocument } from '../src/features/cartazes/presentation';
import {
  artworkHasValidityPart,
  composeScantechValidityLine,
  resolveOfertaValidityFooterDate,
  scantechValidityFieldValue,
} from '../src/components/editor/importedRenderer';
import {
  exportDerivedPsdDirect,
  extractArtworkOriginalTexts,
  extractArtworkPartBounds,
  extractArtworkPartTransforms,
  extractLayerAdjustmentsForExport,
} from '../src/features/scantech/directExport';
import type { Cartaz } from '../src/features/cartazes/types';

const TEMPLATE_PATH = join(process.cwd(), 'public', 'templates', 'modelo_scantech.psd');
const DONOR_PATH = join(process.cwd(), '..', 'user', 'files', 'cerveja_skol_269ml_pilsen.psd');
const ACHO_PATH = join(
  process.cwd(),
  '..',
  'user',
  'files',
  'achocolatado_em_p__3_cora__es_LATA_350g.psd'
);

function readArrayBuffer(path: string): ArrayBuffer {
  const raw = readFileSync(path);
  return raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
}

function artworkOf(doc: Cartaz) {
  if (doc.layout.template !== 'imported-psd') throw new Error('documento PSD esperado');
  return doc.layout.artwork;
}

test('scantech modelo: template oficial carrega com papéis mapeados e sem caixa', async () => {
  assert.equal(getTemplateFileName('scantech'), 'modelo_scantech.psd');
  assert.ok(existsSync(TEMPLATE_PATH), 'public/templates/modelo_scantech.psd deve existir');

  const artwork = await getOfficialArtwork('scantech');
  assert.equal(artwork.posterModel, 'scantech');
  assert.equal(artwork.source.fileName, 'modelo_scantech.psd');
  assert.equal(artwork.canvas.width, 1178);
  assert.equal(artwork.canvas.height, 1770);

  const priceRoles = new Set(artwork.priceParts.map(p => p.role));
  for (const role of ['whole', 'fraction', 'decimal', 'fractionRule', 'validity'] as const) {
    assert.ok(priceRoles.has(role), `priceParts deve ter o papel ${role}`);
  }
  const templateRoles = new Set((artwork.templateParts ?? []).map(p => p.role));
  for (const role of ['category', 'title', 'complement', 'packaging'] as const) {
    assert.ok(templateRoles.has(role), `templateParts deve ter o papel ${role}`);
  }
  assert.equal(artwork.boxParts?.length ?? 0, 0, 'template Scantech v1 não tem faixa de caixa');

  const doc = await createOfficialDocument('scantech');
  assert.equal(getPosterModel(doc), 'scantech');
  assert.equal(doc.product.posterModel, 'scantech');
  assert.equal(doc.product.hasBoxPrice, false);
  assert.equal(doc.product.validityText, '');
});

test('scantech modelo: troca Oferta -> Scantech -> Oferta preserva dados e ajustes por papel', async () => {
  const docOferta = await createOfficialDocument('oferta', {
    name: 'GUARANÁ ANTARCTICA',
    complement: 'ZERO LATA',
    category: 'REFRIGERANTE',
    unit: '350ML',
    priceCents: 349,
    productCode: '007891',
  });
  const artOferta = artworkOf(docOferta);
  const wholeOferta = artOferta.priceParts.find(p => p.role === 'whole')!;
  wholeOferta.adjustments = { dx: 12, dy: -6, scale: 1.05 };
  const titleOferta = (artOferta.templateParts ?? []).find(p => p.role === 'title')!;
  titleOferta.adjustments = { dx: -4, dy: 8 };
  titleOferta.customColor = '#123456';

  const docScantech = await switchPosterModel(docOferta, 'scantech');
  assert.equal(getPosterModel(docScantech), 'scantech');
  assert.equal(docScantech.product.hasBoxPrice, false);
  assert.equal(docScantech.product.name, 'GUARANÁ ANTARCTICA');
  assert.equal(docScantech.product.complement, 'ZERO LATA');
  assert.equal(docScantech.product.category, 'REFRIGERANTE');
  assert.equal(docScantech.product.unit, '350ML');
  assert.equal(docScantech.product.priceCents, 349);
  assert.equal(docScantech.product.productCode, '007891');
  const artScantech = artworkOf(docScantech);
  assert.equal(artScantech.source.fileName, 'modelo_scantech.psd');
  assert.deepEqual(
    artScantech.priceParts.find(p => p.role === 'whole')?.adjustments,
    { dx: 12, dy: -6, scale: 1.05 },
    'ajuste do inteiro deve atravessar Oferta -> Scantech'
  );
  const titleScantech = (artScantech.templateParts ?? []).find(p => p.role === 'title');
  assert.deepEqual(titleScantech?.adjustments, { dx: -4, dy: 8 }, 'ajuste do título deve atravessar');
  assert.equal(titleScantech?.customColor, '#123456');

  const docVolta = await switchPosterModel(docScantech, 'oferta');
  assert.equal(getPosterModel(docVolta), 'oferta');
  assert.equal(docVolta.product.name, 'GUARANÁ ANTARCTICA');
  assert.equal(docVolta.product.priceCents, 349);
  const artVolta = artworkOf(docVolta);
  assert.equal(artVolta.source.fileName, 'modelo_oferta.psd');
  assert.deepEqual(
    artVolta.priceParts.find(p => p.role === 'whole')?.adjustments,
    { dx: 12, dy: -6, scale: 1.05 },
    'ajuste do inteiro deve sobreviver à volta Scantech -> Oferta'
  );

  // Quem estava em Caixa MANTÉM a faixa ao ir para o Scantech desde a
  // integração caixa × Scantech de 2026-12-22 (geometria G2) — antes a
  // troca zerava a caixa ("caixa fora da v1", decisão superada).
  const docCaixa = await createOfficialDocument('caixa', { name: 'CERVEJA AMSTEL', priceCents: 269 });
  assert.equal(docCaixa.product.hasBoxPrice, true);
  const docCaixaParaScantech = await switchPosterModel(docCaixa, 'scantech');
  assert.equal(getPosterModel(docCaixaParaScantech), 'scantech');
  assert.equal(docCaixaParaScantech.product.hasBoxPrice, true);
  assert.equal(docCaixaParaScantech.product.boxQuantity, docCaixa.product.boxQuantity);
  assert.equal(docCaixaParaScantech.product.boxPriceCents, docCaixa.product.boxPriceCents);
});

// O controle deste teste lê a arte doadora real em user/files/ (arquivo da
// loja, nunca commitado): sem o arquivo o teste é PULADO — o mesmo guarda
// dos demais testes com fixture real da suíte; com o arquivo, roda integral.
test('scantech modelo: validade é a do documento — vazio não herda a data do template', { skip: !existsSync(DONOR_PATH) }, async () => {
  const doc = await createOfficialDocument('scantech', {
    name: 'SKOL',
    complement: 'PILSEN',
    category: 'CERVEJA',
    unit: '269ML',
    priceCents: 299,
  });
  assert.equal(doc.product.validityText, '');
  // A arte do template tem "OFERTA VÁLIDA ATÉ 29/11" gravada na camada, mas
  // a prévia do Scantech NÃO pode herdá-la: não é dado deste cartaz.
  assert.equal(posterFromDocument(doc).validityText, '');

  const artwork = artworkOf(doc);
  assert.equal(resolveOfertaValidityFooterDate(artwork, ''), null);
  assert.equal(resolveOfertaValidityFooterDate(artwork, 'OFERTA VÁLIDA ATÉ 31/12'), null);

  const docComValidade: Cartaz = {
    ...doc,
    product: { ...doc.product, validityText: 'OFERTA VÁLIDA ATÉ 31/12' },
  };
  assert.equal(posterFromDocument(docComValidade).validityText, 'OFERTA VÁLIDA ATÉ 31/12');

  // Controle (regressão): a MESMA arte lida como Oferta (importação de PSD
  // da loja) mantém o comportamento de sempre — fallback para o texto da
  // camada e conversão para o rodapé de vencimento.
  const donorAnalysis = await analyzePsd(
    readArrayBuffer(DONOR_PATH),
    'cerveja_skol_269ml_pilsen.psd',
    DONOR_PATH
  );
  const donorArtwork = buildArtwork(donorAnalysis, donorAnalysis.suggested, donorAnalysis.templateSuggested);
  assert.equal(donorArtwork.posterModel, 'oferta');
  assert.equal(resolveOfertaValidityFooterDate(donorArtwork, ''), '29/11');
  const docOferta: Cartaz = {
    ...doc,
    product: { ...doc.product, posterModel: 'oferta', validityText: '' },
    layout: { template: 'imported-psd', paper: 'A5', orientation: 'portrait', artwork: donorArtwork },
  };
  assert.equal(posterFromDocument(docOferta).validityText, 'OFERTA VÁLIDA ATÉ 29/11');
});

type CollectedLayer = {
  text: string | null;
  hidden: boolean;
  name: string;
  top?: number;
  bottom?: number;
  transform?: number[];
};
function collectLayers(nodes: readonly unknown[] | undefined, out: CollectedLayer[] = []): CollectedLayer[] {
  for (const n of (nodes ?? []) as Array<Record<string, any>>) {
    out.push({
      text: n.text?.text ?? null,
      hidden: Boolean(n.hidden),
      name: String(n.name ?? ''),
      top: typeof n.top === 'number' ? n.top : undefined,
      bottom: typeof n.bottom === 'number' ? n.bottom : undefined,
      transform: Array.isArray(n.text?.transform) ? (n.text.transform as number[]) : undefined,
    });
    if (n.children) collectLayers(n.children, out);
  }
  return out;
}

async function exportScantechDoc(doc: Cartaz, validityText: string) {
  const artwork = artworkOf(doc);
  const part = (roles: typeof artwork.priceParts, role: string) => roles.find(p => p.role === role)?.layerId;
  return exportDerivedPsdDirect({
    sourcePsdBuffer: readArrayBuffer(TEMPLATE_PATH),
    outputPsdPath: 'scantech-modelo-teste.psd',
    allowSamePath: true,
    category: doc.product.category,
    title: doc.product.name,
    complement: doc.product.complement,
    packaging: doc.product.unit,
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
}

test('scantech modelo: exportação sem validade não grava nenhuma linha de validade', async () => {
  const doc = await createOfficialDocument('scantech', {
    name: 'SKOL',
    complement: 'PILSEN',
    category: 'CERVEJA',
    unit: '269ML',
    priceCents: 299,
  });

  const exp = await exportScantechDoc(doc, '');
  assert.equal(exp.ok, true, exp.ok ? '' : exp.error);
  assert.ok(exp.bytes && exp.bytes.byteLength > 1000);
  const parsed = readPsd(Buffer.from(exp.bytes!), { skipLayerImageData: true, skipCompositeImageData: true });
  assert.equal(parsed.width, 1178);
  assert.equal(parsed.height, 1770);
  const layers = collectLayers(parsed.children as unknown[]);
  const visibleTexts = layers.filter(l => !l.hidden && l.text).map(l => l.text!.trim());

  const validityLayer = layers.find(l => l.text && l.text.includes('29/11'));
  assert.ok(validityLayer, 'a camada de validade do template deve existir no arquivo');
  assert.equal(validityLayer!.hidden, true, 'sem validade no documento, a camada sai OCULTA');
  assert.ok(
    !visibleTexts.some(t => /29\/11|13\/08/.test(t)),
    `nenhuma data do template pode ficar visível: ${visibleTexts.join(' | ')}`
  );
  assert.ok(
    !layers.some(l => l.text && /^\s*vencimento\b/i.test(l.text)),
    'a conversão para o rodapé de vencimento nunca se aplica ao Scantech'
  );
  assert.ok(visibleTexts.includes('2'), 'inteiro do preço deve ser gravado');
  assert.ok(visibleTexts.includes('99'), 'fração do preço deve ser gravada');

  // Com validade no documento, a linha solta nativa do Scantech é gravada
  // com o texto do documento — visível e sem virar rodapé de vencimento.
  const expVal = await exportScantechDoc(doc, 'OFERTA VÁLIDA ATÉ 31/12');
  assert.equal(expVal.ok, true, expVal.ok ? '' : expVal.error);
  const parsedVal = readPsd(Buffer.from(expVal.bytes!), {
    skipLayerImageData: true,
    skipCompositeImageData: true,
  });
  const layersVal = collectLayers(parsedVal.children as unknown[]);
  const valLayer = layersVal.find(l => l.text && l.text.includes('31/12'));
  assert.ok(valLayer, 'a validade do documento deve ser gravada na camada solta');
  assert.equal(valLayer!.hidden, false, 'com validade no documento, a camada fica visível');
  assert.ok(
    !layersVal.some(l => l.text && /^\s*vencimento\b/i.test(l.text)),
    'mesmo com validade, nada de rodapé de vencimento no Scantech'
  );
});

// Correção de 2026-12-22 (opção A do Lucas): o documento guarda só a DATA
// da validade (mesmo campo do modelo Vencimento) e a linha completa
// "OFERTA VÁLIDA ATÉ <data>" é composta na desenho/gravação do Scantech.
// Antes, um documento vindo do Vencimento (validityText = '02/12') trocado
// para o Scantech desenhava só a data solta — a linha "OFERTA VÁLIDA ATÉ"
// não aparecia e não havia onde compor.
test('scantech validade: composição da linha a partir da data do documento', () => {
  assert.equal(composeScantechValidityLine(''), '');
  assert.equal(composeScantechValidityLine('   '), '');
  assert.equal(composeScantechValidityLine(undefined), '');
  assert.equal(composeScantechValidityLine(null), '');
  assert.equal(composeScantechValidityLine('02/12'), 'OFERTA VÁLIDA ATÉ 02/12');
  assert.equal(composeScantechValidityLine('31 / 12'), 'OFERTA VÁLIDA ATÉ 31/12');
  assert.equal(composeScantechValidityLine('02/12/2026'), 'OFERTA VÁLIDA ATÉ 02/12/2026');
  // Idempotente: quem já guarda a linha completa não ganha prefixo dobrado.
  assert.equal(composeScantechValidityLine('OFERTA VÁLIDA ATÉ 31/12'), 'OFERTA VÁLIDA ATÉ 31/12');
  assert.equal(composeScantechValidityLine('OFERTA VÁLIDA ATÉ 31 / 12'), 'OFERTA VÁLIDA ATÉ 31/12');
  // O campo do editor mostra só a data (como o "Data de Vencimento").
  assert.equal(scantechValidityFieldValue(''), '');
  assert.equal(scantechValidityFieldValue('02/12'), '02/12');
  assert.equal(scantechValidityFieldValue('OFERTA VÁLIDA ATÉ 31/12'), '31/12');
});

test('scantech validade: troca de modelo preserva a data e a exportação grava a linha completa', async () => {
  const docBase = await createOfficialDocument('oferta', {
    name: 'AGUARDENTE JAMEL',
    complement: 'VIDRO',
    category: 'AGUARDENTE',
    unit: '965ML',
    priceCents: 1499,
  });
  const docVenc: Cartaz = { ...docBase, product: { ...docBase.product, validityText: '02/12' } };

  // Trocar para o Scantech NÃO perde nem reescreve a validade do documento:
  // ela continua sendo só a data, na fonte única (product.validityText).
  const docScantech = await switchPosterModel(docVenc, 'scantech');
  assert.equal(getPosterModel(docScantech), 'scantech');
  assert.equal(docScantech.product.validityText, '02/12');
  assert.equal(posterFromDocument(docScantech).validityText, '02/12');

  // E a volta para Oferta mantém a mesma data.
  const docVolta = await switchPosterModel(docScantech, 'oferta');
  assert.equal(docVolta.product.validityText, '02/12');

  // Exportação individual do editor com a data sozinha: a camada solta do
  // PSD sai com a linha completa, visível — igual à prévia.
  const exp = await exportScantechDoc(docScantech, '02/12');
  assert.equal(exp.ok, true, exp.ok ? '' : exp.error);
  const parsed = readPsd(Buffer.from(exp.bytes!), { skipLayerImageData: true, skipCompositeImageData: true });
  const layers = collectLayers(parsed.children as unknown[]);
  const valLayer = layers.find(l => l.text && l.text.includes('02/12'));
  assert.ok(valLayer, 'a camada de validade deve existir com a data do documento');
  assert.equal(valLayer!.text, 'OFERTA VÁLIDA ATÉ 02/12');
  assert.equal(valLayer!.hidden, false, 'com validade no documento, a camada fica visível');
  assert.ok(
    !layers.some(l => l.text && /^\s*vencimento\b/i.test(l.text)),
    'nada de rodapé de vencimento no Scantech'
  );
});

// Correção 2026-12-22 (2ª parte): PSD personalizado SEM camada de
// validade trocado pra Scantech — o caso real do Lucas (Achocolatado em
// Pó 3 Corações Lata 350G, build #143): ele digitou 30/12 e a linha não
// apareceu nem na prévia nem no PSD. Causa: a troca de modelo preserva a
// arte importada (que não tem parte `validity`) e a correção anterior só
// compunha o texto numa camada que já existia. Agora a exportação cria a
// camada quando ela não existe. O controle lê o PSD real dele em
// user/files/ (arquivo da loja, nunca commitado): sem o arquivo o teste é
// PULADO — o mesmo guarda dos demais testes com fixture real da suíte.
async function exportImportedScantechDoc(doc: Cartaz, validityText: string) {
  const artwork = artworkOf(doc);
  const part = (roles: typeof artwork.priceParts, role: string) => roles.find(p => p.role === role)?.layerId;
  return exportDerivedPsdDirect({
    sourcePsdBuffer: readArrayBuffer(ACHO_PATH),
    outputPsdPath: 'scantech-importado-teste.psd',
    allowSamePath: true,
    category: doc.product.category,
    title: doc.product.name,
    complement: doc.product.complement,
    packaging: doc.product.unit,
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
}

test(
  'scantech importado: PSD sem camada de validade ganha a linha na exportação',
  { skip: !existsSync(ACHO_PATH) },
  async () => {
    const analysis = await analyzePsd(
      readArrayBuffer(ACHO_PATH),
      'achocolatado_em_p__3_cora__es_LATA_350g.psd',
      ACHO_PATH
    );
    const importedArtwork = buildArtwork(analysis, analysis.suggested, analysis.templateSuggested);
    assert.equal(importedArtwork.posterModel, 'oferta');
    assert.equal(
      artworkHasValidityPart(importedArtwork),
      false,
      'o PSD do Achocolatado não tem parte de validade — é o pressuposto do caso'
    );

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
      layout: { template: 'imported-psd', paper: 'A5', orientation: 'portrait', artwork: importedArtwork },
    };

    // A troca pra Scantech preserva a arte importada (ramo personalizado):
    // mesmo arquivo-fonte, mesma ausência da parte de validade.
    const docScantech = await switchPosterModel(docImportado, 'scantech');
    assert.equal(getPosterModel(docScantech), 'scantech');
    const artScantech = artworkOf(docScantech);
    assert.equal(artScantech.source.fileName, 'achocolatado_em_p__3_cora__es_LATA_350g.psd');
    assert.equal(artworkHasValidityPart(artScantech), false);

    // Com a data no documento, a exportação CRIA a camada de texto com a
    // linha completa, visível — antes ela não existia e a linha sumia.
    const exp = await exportImportedScantechDoc(docScantech, '30/12');
    assert.equal(exp.ok, true, exp.ok ? '' : exp.error);
    const parsed = readPsd(Buffer.from(exp.bytes!), {
      skipLayerImageData: true,
      skipCompositeImageData: true,
    });
    assert.equal(parsed.width, 1179);
    assert.equal(parsed.height, 1770);
    const layers = collectLayers(parsed.children as unknown[]);
    const created = layers.filter(l => l.text === 'OFERTA VÁLIDA ATÉ 30/12');
    assert.equal(created.length, 1, 'a linha deve entrar como uma camada de texto nova');
    assert.equal(created[0].hidden, false, 'a camada criada fica visível');
    // Ajuste fino 2026-12-22: a camada nova nasce no PÉ EXTREMO do
    // cartaz, com a altura reduzida. O contrato é o TRANSFORM (a caixa
    // gravada da camada é a caixa de tinta recalculada por
    // renderTextLayerToBitmap: topo ≈ baseline − ascent×scaleY ≈ 1674;
    // na geometria antiga, scaleY 4,055/baseline 1692, o topo era ≈1590).
    assert.ok(
      (created[0].top ?? -1) >= 1665 && (created[0].top ?? -1) <= 1695,
      `camada nova deve nascer no pé do cartaz (top=${created[0].top}; geometria antiga ≈1590)`
    );
    const tr = created[0].transform ?? [];
    assert.ok(
      Math.abs((tr[3] ?? -1) - 3) <= 0.05 && Math.abs((tr[0] ?? -1) / (tr[3] || 1) - 0.838) <= 0.01,
      `transform da camada nova: scaleY≈3,0 e compressão ≈0,838 (recebido: ${JSON.stringify(tr)})`
    );
    assert.ok(
      Math.abs((tr[5] ?? -1) - 1751.84) <= 3,
      `baseline da camada nova no pé do cartaz (ty=${tr[5]}; esperado ≈1751,8)`
    );
    assert.ok(
      !layers.some(l => l.text && /^\s*vencimento\b/i.test(l.text)),
      'nada de rodapé de vencimento no Scantech'
    );

    // Sem validade no documento, NENHUMA camada de validade é criada.
    const expVazio = await exportImportedScantechDoc(docScantech, '');
    assert.equal(expVazio.ok, true, expVazio.ok ? '' : expVazio.error);
    const parsedVazio = readPsd(Buffer.from(expVazio.bytes!), {
      skipLayerImageData: true,
      skipCompositeImageData: true,
    });
    const layersVazio = collectLayers(parsedVazio.children as unknown[]);
    assert.ok(
      !layersVazio.some(l => l.text && /oferta\s+v[aá]lida/i.test(l.text)),
      'sem validade no documento, nenhuma linha de validade pode ser criada'
    );
  }
);

test('scantech modelo: regressão — arquivos e comportamento dos quatro modelos atuais', async () => {
  assert.equal(getTemplateFileName('oferta'), 'modelo_oferta.psd');
  assert.equal(getTemplateFileName('destaque'), 'modelo_oferta.psd');
  assert.equal(getTemplateFileName('vencimento'), 'modelo_vencimento.psd');
  assert.equal(getTemplateFileName('caixa'), 'modelo_caixa.psd');

  for (const [model, fileName] of [
    ['oferta', 'modelo_oferta.psd'],
    ['vencimento', 'modelo_vencimento.psd'],
    ['caixa', 'modelo_caixa.psd'],
  ] as const) {
    const artwork = await getOfficialArtwork(model);
    assert.equal(artwork.source.fileName, fileName);
    assert.equal(artwork.posterModel, model);
  }
});
