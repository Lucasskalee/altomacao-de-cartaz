import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import React from 'react';
import { renderToString } from 'react-dom/server';
import { mockIPC, clearMocks } from '@tauri-apps/api/mocks';
import { initializeCanvas } from 'ag-psd';
import { createDocument, deserialize, duplicate, serialize } from '../src/features/cartazes/serialization';
import { analyzePsd } from '../src/features/psd/importer';
import { ART_ACTION_CONTRACT, type ArtActionKind } from '../src/features/cartazes/artActions';
import { duplicateLibraryEntry, planLibraryDuplicate } from '../src/features/cartazes/duplicateArt';
import type { Cartaz } from '../src/features/cartazes/types';

// ---------------------------------------------------------------------------
// Etapa 2 (2026-12-24, plano "Incluir Arte") — responsabilidades separadas:
//
// - SALVAR atualiza a MESMA arte (mesmo ID persistente, mesmo F7);
// - SALVAR COMO / DUPLICAR / CONVERTER criam cópias INDEPENDENTES (ID
//   novo, nenhuma referência mutável compartilhada com a origem);
// - EXPORTAR / IMPRIMIR são saídas: não tocam biblioteca nem identidade;
// - INCLUIR ARTE era, nesta etapa, só a costura declarada; a ação foi
//   implementada na Etapa 3 (tests/includeArt.test.ts).
//
// O defeito concreto que esta etapa corrige: a "Duplicar…" da biblioteca
// gravava só o .skcartaz duplicado, e o documento da cópia continuava
// apontando para o PSD-FONTE DA ORIGEM — salvar a origem regravava a base
// da cópia, e apagar a origem quebrava a cópia. Agora a duplicação
// materializa uma fonte própria para a cópia (duplicateArt.ts).
// ---------------------------------------------------------------------------

// --- Shims de canvas (mesmos de saveCompanionBirth.test.ts) -----------------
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
if (typeof document === 'undefined' || !('createElement' in (globalThis as any).document)) {
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { createElement: () => fakeCanvas() },
  });
}

// ---------------------------------------------------------------------------
// Contrato das ações (artActions.ts)
// ---------------------------------------------------------------------------

test('contrato Etapa 2: as sete ações estão declaradas com os efeitos do plano', () => {
  const kinds = Object.keys(ART_ACTION_CONTRACT).sort();
  assert.deepEqual(kinds, [
    'converter-formato',
    'duplicar',
    'exportar',
    'imprimir',
    'incluir-arte',
    'salvar',
    'salvar-como',
  ] as ArtActionKind[]);
  for (const contract of Object.values(ART_ACTION_CONTRACT)) {
    assert.equal(contract.kind in ART_ACTION_CONTRACT, true);
  }
});

test('contrato: Salvar preserva a identidade; Exportar/Imprimir são saídas sem efeito na biblioteca', () => {
  assert.equal(ART_ACTION_CONTRACT.salvar.identity, 'preserva');
  assert.equal(ART_ACTION_CONTRACT.salvar.disk, 'atualiza-a-mesma-arte');
  for (const kind of ['exportar', 'imprimir'] as const) {
    assert.equal(ART_ACTION_CONTRACT[kind].identity, 'preserva', kind);
    assert.equal(ART_ACTION_CONTRACT[kind].disk, 'nenhum', kind);
    assert.equal(ART_ACTION_CONTRACT[kind].implemented, true, kind);
  }
});

test('contrato: Salvar Como/Duplicar/Converter cunham identidade nova; Incluir Arte cria cadastro novo', () => {
  for (const kind of ['salvar-como', 'duplicar', 'converter-formato'] as const) {
    assert.equal(ART_ACTION_CONTRACT[kind].identity, 'nova', kind);
    assert.equal(ART_ACTION_CONTRACT[kind].disk, 'cria-copia-independente', kind);
    assert.equal(ART_ACTION_CONTRACT[kind].implemented, true, kind);
  }
  assert.equal(ART_ACTION_CONTRACT['incluir-arte'].identity, 'nova');
  assert.equal(ART_ACTION_CONTRACT['incluir-arte'].disk, 'cria-cadastro-novo');
  // Na Etapa 2 isto era `false` (só a costura). A Etapa 3 (2026-12-24)
  // implementou a ação na biblioteca — includeArt.ts + diálogo na
  // Library — e o marcador virou `true`, como o contrato previa.
  assert.equal(
    ART_ACTION_CONTRACT['incluir-arte'].implemented,
    true,
    'Incluir Arte foi implementado na Etapa 3'
  );
});

