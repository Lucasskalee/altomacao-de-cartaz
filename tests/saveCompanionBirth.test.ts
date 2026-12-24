import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import React from 'react';
import { renderToString } from 'react-dom/server';
import { mockIPC, clearMocks } from '@tauri-apps/api/mocks';
import { initializeCanvas } from 'ag-psd';
import { deserialize, serialize } from '../src/features/cartazes/serialization';
import { analyzePsd } from '../src/features/psd/importer';
import { planSaveWrites } from '../src/features/cartazes/saveFlow';
import { findCartazesByF7, indexCartazes } from '../src/features/cartazes/f7';
import { classifyLibraryEntry } from '../src/features/cartazes/libraryEntryState';
import type { Entry } from '../src/features/cartazes/types';

// ---------------------------------------------------------------------------
// Etapa 1 (2026-12-24, plano "Incluir Arte") — o par PSD/.skcartaz nasce
// junto quando o app CRIA um PSD novo gerenciado.
//
// O defeito (build #148, homologação do Grão de Bico): a cópia A5 gerada
// pela conversão e a versão salva com nome novo nasceram SEM o companion;
// em sessão a biblioteca os mostrava (documento injetado em memória), mas
// ao fechar/reabrir o app o scan não achava documento para eles e os
// cartões viravam "Documento inválido ou incompatível" / "Arquivo
// corrompido ou inacessível" — sem F7, sem preço, sem prévia.
//
// A regra nova (fronteira = existência do arquivo):
// - destino PSD que NÃO existia antes do salvamento (cópia de conversão,
//   Salvar Como para nome novo, primeiro salvamento roteado) → o companion
//   nasce junto, com o documento exportado;
// - PSD que JÁ existia sem companion → salvar NÃO cria (decisão de
//   2026-12-11, provada na suíte saveCompanionSync, que segue intacta);
// - companion existente → sincroniza (correção #147, idem);
// - exportações (Exportar PSD, cópia do Expositor) são saídas e nunca
//   criam companion — os motores delas nem gravam documento.
// ---------------------------------------------------------------------------

// --- Shims de canvas (mesmos de saveConversion.test.ts) ---------------------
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
// Regras puras do plano + fiação
// ---------------------------------------------------------------------------

test('plano Etapa 1: só o fluxo de PSD sobre documento derivado pode fazer o companion nascer', () => {
  assert.equal(planSaveWrites('psd', true).createCompanionForNewPsd, true);
  assert.equal(planSaveWrites('psd', false).createCompanionForNewPsd, false, 'clássico não tem par');
  assert.equal(planSaveWrites('project', true).createCompanionForNewPsd, false);
  assert.equal(planSaveWrites('project', false).createCompanionForNewPsd, false);
  assert.equal(planSaveWrites('autosave', true).createCompanionForNewPsd, false);
});

test('plano: a sincronização de companion existente (#147) permanece exatamente como estava', () => {
  assert.equal(planSaveWrites('psd', true).syncExistingCompanion, true);
  assert.equal(planSaveWrites('psd', false).syncExistingCompanion, false);
  assert.equal(planSaveWrites('project', true).syncExistingCompanion, false);
  assert.equal(planSaveWrites('autosave', true).syncExistingCompanion, false);
});

test('fiação: useCartaz liga o nascimento do companion ao plano e à novidade do destino', async () => {
  const fs = await import('node:fs');
  const hookSource = fs.readFileSync('src/hooks/useCartaz.ts', 'utf-8');
  assert.ok(hookSource.includes('plan.createCompanionForNewPsd'), 'save() consulta o plano da Etapa 1');
  assert.ok(hookSource.includes('destinationPsdIsNew'), 'save() decide a novidade do destino');
  assert.ok(
    hookSource.includes('deriveCompanionPaths(outputPath).skPath'),
    'as ações de conversão/restauração gravam o companion da cópia que geram'
  );
});

test('fiação: os motores de SAÍDA (Exportar PSD / Expositor) não gravam documento — nunca criam companion', async () => {
  const fs = await import('node:fs');
  for (const file of ['src/features/scantech/directExport.ts', 'src/features/scantech/expositorDriverPrep.ts']) {
    const source = fs.readFileSync(file, 'utf-8');
    assert.ok(!source.includes('saveDocument'), `${file} não pode gravar .skcartaz`);
    assert.ok(!source.includes('saveExportDocument'), `${file} não pode gravar .skcartaz de exportação`);
  }
});

test('fiação: a biblioteca classifica os estados pelo classificador honesto (sem a tradução antiga)', async () => {
  const fs = await import('node:fs');
  const librarySource = fs.readFileSync('src/components/library/Library.tsx', 'utf-8');
  assert.ok(librarySource.includes('classifyLibraryEntry'), 'Library usa o classificador de estados');
  assert.ok(
    !librarySource.includes("'Documento inválido ou incompatível.'"),
    'a tradução automática "sem documento → inválido" não pode voltar à Library'
  );
  const stateSource = fs.readFileSync('src/features/cartazes/libraryEntryState.ts', 'utf-8');
  assert.ok(stateSource.includes('PSD sem documento companheiro'), 'o estado próprio existe no classificador');
});

