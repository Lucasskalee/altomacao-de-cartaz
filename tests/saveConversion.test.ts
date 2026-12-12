// Conversão de formato ACIONADA PELO SALVAMENTO (decisão do Lucas,
// 2026-12-12 — desenho aprovado):
// - Salvar/Salvar Como um PSD importado cujo formato SELECIONADO difere
//   do formato real do canvas converte: gera a cópia convertida (mesma
//   nomeação da ação "Converter formato…"), grava as edições atuais nela
//   e troca o documento corrente para a cópia. O original NUNCA é
//   sobrescrito; salvamentos seguintes vão para a cópia normalmente.
// - TODOS os formatos padrão (A6, A5, A4, A3; vertical e horizontal;
//   personalizado onde o motor suporta). Expositor A3 2×2 fica FORA.
// - A volta ao formato de ORIGEM de uma cópia com registro usa a
//   restauração bit a bit do registro, não uma conversão nova.
// - Cancelar a confirmação de cópia existente cancela o salvamento
//   inteiro, sem gravar nada.
// - Ampliações com PPI efetivo < 150 geram aviso NÃO bloqueante na
//   mensagem de sucesso.
// As provas de integração dirigem o hook useCartaz com o IPC do Tauri
// simulado e um disco em memória, usando o PSD real modelo_oferta.psd
// (1178×1770 px @300 dpi ≈ A6 de loja: 99,74×149,86 mm) como "arquivo
// da loja" — o desvio do canvas nominal é parte da prova: com A6
// selecionado, o salvamento NÃO pode converter.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import React from 'react';
import { renderToString } from 'react-dom/server';
import { mockIPC, clearMocks } from '@tauri-apps/api/mocks';
import { initializeCanvas, readPsd, type Psd } from 'ag-psd';
import { computeConversionPlan } from '../src/features/scantech/formatConversion';
import { readSkaleeMetadataFromPsd } from '../src/features/scantech/skaleePsdMetadata';
import {
  buildSaveConversionNotice,
  decideSaveFormatConversion,
  deriveCanvasPaperLabel,
  saveConversionEffectivePpiWarning,
} from '../src/hooks/useCartaz';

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

// composeStatic (buildArtwork) usa document.createElement('canvas') —
// mesmo shim defensivo de conductor.test.ts quando ele falta.
if (typeof document === 'undefined' || !('createElement' in (globalThis as any).document)) {
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { createElement: () => fakeCanvas() },
  });
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

function docWithCanvas(opts: {
  canvas: { width: number; height: number };
  ppi?: number;
  paper: string;
  orientation?: string;
  sourcePath?: string | null;
  template?: string;
  conversion?: unknown;
}): any {
  return {
    id: 'doc-teste',
    layout: {
      template: opts.template ?? 'imported-psd',
      paper: opts.paper,
      orientation: opts.orientation ?? 'portrait',
      artwork: {
        kind: 'imported-psd',
        source: {
          fileName: 'cartaz.psd',
          sha256: 'x',
          ...(opts.sourcePath === null ? {} : { sourcePath: opts.sourcePath ?? 'C:/Loja/cartaz.psd' }),
        },
        canvas: { width: opts.canvas.width, height: opts.canvas.height, resolutionPpi: opts.ppi ?? 300, fit: 'contain' },
        priceParts: [],
        layers: [],
        ...(opts.conversion ? { conversion: opts.conversion } : {}),
      },
    },
    product: {},
  };
}

// ---------------------------------------------------------------------------
// Decisão pura do gatilho
// ---------------------------------------------------------------------------

test('rótulo do formato pelo canvas MEDIDO: arquivo de loja é A6, exatos são exatos, estranho é custom', () => {
  assert.equal(deriveCanvasPaperLabel({ width: 1179, height: 1770 }, 300), 'A6');
  assert.equal(deriveCanvasPaperLabel({ width: 1178, height: 1770 }, 300), 'A6');
  assert.equal(deriveCanvasPaperLabel({ width: 1748, height: 2480 }, 300), 'A5');
  assert.equal(deriveCanvasPaperLabel({ width: 2480, height: 1748 }, 300), 'A5');
  assert.equal(deriveCanvasPaperLabel({ width: 2480, height: 3508 }, 300), 'A4');
  assert.equal(deriveCanvasPaperLabel({ width: 1000, height: 1000 }, 300), 'custom');
});