// ---------------------------------------------------------------------------
// duplicate(): a base de identidade de todas as cópias
// ---------------------------------------------------------------------------

test('duplicate(): ID novo e clone profundo — mutar a cópia não toca a origem em memória', () => {
  const origin = createDocument();
  origin.product = { ...origin.product, name: 'ACHOCOLATADO', priceCents: 895, productCode: '12345' };
  origin.metadata = { createdAt: '2020-01-01T00:00:00.000Z', updatedAt: '2020-01-01T00:00:00.000Z' };
  const copy = duplicate(origin);
  assert.notEqual(copy.id, origin.id, 'a cópia cunha um ID persistente novo');
  assert.notEqual(copy.metadata.createdAt, origin.metadata.createdAt, 'a cópia nasce com datas próprias');
  copy.product.priceCents = 1;
  copy.product.name = 'OUTRO';
  assert.equal(origin.product.priceCents, 895, 'origem intacta após mutar o produto da cópia');
  assert.equal(origin.product.name, 'ACHOCOLATADO');
});

// ---------------------------------------------------------------------------
// planLibraryDuplicate: a fonte da cópia é dela
// ---------------------------------------------------------------------------

function importedDoc(): Cartaz {
  const base = createDocument();
  return {
    ...base,
    layout: {
      template: 'imported-psd',
      paper: 'A5',
      orientation: 'portrait',
      artwork: {
        kind: 'imported-psd',
        compatibility: 'ready',
        source: { fileName: 'origem.psd', sha256: 'abc123', sourcePath: 'C:/Biblioteca/origem.psd' },
        canvas: { width: 100, height: 100, resolutionPpi: 300, fit: 'contain' },
        staticBackground: '',
        originalPreview: '',
        priceParts: [],
        layers: [],
        warnings: [],
      },
    } as any,
  } as Cartaz;
}

test('plano de duplicar (importado): a cópia ganha fonte própria, com o mesmo sha256 da fonte original', () => {
  const origin = importedDoc();
  const plan = planLibraryDuplicate(origin, 'C:/Biblioteca/copia-origem.skcartaz');
  assert.notEqual(plan.document.id, origin.id);
  assert.deepEqual(plan.sourceCopy, {
    from: 'C:/Biblioteca/origem.psd',
    to: 'C:/Biblioteca/copia-origem.psd',
  });
  if (plan.document.layout.template !== 'imported-psd') assert.fail('documento importado esperado');
  assert.equal(plan.document.layout.artwork.source.sourcePath, 'C:/Biblioteca/copia-origem.psd');
  assert.equal(plan.document.layout.artwork.source.fileName, 'copia-origem.psd');
  assert.equal(plan.document.layout.artwork.source.sha256, 'abc123', 'mesmos bytes ⇒ mesmo hash');
  if (origin.layout.template !== 'imported-psd') assert.fail('origem importada esperada');
  assert.equal(
    origin.layout.artwork.source.sourcePath,
    'C:/Biblioteca/origem.psd',
    'o documento de origem não é reapontado'
  );
});

test('plano de duplicar (clássico): arte autossuficiente não precisa copiar fonte', () => {
  const origin = createDocument();
  const plan = planLibraryDuplicate(origin, 'C:/Biblioteca/copia.skcartaz');
  assert.equal(plan.sourceCopy, null);
  assert.notEqual(plan.document.id, origin.id);
});

test('plano de duplicar: destino com o mesmo nome-base da fonte não gera cópia de fonte', () => {
  const origin = importedDoc();
  const plan = planLibraryDuplicate(origin, 'C:/Biblioteca/origem.skcartaz');
  assert.equal(plan.sourceCopy, null, 'a "cópia" seria o próprio arquivo da origem');
});

// ---------------------------------------------------------------------------
// duplicateLibraryEntry: a orquestração com dependências falsas
// ---------------------------------------------------------------------------

function fakeDeps(doc: Cartaz, chosen: string | null, existing: Set<string> = new Set()) {
  const calls: string[] = [];
  const saved = new Map<string, Cartaz>();
  const deps = {
    openDocument: async () => doc,
    chooseSave: async (_name: string) => chosen,
    fileExists: async (p: string) => existing.has(p),
    copyFile: async (from: string, to: string) => {
      calls.push(`copy:${from}->${to}`);
      return to;
    },
    saveDocument: async (p: string, d: Cartaz) => {
      calls.push(`save:${p}`);
      saved.set(p, d);
      return p;
    },
  };
  return { deps, calls, saved };
}