// ---------------------------------------------------------------------------
// Integração 1 — Salvar Como para destino NOVO (par real Achocolatado,
// mesma fixture homologada do diagnóstico; pula limpo onde o par não existe)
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
const NEW_PSD = 'C:/Biblioteca/Caixas/achocolatado-novo.psd';
const NEW_SK = 'C:/Biblioteca/Caixas/achocolatado-novo.skcartaz';
const NEW_BAK = 'C:/Biblioteca/Caixas/achocolatado-novo.bak.skcartaz';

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
  const actions: string[] = [];
  psdWrites.set(PSD_PATH, realPsdBytes);
  const seeded = deserialize(readFileSync(ACHO_SKCARTAZ_PATH, 'utf8'));
  if (seeded.layout.template !== 'imported-psd') throw new Error('documento PSD esperado');
  seeded.layout.artwork.source = { ...seeded.layout.artwork.source, sourcePath: PSD_PATH };
  disk.set(SK_PATH, serialize(seeded));

  mockIPC((cmd, args: any) => {
    if (cmd === 'files') {
      const r = args.request;
      actions.push(`${r.action}:${r.path ?? r.name ?? ''}`);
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
    return { api, disk, psdWrites, actions, cleanup, seededId: seeded.id };
  } catch (err) {
    cleanup();
    throw err;
  }
}

test(
  'Salvar Como para destino NOVO: o par nasce junto e sobrevive ao reinício (roteiro Grão de Bico)',
  { skip: !HAS_PAIR },
  async () => {
    const h = await createPairHarness();
    try {
      const skBefore = h.disk.get(SK_PATH)!;
      const opened = await h.api.open(PSD_PATH);
      assert.ok(opened, 'abertura retornou resultado');
      assert.equal(h.api.current().product.priceCents, 895);

      // As edições do roteiro de homologação do Lucas (preço novo; F7 e
      // validade pelo documento, como na sonda da #147).
      h.api.change('price', '9,47');
      const editedDoc = h.api.current();
      await h.api.openSnapshot(
        { ...editedDoc, product: { ...editedDoc.product, productCode: '30722', validityText: '30/12' } },
        PSD_PATH
      );

      const saved = await h.api.save(true, {
        skipOverwriteConfirm: true,
        suppressFormatConversion: true,
      });
      assert.ok(saved, 'Salvar Como retornou resultado');
      assert.equal(saved.path, NEW_PSD, 'o destino é o caminho novo do diálogo');

      // O PSD novo foi gravado com o preço editado.
      const written = h.psdWrites.get(NEW_PSD)!;
      assert.ok(written, 'o PSD novo existe');
      const analysis = await analyzePsd(toArrayBuffer(written), 'achocolatado-novo.psd', NEW_PSD);
      assert.equal(analysis.metadata.price, '9,47', 'PSD novo relido: preço 9,47');

      // E o companion NASCEU junto, com o documento exportado.
      const companionRaw = h.disk.get(NEW_SK);
      assert.ok(companionRaw, 'o .skcartaz companheiro do destino novo foi criado');
      const companion = deserialize(companionRaw!);
      assert.equal(companion.product.priceCents, 947, 'companion novo: preço persistido');
      assert.equal(companion.product.productCode, '30722', 'companion novo: F7 persistido');
      assert.equal(companion.product.validityText, '30/12', 'companion novo: validade persistida');
      assert.notEqual(companion.id, h.seededId, 'Salvar Como cunha documento novo (duplicar)');
      assert.equal(h.disk.has(NEW_BAK), false, 'criação não gera .bak (não há versão anterior)');

      // O par original não foi tocado: sem sync, sem backup, byte a byte.
      assert.equal(h.disk.get(SK_PATH), skBefore, 'companion original intacto');

      // REINÍCIO simulado: as linhas que o scan emite a partir do disco —
      // o PSD novo entra COM o conteúdo do companion; um PSD qualquer sem
      // companion entra sem conteúdo e sem erro.
      const entries: Entry[] = [
        {
          path: NEW_PSD,
          name: 'achocolatado-novo.psd',
          folder: false,
          content: companionRaw,
        } as Entry,
        {
          path: 'C:/Biblioteca/Caixas/legado-sem-companion.psd',
          name: 'legado-sem-companion.psd',
          folder: false,
        } as Entry,
      ];
      (entries[0] as any).isPsd = true;
      (entries[1] as any).isPsd = true;
      const indexed = indexCartazes(entries);
      assert.equal(indexed.length, 1, 'só o cartaz com companion indexa');
      const byF7 = findCartazesByF7('30722', indexed);
      assert.equal(byF7.length, 1, 'o cartaz novo é achável pelo F7 após o reinício');
      assert.equal(byF7[0].path, NEW_PSD);
      assert.equal(byF7[0].document.product.priceCents, 947, 'cartão íntegro: preço após o reinício');
      assert.equal(
        classifyLibraryEntry(entries[0], true).kind,
        'documento',
        'o cartão do cartaz novo é um documento normal após o reinício'
      );
      assert.equal(
        classifyLibraryEntry(entries[1], false).kind,
        'psd-sem-companion',
        'o legado sem companion ganha o estado honesto — não "corrompido"'
      );
    } finally {
      h.cleanup();
    }
  }
);

// ---------------------------------------------------------------------------
// Integração 2 — conversão de formato ACIONADA PELO SALVAMENTO: a cópia
// convertida nasce com companion (é o caso exato da homologação: a cópia
// A5 do Grão de Bico). Harness no padrão de saveConversion.test.ts, com o
// PSD oficial de template como arquivo da loja (sempre disponível).
// ---------------------------------------------------------------------------

const CONV_SRC = 'C:/Loja/cartaz.psd';
const CONV_SRC_SK = 'C:/Loja/cartaz.skcartaz';
const COPY_A5 = 'C:/Loja/cartaz a5.psd';
const COPY_A5_SK = 'C:/Loja/cartaz a5.skcartaz';
const COPY_A5_BAK = 'C:/Loja/cartaz a5.bak.skcartaz';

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
    return { api, disk, psdDisk, cleanup };
  } catch (err) {
    cleanup();
    throw err;
  }
}