test('decisão: formato selecionado igual ao real (canvas de loja fora do nominal) NÃO converte', () => {
  const doc = docWithCanvas({ canvas: { width: 1178, height: 1770 }, paper: 'A6' });
  const decision = decideSaveFormatConversion(doc);
  assert.equal(decision.kind, 'none', 'A6 selecionado sobre canvas A6 medido: salvamento normal');
});

test('decisão: A6→A5 converte com origem derivada do canvas medido', () => {
  const doc = docWithCanvas({ canvas: { width: 1178, height: 1770 }, paper: 'A5' });
  const decision = decideSaveFormatConversion(doc);
  assert.equal(decision.kind, 'convert');
  if (decision.kind !== 'convert') return;
  assert.equal(decision.fromPaper, 'A6');
  assert.deepEqual(decision.plan.targetCanvas, { width: 1748, height: 2480 });
  assert.ok(Math.abs(decision.plan.factor - 1.4011) < 0.001);
});

test('decisão: mesma folha em orientação trocada É troca de formato', () => {
  const doc = docWithCanvas({
    canvas: { width: 1178, height: 1770 },
    paper: 'A6',
    orientation: 'landscape',
  });
  const decision = decideSaveFormatConversion(doc);
  assert.equal(decision.kind, 'convert');
  if (decision.kind !== 'convert') return;
  assert.deepEqual(decision.plan.targetCanvas, { width: 1748, height: 1240 });
});

test('decisão: inelegíveis nunca convertem (clássico, sem fonte, template, expositor)', () => {
  assert.equal(
    decideSaveFormatConversion(docWithCanvas({ canvas: { width: 1178, height: 1770 }, paper: 'A5', template: 'oferta-classica' })).kind,
    'none'
  );
  assert.equal(
    decideSaveFormatConversion(docWithCanvas({ canvas: { width: 1178, height: 1770 }, paper: 'A5', sourcePath: null })).kind,
    'none'
  );
  assert.equal(
    decideSaveFormatConversion(
      docWithCanvas({ canvas: { width: 1178, height: 1770 }, paper: 'A5', sourcePath: '/templates/modelo_oferta.psd' })
    ).kind,
    'none'
  );
  assert.equal(
    decideSaveFormatConversion(docWithCanvas({ canvas: { width: 1178, height: 1770 }, paper: 'expositor-a3-2x2' })).kind,
    'none',
    'Expositor selecionado nunca dispara conversão no salvamento'
  );
});

test('decisão: cópia convertida com registro — origem restaura, outro formato converte, o próprio não faz nada', () => {
  const record = {
    fromPaper: 'A6',
    toPaper: 'A5',
    fromCanvas: { width: 1178, height: 1770 },
    toCanvas: { width: 1748, height: 2480 },
    ppi: 300,
    factor: 1.4011,
    offsetX: 48,
    offsetY: 0,
    convertedAt: '2026-12-12T00:00:00.000Z',
    sourceOriginals: [],
  };
  const base = { canvas: { width: 1748, height: 2480 }, conversion: record };
  assert.equal(decideSaveFormatConversion(docWithCanvas({ ...base, paper: 'A5' })).kind, 'none');
  const back = decideSaveFormatConversion(docWithCanvas({ ...base, paper: 'A6' }));
  assert.equal(back.kind, 'restore', 'voltar ao formato de origem usa a restauração do registro');
  const onward = decideSaveFormatConversion(docWithCanvas({ ...base, paper: 'A4' }));
  assert.equal(onward.kind, 'convert');
  if (onward.kind === 'convert') assert.equal(onward.fromPaper, 'A5');
});

