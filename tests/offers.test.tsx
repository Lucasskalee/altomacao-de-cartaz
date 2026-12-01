import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateRaw } from 'pako';
import { mockIPC, clearMocks } from '@tauri-apps/api/mocks';
import { renderToStaticMarkup } from 'react-dom/server';
import { createDocument, serialize } from '../src/features/cartazes/serialization';
import { indexCartazes } from '../src/features/cartazes/f7';
import { computeSafePriceFontSize } from '../src/components/editor/importedRenderer';
import type { Entry } from '../src/features/cartazes/types';
import {
  columnLetter,
  detectHeaderRowIndex,
  extractCampaignItemsFromSheet,
  parseExcelPriceToCents,
  parseSpreadsheet,
  parseXlsx,
  suggestColumnMapping,
} from '../src/features/ofertas/excel';
import {
  addManualItemToCampaign,
  applyExcelToCampaign,
  archiveCampaign,
  buildCampaignMatchViews,
  buildCampaignPsdSuggestions,
  buildInitialPsdPairingSelections,
  buildPsdBatchConfirmationSummary,
  buildScheduledDocument,
  buildScheduledPoster,
  confirmBatchPrinted,
  createCampaign,
  deleteCampaign,
  duplicateCampaign,
  executePsdBatchLinking,
  extractMeaningfulDescriptionTokens,
  inspectScheduledPriceApplication,
  isCaixaCartaz,
  isEligibleForOfferAutoLink,
  isVencimentoCartaz,
  linkSavedPosterToCampaignItem,
  listCampaigns,
  matchesExactF7InFilename,
  previewExcelMergeStats,
  removeCampaignItem,
  renameCampaign,
  saveCampaign,
  setCampaignIncludeBoxPosters,
  suggestFromExcelDescription,
  syncCampaignWithLibrary,
  unlinkPosterFromCampaignItem,
  updateCampaignItemDescription,
  updatePosterSelection,
  updateScheduledPrice,
  detectPsdPaperFormat,
} from '../src/features/ofertas/service';
import type { OfferCampaign, PsdImportOfferContext } from '../src/features/ofertas/types';
import type { ScannedPsdEntry } from '../src/features/scantech/types';
import { OfferFolders } from '../src/components/ofertas/OfferFolders';
import { PsdImport } from '../src/components/library/PsdImport';
import { formatCentsBr, splitCentsToParts } from '../src/features/cartazes/presentation';
import { hasInvertedPsdPriceParts, normalizePsdPriceParts, repairInvertedPsdArtwork } from '../src/components/editor/importedRenderer';
import type { ImportedArtwork } from '../src/features/cartazes/types';

import { detectPosterModel, suggestTemplateLayers, type ImportedLayerInfo } from '../src/features/psd/importer';
import { getPosterPaperFormat } from '../src/components/ofertas/OfferFolders';

function buildZip(files: Record<string, string>): ArrayBuffer {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let localOffset = 0;
  const names = Object.keys(files);

  for (const name of names) {
    const nameBytes = encoder.encode(name);
    const uncompressed = encoder.encode(files[name]);
    const compressed = deflateRaw(uncompressed);

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lView = new DataView(localHeader.buffer);
    lView.setUint32(0, 0x04034b50, true);
    lView.setUint16(4, 20, true);
    lView.setUint16(8, 8, true);
    lView.setUint32(18, compressed.byteLength, true);
    lView.setUint32(22, uncompressed.byteLength, true);
    lView.setUint16(26, nameBytes.length, true);
    localHeader.set(nameBytes, 30);

    const cdHeader = new Uint8Array(46 + nameBytes.length);
    const cView = new DataView(cdHeader.buffer);
    cView.setUint32(0, 0x02014b50, true);
    cView.setUint16(4, 20, true);
    cView.setUint16(6, 20, true);
    cView.setUint16(10, 8, true);
    cView.setUint32(20, compressed.byteLength, true);
    cView.setUint32(24, uncompressed.byteLength, true);
    cView.setUint16(28, nameBytes.length, true);
    cView.setUint32(42, localOffset, true);
    cdHeader.set(nameBytes, 46);

    localParts.push(localHeader, compressed);
    cdParts.push(cdHeader);
    localOffset += localHeader.byteLength + compressed.byteLength;
  }

  const cdSize = cdParts.reduce((sum, p) => sum + p.byteLength, 0);
  const eocd = new Uint8Array(22);
  const eView = new DataView(eocd.buffer);
  eView.setUint32(0, 0x06054b50, true);
  eView.setUint16(8, names.length, true);
  eView.setUint16(10, names.length, true);
  eView.setUint32(12, cdSize, true);
  eView.setUint32(16, localOffset, true);

  const totalSize = localOffset + cdSize + eocd.byteLength;
  const out = new Uint8Array(totalSize);
  let pos = 0;
  for (const part of [...localParts, ...cdParts, eocd]) {
    out.set(part, pos);
    pos += part.byteLength;
  }
  return out.buffer;
}

export function buildSampleXlsx(): ArrayBuffer {
  const sharedStrings = [
    'RELATÓRIO DE CAMPANHA FUTURA',
    'CÓDIGO F7',
    'DESCRIÇÃO DO PRODUTO',
    'PREÇO OFERTA AMANHÃ',
    '001245',
    'REPOLHO VERDE KG',
    '000089',
    'BANANA PRATA KG',
    '999999',
    'PRODUTO SEM CARTAZ',
    '005500',
    'ITEM CONFLITO A',
    'ITEM CONFLITO B',
  ];
  const sstXml = `<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${sharedStrings.length}" uniqueCount="${sharedStrings.length}">
${sharedStrings.map(s => `<si><t>${s}</t></si>`).join('')}
</sst>`;

  const sheet1Xml = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="s"><v>0</v></c>
    </row>
    <row r="2">
      <c r="A2" t="s"><v>1</v></c>
      <c r="B2" t="s"><v>2</v></c>
      <c r="C2" t="s"><v>3</v></c>
    </row>
    <row r="3">
      <c r="A3" t="s"><v>4</v></c>
      <c r="B3" t="s"><v>5</v></c>
      <c r="C3"><v>3.49</v></c>
    </row>
    <row r="4">
      <c r="A4" t="s"><v>6</v></c>
      <c r="B4" t="s"><v>7</v></c>
      <c r="C4" t="inlineStr"><is><t>R$ 5,99</t></is></c>
    </row>
    <row r="5">
      <c r="A5" t="s"><v>8</v></c>
      <c r="B5" t="s"><v>9</v></c>
      <c r="C5"><v>12.50</v></c>
    </row>
    <row r="6">
      <c r="A6" t="s"><v>10</v></c>
      <c r="B6" t="s"><v>11</v></c>
      <c r="C6"><v>8.90</v></c>
    </row>
    <row r="7">
      <c r="A7" t="s"><v>10</v></c>
      <c r="B7" t="s"><v>12</v></c>
      <c r="C7"><v>9.49</v></c>
    </row>
    <row r="8">
      <c r="A8" t="inlineStr"><is><t></t></is></c>
      <c r="B8" t="inlineStr"><is><t>LINHA COM F7 VAZIO</t></is></c>
      <c r="C8" t="inlineStr"><is><t>invalido</t></is></c>
    </row>
  </sheetData>
</worksheet>`;

  const sheet2Xml = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="inlineStr"><is><t>SKU</t></is></c>
      <c r="B1" t="inlineStr"><is><t>MERCADORIA</t></is></c>
      <c r="C1" t="inlineStr"><is><t>VALOR PROMOCIONAL</t></is></c>
    </row>
    <row r="2">
      <c r="A2" t="inlineStr"><is><t>001245</t></is></c>
      <c r="B2" t="inlineStr"><is><t>REPOLHO VERDE KG</t></is></c>
      <c r="C2"><v>2.79</v></c>
    </row>
  </sheetData>
</worksheet>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Ofertas Amanhã" sheetId="1" r:id="rId1"/>
    <sheet name="Hortifruti" sheetId="2" r:id="rId2"/>
  </sheets>
</workbook>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
</Relationships>`;

  return buildZip({
    'xl/workbook.xml': workbookXml,
    'xl/_rels/workbook.xml.rels': relsXml,
    'xl/sharedStrings.xml': sstXml,
    'xl/worksheets/sheet1.xml': sheet1Xml,
    'xl/worksheets/sheet2.xml': sheet2Xml,
  });
}

test('Excel (.xlsx): leitura de múltiplas abas, linha de cabeçalho, sugestão de colunas, F7 com zeros à esquerda e conflitos', () => {
  const buffer = buildSampleXlsx();
  const originalSnapshot = new Uint8Array(buffer.slice(0));
  const wb = parseXlsx(buffer, 'ofertas-amanha.xlsx');

  // Garante que o buffer original nunca foi mutado
  assert.deepEqual(new Uint8Array(buffer), originalSnapshot);
  assert.equal(wb.fileName, 'ofertas-amanha.xlsx');
  assert.equal(wb.sheets.length, 2);
  assert.equal(wb.sheets[0].name, 'Ofertas Amanhã');
  assert.equal(wb.sheets[1].name, 'Hortifruti');

  // Linha 2 (índice 1) contém o cabeçalho na aba 1
  const headerRowIndex = 1;
  const headers = wb.sheets[0].rows[headerRowIndex];
  const suggested = suggestColumnMapping(headers);
  assert.deepEqual(suggested, { f7Col: 0, descriptionCol: 1, priceCol: 2 });
  assert.equal(columnLetter(0), 'A');
  assert.equal(columnLetter(2), 'C');
  assert.equal(columnLetter(26), 'AA');

  const extraction = extractCampaignItemsFromSheet(wb.sheets[0], headerRowIndex, suggested);
  assert.equal(extraction.validCount, 3);
  assert.equal(extraction.invalidCount, 3); // 2 linhas conflitantes (005500) + 1 linha inválida
  assert.deepEqual(extraction.duplicateF7s, ['005500']);
  assert.deepEqual(extraction.conflictingF7s, ['005500']);

  const repolho = extraction.items.find(i => i.f7 === '001245');
  assert.ok(repolho);
  assert.equal(repolho.f7, '001245'); // preserva zeros à esquerda como string
  assert.equal(repolho.priceCents, 349);
  assert.equal(repolho.issues.length, 0);

  const banana = extraction.items.find(i => i.f7 === '000089');
  assert.ok(banana);
  assert.equal(banana.f7, '000089');
  assert.equal(banana.priceCents, 599);

  // Conversão exata de preços para centavos inteiros
  assert.equal(parseExcelPriceToCents('R$ 1.234,56'), 123456);
  assert.equal(parseExcelPriceToCents('2,99'), 299);
  assert.equal(parseExcelPriceToCents('12.90'), 1290);
  assert.throws(() => parseExcelPriceToCents(''), /vazio/);
  assert.throws(() => parseExcelPriceToCents('-2,99'), /negativo/);
});

