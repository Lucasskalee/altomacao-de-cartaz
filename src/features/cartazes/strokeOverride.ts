import type { ImportedPricePart } from './types';

/**
 * Override de traçado (stroke) das partes de texto do modelo, definido
 * dentro do app — Etapa 1 do caso "texto muito em negrito" (2026-12-30).
 *
 * Motivação medida: em artes importadas, o traçado do PSD (ex.: 5 px no
 * título MAÇÃ) responde por ~22% da tinta do título; sem depender do
 * Photoshop, o ajuste mora no documento (.skcartaz), no campo
 * `strokeSizeOverride` da parte:
 * - ausente  → traçado original do PSD (comportamento histórico);
 * - 0        → sem traçado;
 * - N > 0    → traçado com N px, mantendo a cor original.
 *
 * O override só MODULA um traçado existente: parte sem `stroke` continua
 * sem traçado. Partes de preço (priceParts) não passam por aqui.
 */

type Stroke = { size: number; color: string };

function isValidOverride(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/** Traçado que o render deve usar para a parte, já com o override aplicado. */
export function effectivePartStroke(part: ImportedPricePart): Stroke | undefined {
  if (!part.stroke) return undefined;
  if (!isValidOverride(part.strokeSizeOverride)) return part.stroke;
  if (part.strokeSizeOverride === 0) return undefined;
  return { size: part.strokeSizeOverride, color: part.stroke.color };
}

/**
 * Devolve as partes com o traçado efetivo já resolvido no campo `stroke`.
 * Sem nenhum override presente, devolve o MESMO array (zero mudança de
 * comportamento para documentos antigos).
 */
export function withEffectiveStrokes(parts: ImportedPricePart[]): ImportedPricePart[] {
  if (!parts.some(part => part.strokeSizeOverride !== undefined)) return parts;
  return parts.map(part =>
    part.strokeSizeOverride === undefined ? part : { ...part, stroke: effectivePartStroke(part) },
  );
}

/**
 * Define (ou remove, com `null`) o override de traçado de uma parte, sem
 * mutar a original. Lança erro para valores inválidos — a interface só
 * deve oferecer tamanhos finitos >= 0.
 */
export function setPartStrokeSizeOverride(
  part: ImportedPricePart,
  size: number | null,
): ImportedPricePart {
  if (size === null) {
    if (part.strokeSizeOverride === undefined) return part;
    const next = { ...part };
    delete next.strokeSizeOverride;
    return next;
  }
  if (!isValidOverride(size)) {
    throw new Error(`strokeSizeOverride inválido: ${String(size)}`);
  }
  return { ...part, strokeSizeOverride: size };
}