test('aviso de PPI efetivo: só em ampliação grande (limiar 150)', () => {
  const a5 = computeConversionPlan({ width: 1178, height: 1770 }, { paper: 'A5', orientation: 'portrait' }, 300);
  assert.equal(saveConversionEffectivePpiWarning(a5), null, 'A6→A5 ≈ 214 dpi: sem aviso');
  const a4 = computeConversionPlan({ width: 1178, height: 1770 }, { paper: 'A4', orientation: 'portrait' }, 300);
  assert.equal(saveConversionEffectivePpiWarning(a4), null, 'A6→A4 ≈ 151 dpi: ainda sem aviso');
  const a3 = computeConversionPlan({ width: 1178, height: 1770 }, { paper: 'A3', orientation: 'portrait' }, 300);
  assert.equal(saveConversionEffectivePpiWarning(a3), 107, 'A6→A3 ≈ 107 dpi: avisa');
  const down = computeConversionPlan({ width: 1748, height: 2480 }, { paper: 'A6', orientation: 'portrait' }, 300);
  assert.equal(saveConversionEffectivePpiWarning(down), null, 'redução nunca avisa');
});

test('mensagem do salvamento com conversão declara cópia, canvas, fator e original intacto', () => {
  const planA5 = computeConversionPlan({ width: 1178, height: 1770 }, { paper: 'A5', orientation: 'portrait' }, 300);
  const notice = buildSaveConversionNotice({ kind: 'converted', outputPath: 'C:/Loja/cartaz a5.psd', plan: planA5 });
  assert.match(notice, /"cartaz a5\.psd"/);
  assert.match(notice, /1748×2480 px/);
  assert.match(notice, /fator 1\.4011/);
  assert.match(notice, /original não foi alterado/);
  assert.ok(!notice.includes('DPI'), 'sem aviso de PPI numa ampliação moderada');

  const planA3 = computeConversionPlan({ width: 1178, height: 1770 }, { paper: 'A3', orientation: 'portrait' }, 300);
  const noticeA3 = buildSaveConversionNotice({ kind: 'converted', outputPath: 'C:/Loja/cartaz a3.psd', plan: planA3 });
  assert.match(noticeA3, /≈107 DPI/);

  const restorePlan = computeConversionPlan({ width: 1748, height: 2480 }, { paper: 'A6', orientation: 'portrait' }, 300);
  const noticeBack = buildSaveConversionNotice({ kind: 'restored', outputPath: 'C:/Loja/cartaz a6.psd', plan: restorePlan });
  assert.match(noticeBack, /restauração do formato original/);
  assert.match(noticeBack, /não foram alterados/);
});

// ---------------------------------------------------------------------------
// Integração: hook useCartaz com IPC simulado e disco em memória.
// ---------------------------------------------------------------------------

const SRC = 'C:/Loja/cartaz.psd';
const COPY_A5 = 'C:/Loja/cartaz a5.psd';
const COPY_A4 = 'C:/Loja/cartaz a4.psd';
const COPY_A3 = 'C:/Loja/cartaz a3.psd';
const RESTORED_A6 = 'C:/Loja/cartaz a6.psd';

type Harness = {
  api: any;
  psdDisk: Map<string, Uint8Array>;
  psdWriteCalls: string[];
  /** Todas as gravações de PSD em ordem (a 1ª num caminho é a da conversão). */
  psdWriteLog: { path: string; bytes: Uint8Array }[];
  sourceBytes: Uint8Array;
  cleanup: () => void;
};

async function createConversionHarness(opts?: {
  confirmAction?: (req: any) => Promise<boolean>;
  saveDialogPath?: string;
  /** Formato SELECIONADO no documento ao salvar (o layout é a seleção). */
  paper?: string;
  orientation?: string;
}): Promise<Harness> {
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
  psdDisk.set(SRC, sourceBytes);
  const psdWriteCalls: string[] = [];
  const psdWriteLog: { path: string; bytes: Uint8Array }[] = [];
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
      if (r.action === 'saveDialog') return opts?.saveDialogPath ?? 'C:/Loja/escolhido.psd';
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
      const bytes = new Uint8Array(req.bytes);
      psdWriteCalls.push(req.outputPath);
      psdWriteLog.push({ path: req.outputPath, bytes });
      psdDisk.set(req.outputPath, bytes);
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
        confirmAction: opts?.confirmAction ?? (async () => true),
        resolvePsdConflict: async () => ({ action: 'replace' }) as any,
      });
      return null;
    }
    renderToString(React.createElement(Probe));
    assert.ok(api, 'API do hook capturada');

    const base = await createOfficialDocument('oferta');
    const artwork = {
      ...base.layout.artwork,
      source: { ...base.layout.artwork.source, fileName: 'cartaz.psd', sourcePath: SRC },
    };
    // O documento nasce com o formato-alvo já SELECIONADO no layout —
    // é exatamente o estado no momento do salvamento quando o operador
    // troca o formato no menu (changeLayout usa setDocument, que não se
    // aplica na renderização SSR deste harness).
    const doc: any = {
      ...base,
      layout: {
        ...base.layout,
        paper: opts?.paper ?? 'A6',
        orientation: opts?.orientation ?? 'portrait',
        artwork,
      },
    };
    await api.openSnapshot(doc, SRC);
    return { api, psdDisk, psdWriteCalls, psdWriteLog, sourceBytes, cleanup };
  } catch (err) {
    cleanup();
    throw err;
  }
}

