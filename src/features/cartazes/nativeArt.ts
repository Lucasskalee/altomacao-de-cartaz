/**
 * Arte NATIVA — identidade e regras (Etapa 2 do módulo Incluir Arte,
 * 2026-12-29; diagnóstico na Etapa 1: CONCLUSAO-ETAPA-1.md).
 *
 * Dois tipos de arte coexistem na mesma biblioteca:
 * - **vinculada**: par PSD + companion `.skcartaz` (o desenho histórico);
 * - **nativa**: documento `.skcartaz` independente, que nasce sem criar,
 *   copiar ou depender de arquivo PSD.
 *
 * Identidade INEQUÍVOCA: a arte nativa carrega o marcador
 * `metadata.documentKind: 'native'` DESDE O NASCIMENTO. Nenhuma decisão
 * do sistema se baseia na ausência física de um PSD — sempre no
 * marcador. Documento sem o marcador é arte vinculada (todo o legado,
 * sem migração).
 *
 * O marcador mora em `metadata` (nível do documento) de propósito:
 * - `layout.artwork.kind` é o discriminador do MOTOR DE RENDERIZAÇÃO
 *   ('imported-psd') e a validação (TS e Rust) o exige com esse valor —
 *   a arte nativa continua sendo um artwork importado renderizável;
 * - `metadata` já é o lar das datas do documento e ambos os validadores
 *   toleram campos adicionais ali (só conferem createdAt/updatedAt).
 *
 * Proveniência × vínculo: na nativa, `artwork.source.fileName` e
 * `artwork.source.sha256` são PRESERVADOS como proveniência (de qual
 * arte ela derivou); `artwork.source.sourcePath` nasce `null` — é ele, e
 * só ele, o vínculo operacional com um PSD.
 */
import type { Cartaz } from './types';

/** Valor do marcador de arte nativa em `metadata.documentKind`. */
export const NATIVE_DOCUMENT_KIND = 'native' as const;

/** O documento é uma arte nativa? (marcador explícito — nunca inferência por arquivo) */
export function isNativeDocument(doc: Cartaz | null | undefined): boolean {
  return Boolean(doc) && doc!.metadata?.documentKind === NATIVE_DOCUMENT_KIND;
}

/** Grava o marcador de arte nativa no documento (usado no nascimento, pelo plano do Incluir Arte). */
export function markDocumentAsNative(doc: Cartaz): void {
  doc.metadata = { ...doc.metadata, documentKind: NATIVE_DOCUMENT_KIND };
}

/**
 * Motivo exibido quando um fluxo de PSD é pedido para uma arte nativa.
 * A exportação de PSD de artes nativas NÃO é implementada nesta etapa —
 * o bloqueio é explícito, nunca um erro genérico nem um arquivo fictício.
 */
export const NATIVE_PSD_EXPORT_REASON =
  'Arte nativa não tem PSD vinculado: a exportação para PSD de artes nativas ainda não está disponível (prevista para uma etapa futura). Nada foi exportado.';

/** Motivo do bloqueio da preparação de textos pelo PSD vinculado (F4) para artes nativas. */
export const NATIVE_EDIT_LINKED_REASON =
  'Arte nativa: esta arte não tem PSD vinculado, então a preparação de textos pelo PSD não se aplica. Edite os textos diretamente no editor.';

/** Motivo registrado no plano de salvamento quando o fluxo de PSD é pedido para uma arte nativa. */
export const NATIVE_SAVE_PSD_REASON =
  'Arte nativa: o salvamento gravou somente o documento .skcartaz — artes nativas não geram arquivo PSD.';
