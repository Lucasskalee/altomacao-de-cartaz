/**
 * N6 — Verificação final da composição.
 *
 * Recebe os blocos compostos e as sinalizações da política de dados (N4)
 * e devolve avisos objetivos: sobreposição, fora da área, abaixo do piso,
 * campo não confirmado exibido (ERRO) e divergência aritmética da faixa.
 * Puro e abstrato: placements são retângulos com papel opcional.
 */
import type { BoxBandArithmetic } from './dataPolicy';

export type VerifyPlacement = {
  id: string;
  role?: string;
  x: number;
  y: number;
  width: number;
  height: number;
};

export type DataFieldFlag = { field: string; displayed: boolean; confirmed: boolean };

export type CompositionDataFlags =
  | DataFieldFlag[]
  | { fields?: DataFieldFlag[]; boxBand?: BoxBandArithmetic };

export type VerifyInput = {
  placements: VerifyPlacement[];
  area: { width: number; height: number };
  /** Pisos por papel (ou por id de bloco). */
  floors?: Readonly<Record<string, number>>;
  dataFlags?: CompositionDataFlags & { boxBand?: BoxBandArithmetic };
};

export type CompositionIssue = {
  kind: 'overlap' | 'outside-area' | 'below-floor' | 'unconfirmed-field-displayed' | 'box-band-divergence';
  severity: 'warning' | 'error';
  blockId?: string;
  otherBlockId?: string;
  field?: string;
  detail: string;
};

export function verifyComposition(input: VerifyInput): CompositionIssue[] {
  const issues: CompositionIssue[] = [];
  const { placements, area } = input;
  const floors = input.floors ?? {};

  for (let i = 0; i < placements.length; i++) {
    const p = placements[i];
    if (p.x < 0 || p.y < 0 || p.x + p.width > area.width || p.y + p.height > area.height) {
      issues.push({ kind: 'outside-area', severity: 'warning', blockId: p.id, detail: `bloco ${p.id} fora da área útil` });
    }
    const floor = (p.role ? floors[p.role] : undefined) ?? floors[p.id];
    if (floor !== undefined && p.height < floor) {
      issues.push({ kind: 'below-floor', severity: 'warning', blockId: p.id, detail: `bloco ${p.id} com altura ${p.height} abaixo do piso ${floor}` });
    }
    for (let j = i + 1; j < placements.length; j++) {
      const q = placements[j];
      const overlapX = Math.min(p.x + p.width, q.x + q.width) - Math.max(p.x, q.x);
      const overlapY = Math.min(p.y + p.height, q.y + q.height) - Math.max(p.y, q.y);
      if (overlapX > 0 && overlapY > 0) {
        issues.push({ kind: 'overlap', severity: 'warning', blockId: p.id, otherBlockId: q.id, detail: `blocos ${p.id} e ${q.id} sobrepostos` });
      }
    }
  }

  const flags = input.dataFlags;
  const fields: DataFieldFlag[] = Array.isArray(flags) ? flags : flags?.fields ?? [];
  const boxBand: BoxBandArithmetic | undefined = (flags as { boxBand?: BoxBandArithmetic } | undefined)?.boxBand;
  for (const f of fields) {
    if (f.displayed && !f.confirmed) {
      issues.push({ kind: 'unconfirmed-field-displayed', severity: 'error', field: f.field, detail: `campo ${f.field} exibido sem confirmação` });
    }
  }
  if (boxBand && !boxBand.ok) {
    issues.push({
      kind: 'box-band-divergence',
      severity: 'error',
      detail: `faixa de caixa diverge: calculado ${boxBand.computedTotalCents} ≠ declarado ${boxBand.declaredTotalCents} (centavos)`,
    });
  }
  return issues;
}