function readWrittenPsd(bytes: Uint8Array): Psd {
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  return readPsd(ab, { throwForMissingFeatures: false }) as Psd;
}

function collectTexts(layers: readonly any[] | undefined, out: string[] = []): string[] {
  for (const layer of layers ?? []) {
    if (typeof layer?.text?.text === 'string') out.push(layer.text.text);
    if (layer?.children) collectTexts(layer.children, out);
  }
  return out;
}

test('integração A6→A5: salvar converte, grava as edições na cópia, troca o documento e preserva o original', async () => {
  const h = await createConversionHarness({ paper: 'A5' });
  try {
    const sourceHashBefore = sha256(h.psdDisk.get(SRC)!);
    h.api.change('price', '9,99');
    const saved = await h.api.save(false, { skipOverwriteConfirm: true });

    assert.ok(saved, 'salvar retornou resultado');
    assert.equal(saved.path, COPY_A5);
    assert.equal(saved.conversion?.kind, 'converted');
    assert.deepEqual(saved.conversion?.targetCanvas, { width: 1748, height: 2480 });
    assert.match(saved.notice ?? '', /"cartaz a5\.psd"/);
    assert.match(saved.notice ?? '', /original não foi alterado/);
    assert.ok(!(saved.notice ?? '').includes('DPI'), 'A6→A5 (≈214 dpi) não gera aviso de PPI');

    assert.ok(!h.psdWriteCalls.includes(SRC), 'o PSD original nunca foi destino de gravação');
    assert.equal(sha256(h.psdDisk.get(SRC)!), sourceHashBefore, 'original intacto por hash');

    const copyBytes = h.psdDisk.get(COPY_A5);
    assert.ok(copyBytes, 'a cópia convertida foi gerada');
    const copy = readWrittenPsd(copyBytes!);
    assert.equal(copy.width, 1748, 'canvas da cópia é o A5 exato');
    assert.equal(copy.height, 2480);

    // O registro é conferido na escrita DA CONVERSÃO (a 1ª gravação no
    // caminho da cópia): em seguida o salvamento grava as edições atuais
    // sobre ela pela exportação normal — que é quem produz o arquivo
    // final. (A exportação normal não carrega o registro `conversion`
    // adiante; comportamento pré-existente do motor, idêntico no fluxo
    // da ação "Converter formato…" — o registro segue vivo no documento
    // aberto e no .skcartaz.)
    const conversionWrite = h.psdWriteLog.find(w => w.path === COPY_A5);
    assert.ok(conversionWrite, 'houve a gravação da conversão');
    const meta = readSkaleeMetadataFromPsd(readWrittenPsd(conversionWrite!.bytes));
    assert.equal(meta.status, 'ok');
    if (meta.status === 'ok') {
      const record = meta.metadata.conversion;
      assert.ok(record, 'registro de conversão gravado na cópia');
      assert.equal(record!.fromPaper, 'A6');
      assert.equal(record!.toPaper, 'A5');
      assert.deepEqual(record!.fromCanvas, { width: 1178, height: 1770 });
      assert.deepEqual(record!.toCanvas, { width: 1748, height: 2480 });
      const plan = computeConversionPlan({ width: 1178, height: 1770 }, { paper: 'A5', orientation: 'portrait' }, 300);
      assert.ok(Math.abs(record!.factor - plan.factor) < 1e-9, 'fator do registro = fator do plano');
      assert.equal(record!.offsetX, plan.offsetX, 'margem horizontal do registro = plano');
      assert.equal(record!.offsetY, plan.offsetY, 'margem vertical do registro = plano');
    }

    // Preparação de impressão da cópia: o DevMode gravado NESTE fixture
    // (modelo_oferta.psd) registra uma folha de 105 mm — mais estreita
    // que a arte A5 (148 mm). Pelo desenho aprovado, quando a posição
    // não pode ser gravada com segurança a configuração fica INTACTA e
    // o app mostra o ajuste manual no CS6: é esse fallback que se
    // confere aqui, no arquivo final. (A gravação completa em tamanho
    // real — 100%, sem ajuste à mídia, topo e centrada — está provada
    // nas suítes da conversão com a mídia A4 do fixture real: P61 e
    // IMP-* de formatConversion.test.ts / suíte de pixels.)
    const ps = copy.imageResources?.printScale as any;
    assert.equal(ps?.style, 'size to fit', 'fallback: o estilo gravado foi preservado como estava');
    assert.ok(
      Math.abs((ps?.scale ?? 0) - 0.9486817121505737) < 1e-6,
      'fallback: a escala gravada ficou intacta (a posição não coube na folha registrada)'
    );

    // As edições atuais foram gravadas NA CÓPIA (preço novo presente).
    const texts = collectTexts(copy.children as any[]);
    assert.ok(texts.includes('99'), `a fração do preço editado (9,99) está na cópia; textos: ${texts.join(' | ')}`);

    // O documento corrente passou a ser a cópia.
    const currentDoc = h.api.current();
    assert.equal(currentDoc.layout.paper, 'A5');
    assert.equal(currentDoc.layout.artwork.source.sourcePath, COPY_A5);

    // Salvamento seguinte: formatos iguais ⇒ NENHUMA conversão nova.
    const keysBefore = [...h.psdDisk.keys()].sort();
    h.api.change('price', '8,50');
    const saved2 = await h.api.save(false, { skipOverwriteConfirm: true });
    assert.ok(saved2);
    assert.equal(saved2.conversion, undefined, 'segundo salvamento não converte');
    assert.equal(saved2.notice, undefined);
    assert.equal(saved2.path, COPY_A5, 'segundo salvamento grava na cópia');
    assert.deepEqual([...h.psdDisk.keys()].sort(), keysBefore, 'nenhum arquivo novo');
    assert.equal(sha256(h.psdDisk.get(SRC)!), sourceHashBefore, 'original segue intacto');
  } finally {
    h.cleanup();
  }
});