test('duplicar pela biblioteca (importado): copia a fonte ANTES de gravar e normaliza o destino para o par', async () => {
  const origin = importedDoc();
  // O usuário escolheu o nome com extensão .psd no diálogo: o documento da
  // cópia vai para o .skcartaz do mesmo nome-base, e a fonte para o .psd.
  const { deps, calls, saved } = fakeDeps(origin, 'C:/Biblioteca/copia-origem.psd');
  const result = await duplicateLibraryEntry({ path: 'C:/Biblioteca/origem.psd', name: 'origem.psd' }, deps);
  assert.ok(result);
  assert.equal(result.destination, 'C:/Biblioteca/copia-origem.skcartaz');
  assert.deepEqual(calls, [
    'copy:C:/Biblioteca/origem.psd->C:/Biblioteca/copia-origem.psd',
    'save:C:/Biblioteca/copia-origem.skcartaz',
  ]);
  const written = saved.get('C:/Biblioteca/copia-origem.skcartaz')!;
  assert.notEqual(written.id, origin.id);
  if (written.layout.template !== 'imported-psd') assert.fail('documento importado esperado');
  assert.equal(written.layout.artwork.source.sourcePath, 'C:/Biblioteca/copia-origem.psd');
});

test('duplicar pela biblioteca (clássico): grava só o documento, sem copiar fonte', async () => {
  const origin = createDocument();
  const { deps, calls } = fakeDeps(origin, 'C:/Biblioteca/copia.skcartaz');
  const result = await duplicateLibraryEntry({ path: 'C:/Biblioteca/x.skcartaz', name: 'x.skcartaz' }, deps);
  assert.ok(result);
  assert.deepEqual(calls, ['save:C:/Biblioteca/copia.skcartaz']);
});

test('duplicar pela biblioteca: cancelar o diálogo não copia nem grava nada', async () => {
  const { deps, calls } = fakeDeps(importedDoc(), null);
  const result = await duplicateLibraryEntry({ path: 'C:/Biblioteca/origem.psd', name: 'origem.psd' }, deps);
  assert.equal(result, null);
  assert.deepEqual(calls, []);
});

test('duplicar pela biblioteca: destino já existente para ANTES de qualquer gravação', async () => {
  const origin = importedDoc();
  const destExists = fakeDeps(origin, 'C:/Biblioteca/copia-origem.skcartaz', new Set(['C:/Biblioteca/copia-origem.skcartaz']));
  await assert.rejects(
    () => duplicateLibraryEntry({ path: 'C:/Biblioteca/origem.psd', name: 'origem.psd' }, destExists.deps),
    /Já existe um documento/
  );
  assert.deepEqual(destExists.calls, [], 'nem a fonte é copiada quando o documento já existe');

  const psdExists = fakeDeps(origin, 'C:/Biblioteca/copia-origem.skcartaz', new Set(['C:/Biblioteca/copia-origem.psd']));
  await assert.rejects(
    () => duplicateLibraryEntry({ path: 'C:/Biblioteca/origem.psd', name: 'origem.psd' }, psdExists.deps),
    /Já existe um arquivo PSD/
  );
  assert.deepEqual(psdExists.calls, [], 'o documento não é gravado quando o PSD da cópia já existe');
});

// ---------------------------------------------------------------------------
// Fiação: quem implementa cada responsabilidade
// ---------------------------------------------------------------------------

test('fiação: a Duplicar da biblioteca passa pela orquestração da Etapa 2', async () => {
  const fs = await import('node:fs');
  const librarySource = fs.readFileSync('src/components/library/Library.tsx', 'utf-8');
  assert.ok(librarySource.includes('duplicateLibraryEntry'), 'Library usa duplicateLibraryEntry');
  assert.ok(
    !librarySource.includes('duplicate(await storage.openDocument'),
    'o caminho antigo (documento duplicado apontando para a fonte da origem) não pode voltar'
  );
  const storageSource = fs.readFileSync('src/features/cartazes/storage.ts', 'utf-8');
  assert.ok(storageSource.includes("action: 'copyFile'"), 'storage expõe a cópia binária');
  const rustSource = fs.readFileSync('src-tauri/src/storage.rs', 'utf-8');
  assert.ok(rustSource.includes('"copyFile"'), 'o Rust implementa a ação copyFile');
  assert.ok(rustSource.includes('fs::copy'), 'a cópia é binária, sem sobrescrita');
});