test('Planilhas .xls e relatórios de ofertas: suporte a OpenXML .xls, texto CSV (.xls), HTML table (.xls) e detecção de cabeçalho do supermercado', () => {
  // 1. Arquivo .xls baseado em OpenXML/ZIP (exatamente o formato real emitido pelo ERP do supermercado)
  const zipBuffer = buildSampleXlsx();
  const wbXls = parseSpreadsheet(zipBuffer, 'quarta.quinta.verde.xls');
  assert.equal(wbXls.fileName, 'quarta.quinta.verde.xls');
  assert.equal(wbXls.sheets.length, 2);

  // 2. Arquivo .xls baseado em texto CSV delimitado por ponto-e-vírgula com cabeçalho de supermercado
  const csvText = [
    'SUPERMERCADO SOL EMITIDO EM: 10/11/2026',
    'RELACAO DE PRODUTOS DA PROMOCAO 1349',
    'FILIAIS: 01 02 03',
    'DIVULGACAO: 4',
    'COD.;DESCRICAO DO PRODUTO;PROMOCAO',
    '30001;ACUCAR CRISTAL BARRALCOOL 2KG;6,39',
    '7829;AMAC.ALPES 1,8L AZ INTENSO;7.59',
    '11403;AMAC.SOFT PLUS CONC.500ML ELEG;8.390000000000001',
    '005676;AMAC.VIDA 5L TRADICIONAL;12.99',
  ].join('\r\n');
  const encoder = new TextEncoder();
  const csvBuffer = encoder.encode(csvText).buffer;

  const wbCsv = parseXlsx(csvBuffer, 'relatorio_supermercado.xls');
  assert.equal(wbCsv.fileName, 'relatorio_supermercado.xls');
  assert.equal(wbCsv.sheets.length, 1);
  const rows = wbCsv.sheets[0].rows;
  assert.equal(rows.length, 9);

  // Detecção inteligente de cabeçalho varre até a linha 5 (índice 4)
  const headerIdx = detectHeaderRowIndex(rows);
  assert.equal(headerIdx, 4);
  assert.deepEqual(rows[headerIdx], ['COD.', 'DESCRICAO DO PRODUTO', 'PROMOCAO']);

  const mapping = suggestColumnMapping(rows[headerIdx]);
  assert.deepEqual(mapping, { f7Col: 0, descriptionCol: 1, priceCol: 2 });

  const extraction = extractCampaignItemsFromSheet(wbCsv.sheets[0], headerIdx, mapping);
  assert.equal(extraction.validCount, 4);
  assert.equal(extraction.invalidCount, 0);

  // Verificação de conversão e ponto flutuante IEEE-754 (8.390000000000001 -> 839 centavos = R$ 8,39)
  const itemFloat = extraction.items.find(i => i.f7 === '11403');
  assert.ok(itemFloat);
  assert.equal(itemFloat.priceCents, 839);
  assert.equal(itemFloat.description, 'AMAC.SOFT PLUS CONC.500ML ELEG');

  // Preservação de zeros à esquerda em códigos de produto F7
  const itemZero = extraction.items.find(i => i.f7 === '005676');
  assert.ok(itemZero);
  assert.equal(itemZero.f7, '005676');
  assert.equal(itemZero.priceCents, 1299);

  // 3. Arquivo .xls baseado em tabela HTML (<tr> e <td>)
  const htmlText = `<html><body><table>
    <tr><th>COD.</th><th>PRODUTO</th><th>PRECO</th></tr>
    <tr><td>1234</td><td>CAFE TORRADO 500G</td><td>14,90</td></tr>
  </table></body></html>`;
  const htmlBuffer = encoder.encode(htmlText).buffer;
  const wbHtml = parseXlsx(htmlBuffer, 'export_web.xls');
  assert.equal(wbHtml.sheets.length, 1);
  assert.equal(wbHtml.sheets[0].rows.length, 2);
  assert.deepEqual(wbHtml.sheets[0].rows[0], ['COD.', 'PRODUTO', 'PRECO']);
  assert.deepEqual(wbHtml.sheets[0].rows[1], ['1234', 'CAFE TORRADO 500G', '14,90']);

  // 4. Arquivo binário OLE2 legado (Excel 97-2003 puro) gera erro claro e explicativo
  const ole2Buffer = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]).buffer;
  assert.throws(
    () => parseXlsx(ole2Buffer, 'legado.xls'),
    /formato binário legado \(Excel 97-2003\)/
  );
});

test('Pastas de Ofertas: exibe edição no editor normal sem ação de variação', () => {
  const campaign = createCampaign('Ofertas da semana', '2026-11-17');
  const document = createDocument();
  document.product.productCode = '00123';
  const cartazPath = 'C:\\Cartazes\\origem.skcartaz';
  campaign.items.push({
    id: 'item-origem',
    rowNumber: 1,
    f7: '00123',
    description: 'MARCA ORIGINAL',
    scheduledPriceCents: 899,
    conflicting: false,
    issues: [],
    posters: [{
      cartazId: document.id,
      cartazPath,
      selected: true,
      copies: 1,
      status: 'preparado',
    }],
  });

  const html = renderToStaticMarkup(
    <OfferFolders
      libraryData={{
        root: 'C:\\Cartazes',
        entries: [{ name: 'origem.skcartaz', path: cartazPath, folder: false, content: serialize(document) }],
      }}
      run={() => {}}
      onPrintBatch={() => {}}
      onEditPoster={async () => {}}
      initialCampaigns={[campaign]}
      initialActiveId={campaign.id}
    />
  );
  assert.ok(html.includes('Editar cartaz'));
  assert.ok(!html.includes('Usar arte em outro produto'));
});

test('Pastas de Ofertas: oculta cópias idênticas de um cartaz em caminhos diferentes', () => {
  const campaign = createCampaign('Ofertas da semana', '2026-11-17');
  const original = createDocument();
  original.product.productCode = '30001';
  const copy = structuredClone(original);
  copy.id = crypto.randomUUID();
  copy.metadata.createdAt = '2026-11-01T00:00:00.000Z';
  copy.metadata.updatedAt = '2026-11-02T00:00:00.000Z';
  campaign.items.push({
    id: 'item-acucar',
    rowNumber: 1,
    f7: '30001',
    description: 'ACUCAR CRISTAL',
    scheduledPriceCents: 629,
    conflicting: false,
    issues: [],
    posters: [
      { cartazId: original.id, cartazPath: 'C:\\Cartazes\\original.skcartaz', selected: true, copies: 1, status: 'preparado' },
      { cartazId: copy.id, cartazPath: 'C:\\Cartazes\\copia.skcartaz', selected: true, copies: 1, status: 'preparado' },
    ],
  });
  const library = indexCartazes([
    { name: 'original.skcartaz', path: 'C:\\Cartazes\\original.skcartaz', folder: false, content: serialize(original) },
    { name: 'copia.skcartaz', path: 'C:\\Cartazes\\copia.skcartaz', folder: false, content: serialize(copy) },
  ]);

  const [view] = buildCampaignMatchViews(campaign, library);
  assert.equal(view.matchedPosters.length, 1);
  assert.equal(view.unlinkedLibraryPosters.length, 0);
});

test('Pastas de Ofertas: compara PSDs com textos não mapeados sem ocultar artes ou textos diferentes', () => {
  const campaign = createCampaign('Ofertas da semana', '2026-11-17');
  const original = createDocument();
  original.product = { name: 'ACUCAR MASCAVO', complement: 'SANTO ANTONIO', unit: '500G', priceCents: 1149, productCode: '11167' };
  const bounds = { left: 0, top: 0, right: 10, bottom: 10 };
  const pixel = 'data:image/png;base64,AA==';
  const artwork: ImportedArtwork = {
    kind: 'imported-psd',
    compatibility: 'ready',
    source: { fileName: 'original.psd', sha256: 'a'.repeat(64), sourcePath: 'C:\\original.psd' },
    canvas: { width: 100, height: 100, resolutionPpi: 150, fit: 'contain' },
    staticBackground: pixel,
    originalPreview: pixel,
    priceParts: [
      { role: 'whole', layerId: '1', bounds, color: '#000000' },
      { role: 'fraction', layerId: '2', bounds: { left: 20, top: 0, right: 30, bottom: 10 }, color: '#000000' },
    ],
    layers: [],
    warnings: [],
  };
  original.layout = { template: 'imported-psd', paper: 'A5', orientation: 'portrait', artwork };
  const copy = structuredClone(original);
  copy.id = crypto.randomUUID();
  copy.product = {
    name: 'ACUCAR MASCAVO STO ANTONIO 500G', complement: '', unit: 'UN',
    priceCents: 1149, productCode: '11167', validityText: '',
  };
  if (copy.layout.template !== 'imported-psd') throw new Error('PSD esperado.');
  copy.layout.artwork.source.sourcePath = 'C:\\outro\\original.psd';
  const paths = ['C:\\Cartazes\\original.skcartaz', 'C:\\Cartazes\\copia.skcartaz'];
  campaign.items.push({
    id: 'item-acucar', rowNumber: 1, f7: '11167', description: 'ACUCAR MASCAVO',
    scheduledPriceCents: 1099, conflicting: false, issues: [],
    posters: [original, copy].map((document, index) => ({
      cartazId: document.id, cartazPath: paths[index], selected: true, copies: 1, status: 'preparado',
    })),
  });
  const viewFor = (first: typeof original, second: typeof copy) => buildCampaignMatchViews(
    campaign,
    indexCartazes([first, second].map((document, index) => ({
      name: `${index}.skcartaz`, path: paths[index], folder: false, content: serialize(document),
    })))
  )[0];

  assert.equal(viewFor(original, copy).matchedPosters.length, 1);
  const otherArtwork = structuredClone(copy);
  if (otherArtwork.layout.template !== 'imported-psd') throw new Error('PSD esperado.');
  otherArtwork.layout.artwork.staticBackground = 'data:image/png;base64,AQ==';
  assert.equal(viewFor(original, otherArtwork).matchedPosters.length, 2);

  const mappedOriginal = structuredClone(original);
  const mappedCopy = structuredClone(copy);
  if (mappedOriginal.layout.template !== 'imported-psd' || mappedCopy.layout.template !== 'imported-psd') throw new Error('PSD esperado.');
  const titlePart = { role: 'title' as const, layerId: '3', bounds, color: '#000000' };
  mappedOriginal.layout.artwork.templateParts = [titlePart];
  mappedCopy.layout.artwork.templateParts = [titlePart];
  assert.equal(viewFor(mappedOriginal, mappedCopy).matchedPosters.length, 2);

  const validityOriginal = structuredClone(original);
  const validityCopy = structuredClone(copy);
  if (validityOriginal.layout.template !== 'imported-psd' || validityCopy.layout.template !== 'imported-psd') throw new Error('PSD esperado.');
  const validityPart = { role: 'validity' as const, layerId: '4', bounds, color: '#000000', originalText: 'ATÉ AMANHÃ' };
  validityOriginal.layout.artwork.priceParts.push(validityPart);
  validityCopy.layout.artwork.priceParts.push(validityPart);
  assert.equal(viewFor(validityOriginal, validityCopy).matchedPosters.length, 1);
  validityCopy.product.validityText = 'ATÉ HOJE';
  assert.equal(viewFor(validityOriginal, validityCopy).matchedPosters.length, 2);
});

test('Pastas de Ofertas: mostra cartaz exato da biblioteca ainda não vinculado à oferta', () => {
  const campaign = createCampaign('Ofertas da semana', '2026-11-17');
  const document = createDocument();
  document.product.name = 'ACUCAR MASCAVO ZAELI';
  document.product.complement = '500G';
  document.product.productCode = '15864';
  const cartazPath = 'C:\\Cartazes\\acucar-mascavo.skcartaz';
  campaign.items.push({
    id: 'item-acucar-mascavo',
    rowNumber: 10,
    f7: '15864',
    description: 'ACUCAR MASCAVO ZAELI 500G',
    scheduledPriceCents: 879,
    conflicting: false,
    issues: [],
    posters: [],
  });

  const html = renderToStaticMarkup(
    <OfferFolders
      libraryData={{
        root: 'C:\\Cartazes',
        entries: [{ name: 'acucar-mascavo.skcartaz', path: cartazPath, folder: false, content: serialize(document) }],
      }}
      run={() => {}}
      onPrintBatch={() => {}}
      initialCampaigns={[campaign]}
      initialActiveId={campaign.id}
    />
  );
  assert.ok(html.includes('Encontrado na biblioteca: ACUCAR MASCAVO ZAELI 500G'));
  assert.ok(html.includes('Vincular cartaz'));
});

test('Pastas de Ofertas: remove cartazes repetidos pelo mesmo caminho sem juntar arquivos distintos', () => {
  const campaign = createCampaign('Ofertas da semana', '2026-11-17');
  const document = createDocument();
  document.product.productCode = '30001';
  const path = 'C:\\Cartazes\\30001.skcartaz';
  campaign.items.push({
    id: 'item-duplicado',
    rowNumber: 8,
    f7: '30001',
    description: 'ACUCAR CRISTAL BARRALCOOL 2KG',
    scheduledPriceCents: 629,
    conflicting: false,
    issues: [],
    posters: [
      { cartazId: document.id, cartazPath: path, selected: true, copies: 1, status: 'impresso' },
      { cartazId: document.id, cartazPath: path.toLowerCase().replace(/\\/g, '/'), selected: true, copies: 1, status: 'preparado' },
    ],
  });
  const library = indexCartazes([{
    name: '30001.skcartaz',
    path,
    folder: false,
    content: serialize(document),
  }]);

  const view = buildCampaignMatchViews(campaign, library)[0];
  assert.equal(view.matchedPosters.length, 1);
  const synced = syncCampaignWithLibrary(campaign, library);
  assert.equal(synced.items[0].posters.length, 1);
  assert.equal(synced.items[0].posters[0].status, 'impresso');
});