test('integração volta A5→A6: salvar no formato de origem usa a restauração bit a bit do registro', async () => {
  const h = await createConversionHarness({ paper: 'A5' });
  try {
    // Bounds originais de uma parte estável (título) ANTES da conversão.
    const titleBefore = h.api
      .current()
      .layout.artwork.templateParts?.find((p: any) => p.role === 'title');
    assert.ok(titleBefore?.bounds, 'parte de título com bounds no documento original');

    h.api.change('price', '9,99');
    const ida = await h.api.save(false, { skipOverwriteConfirm: true });
    assert.equal(ida?.conversion?.kind, 'converted');
    const copyHashAfterIda = sha256(h.psdDisk.get(COPY_A5)!);
    const sourceHash = sha256(h.psdDisk.get(SRC)!);

    // O documento corrente É a cópia convertida COM registro (vivo no
    // documento aberto após a conversão); selecionar o formato de origem
    // e salvar de novo é a volta do desenho. (O doc2 é o próprio documento
    // corrente com o layout no formato de origem — changeLayout não se
    // aplica na renderização SSR deste harness.)
    const copyDoc = h.api.current();
    assert.ok(copyDoc.layout.artwork.conversion, 'o documento corrente carrega o registro');
    assert.equal(copyDoc.layout.artwork.conversion?.fromPaper, 'A6');
    const doc2: any = {
      ...copyDoc,
      layout: { ...copyDoc.layout, paper: 'A6', orientation: 'portrait' },
    };
    await h.api.openSnapshot(doc2, COPY_A5);

    const volta = await h.api.save(false, { skipOverwriteConfirm: true });
    assert.ok(volta, 'salvar da volta retornou resultado');
    assert.equal(volta.conversion?.kind, 'restored', 'a volta usou o caminho de restauração');
    assert.equal(volta.path, RESTORED_A6);
    assert.match(volta.notice ?? '', /restauração do formato original/);

    const restoredBytes = h.psdDisk.get(RESTORED_A6);
    assert.ok(restoredBytes, 'o arquivo restaurado foi gerado');
    const restored = readWrittenPsd(restoredBytes!);
    assert.equal(restored.width, 1178, 'canvas restaurado = canvas original medido');
    assert.equal(restored.height, 1770);

    const meta = readSkaleeMetadataFromPsd(restored);
    assert.equal(meta.status, 'ok');
    if (meta.status === 'ok') {
      assert.equal(meta.metadata.conversion, undefined, 'o restaurado não carrega registro novo');
      const titleRestored = meta.metadata.parts.find(
        p =>
          p.originalBounds &&
          titleBefore.bounds &&
          p.originalBounds.left === titleBefore.bounds.left &&
          p.originalBounds.top === titleBefore.bounds.top &&
          p.originalBounds.right === titleBefore.bounds.right &&
          p.originalBounds.bottom === titleBefore.bounds.bottom
      );
      assert.ok(
        titleRestored,
        'a geometria do título voltou BIT A BIT a partir do registro (bounds originais presentes no restaurado)'
      );
    }

    // A edição atual (preço 9,99) foi gravada no arquivo restaurado.
    const texts = collectTexts(restored.children as any[]);
    assert.ok(texts.includes('99'), 'o preço atual foi gravado no restaurado');

    // Nem o original nem a cópia convertida foram tocados na volta.
    assert.equal(sha256(h.psdDisk.get(SRC)!), sourceHash, 'original intacto na volta');
    assert.equal(sha256(h.psdDisk.get(COPY_A5)!), copyHashAfterIda, 'cópia convertida intacta na volta');
    assert.equal(h.api.current().layout.paper, 'A6');
  } finally {
    h.cleanup();
  }
});

