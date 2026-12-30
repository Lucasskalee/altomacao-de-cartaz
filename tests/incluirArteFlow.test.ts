import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { searchDbfProducts } from '../src/features/importacao/search';
import type { DbfData, DbfProduct } from '../src/features/importacao/types';
import { createDocument } from '../src/features/cartazes/serialization';
import { markDocumentAsNative } from '../src/features/cartazes/nativeArt';
import type { Cartaz } from '../src/features/cartazes/types';
import type { IndexedCartaz } from '../src/features/cartazes/f7';
import {
  IncluirArteFlow,
  filterReferenceArts,
  validateProductStep,
} from '../src/screens/IncluirArte/IncluirArteFlow';

// ---------------------------------------------------------------------------
// Etapa 3 do módulo Incluir Arte (2026-12-29) — a tela da Home é SÓ
// SELEÇÃO: produto no DBF (mecanismo único de busca), referência na
// grade da biblioteca, revisão. Nada é gravado: a suíte prova o estado
// "DBF não carregada", as buscas, o bloqueio de F7, a ambiguidade sem
// seleção automática, a grade com os dois tipos de arte e a ausência de
// qualquer escrita de storage no código da tela.
// ---------------------------------------------------------------------------

const product = (
  record: number,
  f7: string | null,
  description: string,
  priceCents: number | null = null
): DbfProduct => ({
  record,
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

const catalog: DbfProduct[] = [
  product(1, '881001', 'CAFE TORRADO FICTICIO 500G', 1899),
  product(2, '881002', 'CAFE SOLUVEL FICTICIO 200G', 1249),
  product(3, '881003', 'ACUCAR CRISTAL FICTICIO 1KG', 549),
  product(4, null, 'PRODUTO SEM F7 FICTICIO', 100),
];

const dbfData: DbfData = {
  recordsDeclared: 4,
  recordsRead: 4,
  deleted: 0,
  productsIdentified: 3,
  invalidRecords: 0,
  roundedPrices: 0,
  encoding: 'cp850',
  languageDriver: 0,
  warnings: [],
  products: catalog,
};

const makeIndexed = (
  name: string,
  f7: string | null,
  fileName: string,
  native = false
): IndexedCartaz => {
  const doc: Cartaz = createDocument();
  doc.product = { ...doc.product, name, productCode: f7 };
  if (native) markDocumentAsNative(doc);
  return { path: `/biblioteca/${fileName}`, fileName, document: doc };
};

const library: IndexedCartaz[] = [
  makeIndexed('CAFE TORRADO FICTICIO', '881001', 'cafe_torrado.skcartaz'),
  makeIndexed('ARROZ BRANCO FICTICIO', '773010', 'arroz_branco.skcartaz', true),
  makeIndexed('SABONETE FICTICIO', null, 'sabonete.skcartaz'),
];

// --- Busca no DBF (mecanismo único, importacao/search.ts) -------------------

test('busca DBF por F7: casa o código exato e o prefixo', () => {
  assert.deepEqual(
    searchDbfProducts(catalog, '881002').map(p => p.f7),
    ['881002']
  );
  assert.deepEqual(
    searchDbfProducts(catalog, '881').map(p => p.f7),
    ['881001', '881002', '881003']
  );
});

test('busca DBF por descrição: só os produtos que casam (sem o caso degenerado)', () => {
  // O filtro antigo devolvia o catálogo inteiro para consulta por texto
  // (f7.includes('') é sempre verdadeiro). O mecanismo único filtra de
  // verdade: "cafe" acha os dois cafés e NADA mais.
  const results = searchDbfProducts(catalog, 'cafe');
  assert.deepEqual(
    results.map(p => p.f7),
    ['881001', '881002']
  );
  assert.deepEqual(
    searchDbfProducts(catalog, 'acucar').map(p => p.f7),
    ['881003']
  );
  assert.deepEqual(searchDbfProducts(catalog, 'chocolate'), []);
});

test('busca DBF vazia: todos os produtos COM F7 (sem F7 fica fora do cadastro)', () => {
  assert.deepEqual(
    searchDbfProducts(catalog, '  ').map(p => p.f7),
    ['881001', '881002', '881003']
  );
});

// --- Etapa A: validação da seleção do produto --------------------------------

test('etapa A sem seleção: avanço recusado mesmo com resultados na lista', () => {
  // Ambiguidade/sem escolha: a lista pode ter 1 ou vários resultados —
  // nenhum é selecionado automaticamente.
  const validation = validateProductStep(null, library);
  assert.equal(validation.ok, false);
  assert.equal(validation.ok === false && validation.reason, 'none');
});

test('etapa A com F7 que já tem arte: bloqueado com o conflito', () => {
  const validation = validateProductStep(catalog[0], library); // F7 881001 já tem arte
  assert.equal(validation.ok, false);
  assert.equal(validation.ok === false && validation.reason, 'conflict');
  assert.equal(validation.conflicts.length, 1);
  assert.equal(validation.conflicts[0].fileName, 'cafe_torrado.skcartaz');
});

test('etapa A com F7 livre: avanço liberado', () => {
  const validation = validateProductStep(catalog[1], library); // F7 881002 livre
  assert.equal(validation.ok, true);
  assert.deepEqual(validation.conflicts, []);
});

// --- Etapa B: grade de referências -------------------------------------------

test('grade de referências: vinculadas e nativas juntas; busca por nome e F7', () => {
  assert.equal(filterReferenceArts(library, '').length, 3);
  assert.deepEqual(
    filterReferenceArts(library, 'arroz').map(item => item.fileName),
    ['arroz_branco.skcartaz']
  );
  assert.deepEqual(
    filterReferenceArts(library, '881001').map(item => item.fileName),
    ['cafe_torrado.skcartaz']
  );
  assert.deepEqual(filterReferenceArts(library, 'nada-a-ver'), []);
});

// --- Renderização da tela (SSR) ----------------------------------------------

const noop = () => undefined;

test('tela sem DBF carregada: estado vazio com a ação de carregar', () => {
  const html = renderToStaticMarkup(
    React.createElement(IncluirArteFlow, { onBackHome: noop, indexed: library, libraryReady: true })
  );
  assert.match(html, /Nenhum catálogo DBF carregado nesta sessão/);
  assert.match(html, /Carregar catálogo DBF/);
  assert.doesNotMatch(html, /CAFE TORRADO FICTICIO 500G/);
});

test('tela com DBF: lista produtos e pede seleção explícita (nada automático)', () => {
  const html = renderToStaticMarkup(
    React.createElement(IncluirArteFlow, {
      onBackHome: noop,
      indexed: library,
      libraryReady: true,
      initialDbf: { name: 'catalogo-ficticio.dbf', data: dbfData },
    })
  );
  assert.match(html, /catalogo-ficticio\.dbf/);
  assert.match(html, /CAFE SOLUVEL FICTICIO 200G/);
  assert.match(html, /Nenhum produto é\s+selecionado automaticamente/);
  assert.doesNotMatch(html, /Produto selecionado/);
});

test('tela com produto selecionado: mostra os dados do produto', () => {
  const html = renderToStaticMarkup(
    React.createElement(IncluirArteFlow, {
      onBackHome: noop,
      indexed: library,
      libraryReady: true,
      initialDbf: { name: 'catalogo-ficticio.dbf', data: dbfData },
      initialProductF7: '881002',
    })
  );
  assert.match(html, /Produto selecionado/);
  assert.match(html, /CAFE SOLUVEL FICTICIO 200G/);
  assert.match(html, /R\$ 12,49/);
});

test('tela com F7 em conflito: aviso de bloqueio visível', () => {
  const html = renderToStaticMarkup(
    React.createElement(IncluirArteFlow, {
      onBackHome: noop,
      indexed: library,
      libraryReady: true,
      initialDbf: { name: 'catalogo-ficticio.dbf', data: dbfData },
      initialProductF7: '881001',
    })
  );
  assert.match(html, /já tem 1 arte\(s\) na biblioteca/);
  assert.match(html, /nada será sobrescrito/);
});

test('etapa B renderiza a grade com os dois tipos de arte e seus selos', () => {
  const html = renderToStaticMarkup(
    React.createElement(IncluirArteFlow, {
      onBackHome: noop,
      indexed: library,
      libraryReady: true,
      initialDbf: { name: 'catalogo-ficticio.dbf', data: dbfData },
      initialProductF7: '881002',
      initialStep: 'referencia',
    })
  );
  assert.match(html, /ARROZ BRANCO FICTICIO/);
  assert.match(html, /Nativa/);
  assert.match(html, /Vinculada/);
  assert.match(html, /F7 773010/);
});

test('revisão declara que a criação é a Etapa 4 e nada foi gravado', () => {
  const html = renderToStaticMarkup(
    React.createElement(IncluirArteFlow, {
      onBackHome: noop,
      indexed: library,
      libraryReady: true,
      initialDbf: { name: 'catalogo-ficticio.dbf', data: dbfData },
      initialProductF7: '881002',
      initialReferencePath: '/biblioteca/arroz_branco.skcartaz',
      initialStep: 'revisao',
    })
  );
  assert.match(html, /nada foi gravado/);
  assert.match(html, /Etapa 4/);
  assert.match(html, /ARROZ BRANCO FICTICIO/);
});

// --- Garantia estrutural: a tela não escreve nada ----------------------------

test('a tela do fluxo não importa orquestração, plano nem escrita de storage', () => {
  const raw = readFileSync(
    resolve(process.cwd(), 'src/screens/IncluirArte/IncluirArteFlow.tsx'),
    'utf8'
  );
  // Só o CÓDIGO conta (imports e chamadas): os comentários do cabeçalho
  // citam os nomes justamente para documentar o que a tela NÃO usa.
  const source = raw
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
  for (const forbidden of [
    'includeArtFromReference',
    'planIncludeArt',
    'saveDocument',
    'copyFile',
    'removeFile',
    'upsertLibraryEntry',
    'removeLibraryEntry',
    "cartazes/storage'",
    'invoke(',
  ]) {
    assert.ok(
      !source.includes(forbidden),
      `a tela não deve referenciar ${forbidden} — a Etapa 3 é só seleção, sem escritas`
    );
  }
});
