import type { CartazProduct, PaperFormat, PosterTemplateModel } from './types';

export const MAX_BOX_PRICE_CENTS = 99_999_999;

export function normalizeBoxQuantity(value: unknown): number {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric) || numeric < 1) return 12;
  return Math.max(1, Math.round(numeric));
}

export function calculateBoxPriceCents(unitPriceCents: number, boxQuantity: unknown): number {
  const safeUnit = Number.isFinite(unitPriceCents) && unitPriceCents >= 0 ? Math.round(unitPriceCents) : 0;
  const qty = normalizeBoxQuantity(boxQuantity);
  return Math.min(MAX_BOX_PRICE_CENTS, Math.max(0, Math.round(safeUnit * qty)));
}

export function isBoxPriceManual(product: Pick<CartazProduct, 'boxPriceManual'>): boolean {
  return product.boxPriceManual === true;
}

/**
 * Resolves the effective box price in cents for preview, print, PNG, and PSD export.
 * - Preserves explicit manual overrides (`boxPriceManual === true`).
 * - Always recalculates when `boxPriceManual === false` or when a different unit price override is projected.
 * - For legacy documents (`boxPriceManual === undefined`), preserves stored `boxPriceCents` until unit price changes.
 */
export function resolveEffectiveBoxPriceCents(
  product: CartazProduct,
  unitPriceCentsOverride?: number
): number | undefined {
  if (!product.hasBoxPrice) return undefined;
  const effectiveUnitCents =
    unitPriceCentsOverride !== undefined && Number.isFinite(unitPriceCentsOverride) && unitPriceCentsOverride >= 0
      ? Math.round(unitPriceCentsOverride)
      : product.priceCents;
  const autoCents = calculateBoxPriceCents(effectiveUnitCents, product.boxQuantity);
  const hasStoredValid =
    typeof product.boxPriceCents === 'number' &&
    Number.isSafeInteger(product.boxPriceCents) &&
    product.boxPriceCents >= 0;

  if (product.boxPriceManual === true && hasStoredValid) {
    return product.boxPriceCents;
  }
  if (product.boxPriceManual === false) {
    return autoCents;
  }
  if (hasStoredValid) {
    const storedMatchesOriginalAuto =
      product.boxPriceCents === calculateBoxPriceCents(product.priceCents, product.boxQuantity);
    if (unitPriceCentsOverride !== undefined && effectiveUnitCents !== product.priceCents && storedMatchesOriginalAuto) {
      return autoCents;
    }
    return product.boxPriceCents;
  }
  return autoCents;
}

/**
 * Updates unit price (`priceCents`) and automatically recalculates `boxPriceCents`
 * when box pricing is active and NOT locked in manual mode.
 */
export function applyUnitPriceToProduct(product: CartazProduct, nextPriceCents: number): CartazProduct {
  const safeUnit = Math.min(MAX_BOX_PRICE_CENTS, Math.max(0, Math.round(nextPriceCents)));
  if (!product.hasBoxPrice) {
    return {
      ...product,
      priceCents: safeUnit,
    };
  }
  if (isBoxPriceManual(product)) {
    return {
      ...product,
      priceCents: safeUnit,
    };
  }
  return {
    ...product,
    priceCents: safeUnit,
    boxPriceCents: calculateBoxPriceCents(safeUnit, product.boxQuantity),
    boxPriceManual: false,
  };
}

/**
 * Updates `boxQuantity` and automatically recalculates `boxPriceCents`
 * when box pricing is active and NOT locked in manual mode.
 */
export function applyBoxQuantityToProduct(product: CartazProduct, nextQuantity: number): CartazProduct {
  const qty = normalizeBoxQuantity(nextQuantity);
  if (!product.hasBoxPrice || isBoxPriceManual(product)) {
    return {
      ...product,
      boxQuantity: qty,
    };
  }
  return {
    ...product,
    boxQuantity: qty,
    boxPriceCents: calculateBoxPriceCents(product.priceCents, qty),
    boxPriceManual: false,
  };
}

/**
 * Applies an explicit user-edited box price. Marks `boxPriceManual: true` when it differs
 * from the automatic product (`priceCents * boxQuantity`), or returns to automatic (`false`) when equal.
 */
export function applyManualBoxPriceToProduct(
  product: CartazProduct,
  nextBoxPriceCents: number,
  unitPriceCentsOverride?: number
): CartazProduct {
  const safeBox = Math.min(MAX_BOX_PRICE_CENTS, Math.max(0, Math.round(nextBoxPriceCents)));
  const unitCents = unitPriceCentsOverride ?? product.priceCents;
  const autoCents = calculateBoxPriceCents(unitCents, product.boxQuantity);
  return {
    ...product,
    boxPriceCents: safeBox,
    boxPriceManual: safeBox !== autoCents,
  };
}