test('fiação: Exportar PNG não grava documento, histórico nem biblioteca', async () => {
  const fs = await import('node:fs');
  const source = fs.readFileSync('src/components/editor/exportPng.ts', 'utf-8');
  for (const forbidden of ['saveDocument', 'recordSaveVersion', 'upsertLibraryEntry', 'copyFile']) {
    assert.ok(!source.includes(forbidden), `exportPng não pode conter ${forbidden}`);
  }
});

test('fiação: Exportar PSD do editor e Imprimir são saídas — não salvam, não registram histórico, não tocam a biblioteca', async () => {
  const fs = await import('node:fs');
  const appSource = fs.readFileSync('src/App.tsx', 'utf-8');
  const exportStart = appSource.indexOf('const handleExportOrOpenPsd');
  const exportEnd = appSource.indexOf('const handleConvertFormat', exportStart);
  assert.ok(exportStart >= 0 && exportEnd > exportStart, 'trecho de Exportar PSD localizado');
  const exportBody = appSource.slice(exportStart, exportEnd);
  for (const forbidden of ['editor.save(', 'recordSaveVersion', 'upsertLibraryEntry', 'saveDocument']) {
    assert.ok(!exportBody.includes(forbidden), `Exportar PSD não pode conter ${forbidden}`);
  }
  const printStart = appSource.indexOf('const handlePrintBatch');
  const printEnd = appSource.indexOf('const run = (action', printStart);
  assert.ok(printStart >= 0 && printEnd > printStart, 'trecho de Imprimir localizado');
  const printBody = appSource.slice(printStart, printEnd);
  for (const forbidden of ['saveDocument', 'copyFile', 'invoke(', 'files(']) {
    assert.ok(!printBody.includes(forbidden), `Imprimir não pode conter ${forbidden}`);
  }
});

// ---------------------------------------------------------------------------
// Integração 1 — SALVAR preserva a identidade; SALVAR COMO cria uma cópia
// que evolui sem tocar a origem (par real Achocolatado, a fixture
// homologada; pula limpo onde o par não existe)
// ---------------------------------------------------------------------------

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
const HAS_PAIR = existsSync(ACHO_PSD_PATH) && existsSync(ACHO_SKCARTAZ_PATH);

const PSD_PATH = 'C:/Biblioteca/Caixas/achocolatado.psd';
const SK_PATH = 'C:/Biblioteca/Caixas/achocolatado.skcartaz';
const BAK_PATH = 'C:/Biblioteca/Caixas/achocolatado.bak.skcartaz';
const NEW_PSD = 'C:/Biblioteca/Caixas/achocolatado-novo.psd';
const NEW_SK = 'C:/Biblioteca/Caixas/achocolatado-novo.skcartaz';

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

async function createPairHarness() {
  const descriptors = ['window', 'isTauri'].map(
    key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const
  );
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { crypto: globalThis.crypto } });
  Object.defineProperty(globalThis, 'isTauri', { configurable: true, value: true });

  const realPsdBytes = new Uint8Array(readFileSync(ACHO_PSD_PATH));
  const disk = new Map<string, string>();
  const psdWrites = new Map<string, Uint8Array>();
  psdWrites.set(PSD_PATH, realPsdBytes);
  const seeded = deserialize(readFileSync(ACHO_SKCARTAZ_PATH, 'utf8'));
  if (seeded.layout.template !== 'imported-psd') throw new Error('documento PSD esperado');
  seeded.layout.artwork.source = { ...seeded.layout.artwork.source, sourcePath: PSD_PATH };
  disk.set(SK_PATH, serialize(seeded));

  mockIPC((cmd, args: any) => {
    if (cmd === 'files') {
      const r = args.request;
      if (r.action === 'list') return { root: 'C:/Biblioteca', entries: [] };
      if (r.action === 'exists') return disk.has(r.path) || psdWrites.has(r.path);
      if (r.action === 'save') {
        disk.set(r.path, r.content);
        return r.path;
      }
      if (r.action === 'read') return disk.get(r.path);
      if (r.action === 'saveDialog') return NEW_PSD;
      if (r.action === 'mkdir') return r.path;
      throw new Error(`Ação inesperada no mock: ${r.action}`);
    }
    if (cmd === 'read_psd_path') {
      const captured = psdWrites.get(args.path) ?? realPsdBytes;
      return toArrayBuffer(captured);
    }
    if (cmd === 'write_scantech_psd') {
      const req = args.request;
      psdWrites.set(req.outputPath, new Uint8Array(req.bytes));
      return { fileSize: req.bytes.length };
    }
    throw new Error(`Comando inesperado no mock: ${cmd}`);
  });

  const cleanup = () => {
    clearMocks();
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  };

  try {
    const { useCartaz } = await import('../src/hooks/useCartaz');
    let api: any = null;
    function Probe() {
      api = useCartaz({
        confirmAction: async () => true,
        resolvePsdConflict: async () => ({ action: 'replace' }) as any,
      });
      return null;
    }
    renderToString(React.createElement(Probe));
    assert.ok(api, 'API do hook capturada');
    return { api, disk, psdWrites, cleanup, seededId: seeded.id };
  } catch (err) {
    cleanup();
    throw err;
  }
}

