import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
import { renderToString } from 'react-dom/server';
import { mockIPC, clearMocks } from '@tauri-apps/api/mocks';
import {
  assertPsdExportOk,
  deriveCompanionPaths,
  forcePathExtension,
  planSaveWrites,
  resolveSaveFlowKind,
} from '../src/features/cartazes/saveFlow';
import { createDocument, serialize, deserialize } from '../src/features/cartazes/serialization';

// ---------------------------------------------------------------------------
// Regras puras do fluxo (decisão do Lucas, 2026-12-11 + correção de 2026-12-23):
// Salvar/Salvar Como = PSD como artefato, sem CRIAR .skcartaz — mas um
// companion EXISTENTE é atualizado junto (syncExistingCompanion);
// "Salvar projeto" = somente .skcartaz; auto-salvar = nenhum arquivo, só
// snapshot interno de recuperação.
// ---------------------------------------------------------------------------

test('fluxo de salvamento: Salvar tem o PSD como artefato, não cria .skcartaz, mas sincroniza um companion existente', () => {
  const plan = planSaveWrites('psd', true);
  assert.equal(plan.writePsd, true);
  assert.equal(plan.writeSkcartaz, false);
  assert.equal(plan.syncExistingCompanion, true);
  assert.equal(plan.internalRecoverySnapshot, true);
});

test('fluxo de salvamento: "Salvar projeto" grava somente o .skcartaz', () => {
  const plan = planSaveWrites('project', true);
  assert.equal(plan.writePsd, false);
  assert.equal(plan.writeSkcartaz, true);
  assert.equal(plan.syncExistingCompanion, false);
});

test('fluxo de salvamento: auto-salvar não grava arquivo algum', () => {
  const plan = planSaveWrites('autosave', true);
  assert.equal(plan.writePsd, false);
  assert.equal(plan.writeSkcartaz, false);
  assert.equal(plan.syncExistingCompanion, false);
  assert.equal(plan.internalRecoverySnapshot, true);
});

test('fluxo de salvamento: documento clássico (sem PSD derivado) mantém o .skcartaz como única forma de arquivo', () => {
  const plan = planSaveWrites('psd', false);
  assert.equal(plan.writePsd, false);
  assert.equal(plan.writeSkcartaz, true);
  assert.equal(plan.syncExistingCompanion, false);
});

test('fluxo de salvamento: resolução do tipo de fluxo pelas opções', () => {
  assert.equal(resolveSaveFlowKind({ saveProjectOnly: true }), 'project');
  assert.equal(resolveSaveFlowKind({ saveProjectOnly: true, isAutoSave: true }), 'project');
  assert.equal(resolveSaveFlowKind({ isAutoSave: true }), 'autosave');
  assert.equal(resolveSaveFlowKind({ exportPsdOnly: true }), 'psd');
  assert.equal(resolveSaveFlowKind({}), 'psd');
  assert.equal(resolveSaveFlowKind(undefined), 'psd');
});

test('fluxo de salvamento: caminhos companheiros PSD × .skcartaz', () => {
  assert.deepEqual(deriveCompanionPaths('C:/Loja/cartaz.psd'), {
    psdPath: 'C:/Loja/cartaz.psd',
    skPath: 'C:/Loja/cartaz.skcartaz',
  });
  assert.deepEqual(deriveCompanionPaths('C:/Loja/cartaz.skcartaz'), {
    psdPath: 'C:/Loja/cartaz.psd',
    skPath: 'C:/Loja/cartaz.skcartaz',
  });
  assert.equal(forcePathExtension('C:/Loja/cartaz.skcartaz', 'psd'), 'C:/Loja/cartaz.psd');
  assert.equal(forcePathExtension('C:/Loja/cartaz.PSD', 'skcartaz'), 'C:/Loja/cartaz.skcartaz');
});

test('fluxo de salvamento: erro de exportação do PSD vira exceção visível (nada de sucesso silencioso)', () => {
  assert.doesNotThrow(() => assertPsdExportOk({ ok: true }));
  assert.throws(
    () => assertPsdExportOk({ ok: false, error: 'Bloqueado por segurança: mesmo caminho.' }),
    /Bloqueado por segurança: mesmo caminho\./
  );
  assert.throws(() => assertPsdExportOk({ ok: false }), /Falha ao exportar o arquivo PSD\./);
});

