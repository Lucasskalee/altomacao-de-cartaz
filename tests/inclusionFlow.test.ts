import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createDocument, serialize } from '../src/features/cartazes/serialization';
import { isNativeDocument } from '../src/features/cartazes/nativeArt';
import { indexCartazes, type IndexedCartaz } from '../src/features/cartazes/f7';
import type { Cartaz, Entry } from '../src/features/cartazes/types';
import type { DbfData, DbfProduct } from '../src/features/importacao/types';
import {
  assertInclusionStart,
  inclusionDestination,
  planNativeInclusion,
} from '../src/features/cartazes/inclusionFlow';
import { IncluirArteFlow } from '../src/screens/IncluirArte/IncluirArteFlow';

// ---------------------------------------------------------------------------
// Etapa 4 do módulo Incluir Arte (2026-12-31) — a CRIAÇÃO da arte nativa:
// plano pelo mecanismo único (produto do catálogo, referência intocada),
// destino único na pasta principal e validações de partida. A gravação
// em si é do Editor ("Salvar na Biblioteca"); aqui prova-se o plano e a
// fiação da tela (a Revisão entrega a seleção pela prop, sem escrever).
// ---------------------------------------------------------------------------

const pixel =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const SHA = 'a'.repeat(64);

function importedReference(): Cartaz {
  const base = createDocument();
  return {
    ...base,
    product: {
      name: 'ACHOCOLATADO EM PO',
      complement: '3 CORACOES',
      priceCents: 895,
      unit: 'LATA 350G',
      productCode: '11111',
      category: 'MERCEARIA',
      validityText: '30/12',
      hasBoxPrice: true,
      boxQuantity: 12,
      boxPriceCents: 10740,
      boxUnitLabel: 'UND.',
      productImage: { dataUrl: pixel },
      posterModel: 'oferta',
    },
    layout: {
      template: 'imported-psd',
      paper: 'A5',
      orientation: 'portrait',
      artwork: {
        kind: 'imported-psd',
        compatibility: 'ready',
        source: { fileName: 'ref.psd', sha256: SHA, sourcePath: 'C:/Biblioteca/ref.psd' },
        canvas: { width: 100, height: 100, resolutionPpi: 300, fit: 'contain' },
        staticBackground: pixel,
        originalPreview: pixel,
        priceParts: [
          { role: 'whole', layerId: 'pw', bounds: { left: 10, top: 40, right: 60, bottom: 80 }, color: '#ff0000' },
          { role: 'fraction', layerId: 'pf', bounds: { left: 62, top: 40, right: 90, bottom: 65 }, color: '#ff0000' },
        ],
        templateParts: [
          { role: 'title', layerId: 'tt', bounds: { left: 5, top: 5, right: 95, bottom: 30 }, color: '#000000', originalText: 'ACHOCOLATADO EM PO' },
          { role: 'packaging', layerId: 'tp', bounds: { left: 5, top: 82, right: 95, bottom: 95 }, color: '#000000', originalText: 'LATA 350G' },
        ],
        layers: [
          { id: 'tt', name: 'Titulo', type: 'text', visible: true, depth: 0, bounds: { left: 5, top: 5, right: 95, bottom: 30 } },
        ],
        warnings: [],
      },
    } as any,
  } as Cartaz;
}

const dbfProduct = (f7: string | null, description: string, priceCents: number | null): DbfProduct => ({
  record: 1,
  codeRaw: f7 ?? '',
  f7,
  description,
  priceCents,
  alternativeCents: null,
  barcode: null,
  referenceRaw: '',
  alternativeRaw: '',
  issues: [],
});

const entryOf = (path: string, doc: Cartaz): Entry => ({
  path,
  name: path.split('/').pop()!,
  folder: false,
  content: serialize(doc),
});

// --- Plano da arte nativa ---------------------------------------------------

test('plano nativo: documento novo com marcador, sem vínculo e só com os dados do catálogo', () => {
  const reference = importedReference();
  const plan = planNativeInclusion(
    reference,
    dbfProduct('19108', 'CHOC.PO ATALAIA CX 170G 100% CACA', 1859),
    'C:/Biblioteca/choc-po-atalaia-cx-170g-100-caca.skcartaz',
    '170G'
  );
  const doc = plan.document;
  assert.equal(plan.sourceCopy, null);
  assert.equal(plan.destination, 'C:/Biblioteca/choc-po-atalaia-cx-170g-100-caca.skcartaz');
  assert.notEqual(doc.id, reference.id);
  assert.equal(isNativeDocument(doc), true);
  const artwork = (doc.layout as any).artwork;
  assert.equal(artwork.source.sourcePath, null);
  assert.equal(artwork.source.fileName, 'ref.psd');
  assert.equal(artwork.source.sha256, SHA);
  // Dados comerciais SOMENTE do produto novo (firewall da referência):
  assert.equal(doc.product.name, 'CHOC.PO ATALAIA CX 170G 100% CACA');
  assert.equal(doc.product.priceCents, 1859);
  assert.equal(doc.product.productCode, '19108');
  assert.equal(doc.product.unit, '170G');
  assert.equal(doc.product.complement, '');
  assert.equal(doc.product.category, undefined);
  assert.equal(doc.product.hasBoxPrice, undefined);
  assert.equal(doc.product.boxPriceCents, undefined);
  // O modelo da arte (layout) atravessa; a estrutura é a da referência:
  assert.equal(doc.product.posterModel, 'oferta');
  assert.equal(artwork.templateParts.length, 2);
  // Documento válido para gravar:
  assert.doesNotThrow(() => serialize(doc));
});

