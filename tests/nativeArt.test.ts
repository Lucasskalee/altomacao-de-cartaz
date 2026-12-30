import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDocument, deserialize, serialize } from '../src/features/cartazes/serialization';
import { validate } from '../src/features/cartazes/validation';
import { findCartazesByF7, indexCartazes } from '../src/features/cartazes/f7';
import {
  includeArtFromReference,
  planIncludeArt,
  type IncludeArtDeps,
} from '../src/features/cartazes/includeArt';
import { planLibraryDuplicate } from '../src/features/cartazes/duplicateArt';
import { planSaveWrites } from '../src/features/cartazes/saveFlow';
import {
  isNativeDocument,
  markDocumentAsNative,
  NATIVE_DOCUMENT_KIND,
  NATIVE_SAVE_PSD_REASON,
} from '../src/features/cartazes/nativeArt';
import type { Cartaz, CartazProduct, Entry } from '../src/features/cartazes/types';

// ---------------------------------------------------------------------------
// Etapa 2 do módulo Incluir Arte (2026-12-29) — ARTE NATIVA:
// documento .skcartaz independente, sem criar/copiar/depender de PSD.
//
// - identidade pelo MARCADOR metadata.documentKind === 'native' (nunca
//   pela ausência física de arquivo); ausência do marcador = vinculada;
// - o nascimento reusa o MESMO plano/orquestração do Incluir Arte
//   (nenhum segundo mecanismo de duplicação): sourceCopy null,
//   source.sourcePath null, fileName/sha256 preservados como proveniência;
// - salvar respeita o tipo: plano de PSD de uma nativa vira projeto com
//   motivo de bloqueio; vinculadas e clássicos intocados.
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

// --- Disco falso (mesmo desenho de includeArt.test.ts) ----------------------

