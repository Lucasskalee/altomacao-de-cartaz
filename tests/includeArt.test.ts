import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createDocument, deserialize, serialize } from '../src/features/cartazes/serialization';
import { findCartazesByF7, indexCartazes } from '../src/features/cartazes/f7';
import { ART_ACTION_CONTRACT } from '../src/features/cartazes/artActions';
import {
  buildIncludedProduct,
  includeArtFromReference,
  planIncludeArt,
  targetProductFromDbf,
  type IncludeArtDeps,
} from '../src/features/cartazes/includeArt';
import type { Cartaz, CartazProduct, Entry } from '../src/features/cartazes/types';
import type { DbfProduct } from '../src/features/importacao/types';

// ---------------------------------------------------------------------------
// Etapa 3 (2026-12-24, plano "Incluir Arte") — a ação INCLUIR ARTE:
//
// - herda a ESTRUTURA da referência (layout, partes, canvas, direção de
//   arte) via duplicate() + a fonte gerenciada da Etapa 2;
// - os dados COMERCIAIS são sempre os do produto de destino (nome, preço,
//   unidade, F7…): nada do produto antigo vaza para a arte nova;
// - a arte nova nasce INDEPENDENTE: mover/apagar a referência não a
//   quebra (ela abre e lê a fonte DELA);
// - F7 de destino que já tem arte BLOQUEIA o cadastro (Etapa 4 fará a
//   versão adicional); destino existente é recusado; falha no meio
//   faz rollback da fonte copiada — nenhum arquivo órfão.
// ---------------------------------------------------------------------------

const pixel =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const SHA = 'a'.repeat(64);
const REF_PSD = 'C:/Biblioteca/ref.psd';
const REF_SK = 'C:/Biblioteca/ref.skcartaz';
const DEST_SK = 'C:/Biblioteca/cafe-torrado.skcartaz';
const DEST_PSD = 'C:/Biblioteca/cafe-torrado.psd';
const PSD_BYTES = new Uint8Array([8, 66, 80, 83, 1, 2, 3, 4]);

const TARGET: CartazProduct = {
  name: 'CAFE TORRADO',
  complement: '',
  priceCents: 1599,
  unit: '500G',
  productCode: '22222',
};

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
        source: { fileName: 'ref.psd', sha256: SHA, sourcePath: REF_PSD },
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

function classicReference(): Cartaz {
  const doc = createDocument();
  doc.product = {
    name: 'REPOLHO',
    complement: 'VERDE',
    priceCents: 289,
    unit: 'KG',
    productCode: '33333',
    hasBoxPrice: true,
    boxPriceCents: 3470,
  };
  return doc;
}

// --- Disco falso: documentos (.skcartaz) + binários (.psd) ------------------

function createDisk() {
  const docs = new Map<string, string>();
  const binaries = new Map<string, Uint8Array>();
  const calls: string[] = [];
  const companionOf = (p: string) => p.replace(/\.psd$/i, '.skcartaz');

  const entriesFromDisk = (): Entry[] => {
    const entries: Entry[] = [];
    for (const [path, bytes] of binaries) {
      void bytes;
      entries.push({ path, name: path.split('/').pop()!, folder: false, content: docs.get(companionOf(path)) });
    }
    for (const [path, content] of docs) {
      entries.push({ path, name: path.split('/').pop()!, folder: false, content });
    }
    return entries;
  };

  const deps: IncludeArtDeps = {
    openDocument: async (path: string) => {
      const sk = path.toLowerCase().endsWith('.psd') ? companionOf(path) : path;
      const content = docs.get(sk);
      if (!content) throw new Error(`Documento não encontrado: ${path}`);
      return deserialize(content);
    },
    findByF7: (f7: string) => findCartazesByF7(f7, indexCartazes(entriesFromDisk())),
    fileExists: async (path: string) => docs.has(path) || binaries.has(path),
    copyFile: async (from: string, to: string) => {
      calls.push(`copy:${from}->${to}`);
      const bytes = binaries.get(from);
      if (!bytes) throw new Error(`Fonte não encontrada: ${from}`);
      binaries.set(to, bytes);
      return to;
    },
    saveDocument: async (path: string, document: Cartaz) => {
      calls.push(`save:${path}`);
      docs.set(path, serialize(document)); // serialize valida, como o storage real
      return path;
    },
    removeFile: async (path: string) => {
      calls.push(`remove:${path}`);
      docs.delete(path);
      binaries.delete(path);
      return true;
    },
  };
  return { docs, binaries, calls, deps, entriesFromDisk };
}

