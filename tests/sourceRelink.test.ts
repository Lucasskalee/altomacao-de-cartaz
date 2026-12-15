// Correção "o app não consegue ler o PSD-fonte" (desenho aprovado pelo
// Lucas, 2026-12-14 — homologação da run #133):
// - O documento do Achocolatado aberto pela biblioteca registrava um
//   caminho de fonte desatualizado (arquivo renomeado/movido) e TODA
//   operação que relê a fonte (salvar, salvar-converte, converter,
//   restaurar, montar) falhava com "arquivo não encontrado" (os error 2)
//   só na hora de salvar. A mesma família inclui a falta de autorização
//   da camada de armazenamento.
// - Recuperação: ao falhar a leitura, o app informa o caminho que
//   falhou, oferece o diálogo nativo para LOCALIZAR a fonte, reconecta o
//   documento (persistindo a reconexão no .skcartaz companheiro
//   existente) e repete a operação UMA vez. Cancelar aborta sem gravar.
// - Abertura: se o caminho registrado não resolve e existe exatamente UM
//   arquivo com o mesmo nome na pasta de onde o documento foi aberto, a
//   reconexão é automática e registrada na mensagem de abertura; com
//   zero ou vários candidatos, nada é adivinhado.
// As provas de integração dirigem o hook useCartaz com o IPC do Tauri
// simulado e um disco em memória, no mesmo molde de saveConversion.test.ts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import React from 'react';
import { renderToString } from 'react-dom/server';
import { mockIPC, clearMocks } from '@tauri-apps/api/mocks';
import { initializeCanvas } from 'ag-psd';
import {
  buildSourceRelinkDialogRequest,
  classifySourceReadFailure,
  findSourceRepairCandidate,
} from '../src/features/psd/sourceRelink';
import { serialize, deserialize } from '../src/features/cartazes/serialization';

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

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** Documento oficial de oferta com a fonte apontada para o caminho dado. */
async function buildDocWithSource(sourcePath: string, paper = 'A6'): Promise<any> {
  const { createOfficialDocument } = await import('../src/features/psd/templateService');
  const base: any = await createOfficialDocument('oferta');
  return {
    ...base,
    layout: {
      ...base.layout,
      paper,
      orientation: 'portrait',
      artwork: {
        ...base.layout.artwork,
        source: { ...base.layout.artwork.source, fileName: 'cartaz.psd', sourcePath },
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Classificação pura da falha de leitura
// ---------------------------------------------------------------------------

test('classificação: arquivo não encontrado (os error 2) nas costuras de leitura é recuperável', () => {
  assert.equal(
    classifySourceReadFailure(
      new Error('Falha ao ler o PSD-fonte: Não foi possível ler o PSD: O sistema não pode encontrar o arquivo especificado. (os error 2)')
    ),
    'not-found'
  );
  assert.equal(
    classifySourceReadFailure(
      new Error('Falha ao ler o PSD de referência: Não foi possível ler o PSD: O sistema não pode encontrar o arquivo especificado. (os error 2)')
    ),
    'not-found'
  );
  assert.equal(
    classifySourceReadFailure(
      new Error('Não foi possível ler o PSD: O sistema não pode encontrar o arquivo especificado. (os error 2)')
    ),
    'not-found'
  );
});

test('classificação: falta de autorização da camada de armazenamento é recuperável', () => {
  assert.equal(
    classifySourceReadFailure(
      new Error('Falha ao ler o PSD de referência: Escolha o arquivo no diálogo nativo para autorizar o acesso.')
    ),
    'unauthorized'
  );
  assert.equal(
    classifySourceReadFailure(new Error('Escolha o arquivo no diálogo nativo para autorizar o acesso.')),
    'unauthorized'
  );
  assert.equal(
    classifySourceReadFailure(new Error('Selecione o PSD pelo diálogo nativo antes de importá-lo.')),
    'unauthorized'
  );
});

test('classificação: outros erros NÃO disparam a recuperação', () => {
  assert.equal(
    classifySourceReadFailure(new Error('Falha ao ler o PSD de referência: Arquivo inválido: assinatura PSD não encontrada.')),
    null,
    'PSD corrompido não se resolve localizando'
  );
  assert.equal(
    classifySourceReadFailure(new Error('Bloqueado por segurança: a conversão nunca sobrescreve o PSD-fonte.')),
    null
  );
  assert.equal(
    classifySourceReadFailure(new Error('Falha ao gravar o arquivo: O sistema não pode encontrar o arquivo especificado. (os error 2)')),
    null,
    'os error 2 fora de uma costura de LEITURA não é falha de leitura da fonte'
  );
  assert.equal(classifySourceReadFailure(new Error('qualquer outra coisa')), null);
  assert.equal(classifySourceReadFailure(null), null);
  assert.equal(classifySourceReadFailure(undefined), null);
});

test('diálogo de localização informa o arquivo e o caminho que falharam', () => {
  const req = buildSourceRelinkDialogRequest('C:/Loja/Antiga/cartaz.psd');
  assert.match(req.description, /"cartaz\.psd"/);
  assert.ok(req.description.includes('C:/Loja/Antiga/cartaz.psd'), 'o caminho completo aparece');
  assert.match(req.confirmLabel ?? '', /Localizar PSD-fonte/);
  assert.match(req.note ?? '', /sem gravar nada/);
});

// ---------------------------------------------------------------------------
// Candidato de reparo na abertura (puro)
// ---------------------------------------------------------------------------

test('reparo na abertura: candidato único na mesma pasta e com o mesmo nome reconecta', () => {
  const candidate = findSourceRepairCandidate({
    sourcePath: 'C:/Loja/Antiga/cartaz.psd',
    openedFromPath: 'C:/Loja/cartaz.skcartaz',
    folderEntryPaths: ['C:/Loja/cartaz.psd', 'C:/Loja/outro.psd', 'C:/Loja/Sub/cartaz.psd'],
  });
  assert.equal(candidate, 'C:/Loja/cartaz.psd');
});

test('reparo na abertura: zero candidatos ou ambiguidade não adivinham nada', () => {
  assert.equal(
    findSourceRepairCandidate({
      sourcePath: 'C:/Loja/Antiga/cartaz.psd',
      openedFromPath: 'C:/Loja/cartaz.skcartaz',
      folderEntryPaths: ['C:/Loja/outro.psd'],
    }),
    null,
    'zero candidatos'
  );
  assert.equal(
    findSourceRepairCandidate({
      sourcePath: 'C:/Loja/Antiga/cartaz.psd',
      openedFromPath: 'C:/Loja/cartaz.skcartaz',
      folderEntryPaths: ['C:/Loja/cartaz.psd', 'C:/Loja/CARTAZ.psd'],
    }),
    null,
    'dois arquivos com o mesmo nome (caixa diferente) na pasta: ambíguo'
  );
  assert.equal(
    findSourceRepairCandidate({
      sourcePath: 'C:/Loja/cartaz.psd',
      openedFromPath: 'C:/Loja/cartaz.skcartaz',
      folderEntryPaths: ['C:/Loja/cartaz.psd'],
    }),
    null,
    'o próprio caminho registrado nunca é candidato de reparo'
  );
});

// ---------------------------------------------------------------------------
// Integração: hook useCartaz com IPC simulado e disco em memória.
// O documento registra STALE (caminho que não existe mais); o arquivo de
// verdade está em MOVED (renomeado) com os bytes do PSD real.
// ---------------------------------------------------------------------------

const STALE = 'C:/Loja/cartaz.psd';
const MOVED = 'C:/Loja/cartaz renomeado.psd';
const SK = 'C:/Loja/cartaz.skcartaz';
const COPY_A4 = 'C:/Loja/cartaz a4.psd';
const NOT_FOUND_MSG =
  'Não foi possível ler o PSD: O sistema não pode encontrar o arquivo especificado. (os error 2)';
const UNAUTHORIZED_MSG = 'Escolha o arquivo no diálogo nativo para autorizar o acesso.';

type RelinkHarness = {
  api: any;
  psdDisk: Map<string, Uint8Array>;
  disk: Map<string, string>;
  psdWriteCalls: string[];
  confirmRequests: any[];
  choosePsdCalls: number;
  sourceBytes: Uint8Array;
  cleanup: () => void;
};

async function createRelinkHarness(opts?: {
  /** Formato selecionado no documento ao salvar (o layout é a seleção). */
  paper?: string;
  /** Resposta do diálogo de localização (default: confirma). */
  relinkConfirm?: boolean;
  /** Caminho devolvido pelo seletor nativo (default: MOVED; null = cancela). */
  pickedPath?: string | null;
  /** Erro lançado ao ler um caminho ausente (default: não encontrado). */
  missingReadError?: string;
  /** Entradas devolvidas pela listagem da biblioteca. */
  libraryEntries?: { path: string; name: string; folder: boolean }[];
}): Promise<RelinkHarness> {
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
  psdDisk.set(MOVED, sourceBytes);
  const psdWriteCalls: string[] = [];
  const confirmRequests: any[] = [];
  const state = { choosePsdCalls: 0 };

  mockIPC((cmd, args: any) => {
    if (cmd === 'files') {
      const r = args.request;
      if (r.action === 'list') return { root: 'C:/Loja', entries: opts?.libraryEntries ?? [] };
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
      if (!bytes) throw new Error(opts?.missingReadError ?? NOT_FOUND_MSG);
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    }
    if (cmd === 'choose_psd') {
      state.choosePsdCalls += 1;
      return opts && 'pickedPath' in opts ? opts.pickedPath : MOVED;
    }
    if (cmd === 'read_psd') {
      const bytes = psdDisk.get(args.path);
      if (!bytes) throw new Error(NOT_FOUND_MSG);
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    }
    if (cmd === 'write_scantech_psd') {
      const req = args.request;
      psdWriteCalls.push(req.outputPath);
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

    let api: any = null;
    function Probe() {
      api = useCartaz({
        confirmAction: async (req: any) => {
          confirmRequests.push(req);
          if (String(req.title).includes('PSD-fonte')) return opts?.relinkConfirm ?? true;
          return true;
        },
        resolvePsdConflict: async () => ({ action: 'replace' }) as any,
      });
      return null;
    }
    renderToString(React.createElement(Probe));
    assert.ok(api, 'API do hook capturada');

    const doc = await buildDocWithSource(STALE, opts?.paper ?? 'A6');
    // O companheiro em disco é o próprio documento (a persistência da
    // reconexão grava por cima dele).
    disk.set(SK, serialize(doc));
    await api.openSnapshot(doc, SK);
    return {
      api,
      psdDisk,
      disk,
      psdWriteCalls,
      confirmRequests,
      get choosePsdCalls() { return state.choosePsdCalls; },
      sourceBytes,
      cleanup,
    } as RelinkHarness;
  } catch (err) {
    cleanup();
    throw err;
  }
}

const tick = () => new Promise(r => setTimeout(r, 25));

test('integração (caso do Lucas): salvar com troca de formato falha na leitura, localiza, reconecta e converte', async () => {
  const h = await createRelinkHarness({ paper: 'A4' });
  try {
    const movedHashBefore = sha256(h.psdDisk.get(MOVED)!);
    h.api.change('price', '9,99');
    const saved = await h.api.save(false, { skipOverwriteConfirm: true });

    assert.ok(saved, 'o salvamento concluiu após a recuperação');
    assert.equal(saved.path, COPY_A4);
    assert.equal(saved.conversion?.kind, 'converted');
    assert.deepEqual(saved.conversion?.targetCanvas, { width: 2480, height: 3508 });

    // O diálogo informou o caminho que falhou e o seletor foi oferecido 1x.
    const relinkDialog = h.confirmRequests.find(r => String(r.title).includes('PSD-fonte'));
    assert.ok(relinkDialog, 'o diálogo de localização foi exibido');
    assert.ok(relinkDialog.description.includes(STALE), 'o diálogo informa o caminho que falhou');
    assert.equal(h.choosePsdCalls, 1, 'o seletor nativo abriu exatamente uma vez');

    // O documento corrente é a cópia convertida; a fonte localizada intacta.
    const currentDoc = h.api.current();
    assert.equal(currentDoc.layout.artwork.source.sourcePath, COPY_A4);
    assert.equal(sha256(h.psdDisk.get(MOVED)!), movedHashBefore, 'o arquivo localizado não foi alterado');
    assert.ok(!h.psdWriteCalls.includes(STALE), 'nada foi gravado no caminho desatualizado');
  } finally {
    h.cleanup();
  }
});

test('integração: salvar SEM troca de formato recupera a leitura, conclui e a reconexão persiste', async () => {
  const h = await createRelinkHarness({ paper: 'A6' });
  try {
    h.api.change('price', '9,99');
    const saved = await h.api.save(false, { skipOverwriteConfirm: true });
    assert.ok(saved, 'o salvamento concluiu após localizar a fonte');
    assert.equal(h.choosePsdCalls, 1);
    assert.ok(h.psdWriteCalls.length > 0, 'o PSD foi gravado');

    // Persistência: o .skcartaz companheiro passou a registrar MOVED.
    await tick();
    const persisted = deserialize(h.disk.get(SK)!);
    assert.equal(
      (persisted.layout as any).artwork.source.sourcePath,
      MOVED,
      'a reconexão persistiu no documento companheiro'
    );

    // Reabrir o documento reconectado NÃO repete a falha nem o diálogo.
    const reopened = await h.api.open(SK);
    assert.ok(reopened, 'o documento reabriu');
    assert.equal(reopened.sourceRepairNote, undefined, 'sem reparo novo: o caminho já resolve');
    h.api.change('price', '8,50');
    const saved2 = await h.api.save(false, { skipOverwriteConfirm: true });
    assert.ok(saved2, 'o segundo salvamento conclui direto');
    assert.equal(h.choosePsdCalls, 1, 'o seletor não foi oferecido de novo');
  } finally {
    h.cleanup();
  }
});

test('integração: cancelar o diálogo de localização aborta o salvamento sem gravar nada', async () => {
  const h = await createRelinkHarness({ paper: 'A4', relinkConfirm: false });
  try {
    h.api.change('price', '9,99');
    await assert.rejects(
      () => h.api.save(false, { skipOverwriteConfirm: true }),
      /cancelada: o PSD-fonte não foi localizado\. Nenhum arquivo foi gravado\./
    );
    assert.equal(h.choosePsdCalls, 0, 'o seletor nem abriu');
    assert.deepEqual(h.psdWriteCalls, [], 'nenhum PSD foi gravado');
  } finally {
    h.cleanup();
  }
});

test('integração: cancelar o seletor nativo aborta o salvamento sem gravar nada', async () => {
  const h = await createRelinkHarness({ paper: 'A4', pickedPath: null });
  try {
    h.api.change('price', '9,99');
    await assert.rejects(
      () => h.api.save(false, { skipOverwriteConfirm: true }),
      /Nenhum arquivo foi gravado\./
    );
    assert.equal(h.choosePsdCalls, 1, 'o seletor abriu e foi cancelado');
    assert.deepEqual(h.psdWriteCalls, [], 'nenhum PSD foi gravado');
  } finally {
    h.cleanup();
  }
});

test('integração: falta de autorização (storage) dispara a mesma recuperação', async () => {
  const h = await createRelinkHarness({ paper: 'A6', missingReadError: UNAUTHORIZED_MSG });
  try {
    h.api.change('price', '9,99');
    const saved = await h.api.save(false, { skipOverwriteConfirm: true });
    assert.ok(saved, 'o salvamento concluiu após localizar a fonte');
    assert.equal(h.choosePsdCalls, 1, 'a localização pelo diálogo nativo é o que autoriza o acesso');
    const relinkDialog = h.confirmRequests.find(r => String(r.title).includes('PSD-fonte'));
    assert.ok(relinkDialog, 'o diálogo de localização foi exibido');
  } finally {
    h.cleanup();
  }
});

test('integração: Converter formato… também recupera a leitura da fonte', async () => {
  const h = await createRelinkHarness({ paper: 'A6' });
  try {
    const res = await h.api.convertFormat({ paper: 'A5', orientation: 'portrait' });
    assert.equal(res.status, 'converted');
    assert.equal(res.outputPath, 'C:/Loja/cartaz a5.psd');
    assert.equal(h.choosePsdCalls, 1);
    const currentDoc = h.api.current();
    assert.equal(currentDoc.layout.artwork.source.sourcePath, 'C:/Loja/cartaz a5.psd');
  } finally {
    h.cleanup();
  }
});

test('integração: abertura pela biblioteca repara o caminho com candidato único e registra na mensagem', async () => {
  const OLD_FOLDER_STALE = 'C:/Loja/Antiga/cartaz.psd';
  const h = await createRelinkHarness({
    paper: 'A6',
    libraryEntries: [
      { path: 'C:/Loja/cartaz.psd', name: 'cartaz.psd', folder: false },
      { path: 'C:/Loja/outro.psd', name: 'outro.psd', folder: false },
    ],
  });
  try {
    // O arquivo com o mesmo nome existe na pasta da biblioteca e o
    // documento em disco aponta para a pasta antiga.
    h.psdDisk.set(STALE, h.sourceBytes);
    h.disk.set(SK, serialize(await buildDocWithSource(OLD_FOLDER_STALE)));

    const opened = await h.api.open(SK);
    assert.ok(opened, 'o documento abriu');
    assert.match(opened.sourceRepairNote ?? '', /reconectado automaticamente/);
    assert.ok((opened.sourceRepairNote ?? '').includes(STALE));
    assert.equal(h.api.current().layout.artwork.source.sourcePath, STALE, 'o documento foi reconectado');

    // E o reparo persistiu no companheiro.
    await tick();
    const persisted = deserialize(h.disk.get(SK)!);
    assert.equal((persisted.layout as any).artwork.source.sourcePath, STALE);
  } finally {
    h.cleanup();
  }
});

test('integração: abertura com candidatos ambíguos NÃO adivinha o caminho', async () => {
  const OLD_FOLDER_STALE = 'C:/Loja/Antiga/cartaz.psd';
  const h = await createRelinkHarness({
    paper: 'A6',
    libraryEntries: [
      { path: 'C:/Loja/cartaz.psd', name: 'cartaz.psd', folder: false },
      { path: 'C:/Loja/CARTAZ.psd', name: 'CARTAZ.psd', folder: false },
    ],
  });
  try {
    h.disk.set(SK, serialize(await buildDocWithSource(OLD_FOLDER_STALE)));
    const opened = await h.api.open(SK);
    assert.ok(opened, 'o documento abriu normalmente');
    assert.equal(opened.sourceRepairNote, undefined, 'nenhum reparo foi registrado');
    assert.equal(
      h.api.current().layout.artwork.source.sourcePath,
      OLD_FOLDER_STALE,
      'o caminho registrado ficou como estava — a recuperação resolve na hora de salvar'
    );
  } finally {
    h.cleanup();
  }
});