test('fluxo de salvamento: fiação na interface (botão "Salvar projeto") e fim do catch silencioso', async () => {
  const fs = await import('node:fs');
  const appSource = fs.readFileSync('src/App.tsx', 'utf-8');
  assert.ok(appSource.includes('Salvar projeto'), 'App deve expor o botão "Salvar projeto"');
  assert.ok(appSource.includes('saveProjectOnly: true'), 'App deve chamar o fluxo de projeto');

  const hookSource = fs.readFileSync('src/hooks/useCartaz.ts', 'utf-8');
  assert.ok(hookSource.includes('assertPsdExportOk(exp)'), 'useCartaz deve conferir o resultado da exportação');
  assert.ok(
    !hookSource.includes('o documento .skcartaz continua sendo salvo'),
    'o antigo catch que engolia o erro do PSD não pode voltar'
  );
  assert.ok(
    !hookSource.includes('PSD exportado; não foi possível atualizar o .skcartaz'),
    'o antigo sucesso parcial silencioso (PSD ok + .skcartaz falho) não pode voltar'
  );
});

// ---------------------------------------------------------------------------
// Integração: dirige o hook useCartaz com o IPC do Tauri simulado e um disco
// em memória, provando quais arquivos cada fluxo realmente grava.
// ---------------------------------------------------------------------------

type Harness = {
  api: any;
  disk: Map<string, string>;
  psdWrites: Map<string, Uint8Array>;
  actions: string[];
  skPath: string;
  psdPath: string;
  cleanup: () => void;
};

async function createSaveHarness(opts?: { failPsdWrite?: boolean }): Promise<Harness> {
  const descriptors = ['window', 'isTauri'].map(
    key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const
  );
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { crypto: globalThis.crypto } });
  Object.defineProperty(globalThis, 'isTauri', { configurable: true, value: true });

  const templateBuf = readFileSync(resolve(process.cwd(), 'public/templates/modelo_oferta.psd'));
  const templateAb = templateBuf.buffer.slice(
    templateBuf.byteOffset,
    templateBuf.byteOffset + templateBuf.byteLength
  );

  const disk = new Map<string, string>();
  const psdWrites = new Map<string, Uint8Array>();
  const actions: string[] = [];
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
      if (r.action === 'saveDialog') return 'C:/Biblioteca/produto.psd';
      if (r.action === 'mkdir') return r.path;
      throw new Error(`Ação inesperada no mock: ${r.action}`);
    }
    if (cmd === 'read_psd_path') {
      const captured = psdWrites.get(args.path);
      if (captured) {
        return captured.buffer.slice(captured.byteOffset, captured.byteOffset + captured.byteLength);
      }
      return templateAb;
    }
    if (cmd === 'write_scantech_psd') {
      if (opts?.failPsdWrite) throw new Error('Falha simulada de gravação do PSD');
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

    const doc = await createOfficialDocument('oferta');
    doc.product.name = 'PRODUTO FLUXO SALVAMENTO';
    const skPath = 'C:/Biblioteca/produto.skcartaz';
    const psdPath = 'C:/Biblioteca/produto.psd';
    disk.set(skPath, serialize(doc));
    await api.openSnapshot(doc, skPath);
    api.change('price', '3,49');

    return { api, disk, psdWrites, actions, skPath, psdPath, cleanup };
  } catch (err) {
    cleanup();
    throw err;
  }
}

