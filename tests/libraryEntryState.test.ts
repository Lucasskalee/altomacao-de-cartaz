import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DOCUMENTO_INVALIDO_LABEL,
  PSD_SEM_COMPANION_LABEL,
  classifyLibraryEntry,
} from '../src/features/cartazes/libraryEntryState';
import { findCartazesByF7, indexCartazes } from '../src/features/cartazes/f7';
import { createDocument, serialize } from '../src/features/cartazes/serialization';
import type { Entry } from '../src/features/cartazes/types';

// ---------------------------------------------------------------------------
// Estados honestos da biblioteca (Etapa 1, 2026-12-24).
//
// O defeito (build #148, caso Grão de Bico): um PSD íntegro SEM o .skcartaz
// companheiro era exibido como "Documento inválido ou incompatível." /
// "Arquivo corrompido ou inacessível" — ausência de companion tratada como
// corrupção. A classificação agora separa os estados a partir do que o scan
// entrega (storage.rs): PSD sem companion sai sem content/error SOMENTE
// quando o PSD está íntegro; dano real sai como error ou como conteúdo que
// não valida.
// ---------------------------------------------------------------------------

function entry(partial: Partial<Entry> & { name: string }): Entry {
  return { path: `C:/Biblioteca/${partial.name}`, folder: false, ...partial } as Entry;
}

function validDocumentContent(): { content: string; priceCents: number } {
  const doc = createDocument();
  doc.product.name = 'GRÃO DE BICO';
  doc.product.complement = 'SABOR SUL';
  doc.product.productCode = '30722';
  doc.product.priceCents = 1099;
  return { content: serialize(doc), priceCents: 1099 };
}

test('classificação: PSD íntegro sem companion tem estado próprio — não é inválido nem corrompido', () => {
  // É exatamente a linha que o scan emite para um PSD sem .skcartaz
  // (assinatura válida): sem content, sem error, isPsd.
  const e = entry({ name: 'grao-de-bico.psd' });
  (e as any).isPsd = true;
  const state = classifyLibraryEntry(e, false);
  assert.equal(state.kind, 'psd-sem-companion');
  assert.notEqual(state.kind, 'documento-invalido');
  assert.notEqual(state.kind, 'erro');
  assert.equal(PSD_SEM_COMPANION_LABEL, 'PSD sem documento companheiro');
});

test('classificação: PSD com erro de leitura do scan é erro de verdade (dano real)', () => {
  const e = entry({ name: 'danificado.psd', error: 'Arquivo PSD ilegível ou corrompido.' });
  const state = classifyLibraryEntry(e, false);
  assert.deepEqual(state, { kind: 'erro', message: 'Arquivo PSD ilegível ou corrompido.' });
});

test('classificação: companion ilegível (erro do scan) é erro, não "sem companion"', () => {
  const e = entry({ name: 'par.psd', error: 'Acesso negado. (os error 5)' });
  const state = classifyLibraryEntry(e, false);
  assert.equal(state.kind, 'erro');
});

test('classificação: conteúdo presente que não valida é documento inválido (problema real)', () => {
  const e = entry({ name: 'quebrado.psd', content: '{"schemaVersion":1,"id":' });
  const indexed = indexCartazes([e]);
  assert.equal(indexed.length, 0, 'conteúdo inválido não entra no índice');
  const state = classifyLibraryEntry(e, indexed.length > 0);
  assert.equal(state.kind, 'documento-invalido');
  assert.equal(DOCUMENTO_INVALIDO_LABEL, 'Documento inválido ou incompatível.');
});

test('classificação: .skcartaz com erro de leitura é erro; sem conteúdo e sem erro cai no inválido (resíduo seguro)', () => {
  const comErro = entry({ name: 'doc.skcartaz', error: 'falha de leitura' });
  assert.equal(classifyLibraryEntry(comErro, false).kind, 'erro');
  const vazio = entry({ name: 'doc.skcartaz' });
  assert.equal(classifyLibraryEntry(vazio, false).kind, 'documento-invalido');
});

test('classificação + índice: PSD com companion válido é documento, achável pelo F7 com o preço', () => {
  const { content, priceCents } = validDocumentContent();
  // Linha do scan para PSD COM companion legível: content = conteúdo do companion.
  const e = entry({ name: 'grao-de-bico.psd', content });
  (e as any).isPsd = true;
  const indexed = indexCartazes([e]);
  assert.equal(indexed.length, 1);
  assert.equal(classifyLibraryEntry(e, indexed.length > 0).kind, 'documento');
  const byF7 = findCartazesByF7('30722', indexed);
  assert.equal(byF7.length, 1);
  assert.equal(byF7[0].document.product.priceCents, priceCents);
});

test('classificação: com documento indexado, qualquer ruído da entrada é ignorado (documento vence)', () => {
  const { content } = validDocumentContent();
  const e = entry({ name: 'grao-de-bico.psd', content });
  const indexed = indexCartazes([e]);
  assert.equal(classifyLibraryEntry(e, indexed.length > 0).kind, 'documento');
});