test('integração A6→A4: converte sem aviso de PPI (≈151 dpi fica acima do limiar)', async () => {
  const h = await createConversionHarness({ paper: 'A4' });
  try {
    const saved = await h.api.save(false, { skipOverwriteConfirm: true });
    assert.ok(saved);
    assert.equal(saved.conversion?.kind, 'converted');
    assert.deepEqual(saved.conversion?.targetCanvas, { width: 2480, height: 3508 });
    assert.equal(saved.conversion?.effectivePpiWarning, null);
    assert.ok(!(saved.notice ?? '').includes('DPI'));
    const copy = readWrittenPsd(h.psdDisk.get(COPY_A4)!);
    assert.equal(copy.width, 2480);
    assert.equal(copy.height, 3508);
    const conversionWrite = h.psdWriteLog.find(w => w.path === COPY_A4);
    assert.ok(conversionWrite, 'houve a gravação da conversão');
    const meta = readSkaleeMetadataFromPsd(readWrittenPsd(conversionWrite!.bytes));
    assert.equal(meta.status, 'ok');
    if (meta.status === 'ok') assert.equal(meta.metadata.conversion?.toPaper, 'A4');
  } finally {
    h.cleanup();
  }
});

test('integração A6→A3: ampliação grande gera o aviso de PPI efetivo na mensagem', async () => {
  const h = await createConversionHarness({ paper: 'A3' });
  try {
    const saved = await h.api.save(false, { skipOverwriteConfirm: true });
    assert.ok(saved);
    assert.equal(saved.conversion?.kind, 'converted');
    assert.deepEqual(saved.conversion?.targetCanvas, { width: 3508, height: 4961 });
    assert.equal(saved.conversion?.effectivePpiWarning, 107);
    assert.match(saved.notice ?? '', /≈107 DPI/, 'a mensagem declara o PPI efetivo resultante');
    const copy = readWrittenPsd(h.psdDisk.get(COPY_A3)!);
    assert.equal(copy.width, 3508);
    assert.equal(copy.height, 4961);
  } finally {
    h.cleanup();
  }
});