function seedReference(disk: ReturnType<typeof createDisk>, reference: Cartaz = importedReference()) {
  disk.docs.set(REF_SK, serialize(reference));
  disk.binaries.set(REF_PSD, PSD_BYTES);
  return reference;
}

// ---------------------------------------------------------------------------
// buildIncludedProduct / plano puro
// ---------------------------------------------------------------------------

test('produto incluído: só dados do destino — nada do produto antigo vaza', () => {
  const reference = importedReference();
  const product = buildIncludedProduct(reference, TARGET);
  assert.equal(product.name, 'CAFE TORRADO');
  assert.equal(product.complement, '');
  assert.equal(product.priceCents, 1599);
  assert.equal(product.unit, '500G');
  assert.equal(product.productCode, '22222');
  // Vazamentos proibidos do produto da referência:
  assert.equal(product.productImage, undefined, 'a imagem é do produto antigo');
  assert.equal(product.hasBoxPrice, undefined, 'o preço de caixa é do produto antigo');
  assert.equal(product.boxPriceCents, undefined);
  assert.equal(product.boxQuantity, undefined);
  assert.equal(product.category, undefined, 'a categoria do antigo não é copiada em silêncio');
  assert.equal(product.validityText, undefined, 'a validade do antigo não é copiada em silêncio');
  // O modelo da arte (layout) atravessa — não é dado comercial:
  assert.equal(product.posterModel, 'oferta');
});

test('plano (importado): ID novo, estrutura herdada, fonte própria com o mesmo sha256', () => {
  const reference = importedReference();
  const referenceBefore = serialize(reference);
  const plan = planIncludeArt(reference, { targetProduct: TARGET, destinationSkPath: DEST_SK });
  assert.notEqual(plan.document.id, reference.id, 'a arte nova cunha um ID persistente novo');
  assert.equal(plan.destination, DEST_SK);
  assert.deepEqual(plan.sourceCopy, { from: REF_PSD, to: DEST_PSD });
  if (plan.document.layout.template !== 'imported-psd') assert.fail('documento importado esperado');
  if (reference.layout.template !== 'imported-psd') assert.fail('referência importada esperada');
  const newArtwork = plan.document.layout.artwork;
  const refArtwork = reference.layout.artwork;
  assert.equal(newArtwork.source.sourcePath, DEST_PSD, 'a fonte da arte nova é a cópia dela');
  assert.equal(newArtwork.source.fileName, 'cafe-torrado.psd');
  assert.equal(newArtwork.source.sha256, SHA, 'mesmos bytes ⇒ mesmo hash');
  // Estrutura herdada: canvas, partes e camadas idênticos aos da referência.
  assert.deepEqual(newArtwork.canvas, refArtwork.canvas);
  assert.deepEqual(newArtwork.priceParts, refArtwork.priceParts);
  assert.deepEqual(newArtwork.templateParts, refArtwork.templateParts);
  assert.deepEqual(newArtwork.layers, refArtwork.layers);
  assert.equal(newArtwork.staticBackground, refArtwork.staticBackground);
  assert.equal(plan.document.layout.paper, 'A5', 'o formato padrão é o da referência');
  assert.equal(serialize(reference), referenceBefore, 'a referência não é tocada pelo plano');
});

test('plano (clássico): sem cópia de fonte, estrutura e formato da referência', () => {
  const reference = classicReference();
  const plan = planIncludeArt(reference, { targetProduct: TARGET, destinationSkPath: DEST_SK });
  assert.equal(plan.sourceCopy, null, 'arte clássica é autossuficiente');
  assert.equal(plan.document.layout.template, 'oferta-classica');
  assert.equal(plan.document.product.productCode, '22222');
  assert.equal(plan.document.product.hasBoxPrice, undefined, 'caixa do produto antigo não vaza');
  assert.notEqual(plan.document.id, reference.id);
});

test('plano: formato escolhido entra como papel do documento novo', () => {
  const plan = planIncludeArt(importedReference(), {
    targetProduct: TARGET,
    destinationSkPath: DEST_SK,
    paper: 'A4',
  });
  assert.equal(plan.document.layout.paper, 'A4');
});

