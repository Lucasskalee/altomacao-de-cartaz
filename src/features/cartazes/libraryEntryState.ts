import type { Entry } from './types';

/**
 * Estados honestos de uma entrada da biblioteca (Etapa 1, 2026-12-24).
 *
 * Até a build #148, um PSD sem o .skcartaz companheiro caía no mesmo balde
 * visual de um arquivo danificado: o scan o entrega sem `content` e sem
 * `error`, o índice o descarta e o cartão mostrava "Documento inválido ou
 * incompatível." / "Arquivo corrompido ou inacessível" — embora o arquivo
 * esteja íntegro e abra no editor (que lê o PSD direto). Ausência de
 * companion NÃO é corrupção, e a biblioteca passou a dizer cada coisa pelo
 * seu nome:
 *
 * - `documento`: há documento válido indexado para a entrada.
 * - `psd-sem-companion`: é um PSD íntegro, mas nenhum documento companheiro
 *   (.skcartaz) o acompanha — estado próprio, sem F7/preço/prévia (eles
 *   vivem no documento), curável abrindo no editor e usando "Salvar
 *   projeto". NÃO é erro.
 * - `documento-invalido`: há conteúdo, mas ele não valida como documento
 *   (companion/documento danificado ou incompatível) — problema real.
 * - `erro`: o scan registrou um erro de leitura (arquivo ilegível,
 *   companion ilegível, PSD corrompido) — problema real, com a mensagem.
 *
 * A distinção entre "sem companion" e "PSD corrompido" nasce no scan
 * (storage.rs): PSD sem companion só sai sem `content`/`error` quando o
 * próprio PSD está íntegro (assinatura válida); dano real sai como `error`.
 * Este módulo é puro para a classificação ser testável de forma permanente.
 */
export type LibraryEntryState =
  | { kind: 'documento' }
  | { kind: 'psd-sem-companion' }
  | { kind: 'documento-invalido' }
  | { kind: 'erro'; message: string };

export const PSD_SEM_COMPANION_LABEL = 'PSD sem documento companheiro';
export const PSD_SEM_COMPANION_THUMB_LABEL = 'Sem documento companheiro';
export const PSD_SEM_COMPANION_HINT =
  'Arquivo PSD íntegro, sem o documento companheiro (.skcartaz). Abra no editor e use "Salvar projeto" para criá-lo.';
export const DOCUMENTO_INVALIDO_LABEL = 'Documento inválido ou incompatível.';
export const ARQUIVO_CORROMPIDO_LABEL = 'Arquivo corrompido ou inacessível';

export function isPsdEntry(entry: Pick<Entry, 'name' | 'path'>): boolean {
  return /\.psd$/i.test(entry.name) || /\.psd$/i.test(entry.path);
}

/**
 * Classifica a entrada a partir do que o scan entregou e de o índice ter
 * (ou não) um documento válido para ela (`hasDocument`).
 */
export function classifyLibraryEntry(entry: Entry, hasDocument: boolean): LibraryEntryState {
  if (hasDocument) return { kind: 'documento' };
  if (entry.error) return { kind: 'erro', message: entry.error };
  // Há conteúdo, mas ele não virou documento no índice: o companion (ou o
  // próprio .skcartaz) existe e está inválido/danificado — problema real,
  // distinto da simples ausência de companion.
  if (entry.content) return { kind: 'documento-invalido' };
  // Sem conteúdo e sem erro: para um PSD, é a ausência do companion (o scan
  // garante que dano real no PSD viria como `error`). Para qualquer outro
  // arquivo, cair no inválido é o resíduo seguro.
  if (isPsdEntry(entry)) return { kind: 'psd-sem-companion' };
  return { kind: 'documento-invalido' };
}