test('integração Salvar Como com troca de formato: o arquivo convertido nasce no caminho escolhido', async () => {
  const chosen = 'D:/Saida/meu cartaz.psd';
  const h = await createConversionHarness({ saveDialogPath: chosen, paper: 'A5' });
  try {
    const sourceHashBefore = sha256(h.psdDisk.get(SRC)!);
    h.api.change('price', '9,99');
    const saved = await h.api.save(true);
    assert.ok(saved, 'Salvar Como retornou resultado');
    assert.equal(saved.path, chosen);
    assert.equal(saved.conversion?.kind, 'converted');
    const copy = readWrittenPsd(h.psdDisk.get(chosen)!);
    assert.equal(copy.width, 1748);
    assert.equal(copy.height, 2480);
    assert.equal(
      h.api.current().layout.artwork.source.sourcePath,
      chosen,
      'o documento corrente é o arquivo escolhido'
    );
    assert.equal(sha256(h.psdDisk.get(SRC)!), sourceHashBefore, 'original intacto');
    assert.ok(!h.psdDisk.has(COPY_A5), 'nenhuma cópia foi gerada no caminho derivado');
  } finally {
    h.cleanup();
  }
});

test('integração cancelamento: recusar a substituição da cópia cancela o salvamento inteiro sem gravar nada', async () => {
  const h = await createConversionHarness({ confirmAction: async () => false, paper: 'A5' });
  try {
    const dummy = new Uint8Array([1, 2, 3, 4]);
    h.psdDisk.set(COPY_A5, dummy);
    const sourceHashBefore = sha256(h.psdDisk.get(SRC)!);
    h.api.change('price', '9,99');
    const saved = await h.api.save(false, { skipOverwriteConfirm: true });
    assert.ok(saved, 'o salvamento abortado retorna resultado (não exceção)');
    assert.equal(saved.aborted, true);
    assert.equal(saved.path, null);
    assert.match(saved.notice ?? '', /Salvamento cancelado/);
    assert.deepEqual(h.psdWriteCalls, [], 'nenhum PSD foi gravado');
    assert.deepEqual([...h.psdDisk.get(COPY_A5)!], [...dummy], 'a cópia existente ficou intacta');
    assert.equal(sha256(h.psdDisk.get(SRC)!), sourceHashBefore, 'o original ficou intacto');
    assert.equal(
      h.api.current().layout.artwork.source.sourcePath,
      SRC,
      'o documento corrente continua sendo o original'
    );
  } finally {
    h.cleanup();
  }
});

test('integração sem troca de formato: salvamento idêntico ao atual (sem conversão, sem aviso)', async () => {
  const h = await createConversionHarness();
  try {
    h.api.change('price', '9,99');
    const saved = await h.api.save(false, { skipOverwriteConfirm: true });
    assert.ok(saved);
    assert.equal(saved.path, SRC);
    assert.equal(saved.conversion, undefined);
    assert.equal(saved.notice, undefined);
    assert.deepEqual(
      h.psdWriteCalls.filter(p => !p.endsWith('.bak')),
      [SRC],
      'só a exportação normal sobre o próprio PSD (o .bak é o backup pré-existente dela)'
    );
    assert.ok(!h.psdDisk.has(COPY_A5));
  } finally {
    h.cleanup();
  }
});

test('integração Expositor selecionado: salvamento inalterado, nenhuma conversão', async () => {
  const h = await createConversionHarness({ paper: 'expositor-a3-2x2' });
  try {
    const saved = await h.api.save(false, { skipOverwriteConfirm: true });
    assert.ok(saved);
    assert.equal(saved.conversion, undefined, 'Expositor nunca dispara o gatilho');
    assert.equal(saved.path, SRC);
    assert.deepEqual(
      h.psdWriteCalls.filter(p => !p.endsWith('.bak')),
      [SRC],
      'só a exportação normal (o .bak é o backup pré-existente dela)'
    );
    assert.deepEqual(
      [...h.psdDisk.keys()].filter(p => !p.endsWith('.bak')),
      [SRC],
      'nenhum arquivo novo foi criado'
    );
  } finally {
    h.cleanup();
  }
});
