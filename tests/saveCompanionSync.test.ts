import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { renderToString } from 'react-dom/server';
import { mockIPC, clearMocks } from '@tauri-apps/api/mocks';
import { deserialize, serialize } from '../src/features/cartazes/serialization';
import { analyzePsd } from '../src/features/psd/importer';

// ---------------------------------------------------------------------------
// Correção 2026-12-23 (bug "salvar não persiste", Opção 1 do Lucas) — a sonda
// do diagnóstico virou teste permanente.
//
// O defeito: Salvar gravava só o PSD, mas a reabertura lê PRIMEIRO o
// .skcartaz companheiro — congelado, ele vencia o PSD fresco e as edições
// "sumiam" ao fechar/reabrir (preço, F7 e validade revertiam; o F7 nem
// existe no PSD, só vive no documento).
//
// A correção: no fluxo 'psd', exportado o PSD, um companion EXISTENTE do
// destino é atualizado com o documento atual (com .bak.skcartaz); companion
// inexistente NÃO é criado (decisão de 2026-12-11 preservada).
//
// O ciclo usa o par real do Lucas (Achocolatado PSD + .skcartaz de
// ~/workspace/user/files) e pula limpo onde o par não existe (CI) — mesma
// convenção dos testes PS5. O `sourcePath` do documento semeado é apontado
// para o caminho do disco em memória do harness: é o mesmo documento real,
// apenas "morando" na pasta simulada, como no PC dele.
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
const HAS_PSD = existsSync(ACHO_PSD_PATH);

// O documento real é do modelo Caixa: na biblioteca ele mora na pasta
// especial "Caixas" (é para lá que o salvamento roteia documentos de caixa
// abertos de outro lugar). Com o par já na pasta dele, o salvamento é no
// próprio caminho — o ciclo do defeito. (O destino roteado deriva o mesmo
// destSkPath do caminho final; a sincronização o acompanha por construção.)
const PSD_PATH = 'C:/Biblioteca/Caixas/achocolatado.psd';
const SK_PATH = 'C:/Biblioteca/Caixas/achocolatado.skcartaz';
const BAK_PATH = 'C:/Biblioteca/Caixas/achocolatado.bak.skcartaz';

function readBytes(path: string): Uint8Array {
  return new Uint8Array(readFileSync(path));
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

type Harness = {
  api: any;
  disk: Map<string, string>;
  psdWrites: Map<string, Uint8Array>;
  actions: string[];
  cleanup: () => void;
};

async function createHarness(opts: { withCompanion: boolean }): Promise<Harness> {
  const descriptors = ['window', 'isTauri'].map(
    key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const
  );
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { crypto: globalThis.crypto } });
  Object.defineProperty(globalThis, 'isTauri', { configurable: true, value: true });

  const realPsdBytes = readBytes(ACHO_PSD_PATH);
  const disk = new Map<string, string>();
  const psdWrites = new Map<string, Uint8Array>();
  const actions: string[] = [];

  // O PSD real fica "no disco" desde o início (é o arquivo de origem).
  psdWrites.set(PSD_PATH, realPsdBytes);
  if (opts.withCompanion) {
    const doc = deserialize(readFileSync(ACHO_SKCARTAZ_PATH, 'utf8'));
    if (doc.layout.template !== 'imported-psd') throw new Error('documento PSD esperado');
    doc.layout.artwork.source = { ...doc.layout.artwork.source, sourcePath: PSD_PATH };
    disk.set(SK_PATH, serialize(doc));
  }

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
      if (r.action === 'saveDialog') return PSD_PATH;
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
    return { api, disk, psdWrites, actions, cleanup };
  } catch (err) {
    cleanup();
    throw err;
  }
}

test('fiação: o salvamento consulta o plano de sincronização do companion', async () => {
  const fs = await import('node:fs');
  const hookSource = fs.readFileSync('src/hooks/useCartaz.ts', 'utf-8');
  assert.ok(
    hookSource.includes('plan.syncExistingCompanion'),
    'useCartaz deve sincronizar o companion existente no fluxo de PSD (correção 2026-12-23)'
  );
});