test('targetProductFromDbf: descrição, preço e F7 do catálogo — sem derivar unidade nem carregar barras', () => {
  const dbf: DbfProduct = {
    record: 7,
    codeRaw: '22222',
    f7: '22222',
    description: 'CAFE TORRADO 500G',
    priceCents: 1599,
    alternativeCents: null,
    barcode: '7891234567890',
    referenceRaw: '',
    alternativeRaw: '',
    issues: [],
  };
  const target = targetProductFromDbf(dbf);
  assert.equal(target.name, 'CAFE TORRADO 500G');
  assert.equal(target.priceCents, 1599);
  assert.equal(target.productCode, '22222');
  assert.equal(target.unit, '', 'a unidade não é fatiada da descrição — fica para preenchimento');
  assert.equal(target.complement, '');
  assert.ok(!('barcode' in target), 'o documento do cartaz não tem campo de barras');
});

// ---------------------------------------------------------------------------
// Orquestração: roteiro completo, independência, bloqueios e rollback
// ---------------------------------------------------------------------------

test('incluir arte: nasce o par próprio, o reinício acha pelo F7 novo e a origem fica intacta', async () => {
  const disk = createDisk();
  const reference = seedReference(disk);
  const originSkBefore = disk.docs.get(REF_SK)!;

  const result = await includeArtFromReference(
    { path: REF_PSD, name: 'ref.psd' },
    { targetProduct: TARGET, destinationSkPath: DEST_SK },
    disk.deps
  );
  assert.equal(result.destination, DEST_SK);
  assert.deepEqual(
    disk.calls,
    [`copy:${REF_PSD}->${DEST_PSD}`, `save:${DEST_SK}`],
    'a fonte é copiada ANTES de gravar o documento'
  );

  // Reinício simulado: o índice é reconstruído só do que está no disco.
  const index = indexCartazes(disk.entriesFromDisk());
  const byNewF7 = findCartazesByF7('22222', index);
  assert.ok(byNewF7.some(item => item.document.id === result.document.id), 'a arte nova é achada pelo F7 novo');
  const found = byNewF7.find(item => item.document.id === result.document.id)!;
  assert.equal(found.document.product.name, 'CAFE TORRADO');
  assert.equal(found.document.product.priceCents, 1599);
  assert.equal(found.document.product.unit, '500G');
  assert.equal(found.document.product.productImage, undefined, 'sem a imagem do produto antigo');
  const byOldF7 = findCartazesByF7('11111', index);
  assert.ok(byOldF7.some(item => item.document.id === reference.id), 'a referência continua achada pelo F7 dela');

  // Origem byte a byte intacta (documento e PSD).
  assert.equal(disk.docs.get(REF_SK), originSkBefore);
  assert.deepEqual(disk.binaries.get(REF_PSD), PSD_BYTES);

  // A arte nova reabre e é editável como qualquer documento.
  const reopened = await disk.deps.openDocument(DEST_SK);
  assert.equal(reopened.id, result.document.id);
  reopened.product = { ...reopened.product, priceCents: 1899 };
  assert.equal(deserialize(serialize(reopened)).product.priceCents, 1899);
});

test('incluir arte: mover/apagar a referência NÃO quebra a arte nova (fonte própria)', async () => {
  const disk = createDisk();
  seedReference(disk);
  const result = await includeArtFromReference(
    { path: REF_PSD, name: 'ref.psd' },
    { targetProduct: TARGET, destinationSkPath: DEST_SK },
    disk.deps
  );

  // A referência some do disco (apagada/movida fora do app).
  disk.docs.delete(REF_SK);
  disk.binaries.delete(REF_PSD);

  // A arte nova continua abrindo…
  const reopened = await disk.deps.openDocument(result.destination);
  assert.equal(reopened.product.productCode, '22222');
  if (reopened.layout.template !== 'imported-psd') assert.fail('documento importado esperado');
  // …e a fonte que a exportação relê é a cópia DELA, com os bytes da arte.
  const sourcePath = reopened.layout.artwork.source.sourcePath!;
  assert.equal(sourcePath, DEST_PSD);
  assert.deepEqual(
    disk.binaries.get(sourcePath),
    PSD_BYTES,
    'a leitura da fonte (o que a exportação consome) segue íntegra sem a referência'
  );
});

test('incluir arte: F7 de destino que já tem arte BLOQUEIA antes de copiar ou gravar', async () => {
  const disk = createDisk();
  seedReference(disk);
  const other = createDocument();
  other.product = { ...other.product, name: 'CAFE EM GRAOS', productCode: '22222' };
  disk.docs.set('C:/Biblioteca/cafe-em-graos.skcartaz', serialize(other));

  await assert.rejects(
    () =>
      includeArtFromReference(
        { path: REF_PSD, name: 'ref.psd' },
        { targetProduct: TARGET, destinationSkPath: DEST_SK },
        disk.deps
      ),
    /já tem .* arte\(s\) na biblioteca/
  );
  assert.deepEqual(disk.calls, [], 'o bloqueio acontece antes de qualquer cópia ou gravação');
  assert.ok(!disk.docs.has(DEST_SK) && !disk.binaries.has(DEST_PSD), 'nada foi criado');
});