test('Pastas de Ofertas: criação, associação por F7 (múltiplos cartazes e sem cartaz), preço futuro isolado e impressão parcial', () => {
  // Biblioteca simulada com 2 cartazes para o mesmo F7 001245 (clássico + PSD) e 1 para 000089
  const docClassic = createDocument();
  docClassic.id = '11111111-1111-4111-8111-111111111111';
  docClassic.product.name = 'REPOLHO VERDE';
  docClassic.product.complement = 'OFERTA KG';
  docClassic.product.productCode = '001245';
  docClassic.product.priceCents = 289; // Preço vigente na biblioteca: R$ 2,89

  const docPsd = createDocument();
  docPsd.id = '22222222-2222-4222-8222-222222222222';
  docPsd.product.name = 'REPOLHO VERDE ESPECIAL';
  docPsd.product.complement = 'ARTE PSD';
  docPsd.product.productCode = '001245';
  docPsd.product.priceCents = 299; // Preço vigente na biblioteca: R$ 2,99

  const docBanana = createDocument();
  docBanana.id = '33333333-3333-4333-8333-333333333333';
  docBanana.product.name = 'BANANA PRATA';
  docBanana.product.complement = 'KG';
  docBanana.product.productCode = '000089';
  docBanana.product.priceCents = 499; // Preço vigente na biblioteca: R$ 4,99

  const entries: Entry[] = [
    { name: 'repolho-classico.skcartaz', path: 'C:\\Cartazes\\repolho-classico.skcartaz', folder: false, content: serialize(docClassic) },
    { name: 'repolho-psd.skcartaz', path: 'C:\\Cartazes\\repolho-psd.skcartaz', folder: false, content: serialize(docPsd) },
    { name: 'banana.skcartaz', path: 'C:\\Cartazes\\banana.skcartaz', folder: false, content: serialize(docBanana) },
  ];
  const libIndex = indexCartazes(entries);

  // 1. Criar pasta de ofertas
  let campaign = createCampaign('Ofertas de Amanhã', '2026-10-27');
  assert.equal(campaign.name, 'Ofertas de Amanhã');
  assert.equal(campaign.campaignDate, '2026-10-27');
  assert.equal(campaign.archived, false);

  // 2. Importar Excel na pasta
  const wb = parseXlsx(buildSampleXlsx(), 'ofertas-amanha.xlsx');
  const extraction = extractCampaignItemsFromSheet(wb.sheets[0], 1, { f7Col: 0, descriptionCol: 1, priceCol: 2 });
  campaign = applyExcelToCampaign(campaign, extraction, libIndex, {
    fileName: wb.fileName,
    sheetName: wb.sheets[0].name,
    headerRowIndex: 1,
    mapping: { f7Col: 0, descriptionCol: 1, priceCol: 2 },
  });

  assert.equal(campaign.items.length, 3); // 001245, 000089, 999999
  const views = buildCampaignMatchViews(campaign, libIndex);

  // Verifica que F7 001245 vinculou 2 cartazes da biblioteca
  const repolhoView = views.find(v => v.item.f7 === '001245')!;
  assert.equal(repolhoView.matchedPosters.length, 2);
  assert.equal(repolhoView.missingPoster, false);
  assert.equal(repolhoView.item.scheduledPriceCents, 349);

  // Verifica que o preço futuro é projetado na prévia SEM alterar os documentos da biblioteca
  const scheduledDoc = buildScheduledDocument(docClassic, repolhoView.item.scheduledPriceCents);
  const scheduledPoster = buildScheduledPoster(docClassic, repolhoView.item.scheduledPriceCents);
  assert.equal(scheduledDoc.product.priceCents, 349);
  assert.equal(scheduledPoster.price, '3,49');
  assert.equal(docClassic.product.priceCents, 289); // Biblioteca permanece intacta!
  assert.equal(docPsd.product.priceCents, 299); // Biblioteca permanece intacta!

  // Verifica produto sem cartaz (999999)
  const missingView = views.find(v => v.item.f7 === '999999')!;
  assert.equal(missingView.missingPoster, true);
  assert.equal(missingView.matchedPosters.length, 0);

  // 3. Editar preço futuro manualmente
  campaign = updateScheduledPrice(campaign, repolhoView.item.id, 379);
  assert.equal(campaign.items.find(i => i.f7 === '001245')!.scheduledPriceCents, 379);
  assert.equal(docClassic.product.priceCents, 289); // Biblioteca segue intacta

  // 4. Selecionar cópias e confirmar impressão em partes
  campaign = updatePosterSelection(campaign, repolhoView.item.id, 'C:\\Cartazes\\repolho-classico.skcartaz', {
    copies: 3,
    selected: true,
  });
  const updatedRepolho = campaign.items.find(i => i.f7 === '001245')!;
  assert.equal(updatedRepolho.posters[0].copies, 3);
  assert.equal(updatedRepolho.posters[0].status, 'preparado');

  // Imprime Parte 1 (somente o primeiro cartaz do repolho)
  const part1Key = `${updatedRepolho.id}::c:\\cartazes\\repolho-classico.skcartaz`;
  campaign = confirmBatchPrinted(campaign, new Set([part1Key]));
  assert.equal(campaign.items.find(i => i.f7 === '001245')!.posters[0].status, 'impresso');
  assert.ok(campaign.items.find(i => i.f7 === '001245')!.posters[0].printedAt);
  // O segundo cartaz continua preparado para a Parte 2
  assert.equal(campaign.items.find(i => i.f7 === '001245')!.posters[1].status, 'preparado');

  // 5. Renomear, duplicar e arquivar pasta
  const renamed = renameCampaign(campaign, 'Ofertas Quarta-Feira', '2026-10-28');
  assert.equal(renamed.name, 'Ofertas Quarta-Feira');
  assert.equal(renamed.campaignDate, '2026-10-28');

  const duplicated = duplicateCampaign(renamed, 'Ofertas Quinta-Feira');
  assert.notEqual(duplicated.id, renamed.id);
  assert.equal(duplicated.name, 'Ofertas Quinta-Feira');
  // Na pasta duplicada, o status de impressão volta para preparado para nova campanha
  assert.equal(duplicated.items.find(i => i.f7 === '001245')!.posters[0].status, 'preparado');
  // Na pasta original, permanece impresso (pastas independentes)
  assert.equal(renamed.items.find(i => i.f7 === '001245')!.posters[0].status, 'impresso');

  const archived = archiveCampaign(renamed, true);
  assert.equal(archived.archived, true);

  // 6. Sincronizar novo cartaz adicionado posteriormente à biblioteca
  const docNovo = createDocument();
  docNovo.id = '44444444-4444-4444-8444-444444444444';
  docNovo.product.name = 'PRODUTO AGORA COM CARTAZ';
  docNovo.product.productCode = '999999';
  const syncedIndex = indexCartazes([
    ...entries,
    { name: 'novo.skcartaz', path: 'C:\\Cartazes\\novo.skcartaz', folder: false, content: serialize(docNovo) },
  ]);
  const synced = syncCampaignWithLibrary(archived, syncedIndex);
  assert.equal(synced.items.find(i => i.f7 === '999999')!.posters.length, 1);
});