function createDisk() {
  const docs = new Map<string, string>();
  const binaries = new Map<string, Uint8Array>();
  const calls: string[] = [];
  const companionOf = (p: string) => p.replace(/\.psd$/i, '.skcartaz');

  const entriesFromDisk = (): Entry[] => {
    const entries: Entry[] = [];
    for (const [path] of binaries) {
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
      docs.set(path, serialize(document));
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
// Identidade: o marcador
// ---------------------------------------------------------------------------

test('identidade: ausência do marcador = vinculada; marcador = nativa; kind do artwork intocado', () => {
  const doc = importedReference();
  assert.equal(isNativeDocument(doc), false);
  assert.equal(doc.metadata.documentKind, undefined);
  markDocumentAsNative(doc);
  assert.equal(isNativeDocument(doc), true);
  assert.equal(doc.metadata.documentKind, NATIVE_DOCUMENT_KIND);
  if (doc.layout.template !== 'imported-psd') assert.fail('importado esperado');
  assert.equal(doc.layout.artwork.kind, 'imported-psd', 'o discriminador do motor de renderização não muda');
  // Documento clássico sem marcador também é "não nativo".
  assert.equal(isNativeDocument(createDocument()), false);
  assert.equal(isNativeDocument(null), false);
  assert.equal(isNativeDocument(undefined), false);
});

test('identidade: documento nativo passa na validação do app e no ida-e-volta serialize/deserialize', () => {
  const plan = planIncludeArt(importedReference(), {
    targetProduct: TARGET,
    destinationSkPath: DEST_SK,
    artKind: 'native',
  });
  validate(plan.document);
  const roundTrip = deserialize(serialize(plan.document));
  assert.equal(isNativeDocument(roundTrip), true);
  assert.equal(roundTrip.id, plan.document.id);
});

// ---------------------------------------------------------------------------
// Plano: modo nativo × modo vinculado
// ---------------------------------------------------------------------------

test('plano nativo: marcador, sem cópia, sourcePath nulo, proveniência preservada, estrutura herdada', () => {
  const reference = importedReference();
  const referenceBefore = serialize(reference);
  const plan = planIncludeArt(reference, {
    targetProduct: TARGET,
    destinationSkPath: DEST_SK,
    artKind: 'native',
  });
  assert.equal(plan.sourceCopy, null, 'nenhuma fonte é copiada no modo nativo');
  assert.equal(plan.destination, DEST_SK);
  assert.notEqual(plan.document.id, reference.id, 'ID persistente novo');
  assert.equal(isNativeDocument(plan.document), true, 'nasce marcada como nativa');
  if (plan.document.layout.template !== 'imported-psd') assert.fail('documento importado esperado');
  if (reference.layout.template !== 'imported-psd') assert.fail('referência importada esperada');
  const newArtwork = plan.document.layout.artwork;
  const refArtwork = reference.layout.artwork;
  assert.equal(newArtwork.source.sourcePath, null, 'vínculo operacional eliminado');
  assert.equal(newArtwork.source.fileName, 'ref.psd', 'proveniência: nome da fonte de origem');
  assert.equal(newArtwork.source.sha256, SHA, 'proveniência: hash da fonte de origem');
  // Estrutura herdada integralmente (o que a renderização consome):
  assert.deepEqual(newArtwork.canvas, refArtwork.canvas);
  assert.deepEqual(newArtwork.priceParts, refArtwork.priceParts);
  assert.deepEqual(newArtwork.templateParts, refArtwork.templateParts);
  assert.deepEqual(newArtwork.layers, refArtwork.layers);
  assert.equal(newArtwork.staticBackground, refArtwork.staticBackground);
  assert.equal(newArtwork.originalPreview, refArtwork.originalPreview);
  assert.equal(plan.document.layout.paper, 'A5', 'formato padrão é o da referência');
  // Firewall comercial continua valendo no modo nativo:
  assert.equal(plan.document.product.name, 'CAFE TORRADO');
  assert.equal(plan.document.product.priceCents, 1599);
  assert.equal(plan.document.product.productCode, '22222');
  assert.equal(plan.document.product.hasBoxPrice, undefined, 'caixa do produto antigo não vaza');
  assert.equal(plan.document.product.productImage, undefined, 'imagem do produto antigo não vaza');
  assert.equal(serialize(reference), referenceBefore, 'a referência não é tocada pelo plano');
});

test('plano vinculado (padrão): sem marcador e com cópia de fonte — comportamento histórico intacto', () => {
  const plan = planIncludeArt(importedReference(), {
    targetProduct: TARGET,
    destinationSkPath: DEST_SK,
  });
  assert.equal(isNativeDocument(plan.document), false);
  assert.deepEqual(plan.sourceCopy, { from: REF_PSD, to: DEST_PSD });
  if (plan.document.layout.template !== 'imported-psd') assert.fail('documento importado esperado');
  assert.equal(plan.document.layout.artwork.source.sourcePath, DEST_PSD);
});

test('plano nativo com referência clássica: documento independente como hoje, sem marcador', () => {
  const classic = createDocument();
  classic.product = { name: 'REPOLHO', complement: 'VERDE', priceCents: 289, unit: 'KG', productCode: '33333' };
  const plan = planIncludeArt(classic, {
    targetProduct: TARGET,
    destinationSkPath: DEST_SK,
    artKind: 'native',
  });
  assert.equal(plan.sourceCopy, null);
  assert.equal(plan.document.layout.template, 'oferta-classica');
  assert.equal(
    isNativeDocument(plan.document),
    false,
    'arte clássica já é documento independente por natureza — fora da dicotomia vinculada × nativa'
  );
});

test('duplicar uma arte nativa pela biblioteca mantém a identidade nativa e não cria fonte', () => {
  const native = planIncludeArt(importedReference(), {
    targetProduct: TARGET,
    destinationSkPath: DEST_SK,
    artKind: 'native',
  }).document;
  const copy = planLibraryDuplicate(native, 'C:/Biblioteca/outra.skcartaz');
  assert.equal(copy.sourceCopy, null);
  assert.equal(isNativeDocument(copy.document), true, 'a cópia de uma nativa também é nativa');
  if (copy.document.layout.template !== 'imported-psd') assert.fail('documento importado esperado');
  assert.equal(copy.document.layout.artwork.source.sourcePath, null);
});

// ---------------------------------------------------------------------------
// Salvar respeita o tipo (planSaveWrites)
// ---------------------------------------------------------------------------

test('salvar: nativa no fluxo de PSD vira projeto com motivo; vinculada e clássico intocados', () => {
  const nativePsd = planSaveWrites('psd', true, true);
  assert.equal(nativePsd.writePsd, false, 'nativa nunca gera PSD ao salvar');
  assert.equal(nativePsd.writeSkcartaz, true, 'o artefato da nativa é o .skcartaz');
  assert.equal(nativePsd.syncExistingCompanion, false);
  assert.equal(nativePsd.createCompanionForNewPsd, false);
  assert.equal(nativePsd.psdBlockedReason, NATIVE_SAVE_PSD_REASON, 'o bloqueio do PSD tem motivo pronto para exibir');

  const nativeProject = planSaveWrites('project', true, true);
  assert.equal(nativeProject.writePsd, false);
  assert.equal(nativeProject.writeSkcartaz, true);
  assert.equal(nativeProject.psdBlockedReason, undefined, 'fluxo de projeto nunca geraria PSD — sem motivo');

  const nativeAutosave = planSaveWrites('autosave', true, true);
  assert.equal(nativeAutosave.writePsd, false);
  assert.equal(nativeAutosave.writeSkcartaz, false);
  assert.equal(nativeAutosave.internalRecoverySnapshot, true);

  const linkedPsd = planSaveWrites('psd', true, false);
  assert.equal(linkedPsd.writePsd, true, 'vinculada continua gerando o PSD');
  assert.equal(linkedPsd.psdBlockedReason, undefined);
  const linkedDefault = planSaveWrites('psd', true);
  assert.deepEqual(linkedDefault, linkedPsd, 'o parâmetro novo é opcional e o padrão é o comportamento atual');
});

// ---------------------------------------------------------------------------
// Orquestração: nascimento, independência, bloqueios e rollback
// ---------------------------------------------------------------------------

test('incluir arte nativa: nasce só o .skcartaz (nenhum PSD), acha pelo F7 e a referência fica intacta', async () => {
  const disk = createDisk();
  const reference = seedReference(disk);
  const originSkBefore = disk.docs.get(REF_SK)!;

  const result = await includeArtFromReference(
    { path: REF_PSD, name: 'ref.psd' },
    { targetProduct: TARGET, destinationSkPath: DEST_SK, artKind: 'native' },
    disk.deps
  );
  assert.equal(result.destination, DEST_SK);
  assert.deepEqual(disk.calls, [`save:${DEST_SK}`], 'nenhuma cópia de fonte acontece no modo nativo');
  assert.equal(disk.binaries.has(DEST_PSD), false, 'nenhum arquivo PSD é criado no destino');
  assert.equal(disk.binaries.size, 1, 'o único binário no disco continua sendo o PSD da referência');
  assert.equal(isNativeDocument(result.document), true);

  // Reinício simulado: índice reconstruído só do disco.
  const index = indexCartazes(disk.entriesFromDisk());
  const byNewF7 = findCartazesByF7('22222', index);
  assert.ok(byNewF7.some(item => item.document.id === result.document.id), 'a nativa é achada pelo F7 novo');
  const byOldF7 = findCartazesByF7('11111', index);
  assert.ok(byOldF7.some(item => item.document.id === reference.id), 'a referência continua achada pelo F7 dela');

  // Referência byte a byte intacta.
  assert.equal(disk.docs.get(REF_SK), originSkBefore);
  assert.deepEqual(disk.binaries.get(REF_PSD), PSD_BYTES);
});

test('incluir arte nativa: remover a referência (documento e PSD) não quebra a arte nova', async () => {
  const disk = createDisk();
  seedReference(disk);
  const result = await includeArtFromReference(
    { path: REF_PSD, name: 'ref.psd' },
    { targetProduct: TARGET, destinationSkPath: DEST_SK, artKind: 'native' },
    disk.deps
  );
  disk.docs.delete(REF_SK);
  disk.binaries.delete(REF_PSD);

  const reopened = await disk.deps.openDocument(result.destination);
  assert.equal(reopened.product.productCode, '22222');
  assert.equal(isNativeDocument(reopened), true);
  if (reopened.layout.template !== 'imported-psd') assert.fail('documento importado esperado');
  assert.equal(reopened.layout.artwork.source.sourcePath, null, 'nada aponta para o PSD removido');
  // Editar e salvar de novo funciona só com o documento:
  reopened.product = { ...reopened.product, priceCents: 1899 };
  await disk.deps.saveDocument(result.destination, reopened);
  const again = await disk.deps.openDocument(result.destination);
  assert.equal(again.product.priceCents, 1899);
  assert.equal(isNativeDocument(again), true, 'o marcador sobrevive à edição e ao salvamento');
});

test('incluir arte nativa: PSD homônimo no destino NÃO é associado nem altera o documento', async () => {
  const disk = createDisk();
  seedReference(disk);
  const result = await includeArtFromReference(
    { path: REF_PSD, name: 'ref.psd' },
    { targetProduct: TARGET, destinationSkPath: DEST_SK, artKind: 'native' },
    disk.deps
  );
  const savedBefore = disk.docs.get(DEST_SK)!;
  // Um PSD com o mesmo nome-base aparece ao lado da nativa (homônimo).
  disk.binaries.set(DEST_PSD, new Uint8Array([1, 2, 3]));
  const reopened = await disk.deps.openDocument(result.destination);
  assert.equal(isNativeDocument(reopened), true);
  if (reopened.layout.template !== 'imported-psd') assert.fail('documento importado esperado');
  assert.equal(reopened.layout.artwork.source.sourcePath, null, 'o vínculo continua nulo com o homônimo presente');
  assert.equal(disk.docs.get(DEST_SK), savedBefore, 'o documento gravado não é reescrito por causa do homônimo');
});

test('incluir arte nativa: F7 duplicado bloqueia e nada é gravado', async () => {
  const disk = createDisk();
  seedReference(disk);
  await assert.rejects(
    () =>
      includeArtFromReference(
        { path: REF_PSD, name: 'ref.psd' },
        { targetProduct: { ...TARGET, productCode: '11111' }, destinationSkPath: DEST_SK, artKind: 'native' },
        disk.deps
      ),
    /já tem \d+ arte\(s\) na biblioteca/
  );
  assert.deepEqual(disk.calls, [], 'o bloqueio acontece antes de copiar ou gravar qualquer arquivo');
  assert.equal(disk.docs.has(DEST_SK), false);
  assert.equal(disk.binaries.has(DEST_PSD), false);
});

test('incluir arte nativa: falha ao gravar não deixa arquivos órfãos', async () => {
  const disk = createDisk();
  seedReference(disk);
  const failingDeps: IncludeArtDeps = {
    ...disk.deps,
    saveDocument: async () => {
      throw new Error('Falha de gravação forçada (teste).');
    },
  };
  await assert.rejects(
    () =>
      includeArtFromReference(
        { path: REF_PSD, name: 'ref.psd' },
        { targetProduct: TARGET, destinationSkPath: DEST_SK, artKind: 'native' },
        failingDeps
      ),
    /Falha de gravação forçada/
  );
  assert.equal(disk.docs.has(DEST_SK), false, 'nenhum documento parcial');
  assert.equal(disk.binaries.has(DEST_PSD), false, 'nenhum PSD parcial');
  assert.equal(disk.docs.size, 1, 'só o documento da referência permanece');
  assert.equal(disk.binaries.size, 1, 'só o PSD da referência permanece');
});

test('incluir arte nativa: destino existente é recusado antes de gravar', async () => {
  const disk = createDisk();
  seedReference(disk);
  disk.docs.set(DEST_SK, serialize(createDocument()));
  await assert.rejects(
    () =>
      includeArtFromReference(
        { path: REF_PSD, name: 'ref.psd' },
        { targetProduct: TARGET, destinationSkPath: DEST_SK, artKind: 'native' },
        disk.deps
      ),
    /Já existe um documento/
  );
  assert.deepEqual(disk.calls, [], 'nada é copiado nem gravado quando o destino já existe');
});