test('plano nativo: referência fica intocada e o plano é independente dela', () => {
  const reference = importedReference();
  const before = serialize(reference);
  const plan = planNativeInclusion(reference, dbfProduct('19108', 'PRODUTO NOVO', 100), 'C:/Biblioteca/x.skcartaz', 'UN');
  plan.document.product.name = 'MUDOU';
  (plan.document.layout as any).artwork.templateParts[0].originalText = 'MUDOU';
  assert.equal(serialize(reference), before);
});

// --- Destino -----------------------------------------------------------------

test('destino: nome derivado do produto na pasta principal', () => {
  const dest = inclusionDestination('C:/Biblioteca', 'CHOC.PO ATALAIA CX 170G 100% CACA', []);
  assert.equal(dest, 'C:/Biblioteca/choc-po-atalaia-cx-170g-100-caca.skcartaz');
});

test('destino: colisão de nome ganha sufixo -2, -3 (nunca sobrescreve)', () => {
  const docA = createDocument();
  const indexed = indexCartazes([
    entryOf('C:/Biblioteca/cafe-torrado.skcartaz', docA),
    entryOf('C:/Biblioteca/cafe-torrado-2.skcartaz', docA),
  ]);
  assert.equal(
    inclusionDestination('C:/Biblioteca', 'CAFE TORRADO', indexed),
    'C:/Biblioteca/cafe-torrado-3.skcartaz'
  );
});

test('destino: raiz Windows usa contrabarra', () => {
  assert.equal(
    inclusionDestination('C:\\Biblioteca', 'CAFE TORRADO', []),
    'C:\\Biblioteca\\cafe-torrado.skcartaz'
  );
});

// --- Validações de partida ----------------------------------------------------

test('partida: F7 livre e produto completo não bloqueiam', () => {
  assert.doesNotThrow(() =>
    assertInclusionStart(dbfProduct('19108', 'PRODUTO NOVO', 100), [], 'UN')
  );
});

test('partida: F7 que já tem arte bloqueia com o motivo', () => {
  const doc = createDocument();
  doc.product = { ...doc.product, name: 'CAFE', productCode: '19108' };
  const indexed = indexCartazes([entryOf('C:/Biblioteca/cafe.skcartaz', doc)]);
  assert.throws(
    () => assertInclusionStart(dbfProduct('19108', 'PRODUTO NOVO', 100), indexed, 'UN'),
    /O F7 19108 já tem 1 arte\(s\)/
  );
});

test('partida: produto sem F7 bloqueia', () => {
  assert.throws(() => assertInclusionStart(dbfProduct(null, 'PRODUTO', 100), [], 'UN'), /F7 válido/);
});

test('partida: sem unidade bloqueia (o documento não seria serializável)', () => {
  assert.throws(
    () => assertInclusionStart(dbfProduct('19108', 'PRODUTO NOVO', 100), [], '  '),
    /unidade\/gramagem/
  );
});

// --- Tela: modo criação --------------------------------------------------------

const noop = () => undefined;

const flowCatalog: DbfProduct[] = [dbfProduct('881002', 'CAFE SOLUVEL FICTICIO 200G', 1249)];
const flowDbf: DbfData = {
  recordsDeclared: 1,
  recordsRead: 1,
  deleted: 0,
  productsIdentified: 1,
  invalidRecords: 0,
  roundedPrices: 0,
  encoding: 'cp850',
  languageDriver: 0,
  warnings: [],
  products: flowCatalog,
};
const flowLibrary: IndexedCartaz[] = [
  { path: '/biblioteca/arroz.skcartaz', fileName: 'arroz.skcartaz', document: createDocument() },
];

test('revisão com criação ligada: mostra "Criar arte e abrir no Editor" e a regra do Salvar na Biblioteca', () => {
  const html = renderToStaticMarkup(
    React.createElement(IncluirArteFlow, {
      onBackHome: noop,
      indexed: flowLibrary,
      libraryReady: true,
      onCreateArt: async () => undefined,
      initialDbf: { name: 'catalogo-ficticio.dbf', data: flowDbf },
      initialProductF7: '881002',
      initialReferencePath: '/biblioteca/arroz.skcartaz',
      initialStep: 'revisao',
    })
  );
  assert.match(html, /Criar arte e abrir no Editor/);
  assert.match(html, /Salvar na Biblioteca/);
  assert.match(html, /Nova arte \(F7 881002\)/);
  assert.doesNotMatch(html, /Concluir e voltar ao Início/);
});