test('Persistência IPC de Pastas de Ofertas e renderização da aba Pastas de Ofertas', async () => {
  const descriptors = ['window', 'isTauri'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { crypto: globalThis.crypto } });
  Object.defineProperty(globalThis, 'isTauri', { configurable: true, value: true });
  const store = new Map<string, OfferCampaign>();
  mockIPC((cmd, args: any) => {
    if (cmd === 'offer_campaigns') {
      const req = args.request;
      if (req.action === 'list') {
        return { campaigns: [...store.values()], errors: [] };
      }
      if (req.action === 'save') {
        const parsed = JSON.parse(req.content) as OfferCampaign;
        store.set(parsed.id, parsed);
        return parsed;
      }
      if (req.action === 'delete') {
        return store.delete(req.id);
      }
    }
    return null;
  });

  try {
    const c1 = createCampaign('Especial Fim de Semana', '2026-10-31');
    const saved = await saveCampaign(c1);
    assert.equal(saved.id, c1.id);

    const listed = await listCampaigns();
    assert.equal(listed.campaigns.length, 1);
    assert.equal(listed.campaigns[0].name, 'Especial Fim de Semana');

    const deleted = await deleteCampaign(c1.id);
    assert.equal(deleted, true);
    assert.equal((await listCampaigns()).campaigns.length, 0);

    const html = renderToStaticMarkup(
      <OfferFolders libraryData={null} run={() => {}} onPrintBatch={() => {}} />
    );
    assert.ok(html.includes('Pastas de Ofertas'));
    assert.ok(html.includes('Criar Pasta de Ofertas'));

    const htmlWithCampaign = renderToStaticMarkup(
      <OfferFolders libraryData={null} run={() => {}} onPrintBatch={() => {}} initialCampaigns={[c1]} initialActiveId={c1.id} />
    );
    assert.ok(htmlWithCampaign.includes('Excluir pasta'));
  } finally {
    clearMocks();
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('Sprint 06.1: Importação PSD diretamente na Pasta de Ofertas (exemplo F7 25037 — FLV.ABÓBORA KG CABOTIÁ — R$ 2,89)', () => {
  // 1. Sugestão de metadados a partir da descrição do Excel sem sobrescrever camadas reais do PSD
  const suggestion = suggestFromExcelDescription('FLV.ABÓBORA KG CABOTIÁ');
  assert.deepEqual(suggestion, { name: 'ABÓBORA', complement: 'CABOTIÁ', unit: 'KG' });

  // 2. Criar campanha e importar planilha contendo o item de exemplo 25037 (e um item com zeros à esquerda 0025037)
  let campaign = createCampaign('Ofertas Hortifruti', '2026-10-27');
  const sheet = {
    name: 'FLV',
    rows: [
      ['F7', 'DESCRIÇÃO', 'PREÇO OFERTA'],
      ['25037', 'FLV.ABÓBORA KG CABOTIÁ', '2,89'],
      ['0025037', 'PRODUTO COM ZEROS À ESQUERDA KG', '4,59'],
    ],
  };
  const extraction = extractCampaignItemsFromSheet(sheet, 0, { f7Col: 0, descriptionCol: 1, priceCol: 2 });
  assert.equal(extraction.validCount, 2);

  // Biblioteca inicialmente vazia -> ambos os produtos ficam "Sem cartaz"
  let libraryEntries: Entry[] = [];
  campaign = applyExcelToCampaign(campaign, extraction, indexCartazes(libraryEntries), {
    fileName: 'flv.xlsx',
    sheetName: 'FLV',
    headerRowIndex: 0,
    mapping: { f7Col: 0, descriptionCol: 1, priceCol: 2 },
  });

  let views = buildCampaignMatchViews(campaign, indexCartazes(libraryEntries));
  const aboboraBefore = views.find(v => v.item.f7 === '25037')!;
  const zeroBefore = views.find(v => v.item.f7 === '0025037')!;
  assert.equal(aboboraBefore.missingPoster, true);
  assert.equal(zeroBefore.missingPoster, true);
  assert.equal(aboboraBefore.item.scheduledPriceCents, 289);

  // 3. Contexto transmitido ao abrir o importador PSD a partir da linha "Sem cartaz"
  const offerContext: PsdImportOfferContext = {
    folderId: campaign.id,
    offerItemId: aboboraBefore.item.id,
    productCode: aboboraBefore.item.f7,
    description: aboboraBefore.item.description,
    futurePriceCents: aboboraBefore.item.scheduledPriceCents,
  };
  const modalHtml = renderToStaticMarkup(
    <PsdImport offerContext={offerContext} close={() => {}} saved={async () => {}} />
  );
  assert.ok(modalHtml.includes('Importar arte PSD para Pasta de Ofertas'));
  assert.ok(modalHtml.includes('25037'));
  assert.ok(modalHtml.includes('FLV.ABÓBORA KG CABOTIÁ'));
  assert.ok(modalHtml.includes('R$ 2,89'));

  // Importação normal pela biblioteca continua funcionando sem offerContext
  const normalModalHtml = renderToStaticMarkup(
    <PsdImport close={() => {}} saved={async () => {}} />
  );
  assert.ok(normalModalHtml.includes('Importar arte PSD'));
  assert.ok(!normalModalHtml.includes('Vinculando ao item da oferta'));

  // 4. Cancelar importação mantém a linha como "Sem cartaz" e dados intactos
  assert.equal(campaign.items.find(i => i.f7 === '25037')!.posters.length, 0);

  // 5. Simular salvamento de arte PSD com preço base 3,99 no PSD e F7 25037
  const savedPsdDoc = createDocument();
  savedPsdDoc.id = '77777777-7777-4777-8777-777777777777';
  savedPsdDoc.product.name = 'ABÓBORA';
  savedPsdDoc.product.complement = 'CABOTIÁ';
  savedPsdDoc.product.unit = 'KG';
  savedPsdDoc.product.productCode = '25037';
  savedPsdDoc.product.priceCents = 399; // Preço base salvo na biblioteca (extraído da arte PSD)
  const savedPath = 'C:\\Cartazes\\Hortifruti\\abobora-cabotia.skcartaz';

  libraryEntries = [
    ...libraryEntries,
    { name: 'abobora-cabotia.skcartaz', path: savedPath, folder: false, content: serialize(savedPsdDoc) },
  ];

  // Vincular à pasta de ofertas
  campaign = linkSavedPosterToCampaignItem(campaign, aboboraBefore.item.id, savedPath, savedPsdDoc);
  // Cliques repetidos não criam registros duplicados
  campaign = linkSavedPosterToCampaignItem(campaign, aboboraBefore.item.id, savedPath, savedPsdDoc);
  assert.equal(campaign.items.find(i => i.f7 === '25037')!.posters.length, 1);

  // 6. Verificar estado atualizado da Pasta de Ofertas e separação entre Preço da Biblioteca (3,99) e Preço Futuro (2,89)
  views = buildCampaignMatchViews(campaign, indexCartazes(libraryEntries));
  const aboboraAfter = views.find(v => v.item.f7 === '25037')!;
  assert.equal(aboboraAfter.missingPoster, false);
  assert.equal(aboboraAfter.matchedPosters.length, 1);
  assert.equal(aboboraAfter.matchedPosters[0].state.status, 'preparado');
  assert.equal(aboboraAfter.matchedPosters[0].state.selected, true);
  assert.equal(aboboraAfter.matchedPosters[0].state.copies, 1);
  assert.equal(aboboraAfter.matchedPosters[0].currentPriceCents, 399); // Preço base na biblioteca: R$ 3,99
  assert.equal(aboboraAfter.item.scheduledPriceCents, 289); // Preço futuro na oferta: R$ 2,89
  assert.equal(aboboraAfter.matchedPosters[0].scheduledDocument?.product.priceCents, 289); // Prévia/impressão usa R$ 2,89!
  assert.equal(savedPsdDoc.product.priceCents, 399); // Documento da biblioteca permanece intacto!

  // 7. Testar também preservação de F7 com zeros à esquerda ("0025037")
  const savedZeroDoc = createDocument();
  savedZeroDoc.id = '88888888-8888-4888-8888-888888888888';
  savedZeroDoc.product.productCode = '0025037';
  savedZeroDoc.product.priceCents = 499;
  const zeroPath = 'C:\\Cartazes\\Hortifruti\\zero-left.skcartaz';
  libraryEntries.push({ name: 'zero-left.skcartaz', path: zeroPath, folder: false, content: serialize(savedZeroDoc) });
  campaign = linkSavedPosterToCampaignItem(campaign, zeroBefore.item.id, zeroPath, savedZeroDoc);

  const zeroAfter = buildCampaignMatchViews(campaign, indexCartazes(libraryEntries)).find(v => v.item.f7 === '0025037')!;
  assert.equal(zeroAfter.missingPoster, false);
  assert.equal(zeroAfter.matchedPosters[0].libraryCartaz?.document.product.productCode, '0025037');
});

test('Pastas de Ofertas: desvinculação de cartaz, remoção de linhas redundantes e renomeação de sabores', () => {
  let campaign = createCampaign('Campanha Fim de Semana', '2026-11-20');
  campaign.items = [
    {
      id: 'item-sukita-laranja',
      rowNumber: 1,
      f7: '12345',
      description: 'REFRIGERANTE SUKITA LARANJA 2L',
      scheduledPriceCents: 699,
      conflicting: false,
      issues: [],
      posters: [],
    },
    {
      id: 'item-sukita-uva',
      rowNumber: 2,
      f7: '12346',
      description: 'REFRIGERANTE SUKITA UVA 2L',
      scheduledPriceCents: 699,
      conflicting: false,
      issues: [],
      posters: [],
    },
    {
      id: 'item-sukita-limao',
      rowNumber: 3,
      f7: '12347',
      description: 'REFRIGERANTE SUKITA LIMAO 2L',
      scheduledPriceCents: 699,
      conflicting: false,
      issues: [],
      posters: [],
    },
  ];

  // 1. Simula vincular um cartaz por engano no item de sukita laranja
  const dummyDoc = createDocument();
  dummyDoc.id = 'cartaz-sukita-doc';
  dummyDoc.product.name = 'SUKITA';
  dummyDoc.product.complement = 'SABORES';
  dummyDoc.product.productCode = '12345';
  const dummyPath = 'C:\\Skalee\\Cartazes\\Bebidas\\sukita.skcartaz';

  campaign = linkSavedPosterToCampaignItem(campaign, 'item-sukita-laranja', dummyPath, dummyDoc);
  assert.equal(campaign.items[0].posters.length, 1);
  assert.equal(campaign.items[0].posters[0].cartazPath, dummyPath);

  // 2. Desvincula o cartaz vinculado por engano
  campaign = unlinkPosterFromCampaignItem(campaign, 'item-sukita-laranja', dummyPath);
  assert.equal(campaign.items[0].posters.length, 0);

  // 3. O usuário remove as linhas redundantes de uva e limão para imprimir apenas um cartaz de SABORES
  campaign = removeCampaignItem(campaign, 'item-sukita-uva');
  campaign = removeCampaignItem(campaign, 'item-sukita-limao');
  assert.equal(campaign.items.length, 1);
  assert.equal(campaign.items[0].f7, '12345');

  // 4. Renomeia o produto restante para consolidar como SABORES
  campaign = updateCampaignItemDescription(campaign, 'item-sukita-laranja', 'REFRIGERANTE SUKITA 2L SABORES');
  assert.equal(campaign.items[0].description, 'REFRIGERANTE SUKITA 2L SABORES');
});

test('Correção de preços decimais e camadas PSD: R$ 19,89 vs R$ 89,19 (F7 38340 — ARROZ RAMPINELLI 5KG), R$ 8,99, R$ 10,90 e R$ 0,99', () => {
  // 1. Validar todos os casos exigidos de conversão de preços para centavos inteiros e formatação
  const testCases: { inputs: string[]; expectedCents: number; expectedBr: string; expectedParts: { whole: string; fraction: string } }[] = [
    {
      inputs: ['19,89', 'R$ 19,89', '19.89', '19.890000000000001'],
      expectedCents: 1989,
      expectedBr: '19,89',
      expectedParts: { whole: '19', fraction: '89' },
    },
    {
      inputs: ['89,19', 'R$ 89,19', '89.19', '89.189999999999998'],
      expectedCents: 8919,
      expectedBr: '89,19',
      expectedParts: { whole: '89', fraction: '19' },
    },
    {
      inputs: ['8,99', 'R$ 8,99', '8.99', '8.9900000000000002'],
      expectedCents: 899,
      expectedBr: '8,99',
      expectedParts: { whole: '8', fraction: '99' },
    },
    {
      inputs: ['10,90', 'R$ 10,90', '10.9', '10.90'],
      expectedCents: 1090,
      expectedBr: '10,90',
      expectedParts: { whole: '10', fraction: '90' },
    },
    {
      inputs: ['0,99', 'R$ 0,99', '0.99', '0.98999999999999999'],
      expectedCents: 99,
      expectedBr: '0,99',
      expectedParts: { whole: '0', fraction: '99' },
    },
  ];

  for (const tc of testCases) {
    for (const raw of tc.inputs) {
      assert.equal(parseExcelPriceToCents(raw), tc.expectedCents, `Falha ao converter "${raw}"`);
    }
    assert.equal(formatCentsBr(tc.expectedCents), tc.expectedBr);
    assert.deepEqual(splitCentsToParts(tc.expectedCents), tc.expectedParts);
  }

  // 2. Reproduzir exatamente o caso do F7 38340 (ARROZ RAMPINELLI 5KG) onde no PSD a camada "89" (centavos, direita, left=654)
  // aparece na árvore antes da camada "19" (reais, esquerda, left=46)
  const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const invertedArrozArtwork: ImportedArtwork = {
    kind: 'imported-psd',
    compatibility: 'ready',
    source: { fileName: 'arroz rampinelli 5kg tipo1.psd', sha256: 'a'.repeat(64) },
    canvas: { width: 1180, height: 1767, resolutionPpi: 150, fit: 'contain' },
    staticBackground: pixel,
    originalPreview: pixel,
    priceParts: [
      // Mapeamento invertido antigo: role='whole' na camada da direita (left: 654, originalText: '89')
      { role: 'whole', layerId: '9', bounds: { left: 654, top: 853, right: 1120, bottom: 1388 }, fontFamily: 'Zullia', originalText: '89', color: '#c84724' },
      // Mapeamento invertido antigo: role='fraction' na camada da esquerda (left: 46, originalText: '19')
      { role: 'fraction', layerId: '10', bounds: { left: 46, top: 820, right: 631, bottom: 1701 }, fontFamily: 'Zullia', originalText: '19', color: '#c84724' },
      { role: 'decimal', layerId: '8', bounds: { left: 657, top: 1448, right: 719, bottom: 1584 }, fontFamily: 'Zullia', originalText: ',', color: '#c84724' },
      { role: 'fractionRule', layerId: '7', bounds: { left: 663, top: 1407, right: 1071, bottom: 1435 }, color: '#c84724' },
    ],
    layers: [
      { id: '9', name: '89', type: 'text', visible: true, depth: 0, text: '89', font: 'Zullia', bounds: { left: 654, top: 853, right: 1120, bottom: 1388 } },
      { id: '10', name: '19', type: 'text', visible: true, depth: 0, text: '19', font: 'Zullia', bounds: { left: 46, top: 820, right: 631, bottom: 1701 } },
    ],
    warnings: [],
  };

  // Detecta inversão geométrica entre Reais e Centavos
  assert.equal(hasInvertedPsdPriceParts(invertedArrozArtwork), true);

  // Documento com mapeamento invertido salvo anteriormente
  const docArrozInvertido = createDocument();
  docArrozInvertido.product.name = 'ARROZ';
  docArrozInvertido.product.complement = 'RAMPINELLI';
  docArrozInvertido.product.productCode = '38340';
  docArrozInvertido.product.priceCents = 8919;
  docArrozInvertido.layout = { template: 'imported-psd', paper: 'A5', orientation: 'portrait', artwork: invertedArrozArtwork };

  // Validação antes de imprimir detecta divergência (19,89 -> 89,19) e sinaliza o produto
  const inspectionBefore = inspectScheduledPriceApplication(docArrozInvertido, 1989);
  assert.equal(inspectionBefore.hasInvertedLayers, true);
  assert.equal(inspectionBefore.appliedPriceCents, 8919);
  assert.ok(inspectionBefore.priceMismatchReason?.includes('Reais e Centavos estão invertidos'));
  assert.ok(inspectionBefore.priceMismatchReason?.includes('19,89'));
  assert.ok(inspectionBefore.priceMismatchReason?.includes('89,19'));

  // Normalização e reparo corrigem os papéis (layer 10 à esquerda vira 'whole', layer 9 à direita vira 'fraction') e restauram 1989 centavos (R$ 19,89)
  const normalizedParts = normalizePsdPriceParts(invertedArrozArtwork);
  assert.equal(normalizedParts.find(p => p.role === 'whole')?.layerId, '10');
  assert.equal(normalizedParts.find(p => p.role === 'fraction')?.layerId, '9');

  const repaired = repairInvertedPsdArtwork(invertedArrozArtwork);
  assert.equal(repaired.correctedPriceCents, 1989);
  assert.equal(hasInvertedPsdPriceParts(repaired.artwork), false);

  const docArrozCorrigido = structuredClone(docArrozInvertido);
  docArrozCorrigido.product.priceCents = repaired.correctedPriceCents!;
  docArrozCorrigido.layout = { template: 'imported-psd', paper: 'A5', orientation: 'portrait', artwork: repaired.artwork };

  // Após a correção, todos os preços (R$ 19,89, R$ 89,19, R$ 8,99, R$ 10,90 e R$ 0,99) passam sem divergência
  for (const tc of testCases) {
    const check = inspectScheduledPriceApplication(docArrozCorrigido, tc.expectedCents);
    assert.equal(check.hasInvertedLayers, false);
    assert.equal(check.priceMismatchReason, null, `Erro inesperado para ${tc.expectedBr}: ${check.priceMismatchReason}`);
    assert.equal(check.appliedPriceCents, tc.expectedCents);
  }
});

test('Pareamento de artes PSD na Pasta de Ofertas: F7 exato, descrição parecida (normalização de acentos e stopwords), ausência e ambiguidade de candidatos', () => {
  // 1. Teste de detecção de F7 exato no nome do arquivo PSD e distinção de zeros à esquerda
  assert.equal(matchesExactF7InFilename('25037', '25037 - abobora cabotia.psd'), true);
  assert.equal(matchesExactF7InFilename('001245', 'F7_001245_repolho_verde.psd'), true);
  assert.equal(matchesExactF7InFilename('001245', '1245_repolho_verde.psd'), false);
  assert.equal(matchesExactF7InFilename('25037', '0025037_abobora.psd'), false);
  assert.equal(matchesExactF7InFilename('5', 'arroz rampinelli 5kg [A5].psd'), false);

  // 2. Teste de normalização de acentos e remoção de palavras comuns / unidades
  assert.deepEqual(
    extractMeaningfulDescriptionTokens('FLV.ABÓBORA DE CABOTIÁ KG PARA OFERTA'),
    ['abobora', 'cabotia']
  );
  assert.deepEqual(
    extractMeaningfulDescriptionTokens('AÇÚCAR CRISTAL BARRÁLCOOL 2KG COM DESCONTO'),
    ['acucar', 'cristal', 'barralcool', 'desconto']
  );

  // 3. Montar campanha com 5 produtos cobrindo todos os cenários:
  // - Item 1 (F7 38340): F7 exato único -> confiável
  // - Item 2 (F7 25037): Sem F7 no arquivo, mas descrição parecida com acentos -> requer revisão
  // - Item 3 (F7 001245): Múltiplos candidatos com mesmo F7 -> ambíguo
  // - Item 4 (F7 77889): Múltiplos candidatos por descrição parecida -> ambíguo
  // - Item 5 (F7 999999): Sem nenhum PSD candidato -> sem sugestão
  let campaign = createCampaign('Campanha Fim de Semana', '2026-11-20');
  const sheet = {
    name: 'Ofertas',
    rows: [
      ['F7', 'DESCRIÇÃO', 'PREÇO OFERTA'],
      ['38340', 'ARROZ RAMPINELLI TIPO 1 5KG', '19,89'],
      ['25037', 'FLV.ABÓBORA KG CABOTIÁ', '2,89'],
      ['001245', 'REPOLHO VERDE KG', '3,49'],
      ['77889', 'CERVEJA CORONA EXTRA 350ML', '4,99'],
      ['999999', 'DETERGENTE NEUTRO INEXISTENTE 500ML', '1,99'],
    ],
  };
  const extraction = extractCampaignItemsFromSheet(sheet, 0, { f7Col: 0, descriptionCol: 1, priceCol: 2 });
  campaign = applyExcelToCampaign(campaign, extraction, [], {
    fileName: 'campanha.xlsx',
    sheetName: 'Ofertas',
    headerRowIndex: 0,
    mapping: { f7Col: 0, descriptionCol: 1, priceCol: 2 },
  });

  const scannedPsds: ScannedPsdEntry[] = [
    { name: 'F7 38340 - arroz outro nome.psd', path: 'C:\\PSDs\\38340.psd', size: 1024 * 1024 },
    { name: 'arroz rampinelli 5kg sem f7.psd', path: 'C:\\PSDs\\arroz_desc.psd', size: 1024 * 1024 },
    { name: 'abobora cabotia oferta.psd', path: 'C:\\PSDs\\abobora.psd', size: 1024 * 1024 },
    { name: '001245 - repolho verde a5.psd', path: 'C:\\PSDs\\repolho_a5.psd', size: 1024 * 1024 },
    { name: '001245 - repolho verde a6.psd', path: 'C:\\PSDs\\repolho_a6.psd', size: 1024 * 1024 },
    { name: 'cerveja corona extra lata.psd', path: 'C:\\PSDs\\corona_lata.psd', size: 1024 * 1024 },
    { name: 'cerveja corona extra long neck.psd', path: 'C:\\PSDs\\corona_ln.psd', size: 1024 * 1024 },
  ];

  const suggestions = buildCampaignPsdSuggestions(campaign, scannedPsds);
  assert.equal(suggestions.length, 5);

  // Item 1 (38340): Prioriza F7 exato sobre arquivo com descrição parecida
  const sugArroz = suggestions.find(s => s.item.f7 === '38340')!;
  assert.equal(sugArroz.reason, 'f7-exact');
  assert.equal(sugArroz.reasonLabel, 'F7 exato');
  assert.equal(sugArroz.ambiguous, false);
  assert.equal(sugArroz.candidates.length, 1);
  assert.equal(sugArroz.recommendedPsd?.path, 'C:\\PSDs\\38340.psd');
  assert.equal(sugArroz.autoSelectForBatch, true);

  // Item 2 (25037): Sugestão por descrição parecida (normalizando acentos de ABÓBORA CABOTIÁ e ignorando FLV/KG)
  const sugAbobora = suggestions.find(s => s.item.f7 === '25037')!;
  assert.equal(sugAbobora.reason, 'description-similar');
  assert.equal(sugAbobora.reasonLabel, 'Descrição parecida');
  assert.equal(sugAbobora.ambiguous, false);
  assert.equal(sugAbobora.recommendedPsd?.path, 'C:\\PSDs\\abobora.psd');
  assert.deepEqual(sugAbobora.candidates[0].matchedTerms, ['abobora', 'cabotia']);
  // Não deve ser marcado automaticamente para lote sem revisão explícita!
  assert.equal(sugAbobora.autoSelectForBatch, false);

  // Item 3 (001245): Múltiplos candidatos com o mesmo F7 -> ambíguo
  const sugRepolho = suggestions.find(s => s.item.f7 === '001245')!;
  assert.equal(sugRepolho.reason, 'f7-exact');
  assert.equal(sugRepolho.reasonLabel, 'F7 exato');
  assert.equal(sugRepolho.ambiguous, true);
  assert.equal(sugRepolho.candidates.length, 2);
  assert.equal(sugRepolho.recommendedPsd, null);
  assert.equal(sugRepolho.autoSelectForBatch, false);
  assert.ok(sugRepolho.ambiguityReason?.includes('Mais de um arquivo PSD (2)'));

  // Item 4 (77889): Múltiplos candidatos por descrição parecida -> ambíguo
  const sugCorona = suggestions.find(s => s.item.f7 === '77889')!;
  assert.equal(sugCorona.reason, 'description-similar');
  assert.equal(sugCorona.reasonLabel, 'Descrição parecida');
  assert.equal(sugCorona.ambiguous, true);
  assert.equal(sugCorona.candidates.length, 2);
  assert.equal(sugCorona.recommendedPsd, null);
  assert.equal(sugCorona.autoSelectForBatch, false);

  // Item 5 (999999): Sem sugestão
  const sugInexistente = suggestions.find(s => s.item.f7 === '999999')!;
  assert.equal(sugInexistente.reason, 'no-suggestion');
  assert.equal(sugInexistente.reasonLabel, 'Sem sugestão');
  assert.equal(sugInexistente.ambiguous, false);
  assert.equal(sugInexistente.candidates.length, 0);
  assert.equal(sugInexistente.recommendedPsd, null);
  assert.equal(sugInexistente.autoSelectForBatch, false);
});

test('Pareamento PSD: revisão, confirmação em lote, separação de preços (biblioteca vs oferta) e relato claro de erros parciais', async () => {
  let campaign = createCampaign('Ofertas Quarta', '2026-11-21');
  const sheet = {
    name: 'Ofertas',
    rows: [
      ['F7', 'DESCRIÇÃO', 'PREÇO OFERTA'],
      ['38340', 'ARROZ RAMPINELLI 5KG', '19,89'],
      ['25037', 'FLV.ABÓBORA KG CABOTIÁ', '2,89'],
      ['001245', 'REPOLHO VERDE KG', '3,49'],
      ['999999', 'PRODUTO SEM SUGESTÃO', '9,99'],
    ],
  };
  const extraction = extractCampaignItemsFromSheet(sheet, 0, { f7Col: 0, descriptionCol: 1, priceCol: 2 });
  campaign = applyExcelToCampaign(campaign, extraction, [], {
    fileName: 'quarta.xlsx',
    sheetName: 'Ofertas',
    headerRowIndex: 0,
    mapping: { f7Col: 0, descriptionCol: 1, priceCol: 2 },
  });

  const scannedPsds: ScannedPsdEntry[] = [
    { name: '38340 - arroz rampinelli.psd', path: 'C:\\PSDs\\38340.psd', size: 2048 },
    { name: 'abobora cabotia.psd', path: 'C:\\PSDs\\abobora.psd', size: 2048 },
    { name: '001245 - repolho a5.psd', path: 'C:\\PSDs\\repolho_a5.psd', size: 2048 },
    { name: '001245 - repolho a6.psd', path: 'C:\\PSDs\\repolho_a6.psd', size: 2048 },
  ];

  const suggestions = buildCampaignPsdSuggestions(campaign, scannedPsds);
  const selections = buildInitialPsdPairingSelections(suggestions);

  // 1. Antes da revisão manual: o resumo de confirmação em lote inclui APENAS o F7 exato não ambíguo (38340)
  // Sugestão apenas por descrição (25037) e ambígua com 2 candidatos (001245) NÃO entram silenciosamente!
  const summaryDefault = buildPsdBatchConfirmationSummary(suggestions, selections, scannedPsds);
  assert.equal(summaryDefault.toLink.length, 1);
  assert.equal(summaryDefault.toLink[0].item.f7, '38340');
  assert.equal(summaryDefault.exactF7Count, 1);
  assert.equal(summaryDefault.reviewedManualOrDescriptionCount, 0);
  assert.equal(summaryDefault.skippedAmbiguousOrUnreviewedCount, 2); // 25037 (descrição) + 001245 (ambíguo)
  assert.equal(summaryDefault.skippedNoSuggestionCount, 1); // 999999

  // Mesmo que alguém tente forçar includedInBatch=true sem reviewedByUser=true em item de descrição, o guard bloqueia
  const aboboraItem = campaign.items.find(i => i.f7 === '25037')!;
  const unreviewedAttempt = {
    ...selections,
    [aboboraItem.id]: {
      psdPath: 'C:\\PSDs\\abobora.psd',
      includedInBatch: true,
      reviewedByUser: false,
    },
  };
  assert.equal(buildPsdBatchConfirmationSummary(suggestions, unreviewedAttempt, scannedPsds).toLink.length, 1);

  // 2. Usuário revisa explicitamente a sugestão por descrição (25037) e escolhe manualmente um candidato para o ambíguo (001245)
  const repolhoItem = campaign.items.find(i => i.f7 === '001245')!;
  const reviewedSelections = {
    ...selections,
    [aboboraItem.id]: {
      psdPath: 'C:\\PSDs\\abobora.psd',
      includedInBatch: true,
      reviewedByUser: true,
    },
    [repolhoItem.id]: {
      psdPath: 'C:\\PSDs\\repolho_a6.psd',
      includedInBatch: true,
      reviewedByUser: true,
    },
  };

  const summaryReviewed = buildPsdBatchConfirmationSummary(suggestions, reviewedSelections, scannedPsds);
  assert.equal(summaryReviewed.toLink.length, 3);
  assert.equal(summaryReviewed.exactF7Count, 1);
  assert.equal(summaryReviewed.reviewedManualOrDescriptionCount, 2);
  assert.equal(summaryReviewed.skippedAmbiguousOrUnreviewedCount, 0);
  assert.equal(summaryReviewed.skippedNoSuggestionCount, 1);

  // 3. Renderização da interface de Pareamento PSD e da etapa de Confirmação em Lote
  const modalMarkup = renderToStaticMarkup(
    <OfferFolders
      libraryData={null}
      run={() => {}}
      onPrintBatch={() => {}}
      initialCampaigns={[campaign]}
      initialActiveId={campaign.id}
      initialPsdFolder="C:\\PSDs"
      initialScannedPsds={scannedPsds}
      initialShowPsdModal={true}
      initialShowBatchConfirmStep={true}
      initialPsdPairingSelections={reviewedSelections}
    />
  );
  assert.ok(modalMarkup.includes('Pareamento de Artes PSD com Produtos da Campanha'));
  assert.ok(modalMarkup.includes('Selecionar uma pasta serve apenas para procurar arquivos PSD de referência'));
  assert.ok(modalMarkup.includes('F7 exato'));
  assert.ok(modalMarkup.includes('Descrição parecida'));
  assert.ok(modalMarkup.includes('Sem sugestão'));
  assert.ok(modalMarkup.includes('Mais de um arquivo PSD (2) encontrado para o F7 001245'));
  assert.ok(modalMarkup.includes('Confirmar aplicação de vínculos em lote (3 produto(s)'));

  // 4. Executar lote preservando integridade do PSD original e separação entre preço base da biblioteca e preço futuro da oferta
  const originalPsdBytes = new Uint8Array([0x38, 0x42, 0x50, 0x53, 1, 2, 3, 4]);
  const savedDocs = new Map<string, ReturnType<typeof createDocument>>();

  const batchSuccess = await executePsdBatchLinking(
    campaign,
    summaryReviewed.toLink.map(e => ({ item: e.item, psd: e.psd })),
    'A6',
    'C:\\Biblioteca',
    {
      readPsd: async psdPath => ({
        name: psdPath.split('\\').pop()!,
        path: psdPath,
        buffer: originalPsdBytes.buffer.slice(0),
      }),
      buildCartazFromPsd: async (_psdData, item, paperSize) => {
        const doc = createDocument();
        doc.product.name = item.description;
        doc.product.productCode = item.f7;
        // Simula preço base original extraído da arte PSD (R$ 24,90 para arroz, R$ 3,99 para demais)
        doc.product.priceCents = item.f7 === '38340' ? 2490 : 399;
        doc.layout.paper = paperSize;
        return doc;
      },
      saveCartazDocument: async (targetPath, doc) => {
        savedDocs.set(targetPath, doc);
      },
      persistCampaign: async updated => updated,
    }
  );

  assert.equal(batchSuccess.success, true);
  assert.equal(batchSuccess.linkedCount, 3);
  assert.equal(batchSuccess.errors.length, 0);
  assert.ok(batchSuccess.message.includes('Vinculação concluída com sucesso'));
  // Buffer original permanece intacto
  assert.deepEqual(originalPsdBytes, new Uint8Array([0x38, 0x42, 0x53 === 0 ? 0 : 0x50, 0x53, 1, 2, 3, 4]));

  // Verifica que na biblioteca o preço base do PSD (2490 = R$ 24,90) foi salvo, enquanto na campanha o preço futuro permanece 1989 (R$ 19,89)
  const libEntries: Entry[] = [...savedDocs.entries()].map(([path, doc]) => ({
    name: path.split('\\').pop()!,
    path,
    folder: false,
    content: serialize(doc),
  }));
  const viewsAfter = buildCampaignMatchViews(batchSuccess.campaign, indexCartazes(libEntries));
  const arrozView = viewsAfter.find(v => v.item.f7 === '38340')!;
  assert.equal(arrozView.missingPoster, false);
  assert.equal(arrozView.matchedPosters[0].currentPriceCents, 2490); // Preço base na biblioteca intacto
  assert.equal(arrozView.item.scheduledPriceCents, 1989); // Preço futuro da oferta intacto
  assert.equal(arrozView.matchedPosters[0].scheduledDocument?.product.priceCents, 1989);

  // 5. Falha parcial durante vinculação: não deve informar sucesso se parte da operação falhou
  const batchPartialFailure = await executePsdBatchLinking(
    campaign,
    summaryReviewed.toLink.map(e => ({ item: e.item, psd: e.psd })),
    'A6',
    'C:\\Biblioteca',
    {
      readPsd: async psdPath => {
        if (psdPath.includes('abobora')) {
          throw new Error('Arquivo PSD corrompido ou inacessível.');
        }
        return { name: psdPath, path: psdPath, buffer: new ArrayBuffer(8) };
      },
      buildCartazFromPsd: async (_psdData, item) => {
        if (item.f7 === '001245') {
          throw new Error('Camadas de preço Reais/Centavos não encontradas no PSD.');
        }
        const doc = createDocument();
        doc.product.productCode = item.f7;
        return doc;
      },
      saveCartazDocument: async () => {},
      persistCampaign: async updated => updated,
    }
  );

  assert.equal(batchPartialFailure.success, false);
  assert.equal(batchPartialFailure.linkedCount, 1);
  assert.equal(batchPartialFailure.errors.length, 2);
  assert.ok(!batchPartialFailure.message.includes('Vinculação concluída com sucesso'));
  assert.ok(batchPartialFailure.message.includes('Atenção: operação concluída com falhas'));
  assert.ok(batchPartialFailure.errors.some(e => e.f7 === '25037' && e.error.includes('Arquivo PSD corrompido')));
  assert.ok(batchPartialFailure.errors.some(e => e.f7 === '001245' && e.error.includes('Camadas de preço')));

  const errorMarkup = renderToStaticMarkup(
    <OfferFolders
      libraryData={null}
      run={() => {}}
      onPrintBatch={() => {}}
      initialCampaigns={[batchPartialFailure.campaign]}
      initialActiveId={batchPartialFailure.campaign.id}
      initialPsdFolder="C:\\PSDs"
      initialScannedPsds={scannedPsds}
      initialShowPsdModal={true}
      initialBatchLinkResult={batchPartialFailure}
    />
  );
  assert.ok(errorMarkup.includes('Atenção: operação concluída com falhas'));
  assert.ok(errorMarkup.includes('Arquivo PSD corrompido ou inacessível.'));
  assert.ok(errorMarkup.includes('Camadas de preço Reais/Centavos não encontradas no PSD.'));
});

test('Reconhecimento de Cartaz A5 Médio com Caixa Fechada: papéis, camadas e modelo', () => {
  // 1. Detecção do formato de papel A5 a partir do nome do arquivo
  const filename = '18722-leite-l-vida-lider-1l-int-[A5]-CAIXA-oferta.psd';
  assert.equal(detectPsdPaperFormat(filename, 'LEITE LONGA VIDA LIDER 1L INTEGRAL'), 'A5');
  assert.equal(detectPsdPaperFormat('cartaz-leite-[A5].psd'), 'A5');
  assert.equal(detectPsdPaperFormat('cartazes medios\\leite.psd'), 'A5');

  // 2. Simula as camadas do PSD real do Leite Líder com Caixa (4 camadas numéricas)
  const mockLayers: ImportedLayerInfo[] = [
    { id: '0', name: 'LEITE LONGA VIDA', type: 'text', visible: true, depth: 0, text: 'LEITE LONGA VIDA', bounds: { left: 100, top: 250, right: 600, bottom: 350 }, font: 'Arial' },
    { id: '1', name: 'LIDER', type: 'text', visible: true, depth: 0, text: 'LIDER', bounds: { left: 120, top: 400, right: 580, bottom: 580 }, font: 'BrushHandNew' },
    { id: '2', name: 'INTEGRAL', type: 'text', visible: true, depth: 0, text: 'INTEGRAL', bounds: { left: 150, top: 620, right: 550, bottom: 700 }, font: 'Arial Black' },
    // Preço unitário (parte superior)
    { id: '3', name: '5', type: 'text', visible: true, depth: 0, text: '4', bounds: { left: 200, top: 780, right: 450, bottom: 1080 } }, // Reais unitário
    { id: '4', name: '19', type: 'text', visible: true, depth: 0, text: '99', bounds: { left: 470, top: 780, right: 620, bottom: 950 } }, // Centavos unitário
    { id: '5', name: ', cópia 2', type: 'text', visible: true, depth: 0, text: ',', bounds: { left: 450, top: 960, right: 470, bottom: 1000 } },
    { id: '6', name: 'Rectangle 3 cópia', type: 'vector', visible: true, depth: 0, bounds: { left: 470, top: 950, right: 620, bottom: 960 } },
    // Divisória da caixa e área de caixa
    { id: '7', name: 'Rectangle 2 cópia', type: 'vector', visible: true, depth: 0, bounds: { left: 50, top: 1120, right: 800, bottom: 1130 } },
    { id: '8', name: 'CAIXA COM 12 UND.', type: 'text', visible: true, depth: 0, text: 'CAIXA COM 12 UND.', bounds: { left: 60, top: 1150, right: 350, bottom: 1250 } },
    { id: '9', name: '46', type: 'text', visible: true, depth: 0, text: '59', bounds: { left: 380, top: 1150, right: 540, bottom: 1300 } }, // Reais caixa
    { id: '10', name: '68', type: 'text', visible: true, depth: 0, text: '88', bounds: { left: 560, top: 1150, right: 680, bottom: 1250 } }, // Centavos caixa
  ];

  // 3. Modelo Caixa detectado com sucesso
  assert.equal(detectPosterModel(mockLayers), 'caixa');

  // 4. Papéis textuais não devem sugerir números (ex.: 99, 88, 59) como complemento
  const templateRoles = suggestTemplateLayers(mockLayers, { whole: '3', fraction: '4' });
  assert.equal(templateRoles.title, '1'); // LIDER
  assert.equal(templateRoles.category, '0'); // LEITE LONGA VIDA
  assert.equal(templateRoles.complement, '2'); // INTEGRAL (NÃO 99!)

  // 5. Formato de papel do documento A5
  const doc = createDocument();
  doc.layout.paper = 'A5';
  assert.equal(getPosterPaperFormat(doc), 'A5');
});

test('Carnes e Açougue (A3): cortes como SUINO, BOVINO nunca viram embalagem e preservam sabor no meio', () => {
  const meatLayers: ImportedLayerInfo[] = [
    { id: 't0', name: 'CARRE', type: 'text', visible: true, depth: 0, text: 'CARRÉ', font: 'BrushHandNew', bounds: { left: 100, top: 400, right: 600, bottom: 550 } },
    { id: 't1', name: 'SUINO', type: 'text', visible: true, depth: 0, text: 'SUINO', font: 'BrushHandNew', bounds: { left: 200, top: 820, right: 500, bottom: 920 } },
    { id: 'r0', name: 'Linha divisoria', type: 'vector', visible: true, depth: 0, bounds: { left: 50, top: 940, right: 750, bottom: 950 } },
    { id: 'p0', name: '15', type: 'text', visible: true, depth: 0, text: '15', bounds: { left: 80, top: 960, right: 400, bottom: 1400 } },
    { id: 'p1', name: '49', type: 'text', visible: true, depth: 0, text: '49', bounds: { left: 450, top: 960, right: 700, bottom: 1200 } },
    { id: 'u0', name: 'KG', type: 'text', visible: true, depth: 0, text: 'KG', bounds: { left: 520, top: 1250, right: 680, bottom: 1350 } },
  ];

  const templateRoles = suggestTemplateLayers(meatLayers, { whole: 'p0', fraction: 'p1' });
  assert.equal(templateRoles.title, 't0'); // CARRÉ
  assert.equal(templateRoles.complement, 't1'); // SUINO (preserva corte/sabor no meio, NUNCA vira embalagem!)
  assert.notEqual(templateRoles.packaging, 't1'); // SUINO não pode ser packaging!
});

test('Renderização de preço PSD: número de Reais não encolhe por causa dos centavos, traço, vírgula ou peso lateral', () => {
  const wholePart = {
    role: 'whole' as const,
    layerId: 'p_whole',
    bounds: { left: 90, top: 470, right: 390, bottom: 920 },
    fontFamily: 'Zullia',
    fontSize: 32,
    originalText: '2',
    color: '#c74624',
  };
  const fractionPart = {
    role: 'fraction' as const,
    layerId: 'p_frac',
    bounds: { left: 420, top: 465, right: 710, bottom: 720 },
    fontFamily: 'Zullia',
    fontSize: 32,
    originalText: '49',
    color: '#c74624',
  };
  const artwork: any = {
    kind: 'imported-psd',
    compatibility: 'ready',
    source: { fileName: 'azeitona atalaia sache 80g com caroço.psd', sha256: 'a'.repeat(64) },
    canvas: { width: 886, height: 1240, resolutionPpi: 150, fit: 'contain' },
    staticBackground: '',
    originalPreview: '',
    priceParts: [
      wholePart,
      fractionPart,
      { role: 'fractionRule', layerId: 'p_rule', bounds: { left: 420, top: 735, right: 710, bottom: 752 }, color: '#c74624' },
      { role: 'decimal', layerId: 'p_comma', bounds: { left: 430, top: 770, right: 480, bottom: 830 }, color: '#c74624' },
    ],
    templateParts: [
      { role: 'title', layerId: 't_title', bounds: { left: 100, top: 260, right: 760, bottom: 340 }, color: '#000000' },
      { role: 'complement', layerId: 't_comp', bounds: { left: 140, top: 375, right: 720, bottom: 430 }, color: '#000000' },
      { role: 'packaging', layerId: 't_pack', bounds: { left: 500, top: 775, right: 680, bottom: 860 }, color: '#000000' },
    ],
    layers: [
      { id: 't_cat', name: 'AZEITONA', type: 'text', visible: true, depth: 0, text: 'AZEITONA', bounds: { left: 80, top: 150, right: 800, bottom: 250 } },
      { id: 't_title', name: 'ATALAIA', type: 'text', visible: true, depth: 0, text: 'ATALAIA', bounds: { left: 100, top: 260, right: 760, bottom: 340 } },
      { id: 't_line', name: 'Linha', type: 'vector', visible: true, depth: 0, bounds: { left: 80, top: 350, right: 800, bottom: 362 } },
      { id: 't_comp', name: 'SACHE / COM CAROÇO', type: 'text', visible: true, depth: 0, text: 'SACHE / COM CAROÇO', bounds: { left: 140, top: 375, right: 720, bottom: 430 } },
      { id: 'p_whole', name: '2', type: 'text', visible: true, depth: 0, text: '2', bounds: wholePart.bounds },
      { id: 'p_frac', name: '49', type: 'text', visible: true, depth: 0, text: '49', bounds: fractionPart.bounds },
      { id: 'p_rule', name: 'Rectangle 3', type: 'vector', visible: true, depth: 0, bounds: { left: 420, top: 735, right: 710, bottom: 752 } },
      { id: 'p_comma', name: ',', type: 'text', visible: true, depth: 0, text: ',', bounds: { left: 430, top: 770, right: 480, bottom: 830 } },
      { id: 't_pack', name: '80G', type: 'text', visible: true, depth: 0, text: '80G', bounds: { left: 500, top: 775, right: 680, bottom: 860 } },
    ],
    warnings: [],
  };

  // Sem colisão superior real, o fontSize nativo dos Reais (32) deve ser preservado 100% intacto
  assert.equal(computeSafePriceFontSize(wholePart, 32, artwork), 32);
  assert.equal(computeSafePriceFontSize(fractionPart, 32, artwork), 32);

  // Quando há sobreposição real com o sabor superior (complement invadindo o topo do preço), aplica redução suave
  const overlappingArtwork = structuredClone(artwork);
  overlappingArtwork.templateParts[1].bounds.bottom = 490;
  overlappingArtwork.layers[3].bounds.bottom = 490;
  const adjustedSize = computeSafePriceFontSize(wholePart, 32, overlappingArtwork);
  assert.ok(adjustedSize < 32 && adjustedSize > 26, `esperado redução suave entre 26 e 32, recebido ${adjustedSize}`);
});

test('Pastas de Ofertas: adicionar múltiplos PSDs de tamanhos diferentes (A6, A5, A4, A3 e 2×2 A3) ao mesmo produto sem substituir', () => {
  let campaign = createCampaign('OFERTA MULTI TAMANHOS', '2026-11-26');
  campaign = {
    ...campaign,
    items: [
      {
        id: 'item-1',
        rowNumber: 2,
        f7: '18722',
        description: 'LEITE L.VIDA LIDER 1L INT',
        scheduledPriceCents: 499,
        conflicting: false,
        issues: [],
        posters: [],
      },
    ],
  };

  const formatos: Array<{ paper: 'A6' | 'A5' | 'A4' | 'A3' | 'expositor-a3-2x2'; file: string }> = [
    { paper: 'A6', file: 'C:\\Skalee\\leite-lider [A6].skcartaz' },
    { paper: 'A5', file: 'C:\\Skalee\\leite-lider [A5].skcartaz' },
    { paper: 'A4', file: 'C:\\Skalee\\leite-lider [A4].skcartaz' },
    { paper: 'A3', file: 'C:\\Skalee\\leite-lider [A3].skcartaz' },
    { paper: 'expositor-a3-2x2', file: 'C:\\Skalee\\leite-lider [2x2].skcartaz' },
  ];

  for (const { paper, file } of formatos) {
    const doc = createDocument();
    doc.product.name = 'LEITE LIDER';
    doc.product.productCode = '18722';
    doc.product.priceCents = 499;
    doc.layout.paper = paper;
    campaign = linkSavedPosterToCampaignItem(campaign, 'item-1', file, doc, false);
  }

  assert.equal(campaign.items[0].posters.length, 5);
  assert.deepEqual(
    campaign.items[0].posters.map(p => p.cartazPath),
    formatos.map(f => f.file)
  );

  // Desvincular apenas o A4 mantém os outros 4 tamanhos intactos
  campaign = unlinkPosterFromCampaignItem(campaign, 'item-1', 'C:\\Skalee\\leite-lider [A4].skcartaz');
  assert.equal(campaign.items[0].posters.length, 4);
  assert.ok(!campaign.items[0].posters.some(p => p.cartazPath.includes('[A4]')));
});

test('Pastas de Ofertas: cartazes de Vencimento nunca entram automaticamente e cartazes de Caixa só entram quando permitidos', () => {
  const ofertaDoc = createDocument();
  ofertaDoc.product.name = 'LEITE LIDER';
  ofertaDoc.product.productCode = '48113';
  ofertaDoc.product.priceCents = 499;
  ofertaDoc.product.posterModel = 'oferta';

  const vencimentoModelDoc = createDocument();
  vencimentoModelDoc.product.name = 'LEITE LIDER';
  vencimentoModelDoc.product.productCode = '48113';
  vencimentoModelDoc.product.priceCents = 299;
  vencimentoModelDoc.product.posterModel = 'vencimento';

  const vencimentoFolderDoc = createDocument();
  vencimentoFolderDoc.product.name = 'LEITE LIDER';
  vencimentoFolderDoc.product.productCode = '48113';
  vencimentoFolderDoc.product.priceCents = 299;

  const caixaDoc = createDocument();
  caixaDoc.product.name = 'LEITE LIDER';
  caixaDoc.product.productCode = '48113';
  caixaDoc.product.priceCents = 499;
  caixaDoc.product.hasBoxPrice = true;
  caixaDoc.product.boxQuantity = 12;
  caixaDoc.product.boxPriceCents = 5880;

  const destaqueCaixaDoc = createDocument();
  destaqueCaixaDoc.product.name = 'LEITE LIDER';
  destaqueCaixaDoc.product.productCode = '48113';
  destaqueCaixaDoc.product.priceCents = 499;
  destaqueCaixaDoc.product.posterModel = 'destaque';
  destaqueCaixaDoc.product.hasBoxPrice = true;
  destaqueCaixaDoc.product.boxQuantity = 12;
  destaqueCaixaDoc.product.boxPriceCents = 5880;

  const onlySpecialVencimentoDoc = createDocument();
  onlySpecialVencimentoDoc.product.name = 'IOGURTE';
  onlySpecialVencimentoDoc.product.productCode = '99001';
  onlySpecialVencimentoDoc.product.priceCents = 199;
  onlySpecialVencimentoDoc.product.posterModel = 'vencimento';

  const entries: Entry[] = [
    { path: 'C:\\Skalee\\Cartaz Médio (A5)\\48113-leite.skcartaz', name: '48113-leite.skcartaz', folder: false, content: serialize(ofertaDoc) },
    { path: 'C:\\Skalee\\48113-leite-venc.skcartaz', name: '48113-leite-venc.skcartaz', folder: false, content: serialize(vencimentoModelDoc) },
    { path: 'C:\\Skalee\\Vencimentos\\48113-leite-pasta.skcartaz', name: '48113-leite-pasta.skcartaz', folder: false, content: serialize(vencimentoFolderDoc) },
    { path: 'C:\\Skalee\\Cartaz A4\\48113-leite-caixa.skcartaz', name: '48113-leite-caixa.skcartaz', folder: false, content: serialize(caixaDoc) },
    { path: 'C:\\Skalee\\Destaques\\48113-leite-destaque-caixa.skcartaz', name: '48113-leite-destaque-caixa.skcartaz', folder: false, content: serialize(destaqueCaixaDoc) },
    { path: 'C:\\Skalee\\Vencimentos\\99001-iogurte.skcartaz', name: '99001-iogurte.skcartaz', folder: false, content: serialize(onlySpecialVencimentoDoc) },
  ];

  const library = indexCartazes(entries);

  // Classificação individual
  const byName = (sub: string) => library.find(c => c.path.includes(sub))!;
  assert.equal(isVencimentoCartaz(byName('48113-leite.skcartaz')), false);
  assert.equal(isCaixaCartaz(byName('48113-leite.skcartaz')), false);
  assert.equal(isEligibleForOfferAutoLink(byName('48113-leite.skcartaz')), true);

  assert.equal(isVencimentoCartaz(byName('48113-leite-venc.skcartaz')), true);
  assert.equal(isEligibleForOfferAutoLink(byName('48113-leite-venc.skcartaz'), { includeBoxPosters: true }), false);

  assert.equal(isVencimentoCartaz(byName('48113-leite-pasta.skcartaz')), true);
  assert.equal(isEligibleForOfferAutoLink(byName('48113-leite-pasta.skcartaz'), { includeBoxPosters: true }), false);

  assert.equal(isCaixaCartaz(byName('48113-leite-caixa.skcartaz')), true);
  assert.equal(isEligibleForOfferAutoLink(byName('48113-leite-caixa.skcartaz'), { includeBoxPosters: false }), false);
  assert.equal(isEligibleForOfferAutoLink(byName('48113-leite-caixa.skcartaz'), { includeBoxPosters: true }), true);

  assert.equal(isCaixaCartaz(byName('48113-leite-destaque-caixa.skcartaz')), true);
  assert.equal(isEligibleForOfferAutoLink(byName('48113-leite-destaque-caixa.skcartaz'), { includeBoxPosters: false }), false);
  assert.equal(isEligibleForOfferAutoLink(byName('48113-leite-destaque-caixa.skcartaz'), { includeBoxPosters: true }), true);

  // Por padrão, ao importar Excel na Pasta de Ofertas, somente o cartaz normal de oferta é vinculado
  let campaign = createCampaign('Ofertas da Semana', '2026-11-30');
  assert.equal(campaign.includeBoxPosters, false);

  const extraction = {
    items: [
      { rowNumber: 2, f7Raw: '48113', f7: '48113', description: 'LEITE LIDER 1L', priceRaw: '4,49', priceCents: 449, issues: [] },
      { rowNumber: 3, f7Raw: '99001', f7: '99001', description: 'IOGURTE 170G', priceRaw: '2,99', priceCents: 299, issues: [] },
    ],
    validCount: 2,
    invalidCount: 0,
    duplicateF7s: [],
    conflictingF7s: [],
  };

  campaign = applyExcelToCampaign(campaign, extraction, library, {
    fileName: 'ofertas.xlsx',
    sheetName: 'Planilha1',
    headerRowIndex: 0,
    mapping: { f7Col: 0, descriptionCol: 1, priceCol: 2 },
  });

  const leiteItem = campaign.items.find(i => i.f7 === '48113')!;
  const iogurteItem = campaign.items.find(i => i.f7 === '99001')!;
  assert.deepEqual(leiteItem.posters.map(p => p.cartazPath), ['C:\\Skalee\\Cartaz Médio (A5)\\48113-leite.skcartaz']);
  assert.equal(iogurteItem.posters.length, 0);

  // Sincronização com biblioteca também respeita o bloqueio padrão
  const syncedDefault = syncCampaignWithLibrary(campaign, library);
  assert.equal(syncedDefault.items.find(i => i.f7 === '48113')!.posters.length, 1);
  assert.equal(syncedDefault.items.find(i => i.f7 === '99001')!.posters.length, 0);

  // Views não vazam Vencimento/Caixa para unlinkedLibraryPosters e marcam missingPoster corretamente
  const viewsDefault = buildCampaignMatchViews(campaign, library);
  const leiteView = viewsDefault.find(v => v.item.f7 === '48113')!;
  const iogurteView = viewsDefault.find(v => v.item.f7 === '99001')!;
  assert.equal(leiteView.unlinkedLibraryPosters.length, 0);
  assert.equal(iogurteView.unlinkedLibraryPosters.length, 0);
  assert.equal(iogurteView.missingPoster, true);

  // Ao ativar "Permitir cartazes de Caixa", puxa cartazes de Caixa (mas nunca Vencimento)
  const withBoxes = setCampaignIncludeBoxPosters(campaign, true, library);
  assert.equal(withBoxes.includeBoxPosters, true);
  const withBoxesPaths = withBoxes.items.find(i => i.f7 === '48113')!.posters.map(p => p.cartazPath);
  assert.equal(withBoxesPaths.length, 3);
  assert.ok(withBoxesPaths.some(p => p.includes('48113-leite.skcartaz')));
  assert.ok(withBoxesPaths.some(p => p.includes('48113-leite-caixa.skcartaz')));
  assert.ok(withBoxesPaths.some(p => p.includes('48113-leite-destaque-caixa.skcartaz')));
  assert.ok(!withBoxesPaths.some(p => p.includes('venc') || p.includes('Vencimentos')));
  assert.equal(withBoxes.items.find(i => i.f7 === '99001')!.posters.length, 0);

  // Ao desativar "Permitir cartazes de Caixa", remove os de Caixa e mantém o cartaz normal
  const withoutBoxesAgain = setCampaignIncludeBoxPosters(withBoxes, false, library);
  assert.equal(withoutBoxesAgain.includeBoxPosters, false);
  assert.deepEqual(
    withoutBoxesAgain.items.find(i => i.f7 === '48113')!.posters.map(p => p.cartazPath),
    ['C:\\Skalee\\Cartaz Médio (A5)\\48113-leite.skcartaz']
  );

  // Se o operador vincular manualmente um cartaz de Caixa em um item específico, ele permanece visível mesmo com includeBoxPosters=false
  const manualBoxCampaign = linkSavedPosterToCampaignItem(
    withoutBoxesAgain,
    withoutBoxesAgain.items.find(i => i.f7 === '48113')!.id,
    'C:\\Skalee\\Cartaz A4\\48113-leite-caixa.skcartaz',
    caixaDoc,
    false
  );
  const manualViews = buildCampaignMatchViews(manualBoxCampaign, library);
  assert.equal(manualViews.find(v => v.item.f7 === '48113')!.matchedPosters.length, 2);
  // Cartaz de caixa ainda não vinculado aparece em availableBoxLibraryPosters para vínculo manual
  assert.equal(
    manualViews.find(v => v.item.f7 === '48113')!.availableBoxLibraryPosters.some(p =>
      p.path.includes('48113-leite-destaque-caixa.skcartaz')
    ),
    true
  );
  // Sem o cartaz manual de caixa vinculado, o caixa fica disponível apenas em availableBoxLibraryPosters
  const defaultBoxList = viewsDefault.find(v => v.item.f7 === '48113')!.availableBoxLibraryPosters;
  assert.equal(defaultBoxList.length, 2);
  assert.ok(!defaultBoxList.some(p => p.path.includes('venc') || p.path.includes('Vencimentos')));
});

test('Pastas de Ofertas: adicionar produtos manualmente e atualizar planilha Excel em modo mesclar sem perder itens ou cartazes de caixa manuais', () => {
  const oferta1 = createDocument();
  oferta1.product.name = 'ARROZ TIO JOAO';
  oferta1.product.productCode = '00100';
  oferta1.product.priceCents = 2499;

  const caixa1 = createDocument();
  caixa1.product.name = 'ARROZ TIO JOAO';
  caixa1.product.productCode = '00100';
  caixa1.product.priceCents = 2499;
  caixa1.product.hasBoxPrice = true;
  caixa1.product.boxQuantity = 6;
  caixa1.product.boxPriceCents = 14500;

  const ofertaExtra = createDocument();
  ofertaExtra.product.name = 'CAFE PILAO';
  ofertaExtra.product.productCode = '00777';
  ofertaExtra.product.priceCents = 1899;

  const vencExtra = createDocument();
  vencExtra.product.name = 'CAFE PILAO';
  vencExtra.product.productCode = '00777';
  vencExtra.product.priceCents = 1299;
  vencExtra.product.posterModel = 'vencimento';

  const library = indexCartazes([
    { path: 'C:\\Skalee\\Cartaz A4\\00100-arroz.skcartaz', name: '00100-arroz.skcartaz', folder: false, content: serialize(oferta1) },
    { path: 'C:\\Skalee\\Cartaz A4\\00100-arroz-caixa.skcartaz', name: '00100-arroz-caixa.skcartaz', folder: false, content: serialize(caixa1) },
    { path: 'C:\\Skalee\\Cartaz Médio (A5)\\00777-cafe.skcartaz', name: '00777-cafe.skcartaz', folder: false, content: serialize(ofertaExtra) },
    { path: 'C:\\Skalee\\Vencimentos\\00777-cafe-venc.skcartaz', name: '00777-cafe-venc.skcartaz', folder: false, content: serialize(vencExtra) },
  ]);

  let campaign = createCampaign('Ofertas Fim de Semana', '2026-11-30');

  // 1. Importação inicial com 2 produtos
  const initialExcel = {
    items: [
      { rowNumber: 2, f7Raw: '00100', f7: '00100', description: 'ARROZ TIO JOAO 5KG', priceRaw: '24,99', priceCents: 2499, issues: [] },
      { rowNumber: 3, f7Raw: '00200', f7: '00200', description: 'FEIJAO CARIOCA 1KG', priceRaw: '7,49', priceCents: 749, issues: [] },
    ],
    validCount: 2,
    invalidCount: 0,
    duplicateF7s: [],
    conflictingF7s: [],
  };
  const excelMeta = {
    fileName: 'ofertas.xlsx',
    sheetName: 'Planilha1',
    headerRowIndex: 0,
    mapping: { f7Col: 0, descriptionCol: 1, priceCol: 2 },
  };
  campaign = applyExcelToCampaign(campaign, initialExcel, library, excelMeta, { importMode: 'replace' });

  // Operador vincula manualmente o cartaz de Caixa no ARROZ e marca o normal como impresso
  const arrozId = campaign.items.find(i => i.f7 === '00100')!.id;
  campaign = linkSavedPosterToCampaignItem(campaign, arrozId, 'C:\\Skalee\\Cartaz A4\\00100-arroz-caixa.skcartaz', caixa1, false);
  campaign = confirmBatchPrinted(
    campaign,
    new Set([`${arrozId}::${'C:\\Skalee\\Cartaz A4\\00100-arroz.skcartaz'.toLowerCase()}`])
  );

  // 2. Planilha atualizada chega com preço novo do ARROZ + 5 produtos extras (sem o FEIJAO)
  const updatedExcel = {
    items: [
      { rowNumber: 2, f7Raw: '00100', f7: '00100', description: 'ARROZ TIO JOAO 5KG NOVO', priceRaw: '22,99', priceCents: 2299, issues: [] },
      { rowNumber: 3, f7Raw: '00301', f7: '00301', description: 'EXTRA 1', priceRaw: '3,99', priceCents: 399, issues: [] },
      { rowNumber: 4, f7Raw: '00302', f7: '00302', description: 'EXTRA 2', priceRaw: '4,99', priceCents: 499, issues: [] },
      { rowNumber: 5, f7Raw: '00303', f7: '00303', description: 'EXTRA 3', priceRaw: '5,99', priceCents: 599, issues: [] },
      { rowNumber: 6, f7Raw: '00304', f7: '00304', description: 'EXTRA 4', priceRaw: '6,99', priceCents: 699, issues: [] },
      { rowNumber: 7, f7Raw: '00305', f7: '00305', description: 'EXTRA 5', priceRaw: '7,99', priceCents: 799, issues: [] },
    ],
    validCount: 6,
    invalidCount: 0,
    duplicateF7s: [],
    conflictingF7s: [],
  };

  assert.deepEqual(previewExcelMergeStats(campaign, updatedExcel), {
    addedCount: 5,
    updatedCount: 1,
    keptCount: 1,
  });

  campaign = applyExcelToCampaign(campaign, updatedExcel, library, excelMeta, { importMode: 'merge' });
  assert.equal(campaign.items.length, 7); // 2 iniciais + 5 novos

  const mergedArroz = campaign.items.find(i => i.f7 === '00100')!;
  assert.equal(mergedArroz.scheduledPriceCents, 2299);
  assert.equal(mergedArroz.description, 'ARROZ TIO JOAO 5KG NOVO');
  // Preservou tanto o cartaz normal (ainda impresso) quanto o cartaz de Caixa vinculado manualmente!
  assert.equal(mergedArroz.posters.length, 2);
  assert.equal(mergedArroz.posters.find(p => p.cartazPath.includes('00100-arroz.skcartaz'))!.status, 'impresso');
  assert.ok(mergedArroz.posters.some(p => p.cartazPath.includes('00100-arroz-caixa.skcartaz')));
  // Preservou FEIJAO que não estava na planilha parcial
  assert.ok(campaign.items.some(i => i.f7 === '00200' && i.scheduledPriceCents === 749));

  // 3. Adição manual de produto (preserva zeros à esquerda, vincula normal, ignora vencimento)
  const manualAdd = addManualItemToCampaign(
    campaign,
    { f7: '00777', description: 'CAFE PILAO 500G', priceCents: 1799 },
    library
  );
  assert.equal(manualAdd.action, 'added');
  assert.equal(manualAdd.item.f7, '00777');
  assert.equal(manualAdd.matchedPostersCount, 1);
  assert.deepEqual(
    manualAdd.item.posters.map(p => p.cartazPath),
    ['C:\\Skalee\\Cartaz Médio (A5)\\00777-cafe.skcartaz']
  );
  campaign = manualAdd.campaign;
  assert.equal(campaign.items.length, 8);

  // 4. Re-adicionar mesmo F7 manualmente atualiza preço mantendo cartazes existentes
  const manualUpdate = addManualItemToCampaign(
    campaign,
    { f7: '00100', description: 'ARROZ TIO JOAO 5KG PROMO', priceCents: 2199 },
    library
  );
  assert.equal(manualUpdate.action, 'updated');
  assert.equal(manualUpdate.campaign.items.length, 8);
  assert.equal(manualUpdate.item.scheduledPriceCents, 2199);
  assert.equal(manualUpdate.item.posters.length, 2);

  // 5. Validações de entrada manual
  assert.throws(() => addManualItemToCampaign(campaign, { f7: 'ABC', description: 'X', priceCents: 100 }, library));
  assert.throws(() => addManualItemToCampaign(campaign, { f7: '123', description: '   ', priceCents: 100 }, library));
  assert.throws(() => addManualItemToCampaign(campaign, { f7: '123', description: 'X', priceCents: 0 }, library));
});