test(
  'ciclo completo com companion (par real Achocolatado): editar → Salvar → reabrir persiste preço, F7 e validade',
  { skip: !HAS_PAIR },
  async () => {
    const h = await createHarness({ withCompanion: true });
    try {
      const skBefore = h.disk.get(SK_PATH)!;
      const seeded = deserialize(skBefore);
      assert.equal(seeded.product.priceCents, 895, 'par real: preço original 8,95');
      assert.equal(seeded.product.productCode, '42631', 'par real: F7 original');
      assert.equal(seeded.product.validityText, '', 'par real: validade vazia');

      // Abertura pelo caminho normal: o .psd é aberto e quem carrega é o
      // companion (o caminho do defeito).
      const opened = await h.api.open(PSD_PATH);
      assert.ok(opened, 'abertura retornou resultado');
      assert.equal(h.api.current().product.priceCents, 895);
      assert.equal(h.api.current().product.productCode, '42631');

      // As edições exatas da sonda do diagnóstico. O preço entra pelo
      // change() (canal de refs do hook); F7 e validade moram só no estado
      // do documento via setDocument — sem um renderizador React vivo, o
      // harness recoloca o documento editado no editor (openSnapshot),
      // que é o mesmo estado que o change() produziria no app real.
      h.api.change('price', '9,47');
      const editedDoc = h.api.current();
      assert.equal(editedDoc.product.priceCents, 947, 'edição de preço aplicada');
      await h.api.openSnapshot(
        {
          ...editedDoc,
          product: { ...editedDoc.product, productCode: '30722', validityText: '30/12' },
        },
        PSD_PATH
      );

      // suppressFormatConversion: o par real tem papel selecionado A5 com
      // canvas medido A6 — o gatilho de conversão é outra frente, com testes
      // próprios (saveConversion); aqui o foco é só a persistência.
      const saved = await h.api.save(false, {
        skipOverwriteConfirm: true,
        suppressFormatConversion: true,
      });
      assert.ok(saved, 'salvar retornou resultado');
      assert.equal(saved.path, PSD_PATH);

      // 1) O PSD gravado carrega o preço novo (a gravação sempre funcionou).
      const written = h.psdWrites.get(PSD_PATH)!;
      const analysis = await analyzePsd(toArrayBuffer(written), 'achocolatado.psd', PSD_PATH);
      assert.equal(analysis.metadata.price, '9,47', 'PSD relido: preço 9,47');

      // 2) O companion foi ATUALIZADO com o documento atual — inclusive o F7
      // e a validade, que só vivem no documento.
      const companion = deserialize(h.disk.get(SK_PATH)!);
      assert.equal(companion.product.priceCents, 947, 'companion: preço persistido');
      assert.equal(companion.product.productCode, '30722', 'companion: F7 persistido');
      assert.equal(companion.product.validityText, '30/12', 'companion: validade persistida');
      assert.equal(companion.product.hasBoxPrice, true, 'companion: caixa preservada');
      assert.equal(
        companion.product.boxPriceCents,
        11364,
        'companion: preço da caixa recalculado pela regra automática (9,47 × 12)'
      );

      // 3) A versão anterior do companion virou .bak.skcartaz.
      assert.equal(h.disk.get(BAK_PATH), skBefore, '.bak.skcartaz = companion anterior, byte a byte');

      // 4) REABERTURA pelo caminho normal: tudo continua lá. (No código com o
      // defeito, esta etapa voltava 895 / 42631 / '' — reversão total.)
      const reopened = await h.api.open(PSD_PATH);
      assert.ok(reopened, 'reabertura retornou resultado');
      assert.equal(h.api.current().product.priceCents, 947, 'reaberto: preço 9,47');
      assert.equal(h.api.current().product.productCode, '30722', 'reaberto: F7 novo');
      assert.equal(h.api.current().product.validityText, '30/12', 'reaberto: validade nova');
    } finally {
      h.cleanup();
    }
  }
);

test(
  'sem companion (só o PSD real): Salvar grava o PSD e NÃO cria .skcartaz nem .bak (decisão de 2026-12-11)',
  { skip: !HAS_PSD },
  async () => {
    const h = await createHarness({ withCompanion: false });
    try {
      const opened = await h.api.open(PSD_PATH);
      assert.ok(opened, 'abertura retornou resultado');
      assert.equal(h.api.current().product.priceCents, 895, 'documento reconstruído do PSD: 8,95');
      assert.equal(h.api.current().product.productCode, null, 'sem companion, o F7 não existe (só vive no documento)');

      h.api.change('price', '9,47');
      const saved = await h.api.save(false, {
        skipOverwriteConfirm: true,
        suppressFormatConversion: true,
      });
      assert.ok(saved, 'salvar retornou resultado');

      const written = h.psdWrites.get(PSD_PATH)!;
      const analysis = await analyzePsd(toArrayBuffer(written), 'achocolatado.psd', PSD_PATH);
      assert.equal(analysis.metadata.price, '9,47', 'PSD relido: preço 9,47');

      assert.equal(h.disk.has(SK_PATH), false, 'nenhum .skcartaz foi criado');
      assert.equal(h.disk.has(BAK_PATH), false, 'nenhum .bak.skcartaz foi criado');
      const skWrites = h.actions.filter(a => a.startsWith('save:') && a.toLowerCase().includes('.skcartaz'));
      assert.deepEqual(skWrites, [], `nenhuma gravação de .skcartaz; ações: ${h.actions.join(' | ')}`);
    } finally {
      h.cleanup();
    }
  }
);
