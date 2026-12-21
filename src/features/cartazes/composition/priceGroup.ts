/**
 * N1 — Grupo de preço (RG01): geometria relativa pura.
 *
 * Dado a altura do inteiro dominante, devolve a geometria relativa de
 * fração, traço, vírgula, slot da unidade e selo, mais o vetor de sombra
 * FIXADO. Larguras são slots abstratos (um slot por dígito, de largura
 * igual à altura do respetivo corpo) — este módulo não conhece glifos,
 * fontes nem modalidades; só números e as razões medidas.
 */
import { SCANTECH_PROFILE_V1 } from './profile';

export const FRACTION_HEIGHT_RATIO = SCANTECH_PROFILE_V1.priceGroup.fractionHeightRatio; // 0,55
export const FRACTION_HEIGHT_BAND = SCANTECH_PROFILE_V1.priceGroup.fractionBand; // [0,50, 0,65]
export const RULE_WIDTH_RATIO = SCANTECH_PROFILE_V1.priceGroup.ruleWidthRatio; // 0,89 × largura da fração
export const RULE_WIDTH_BAND = SCANTECH_PROFILE_V1.priceGroup.ruleBand; // [0,83, 0,95]
export const COMMA_HEIGHT_RATIO = SCANTECH_PROFILE_V1.priceGroup.commaHeightRatio; // 0,20
export const COMMA_HEIGHT_BAND = SCANTECH_PROFILE_V1.priceGroup.commaBand; // [0,18, 0,22]
export const COMMA_DISTORTION = SCANTECH_PROFILE_V1.priceGroup.commaDistortion; // ~1,10
export const UNIT_SLOT_BAND = SCANTECH_PROFILE_V1.priceGroup.unitSlotBand; // [0,15, 0,27] × H
/** Valor adotado dentro da faixa medida: ponto médio do slot da unidade. */
export const UNIT_SLOT_RATIO = (UNIT_SLOT_BAND[0] + UNIT_SLOT_BAND[1]) / 2; // 0,21
export const SEAL_HEIGHT_RATIO = SCANTECH_PROFILE_V1.priceGroup.sealHeightRatio; // 0,36
export const SEAL_ASPECT = SCANTECH_PROFILE_V1.priceGroup.sealAspect; // ~1,35 (largura ÷ altura)
export const WHOLE_HEIGHT_SHARE_BAND = SCANTECH_PROFILE_V1.priceGroup.wholeHeightShareBand; // [0,38, 0,48]
export const WHOLE_FLOOR_PX = SCANTECH_PROFILE_V1.priceGroup.wholeFloorPx; // 480

export const SHADOW_ROLES_WITH = SCANTECH_PROFILE_V1.shadow.rolesWithShadow;
export const SHADOW_ROLES_WITHOUT = SCANTECH_PROFILE_V1.shadow.rolesWithoutShadow;

export type PriceGroupInput = {
  wholeHeight: number;
  wholeDigitCount: number;
  /** Normalmente 2 (centavos). */
  fractionDigitCount?: number;
  unitKind: 'KG' | 'G' | 'ML' | 'L' | 'UN' | string;
  hasSeal: boolean;
};

export type ShadowVector = {
  color: string;
  opacity: number;
  dx: number;
  dy: number;
  blur: number;
};

export type PriceGroupGeometry = {
  whole: { height: number; width: number; digitCount: number };
  fraction: {
    height: number;
    width: number;
    digitCount: number;
    heightRatio: number;
    /** Topo alinhado ao topo do inteiro. */
    topAlignedWith: 'whole';
  };
  rule: {
    width: number;
    widthRatio: number;
    /** Centrado sob a fração. */
    centeredUnder: 'fraction';
  };
  comma: {
    height: number;
    heightRatio: number;
    distortion: number;
    /** Ancorada à esquerda do traço, topo alinhado ao da unidade. */
    anchor: 'left-of-rule';
    topAlignedWith: 'unit';
  };
  unit: { kind: string; slotWidth: number; slotRatio: number };
  seal: { height: number; width: number; heightRatio: number; aspect: number } | null;
  shadow: ShadowVector;
  shadowRoles: readonly string[];
  noShadowRoles: readonly string[];
};

export function composePriceGroup(input: PriceGroupInput): PriceGroupGeometry {
  const H = input.wholeHeight;
  const fractionDigitCount = input.fractionDigitCount ?? 2;
  const fractionHeight = FRACTION_HEIGHT_RATIO * H;
  const fractionWidth = fractionDigitCount * fractionHeight;
  const commaHeight = COMMA_HEIGHT_RATIO * H;
  const sealHeight = SEAL_HEIGHT_RATIO * H;
  const s = SCANTECH_PROFILE_V1.shadow;
  return {
    whole: { height: H, width: input.wholeDigitCount * H, digitCount: input.wholeDigitCount },
    fraction: {
      height: fractionHeight,
      width: fractionWidth,
      digitCount: fractionDigitCount,
      heightRatio: FRACTION_HEIGHT_RATIO,
      topAlignedWith: 'whole',
    },
    rule: { width: RULE_WIDTH_RATIO * fractionWidth, widthRatio: RULE_WIDTH_RATIO, centeredUnder: 'fraction' },
    comma: {
      height: commaHeight,
      heightRatio: COMMA_HEIGHT_RATIO,
      distortion: COMMA_DISTORTION,
      anchor: 'left-of-rule',
      topAlignedWith: 'unit',
    },
    unit: { kind: input.unitKind, slotWidth: UNIT_SLOT_RATIO * H, slotRatio: UNIT_SLOT_RATIO },
    seal: input.hasSeal
      ? { height: sealHeight, width: sealHeight * SEAL_ASPECT, heightRatio: SEAL_HEIGHT_RATIO, aspect: SEAL_ASPECT }
      : null,
    shadow: { color: s.color, opacity: s.opacity, dx: s.dxRatio * H, dy: s.dyRatio * H, blur: s.blurRatio * H },
    shadowRoles: SHADOW_ROLES_WITH,
    noShadowRoles: SHADOW_ROLES_WITHOUT,
  };
}
