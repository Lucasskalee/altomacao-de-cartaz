/**
 * N2 — Hierarquia por tinta: razão área-de-tinta tipo ÷ marca.
 *
 * Dentro da faixa, PRESERVA (fator 1). Fora da faixa, a correção é só
 * escala uniforme da marca (nunca fonte/forma). Como a área de tinta
 * escala com o QUADRADO da escala linear, escalar a marca pelo fator
 * linear f muda a razão para razão ÷ f². Para atingir o alvo:
 *   f = sqrt(razão atual ÷ alvo)
 * (Nota: a fórmula escrita no brief, sqrt(alvo ÷ razão), é o inverso
 * disto e levaria a razão para razão² ÷ alvo, afastando-a do alvo;
 * implementa-se a forma que de facto atinge o alvo — ver ETAPA-2.md.)
 */

export type HierarchyInput = {
  typeInkArea: number;
  brandInkArea: number;
  target: number;
  band: readonly [number, number] | [number, number];
};

export type HierarchyResolution = {
  factor: number;
  resultingRatio: number;
  inBand: boolean;
  action: 'preserve' | 'scale-brand';
};

export function resolveHierarchyScale(input: HierarchyInput): HierarchyResolution {
  const { typeInkArea, brandInkArea, target, band } = input;
  if (!(brandInkArea > 0) || !(typeInkArea > 0) || !(target > 0)) {
    // Sem tinta mensurável não há correção segura: preserva e sinaliza
    // via inBand=false com a razão bruta (0 quando nem ela existe).
    const ratio = brandInkArea > 0 ? typeInkArea / brandInkArea : 0;
    return { factor: 1, resultingRatio: ratio, inBand: false, action: 'preserve' };
  }
  const ratio = typeInkArea / brandInkArea;
  const [min, max] = band;
  if (ratio >= min && ratio <= max) {
    return { factor: 1, resultingRatio: ratio, inBand: true, action: 'preserve' };
  }
  const factor = Math.sqrt(ratio / target);
  return { factor, resultingRatio: ratio / (factor * factor), inBand: false, action: 'scale-brand' };
}
