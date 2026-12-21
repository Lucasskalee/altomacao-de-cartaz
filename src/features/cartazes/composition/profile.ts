/**
 * Perfil de composição (núcleo compartilhado, puro — só dados, sem lógica).
 *
 * Um perfil declara os parâmetros numéricos medidos de uma modalidade:
 * razões do grupo de preço, pisos de legibilidade, alvo de hierarquia por
 * tinta e o vetor de sombra fixado. O perfil é DADO: quem consome são as
 * funções puras de priceGroup/hierarchy/organizer/verification.
 */

export type ShadowSpec = {
  color: string;
  /** Opacidade 0–1 (1 = preto 100%). */
  opacity: number;
  /** Deslocamento horizontal como fração da altura do inteiro principal. */
  dxRatio: number;
  dyRatio: number;
  blurRatio: number;
  /** Papéis que recebem a sombra (vetor único). */
  rolesWithShadow: readonly string[];
  /** Papéis que NUNCA recebem sombra. */
  rolesWithoutShadow: readonly string[];
};

export type CompositionProfile = {
  id: string;
  version: number;
  hierarchy: {
    /** Alvo da razão área-de-tinta tipo ÷ marca. */
    target: number;
    /** Faixa aceitável [min, max]: dentro dela, preserva (fator 1). */
    band: readonly [number, number];
  };
  /** Pisos de legibilidade por papel, alturas em px. */
  floors: Readonly<Record<string, number>>;
  priceGroup: {
    fractionHeightRatio: number;
    fractionBand: readonly [number, number];
    ruleWidthRatio: number;
    ruleBand: readonly [number, number];
    commaHeightRatio: number;
    commaBand: readonly [number, number];
    commaDistortion: number;
    /** Faixa do slot da unidade, como fração da altura do inteiro. */
    unitSlotBand: readonly [number, number];
    sealHeightRatio: number;
    sealAspect: number;
    /** Faixa da fração da altura útil ocupada pelo inteiro, conforme dígitos. */
    wholeHeightShareBand: readonly [number, number];
    wholeFloorPx: number;
  };
  /** Piso de distorção horizontal da descrição na cascata de organização. */
  descriptionMinDistortion: number;
  shadow: ShadowSpec;
};

/** Sombra FIXADA do piloto Scantech (não é parâmetro aberto). */
export const SCANTECH_SHADOW: ShadowSpec = {
  color: '#000000',
  opacity: 1,
  dxRatio: 0.027,
  dyRatio: 0.029,
  blurRatio: 0.005,
  rolesWithShadow: ['whole', 'fraction', 'comma', 'rule'],
  rolesWithoutShadow: ['unit', 'seal'],
};

/** Perfil Scantech v1 — parâmetros medidos dos comparativos aprovados. */
export const SCANTECH_PROFILE_V1: CompositionProfile = {
  id: 'scantech',
  version: 1,
  hierarchy: { target: 1.45, band: [1.3, 2.1] },
  floors: { type: 96, brand: 64, description: 44, whole: 480 },
  priceGroup: {
    fractionHeightRatio: 0.55,
    fractionBand: [0.5, 0.65],
    ruleWidthRatio: 0.89,
    ruleBand: [0.83, 0.95],
    commaHeightRatio: 0.2,
    commaBand: [0.18, 0.22],
    commaDistortion: 1.1,
    unitSlotBand: [0.15, 0.27],
    sealHeightRatio: 0.36,
    sealAspect: 1.35,
    wholeHeightShareBand: [0.38, 0.48],
    wholeFloorPx: 480,
  },
  descriptionMinDistortion: 0.65,
  shadow: SCANTECH_SHADOW,
};