test('conversão pelo salvamento: a cópia convertida nasce com companion e o ciclo vira o da #147', async () => {
  const h = await createConversionHarness();
  try {
    h.api.change('price', '9,99');
    const saved = await h.api.save(false, { skipOverwriteConfirm: true });
    assert.ok(saved, 'salvar retornou resultado');
    assert.equal(saved.path, COPY_A5);
    assert.equal(saved.conversion?.kind, 'converted');

    // A cópia nasceu COM o companion — e ele carrega o documento CONVERTIDO
    // (papel A5, fonte = a própria cópia), não o documento da origem.
    const companionRaw = h.disk.get(COPY_A5_SK);
    assert.ok(companionRaw, 'o companion da cópia convertida foi criado no mesmo salvamento');
    const companion = deserialize(companionRaw!);
    assert.equal(companion.layout.paper, 'A5', 'companion da cópia: papel convertido');
    assert.equal(companion.product.priceCents, 999, 'companion da cópia: preço editado');
    assert.equal(companion.product.productCode, '30722', 'companion da cópia: F7');
    if (companion.layout.template === 'imported-psd') {
      assert.equal(
        companion.layout.artwork.source.sourcePath,
        COPY_A5,
        'companion da cópia: a fonte registrada é a própria cópia'
      );
    } else {
      assert.fail('documento da cópia deveria ser imported-psd');
    }

    // O PSD de ORIGEM continua sem companion: o destino do salvamento era
    // a cópia; nada de arquivo irmão criado ao lado da origem.
    assert.equal(h.disk.has(CONV_SRC_SK), false, 'nenhum companion criado para a origem');
    assert.equal(h.disk.has(COPY_A5_BAK), false, 'criação não gera .bak');

    // REINÍCIO simulado: o scan lê a cópia COM o companion → o índice a
    // encontra pelo F7 com o preço (no build #148 ela virava "inválido").
    const entries: Entry[] = [
      { path: COPY_A5, name: 'cartaz a5.psd', folder: false, content: companionRaw } as Entry,
    ];
    (entries[0] as any).isPsd = true;
    const indexed = indexCartazes(entries);
    const byF7 = findCartazesByF7('30722', indexed);
    assert.equal(byF7.length, 1, 'a cópia convertida é achável pelo F7 após o reinício');
    assert.equal(byF7[0].document.product.priceCents, 999);
    assert.equal(classifyLibraryEntry(entries[0], true).kind, 'documento');

    // Salvamento seguinte (sem conversão): a cópia agora tem companion —
    // o ciclo passa a ser o da correção #147 (sincroniza, com .bak).
    const companionBefore = h.disk.get(COPY_A5_SK)!;
    h.api.change('price', '8,50');
    const saved2 = await h.api.save(false, { skipOverwriteConfirm: true });
    assert.ok(saved2, 'segundo salvamento retornou resultado');
    assert.equal(saved2.conversion, undefined, 'segundo salvamento não converte');
    assert.equal(saved2.path, COPY_A5);
    const companionAfter = deserialize(h.disk.get(COPY_A5_SK)!);
    assert.equal(companionAfter.product.priceCents, 850, 'companion da cópia sincronizado (#147)');
    assert.equal(h.disk.get(COPY_A5_BAK), companionBefore, '.bak.skcartaz = companion anterior da cópia');
  } finally {
    h.cleanup();
  }
});