test('incluir arte: destino já existente é recusado antes de copiar a fonte', async () => {
  const disk = createDisk();
  seedReference(disk);
  disk.docs.set(DEST_SK, serialize(createDocument()));
  await assert.rejects(
    () =>
      includeArtFromReference(
        { path: REF_PSD, name: 'ref.psd' },
        { targetProduct: TARGET, destinationSkPath: DEST_SK },
        disk.deps
      ),
    /Já existe um documento/
  );
  assert.deepEqual(disk.calls, [], 'nem a fonte é copiada quando o destino já existe');
});

test('incluir arte: falha ao gravar o documento faz rollback da fonte copiada (sem órfãos)', async () => {
  const disk = createDisk();
  seedReference(disk);
  const failingDeps: IncludeArtDeps = {
    ...disk.deps,
    saveDocument: async () => {
      throw new Error('Disco cheio (simulado).');
    },
  };
  await assert.rejects(
    () =>
      includeArtFromReference(
        { path: REF_PSD, name: 'ref.psd' },
        { targetProduct: TARGET, destinationSkPath: DEST_SK },
        failingDeps
      ),
    /Disco cheio/
  );
  assert.ok(disk.calls.includes(`remove:${DEST_PSD}`), 'a fonte copiada foi removida no rollback');
  assert.ok(!disk.binaries.has(DEST_PSD), 'nenhum PSD órfão ficou no disco');
  assert.ok(!disk.docs.has(DEST_SK), 'nenhum documento órfão ficou no disco');
});

test('incluir arte: destino sem F7 ou sem unidade é recusado sem gravar nada', async () => {
  const disk = createDisk();
  seedReference(disk);
  await assert.rejects(
    () =>
      includeArtFromReference(
        { path: REF_PSD, name: 'ref.psd' },
        { targetProduct: { ...TARGET, productCode: null }, destinationSkPath: DEST_SK },
        disk.deps
      ),
    /Informe o F7/
  );
  await assert.rejects(
    () =>
      includeArtFromReference(
        { path: REF_PSD, name: 'ref.psd' },
        { targetProduct: { ...TARGET, unit: ' ' }, destinationSkPath: DEST_SK },
        disk.deps
      ),
    /Informe a unidade/
  );
  assert.deepEqual(disk.calls, []);
});

// ---------------------------------------------------------------------------
// Contrato e fiação
// ---------------------------------------------------------------------------

test('contrato Etapa 3: Incluir Arte está implementado, com identidade nova e cadastro novo', () => {
  assert.equal(ART_ACTION_CONTRACT['incluir-arte'].implemented, true);
  assert.equal(ART_ACTION_CONTRACT['incluir-arte'].identity, 'nova');
  assert.equal(ART_ACTION_CONTRACT['incluir-arte'].disk, 'cria-cadastro-novo');
});

test('fiação: a Library expõe a ação e o diálogo usa o DBF somente pela leitura homologada', () => {
  const librarySource = readFileSync('src/components/library/Library.tsx', 'utf-8');
  assert.ok(librarySource.includes('Incluir Arte'), 'a ação aparece na biblioteca');
  assert.ok(librarySource.includes('includeArtFromReference'), 'a Library liga a orquestração');
  assert.ok(librarySource.includes('handleIncludeArt'), 'o gesto passa pelo handler da Library');

  const dialogSource = readFileSync('src/components/library/IncludeArt.tsx', 'utf-8');
  assert.ok(dialogSource.includes('selectDbf'), 'o catálogo é carregado pelo serviço homologado');
  assert.ok(dialogSource.includes('parseInWorker'), 'o parse é o do fluxo de importação');
  assert.ok(!dialogSource.includes('invoke('), 'o diálogo não chama o Tauri direto — DBF é só leitura pelo serviço');
  assert.ok(dialogSource.includes('targetProductFromDbf'), 'o produto de destino nasce do registro do DBF');

  const includeSource = readFileSync('src/features/cartazes/includeArt.ts', 'utf-8');
  assert.ok(includeSource.includes('planLibraryDuplicate'), 'a fonte gerenciada reusa a maquinaria da Etapa 2');
});