test(
  'Salvar (sem "como"): o companion sincronizado mantém o MESMO ID persistente e o mesmo F7',
  { skip: !HAS_PAIR },
  async () => {
    const h = await createPairHarness();
    try {
      const skBefore = h.disk.get(SK_PATH)!;
      await h.api.open(PSD_PATH);
      assert.equal(h.api.current().id, h.seededId, 'abrir pelo companion preserva o ID');
      const f7Before = h.api.current().product.productCode;

      h.api.change('price', '9,47');
      const saved = await h.api.save(false, {
        skipOverwriteConfirm: true,
        suppressFormatConversion: true,
      });
      assert.ok(saved, 'Salvar retornou resultado');
      assert.equal(saved.path, PSD_PATH, 'Salvar grava no destino da própria arte');
      assert.equal(h.api.current().id, h.seededId, 'o documento aberto continua o mesmo depois de salvar');

      const companion = deserialize(h.disk.get(SK_PATH)!);
      assert.equal(companion.id, h.seededId, 'o companion sincronizado (#147) carrega o MESMO ID');
      assert.equal(companion.product.productCode, f7Before, 'o F7 é o mesmo');
      assert.equal(companion.product.priceCents, 947, 'a edição foi persistida');
      assert.equal(h.disk.get(BAK_PATH), skBefore, '.bak.skcartaz = companion anterior');
    } finally {
      h.cleanup();
    }
  }
);

test(
  'Salvar Como: a cópia evolui sozinha — editar e salvar a cópia não toca o companion da origem',
  { skip: !HAS_PAIR },
  async () => {
    const h = await createPairHarness();
    try {
      const skBefore = h.disk.get(SK_PATH)!;
      await h.api.open(PSD_PATH);
      h.api.change('price', '9,47');
      const savedAs = await h.api.save(true, {
        skipOverwriteConfirm: true,
        suppressFormatConversion: true,
      });
      assert.ok(savedAs, 'Salvar Como retornou resultado');
      assert.equal(savedAs.path, NEW_PSD);
      const copyId = deserialize(h.disk.get(NEW_SK)!).id;
      assert.notEqual(copyId, h.seededId, 'a cópia nasceu com ID novo');

      // Reabre a CÓPIA pelo disco e evolui só ela.
      await h.api.open(NEW_PSD);
      assert.equal(h.api.current().id, copyId, 'a cópia reabre com a identidade dela');
      h.api.change('price', '7,77');
      const savedCopy = await h.api.save(false, {
        skipOverwriteConfirm: true,
        suppressFormatConversion: true,
      });
      assert.ok(savedCopy, 'salvar a cópia retornou resultado');
      assert.equal(savedCopy.path, NEW_PSD, 'a cópia salva no destino dela');

      const copyCompanion = deserialize(h.disk.get(NEW_SK)!);
      assert.equal(copyCompanion.id, copyId, 'salvar a cópia preserva o ID DELA');
      assert.equal(copyCompanion.product.priceCents, 777, 'a edição da cópia persistiu nela');
      assert.equal(
        await analyzePsd(toArrayBuffer(h.psdWrites.get(NEW_PSD)!), 'achocolatado-novo.psd', NEW_PSD).then(
          a => a.metadata.price
        ),
        '7,77',
        'o PSD da cópia reflete a edição da cópia'
      );
      assert.equal(h.disk.get(SK_PATH), skBefore, 'o companion da ORIGEM segue byte a byte intacto');
    } finally {
      h.cleanup();
    }
  }
);