/**
 * Explicitly recalculates `boxPriceCents = unitPriceCents * boxQuantity` and clears manual lock.
 */
export function recalculateBoxPriceForProduct(
  product: CartazProduct,
  unitPriceCentsOverride?: number
): CartazProduct {
  const unitCents = unitPriceCentsOverride ?? product.priceCents;
  const qty = normalizeBoxQuantity(product.boxQuantity);
  return {
    ...product,
    boxQuantity: qty,
    boxPriceCents: calculateBoxPriceCents(unitCents, qty),
    boxPriceManual: false,
  };
}

/**
 * Toggles `hasBoxPrice` while ensuring quantity/unit defaults and initial auto calculation
 * without discarding an explicit manual price if already set.
 */
export function applyToggleBoxPriceToProduct(
  product: CartazProduct,
  enabled: boolean,
  unitPriceCentsOverride?: number
): CartazProduct {
  if (!enabled) {
    return {
      ...product,
      hasBoxPrice: false,
    };
  }
  const qty = normalizeBoxQuantity(product.boxQuantity);
  const unitCents = unitPriceCentsOverride ?? product.priceCents;
  const preserveManual =
    isBoxPriceManual(product) &&
    typeof product.boxPriceCents === 'number' &&
    Number.isSafeInteger(product.boxPriceCents) &&
    product.boxPriceCents >= 0;

  return {
    ...product,
    hasBoxPrice: true,
    boxQuantity: qty,
    boxUnitLabel: product.boxUnitLabel || 'UND.',
    boxPriceCents: preserveManual ? product.boxPriceCents : calculateBoxPriceCents(unitCents, qty),
    boxPriceManual: preserveManual ? true : false,
  };
}

/**
 * O que o toggle "Ativar Caixa Fechada" faz com o MODELO do documento:
 * - ligar a caixa num modelo que não a comporta (Oferta) troca o
 *   documento para o modelo Caixa;
 * - desligar a caixa no modelo Caixa devolve o documento para Oferta;
 * - nos modelos que comportam a faixa dentro do próprio layout (Caixa,
 *   Destaque e — desde a integração de 2026-12-22 — Scantech), o toggle
 *   NÃO troca o modelo: a faixa liga/desliga dentro do modelo atual.
 * Função pura para a UI (App) e os testes decidirem igual.
 */
export type BoxToggleModelAction = 'switch-to-caixa' | 'switch-to-oferta' | 'stay';

export function boxToggleModelAction(
  currentModel: PosterTemplateModel,
  enabled: boolean
): BoxToggleModelAction {
  if (enabled) {
    return currentModel === 'caixa' || currentModel === 'destaque' || currentModel === 'scantech'
      ? 'stay'
      : 'switch-to-caixa';
  }
  return currentModel === 'caixa' ? 'switch-to-oferta' : 'stay';
}

/**
 * Regra de formato do modo caixa (Lucas, 2026-12-17): a faixa de caixa só
 * sai nos formatos maiores. No A6 ela NUNCA é mostrada — prévia, impressão,
 * PNG e exportação PSD — mesmo que o cartaz tenha os dados de caixa
 * gravados. Os dados ficam preservados no documento: ao passar o mesmo
 * cartaz para A5 ou A4, a faixa volta a sair normalmente.
 */
export function isBoxPriceSuppressedForPaper(
  paper: PaperFormat | string | undefined | null
): boolean {
  return paper === 'A6';
}

export function effectiveHasBoxPrice(
  product: Pick<CartazProduct, 'hasBoxPrice'>,
  paper: PaperFormat | string | undefined | null
): boolean {
  return Boolean(product.hasBoxPrice) && !isBoxPriceSuppressedForPaper(paper);
}

/** Verdadeiro quando o documento TEM dados de caixa mas o formato suprime a faixa (A6). */
export function isBoxPriceSuppressedForDocument(
  product: Pick<CartazProduct, 'hasBoxPrice'>,
  paper: PaperFormat | string | undefined | null
): boolean {
  return Boolean(product.hasBoxPrice) && isBoxPriceSuppressedForPaper(paper);
}

/**
 * Visão do produto com o modo caixa efetivo para o formato dado: devolve o
 * próprio produto quando nada muda e uma cópia com `hasBoxPrice: false`
 * quando o formato suprime a faixa. Usar esta visão em TODA saída (prévia,
 * impressão, PNG e payloads de exportação PSD) para a regra valer igual em
 * todos os caminhos, sem tocar nos dados salvos do documento.
 */
export function productWithEffectiveBoxPrice<T extends CartazProduct>(
  product: T,
  paper: PaperFormat | string | undefined | null
): T {
  if (effectiveHasBoxPrice(product, paper) === Boolean(product.hasBoxPrice)) return product;
  return { ...product, hasBoxPrice: false };
}