test('integração: Salvar (Ctrl+S) grava o PSD e ATUALIZA o .skcartaz companheiro existente (correção 2026-12-23)', async () => {
  const h = await createSaveHarness();
  try {
    const skBefore = h.disk.get(h.skPath);
    const saved = await h.api.save(false, { skipOverwriteConfirm: true });
    assert.ok(saved, 'salvar retornou resultado');
    assert.equal(saved.path, h.psdPath);
    assert.ok(h.psdWrites.has(h.psdPath), 'o PSD foi gravado');
    // O companion já existia (o documento foi aberto dele): ele é atualizado
    // com o documento atual — é isso que faz a reabertura enxergar a edição.
    const skWrites = h.actions.filter(a => a === `save:${h.skPath}`);
    assert.equal(skWrites.length, 1, `o companion devia ser gravado uma vez; ações: ${h.actions.join(' | ')}`);
    const companionNow = deserialize(h.disk.get(h.skPath)!);
    assert.equal(companionNow.product.priceCents, 349, 'o companion atualizado carrega a edição atual');
    // E a versão anterior do companion vira backup .bak.skcartaz.
    const bakPath = h.skPath.replace(/\.skcartaz$/i, '') + '.bak.skcartaz';
    assert.equal(h.disk.get(bakPath), skBefore, 'o .bak.skcartaz guarda o companion anterior byte a byte');
  } finally {
    h.cleanup();
  }
});

test('integração: "Salvar projeto" grava SOMENTE o .skcartaz e não gera PSD', async () => {
  const h = await createSaveHarness();
  try {
    const saved = await h.api.save(false, { saveProjectOnly: true, skipOverwriteConfirm: true });
    assert.ok(saved, 'salvar projeto retornou resultado');
    assert.equal(saved.path, h.skPath);
    assert.equal(h.psdWrites.size, 0, 'nenhum PSD podia ser gerado');
    const skWrites = h.actions.filter(a => a === `save:${h.skPath}`);
    assert.equal(skWrites.length, 1, 'o .skcartaz foi gravado uma vez');
    const reopened = deserialize(h.disk.get(h.skPath)!);
    assert.equal(reopened.product.priceCents, 349, 'o documento gravado carrega a edição atual');
  } finally {
    h.cleanup();
  }
});

test('integração: erro de gravação do PSD aparece para o usuário e nada é salvo como sucesso', async () => {
  const h = await createSaveHarness({ failPsdWrite: true });
  try {
    const skBefore = h.disk.get(h.skPath);
    await assert.rejects(
      () => h.api.save(false, { skipOverwriteConfirm: true }),
      /Falha simulada|Falha ao|PSD/i,
      'a falha de gravação do PSD deve abortar o salvamento com erro visível'
    );
    const skWrites = h.actions.filter(a => a.startsWith('save:') && a.toLowerCase().endsWith('.skcartaz'));
    assert.deepEqual(skWrites, [], 'com o PSD falhando, nenhum .skcartaz é gravado como consolo silencioso');
    assert.equal(h.disk.get(h.skPath), skBefore);
  } finally {
    h.cleanup();
  }
});

test('integração: auto-salvar não grava arquivo algum e registra só o snapshot interno', async () => {
  const { resetSaveHistoryForTests, listSaveVersions } = await import('../src/features/cartazes/saveHistory');
  resetSaveHistoryForTests();
  const h = await createSaveHarness();
  try {
    const result = await h.api.save(false, { isAutoSave: true });
    assert.ok(result, 'auto-salvar retornou resultado');
    const fileWrites = h.actions.filter(a => a.startsWith('save:'));
    assert.deepEqual(fileWrites, [], `auto-salvar não pode gravar arquivos; ações: ${h.actions.join(' | ')}`);
    assert.equal(h.psdWrites.size, 0, 'auto-salvar não pode gerar PSD');
    const versions = await listSaveVersions(h.api.document.id, h.skPath);
    assert.equal(versions.length, 1, 'um snapshot interno foi registrado');
    assert.equal(versions[0].reason, 'autosave');
  } finally {
    h.cleanup();
    resetSaveHistoryForTests();
  }
});

test('integração: documento clássico continua salvando o .skcartaz (única forma de arquivo dele)', async () => {
  const h = await createSaveHarness();
  try {
    const classic = createDocument();
    classic.product.name = 'CARTAZ CLASSICO';
    const classicPath = 'C:/Biblioteca/classico.skcartaz';
    h.disk.set(classicPath, serialize(classic));
    await h.api.openSnapshot(classic, classicPath);
    const saved = await h.api.save(false, { skipOverwriteConfirm: true });
    assert.ok(saved);
    assert.equal(saved.path, classicPath);
    assert.equal(h.psdWrites.size, 0);
  } finally {
    h.cleanup();
  }
});