// ---------------------------------------------------------------------------
// Integração 2 — CONVERTER pelo salvamento cunha ID novo para a cópia e
// não toca a origem (harness do template oficial, sempre disponível)
// ---------------------------------------------------------------------------

const CONV_SRC = 'C:/Loja/cartaz.psd';
const COPY_A5 = 'C:/Loja/cartaz a5.psd';
const COPY_A5_SK = 'C:/Loja/cartaz a5.skcartaz';

async function createConversionHarness() {
  const descriptors = ['window', 'isTauri'].map(
    key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const
  );
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { crypto: globalThis.crypto } });
  Object.defineProperty(globalThis, 'isTauri', { configurable: true, value: true });

  const templateBuf = readFileSync(resolve(process.cwd(), 'public/templates/modelo_oferta.psd'));
  const sourceBytes = new Uint8Array(
    templateBuf.buffer.slice(templateBuf.byteOffset, templateBuf.byteOffset + templateBuf.byteLength)
  );
  const disk = new Map<string, string>();
  const psdDisk = new Map<string, Uint8Array>();
  psdDisk.set(CONV_SRC, sourceBytes);

  mockIPC((cmd, args: any) => {
    if (cmd === 'files') {
      const r = args.request;
      if (r.action === 'list') return { root: 'C:/Loja', entries: [] };
      if (r.action === 'exists') return disk.has(r.path) || psdDisk.has(r.path);
      if (r.action === 'save') {
        disk.set(r.path, r.content);
        return r.path;
      }
      if (r.action === 'read') return disk.get(r.path);
      if (r.action === 'saveDialog') return 'C:/Loja/escolhido.psd';
      if (r.action === 'mkdir') return r.path;
      throw new Error(`Ação inesperada no mock: ${r.action}`);
    }
    if (cmd === 'read_psd_path') {
      const bytes = psdDisk.get(args.path);
      if (!bytes) throw new Error(`PSD não encontrado no disco simulado: ${args.path}`);
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    }
    if (cmd === 'write_scantech_psd') {
      const req = args.request;
      psdDisk.set(req.outputPath, new Uint8Array(req.bytes));
      return { fileSize: req.bytes.length };
    }
    throw new Error(`Comando inesperado no mock: ${cmd}`);
  });

  const cleanup = () => {
    clearMocks();
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  };

  try {
    const { useCartaz } = await import('../src/hooks/useCartaz');
    const { createOfficialDocument } = await import('../src/features/psd/templateService');
    let api: any = null;
    function Probe() {
      api = useCartaz({
        confirmAction: async () => true,
        resolvePsdConflict: async () => ({ action: 'replace' }) as any,
      });
      return null;
    }
    renderToString(React.createElement(Probe));
    assert.ok(api, 'API do hook capturada');

    const base = await createOfficialDocument('oferta');
    const artwork = {
      ...base.layout.artwork,
      source: { ...base.layout.artwork.source, fileName: 'cartaz.psd', sourcePath: CONV_SRC },
    };
    const doc: any = {
      ...base,
      product: { ...base.product, productCode: '30722' },
      layout: { ...base.layout, paper: 'A5', orientation: 'portrait', artwork },
    };
    await api.openSnapshot(doc, CONV_SRC);
    return { api, disk, psdDisk, sourceBytes, originId: doc.id, cleanup };
  } catch (err) {
    cleanup();
    throw err;
  }
}

test('conversão pelo salvamento: a cópia convertida é OUTRA arte (ID novo) e a origem não é tocada', async () => {
  const h = await createConversionHarness();
  try {
    assert.equal(h.api.current().id, h.originId);
    h.api.change('price', '9,99');
    const saved = await h.api.save(false, { skipOverwriteConfirm: true });
    assert.ok(saved, 'salvar retornou resultado');
    assert.equal(saved.conversion?.kind, 'converted');
    assert.equal(saved.path, COPY_A5);

    const convertedId = h.api.current().id;
    assert.notEqual(convertedId, h.originId, 'a cópia convertida cunha um ID persistente novo');
    const companion = deserialize(h.disk.get(COPY_A5_SK)!);
    assert.equal(companion.id, convertedId, 'o companion da cópia carrega o ID novo dela');
    assert.equal(
      h.psdDisk.get(CONV_SRC),
      h.sourceBytes,
      'o PSD de origem permanece byte a byte o mesmo (a conversão nunca o sobrescreve)'
    );
  } finally {
    h.cleanup();
  }
});
