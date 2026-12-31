import type { ImportedArtwork, ImportedBoxRole, ImportedPricePart, ImportedRole, PartAdjustment } from '../../features/cartazes/types';
import { computeTextLayoutAdjustment, type TextLayoutAdjustment } from '../../features/psd/textAdjustment';
import { withEffectiveStrokes } from '../../features/cartazes/strokeOverride';
import type { PreparedPosterRenderPlan } from './posterRenderPlan';
import {
  BOX_DECIMAL_BASELINE_OFFSET,
  BOX_DECIMAL_CENTER_FROM_RULE_LEFT,
  BOX_DECIMAL_TEMPLATE_HSCALE,
  BOX_LABEL_BASELINE_OFFSET,
  BOX_LABEL_TEMPLATE_HSCALE,
  BOX_QUANTITY_BASELINE_OFFSET,
  BOX_QUANTITY_TEMPLATE_HSCALE,
  boxDividerYForPosterModel,
  boxWholeHorizontalCompression,
  computeBoxWholeFit,
  computeCaixaGroupLayout,
  computeDestaqueGroupLayout,
  computeScantechCaixaGroupLayout,
  computeHorizontalScale,
  computeInjectedBoxDecimalFontPx,
  computeInjectedBoxLabelFontPx,
  computeInjectedBoxQuantityFontPx,
  computeInjectedBoxWholeFontPx,
  computePriceGroupExpansion,
  computeSafePriceFactor,
  computeUpperObstacleBottom,
  computeWholePriceLimits,
  computeWholeWidthFit,
  expandBoxAroundPivotX,
  MIN_SAFE_HORIZONTAL_SCALE,
  transformDistortion,
  type PriceExpansionObstacle,
  type PriceExpansionPartInput,
  type PriceExpansionPlan,
  type PriceGroupExpansion,
} from '../../features/scantech/priceLayout';

// Piso único de compressão horizontal — definido em priceLayout.ts e usado
// também pela exportação PSD (directExport). Não duplicar o valor aqui.
export { MIN_SAFE_HORIZONTAL_SCALE };

export function resolveFontFamily(psdFont?: string, fallback = 'sans-serif'): string {
  if (!psdFont) return fallback;
  const clean = psdFont.trim();
  if (/zullia/i.test(clean)) return `'Zullia', sans-serif`;
  if (/brush\s*hand/i.test(clean) || /brushhand/i.test(clean)) {
    return `'Brush Hand New', BrushHandNew, cursive, sans-serif`;
  }
  if (/ariblk|arial[\s-_]*black/i.test(clean)) {
    return `'Arial Black', ArialMT, Arial, sans-serif`;
  }
  if (/arialbd|arial[\s-_]*bold/i.test(clean)) {
    return `'Arial', ArialMT, sans-serif`;
  }
  if (/arial/i.test(clean)) {
    return `ArialMT, Arial, sans-serif`;
  }
  return `'${clean}', ${fallback}`;
}

export function resolveFontWeight(psdFont?: string, defaultWeight = '400'): string {
  if (!psdFont) return defaultWeight;
  const clean = psdFont.trim();
  if (/black|ariblk|heavy|ultra/i.test(clean)) return '900';
  if (/extrabold|extra[\s-_]*bold/i.test(clean)) return '800';
  if (/bold|arialbd/i.test(clean)) return '700';
  if (/semibold|demibold|medium/i.test(clean)) return '600';
  if (/brush|zullia|regular|normal|arialmt|^arial$/i.test(clean)) return '400';
  return defaultWeight;
}

/**
 * Normaliza matrizes de texto de data/validade com esticamento horizontal excessivo
 * (ex.: modelo_vencimento.psd traz "28/10" com scaleX/scaleY = 1.60x enquanto "VENCIMENTO"
 * vizinho usa 0.95x), preservando a âncora esquerda para manter o espaçamento natural.
 */
export function normalizeValidityTransform(
  transform: [number, number, number, number, number, number],
  bounds?: { left: number; top: number; right: number; bottom: number },
  referenceTransform?: [number, number, number, number, number, number]
): [number, number, number, number, number, number] {
  const [a, bm, c, d, e, f] = transform;
  const scaleX = Math.hypot(a, bm);
  const scaleY = Math.hypot(c, d);
  if (scaleY <= 0.01 || scaleX <= 0.01) return [...transform];

  const ratio = scaleX / scaleY;
  if (ratio <= 1.12) return [...transform];

  let targetRatio = 0.96;
  if (referenceTransform) {
    const refScaleX = Math.hypot(referenceTransform[0], referenceTransform[1]);
    const refScaleY = Math.hypot(referenceTransform[2], referenceTransform[3]);
    if (refScaleY > 0.01 && refScaleX > 0.01) {
      const refRatio = refScaleX / refScaleY;
      if (refRatio >= 0.65 && refRatio <= 1.1) {
        targetRatio = refRatio;
      }
    }
  }

  const targetScaleX = scaleY * targetRatio;
  const factor = targetScaleX / scaleX;
  const na = a * factor;
  const nbm = bm * factor;

  let ne = e;
  if (bounds && bounds.right > bounds.left) {
    const origWidth = bounds.right - bounds.left;
    const origCenter = (bounds.left + bounds.right) / 2;
    const newCenter = bounds.left + (origWidth * factor) / 2;
    ne = e + (newCenter - origCenter);
  }

  return [na, nbm, c, d, ne, f];
}

function renderTransformedGlyphs(
  context: CanvasRenderingContext2D,
  text: string,
  transform: [number, number, number, number, number, number],
  fontStr: string,
  fillColor: string,
  stroke?: { size: number; color: string },
  shadow?: { dx: number; dy: number; blur: number; color: string }
) {
  const [a, bm, c, d, tx, ty] = transform;
  const scaleY = Math.hypot(c, d);
  const localLineWidth = ((stroke?.size ?? 0) / Math.max(1, scaleY)) * 2;

  // Pass 1: Sombra projetada fiel ao Photoshop (renderizada como silhueta sólida deslocada no canvas)
  if (shadow && (shadow.dx !== 0 || shadow.dy !== 0 || shadow.blur > 0)) {
    context.save();
    context.transform(a, bm, c, d, tx + shadow.dx, ty + shadow.dy);
    context.font = fontStr;
    context.textAlign = 'center';
    context.textBaseline = 'alphabetic';

    if (shadow.blur > 0) {
      context.shadowOffsetX = 0;
      context.shadowOffsetY = 0;
      context.shadowBlur = shadow.blur;
      context.shadowColor = shadow.color || '#000000';
    }

    if (stroke && stroke.size > 0) {
      context.save();
      context.lineWidth = localLineWidth;
      context.strokeStyle = shadow.color || '#000000';
      context.strokeText(text, 0, 0);
      context.restore();
    }

    context.fillStyle = shadow.color || '#000000';
    context.fillText(text, 0, 0);
    context.restore();
  }

  // Pass 2: Texto frontal com miolo e contorno nítidos
  context.save();
  context.transform(a, bm, c, d, tx, ty);
  context.font = fontStr;
  context.textAlign = 'center';
  context.textBaseline = 'alphabetic';

  if (stroke && stroke.size > 0) {
    context.save();
    context.lineWidth = localLineWidth;
    context.strokeStyle = stroke.color || '#000000';
    context.strokeText(text, 0, 0);
    context.restore();
  }

  context.fillStyle = fillColor;
  context.fillText(text, 0, 0);
  context.restore();
}

const sanitizePrice = (value: string) => {
  const normalized = value.replace(/[^\d,.]/g, '').replace('.', ',');
  const [whole = '0', fraction = ''] = normalized.split(',');
  return { whole: whole || '0', fraction: (fraction + '00').slice(0, 2) };
};

const MAX_IMAGE_CACHE_ENTRIES = 40;
const imageCache = new Map<string, Promise<HTMLImageElement>>();
let fontsPreloadPromise: Promise<unknown> | null = null;

export function clearArtworkImageCache(): void {
  imageCache.clear();
}

function loadImage(source: string) {
  let pending = imageCache.get(source);
  if (pending) {
    // Refresh LRU recency
    imageCache.delete(source);
    imageCache.set(source, pending);
    return pending;
  }
  if (imageCache.size >= MAX_IMAGE_CACHE_ENTRIES) {
    const oldestKey = imageCache.keys().next().value;
    if (oldestKey !== undefined) imageCache.delete(oldestKey);
  }
  pending = new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => {
      imageCache.delete(source);
      reject(new Error('Recurso visual incorporado inválido.'));
    };
    image.src = source;
  });
  imageCache.set(source, pending);
  return pending;
}

function ensurePosterFontsLoaded(scale: number): Promise<unknown> {
  if (typeof document === 'undefined' || !('fonts' in document)) {
    return Promise.resolve();
  }
  if (!fontsPreloadPromise) {
    fontsPreloadPromise = Promise.all([
      document.fonts.load(`400 ${Math.max(12, Math.round(500 * scale))}px Zullia`).catch(() => []),
      document.fonts.load(`700 ${Math.max(12, Math.round(500 * scale))}px Zullia`).catch(() => []),
      document.fonts.load(`400 ${Math.max(12, Math.round(200 * scale))}px "Brush Hand New"`).catch(() => []),
      document.fonts.load(`400 ${Math.max(12, Math.round(200 * scale))}px BrushHandNew`).catch(() => []),
      document.fonts.load(`400 ${Math.max(12, Math.round(100 * scale))}px Arial`).catch(() => []),
      document.fonts.load(`400 ${Math.max(12, Math.round(100 * scale))}px ArialMT`).catch(() => []),
      document.fonts.load(`700 ${Math.max(12, Math.round(100 * scale))}px Arial`).catch(() => []),
      document.fonts.load(`700 ${Math.max(12, Math.round(100 * scale))}px ArialMT`).catch(() => []),
      document.fonts.load(`900 ${Math.max(12, Math.round(100 * scale))}px Impact`).catch(() => []),
    ]);
  }
  return fontsPreloadPromise;
}

export const VALIDITY_TEXT_CLASS = 'sk-validity-text';
export const VALIDITY_CANVAS_FONT_FAMILY = 'Arial, sans-serif';
export const VALIDITY_CANVAS_FONT_WEIGHT = '700';

/**
 * Resolve a tipografia efetiva (família e peso) para textos de validade/vencimento no Canvas 2D,
 * respeitando diretamente a classe CSS `.sk-validity-text` aplicada no elemento `<canvas>`
 * (font-family: Arial, sans-serif; font-weight: 700;) na prévia, impressão e exportação PNG.
 */
export function resolveValidityCanvasTypography(
  canvas?: HTMLCanvasElement | null,
  partFontFamily?: string,
  fauxBold?: boolean
): { fontFamily: string; fontWeight: string } {
  const isArialOrDefault = !partFontFamily || /arial/i.test(partFontFamily);
  if (!isArialOrDefault) {
    return {
      fontFamily: resolveFontFamily(partFontFamily, VALIDITY_CANVAS_FONT_FAMILY),
      fontWeight: fauxBold ? VALIDITY_CANVAS_FONT_WEIGHT : resolveFontWeight(partFontFamily, VALIDITY_CANVAS_FONT_WEIGHT),
    };
  }

  let fontFamily = VALIDITY_CANVAS_FONT_FAMILY;
  let fontWeight = VALIDITY_CANVAS_FONT_WEIGHT;

  if (
    canvas &&
    typeof window !== 'undefined' &&
    typeof window.getComputedStyle === 'function' &&
    canvas.classList?.contains(VALIDITY_TEXT_CLASS)
  ) {
    try {
      const computed = window.getComputedStyle(canvas);
      if (computed?.fontFamily && /arial/i.test(computed.fontFamily)) {
        fontFamily = computed.fontFamily;
      }
      const parsedWeight = parseInt(computed?.fontWeight || '', 10);
      if (Number.isFinite(parsedWeight) && parsedWeight >= 700) {
        fontWeight = String(parsedWeight);
      }
    } catch {
      // Fallback seguro para Arial Bold 700 em ambientes sem DOM completo
    }
  }

  return { fontFamily, fontWeight };
}

export const PART_ROLE_LABELS: Record<ImportedRole, string> = {
  whole: 'Reais (Inteiro)',
  fraction: 'Centavos',
  decimal: 'Vírgula',
  fractionRule: 'Traço',
  validity: 'Validade',
  category: 'Categoria',
  title: 'Nome Principal',
  complement: 'Complemento',
  packaging: 'Unidade / Peso',
  boxDivider: 'Caixa · Linha Divisória',
  boxLabel: 'Caixa · Rótulo (CAIXA/FARDO)',
  boxQuantity: 'Caixa · Quantidade',
  boxWhole: 'Caixa · Reais (Inteiro)',
  boxFraction: 'Caixa · Centavos',
  boxFractionRule: 'Caixa · Traço',
  boxDecimal: 'Caixa · Vírgula',
  extraText: 'Texto Extra',
  extraShape: 'Forma / Linha',
  extraGraphic: 'Imagem / Selo',
};

export function getPartDisplayLabel(part: ImportedPricePart): string {
  if (part.role === 'extraText' && part.customText !== undefined) {
    const clean = part.customText.replace(/\s+/g, ' ').trim();
    if (clean) {
      const short = clean.length > 26 ? `${clean.slice(0, 25)}…` : clean;
      return `Texto · ${short}`;
    }
  }
  return part.label?.trim() || PART_ROLE_LABELS[part.role] || part.role;
}

export const VIRTUAL_BOX_LAYER_IDS: Record<ImportedBoxRole, string> = {
  boxDivider: '__virtual_box_divider__',
  boxLabel: '__virtual_box_label__',
  boxQuantity: '__virtual_box_qty__',
  boxWhole: '__virtual_box_whole__',
  boxFraction: '__virtual_box_fraction__',
  boxFractionRule: '__virtual_box_rule__',
  boxDecimal: '__virtual_box_decimal__',
};

export const VIRTUAL_PRODUCT_IMAGE_LAYER_ID = '__virtual_product_image__';
export const VIRTUAL_DESTAQUE_DIVIDER_PREFIX = '__virtual_destaque_divider__';
export const VIRTUAL_DESTAQUE_DIVIDER_BAKED_ID = `${VIRTUAL_DESTAQUE_DIVIDER_PREFIX}:baked`;

export function isVirtualBoxLayerId(layerId?: string | null): boolean {
  return Boolean(layerId && layerId.startsWith('__virtual_box_'));
}

export function isVirtualProductImageLayerId(layerId?: string | null): boolean {
  return layerId === VIRTUAL_PRODUCT_IMAGE_LAYER_ID;
}

export function isVirtualDestaqueDividerLayerId(layerId?: string | null): boolean {
  return Boolean(layerId && layerId.startsWith(VIRTUAL_DESTAQUE_DIVIDER_PREFIX));
}

export function isVirtualLayerId(layerId?: string | null): boolean {
  return (
    isVirtualBoxLayerId(layerId) ||
    isVirtualProductImageLayerId(layerId) ||
    isVirtualDestaqueDividerLayerId(layerId)
  );
}

export function getPartKey(part: Pick<ImportedPricePart, 'role' | 'layerId'>): string {
  return `${part.role}:${part.layerId}`;
}

export type ClampedPartAdjustment = {
  dx: number;
  dy: number;
  scale: number;
  scaleX?: number;
  scaleY?: number;
  rotation?: number;
};

export function normalizeRotationDeg(raw?: number | null): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0;
  let deg = ((raw % 360) + 360) % 360;
  if (deg > 180) deg -= 360;
  const rounded = Math.round(deg * 10) / 10;
  return Object.is(rounded, -0) || Math.abs(rounded) < 0.05 ? 0 : rounded;
}

export function snapRotationAngle(
  rawDeg: number,
  options?: { snap15?: boolean; disableMagnetic?: boolean }
): { angle: number; snappedToCardinal: boolean } {
  const normalized = normalizeRotationDeg(rawDeg);
  if (options?.snap15) {
    const snapped = normalizeRotationDeg(Math.round(normalized / 15) * 15);
    return { angle: snapped, snappedToCardinal: snapped % 90 === 0 };
  }
  if (!options?.disableMagnetic) {
    for (const cardinal of [0, 90, -90, 180, -180]) {
      const diff = Math.abs(normalizeRotationDeg(normalized - cardinal));
      if (diff <= 2.5) {
        const finalCardinal = cardinal === -180 ? 180 : cardinal;
        return { angle: finalCardinal, snappedToCardinal: true };
      }
    }
  }
  return { angle: normalized, snappedToCardinal: false };
}

export function clampPartAdjustment(adj?: PartAdjustment | null): ClampedPartAdjustment {
  const dx = Math.max(-600, Math.min(600, Math.round(adj?.dx ?? 0)));
  const dy = Math.max(-800, Math.min(800, Math.round(adj?.dy ?? 0)));
  const rawScale = typeof adj?.scale === 'number' && Number.isFinite(adj.scale) ? adj.scale : 1;
  const scale = Number(Math.max(0.4, Math.min(2.5, rawScale)).toFixed(2));
  const rawScaleX = typeof adj?.scaleX === 'number' && Number.isFinite(adj.scaleX) ? adj.scaleX : 1;
  const rawScaleY = typeof adj?.scaleY === 'number' && Number.isFinite(adj.scaleY) ? adj.scaleY : 1;
  const scaleX = Number(Math.max(0.3, Math.min(2.5, rawScaleX)).toFixed(2));
  const scaleY = Number(Math.max(0.3, Math.min(2.5, rawScaleY)).toFixed(2));
  const rotation = normalizeRotationDeg(adj?.rotation);
  return {
    dx,
    dy,
    scale,
    ...(scaleX !== 1 ? { scaleX } : {}),
    ...(scaleY !== 1 ? { scaleY } : {}),
    ...(rotation !== 0 ? { rotation } : {}),
  };
}

export function getEffectivePartScales(adj?: PartAdjustment | null): { sx: number; sy: number } {
  const c = clampPartAdjustment(adj);
  const sx = Number(Math.max(0.25, Math.min(3.0, c.scale * (c.scaleX ?? 1))).toFixed(3));
  const sy = Number(Math.max(0.25, Math.min(3.0, c.scale * (c.scaleY ?? 1))).toFixed(3));
  return { sx, sy };
}

export type EditablePartsBoxContext = {
  hasBoxPrice?: boolean;
  boxPrice?: string;
  boxQuantity?: number;
  boxUnitLabel?: string;
  boxPackageType?: 'caixa' | 'fardo';
  boxPackageLabel?: string;
  productImage?: {
    dataUrl: string;
    fileName?: string;
    bounds?: { left: number; top: number; right: number; bottom: number };
  };
};

export const BOX_ROLE_SET: ReadonlySet<ImportedRole> = new Set<ImportedRole>([
  'boxDivider',
  'boxLabel',
  'boxQuantity',
  'boxWhole',
  'boxFraction',
  'boxFractionRule',
  'boxDecimal',
]);

export const BOX_PRICE_GROUP_ROLES: ReadonlySet<ImportedRole> = new Set<ImportedRole>([
  'boxWhole',
  'boxFraction',
  'boxFractionRule',
  'boxDecimal',
]);

export function isBoxRole(role: ImportedRole): boolean {
  return BOX_ROLE_SET.has(role);
}

export function isBoxPriceGroupRole(role: ImportedRole): boolean {
  return BOX_PRICE_GROUP_ROLES.has(role);
}

export function hasNativeBoxParts(artwork?: ImportedArtwork | null): boolean {
  return Boolean(artwork?.boxParts?.some(p => !isVirtualBoxLayerId(p.layerId)));
}

let cachedMeasureCtx: CanvasRenderingContext2D | null | undefined;
function getBoxMeasureContext(provided?: CanvasRenderingContext2D | null): CanvasRenderingContext2D | null {
  if (provided && typeof provided.measureText === 'function') return provided;
  if (cachedMeasureCtx !== undefined) return cachedMeasureCtx;
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    try {
      const c = document.createElement('canvas');
      const ctx = c.getContext?.('2d') ?? null;
      cachedMeasureCtx = ctx && typeof ctx.measureText === 'function' ? ctx : null;
      return cachedMeasureCtx;
    } catch {
      cachedMeasureCtx = null;
      return null;
    }
  }
  cachedMeasureCtx = null;
  return null;
}

function measureBoxTextWidth(
  text: string,
  fontStr: string,
  fontSize: number,
  charWidthRatio: number,
  providedCtx?: CanvasRenderingContext2D | null
): number {
  const ctx = getBoxMeasureContext(providedCtx);
  if (ctx) {
    try {
      ctx.save?.();
      ctx.font = fontStr;
      const w = ctx.measureText(text).width;
      ctx.restore?.();
      if (Number.isFinite(w) && w > 0) return w;
    } catch {
      // fallback abaixo
    }
  }
  return Math.max(fontSize * 0.5, text.length * fontSize * charWidthRatio);
}

export function buildDynamicBoxParts(
  artwork: ImportedArtwork,
  boxContext?: EditablePartsBoxContext,
  measureCtx?: CanvasRenderingContext2D | null
): ImportedPricePart[] {
  const canvasW = artwork.canvas.width;
  const canvasH = artwork.canvas.height;
  const { whole, fraction } = sanitizePrice(boxContext?.boxPrice || '0,00');
  const boxQty = boxContext?.boxQuantity ?? 12;
  const boxUnit = (boxContext?.boxUnitLabel ?? 'UND.').toUpperCase();
  const isFardo = boxContext?.boxPackageType === 'fardo' || /fardo/i.test(boxContext?.boxPackageLabel ?? '');
  const pkgLabel = boxContext?.boxPackageLabel?.trim() || (isFardo ? 'FARDO COM' : 'CAIXA COM');
  const qtyText = `${boxQty} ${boxUnit}`;

  // Divisória: nos modelos comuns, 0,821H; no Scantech, a geometria G2
  // (faixa empilhada acima da validade — priceLayout.boxDividerYForPosterModel).
  const lineY = boxDividerYForPosterModel(artwork.posterModel, canvasH);
  const lineLeft = Math.round(canvasW * 0.065);
  const lineRight = Math.round(canvasW * 0.903);
  const barThickness = Math.max(8, Math.round(canvasH * 0.010));

  // Rótulo e quantidade calibrados pelas proporções do template oficial
  // (priceLayout): fonte pelo sy do template e largura pelo avanço
  // medido × razão sx/sy — a síntese antiga era isotrópica e deixava o
  // rótulo esticado (colidindo com o preço) e a quantidade achatada.
  const labelFontSize = computeInjectedBoxLabelFontPx(canvasW, canvasH);
  const labelX = lineLeft + Math.round(canvasW * 0.038);
  const labelBaselineY = lineY + Math.round(canvasH * BOX_LABEL_BASELINE_OFFSET);
  const labelFontStr = `700 ${labelFontSize}px ArialMT, Arial, sans-serif`;
  const labelW = measureBoxTextWidth(pkgLabel, labelFontStr, labelFontSize, 0.58, measureCtx) * BOX_LABEL_TEMPLATE_HSCALE;

  const qtyFontSize = computeInjectedBoxQuantityFontPx(canvasW, canvasH);
  const qtyBaselineY = lineY + Math.round(canvasH * BOX_QUANTITY_BASELINE_OFFSET);
  const qtyFontStr = `900 ${qtyFontSize}px Impact, "Arial Black", sans-serif`;
  const qtyW = measureBoxTextWidth(qtyText, qtyFontStr, qtyFontSize, 0.46, measureCtx) * BOX_QUANTITY_TEMPLATE_HSCALE;

  const wholeFontSize = computeInjectedBoxWholeFontPx(canvasW, canvasH);
  const priceStartX = Math.round(canvasW * 0.44);
  const wholeBaselineY = lineY + Math.round(canvasH * 0.155);
  const wholeFontStr = `700 ${wholeFontSize}px Zullia, sans-serif`;
  // Mesma compressão horizontal do template oficial de exportação: 3 dígitos
  // usam 0,76 e 4+ dígitos 0,66 — sem ela a prévia desenhava o inteiro da
  // caixa ~24% mais largo que o PSD exportado.
  const wholeHComp = boxWholeHorizontalCompression(whole.length);
  const wholeW = measureBoxTextWidth(whole, wholeFontStr, wholeFontSize, 0.54, measureCtx) * wholeHComp;

  const fracX = priceStartX + wholeW + Math.round(canvasW * 0.015);
  const fracFontSize = Math.round(canvasH * 0.075);
  const fracBaselineY = lineY + Math.round(canvasH * 0.0872);
  const fracFontStr = `700 ${fracFontSize}px Zullia, sans-serif`;
  const fracW = measureBoxTextWidth(fraction, fracFontStr, fracFontSize, 0.54, measureCtx);

  const ruleW = Math.max(70, fracW + 12);
  const ruleX = fracX - 4;
  const ruleTopY = lineY + Math.round(canvasH * 0.0960);
  const ruleHeight = Math.max(8, Math.round(canvasH * 0.009));

  // Vírgula da caixa calibrada pelo template: fonte pelo sy do
  // template (≈2,37× a antiga) e posicionamento pelo CENTRO em relação
  // à régua da fração, como na camada oficial — antes ela nascia
  // encostada na régua com ~60% menos tinta que o modelo.
  const commaFontSize = computeInjectedBoxDecimalFontPx(canvasW, canvasH);
  const commaBaselineY = lineY + Math.round(canvasH * BOX_DECIMAL_BASELINE_OFFSET);
  // A camada da vírgula no template NÃO é negrito (sem fauxBold): medir
  // e desenhar em peso regular, como o Photoshop renderiza a camada —
  // o 700 sintético alargava o glifo da prévia em relação ao PSD.
  const commaFontStr = `400 ${commaFontSize}px Zullia, sans-serif`;
  const commaW = Math.max(20, measureBoxTextWidth(',', commaFontStr, commaFontSize, 0.45, measureCtx) * BOX_DECIMAL_TEMPLATE_HSCALE);
  const commaCenterX = ruleX + Math.round(canvasW * BOX_DECIMAL_CENTER_FROM_RULE_LEFT);
  const commaX = commaCenterX - commaW / 2;

  const unitWholePart = artwork.priceParts?.find(p => p.role === 'whole');
  const unitRulePart = artwork.priceParts?.find(p => p.role === 'fractionRule');
  const priceColor = unitWholePart?.color || '#d72502';
  const ruleColor = unitRulePart?.color || priceColor;

  const savedByRole = new Map<ImportedRole, ImportedPricePart>();
  for (const existing of artwork.boxParts ?? []) {
    if (existing.adjustments || existing.customColor || existing.hidden) {
      savedByRole.set(existing.role, existing);
    }
  }

  const withSavedAdj = (role: ImportedBoxRole, base: Omit<ImportedPricePart, 'role' | 'layerId' | 'adjustments'>): ImportedPricePart => {
    const saved = savedByRole.get(role);
    return {
      role,
      layerId: VIRTUAL_BOX_LAYER_IDS[role],
      ...base,
      ...(saved?.adjustments ? { adjustments: saved.adjustments } : {}),
      ...(saved?.customColor ? { customColor: saved.customColor } : {}),
      ...(saved?.hidden ? { hidden: true } : {}),
    };
  };

  return [
    withSavedAdj('boxDivider', {
      bounds: { left: lineLeft, top: lineY, right: lineRight, bottom: lineY + barThickness },
      color: '#000000',
    }),
    withSavedAdj('boxLabel', {
      bounds: {
        left: Math.round(labelX),
        top: Math.round(labelBaselineY - labelFontSize * 0.82),
        right: Math.round(labelX + labelW),
        bottom: Math.round(labelBaselineY + labelFontSize * 0.12),
      },
      fontFamily: 'ArialMT',
      fontSize: labelFontSize,
      horizontalScale: BOX_LABEL_TEMPLATE_HSCALE,
      originalText: pkgLabel,
      color: '#000000',
    }),
    withSavedAdj('boxQuantity', {
      bounds: {
        left: Math.round(labelX),
        top: Math.round(qtyBaselineY - qtyFontSize * 0.84),
        right: Math.round(labelX + qtyW),
        bottom: Math.round(qtyBaselineY + qtyFontSize * 0.12),
      },
      fontFamily: 'Impact',
      fontSize: qtyFontSize,
      horizontalScale: BOX_QUANTITY_TEMPLATE_HSCALE,
      originalText: qtyText,
      color: '#000000',
    }),
    withSavedAdj('boxWhole', {
      bounds: {
        left: Math.round(priceStartX),
        top: Math.round(wholeBaselineY - wholeFontSize * 0.84),
        right: Math.round(priceStartX + wholeW),
        bottom: Math.round(wholeBaselineY + wholeFontSize * 0.08),
      },
      fontFamily: 'Zullia',
      fontSize: wholeFontSize,
      originalText: whole,
      color: priceColor,
    }),
    withSavedAdj('boxFraction', {
      bounds: {
        left: Math.round(fracX),
        top: Math.round(fracBaselineY - fracFontSize * 0.84),
        right: Math.round(fracX + fracW),
        bottom: Math.round(fracBaselineY + fracFontSize * 0.08),
      },
      fontFamily: 'Zullia',
      fontSize: fracFontSize,
      originalText: fraction,
      color: priceColor,
    }),
    withSavedAdj('boxFractionRule', {
      bounds: {
        left: Math.round(ruleX),
        top: Math.round(ruleTopY),
        right: Math.round(ruleX + ruleW),
        bottom: Math.round(ruleTopY + ruleHeight),
      },
      color: ruleColor,
    }),
    withSavedAdj('boxDecimal', {
      bounds: {
        left: Math.round(commaX),
        top: Math.round(commaBaselineY - commaFontSize * 0.78),
        right: Math.round(commaX + commaW),
        bottom: Math.round(commaBaselineY + commaFontSize * 0.16),
      },
      fontFamily: 'Zullia',
      fontSize: commaFontSize,
      horizontalScale: BOX_DECIMAL_TEMPLATE_HSCALE,
      originalText: ',',
      color: priceColor,
    }),
  ];
}

export function buildDynamicProductImagePart(
  artwork: ImportedArtwork,
  productImage?: EditablePartsBoxContext['productImage']
): ImportedPricePart | null {
  if (!productImage?.dataUrl) return null;
  const canvasW = artwork.canvas.width;
  const canvasH = artwork.canvas.height;
  const bounds = productImage.bounds || {
    left: Math.round(canvasW * 0.18),
    top: Math.round(canvasH * 0.28),
    right: Math.round(canvasW * 0.82),
    bottom: Math.round(canvasH * 0.58),
  };
  const saved = artwork.extraParts?.find(p => isVirtualProductImageLayerId(p.layerId));
  return {
    role: 'extraGraphic',
    layerId: VIRTUAL_PRODUCT_IMAGE_LAYER_ID,
    bounds,
    color: '#000000',
    label: 'Foto do Produto',
    ...(saved?.adjustments ? { adjustments: saved.adjustments } : {}),
    ...(saved?.hidden ? { hidden: true } : {}),
  };
}

const bakedDestaqueDividerCache = new Map<string, ArtworkRect | null>();

function getBakedDividerCacheKey(artwork: ImportedArtwork): string {
  const hash = artwork.source?.sha256 || '';
  const bgPrefix = (artwork.staticBackground || '').slice(0, 48);
  return `${hash}:${artwork.canvas.width}x${artwork.canvas.height}:${bgPrefix}`;
}

function getTopDividerVerticalWindow(artwork: ImportedArtwork): { minY: number; maxY: number } {
  const canvasH = artwork.canvas.height;
  const allParts = [...(artwork.priceParts ?? []), ...(artwork.templateParts ?? [])];
  const topParts = allParts.filter(p => isTopTextRole(p.role));
  const priceParts = (artwork.priceParts ?? []).filter(
    p => p.role === 'whole' || p.role === 'fraction'
  );
  const topMinY =
    topParts.length > 0 ? Math.min(...topParts.map(p => p.bounds.top)) : canvasH * 0.14;
  const priceMinY =
    priceParts.length > 0 ? Math.min(...priceParts.map(p => p.bounds.top)) : canvasH * 0.54;
  const minY = Math.max(canvasH * 0.04, topMinY - canvasH * 0.04);
  const maxY = Math.min(priceMinY + canvasH * 0.04, canvasH * 0.65);
  return { minY, maxY: Math.max(minY + 8, maxY) };
}

export function isTopProductDividerBounds(
  bounds: ArtworkRect,
  artwork: ImportedArtwork
): boolean {
  const canvasW = artwork.canvas.width;
  const canvasH = artwork.canvas.height;
  const w = bounds.right - bounds.left;
  const h = bounds.bottom - bounds.top;
  if (w < canvasW * 0.2 || w > canvasW * 0.96) return false;
  if (h <= 0 || h > Math.max(44, canvasH * 0.045)) return false;
  if (w / h < 4.5) return false;
  const midY = (bounds.top + bounds.bottom) / 2;
  const { minY, maxY } = getTopDividerVerticalWindow(artwork);
  return midY >= minY && midY <= maxY;
}

const EXCLUDED_DIVIDER_NAME_RE = /(?:rodap[eé]|footer|caixa|fardo|vencimento|fundo|background|^bg$)/i;

export function isDestaqueTopDividerPart(
  part: Pick<ImportedPricePart, 'role'> & Partial<Pick<ImportedPricePart, 'layerId' | 'bounds' | 'label'>>,
  artwork?: ImportedArtwork | null
): boolean {
  if (!artwork) return false;
  if (isVirtualDestaqueDividerLayerId(part.layerId)) return true;
  if (part.role !== 'extraShape' && part.role !== 'extraGraphic') return false;
  if (part.label && EXCLUDED_DIVIDER_NAME_RE.test(part.label)) return false;
  if (!part.bounds) return false;
  return isTopProductDividerBounds(part.bounds, artwork);
}

function buildVirtualDestaqueDividerPart(
  layerId: string,
  bounds: ArtworkRect,
  artwork: ImportedArtwork,
  layerName?: string
): ImportedPricePart {
  const saved = artwork.extraParts?.find(p => p.layerId === layerId);
  const w = Math.max(1, bounds.right - bounds.left);
  const h = Math.max(1, bounds.bottom - bounds.top);
  const isRounded =
    /rounded|arredond|pill|capsule/i.test(layerName || '') ||
    h <= Math.max(22, artwork.canvas.height * 0.02);
  return {
    role: 'extraShape',
    layerId,
    bounds,
    color: '#000000',
    label: 'Linha divisória',
    ...(isRounded ? { shapeRadius: Math.max(2, Math.round(Math.min(w, h) / 2)) } : {}),
    ...(saved?.adjustments ? { adjustments: saved.adjustments } : {}),
    ...(saved?.customColor ? { customColor: saved.customColor } : {}),
    ...(saved?.hidden ? { hidden: true } : {}),
  };
}

/**
 * Resolve o(s) tracinho(s) divisor(es) superior(es) para o Modo Destaque em 3 níveis:
 * 1) Camada nativa já extraída em `artwork.extraParts` (PSDs novos e modelos oficiais);
 * 2) Metadados originais em `artwork.layers` (cartazes já salvos na biblioteca antes de `extraParts`);
 * 3) Cache da detecção em `artwork.staticBackground` (cartazes achatados sem camada separada).
 */
export function getDestaqueTopDividerParts(artwork: ImportedArtwork): ImportedPricePart[] {
  // Nível 1: barra divisória superior já extraída como camada editável nativa
  const nativeDividers = (artwork.extraParts ?? []).filter(
    p => !isVirtualLayerId(p.layerId) && isDestaqueTopDividerPart(p, artwork)
  );
  if (nativeDividers.length > 0) {
    return nativeDividers;
  }

  // Nível 2: recuperação síncrona via metadados de camadas salvos em cartazes antigos
  const usedLayerIds = new Set<string>([
    ...(artwork.priceParts ?? []).map(p => p.layerId),
    ...(artwork.templateParts ?? []).map(p => p.layerId),
    ...(artwork.boxParts ?? []).map(p => p.layerId),
    ...(artwork.extraParts ?? []).filter(p => !isVirtualLayerId(p.layerId)).map(p => p.layerId),
  ]);

  const recoveredFromLayers: ImportedPricePart[] = [];
  for (const layer of artwork.layers ?? []) {
    if (!layer.visible || usedLayerIds.has(layer.id)) continue;
    if (layer.type !== 'vector' && layer.type !== 'raster') continue;
    if (EXCLUDED_DIVIDER_NAME_RE.test(layer.name || '')) continue;
    if (!isTopProductDividerBounds(layer.bounds, artwork)) continue;
    const virtualId = `${VIRTUAL_DESTAQUE_DIVIDER_PREFIX}:${layer.id}`;
    recoveredFromLayers.push(buildVirtualDestaqueDividerPart(virtualId, layer.bounds, artwork, layer.name));
  }
  if (recoveredFromLayers.length > 0) {
    return recoveredFromLayers;
  }

  // Nível 3: se o fundo achatado já foi analisado (ou já há override salvo), retorna barra virtual
  const savedBaked = artwork.extraParts?.find(p => p.layerId === VIRTUAL_DESTAQUE_DIVIDER_BAKED_ID);
  if (savedBaked) {
    return [savedBaked];
  }
  const cacheKey = getBakedDividerCacheKey(artwork);
  const cachedRect = bakedDestaqueDividerCache.get(cacheKey);
  if (cachedRect) {
    return [buildVirtualDestaqueDividerPart(VIRTUAL_DESTAQUE_DIVIDER_BAKED_ID, cachedRect, artwork)];
  }
  return [];
}

async function detectBakedDividerFromStaticBackground(
  artwork: ImportedArtwork
): Promise<ArtworkRect | null> {
  const cacheKey = getBakedDividerCacheKey(artwork);
  if (bakedDestaqueDividerCache.has(cacheKey)) {
    return bakedDestaqueDividerCache.get(cacheKey) ?? null;
  }
  if (typeof document === 'undefined' || !artwork.staticBackground) {
    return null;
  }
  try {
    const img = await loadImage(artwork.staticBackground);
    const sampleW = Math.min(320, Math.max(120, Math.round(artwork.canvas.width / 3)));
    const sampleH = Math.max(120, Math.round((sampleW / Math.max(1, artwork.canvas.width)) * artwork.canvas.height));
    const off = document.createElement('canvas');
    off.width = sampleW;
    off.height = sampleH;
    const ctx = off.getContext('2d');
    if (!ctx || typeof ctx.getImageData !== 'function') {
      return null;
    }
    ctx.drawImage(img, 0, 0, sampleW, sampleH);
    const { minY, maxY } = getTopDividerVerticalWindow(artwork);
    const yStart = Math.max(0, Math.floor((minY / artwork.canvas.height) * sampleH));
    const yEnd = Math.min(sampleH - 1, Math.ceil((maxY / artwork.canvas.height) * sampleH));
    if (yEnd <= yStart) {
      bakedDestaqueDividerCache.set(cacheKey, null);
      return null;
    }

    const xMin = Math.floor(sampleW * 0.03);
    const xMax = Math.ceil(sampleW * 0.97);
    const data = ctx.getImageData(0, yStart, sampleW, yEnd - yStart + 1).data;
    const minRunW = sampleW * 0.22;
    const maxRunW = sampleW * 0.94;

    type RowRun = { y: number; left: number; right: number; len: number };
    const runs: RowRun[] = [];
    for (let row = 0; row <= yEnd - yStart; row++) {
      let bestLeft = -1;
      let bestRight = -1;
      let bestLen = 0;
      let curLeft = -1;
      let curRight = -1;
      let gap = 0;
      const rowOffset = row * sampleW * 4;
      for (let x = xMin; x <= xMax; x++) {
        const idx = rowOffset + x * 4;
        const isDark = data[idx] < 95 && data[idx + 1] < 95 && data[idx + 2] < 95 && data[idx + 3] > 180;
        if (isDark) {
          if (curLeft < 0) curLeft = x;
          curRight = x;
          gap = 0;
        } else if (curLeft >= 0) {
          gap++;
          if (gap > 1) {
            const len = curRight - curLeft + 1;
            if (len > bestLen) {
              bestLen = len;
              bestLeft = curLeft;
              bestRight = curRight;
            }
            curLeft = -1;
            curRight = -1;
            gap = 0;
          }
        }
      }
      if (curLeft >= 0) {
        const len = curRight - curLeft + 1;
        if (len > bestLen) {
          bestLen = len;
          bestLeft = curLeft;
          bestRight = curRight;
        }
      }
      if (bestLen >= minRunW && bestLen <= maxRunW) {
        runs.push({ y: yStart + row, left: bestLeft, right: bestRight, len: bestLen });
      }
    }

    let bestRect: ArtworkRect | null = null;
    let bestScore = 0;
    const scaleX = artwork.canvas.width / sampleW;
    const scaleY = artwork.canvas.height / sampleH;

    let i = 0;
    while (i < runs.length) {
      let j = i;
      let minLeft = runs[i].left;
      let maxRight = runs[i].right;
      let sumLen = runs[i].len;
      while (j + 1 < runs.length && runs[j + 1].y === runs[j].y + 1) {
        j++;
        minLeft = Math.min(minLeft, runs[j].left);
        maxRight = Math.max(maxRight, runs[j].right);
        sumLen += runs[j].len;
      }
      const rowCount = j - i + 1;
      const avgLen = sumLen / rowCount;
      const span = Math.max(1, maxRight - minLeft + 1);
      if (avgLen / span >= 0.82) {
        const candidate: ArtworkRect = {
          left: Math.round(minLeft * scaleX),
          top: Math.round(runs[i].y * scaleY),
          right: Math.round((maxRight + 1) * scaleX),
          bottom: Math.round((runs[j].y + 1) * scaleY),
        };
        if (isTopProductDividerBounds(candidate, artwork)) {
          const score = candidate.right - candidate.left;
          if (score > bestScore) {
            bestScore = score;
            bestRect = candidate;
          }
        }
      }
      i = j + 1;
    }

    if (bakedDestaqueDividerCache.size > 120) {
      bakedDestaqueDividerCache.clear();
    }
    bakedDestaqueDividerCache.set(cacheKey, bestRect);
    return bestRect;
  } catch {
    return null;
  }
}

async function resolveDestaqueExtraPartsAsync(artwork: ImportedArtwork): Promise<ImportedPricePart[]> {
  const syncDividers = getDestaqueTopDividerParts(artwork);
  if (syncDividers.length > 0) return syncDividers;
  const bakedRect = await detectBakedDividerFromStaticBackground(artwork);
  if (bakedRect) {
    return [buildVirtualDestaqueDividerPart(VIRTUAL_DESTAQUE_DIVIDER_BAKED_ID, bakedRect, artwork)];
  }
  return [];
}

export function getEditableParts(
  artwork: ImportedArtwork,
  boxContext?: EditablePartsBoxContext
): ImportedPricePart[] {
  const normalizedPrice = normalizePsdPriceParts(artwork);
  const templateParts = artwork.templateParts ?? [];
  const extraParts =
    artwork.posterModel === 'destaque'
      ? getDestaqueTopDividerParts(artwork)
      : (artwork.extraParts ?? []).filter(
          p => !isVirtualProductImageLayerId(p.layerId) && !isVirtualDestaqueDividerLayerId(p.layerId)
        );
  const productImagePart = buildDynamicProductImagePart(artwork, boxContext?.productImage);
  let boxParts: ImportedPricePart[] = [];
  if (hasNativeBoxParts(artwork)) {
    if (boxContext?.hasBoxPrice !== false) {
      boxParts = (artwork.boxParts ?? []).filter(p => !isVirtualBoxLayerId(p.layerId));
    }
  } else if (boxContext?.hasBoxPrice) {
    const hasBakedNativeBox = Boolean(
      artwork.layers?.some(l => l.visible && /caixa\s+com|fardo\s+com/i.test(l.text ?? l.name))
    );
    if (!hasBakedNativeBox) {
      boxParts = buildDynamicBoxParts(artwork, boxContext);
    }
  }
  return [
    ...normalizedPrice,
    ...templateParts,
    ...extraParts,
    ...(productImagePart ? [productImagePart] : []),
    ...boxParts,
  ];
}

export const PRICE_GROUP_ROLES: ReadonlySet<ImportedRole> = new Set<ImportedRole>([
  'whole',
  'fraction',
  'decimal',
  'fractionRule',
  'packaging',
]);

export function isPriceGroupRole(role: ImportedRole): boolean {
  return PRICE_GROUP_ROLES.has(role);
}

export function getLockedGroupParts(
  parts: ImportedPricePart[],
  role: ImportedRole
): ImportedPricePart[] {
  if (isPriceGroupRole(role)) {
    return parts.filter(p => isPriceGroupRole(p.role));
  }
  if (isBoxPriceGroupRole(role)) {
    return parts.filter(p => isBoxPriceGroupRole(p.role));
  }
  return [];
}

export type SnapGuides = {
  verticalX: number | null;
  horizontalY: number | null;
};

export type CaixaAdaptedTransform = {
  centerX: number;
  origCenterY: number;
  effectiveCenterY: number;
  scale: number;
};

export type PartLayoutTransform = CaixaAdaptedTransform;

export type DestaqueLayoutTransform = {
  topTransform: PartLayoutTransform;
  priceTransform: PartLayoutTransform;
  topShiftY: number;
};

export function isTopTextRole(role?: string | null): boolean {
  return role === 'category' || role === 'title' || role === 'complement';
}

export function getCaixaAdaptedPriceTransform(
  artwork?: ImportedArtwork | null,
  hasBoxPrice?: boolean
): CaixaAdaptedTransform | null {
  if (!artwork || !hasBoxPrice) return null;
  const hasNativeBox = Boolean(
    artwork.layers?.some(l => l.visible && /caixa\s+com|fardo\s+com/i.test(l.text ?? l.name))
  );
  if (hasNativeBox) return null;

  const canvasW = artwork.canvas.width;
  const canvasH = artwork.canvas.height;
  const wholePart = artwork.priceParts?.find(p => p.role === 'whole');
  const fracPart = artwork.priceParts?.find(p => p.role === 'fraction');
  const priceTop = wholePart
    ? Math.min(wholePart.bounds.top, fracPart?.bounds.top ?? wholePart.bounds.top)
    : canvasH * 0.5;
  const priceBottom = wholePart
    ? Math.max(wholePart.bounds.bottom, fracPart?.bounds.bottom ?? wholePart.bounds.bottom)
    : canvasH * 0.8;

  const compPart =
    artwork.templateParts?.find(p => p.role === 'complement') ||
    artwork.priceParts?.find(p => p.role === 'complement');
  const titlePart =
    artwork.templateParts?.find(p => p.role === 'title') ||
    artwork.priceParts?.find(p => p.role === 'title');
  const obstacleBottom = Math.max(compPart?.bounds.bottom ?? 0, titlePart?.bounds.bottom ?? 0);

  // Fórmula ÚNICA do grupo (priceLayout) — a exportação PSD usa a mesma
  // função com os mesmos bounds do artwork (correção 2026-12-09). No
  // Scantech vale a variante G2 (divisória alta, compressão extra e
  // adaptativa — computeScantechCaixaGroupLayout), chaveada só por
  // posterModel === 'scantech'; os demais modelos seguem na fórmula de
  // sempre, sem nenhum valor alterado.
  const layout =
    artwork.posterModel === 'scantech'
      ? computeScantechCaixaGroupLayout({
          canvasW,
          canvasH,
          priceTop,
          priceBottom,
          obstacleBottom,
        })
      : computeCaixaGroupLayout({
          canvasW,
          canvasH,
          priceTop,
          priceBottom,
          obstacleBottom,
        });
  return {
    centerX: layout.centerX,
    origCenterY: layout.origCenterY,
    effectiveCenterY: layout.effectiveCenterY,
    scale: layout.scale,
  };
}

/**
 * Calcula o reposicionamento do Modo Destaque (papel amarelo liso sem cabeçalho "OFERTA"):
 * - Sobe os textos do produto (categoria, título, complemento) para a área superior livre (~6,5% do topo)
 *   mantendo tamanho e leitura limpa.
 * - Amplia o bloco de preço (inteiro, centavos, vírgula, traço, embalagem) para preencher o espaço
 *   vertical liberado com segurança, tanto no preço unitário quanto com Caixa Fechada ativada.
 */
export function getDestaqueLayoutTransform(
  artwork?: ImportedArtwork | null,
  hasBoxPrice?: boolean
): DestaqueLayoutTransform | null {
  if (!artwork || artwork.posterModel !== 'destaque') return null;

  const canvasW = artwork.canvas.width;
  const canvasH = artwork.canvas.height;
  const centerX = canvasW / 2;

  const allParts = [...(artwork.priceParts ?? []), ...(artwork.templateParts ?? [])];
  const topParts = allParts.filter(p => isTopTextRole(p.role));
  const priceParts = allParts.filter(p => isPriceGroupRole(p.role));
  const topDividers = getDestaqueTopDividerParts(artwork).filter(p => !p.hidden);

  const topMinY =
    topParts.length > 0 ? Math.min(...topParts.map(p => p.bounds.top)) : Math.round(canvasH * 0.28);
  const textMaxY =
    topParts.length > 0 ? Math.max(...topParts.map(p => p.bounds.bottom)) : Math.round(canvasH * 0.45);
  const topMaxY =
    topDividers.length > 0
      ? Math.max(textMaxY, ...topDividers.map(d => d.bounds.bottom))
      : textMaxY;
  const targetTopY = Math.round(canvasH * 0.065);
  const topShiftY = topMinY > targetTopY ? targetTopY - topMinY : 0;
  const topOrigCenterY = (topMinY + topMaxY) / 2;
  const shiftedTextsBottom = topMaxY + topShiftY;

  const topTransform: PartLayoutTransform = {
    centerX,
    origCenterY: topOrigCenterY,
    effectiveCenterY: topOrigCenterY + topShiftY,
    scale: 1,
  };

  const hasNativeBox = Boolean(
    artwork.layers?.some(l => l.visible && /caixa\s+com|fardo\s+com/i.test(l.text ?? l.name))
  );
  const isCaixaActive = Boolean(hasBoxPrice && !hasNativeBox);

  const priceMinX =
    priceParts.length > 0 ? Math.min(...priceParts.map(p => p.bounds.left)) : canvasW * 0.14;
  const priceMaxX =
    priceParts.length > 0 ? Math.max(...priceParts.map(p => p.bounds.right)) : canvasW * 0.86;
  const priceMinY =
    priceParts.length > 0 ? Math.min(...priceParts.map(p => p.bounds.top)) : canvasH * 0.5;
  const priceMaxY =
    priceParts.length > 0 ? Math.max(...priceParts.map(p => p.bounds.bottom)) : canvasH * 0.85;

  const availTop =
    topParts.length > 0
      ? shiftedTextsBottom + Math.round(canvasH * 0.032)
      : Math.round(canvasH * 0.12);
  const boxDividerY = Math.round(canvasH * 0.821);
  const availBottom = isCaixaActive
    ? boxDividerY - Math.round(canvasH * 0.022)
    : Math.round(canvasH * 0.945);

  // Fórmula ÚNICA do grupo (priceLayout) — a exportação PSD usa a mesma
  // função com os mesmos bounds do artwork (correção 2026-12-09).
  const layout = computeDestaqueGroupLayout({
    canvasW,
    canvasH,
    priceMinX,
    priceMaxX,
    priceMinY,
    priceMaxY,
    availTop,
    availBottom,
    caixaActive: isCaixaActive,
  });

  const priceTransform: PartLayoutTransform = {
    centerX: layout.centerX,
    origCenterY: layout.origCenterY,
    effectiveCenterY: layout.effectiveCenterY,
    scale: layout.scale,
  };

  return {
    topTransform,
    priceTransform,
    topShiftY,
  };
}

/**
 * Cartazes de oferta importados de PSD (Red Bull, Guaraná, H2OH, Sukita...)
 * trazem a validade como texto solto "OFERTA VÁLIDA ATÉ <data>" na parte
 * inferior. Decisão do Lucas (2026-12-09): esse texto NÃO é mais desenhado
 * solto — no lugar, o app desenha o rodapé no formato do modelo Vencimento
 * (faixa branca + linha divisória + "VENCIMENTO <data>"), SEM os avisos
 * "ITEM PRÓXIMO AO VENCIMENTO / NÃO EFETUAMOS A TROCA".
 */
export const OFERTA_VALIDADE_ATE_PATTERN = /(?:oferta\s+v[aá]lida\s+at[eé]|v[aá]lid[ao]\s+at[eé])/i;

const VALIDITY_DATE_EXTRACT_PATTERN = /\d{1,2}\/\d{1,2}(?:\/\d{2,4})?/;

/**
 * Extrai a data de um texto de validade, removendo o prefixo
 * ("OFERTA VÁLIDA ATÉ", "VÁLIDO ATÉ", "VENCIMENTO") e normalizando os
 * espaços em volta da barra: "31 / 12" -> "31/12". Retorna null quando
 * não há data no texto.
 */
export function normalizeValidityDateText(raw?: string | null): string | null {
  if (!raw) return null;
  const cleaned = raw
    .replace(/^(?:oferta\s+v[aá]lida\s+at[eé]|v[aá]lid[ao]\s+at[eé]|vencimento)\s*/i, '')
    .replace(/\s*\/\s*/g, '/')
    .trim();
  const match = cleaned.match(VALIDITY_DATE_EXTRACT_PATTERN);
  return match ? match[0] : null;
}

/**
 * Linha de validade do modelo Scantech (correção de 2026-12-22, opção A do
 * Lucas): nos cartazes Scantech reais a linha do rodapé é o texto completo
 * "OFERTA VÁLIDA ATÉ <data>" — é o texto nativo da camada de validade do
 * template. A validade do DOCUMENTO, porém, é só a data (é o mesmo campo
 * que o modelo Vencimento usa para "VENCIMENTO <data>", fonte única em
 * product.validityText). Esta composição monta a linha a partir do valor
 * do documento na hora de desenhar/gravar:
 *   ''                         -> '' (nenhuma linha: data nunca é inventada)
 *   '02/12'                    -> 'OFERTA VÁLIDA ATÉ 02/12'
 *   '31 / 12'                  -> 'OFERTA VÁLIDA ATÉ 31/12'
 *   'OFERTA VÁLIDA ATÉ 31/12'  -> idêntico (idempotente)
 *   texto livre sem data       -> o texto como digitado, sem prefixo forçado
 * Vale só para o Scantech: os demais modelos seguem com o comportamento de
 * sempre (rodapé de vencimento convertido ou texto solto da camada).
 */
export function composeScantechValidityLine(validityText?: string | null): string {
  const raw = (validityText ?? '').trim();
  if (!raw) return '';
  const date = normalizeValidityDateText(raw);
  return date ? `OFERTA VÁLIDA ATÉ ${date}` : raw;
}

/**
 * Valor exibido no campo de validade do editor quando o modelo Scantech
 * está ativo: só a data (extraída do texto guardado no documento), para o
 * campo se comportar como o "Data de Vencimento" do modelo Vencimento.
 * Texto sem data reconhecível é exibido como está. Exibir nunca altera o
 * documento — a gravação acontece só quando o usuário digita no campo.
 */
export function scantechValidityFieldValue(validityText?: string | null): string {
  const raw = (validityText ?? '').trim();
  if (!raw) return '';
  return normalizeValidityDateText(raw) ?? raw;
}

/**
 * Data do rodapé de vencimento para cartazes de OFERTA com camada no padrão
 * "OFERTA VÁLIDA ATÉ <data>" — ou null quando o cartaz não entra na regra
 * (modelo vencimento, sem camada de validade, ou texto fora do padrão).
 * Fonte da data: o campo de validade do cartaz quando preenchido; senão, o
 * texto original da camada. A camada em `priceParts` já é a VISÍVEL do PSD:
 * o importador só sugere camadas visíveis, então em duplicadas empilhadas
 * vale a data da camada visível (a oculta nem entra no artwork).
 */
export function resolveOfertaValidityFooterDate(
  artwork?: ImportedArtwork | null,
  validityText?: string
): string | null {
  if (!artwork || artwork.posterModel === 'vencimento') return null;
  // Modelo Scantech: a conversão para o rodapé de vencimento NUNCA se aplica
  // (o Scantech mantém sua linha solta nativa, como no piloto de 2026-12-18)
  // e a data gravada na camada da arte nunca é usada como fonte — a validade
  // do cartaz é a do documento, ou nenhuma.
  if (artwork.posterModel === 'scantech') return null;
  const part = artwork.priceParts?.find(p => p.role === 'validity' && !p.hidden);
  if (!part) return null;
  const layerText = (part.originalText ?? '').trim();
  const fieldText = (validityText ?? '').trim();
  if (!OFERTA_VALIDADE_ATE_PATTERN.test(layerText) && !OFERTA_VALIDADE_ATE_PATTERN.test(fieldText)) {
    return null;
  }
  return normalizeValidityDateText(fieldText || layerText) ?? normalizeValidityDateText(layerText);
}

export function artworkHasNativeVencimentoFooter(artwork?: ImportedArtwork | null): boolean {
  if (!artwork) return false;
  return (
    artwork.priceParts.some(p => p.role === 'validity') ||
    artwork.layers.some(
      l => l.visible && /vencimento|pr[oó]ximo\s+ao\s+vencimento|n[aã]o\s+efetuamos\s+a\s+troca/i.test(l.text ?? l.name)
    )
  );
}

function getVencimentoAdaptedPriceTransform(artwork?: ImportedArtwork | null): PartLayoutTransform | null {
  if (!artwork || artwork.posterModel !== 'vencimento') return null;
  if (artworkHasNativeVencimentoFooter(artwork)) return null;
  const priceGroupParts = [
    ...artwork.priceParts.filter(p => p.role !== 'validity'),
    ...(artwork.templateParts ?? []).filter(p => p.role === 'packaging'),
  ];
  if (priceGroupParts.length === 0) return null;
  const minY = Math.min(...priceGroupParts.map(p => p.bounds.top));
  const maxY = Math.max(...priceGroupParts.map(p => p.bounds.bottom));
  const canvasH = artwork.canvas.height;
  const footerLimitY = canvasH * 0.87;
  if (maxY <= footerLimitY) return null;

  const groupHeight = Math.max(1, maxY - minY);
  const availH = Math.max(1, footerLimitY - minY);
  const scale = Math.max(0.76, Math.min(0.96, availH / groupHeight));
  const origCenterY = (minY + maxY) / 2;
  const effectiveCenterY = minY + (groupHeight * scale) / 2;
  const centerX = artwork.canvas.width / 2;
  return { centerX, origCenterY, effectiveCenterY, scale };
}

/**
 * Retorna a transformação de layout aplicável a uma camada específica,
 * unificando o Modo Destaque (textos no topo + preço ampliado), a adaptação
 * de preço do Modo Caixa Fechada e o rodapé dinâmico de Vencimento.
 */
export function getPartLayoutTransform(
  part: Pick<ImportedPricePart, 'role'> & Partial<Pick<ImportedPricePart, 'layerId' | 'bounds' | 'label'>>,
  artwork?: ImportedArtwork | null,
  hasBoxPrice?: boolean
): PartLayoutTransform | null {
  if (!artwork) return null;
  if (artwork.posterModel === 'destaque') {
    const destaque = getDestaqueLayoutTransform(artwork, hasBoxPrice);
    if (!destaque) return null;
    if (isTopTextRole(part.role) || isDestaqueTopDividerPart(part, artwork)) {
      return destaque.topTransform;
    }
    if (isPriceGroupRole(part.role)) return destaque.priceTransform;
    return null;
  }
  if (isPriceGroupRole(part.role)) {
    return (
      getCaixaAdaptedPriceTransform(artwork, hasBoxPrice) ??
      getVencimentoAdaptedPriceTransform(artwork)
    );
  }
  return null;
}

export function getEffectivePartBounds(
  part: ImportedPricePart
): { left: number; top: number; right: number; bottom: number } {
  const b = part.bounds;
  const { dx, dy, rotation = 0 } = clampPartAdjustment(part.adjustments);
  const { sx, sy } = getEffectivePartScales(part.adjustments);
  const cx = (b.left + b.right) / 2 + dx;
  const cy = (b.top + b.bottom) / 2 + dy;
  const halfW = ((b.right - b.left) / 2) * sx;
  const halfH = ((b.bottom - b.top) / 2) * sy;
  if (rotation !== 0) {
    const rad = (rotation * Math.PI) / 180;
    const absCos = Math.abs(Math.cos(rad));
    const absSin = Math.abs(Math.sin(rad));
    const rotHalfW = halfW * absCos + halfH * absSin;
    const rotHalfH = halfW * absSin + halfH * absCos;
    return {
      left: cx - rotHalfW,
      top: cy - rotHalfH,
      right: cx + rotHalfW,
      bottom: cy + rotHalfH,
    };
  }
  return {
    left: cx - halfW,
    top: cy - halfH,
    right: cx + halfW,
    bottom: cy + halfH,
  };
}

/**
 * Grupo de expansão de uma parte, com o MESMO mapeamento papel → plano
 * do desenho (drawPart): papéis da faixa da caixa → plano `box`; papéis
 * do conjunto principal → plano `main`; demais papéis → nenhum.
 * (Correção 2026-12-11, Ponto 1 — geometria única render × interação.)
 */
export function expansionGroupForRole(
  plan: ArtworkPriceExpansionPlan | null | undefined,
  role: ImportedRole
): PriceGroupExpansion | null {
  if (!plan) return null;
  if (isBoxPriceGroupRole(role)) return plan.box;
  if (isPriceGroupRole(role)) return plan.main;
  return null;
}

export function getUnrotatedPartBoxInArtwork(
  part: ImportedPricePart,
  artwork?: ImportedArtwork | null,
  hasBoxPrice?: boolean,
  expansionPlan?: ArtworkPriceExpansionPlan | null
): { left: number; top: number; right: number; bottom: number; cx: number; cy: number; rotation: number } {
  const b = part.bounds;
  const { dx, dy, rotation = 0 } = clampPartAdjustment(part.adjustments);
  const { sx, sy } = getEffectivePartScales(part.adjustments);
  const baseCx = (b.left + b.right) / 2 + dx;
  const baseCy = (b.top + b.bottom) / 2 + dy;
  const halfW = ((b.right - b.left) / 2) * sx;
  const halfH = ((b.bottom - b.top) / 2) * sy;
  // Expansão horizontal (Ponto 1, 2026-12-11): composta ENTRE o ajuste
  // manual e o layout de grupo — na aplicação aos pontos, é a ordem do
  // desenho (drawPart: o canvas aplica ajuste → expansão → layout).
  // Só o eixo X muda, em torno do pivô do conjunto. Quando o fator é 1
  // (ou não há plano), a caixa é idêntica à de antes da correção; e
  // quando o fator é > 1 o conjunto não tem ajuste manual efetivo
  // (regra de supressão), logo a ordem ajuste × expansão é inequívoca
  // exatamente onde a expansão atua.
  const group = expansionGroupForRole(expansionPlan, part.role);
  const expCx =
    group && group.factor > 1 ? group.pivotX + (baseCx - group.pivotX) * group.factor : baseCx;
  const expHalfW = group && group.factor > 1 ? halfW * group.factor : halfW;
  const layoutTransform = getPartLayoutTransform(part, artwork, hasBoxPrice);
  if (!layoutTransform) {
    return {
      left: expCx - expHalfW,
      top: baseCy - halfH,
      right: expCx + expHalfW,
      bottom: baseCy + halfH,
      cx: expCx,
      cy: baseCy,
      rotation,
    };
  }
  const cx = layoutTransform.centerX + (expCx - layoutTransform.centerX) * layoutTransform.scale;
  const cy = layoutTransform.effectiveCenterY + (baseCy - layoutTransform.origCenterY) * layoutTransform.scale;
  const sHalfW = expHalfW * layoutTransform.scale;
  const sHalfH = halfH * layoutTransform.scale;
  return {
    left: cx - sHalfW,
    top: cy - sHalfH,
    right: cx + sHalfW,
    bottom: cy + sHalfH,
    cx,
    cy,
    rotation,
  };
}

/**
 * Ajuste manual EFETIVO na parte (deslocamento, escala ou rotação fora do
 * padrão). Um objeto de ajuste todo-default não conta: é a presença de um
 * ajuste real do operador que suprime a expansão do conjunto.
 */
export function partHasEffectiveAdjustment(part: ImportedPricePart): boolean {
  if (!part.adjustments) return false;
  const { dx, dy, rotation = 0 } = clampPartAdjustment(part.adjustments);
  const { sx, sy } = getEffectivePartScales(part.adjustments);
  return dx !== 0 || dy !== 0 || rotation !== 0 || sx !== 1 || sy !== 1;
}

export type ArtworkPriceExpansionPlan = PriceExpansionPlan;

function expansionDigits(value: string | null | undefined): string {
  return (value ?? '').replace(/\D/g, '');
}

/**
 * Plano de expansão horizontal da PRÉVIA (regra aprovada em 2026-12-11;
 * núcleo puro em priceLayout.computePriceGroupExpansion). Calculado das
 * caixas do artwork pós-layout de grupo — as mesmas entradas que a
 * exportação PSD usa sobre a geometria original — para o fator ser
 * idêntico nos dois lados.
 *
 * Gatilho (proposta §4.6): a regra atua quando os dados de preço foram
 * editados em relação aos textos originais do artwork, ou quando o
 * usuário pede explicitamente (dynamicTexts.forcePriceExpansion, campo
 * "Expandir preços" do documento). Na importação pura (dados iguais aos
 * da arte) NADA é aplicado. Modelo Vencimento: congelado — retorna null.
 */
export function computeArtworkExpansionPlan(
  artwork: ImportedArtwork,
  dynamicTexts: DynamicPosterTexts | undefined,
  whole: string,
  fraction: string,
  measureCtx?: CanvasRenderingContext2D | null
): ArtworkPriceExpansionPlan | null {
  if (!artwork || artwork.posterModel === 'vencimento') return null;
  const canvasW = artwork.canvas.width;
  const hasBoxPrice = dynamicTexts?.hasBoxPrice;
  const forced = dynamicTexts?.forcePriceExpansion === true;

  const mainParts = [
    ...(artwork.priceParts ?? []),
    ...(artwork.templateParts ?? []),
  ].filter(part => isPriceGroupRole(part.role) && !part.hidden);
  const wholePart = artwork.priceParts?.find(part => part.role === 'whole');
  const fractionPart = artwork.priceParts?.find(part => part.role === 'fraction');
  const mainDataChanged =
    expansionDigits(whole) !== expansionDigits(wholePart?.originalText) ||
    expansionDigits(fraction) !== expansionDigits(fractionPart?.originalText);
  const mainTriggered = forced || mainDataChanged;

  const hasNativeBoxLayers = Boolean(
    artwork.layers?.some(l => l.visible && /caixa\s+com|fardo\s+com/i.test(l.text ?? l.name))
  );
  const nativeBoxParts = (artwork.boxParts ?? []).filter(
    part => !isVirtualBoxLayerId(part.layerId) && isBoxPriceGroupRole(part.role) && !part.hidden
  );
  let boxParts: ImportedPricePart[] = [];
  let boxDataChanged = false;
  // Mobiliário da faixa VIRTUAL (rótulo/quantidade/divisória): não existe
  // como camada no artwork, mas ocupa a coluna esquerda da faixa — entra
  // como obstáculo explícito para a expansão do preço da caixa não
  // invadir essa coluna. Na faixa NATIVA o mobiliário é camada real e
  // chega pela lista de camadas (não está em memberIds).
  const boxFurnitureObstacles: PriceExpansionObstacle[] = [];
  if (nativeBoxParts.length > 0) {
    boxParts = nativeBoxParts;
    const boxPriceParts = sanitizePrice(dynamicTexts?.boxPrice ?? '');
    const boxWholePart = nativeBoxParts.find(part => part.role === 'boxWhole');
    const boxFractionPart = nativeBoxParts.find(part => part.role === 'boxFraction');
    boxDataChanged =
      expansionDigits(boxPriceParts.whole) !== expansionDigits(boxWholePart?.originalText) ||
      expansionDigits(boxPriceParts.fraction) !== expansionDigits(boxFractionPart?.originalText);
  } else if (hasBoxPrice && dynamicTexts?.boxPrice && !hasNativeBoxLayers) {
    // Faixa virtual: a geometria nasce dos dados atuais a cada desenho —
    // não existe "arte original" da faixa, então o gatilho de dados é
    // sempre verdadeiro quando a faixa está ativa.
    const dynamicParts = buildDynamicBoxParts(
      artwork,
      {
        hasBoxPrice: true,
        boxPrice: dynamicTexts.boxPrice,
        boxQuantity: dynamicTexts.boxQuantity ?? 12,
        boxUnitLabel: dynamicTexts.boxUnitLabel ?? 'UND.',
        boxPackageType: dynamicTexts.boxPackageType ?? 'caixa',
        boxPackageLabel: dynamicTexts.boxPackageLabel,
      },
      measureCtx ?? null
    );
    boxParts = dynamicParts.filter(part => isBoxPriceGroupRole(part.role) && !part.hidden);
    for (const part of dynamicParts) {
      if (
        (part.role === 'boxLabel' || part.role === 'boxQuantity' || part.role === 'boxDivider') &&
        !part.hidden
      ) {
        boxFurnitureObstacles.push({ ...part.bounds, visible: true });
      }
    }
    boxDataChanged = true;
  }
  const boxTriggered = boxParts.length > 0 && (forced || boxDataChanged);

  const memberIds = new Set<string>([
    ...mainParts.map(part => part.layerId),
    ...boxParts.map(part => part.layerId),
    ...(artwork.priceParts ?? [])
      .filter(part => part.role === 'validity')
      .map(part => part.layerId),
  ]);
  const obstacles: PriceExpansionObstacle[] = [
    ...(artwork.layers ?? [])
      .filter(
        layer =>
          layer.visible &&
          layer.type !== 'group' &&
          !memberIds.has(layer.id) &&
          layer.bounds.right > layer.bounds.left &&
          layer.bounds.bottom > layer.bounds.top
      )
      .map(layer => ({ ...layer.bounds, visible: true })),
    ...boxFurnitureObstacles,
  ];

  const toInput = (part: ImportedPricePart): PriceExpansionPartInput => ({
    role: part.role,
    box: getUnrotatedPartBoxInArtwork(part, artwork, hasBoxPrice),
    distortion:
      part.role === 'whole' ||
      part.role === 'fraction' ||
      part.role === 'boxWhole' ||
      part.role === 'boxFraction'
        ? transformDistortion(part.transform)
        : null,
    hasManualAdjustment: partHasEffectiveAdjustment(part),
    visible: !part.hidden,
  });
  const finalize = (expansion: PriceGroupExpansion, triggered: boolean): PriceGroupExpansion =>
    triggered
      ? expansion
      : { ...expansion, factor: 1, occupancyAfter: expansion.occupancyBefore };

  return {
    main: finalize(
      computePriceGroupExpansion({ canvasW, parts: mainParts.map(toInput), obstacles }),
      mainTriggered
    ),
    box: finalize(
      computePriceGroupExpansion({ canvasW, parts: boxParts.map(toInput), obstacles }),
      boxTriggered
    ),
    mainTriggered,
    boxTriggered,
  };
}

/**
 * Plano de expansão para as superfícies de INTERAÇÃO (Ponto 1,
 * 2026-12-11): o mesmo cálculo que o passe de renderização faz dentro
 * de drawImported (sanitizePrice + computeArtworkExpansionPlan), para a
 * moldura de seleção, o hit-test, as alças, o marquee, o snap e os
 * pivôs usarem UM cálculo e UM resultado — nunca uma segunda fórmula.
 * Quem chama passa os mesmos textos dinâmicos que entrega ao desenho.
 */
export function computeExpansionPlanForPrice(
  artwork: ImportedArtwork,
  price: string,
  dynamicTexts: DynamicPosterTexts | undefined,
  measureCtx?: CanvasRenderingContext2D | null
): ArtworkPriceExpansionPlan | null {
  const { whole, fraction } = sanitizePrice(price);
  return computeArtworkExpansionPlan(artwork, dynamicTexts, whole, fraction, measureCtx);
}

export function isPointInPartBounds(
  pt: { x: number; y: number },
  part: ImportedPricePart,
  pad: number,
  artwork?: ImportedArtwork | null,
  hasBoxPrice?: boolean,
  expansionPlan?: ArtworkPriceExpansionPlan | null
): boolean {
  const box = getUnrotatedPartBoxInArtwork(part, artwork, hasBoxPrice, expansionPlan);
  let testX = pt.x;
  let testY = pt.y;
  if (box.rotation !== 0) {
    const rad = (-box.rotation * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const rx = pt.x - box.cx;
    const ry = pt.y - box.cy;
    testX = box.cx + rx * cos - ry * sin;
    testY = box.cy + rx * sin + ry * cos;
  }
  return (
    testX >= box.left - pad &&
    testX <= box.right + pad &&
    testY >= box.top - pad &&
    testY <= box.bottom + pad
  );
}

export function getRotateHandleGeometry(
  box: { left: number; top: number; right: number; bottom: number },
  canvasWidth: number,
  canvasHeight: number
): {
  stemStartX: number;
  stemStartY: number;
  knobX: number;
  knobY: number;
  knobRadius: number;
  placement: 'bottom' | 'top';
} {
  const handleSize = Math.max(14, Math.round(canvasWidth * 0.018));
  const stemLen = Math.max(28, Math.round(canvasWidth * 0.038));
  const knobRadius = Math.max(11, Math.round(handleSize * 0.72));
  const midX = (box.left + box.right) / 2;
  const preferBottom = box.bottom + stemLen + knobRadius <= canvasHeight - 6;
  if (preferBottom) {
    return {
      stemStartX: midX,
      stemStartY: box.bottom,
      knobX: midX,
      knobY: box.bottom + stemLen,
      knobRadius,
      placement: 'bottom',
    };
  }
  return {
    stemStartX: midX,
    stemStartY: box.top,
    knobX: midX,
    knobY: Math.max(knobRadius + 4, box.top - stemLen),
    knobRadius,
    placement: 'top',
  };
}

export function getEffectivePartBoundsInArtwork(
  part: ImportedPricePart,
  artwork?: ImportedArtwork | null,
  hasBoxPrice?: boolean,
  expansionPlan?: ArtworkPriceExpansionPlan | null
): ArtworkRect {
  const rawBase = getEffectivePartBounds(part);
  // Expansão horizontal (Ponto 1, 2026-12-11): o mapa X em torno do
  // pivô é monótono e não toca o eixo Y, logo mapear as bordas
  // esquerda/direita do AABB pós-ajuste produz o AABB exato do desenho
  // expandido; o layout de grupo compõe depois, como em
  // getUnrotatedPartBoxInArtwork e no drawPart.
  const group = expansionGroupForRole(expansionPlan, part.role);
  const base =
    group && group.factor > 1
      ? expandBoxAroundPivotX(rawBase, group.factor, group.pivotX)
      : rawBase;
  const layoutTransform = getPartLayoutTransform(part, artwork, hasBoxPrice);
  if (!layoutTransform) return base;
  return {
    left: layoutTransform.centerX + (base.left - layoutTransform.centerX) * layoutTransform.scale,
    right: layoutTransform.centerX + (base.right - layoutTransform.centerX) * layoutTransform.scale,
    top: layoutTransform.effectiveCenterY + (base.top - layoutTransform.origCenterY) * layoutTransform.scale,
    bottom: layoutTransform.effectiveCenterY + (base.bottom - layoutTransform.origCenterY) * layoutTransform.scale,
  };
}

export type ArtworkRect = {
  left: number;
  top: number;
  right: number;
  bottom: number;
};

export type MarqueePreview = {
  rect: ArtworkRect;
  widthCm?: number;
  heightCm?: number;
};

export function normalizeArtworkRect(
  x1: number,
  y1: number,
  x2: number,
  y2: number
): ArtworkRect {
  return {
    left: Math.min(x1, x2),
    top: Math.min(y1, y2),
    right: Math.max(x1, x2),
    bottom: Math.max(y1, y2),
  };
}

export function getPartsIntersectingRect(
  parts: ImportedPricePart[],
  rect: ArtworkRect,
  artwork?: ImportedArtwork | null,
  hasBoxPrice?: boolean,
  expansionPlan?: ArtworkPriceExpansionPlan | null
): ImportedPricePart[] {
  const norm = normalizeArtworkRect(rect.left, rect.top, rect.right, rect.bottom);
  return parts.filter(part => {
    const eff = getEffectivePartBoundsInArtwork(part, artwork, hasBoxPrice, expansionPlan);
    return (
      eff.left <= norm.right &&
      eff.right >= norm.left &&
      eff.top <= norm.bottom &&
      eff.bottom >= norm.top
    );
  });
}

export function getUnionPartBounds(
  parts: ImportedPricePart[],
  artwork?: ImportedArtwork | null,
  hasBoxPrice?: boolean,
  expansionPlan?: ArtworkPriceExpansionPlan | null
): ArtworkRect | null {
  if (parts.length === 0) return null;
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const part of parts) {
    const eff = getEffectivePartBoundsInArtwork(part, artwork, hasBoxPrice, expansionPlan);
    if (eff.left < left) left = eff.left;
    if (eff.top < top) top = eff.top;
    if (eff.right > right) right = eff.right;
    if (eff.bottom > bottom) bottom = eff.bottom;
  }
  if (!Number.isFinite(left) || !Number.isFinite(top)) return null;
  return { left, top, right, bottom };
}

function partCenterToArtwork(
  cx: number,
  cy: number,
  lt: PartLayoutTransform | null
): { x: number; y: number } {
  if (!lt) return { x: cx, y: cy };
  return {
    x: lt.centerX + (cx - lt.centerX) * lt.scale,
    y: lt.effectiveCenterY + (cy - lt.origCenterY) * lt.scale,
  };
}

function artworkCenterToPart(
  artX: number,
  artY: number,
  lt: PartLayoutTransform | null
): { x: number; y: number } {
  if (!lt || lt.scale === 0) return { x: artX, y: artY };
  return {
    x: lt.centerX + (artX - lt.centerX) / lt.scale,
    y: lt.origCenterY + (artY - lt.effectiveCenterY) / lt.scale,
  };
}

/**
 * Escala um conjunto de camadas proporcionalmente em torno de um pivô (pivotX, pivotY),
 * preservando o espaçamento relativo entre elas exatamente como a Transformação Livre do Photoshop.
 */
export function computeGroupScaleAdjustments(
  parts: ImportedPricePart[],
  initialMap: Record<string, ClampedPartAdjustment>,
  pivotX: number,
  pivotY: number,
  ratio: number,
  artwork?: ImportedArtwork | null,
  hasBoxPrice?: boolean
): Record<string, PartAdjustment> {
  if (parts.length === 0 || !Number.isFinite(ratio) || ratio <= 0) return {};

  if (parts.length === 1) {
    const part = parts[0];
    const key = getPartKey(part);
    const init = initialMap[key] ?? clampPartAdjustment(part.adjustments);
    return {
      [key]: clampPartAdjustment({
        dx: init.dx,
        dy: init.dy,
        scale: Number((init.scale * ratio).toFixed(2)),
        scaleX: init.scaleX,
        scaleY: init.scaleY,
        rotation: init.rotation,
      }),
    };
  }

  let minAllowed = 0.05;
  let maxAllowed = 20;
  for (const part of parts) {
    const key = getPartKey(part);
    const init = initialMap[key] ?? clampPartAdjustment(part.adjustments);
    const baseScale = Math.max(0.4, init.scale);
    minAllowed = Math.max(minAllowed, 0.4 / baseScale);
    maxAllowed = Math.min(maxAllowed, 2.5 / baseScale);
  }
  const appliedRatio =
    minAllowed <= maxAllowed ? Math.max(minAllowed, Math.min(maxAllowed, ratio)) : ratio;

  const batch: Record<string, PartAdjustment> = {};
  for (const part of parts) {
    const key = getPartKey(part);
    const init = initialMap[key] ?? clampPartAdjustment(part.adjustments);
    const baseCx = (part.bounds.left + part.bounds.right) / 2;
    const baseCy = (part.bounds.top + part.bounds.bottom) / 2;
    const origCx = baseCx + init.dx;
    const origCy = baseCy + init.dy;
    const lt = getPartLayoutTransform(part, artwork, hasBoxPrice);
    const artOrig = partCenterToArtwork(origCx, origCy, lt);
    const artNextX = pivotX + (artOrig.x - pivotX) * appliedRatio;
    const artNextY = pivotY + (artOrig.y - pivotY) * appliedRatio;
    const nextLocal = artworkCenterToPart(artNextX, artNextY, lt);
    batch[key] = clampPartAdjustment({
      dx: Math.round(nextLocal.x - baseCx),
      dy: Math.round(nextLocal.y - baseCy),
      scale: Number((init.scale * appliedRatio).toFixed(2)),
      scaleX: init.scaleX,
      scaleY: init.scaleY,
      rotation: init.rotation,
    });
  }
  return batch;
}

/**
 * Transformação Livre independente em Largura (ratioX) e Altura (ratioY) para 1 ou várias camadas,
 * ancorada em um pivô (ex.: borda oposta nas alças laterais ou centro no Shift + arrastar).
 */
export function computeGroupAxisScaleAdjustments(
  parts: ImportedPricePart[],
  initialMap: Record<string, ClampedPartAdjustment>,
  pivotX: number,
  pivotY: number,
  ratioX: number,
  ratioY: number,
  artwork?: ImportedArtwork | null,
  hasBoxPrice?: boolean
): Record<string, PartAdjustment> {
  if (parts.length === 0 || !Number.isFinite(ratioX) || !Number.isFinite(ratioY) || ratioX <= 0 || ratioY <= 0) {
    return {};
  }

  let minAllowedX = 0.05;
  let maxAllowedX = 20;
  let minAllowedY = 0.05;
  let maxAllowedY = 20;
  for (const part of parts) {
    const key = getPartKey(part);
    const init = initialMap[key] ?? clampPartAdjustment(part.adjustments);
    const baseX = Math.max(0.3, init.scaleX ?? 1);
    const baseY = Math.max(0.3, init.scaleY ?? 1);
    minAllowedX = Math.max(minAllowedX, 0.3 / baseX);
    maxAllowedX = Math.min(maxAllowedX, 2.5 / baseX);
    minAllowedY = Math.max(minAllowedY, 0.3 / baseY);
    maxAllowedY = Math.min(maxAllowedY, 2.5 / baseY);
  }
  const appliedX =
    minAllowedX <= maxAllowedX ? Math.max(minAllowedX, Math.min(maxAllowedX, ratioX)) : ratioX;
  const appliedY =
    minAllowedY <= maxAllowedY ? Math.max(minAllowedY, Math.min(maxAllowedY, ratioY)) : ratioY;

  const batch: Record<string, PartAdjustment> = {};
  for (const part of parts) {
    const key = getPartKey(part);
    const init = initialMap[key] ?? clampPartAdjustment(part.adjustments);
    const baseCx = (part.bounds.left + part.bounds.right) / 2;
    const baseCy = (part.bounds.top + part.bounds.bottom) / 2;
    const origCx = baseCx + init.dx;
    const origCy = baseCy + init.dy;
    const lt = getPartLayoutTransform(part, artwork, hasBoxPrice);
    const artOrig = partCenterToArtwork(origCx, origCy, lt);
    const artNextX = pivotX + (artOrig.x - pivotX) * appliedX;
    const artNextY = pivotY + (artOrig.y - pivotY) * appliedY;
    const nextLocal = artworkCenterToPart(artNextX, artNextY, lt);
    batch[key] = clampPartAdjustment({
      dx: Math.round(nextLocal.x - baseCx),
      dy: Math.round(nextLocal.y - baseCy),
      scale: init.scale,
      scaleX: Number(((init.scaleX ?? 1) * appliedX).toFixed(2)),
      scaleY: Number(((init.scaleY ?? 1) * appliedY).toFixed(2)),
      rotation: init.rotation,
    });
  }
  return batch;
}

/**
 * Rotaciona 1 ou várias camadas em `deltaDegrees` em torno de um pivô `(pivotX, pivotY)`.
 * Em seleção múltipla, orbita o centro de cada camada em volta do pivô do grupo e soma o ângulo.
 */
export function computeGroupRotationAdjustments(
  parts: ImportedPricePart[],
  initialMap: Record<string, ClampedPartAdjustment>,
  pivotX: number,
  pivotY: number,
  deltaDegrees: number,
  artwork?: ImportedArtwork | null,
  hasBoxPrice?: boolean
): Record<string, PartAdjustment> {
  if (parts.length === 0 || !Number.isFinite(deltaDegrees)) return {};

  if (parts.length === 1) {
    const part = parts[0];
    const key = getPartKey(part);
    const init = initialMap[key] ?? clampPartAdjustment(part.adjustments);
    return {
      [key]: clampPartAdjustment({
        dx: init.dx,
        dy: init.dy,
        scale: init.scale,
        scaleX: init.scaleX,
        scaleY: init.scaleY,
        rotation: normalizeRotationDeg((init.rotation ?? 0) + deltaDegrees),
      }),
    };
  }

  const rad = (deltaDegrees * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const batch: Record<string, PartAdjustment> = {};
  for (const part of parts) {
    const key = getPartKey(part);
    const init = initialMap[key] ?? clampPartAdjustment(part.adjustments);
    const baseCx = (part.bounds.left + part.bounds.right) / 2;
    const baseCy = (part.bounds.top + part.bounds.bottom) / 2;
    const origCx = baseCx + init.dx;
    const origCy = baseCy + init.dy;
    const lt = getPartLayoutTransform(part, artwork, hasBoxPrice);
    const artOrig = partCenterToArtwork(origCx, origCy, lt);
    const relX = artOrig.x - pivotX;
    const relY = artOrig.y - pivotY;
    const artNextX = pivotX + relX * cos - relY * sin;
    const artNextY = pivotY + relX * sin + relY * cos;
    const nextLocal = artworkCenterToPart(artNextX, artNextY, lt);
    batch[key] = clampPartAdjustment({
      dx: Math.round(nextLocal.x - baseCx),
      dy: Math.round(nextLocal.y - baseCy),
      scale: init.scale,
      scaleX: init.scaleX,
      scaleY: init.scaleY,
      rotation: normalizeRotationDeg((init.rotation ?? 0) + deltaDegrees),
    });
  }
  return batch;
}

/**
 * Computes exact horizontal `dx` to center a part (or a group of parts) on the canvas.
 */
export function computeHorizontalCenterDx(
  part: ImportedPricePart,
  artwork: ImportedArtwork
): number {
  const baseCenterX = (part.bounds.left + part.bounds.right) / 2;
  const targetCenterX = artwork.canvas.width / 2;
  return clampPartAdjustment({ dx: Math.round(targetCenterX - baseCenterX), dy: 0, scale: 1 }).dx;
}

/**
 * Smart Photoshop-style snapping for direct layer movement:
 * snaps to canvas center, sibling part edges/centers, and grid lines (when grid is visible).
 */
export function computeSnapAdjustment(
  part: ImportedPricePart,
  rawDx: number,
  rawDy: number,
  scale: number,
  artwork: ImportedArtwork,
  siblingParts: ImportedPricePart[],
  snapToGrid: boolean,
  scaleX = 1,
  scaleY = 1,
  hasBoxPrice?: boolean,
  expansionPlan?: ArtworkPriceExpansionPlan | null
): { dx: number; dy: number; guides: SnapGuides } {
  const w = artwork.canvas.width;
  const h = artwork.canvas.height;
  const b = part.bounds;
  const baseCx = (b.left + b.right) / 2;
  const baseCy = (b.top + b.bottom) / 2;
  const halfW = ((b.right - b.left) / 2) * scale * scaleX;
  const halfH = ((b.bottom - b.top) / 2) * scale * scaleY;

  const candCx = baseCx + rawDx;
  const candCy = baseCy + rawDy;
  const candLeft = candCx - halfW;
  const candRight = candCx + halfW;
  const candTop = candCy - halfH;
  const candBottom = candCy + halfH;

  let bestDx = rawDx;
  let bestXDist = Infinity;
  let verticalX: number | null = null;

  const trySnapX = (currentCoord: number, targetCoord: number, threshold: number) => {
    const dist = Math.abs(targetCoord - currentCoord);
    if (dist <= threshold && dist < bestXDist) {
      bestXDist = dist;
      bestDx = Math.round(rawDx + (targetCoord - currentCoord));
      verticalX = targetCoord;
    }
  };

  let bestDy = rawDy;
  let bestYDist = Infinity;
  let horizontalY: number | null = null;

  const trySnapY = (currentCoord: number, targetCoord: number, threshold: number) => {
    const dist = Math.abs(targetCoord - currentCoord);
    if (dist <= threshold && dist < bestYDist) {
      bestYDist = dist;
      bestDy = Math.round(rawDy + (targetCoord - currentCoord));
      horizontalY = targetCoord;
    }
  };

  // 1. Canvas center lines (highest priority)
  const centerThreshold = Math.max(8, Math.round(w * 0.012));
  trySnapX(candCx, w / 2, centerThreshold);
  trySnapY(candCy, h / 2, centerThreshold);

  // 2. Sibling parts alignment (top, center, bottom / left, center, right)
  const siblingThreshold = Math.max(6, Math.round(w * 0.009));
  for (const sib of siblingParts) {
    // Ponto 1 (2026-12-11): o irmão é medido onde ele é DESENHADO.
    // Sem layout de grupo, o espaço da parte coincide com o do artwork
    // a menos da expansão horizontal — usa-se a caixa do artwork com o
    // plano (exata). Com layout de grupo, mantém-se a medição histórica
    // no espaço da parte: o candidato desta função também é calculado
    // nesse espaço, e misturar os dois quebraria a comparação. A parte
    // arrastada NÃO é mapeada de propósito: ao ser movida ela ganha
    // ajuste manual, e a expansão do conjunto dela é suprimida — o
    // plano corrente (fator 1 nesse estado) já reflete isso.
    const sb = getPartLayoutTransform(sib, artwork, hasBoxPrice)
      ? getEffectivePartBounds(sib)
      : getEffectivePartBoundsInArtwork(sib, artwork, hasBoxPrice, expansionPlan);
    const sibCx = (sb.left + sb.right) / 2;
    const sibCy = (sb.top + sb.bottom) / 2;

    trySnapX(candCx, sibCx, siblingThreshold);
    trySnapX(candLeft, sb.left, siblingThreshold);
    trySnapX(candRight, sb.right, siblingThreshold);

    trySnapY(candCy, sibCy, siblingThreshold);
    trySnapY(candTop, sb.top, siblingThreshold);
    trySnapY(candBottom, sb.bottom, siblingThreshold);
  }

  // 3. Alignment grid snapping when Grid (G) is visible
  if (snapToGrid) {
    const stepX = w / 12;
    const stepY = h / 16;
    const gridThreshold = Math.max(5, Math.round(w * 0.008));
    const nearestColX = Math.round(candCx / stepX) * stepX;
    const nearestRowY = Math.round(candCy / stepY) * stepY;
    trySnapX(candCx, nearestColX, gridThreshold);
    trySnapY(candCy, nearestRowY, gridThreshold);
  }

  const clamped = clampPartAdjustment({ dx: bestDx, dy: bestDy, scale });
  return {
    dx: clamped.dx,
    dy: clamped.dy,
    guides: { verticalX, horizontalY },
  };
}

/**
 * Smart Photoshop-style snapping for moving a multi-layer selection as one bounding box.
 */
export function computeGroupSnapAdjustment(
  selectedParts: ImportedPricePart[],
  rawDeltaX: number,
  rawDeltaY: number,
  initialMap: Record<string, ClampedPartAdjustment>,
  artwork: ImportedArtwork,
  siblingParts: ImportedPricePart[],
  snapToGrid: boolean,
  hasBoxPrice?: boolean,
  expansionPlan?: ArtworkPriceExpansionPlan | null
): { deltaX: number; deltaY: number; guides: SnapGuides } {
  if (selectedParts.length === 0) {
    return { deltaX: rawDeltaX, deltaY: rawDeltaY, guides: { verticalX: null, horizontalY: null } };
  }
  let origLeft = Infinity;
  let origTop = Infinity;
  let origRight = -Infinity;
  let origBottom = -Infinity;
  for (const part of selectedParts) {
    const key = getPartKey(part);
    const init = initialMap[key] ?? clampPartAdjustment(part.adjustments);
    const eff = getEffectivePartBoundsInArtwork(
      { ...part, adjustments: init },
      artwork,
      hasBoxPrice,
      expansionPlan
    );
    origLeft = Math.min(origLeft, eff.left);
    origRight = Math.max(origRight, eff.right);
    origTop = Math.min(origTop, eff.top);
    origBottom = Math.max(origBottom, eff.bottom);
  }

  const w = artwork.canvas.width;
  const h = artwork.canvas.height;
  const candLeft = origLeft + rawDeltaX;
  const candRight = origRight + rawDeltaX;
  const candCx = (candLeft + candRight) / 2;
  const candTop = origTop + rawDeltaY;
  const candBottom = origBottom + rawDeltaY;
  const candCy = (candTop + candBottom) / 2;

  let bestDeltaX = rawDeltaX;
  let bestXDist = Infinity;
  let verticalX: number | null = null;

  const trySnapX = (currentCoord: number, targetCoord: number, threshold: number) => {
    const dist = Math.abs(targetCoord - currentCoord);
    if (dist <= threshold && dist < bestXDist) {
      bestXDist = dist;
      bestDeltaX = Math.round(rawDeltaX + (targetCoord - currentCoord));
      verticalX = targetCoord;
    }
  };

  let bestDeltaY = rawDeltaY;
  let bestYDist = Infinity;
  let horizontalY: number | null = null;

  const trySnapY = (currentCoord: number, targetCoord: number, threshold: number) => {
    const dist = Math.abs(targetCoord - currentCoord);
    if (dist <= threshold && dist < bestYDist) {
      bestYDist = dist;
      bestDeltaY = Math.round(rawDeltaY + (targetCoord - currentCoord));
      horizontalY = targetCoord;
    }
  };

  const centerThreshold = Math.max(8, Math.round(w * 0.012));
  trySnapX(candCx, w / 2, centerThreshold);
  trySnapY(candCy, h / 2, centerThreshold);

  const siblingThreshold = Math.max(6, Math.round(w * 0.009));
  for (const sib of siblingParts) {
    if (sib.hidden) continue;
    const sb = getEffectivePartBoundsInArtwork(sib, artwork, hasBoxPrice, expansionPlan);
    const sibCx = (sb.left + sb.right) / 2;
    const sibCy = (sb.top + sb.bottom) / 2;
    trySnapX(candCx, sibCx, siblingThreshold);
    trySnapX(candLeft, sb.left, siblingThreshold);
    trySnapX(candRight, sb.right, siblingThreshold);
    trySnapY(candCy, sibCy, siblingThreshold);
    trySnapY(candTop, sb.top, siblingThreshold);
    trySnapY(candBottom, sb.bottom, siblingThreshold);
  }

  if (snapToGrid) {
    const stepX = w / 12;
    const stepY = h / 16;
    const gridThreshold = Math.max(5, Math.round(w * 0.008));
    trySnapX(candCx, Math.round(candCx / stepX) * stepX, gridThreshold);
    trySnapY(candCy, Math.round(candCy / stepY) * stepY, gridThreshold);
  }

  return {
    deltaX: bestDeltaX,
    deltaY: bestDeltaY,
    guides: { verticalX, horizontalY },
  };
}

export function hasInvertedPsdPriceParts(artwork: ImportedArtwork): boolean {
  const wholePart = artwork.priceParts.find(item => item.role === 'whole');
  const fractionPart = artwork.priceParts.find(item => item.role === 'fraction');
  if (!wholePart || !fractionPart) return false;
  const wholeCenterX = (wholePart.bounds.left + wholePart.bounds.right) / 2;
  const fractionCenterX = (fractionPart.bounds.left + fractionPart.bounds.right) / 2;
  return wholeCenterX > fractionCenterX + 8;
}

export function normalizePsdPriceParts(artwork: ImportedArtwork): ImportedPricePart[] {
  if (!hasInvertedPsdPriceParts(artwork)) return artwork.priceParts;
  return artwork.priceParts.map(part => {
    if (part.role === 'whole') return { ...part, role: 'fraction' };
    if (part.role === 'fraction') return { ...part, role: 'whole' };
    return part;
  });
}

export function repairInvertedPsdArtwork(artwork: ImportedArtwork): {
  artwork: ImportedArtwork;
  correctedPriceCents: number | null;
} {
  const normalizedParts = normalizePsdPriceParts(artwork);
  const wholePart = normalizedParts.find(item => item.role === 'whole');
  const fractionPart = normalizedParts.find(item => item.role === 'fraction');
  const wholeRaw = (wholePart?.originalText ?? '').trim();
  const fractionRaw = (fractionPart?.originalText ?? '').trim();
  let correctedPriceCents: number | null = null;
  if (/^\d{1,6}$/.test(wholeRaw) && /^\d{1,2}$/.test(fractionRaw)) {
    correctedPriceCents = Number(wholeRaw) * 100 + Number(fractionRaw.padEnd(2, '0'));
  }
  return {
    artwork: {
      ...artwork,
      priceParts: normalizedParts,
    },
    correctedPriceCents,
  };
}

export type WholePriceAdjustment = {
  wholeText: string;
  originalRotDeg: number;
  originalSkewDeg: number;
  netCounterSkewDeg: number;
  rotateDeltaDeg: number;
  skewDeltaDeg: number;
  targetSkewDeg: number;
  normalized: boolean;
  normalizedTransform: [number, number, number, number, number, number] | null;
  safeLeftLimit: number;
  safeRightLimit: number;
  availableWidth: number;
  estimatedUnscaledWidth: number;
  requiredScale: number;
  horizontalScale: number;
  fitsWithinSafeLimit: boolean;
};

export function computeWholePriceAdjustment(
  artwork: ImportedArtwork,
  wholeInput: string
): WholePriceAdjustment {
  const wholeText = (wholeInput.replace(/\D/g, '') || '0').trim();
  const parts = normalizePsdPriceParts(artwork);
  const wholePart = parts.find(item => item.role === 'whole');
  const fractionPart = parts.find(item => item.role === 'fraction');
  const decimalPart = parts.find(item => item.role === 'decimal');
  const rulePart = parts.find(item => item.role === 'fractionRule');

  if (!wholePart) {
    return {
      wholeText,
      originalRotDeg: 0,
      originalSkewDeg: 0,
      netCounterSkewDeg: 0,
      rotateDeltaDeg: 0,
      skewDeltaDeg: 0,
      targetSkewDeg: 0,
      normalized: false,
      normalizedTransform: null,
      safeLeftLimit: 42,
      safeRightLimit: 560,
      availableWidth: 518,
      estimatedUnscaledWidth: 300,
      requiredScale: 1,
      horizontalScale: 1,
      fitsWithinSafeLimit: false,
    };
  }

  const b = wholePart.bounds;
  // Limites horizontais partilhados com a exportação PSD
  // (priceLayout.computeWholePriceLimits): a esquerda do obstáculo vem da
  // matriz transform, nunca do bounds inflado — antes a prévia usava
  // bounds.left dos centavos e comprimia onde a exportação não comprimia.
  const toObstacle = (part?: ImportedPricePart) =>
    part
      ? {
          text: (part.originalText ?? '').trim() || '99',
          fontSize: part.fontSize ?? 50,
          transform: part.transform ?? null,
          boundsLeft: part.bounds.left,
        }
      : null;
  const { safeLeftLimit, safeRightLimit, availableWidth } = computeWholePriceLimits({
    wholeLeft: b.left,
    wholeRight: b.right,
    obstacles: [toObstacle(decimalPart), toObstacle(fractionPart), toObstacle(rulePart)].filter(
      (o): o is NonNullable<typeof o> => o !== null
    ),
  });

  let originalRotDeg = 0;
  let originalSkewDeg = 0;
  let netCounterSkewDeg = 0;
  let rotateDeltaDeg = 0;
  let skewDeltaDeg = 0;
  let targetSkewDeg = 0;
  let normalized = false;
  let normalizedTransform: [number, number, number, number, number, number] | null = null;

  const fontSize = wholePart.fontSize ?? 50;
  let normXx = (b.bottom - b.top) / Math.max(1, fontSize);

  if (wholePart.transform && wholePart.transform.length === 6) {
    const [xx, xy, yx, yy, tx, ty] = wholePart.transform;
    const scaleX = Math.hypot(xx, xy);
    const rotRad = Math.atan2(xy, xx);
    originalRotDeg = (rotRad * 180) / Math.PI;
    originalSkewDeg = (Math.atan2(yx, yy) * 180) / Math.PI;
    netCounterSkewDeg = originalSkewDeg - originalRotDeg;

    const isRepeatedOnes = /^1{2,}$/.test(wholeText);
    // Correção 2026-12-29 (preço barato — "11" torto): a normalização dos
    // "uns" repetidos só atua quando a camada tem ROTAÇÃO relevante, que
    // era o caso que a regra corrigia (Guaraná Sukita, ~6,8°). Sem rotação,
    // o ramo antigo forçava o desvio para 15,6° mesmo em artes de desvio
    // baixo (Cenoura ~10,9°, Guaraná Lata ~5,8°), e o "11" passava a
    // inclinar bem mais que os centavos — o grupo quebrava. Sem rotação,
    // os "uns" agora seguem as mesmas regras dos demais preços.
    if (isRepeatedOnes && Math.abs(originalRotDeg) > 0.8) {
      rotateDeltaDeg = Math.abs(originalRotDeg) > 0.8 ? -originalRotDeg : 0;
      const skewAfterRot = originalSkewDeg - rotateDeltaDeg;
      targetSkewDeg = Math.min(17.5, Math.max(skewAfterRot, 15.6));
      skewDeltaDeg = targetSkewDeg - skewAfterRot;
      normalized = Math.abs(rotateDeltaDeg) > 0.1 || Math.abs(skewDeltaDeg) > 0.2;
    } else if (Math.abs(originalRotDeg) > 1.5) {
      rotateDeltaDeg = -originalRotDeg;
      const skewAfterRot = originalSkewDeg - rotateDeltaDeg;
      targetSkewDeg = Math.min(14.5, Math.max(7.5, skewAfterRot));
      skewDeltaDeg = targetSkewDeg - skewAfterRot;
      normalized = true;
    } else if (wholeText.length >= 2 && netCounterSkewDeg < 4.5 && originalSkewDeg > 0) {
      rotateDeltaDeg = Math.abs(originalRotDeg) > 0.8 ? -originalRotDeg : 0;
      const skewAfterRot = originalSkewDeg - rotateDeltaDeg;
      targetSkewDeg = 8.5;
      skewDeltaDeg = targetSkewDeg - skewAfterRot;
      normalized = true;
    } else {
      targetSkewDeg = originalSkewDeg;
    }

    if (normalized) {
      normXx = scaleX;
      const normXy = 0;
      const normYy = yy * Math.cos(rotRad) - yx * Math.sin(rotRad);
      const normYx = normYy * Math.tan((targetSkewDeg * Math.PI) / 180);
      normalizedTransform = [normXx, normXy, normYx, normYy, tx, ty];
    } else {
      normXx = scaleX;
      normalizedTransform = [xx, xy, yx, yy, tx, ty];
    }
  }

  const origDigits = Math.max(1, (wholePart.originalText ?? '').trim().length);
  const origBoxWidth = Math.max(120, b.right - b.left);
  let estimatedUnscaledWidth: number;
  if (wholeText.length <= origDigits && !normalized) {
    estimatedUnscaledWidth = origBoxWidth;
  } else {
    // Para artes sem transform (ex.: mock nos testes unitários), estima a largura com base na altura da caixa
    const actualBoxHeight = Math.max(1, b.bottom - b.top);
    const rawCharHeight = wholePart.transform ? fontSize * normXx : actualBoxHeight;
    const charHeight = (rawCharHeight > actualBoxHeight * 1.5) ? actualBoxHeight * 1.25 : rawCharHeight;
    let localUnits = 0;
    for (const ch of wholeText) {
      localUnits += ch === '1' ? 0.36 : 0.52;
    }
    estimatedUnscaledWidth = localUnits * charHeight;
  }

  const requiredScale =
    estimatedUnscaledWidth > availableWidth ? availableWidth / estimatedUnscaledWidth : 1;
  const fitsWithinSafeLimit = requiredScale >= MIN_SAFE_HORIZONTAL_SCALE;
  const horizontalScale = Math.max(MIN_SAFE_HORIZONTAL_SCALE, Math.min(1, requiredScale));

  return {
    wholeText,
    originalRotDeg,
    originalSkewDeg,
    netCounterSkewDeg,
    rotateDeltaDeg,
    skewDeltaDeg,
    targetSkewDeg,
    normalized,
    normalizedTransform,
    safeLeftLimit,
    safeRightLimit,
    availableWidth,
    estimatedUnscaledWidth,
    requiredScale,
    horizontalScale,
    fitsWithinSafeLimit,
  };
}

export function importedPriceWarning(artwork: ImportedArtwork, price: string): string {
  const whole = sanitizePrice(price).whole;
  const parts = normalizePsdPriceParts(artwork);
  const part = parts.find(item => item.role === 'whole');
  if (!part) return 'Mapeamento de reais ausente.';
  const origDigits = Math.max(1, (part.originalText ?? '').trim().length);
  // Preços comuns do varejo com até 2 dígitos na parte inteira (ex: R$ 0,99 até R$ 99,99)
  // são perfeitamente acomodados pela escala proporcional e nunca devem ser bloqueados
  if (whole.length <= 2) {
    return '';
  }
  if (whole.length > 2 && whole.length > origDigits) {
    const available = Math.max(part.bounds.right - part.bounds.left, part.bounds.right - 24);
    const perDigitWidth = (part.bounds.bottom - part.bounds.top) * 0.62;
    const estimated = whole.length * perDigitWidth;
    if (estimated > available / 0.64) {
      return 'O valor é largo demais para a área mapeada. Reduza os dígitos ou prepare a arte.';
    }
  }
  const adjustment = computeWholePriceAdjustment(artwork, whole);
  if (!adjustment.fitsWithinSafeLimit) {
    return 'O valor é largo demais para a área mapeada. Reduza os dígitos ou prepare a arte.';
  }
  return '';
}

export type DynamicPosterTexts = {
  category?: string;
  name?: string;
  complement?: string;
  unit?: string;
  hasBoxPrice?: boolean;
  boxQuantity?: number;
  boxUnitLabel?: string;
  boxPrice?: string;
  boxPackageType?: 'caixa' | 'fardo';
  boxPackageLabel?: string;
  unitBadgeMode?: 'auto' | 'un' | 'text';
  productImage?: { dataUrl: string; fileName?: string; bounds?: { left: number; top: number; right: number; bottom: number } };
  /**
   * Comando explícito do usuário ("Expandir preços" no documento): força
   * a expansão horizontal dos conjuntos mesmo sem edição de dados. Sem
   * ele, a regra só atua quando o preço difere do texto original da arte.
   */
  forcePriceExpansion?: boolean;
  showSurgicalGuides?: boolean;
  /** Preview-only Photoshop-style alignment grid (never set during print/PNG export). */
  showGrid?: boolean;
  /** Preview-only selected layer key (`role:layerId`) for interactive move/resize handles. */
  selectedPartKey?: string | null;
  /** Preview-only multi-selected layer keys (`role:layerId[]`) for marquee / group transform. */
  selectedPartKeys?: string[] | null;
  /** Preview-only Photoshop-style marquee selection rectangle while dragging. */
  marqueePreview?: MarqueePreview | null;
  /** Preview-only magnetic snap guide lines shown while dragging a layer. */
  activeSnapGuides?: SnapGuides | null;
  /** Preview-only floating transform readout badge (e.g. "L: 69% · A: 100% · 9,75 cm"). */
  transformReadout?: { x: number; y: number; text: string } | null;
};

export async function drawImported(
  canvas: HTMLCanvasElement,
  artwork: ImportedArtwork,
  price: string,
  outputWidth = 886,
  outputHeight = 1260,
  validityText?: string,
  dynamicTexts?: DynamicPosterTexts,
  preparedPlan?: PreparedPosterRenderPlan
) {
  const finalWidth = preparedPlan?.outputWidth ?? outputWidth;
  const finalHeight = preparedPlan?.outputHeight ?? outputHeight;
  if (canvas.width !== finalWidth) canvas.width = finalWidth;
  if (canvas.height !== finalHeight) canvas.height = finalHeight;
  canvas.classList?.add(VALIDITY_TEXT_CLASS);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas indisponível.');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, finalWidth, finalHeight);
  const scale =
    preparedPlan?.scale ?? Math.min(finalWidth / artwork.canvas.width, finalHeight / artwork.canvas.height);
  const offsetX = preparedPlan?.offsetX ?? (finalWidth - artwork.canvas.width * scale) / 2;
  const offsetY = preparedPlan?.offsetY ?? (finalHeight - artwork.canvas.height * scale) / 2;
  // Modo Destaque mantém fundo branco limpo (sem cabeçalho/arte estática) para economizar tinta em papel amarelo liso
  if (artwork.posterModel !== 'destaque') {
    const background = await loadImage(artwork.staticBackground);
    context.drawImage(background, offsetX, offsetY, artwork.canvas.width * scale, artwork.canvas.height * scale);
  }
  await ensurePosterFontsLoaded(scale);
  const { whole, fraction } = preparedPlan
    ? { whole: preparedPlan.whole, fraction: preparedPlan.fraction }
    : sanitizePrice(price);
  const parts = preparedPlan?.normalizedPriceParts ?? normalizePsdPriceParts(artwork);
  // Override de traçado definido no app (strokeSizeOverride) aplicado só
  // às partes de texto do modelo; sem override, é o array original.
  const templateParts = withEffectiveStrokes(preparedPlan?.templateParts ?? artwork.templateParts ?? []);
  const rawExtraParts =
    artwork.posterModel === 'destaque'
      ? await resolveDestaqueExtraPartsAsync(artwork)
      : (artwork.extraParts ?? []).filter(
          p => !isVirtualProductImageLayerId(p.layerId) && !isVirtualDestaqueDividerLayerId(p.layerId)
        );
  const extraParts = preparedPlan?.extraParts
    ? rawExtraParts.map(orig => {
        const clamped = preparedPlan.extraParts.find(ep => ep.layerId === orig.layerId);
        return clamped ? { ...orig, adjustments: clamped.adjustments } : orig;
      })
    : rawExtraParts;
  const wholeAdjustment = preparedPlan?.wholeAdjustment ?? computeWholePriceAdjustment(artwork, whole);
  // Expansão horizontal dos conjuntos de preço (regra 2026-12-11): plano
  // único para esta renderização, calculado da geometria do artwork — a
  // exportação PSD calcula o mesmo plano da geometria original e aplica o
  // mesmo fator nas camadas (espelho prévia = PSD).
  const expansionPlan = computeArtworkExpansionPlan(artwork, dynamicTexts, whole, fraction, context);

  // Pré-carrega imagens raster de camadas extras visíveis (ex.: selo UN, logotipos, divisor raster)
  const loadedExtraImages = new Map<string, HTMLImageElement>();
  for (const extra of extraParts) {
    if (extra.role === 'extraGraphic' && !extra.hidden && extra.imageDataUrl) {
      try {
        loadedExtraImages.set(extra.layerId, await loadImage(extra.imageDataUrl));
      } catch {
        // Ignora imagem extra inválida sem interromper o desenho
      }
    }
  }

  const productImagePart = buildDynamicProductImagePart(artwork, dynamicTexts?.productImage);
  let loadedProductImg: HTMLImageElement | null = null;
  if (dynamicTexts?.productImage?.dataUrl && !productImagePart?.hidden) {
    try {
      loadedProductImg = await loadImage(dynamicTexts.productImage.dataUrl);
    } catch {
      loadedProductImg = null;
    }
  }

  context.save();
  context.translate(offsetX, offsetY);
  context.scale(scale, scale);

  if (loadedProductImg && productImagePart && !productImagePart.hidden) {
    context.save();
    applyPartAdjustmentTransform(context, productImagePart);
    drawProductImageAutoFit(context, artwork, loadedProductImg, dynamicTexts?.productImage?.bounds);
    context.restore();
  }

  for (const extra of extraParts) {
    if (extra.hidden) continue;
    if (extra.role === 'extraGraphic') {
      const img = loadedExtraImages.get(extra.layerId);
      if (img) {
        const b = extra.bounds;
        context.save();
        const layoutTransform = getPartLayoutTransform(extra, artwork, dynamicTexts?.hasBoxPrice);
        if (layoutTransform) {
          context.translate(layoutTransform.centerX, layoutTransform.effectiveCenterY);
          context.scale(layoutTransform.scale, layoutTransform.scale);
          context.translate(-layoutTransform.centerX, -layoutTransform.origCenterY);
        }
        applyPartAdjustmentTransform(context, extra);
        if (extra.shadow && (extra.shadow.dx !== 0 || extra.shadow.dy !== 0)) {
          context.shadowOffsetX = extra.shadow.dx;
          context.shadowOffsetY = extra.shadow.dy;
          context.shadowBlur = extra.shadow.blur ?? 0;
          context.shadowColor = extra.shadow.color || '#000000';
        }
        context.drawImage(img, b.left, b.top, Math.max(1, b.right - b.left), Math.max(1, b.bottom - b.top));
        context.restore();
      }
      continue;
    }
    drawPart(context, extra, whole, fraction, wholeAdjustment, validityText, dynamicTexts, artwork, canvas, expansionPlan);
  }

  for (const part of parts) {
    drawPart(context, part, whole, fraction, wholeAdjustment, validityText, dynamicTexts, artwork, canvas, expansionPlan);
  }
  if (templateParts.length > 0) {
    for (const part of templateParts) {
      drawPart(context, part, whole, fraction, wholeAdjustment, validityText, dynamicTexts, artwork, canvas, expansionPlan);
    }
  }

  const hasNativeBoxLayers =
    preparedPlan?.hasNativeBoxLayers ??
    Boolean(artwork.layers?.some(l => l.visible && /caixa\s+com|fardo\s+com/i.test(l.text ?? l.name)));
  const nativeBoxParts = (preparedPlan?.boxParts ?? artwork.boxParts ?? []).filter(
    p => !isVirtualBoxLayerId(p.layerId)
  );
  let activeBoxPartsForOverlay: ImportedPricePart[] = [];

  if (nativeBoxParts.length > 0) {
    if (dynamicTexts?.hasBoxPrice !== false) {
      for (const boxPart of nativeBoxParts) {
        drawPart(context, boxPart, whole, fraction, wholeAdjustment, validityText, dynamicTexts, artwork, canvas, expansionPlan);
      }
      activeBoxPartsForOverlay = nativeBoxParts;
    }
  } else if (dynamicTexts?.hasBoxPrice && dynamicTexts?.boxPrice && !hasNativeBoxLayers) {
    activeBoxPartsForOverlay = drawBoxPriceSection(
      context,
      artwork,
      dynamicTexts.boxPrice,
      dynamicTexts.boxQuantity ?? 12,
      dynamicTexts.boxUnitLabel ?? 'UND.',
      dynamicTexts.boxPackageType ?? 'caixa',
      dynamicTexts.boxPackageLabel,
      expansionPlan
    );
  } else if (artwork.posterModel === 'vencimento' && !artworkHasNativeVencimentoFooter(artwork)) {
    drawVencimentoFooterSection(context, artwork, validityText);
  }
  // Cartaz de oferta com camada "OFERTA VÁLIDA ATÉ": rodapé de vencimento
  // (faixa + linha + "VENCIMENTO <data>", SEM avisos) no lugar do texto
  // solto, que drawPart já suprimiu acima. Desenhado depois das seções de
  // caixa, na mesma posição de rodapé do modelo Vencimento.
  const ofertaValidityFooterDate = resolveOfertaValidityFooterDate(artwork, validityText);
  if (ofertaValidityFooterDate) {
    drawVencimentoFooterSection(context, artwork, validityText, {
      showWarnings: false,
      dateOverride: ofertaValidityFooterDate,
    });
  }
  // Modelo Scantech em PSD personalizado SEM camada de validade
  // (correção 2026-12-22, caso Achocolatado do Lucas): a troca de modelo
  // preserva a arte importada e ela pode não ter parte `validity` — sem a
  // camada, o drawPart nunca desenha a linha. A seção dinâmica abaixo
  // cobre esse buraco com a geometria do template oficial; quando a parte
  // nativa existe (documentos de template), ela desenha e a seção NÃO
  // pode duplicar a linha.
  if (artwork.posterModel === 'scantech' && !artworkHasValidityPart(artwork)) {
    drawScantechValiditySection(context, artwork, validityText);
  }
  if (dynamicTexts?.showGrid) {
    drawAlignmentGrid(context, artwork);
  }
  if (dynamicTexts?.activeSnapGuides) {
    drawSnapGuides(context, artwork, dynamicTexts.activeSnapGuides);
  }
  const allDrawableParts = [
    ...parts,
    ...templateParts,
    ...extraParts,
    ...(productImagePart ? [productImagePart] : []),
    ...activeBoxPartsForOverlay,
  ];
  const activeSelectedKeys =
    dynamicTexts?.selectedPartKeys && dynamicTexts.selectedPartKeys.length > 0
      ? dynamicTexts.selectedPartKeys
      : dynamicTexts?.selectedPartKey
        ? [dynamicTexts.selectedPartKey]
        : [];
  if (activeSelectedKeys.length > 0) {
    const keySet = new Set(activeSelectedKeys);
    const selectedParts = allDrawableParts.filter(p => keySet.has(getPartKey(p)));
    if (selectedParts.length === 1) {
      drawSelectedPartOverlay(context, selectedParts[0], artwork, dynamicTexts, expansionPlan);
    } else if (selectedParts.length > 1) {
      drawMultiSelectedPartsOverlay(context, selectedParts, artwork, dynamicTexts, expansionPlan);
    }
  }
  if (dynamicTexts?.marqueePreview) {
    drawMarqueeOverlay(context, dynamicTexts.marqueePreview, allDrawableParts, artwork, dynamicTexts, expansionPlan);
  }
  if (dynamicTexts?.transformReadout) {
    drawTransformReadout(context, dynamicTexts.transformReadout, artwork);
  }
  if (dynamicTexts?.showSurgicalGuides) {
    drawSurgicalGuides(context, artwork, dynamicTexts);
  }
  context.restore();
}

function drawSnapGuides(
  context: CanvasRenderingContext2D,
  artwork: ImportedArtwork,
  guides: SnapGuides
) {
  if (guides.verticalX === null && guides.horizontalY === null) return;
  const w = artwork.canvas.width;
  const h = artwork.canvas.height;
  context.save();
  context.strokeStyle = '#e11d48';
  context.lineWidth = Math.max(2, w * 0.0022);
  context.setLineDash([8, 5]);
  if (guides.verticalX !== null) {
    const x = Math.round(guides.verticalX) + 0.5;
    context.beginPath();
    context.moveTo(x, 0);
    context.lineTo(x, h);
    context.stroke();
  }
  if (guides.horizontalY !== null) {
    const y = Math.round(guides.horizontalY) + 0.5;
    context.beginPath();
    context.moveTo(0, y);
    context.lineTo(w, y);
    context.stroke();
  }
  context.restore();
}

function drawAlignmentGrid(context: CanvasRenderingContext2D, artwork: ImportedArtwork) {
  const w = artwork.canvas.width;
  const h = artwork.canvas.height;
  const cols = 12;
  const rows = 16;
  const stepX = w / cols;
  const stepY = h / rows;

  context.save();
  context.strokeStyle = 'rgba(37, 99, 235, 0.24)';
  context.lineWidth = Math.max(1, w * 0.0012);
  context.setLineDash([]);

  for (let i = 1; i < cols; i++) {
    const x = Math.round(i * stepX) + 0.5;
    context.beginPath();
    context.moveTo(x, 0);
    context.lineTo(x, h);
    context.stroke();
  }
  for (let j = 1; j < rows; j++) {
    const y = Math.round(j * stepY) + 0.5;
    context.beginPath();
    context.moveTo(0, y);
    context.lineTo(w, y);
    context.stroke();
  }

  // Center crosshair lines for quick centering of prices and titles
  context.strokeStyle = 'rgba(37, 99, 235, 0.52)';
  context.lineWidth = Math.max(1.5, w * 0.0018);
  context.setLineDash([8, 6]);
  context.beginPath();
  context.moveTo(w / 2, 0);
  context.lineTo(w / 2, h);
  context.moveTo(0, h / 2);
  context.lineTo(w, h / 2);
  context.stroke();
  context.restore();
}

function drawRotateHandleKnob(
  context: CanvasRenderingContext2D,
  box: { left: number; top: number; right: number; bottom: number },
  canvasWidth: number,
  canvasHeight: number
) {
  const geom = getRotateHandleGeometry(box, canvasWidth, canvasHeight);
  context.save();
  context.strokeStyle = '#2563eb';
  context.lineWidth = 2.5;
  context.setLineDash([]);
  context.beginPath();
  context.moveTo(geom.stemStartX, geom.stemStartY);
  context.lineTo(geom.knobX, geom.knobY);
  context.stroke();

  context.beginPath();
  context.arc(geom.knobX, geom.knobY, geom.knobRadius, 0, Math.PI * 2);
  context.fillStyle = '#ffffff';
  context.fill();
  context.strokeStyle = '#2563eb';
  context.lineWidth = 2.5;
  context.stroke();

  // Curved rotation arrow icon inside the knob
  const iconR = geom.knobRadius * 0.5;
  context.beginPath();
  context.arc(geom.knobX, geom.knobY, iconR, -Math.PI * 0.75, Math.PI * 0.65);
  context.strokeStyle = '#2563eb';
  context.lineWidth = Math.max(1.8, geom.knobRadius * 0.17);
  context.lineCap = 'round';
  context.stroke();

  // Tiny arrowhead
  const endAngle = Math.PI * 0.65;
  const ax = geom.knobX + Math.cos(endAngle) * iconR;
  const ay = geom.knobY + Math.sin(endAngle) * iconR;
  const arrowSize = Math.max(3.5, geom.knobRadius * 0.34);
  context.beginPath();
  context.moveTo(ax, ay);
  context.lineTo(ax + arrowSize * 0.85, ay - arrowSize * 0.25);
  context.moveTo(ax, ay);
  context.lineTo(ax - arrowSize * 0.1, ay - arrowSize * 0.9);
  context.stroke();
  context.restore();
}

function drawSelectedPartOverlay(
  context: CanvasRenderingContext2D,
  part: ImportedPricePart,
  artwork: ImportedArtwork,
  dynamicTexts?: DynamicPosterTexts,
  expansionPlan?: ArtworkPriceExpansionPlan | null
) {
  const box = getUnrotatedPartBoxInArtwork(part, artwork, dynamicTexts?.hasBoxPrice, expansionPlan);
  const effAabb = getEffectivePartBoundsInArtwork(part, artwork, dynamicTexts?.hasBoxPrice, expansionPlan);
  const pad = Math.max(4, artwork.canvas.width * 0.006);
  const left = box.left - pad;
  const top = box.top - pad;
  const right = box.right + pad;
  const bottom = box.bottom + pad;
  const width = Math.max(16, right - left);
  const height = Math.max(16, bottom - top);
  const handleSize = Math.max(14, Math.round(artwork.canvas.width * 0.018));

  context.save();
  if (box.rotation !== 0) {
    context.translate(box.cx, box.cy);
    context.rotate((box.rotation * Math.PI) / 180);
    context.translate(-box.cx, -box.cy);
  }

  // Selection outline
  context.strokeStyle = '#2563eb';
  context.lineWidth = Math.max(2.5, artwork.canvas.width * 0.003);
  context.setLineDash([10, 6]);
  context.strokeRect(left, top, width, height);
  context.setLineDash([]);

  // Interactive 4 mid-edge handles (Largura L / Altura A independente) + 4 corner handles
  const midHandleSize = Math.max(12, Math.round(handleSize * 0.85));
  const midEdges = [
    [left + width / 2, top],
    [left + width / 2, top + height],
    [left, top + height / 2],
    [left + width, top + height / 2],
  ];
  for (const [mx, my] of midEdges) {
    context.fillStyle = '#ffffff';
    context.fillRect(mx - midHandleSize / 2, my - midHandleSize / 2, midHandleSize, midHandleSize);
    context.strokeStyle = '#2563eb';
    context.lineWidth = 2.5;
    context.strokeRect(mx - midHandleSize / 2, my - midHandleSize / 2, midHandleSize, midHandleSize);
  }

  const interactiveCorners = [
    [left, top],
    [left + width, top],
    [left, top + height],
    [left + width, top + height],
  ];
  for (const [cx, cy] of interactiveCorners) {
    context.fillStyle = '#2563eb';
    context.fillRect(cx - handleSize / 2, cy - handleSize / 2, handleSize, handleSize);
    context.strokeStyle = '#ffffff';
    context.lineWidth = 2.5;
    context.strokeRect(cx - handleSize / 2, cy - handleSize / 2, handleSize, handleSize);
  }

  // Interactive rotation knob handle
  drawRotateHandleKnob(
    context,
    { left, top, right, bottom },
    artwork.canvas.width,
    artwork.canvas.height
  );

  context.restore();

  // Label tag above selection (kept upright for clean readability)
  context.save();
  const baseLabel = getPartDisplayLabel(part);
  const label = box.rotation !== 0 ? `${baseLabel} · ${box.rotation}°` : baseLabel;
  const tagFontPx = Math.max(16, Math.round(artwork.canvas.width * 0.02));
  context.font = `700 ${tagFontPx}px Arial, sans-serif`;
  const tagTextW = context.measureText(label).width;
  const tagH = tagFontPx + 10;
  const tagX = Math.max(4, Math.min(effAabb.left - pad, artwork.canvas.width - tagTextW - 20));
  const tagY = Math.max(4, effAabb.top - pad - tagH - 4);
  context.fillStyle = '#2563eb';
  context.fillRect(tagX, tagY, tagTextW + 16, tagH);
  context.fillStyle = '#ffffff';
  context.textBaseline = 'middle';
  context.textAlign = 'left';
  context.fillText(label, tagX + 8, tagY + tagH / 2);

  context.restore();
}

function drawMultiSelectedPartsOverlay(
  context: CanvasRenderingContext2D,
  selectedParts: ImportedPricePart[],
  artwork: ImportedArtwork,
  dynamicTexts?: DynamicPosterTexts,
  expansionPlan?: ArtworkPriceExpansionPlan | null
) {
  const union = getUnionPartBounds(selectedParts, artwork, dynamicTexts?.hasBoxPrice, expansionPlan);
  if (!union) return;
  const pad = Math.max(4, artwork.canvas.width * 0.006);
  const left = union.left - pad;
  const top = union.top - pad;
  const right = union.right + pad;
  const bottom = union.bottom + pad;
  const width = Math.max(16, right - left);
  const height = Math.max(16, bottom - top);
  const handleSize = Math.max(14, Math.round(artwork.canvas.width * 0.018));

  context.save();

  // 1. Subtle individual layer outlines inside the group
  for (const part of selectedParts) {
    const eff = getEffectivePartBoundsInArtwork(part, artwork, dynamicTexts?.hasBoxPrice, expansionPlan);
    context.fillStyle = 'rgba(37, 99, 235, 0.07)';
    context.fillRect(eff.left, eff.top, eff.right - eff.left, eff.bottom - eff.top);
    context.strokeStyle = 'rgba(37, 99, 235, 0.55)';
    context.lineWidth = Math.max(1.5, artwork.canvas.width * 0.0018);
    context.setLineDash([6, 4]);
    context.strokeRect(eff.left, eff.top, eff.right - eff.left, eff.bottom - eff.top);
  }

  // 2. Unified group bounding box
  context.strokeStyle = '#2563eb';
  context.lineWidth = Math.max(2.5, artwork.canvas.width * 0.003);
  context.setLineDash([10, 6]);
  context.strokeRect(left, top, width, height);
  context.setLineDash([]);

  // Interactive 4 mid-edge handles (Largura L / Altura A independente em grupo)
  const midHandleSize = Math.max(12, Math.round(handleSize * 0.85));
  const midEdges = [
    [left + width / 2, top],
    [left + width / 2, top + height],
    [left, top + height / 2],
    [left + width, top + height / 2],
  ];
  for (const [mx, my] of midEdges) {
    context.fillStyle = '#ffffff';
    context.fillRect(mx - midHandleSize / 2, my - midHandleSize / 2, midHandleSize, midHandleSize);
    context.strokeStyle = '#2563eb';
    context.lineWidth = 2.5;
    context.strokeRect(mx - midHandleSize / 2, my - midHandleSize / 2, midHandleSize, midHandleSize);
  }

  // Interactive 4 corner resize handles
  const corners = [
    [left, top],
    [left + width, top],
    [left, top + height],
    [left + width, top + height],
  ];
  for (const [cx, cy] of corners) {
    context.fillStyle = '#2563eb';
    context.fillRect(cx - handleSize / 2, cy - handleSize / 2, handleSize, handleSize);
    context.strokeStyle = '#ffffff';
    context.lineWidth = 2.5;
    context.strokeRect(cx - handleSize / 2, cy - handleSize / 2, handleSize, handleSize);
  }

  // Group rotation handle
  drawRotateHandleKnob(
    context,
    { left, top, right, bottom },
    artwork.canvas.width,
    artwork.canvas.height
  );

  // Group label pill
  const names = selectedParts.map(p => getPartDisplayLabel(p));
  const summary =
    names.length <= 3
      ? `${names.length} camadas: ${names.join(' + ')}`
      : `${names.length} camadas selecionadas`;
  const tagFontPx = Math.max(15, Math.round(artwork.canvas.width * 0.019));
  context.font = `700 ${tagFontPx}px Arial, sans-serif`;
  const tagTextW = context.measureText(summary).width;
  const tagH = tagFontPx + 10;
  const tagY = Math.max(4, top - tagH - 4);
  const tagX = Math.max(4, Math.min(left, artwork.canvas.width - tagTextW - 20));
  context.fillStyle = '#1d4ed8';
  context.fillRect(tagX, tagY, tagTextW + 16, tagH);
  context.fillStyle = '#ffffff';
  context.textBaseline = 'middle';
  context.textAlign = 'left';
  context.fillText(summary, tagX + 8, tagY + tagH / 2);

  context.restore();
}

function drawTransformReadout(
  context: CanvasRenderingContext2D,
  readout: { x: number; y: number; text: string },
  artwork: ImportedArtwork
) {
  context.save();
  const fontPx = Math.max(15, Math.round(artwork.canvas.width * 0.019));
  context.font = `700 ${fontPx}px Arial, sans-serif`;
  const textW = context.measureText(readout.text).width;
  const padX = 12;
  const boxW = textW + padX * 2;
  const boxH = fontPx + 14;
  const bx = Math.max(8, Math.min(artwork.canvas.width - boxW - 8, readout.x + 16));
  const by = Math.max(8, Math.min(artwork.canvas.height - boxH - 8, readout.y - boxH - 12));
  context.fillStyle = 'rgba(15, 23, 42, 0.92)';
  context.fillRect(bx, by, boxW, boxH);
  context.strokeStyle = 'rgba(96, 165, 250, 0.85)';
  context.lineWidth = 1.5;
  context.strokeRect(bx, by, boxW, boxH);
  context.fillStyle = '#f8fafc';
  context.textAlign = 'left';
  context.textBaseline = 'middle';
  context.fillText(readout.text, bx + padX, by + boxH / 2);
  context.restore();
}

function drawMarqueeOverlay(
  context: CanvasRenderingContext2D,
  marquee: MarqueePreview,
  allParts: ImportedPricePart[],
  artwork: ImportedArtwork,
  dynamicTexts?: DynamicPosterTexts,
  expansionPlan?: ArtworkPriceExpansionPlan | null
) {
  const rect = normalizeArtworkRect(
    marquee.rect.left,
    marquee.rect.top,
    marquee.rect.right,
    marquee.rect.bottom
  );
  const w = rect.right - rect.left;
  const h = rect.bottom - rect.top;
  if (w < 2 && h < 2) return;

  context.save();

  // Live highlight on every visible layer currently touched by the marquee box
  const visibleParts = allParts.filter(part => !part.hidden);
  const intersecting = getPartsIntersectingRect(visibleParts, rect, artwork, dynamicTexts?.hasBoxPrice, expansionPlan);
  for (const part of intersecting) {
    const eff = getEffectivePartBoundsInArtwork(part, artwork, dynamicTexts?.hasBoxPrice, expansionPlan);
    context.fillStyle = 'rgba(37, 99, 235, 0.12)';
    context.fillRect(eff.left, eff.top, eff.right - eff.left, eff.bottom - eff.top);
    context.strokeStyle = 'rgba(37, 99, 235, 0.85)';
    context.lineWidth = Math.max(2, artwork.canvas.width * 0.0022);
    context.setLineDash([6, 4]);
    context.strokeRect(eff.left, eff.top, eff.right - eff.left, eff.bottom - eff.top);
  }

  // Photoshop-style crisp dashed marquee rectangle
  context.fillStyle = 'rgba(37, 99, 235, 0.1)';
  context.fillRect(rect.left, rect.top, w, h);

  context.lineWidth = Math.max(2, artwork.canvas.width * 0.0022);
  context.strokeStyle = '#ffffff';
  context.setLineDash([]);
  context.strokeRect(rect.left, rect.top, w, h);

  context.strokeStyle = '#1e293b';
  context.setLineDash([8, 6]);
  context.strokeRect(rect.left, rect.top, w, h);
  context.setLineDash([]);

  // Floating dimension + matched-layer counter badge (like Photoshop's W/H HUD)
  const dimText =
    typeof marquee.widthCm === 'number' && typeof marquee.heightCm === 'number'
      ? `L: ${marquee.widthCm.toFixed(1).replace('.', ',')} cm · A: ${marquee.heightCm.toFixed(1).replace('.', ',')} cm`
      : `${Math.round(w)} × ${Math.round(h)} px`;
  const countText =
    intersecting.length === 1
      ? '1 camada'
      : intersecting.length > 1
        ? `${intersecting.length} camadas`
        : 'Nenhuma camada';
  const hudText = `${dimText} · ${countText}`;
  const hudFontPx = Math.max(14, Math.round(artwork.canvas.width * 0.017));
  context.font = `600 ${hudFontPx}px Arial, sans-serif`;
  const textW = context.measureText(hudText).width;
  const hudW = textW + 18;
  const hudH = hudFontPx + 12;
  const hudX = Math.max(6, Math.min(rect.right + 8, artwork.canvas.width - hudW - 6));
  const hudY = Math.max(6, Math.min(rect.bottom + 8, artwork.canvas.height - hudH - 6));

  context.fillStyle = 'rgba(15, 23, 42, 0.9)';
  context.fillRect(hudX, hudY, hudW, hudH);
  context.strokeStyle = 'rgba(148, 163, 184, 0.45)';
  context.lineWidth = 1.5;
  context.strokeRect(hudX, hudY, hudW, hudH);
  context.fillStyle = '#f8fafc';
  context.textBaseline = 'middle';
  context.textAlign = 'left';
  context.fillText(hudText, hudX + 9, hudY + hudH / 2);

  context.restore();
}

function drawProductImageAutoFit(
  context: CanvasRenderingContext2D,
  artwork: ImportedArtwork,
  img: HTMLImageElement,
  customBounds?: { left: number; top: number; right: number; bottom: number }
) {
  const canvasW = artwork.canvas.width;
  const canvasH = artwork.canvas.height;
  const zone = customBounds || {
    left: Math.round(canvasW * 0.18),
    top: Math.round(canvasH * 0.28),
    right: Math.round(canvasW * 0.82),
    bottom: Math.round(canvasH * 0.58),
  };
  const zoneW = zone.right - zone.left;
  const zoneH = zone.bottom - zone.top;
  const fitScale = Math.min(zoneW / img.width, zoneH / img.height);
  const drawW = img.width * fitScale;
  const drawH = img.height * fitScale;
  const drawX = zone.left + (zoneW - drawW) / 2;
  const drawY = zone.top + (zoneH - drawH) / 2;

  context.save();
  context.drawImage(img, drawX, drawY, drawW, drawH);
  context.restore();
}

function drawSurgicalGuides(
  context: CanvasRenderingContext2D,
  artwork: ImportedArtwork,
  dynamicTexts?: DynamicPosterTexts
) {
  const canvasW = artwork.canvas.width;
  const canvasH = artwork.canvas.height;
  context.save();

  // 1. ZONA VERMELHA - LOCK_Fundo_Marca (Bloqueada / Identidade Visual)
  const lockZone = { left: 16, top: 16, right: canvasW - 16, bottom: Math.round(canvasH * 0.16) };
  context.strokeStyle = 'rgba(239, 68, 68, 0.85)';
  context.lineWidth = 4;
  context.setLineDash([]);
  context.strokeRect(lockZone.left, lockZone.top, lockZone.right - lockZone.left, lockZone.bottom - lockZone.top);

  // Tag Bloqueado
  context.fillStyle = '#ef4444';
  context.fillRect(lockZone.left, lockZone.top, 140, 32);
  context.fillStyle = '#ffffff';
  context.font = '700 16px sans-serif';
  context.fillText('🔒 BLOQUEADO', lockZone.left + 10, lockZone.top + 22);

  // 2. ZONA VERDE - EDIT_Titulo_Produto
  const titlePart = artwork.templateParts?.find(p => p.role === 'title');
  const titleZone = titlePart ? titlePart.bounds : {
    left: Math.round(canvasW * 0.08),
    top: Math.round(canvasH * 0.17),
    right: Math.round(canvasW * 0.92),
    bottom: Math.round(canvasH * 0.28),
  };
  context.strokeStyle = '#22c55e';
  context.lineWidth = 3;
  context.setLineDash([8, 6]);
  context.strokeRect(titleZone.left, titleZone.top, titleZone.right - titleZone.left, titleZone.bottom - titleZone.top);

  // Tag Editável no Título
  context.setLineDash([]);
  context.fillStyle = '#22c55e';
  context.fillRect(titleZone.right - 100, Math.max(0, titleZone.top - 28), 100, 28);
  context.fillStyle = '#ffffff';
  context.font = '700 14px sans-serif';
  context.fillText('EDITÁVEL', titleZone.right - 88, Math.max(0, titleZone.top - 9));

  // 3. ZONA VERDE - EDIT_Foto_Produto (Packshot com alças)
  const photoZone = dynamicTexts?.productImage?.bounds || {
    left: Math.round(canvasW * 0.18),
    top: Math.round(canvasH * 0.29),
    right: Math.round(canvasW * 0.82),
    bottom: Math.round(canvasH * 0.58),
  };
  context.strokeStyle = '#22c55e';
  context.lineWidth = 2.5;
  context.setLineDash([]);
  context.strokeRect(photoZone.left, photoZone.top, photoZone.right - photoZone.left, photoZone.bottom - photoZone.top);

  // Alças de ajuste nos cantos (Handles)
  const handleSize = 12;
  const drawHandle = (x: number, y: number) => {
    context.fillStyle = '#ffffff';
    context.fillRect(x - handleSize / 2, y - handleSize / 2, handleSize, handleSize);
    context.strokeStyle = '#22c55e';
    context.lineWidth = 2;
    context.strokeRect(x - handleSize / 2, y - handleSize / 2, handleSize, handleSize);
  };
  drawHandle(photoZone.left, photoZone.top);
  drawHandle(photoZone.right, photoZone.top);
  drawHandle(photoZone.left, photoZone.bottom);
  drawHandle(photoZone.right, photoZone.bottom);
  drawHandle((photoZone.left + photoZone.right) / 2, photoZone.top);
  drawHandle((photoZone.left + photoZone.right) / 2, photoZone.bottom);
  drawHandle(photoZone.left, (photoZone.top + photoZone.bottom) / 2);
  drawHandle(photoZone.right, (photoZone.top + photoZone.bottom) / 2);

  // 4. ZONA VERDE - EDIT_Preco
  const priceParts = artwork.priceParts || [];
  const wholePart = priceParts.find(p => p.role === 'whole');
  const fractionPart = priceParts.find(p => p.role === 'fraction');
  const priceTop = wholePart ? Math.min(wholePart.bounds.top, fractionPart?.bounds.top ?? wholePart.bounds.top) : Math.round(canvasH * 0.59);
  const priceBottom = wholePart ? Math.max(wholePart.bounds.bottom, fractionPart?.bounds.bottom ?? wholePart.bounds.bottom) : Math.round(canvasH * 0.88);
  const priceLeft = wholePart ? Math.min(wholePart.bounds.left, fractionPart?.bounds.left ?? wholePart.bounds.left) - 30 : Math.round(canvasW * 0.08);
  const priceRight = fractionPart ? Math.max(fractionPart.bounds.right, wholePart?.bounds.right ?? fractionPart.bounds.right) + 30 : Math.round(canvasW * 0.92);

  context.strokeStyle = '#22c55e';
  context.lineWidth = 3;
  context.setLineDash([8, 6]);

  const hasNativeBox = Boolean(
    artwork?.layers?.some(l => l.visible && /caixa\s+com|fardo\s+com/i.test(l.text ?? l.name))
  );
  if (dynamicTexts?.hasBoxPrice && !hasNativeBox) {
    const s = 0.64;
    const targetY = canvasH * 0.63;
    const h = (priceBottom - priceTop) * s;
    const w = (priceRight - priceLeft) * s;
    const midX = (priceLeft + priceRight) / 2;
    const adaptedTop = targetY - h / 2;
    const adaptedLeft = canvasW / 2 + (midX - canvasW / 2) * s - w / 2;
    context.strokeRect(adaptedLeft, adaptedTop, w, h);
  } else {
    context.strokeRect(priceLeft, priceTop, priceRight - priceLeft, priceBottom - priceTop);
  }

  // 5. ZONA VERDE - EDIT_Caixa_Atacado (se ativo)
  if (dynamicTexts?.hasBoxPrice) {
    const boxY = Math.round(canvasH * 0.81);
    const boxZone = { left: Math.round(canvasW * 0.06), top: boxY, right: Math.round(canvasW * 0.94), bottom: canvasH - 20 };
    context.strokeStyle = '#22c55e';
    context.lineWidth = 3;
    context.setLineDash([8, 6]);
    context.strokeRect(boxZone.left, boxZone.top, boxZone.right - boxZone.left, boxZone.bottom - boxZone.top);
  }

  context.restore();
}

function drawVencimentoFooterSection(
  context: CanvasRenderingContext2D,
  artwork: ImportedArtwork,
  validityText?: string,
  options?: { showWarnings?: boolean; dateOverride?: string }
) {
  const canvasW = artwork.canvas.width;
  const canvasH = artwork.canvas.height;
  const cleanDate =
    options?.dateOverride ??
    ((validityText || '02/12')
      .replace(/^(?:oferta\s+v[aá]lida\s+at[eé]|v[aá]lid[ao]\s+at[eé]|vencimento)\s*/i, '')
      .trim() || '02/12');

  const lineY = Math.round(canvasH * 0.888);
  const lineLeft = Math.round(canvasW * 0.065);
  const lineRight = Math.round(canvasW * 0.935);
  const barThickness = Math.max(6, Math.round(canvasH * 0.0075));

  context.save();
  // Fundo branco limpo na faixa inferior para garantir legibilidade
  context.fillStyle = '#ffffff';
  context.fillRect(0, lineY - barThickness, canvasW, canvasH - (lineY - barThickness));

  // Linha divisória horizontal oficial do rodapé de vencimento
  context.fillStyle = '#000000';
  context.fillRect(lineLeft, lineY, lineRight - lineLeft, barThickness);

  // "VENCIMENTO DD/MM"
  const titleFontSize = Math.max(16, Math.round(canvasH * 0.024));
  const titleY = Math.round(canvasH * 0.922);
  const leftX = lineLeft;
  context.font = `900 ${titleFontSize}px "Arial Black", ArialMT, Arial, sans-serif`;
  context.textAlign = 'left';
  context.textBaseline = 'alphabetic';
  context.fillStyle = '#000000';
  const headingText = `VENCIMENTO ${cleanDate.toUpperCase()}`;
  context.fillText(headingText, leftX, titleY);

  // Sublinhado fino abaixo de VENCIMENTO DD/MM
  const underlineW = Math.min(Math.round(canvasW * 0.44), Math.max(Math.round(canvasW * 0.36), context.measureText(headingText).width + 8));
  const underlineY = Math.round(canvasH * 0.927);
  context.fillRect(leftX, underlineY, underlineW, Math.max(3, Math.round(canvasH * 0.004)));

  // Aviso obrigatório: ITEM PRÓXIMO AO VENCIMENTO + NÃO EFETUAMOS A TROCA.
  // Só no modelo Vencimento: no rodapé que substitui o "OFERTA VÁLIDA ATÉ"
  // dos cartazes de oferta, o Lucas decidiu NÃO exibir os avisos
  // (showWarnings: false) — fica só faixa + linha + "VENCIMENTO <data>".
  if (options?.showWarnings !== false) {
    const warnFontSize = Math.max(13, Math.round(canvasH * 0.0205));
    const subFontSize = Math.max(12, Math.round(canvasH * 0.0195));
    const centerBlockX = leftX + underlineW / 2;
    context.textAlign = 'center';
    context.font = `700 ${warnFontSize}px ArialMT, Arial, sans-serif`;
    context.fillText('ITEM PRÓXIMO AO VENCIMENTO', centerBlockX, Math.round(canvasH * 0.953));
    context.font = `700 ${subFontSize}px ArialMT, Arial, sans-serif`;
    context.fillText('NÃO EFETUAMOS A TROCA', centerBlockX, Math.round(canvasH * 0.976));
  }
  context.restore();
}

/**
 * O artwork tem alguma parte com o papel `validity` (a camada que recebe a
 * linha de validade no drawPart)? Documentos dos modelos oficiais têm;
 * PSDs personalizados importados podem não ter nenhuma — é o caso do
 * Achocolatado do Lucas (13 camadas, nenhuma de validade).
 */
export function artworkHasValidityPart(artwork?: ImportedArtwork | null): boolean {
  if (!artwork) return false;
  return [
    ...(artwork.priceParts ?? []),
    ...(artwork.templateParts ?? []),
    ...(artwork.extraParts ?? []),
    ...(artwork.boxParts ?? []),
  ].some(p => p.role === 'validity');
}

/**
 * Compressão horizontal da camada de validade do template oficial:
 * scaleX/scaleY do transform da camada = 3,398/4,055 ≈ 0,838.
 */
const SCANTECH_VALIDITY_TEMPLATE_HSCALE = 0.838;

/**
 * Rodapé de validade dinâmico do modelo Scantech para PSDs personalizados
 * SEM camada de validade (correção 2026-12-22): desenha a linha composta
 * "OFERTA VÁLIDA ATÉ <data>" no rodapé com Impact, texto centrado na
 * faixa e baseline no fim da faixa.
 *
 * Geometria (ajuste fino 2026-12-22, aprovado pelo Lucas — "desce a linha
 * pro pé do cartaz e reduz um pouco"): a primeira versão usava a faixa da
 * camada nativa do template (y 1599–1695 no canvas 1178×1770, altura
 * 96px) e a linha ENCOSTAVA na unidade e na base do preço das artes
 * importadas (caso Amstel 269ML dele: linha colada no "269ML"). Medições
 * nas artes reais: na família Skol a tinta de preço/unidade termina em
 * y≈1584; no Achocolatado a unidade (zona x≥626) termina em y≈1601 e a
 * tinta da linha antiga ocupava 1606–1692. A faixa dinâmica desceu pro
 * pé extremo e encolheu: y **1682–1754** (altura **72px**, −25%; margem
 * inferior de 16px), baseline ≈1751,8 — a tinta da linha passa a ocupar
 * ≈1687–1752, com ~86px de folga sobre a unidade do Achocolatado e
 * ~103px na família Skol. A faixa X (179–962) e a compressão horizontal
 * do template (0,838) não mudam. Quem tem camada NATIVA segue na faixa
 * original (drawPart) — nada muda pra ele.
 * Só é chamada quando o artwork NÃO tem parte `validity` — com a parte
 * nativa, quem desenha é o drawPart e esta seção duplicaria a linha.
 * Validade vazia = nada desenhado (data nunca é inventada). Paridade na
 * exportação: applyScantechValidityLineToPsd (directExport).
 */
function drawScantechValiditySection(
  context: CanvasRenderingContext2D,
  artwork: ImportedArtwork,
  validityText?: string
) {
  const line = composeScantechValidityLine(validityText);
  if (!line) return;
  const canvasW = artwork.canvas.width;
  const canvasH = artwork.canvas.height;
  const bandLeft = (canvasW * 179) / 1178;
  const bandRight = (canvasW * 962) / 1178;
  const bandTop = (canvasH * 1682) / 1770;
  const bandBottom = (canvasH * 1754) / 1770;
  const bandWidth = bandRight - bandLeft;
  const bandHeight = bandBottom - bandTop;
  const centerX = (bandLeft + bandRight) / 2;
  const fontSize = Math.max(10, bandHeight);

  context.save();
  context.fillStyle = '#000000';
  context.font = `${fontSize}px Impact, "Arial Black", sans-serif`;
  context.textAlign = 'center';
  context.textBaseline = 'alphabetic';
  // Largura com a compressão do template; se mesmo assim passar da faixa,
  // comprime o restante — a linha nunca vaza do rodapé.
  const measured = context.measureText(line).width * SCANTECH_VALIDITY_TEMPLATE_HSCALE;
  const fit = measured > bandWidth ? bandWidth / measured : 1;
  context.translate(centerX, 0);
  context.scale(SCANTECH_VALIDITY_TEMPLATE_HSCALE * fit, 1);
  context.translate(-centerX, 0);
  context.fillText(line, centerX, bandBottom - bandHeight * 0.03);
  context.restore();
}

function applyPartAdjustmentTransform(
  context: CanvasRenderingContext2D,
  part?: ImportedPricePart
) {
  if (!part?.adjustments) return;
  const { dx, dy, rotation = 0 } = clampPartAdjustment(part.adjustments);
  const { sx, sy } = getEffectivePartScales(part.adjustments);
  if (dx === 0 && dy === 0 && sx === 1 && sy === 1 && rotation === 0) return;
  const b = part.bounds;
  const cx = (b.left + b.right) / 2;
  const cy = (b.top + b.bottom) / 2;
  context.translate(cx + dx, cy + dy);
  if (rotation !== 0) {
    context.rotate((rotation * Math.PI) / 180);
  }
  context.scale(sx, sy);
  context.translate(-cx, -cy);
}

function drawBoxPriceSection(
  context: CanvasRenderingContext2D,
  artwork: ImportedArtwork,
  boxPrice: string,
  boxQty = 12,
  boxUnit = 'UND.',
  boxPackageType: 'caixa' | 'fardo' = 'caixa',
  boxPackageLabel?: string,
  expansionPlan?: ArtworkPriceExpansionPlan | null
): ImportedPricePart[] {
  const { whole, fraction } = sanitizePrice(boxPrice);
  const canvasW = artwork.canvas.width;
  const canvasH = artwork.canvas.height;

  const dynamicParts = buildDynamicBoxParts(
    artwork,
    {
      hasBoxPrice: true,
      boxPrice,
      boxQuantity: boxQty,
      boxUnitLabel: boxUnit,
      boxPackageType,
      boxPackageLabel,
    },
    context
  );
  const byRole = new Map<ImportedRole, ImportedPricePart>();
  for (const p of dynamicParts) byRole.set(p.role, p);

  // Expansão horizontal do conjunto da caixa (regra 2026-12-11): aplicada
  // só ao preço da faixa (inteiro, fração, traço e vírgula), em torno do
  // pivô do conjunto e ANTES do ajuste manual de cada parte. Divisória,
  // rótulo e quantidade são contexto da faixa e não expandem.
  const boxExpansion = expansionPlan?.box;
  const applyBoxExpansion = () => {
    if (boxExpansion && boxExpansion.factor > 1) {
      context.translate(boxExpansion.pivotX, 0);
      context.scale(boxExpansion.factor, 1);
      context.translate(-boxExpansion.pivotX, 0);
    }
  };

  // Linha divisória oficial da caixa (Rectangle 2 cópia a 82.1% da altura
  // do cartaz; no Scantech, a divisória G2 — boxDividerYForPosterModel)
  const lineY = boxDividerYForPosterModel(artwork.posterModel, canvasH);
  const lineLeft = Math.round(canvasW * 0.065);
  const lineRight = Math.round(canvasW * 0.903);
  const barThickness = Math.max(8, Math.round(canvasH * 0.010));

  context.save();
  const dividerPart = byRole.get('boxDivider');
  if (!dividerPart?.hidden) {
    context.save();
    applyPartAdjustmentTransform(context, dividerPart);
    context.fillStyle = dividerPart?.customColor || '#000000';
    context.fillRect(lineLeft, lineY, lineRight - lineLeft, barThickness);
    context.restore();
  }

  // Rótulo "CAIXA COM" ou "FARDO COM" (ArialMT) — fonte e compressão
  // horizontal calibradas pelo template oficial (priceLayout), como em
  // buildDynamicBoxParts: sem a compressão sx/sy o rótulo esticava
  // ~63% e colidia com o preço da caixa.
  const isFardo = boxPackageType === 'fardo' || /fardo/i.test(boxPackageLabel ?? '');
  const pkgLabel = boxPackageLabel?.trim() || (isFardo ? 'FARDO COM' : 'CAIXA COM');
  const labelFontSize = computeInjectedBoxLabelFontPx(canvasW, canvasH);
  const labelX = lineLeft + Math.round(canvasW * 0.038);
  const labelBaselineY = lineY + Math.round(canvasH * BOX_LABEL_BASELINE_OFFSET);
  const labelPart = byRole.get('boxLabel');
  if (!labelPart?.hidden) {
    context.save();
    applyPartAdjustmentTransform(context, labelPart);
    context.translate(labelX, labelBaselineY);
    context.scale(BOX_LABEL_TEMPLATE_HSCALE, 1);
    context.translate(-labelX, -labelBaselineY);
    context.font = `700 ${labelFontSize}px ArialMT, Arial, sans-serif`;
    context.textAlign = 'left';
    context.textBaseline = 'alphabetic';
    context.fillStyle = labelPart?.customColor || '#000000';
    context.fillText(pkgLabel, labelX, labelBaselineY);
    context.restore();
  }

  // Quantidade "12 UND." (Impact) — mesma calibração do template:
  // fonte maior e compressão sx/sy, em vez da escala isotrópica antiga
  // que a deixava achatada.
  const qtyFontSize = computeInjectedBoxQuantityFontPx(canvasW, canvasH);
  const qtyBaselineY = lineY + Math.round(canvasH * BOX_QUANTITY_BASELINE_OFFSET);
  const qtyPart = byRole.get('boxQuantity');
  if (!qtyPart?.hidden) {
    context.save();
    applyPartAdjustmentTransform(context, qtyPart);
    context.translate(labelX, qtyBaselineY);
    context.scale(BOX_QUANTITY_TEMPLATE_HSCALE, 1);
    context.translate(-labelX, -qtyBaselineY);
    context.font = `900 ${qtyFontSize}px Impact, "Arial Black", sans-serif`;
    context.textAlign = 'left';
    context.textBaseline = 'alphabetic';
    context.fillStyle = qtyPart?.customColor || '#000000';
    context.fillText(`${boxQty} ${boxUnit.toUpperCase()}`, labelX, qtyBaselineY);
    context.restore();
  }

  // Herda cor, sombra projetada e eventual contorno fino do preço unitário principal
  // para manter fidelidade total entre preço unitário e valores da caixa em qualquer DPI (prévia, PNG e impressão).
  const unitWholePart = artwork.priceParts?.find(p => p.role === 'whole');
  const unitRulePart = artwork.priceParts?.find(p => p.role === 'fractionRule');
  const priceColor = unitWholePart?.customColor || unitWholePart?.color || '#d72502';
  const ruleColor = unitRulePart?.customColor || unitRulePart?.color || priceColor;
  const shadowColor = unitWholePart?.shadow?.color || '#000000';
  const unitStrokeSize = unitWholePart?.stroke?.size ?? 0;
  const unitStrokeColor = unitWholePart?.stroke?.color || '#000000';

  // Sombra projetada em coordenadas da arte (escala perfeitamente na impressão 300 DPI sem depender de shadowOffset em pixels de tela)
  const defaultShadowDist = Math.max(6, Math.round(canvasH * 0.0055));
  const rawBaseDx =
    unitWholePart?.shadow && (unitWholePart.shadow.dx !== 0 || unitWholePart.shadow.dy !== 0)
      ? unitWholePart.shadow.dx * 0.72
      : defaultShadowDist * 0.5;
  const rawBaseDy =
    unitWholePart?.shadow && (unitWholePart.shadow.dx !== 0 || unitWholePart.shadow.dy !== 0)
      ? unitWholePart.shadow.dy * 0.72
      : defaultShadowDist * 0.866;
  const wholeShadowDx = Math.abs(rawBaseDx) >= 1 ? rawBaseDx : 4.5;
  const wholeShadowDy = Math.abs(rawBaseDy) >= 1 ? rawBaseDy : 7.8;
  const fracShadowDx = wholeShadowDx * 0.85;
  const fracShadowDy = wholeShadowDy * 0.85;
  const ruleShadowDx = wholeShadowDx * 0.68;
  const ruleShadowDy = wholeShadowDy * 0.68;
  const commaShadowDx = wholeShadowDx * 0.72;
  const commaShadowDy = wholeShadowDy * 0.72;

  const drawShadowedBoxText = (
    text: string,
    x: number,
    y: number,
    fontStr: string,
    sDx: number,
    sDy: number,
    strokePx: number,
    fillHex: string,
    align: CanvasTextAlign = 'left'
  ) => {
    // Pass 1: Sombra projetada sólida fiel ao Photoshop
    context.save();
    context.font = fontStr;
    context.textBaseline = 'alphabetic';
    context.textAlign = align;
    if (strokePx > 0) {
      context.lineJoin = 'round';
      context.miterLimit = 2;
      context.lineWidth = strokePx * 2;
      context.strokeStyle = shadowColor;
      context.strokeText(text, x + sDx, y + sDy);
    }
    context.fillStyle = shadowColor;
    context.fillText(text, x + sDx, y + sDy);
    context.restore();

    // Pass 2: Texto frontal com cor oficial e contorno opcional
    context.save();
    context.font = fontStr;
    context.textBaseline = 'alphabetic';
    context.textAlign = align;
    if (strokePx > 0) {
      context.lineJoin = 'round';
      context.miterLimit = 2;
      context.lineWidth = strokePx * 2;
      context.strokeStyle = unitStrokeColor;
      context.strokeText(text, x, y);
    }
    context.fillStyle = fillHex;
    context.fillText(text, x, y);
    context.restore();
  };

  // Preço Inteiro da Caixa com sombra projetada e cor oficial do modelo (ex: 46 ou 83).
  // Fonte idêntica à da exportação PSD (priceLayout.computeInjectedBoxWholeFontPx):
  // antes a prévia usava canvasH * 0,145, ~17% menor que o template oficial.
  const wholeFontSize = computeInjectedBoxWholeFontPx(canvasW, canvasH);
  const priceStartX = Math.round(canvasW * 0.44);
  const wholeBaselineY = lineY + Math.round(canvasH * 0.155);
  const wholeFontStr = `700 ${wholeFontSize}px Zullia, sans-serif`;
  const boxWholeStroke = unitStrokeSize > 0 ? Math.max(1, unitStrokeSize * 0.6) : 0;
  // Mesma compressão horizontal do template oficial de exportação.
  const wholeHComp = boxWholeHorizontalCompression(whole.length);

  const boxWholePart = byRole.get('boxWhole');
  if (!boxWholePart?.hidden) {
    context.save();
    applyBoxExpansion();
    applyPartAdjustmentTransform(context, boxWholePart);
    // Comprime horizontalmente em torno da âncora do preço, como a exportação
    // faz na matriz transform (sem tocar na escala vertical).
    if (wholeHComp !== 1) {
      context.translate(priceStartX, wholeBaselineY);
      context.scale(wholeHComp, 1);
      context.translate(-priceStartX, -wholeBaselineY);
    }
    drawShadowedBoxText(
      whole,
      priceStartX,
      wholeBaselineY,
      wholeFontStr,
      wholeShadowDx,
      wholeShadowDy,
      boxWholeStroke,
      boxWholePart?.customColor || priceColor
    );
    context.restore();
  }

  // Centavos da Caixa (ex: 68 ou 40)
  context.save();
  context.font = wholeFontStr;
  const wholeMetrics = context.measureText(whole);
  const fracX = priceStartX + wholeMetrics.width * wholeHComp + Math.round(canvasW * 0.015);
  const fracFontSize = Math.round(canvasH * 0.075);
  const fracBaselineY = lineY + Math.round(canvasH * 0.0872);
  const fracFontStr = `700 ${fracFontSize}px Zullia, sans-serif`;
  const boxFracStroke = unitStrokeSize > 0 ? Math.max(1, unitStrokeSize * 0.45) : 0;

  const boxFracPart = byRole.get('boxFraction');
  if (!boxFracPart?.hidden) {
    context.save();
    applyBoxExpansion();
    applyPartAdjustmentTransform(context, boxFracPart);
    drawShadowedBoxText(
      fraction,
      fracX,
      fracBaselineY,
      fracFontStr,
      fracShadowDx,
      fracShadowDy,
      boxFracStroke,
      boxFracPart?.customColor || priceColor
    );
    context.restore();
  }

  // Traço sublinhado dos centavos (Rectangle 3 cópia 2) com sombra projetada fiel
  context.font = fracFontStr;
  const fracMetrics = context.measureText(fraction);
  const ruleW = Math.max(70, fracMetrics.width + 12);
  const ruleX = fracX - 4;
  const ruleTopY = lineY + Math.round(canvasH * 0.0960);
  const ruleHeight = Math.max(8, Math.round(canvasH * 0.009));

  const boxRulePart = byRole.get('boxFractionRule');
  if (!boxRulePart?.hidden) {
    context.save();
    applyBoxExpansion();
    applyPartAdjustmentTransform(context, boxRulePart);
    context.fillStyle = shadowColor;
    context.fillRect(ruleX + ruleShadowDx, ruleTopY + ruleShadowDy, ruleW, ruleHeight);
    context.fillStyle = boxRulePart?.customColor || ruleColor;
    context.fillRect(ruleX, ruleTopY, ruleW, ruleHeight);
    context.restore();
  }

  // Vírgula (,  cópia 3) - abaixo do traço sublinhado, com sombra projetada fiel.
  // Calibrada pelo template: fonte pelo sy oficial e CENTRO fixo em
  // relação à régua da fração (antes: fonte ~2,37× menor, encostada na
  // régua pela borda esquerda).
  const commaFontSize = computeInjectedBoxDecimalFontPx(canvasW, canvasH);
  const commaBaselineY = lineY + Math.round(canvasH * BOX_DECIMAL_BASELINE_OFFSET);
  const commaCenterX = ruleX + Math.round(canvasW * BOX_DECIMAL_CENTER_FROM_RULE_LEFT);
  const commaFontStr = `400 ${commaFontSize}px Zullia, sans-serif`;
  const boxCommaStroke = unitStrokeSize > 0 ? Math.max(1, unitStrokeSize * 0.35) : 0;

  const boxCommaPart = byRole.get('boxDecimal');
  if (!boxCommaPart?.hidden) {
    context.save();
    applyBoxExpansion();
    applyPartAdjustmentTransform(context, boxCommaPart);
    // Compressão horizontal do template em torno do centro da vírgula.
    context.translate(commaCenterX, commaBaselineY);
    context.scale(BOX_DECIMAL_TEMPLATE_HSCALE, 1);
    context.translate(-commaCenterX, -commaBaselineY);
    drawShadowedBoxText(
      ',',
      commaCenterX,
      commaBaselineY,
      commaFontStr,
      commaShadowDx,
      commaShadowDy,
      boxCommaStroke,
      boxCommaPart?.customColor || priceColor,
      'center'
    );
    context.restore();
  }

  context.restore();
  context.restore();
  return dynamicParts;
}

function drawUnBadge(context: CanvasRenderingContext2D, bounds: { left: number; top: number; right: number; bottom: number }) {
  context.save();
  const width = Math.max(1, bounds.right - bounds.left);
  const height = Math.max(1, bounds.bottom - bounds.top);
  const cx = (bounds.left + bounds.right) / 2;
  const cy = (bounds.top + bounds.bottom) / 2;

  const rx = Math.max(32, width * 0.48);
  const ry = Math.max(24, height * 0.42);

  context.translate(cx, cy);
  context.rotate(-0.06);
  context.beginPath();
  context.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
  context.fillStyle = '#ffffff';
  context.fill();
  context.lineWidth = Math.max(6, Math.round(ry * 0.18));
  context.strokeStyle = '#000000';
  context.stroke();

  const fontPx = Math.round(ry * 1.25);
  context.font = `900 ${fontPx}px "Arial Black", ArialMT, Impact, sans-serif`;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillStyle = '#000000';
  context.fillText('UN', 0, 2);
  context.restore();
}

export function computeSafePriceFontSize(
  part: ImportedPricePart,
  baseFontSize: number,
  artwork?: ImportedArtwork
): number {
  if (part.role !== 'whole' && part.role !== 'fraction') {
    return baseFontSize;
  }

  const wholePart = artwork?.priceParts?.find(p => p.role === 'whole');
  const fracPart = artwork?.priceParts?.find(p => p.role === 'fraction');
  const priceBlockTop = Math.min(
    part.bounds.top,
    wholePart?.bounds.top ?? part.bounds.top,
    fracPart?.bounds.top ?? part.bounds.top
  );

  const excludedIds = new Set<string>();
  for (const p of artwork?.priceParts || []) {
    if (p.layerId) excludedIds.add(p.layerId);
  }
  for (const p of artwork?.templateParts || []) {
    if (p.role === 'packaging' && p.layerId) excludedIds.add(p.layerId);
  }

  const canvasH = artwork?.canvas?.height ?? 1260;
  const compPart =
    artwork?.templateParts?.find(p => p.role === 'complement') ||
    artwork?.priceParts?.find(p => p.role === 'complement');
  const titlePart =
    artwork?.templateParts?.find(p => p.role === 'title') ||
    artwork?.priceParts?.find(p => p.role === 'title');

  // Varredura partilhada com a exportação PSD (priceLayout.
  // computeUpperObstacleBottom): TODAS as camadas acima do preço contam
  // como obstáculo (inclusive a barrinha sob o título), não só
  // título/complemento — a exportação faz a mesma varredura no PSD.
  const maxLayerBottom = computeUpperObstacleBottom(
    (artwork?.layers || [])
      .filter(l => !excludedIds.has(l.id))
      .map(l => ({ top: l.bounds.top, bottom: l.bounds.bottom, visible: l.visible })),
    priceBlockTop,
    canvasH
  );
  const compBottom =
    compPart && compPart.bounds.top < priceBlockTop - 10 ? compPart.bounds.bottom : 0;
  const titleBottom =
    titlePart && titlePart.bounds.top < priceBlockTop - 10 ? titlePart.bounds.bottom : 0;
  const maxObstacleBottom = Math.max(compBottom, titleBottom, maxLayerBottom);

  // Núcleo partilhado com a exportação PSD (priceLayout.computeSafePriceFactor):
  // a exportação aplica o MESMO fator na matriz transform, para a prévia não
  // mostrar o preço menor que o PSD.
  const factor = computeSafePriceFactor({
    boundsTop: part.bounds.top,
    boundsBottom: part.bounds.bottom,
    obstacleBottom: maxObstacleBottom,
  });
  if (factor < 1) {
    return Number((baseFontSize * factor).toFixed(2));
  }

  return baseFontSize;
}

function fillRoundedOrPlainRect(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius?: number
) {
  const r = radius && radius > 0 ? Math.min(radius, w / 2, h / 2) : 0;
  if (r > 0 && typeof context.beginPath === 'function' && typeof context.quadraticCurveTo === 'function') {
    context.beginPath();
    context.moveTo(x + r, y);
    context.lineTo(x + w - r, y);
    context.quadraticCurveTo(x + w, y, x + w, y + r);
    context.lineTo(x + w, y + h - r);
    context.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    context.lineTo(x + r, y + h);
    context.quadraticCurveTo(x, y + h, x, y + h - r);
    context.lineTo(x, y + r);
    context.quadraticCurveTo(x, y, x + r, y);
    context.closePath();
    context.fill();
  } else {
    context.fillRect(x, y, w, h);
  }
}

function drawPart(
  context: CanvasRenderingContext2D,
  part: ImportedPricePart,
  whole: string,
  fraction: string,
  wholeAdjustment: WholePriceAdjustment,
  validityText?: string,
  dynamicTexts?: DynamicPosterTexts,
  artwork?: ImportedArtwork,
  canvas?: HTMLCanvasElement,
  expansionPlan?: ArtworkPriceExpansionPlan | null
) {
  if (part.hidden) return;
  const b = part.bounds;
  const height = Math.max(1, b.bottom - b.top);
  const font = part.fontFamily || (part.role === 'validity' ? 'ArialMT, Arial, sans-serif' : 'Zullia');
  const effectiveColor = part.customColor || part.color;
  context.save();

  const hasNativeBox = Boolean(
    artwork?.layers?.some(l => l.visible && /caixa\s+com|fardo\s+com/i.test(l.text ?? l.name))
  );
  const isCaixaAdapted = Boolean(dynamicTexts?.hasBoxPrice && !hasNativeBox);

  // Adaptação cirúrgica de escala e posição (Modo Destaque: textos no topo + preço ampliado; ou Caixa Fechada)
  const layoutTransform = getPartLayoutTransform(part, artwork, dynamicTexts?.hasBoxPrice);
  if (layoutTransform) {
    context.translate(layoutTransform.centerX, layoutTransform.effectiveCenterY);
    context.scale(layoutTransform.scale, layoutTransform.scale);
    context.translate(-layoutTransform.centerX, -layoutTransform.origCenterY);
  }

  // Expansão horizontal do conjunto (regra 2026-12-11): DEPOIS do layout
  // de grupo e ANTES dos ajustes manuais — o ajuste do operador continua
  // relativo à posição expandida e nunca é sobrescrito (um conjunto com
  // ajuste manual nem entra no plano: o fator dele é 1). Só a horizontal
  // escala: o dx da sombra acompanha e o dy fica, como na regra.
  const partExpansion = expansionPlan
    ? isBoxPriceGroupRole(part.role)
      ? expansionPlan.box
      : isPriceGroupRole(part.role)
        ? expansionPlan.main
        : null
    : null;
  if (partExpansion && partExpansion.factor > 1) {
    context.translate(partExpansion.pivotX, 0);
    context.scale(partExpansion.factor, 1);
    context.translate(-partExpansion.pivotX, 0);
  }

  // Per-layer operator fine adjustments (move/resize/stretch/rotate directly in editor, persisted in .skcartaz)
  if (part.adjustments) {
    const { dx, dy, rotation = 0 } = clampPartAdjustment(part.adjustments);
    const { sx, sy } = getEffectivePartScales(part.adjustments);
    if (dx !== 0 || dy !== 0 || sx !== 1 || sy !== 1 || rotation !== 0) {
      const cx = (b.left + b.right) / 2;
      const cy = (b.top + b.bottom) / 2;
      context.translate(cx + dx, cy + dy);
      if (rotation !== 0) {
        context.rotate((rotation * Math.PI) / 180);
      }
      context.scale(sx, sy);
      context.translate(-cx, -cy);
    }
  }

  context.fillStyle = effectiveColor;
  if (part.role === 'extraShape') {
    const w = Math.max(1, b.right - b.left);
    const h = Math.max(1, b.bottom - b.top);
    if (part.shadow && (part.shadow.dx !== 0 || part.shadow.dy !== 0)) {
      context.save();
      context.fillStyle = part.shadow.color || '#000000';
      fillRoundedOrPlainRect(context, b.left + part.shadow.dx, b.top + part.shadow.dy, w, h, part.shapeRadius);
      context.restore();
    }
    context.fillStyle = effectiveColor || '#000000';
    fillRoundedOrPlainRect(context, b.left, b.top, w, h, part.shapeRadius);
    context.restore();
    return;
  }
  if (part.role === 'extraText') {
    const text = (part.customText ?? part.originalText ?? '').trim();
    if (!text) { context.restore(); return; }
    // Duplicada empilhada VISÍVEL de "OFERTA VÁLIDA ATÉ" que não virou a
    // camada de validade mapeada: também sai de cena quando o rodapé de
    // vencimento substitui o texto solto (a data que vale é a da camada
    // de validade, escolhida entre as visíveis pelo importador).
    if (
      artwork &&
      OFERTA_VALIDADE_ATE_PATTERN.test(text) &&
      resolveOfertaValidityFooterDate(artwork, validityText)
    ) {
      context.restore();
      return;
    }
    context.fillStyle = effectiveColor || '#000000';
    drawTextLayer(context, part, text, 'ArialMT, Arial, Helvetica, sans-serif', Boolean(part.stroke && part.stroke.size > 0), artwork);
    context.restore();
    return;
  }
  if (part.role === 'extraGraphic') {
    context.restore();
    return;
  }
  if (part.role === 'category') {
    const text = (dynamicTexts?.category || part.originalText || '').trim();
    if (!text) { context.restore(); return; }
    context.fillStyle = effectiveColor || '#000000';
    drawTextLayer(context, part, text, 'ArialMT, Arial, Helvetica, sans-serif', Boolean(part.stroke && part.stroke.size > 0), artwork);
    context.restore();
    return;
  }
  if (part.role === 'title') {
    const text = (dynamicTexts?.name || part.originalText || '').trim();
    if (!text) { context.restore(); return; }
    context.fillStyle = effectiveColor || '#000000';
    drawTextLayer(context, part, text, '"Brush Hand New", BrushHandNew, cursive, sans-serif', Boolean(part.stroke && part.stroke.size > 0), artwork);
    context.restore();
    return;
  }
  if (part.role === 'complement') {
    const text = (dynamicTexts?.complement || part.originalText || '').trim();
    if (!text) { context.restore(); return; }
    context.fillStyle = effectiveColor || '#000000';
    drawTextLayer(context, part, text, 'ArialMT, Arial, Helvetica, sans-serif', Boolean(part.stroke && part.stroke.size > 0), artwork);
    context.restore();
    return;
  }
  if (part.role === 'packaging') {
    const isUnUnit = /^(?:UN|UND|UND\.)$/i.test(dynamicTexts?.unit || part.originalText || '');
    const hasVolInComplement = Boolean(
      dynamicTexts?.complement && (
        dynamicTexts.complement.includes('-') ||
        /\b\d+\s*(?:ML|L|KG|G|GR)\b/i.test(dynamicTexts.complement)
      )
    );
    const hasVolInTitle = Boolean(
      dynamicTexts?.name && /\b\d+\s*(?:ML|L|KG|G|GR)\b/i.test(dynamicTexts.name)
    );
    const shouldRenderUnBadge = (
      dynamicTexts?.unitBadgeMode === 'un' ||
      (dynamicTexts?.unitBadgeMode !== 'text' && isCaixaAdapted && (isUnUnit || hasVolInComplement || hasVolInTitle))
    );

    if (shouldRenderUnBadge) {
      drawUnBadge(context, b);
      context.restore();
      return;
    }

    const text = (dynamicTexts?.unit || part.originalText || '').trim();
    if (!text) { context.restore(); return; }
    context.fillStyle = effectiveColor || '#000000';
    drawTextLayer(context, part, text, '"Brush Hand New", BrushHandNew, cursive, sans-serif', Boolean(part.stroke && part.stroke.size > 0), artwork);
    context.restore();
    return;
  }
  if (part.role === 'boxDivider') {
    context.fillStyle = effectiveColor || '#000000';
    context.fillRect(b.left, b.top, Math.max(1, b.right - b.left), Math.max(1, b.bottom - b.top));
    context.restore();
    return;
  }
  if (part.role === 'boxLabel') {
    const isFardo = dynamicTexts?.boxPackageType === 'fardo' || /fardo/i.test(dynamicTexts?.boxPackageLabel ?? '');
    const text = (
      dynamicTexts?.boxPackageLabel?.trim() ||
      (dynamicTexts?.boxPackageType ? (isFardo ? 'FARDO COM' : 'CAIXA COM') : '') ||
      part.originalText ||
      'CAIXA COM'
    ).trim();
    if (!text) { context.restore(); return; }
    context.fillStyle = effectiveColor || '#000000';
    drawTextLayer(context, part, text, 'ArialMT, Arial, Helvetica, sans-serif', Boolean(part.stroke && part.stroke.size > 0), artwork);
    context.restore();
    return;
  }
  if (part.role === 'boxQuantity') {
    const text =
      dynamicTexts?.boxQuantity != null || dynamicTexts?.boxUnitLabel
        ? `${dynamicTexts?.boxQuantity ?? 12} ${(dynamicTexts?.boxUnitLabel ?? 'UND.').toUpperCase()}`.trim()
        : (part.originalText || '').trim();
    if (!text) { context.restore(); return; }
    context.fillStyle = effectiveColor || '#000000';
    drawTextLayer(context, part, text, 'Impact, "Arial Black", sans-serif', Boolean(part.stroke && part.stroke.size > 0), artwork);
    context.restore();
    return;
  }
  if (part.role === 'fractionRule' || part.role === 'boxFractionRule') {
    const shadow =
      part.shadow ||
      (part.role === 'boxFractionRule'
        ? { dx: 4, dy: 6, blur: 0, color: '#000000' }
        : { dx: 6, dy: 10, blur: 0, color: '#000000' });
    if (shadow && (shadow.dx !== 0 || shadow.dy !== 0)) {
      context.save();
      context.fillStyle = shadow.color || '#000000';
      context.fillRect(b.left + shadow.dx, b.top + shadow.dy, b.right - b.left, b.bottom - b.top);
      context.restore();
    }
    context.fillRect(b.left, b.top, b.right - b.left, b.bottom - b.top);
    context.restore();
    return;
  }
  if (part.role === 'validity') {
    // Cartaz de oferta com camada "OFERTA VÁLIDA ATÉ": o texto solto é
    // substituído pelo rodapé de vencimento (sem avisos) que drawImported
    // desenha ao final — a camada em si não é desenhada.
    if (artwork && resolveOfertaValidityFooterDate(artwork, validityText)) {
      context.restore();
      return;
    }
    // No modelo Scantech vale só a validade do documento, composta na
    // linha completa "OFERTA VÁLIDA ATÉ <data>" (o documento guarda só a
    // data — composeScantechValidityLine): sem validade preenchida, a
    // linha não é desenhada (nada de cair para o texto original da
    // camada, que é a data de outro produto).
    const val = (
      artwork?.posterModel === 'scantech'
        ? composeScantechValidityLine(validityText)
        : (validityText ?? part.originalText ?? '')
    ).trim();
    if (!val) {
      context.restore();
      return;
    }
    const { fontFamily: valFont, fontWeight } = resolveValidityCanvasTypography(
      canvas,
      part.fontFamily,
      part.fauxBold
    );
    const fontStyle = part.fauxItalic ? 'italic ' : '';
    const strokeSize = part.stroke?.size ?? 2;
    if (part.transform && part.fontSize) {
      const normTransform = normalizeValidityTransform(part.transform, b);
      const [a, bm, c, d, e, f] = normTransform;
      const scaleX = Math.hypot(a, bm);
      const scaleY = Math.hypot(c, d);
      const avgScale = Math.max(0.1, (scaleX + scaleY) / 2);
      const localStrokeWidth = strokeSize > 0 ? Math.max(1, (strokeSize / avgScale) * 2) : 0;
      const origWidth = Math.max(1, b.right - b.left);
      const origScaleX = Math.hypot(part.transform[0], part.transform[1]);
      const widthFactor = origScaleX > 0.01 ? scaleX / origScaleX : 1;
      const targetCenterX =
        widthFactor < 0.99
          ? b.left + (origWidth * widthFactor) / 2
          : (b.left + b.right) / 2;
      const localTargetX = Math.abs(a) > 0.001 ? (targetCenterX - e) / a : 0;
      context.transform(a, bm, c, d, e, f);
      context.font = `${fontStyle}${fontWeight} ${part.fontSize}px ${valFont}`;
      context.textAlign = 'center';
      context.textBaseline = 'alphabetic';
      if (strokeSize > 0) {
        context.save();
        context.lineJoin = 'round';
        context.miterLimit = 2;
        context.lineWidth = localStrokeWidth;
        context.strokeStyle = part.stroke?.color ?? '#000000';
        context.strokeText(val, localTargetX, 0);
        context.restore();
      }
      context.fillText(val, localTargetX, 0);
      context.restore();
      return;
    }
    const vFontSize = height * 0.96;
    context.font = `${fontStyle}${fontWeight} ${vFontSize}px ${valFont}`;
    context.textAlign = 'center';
    context.textBaseline = 'alphabetic';
    if (strokeSize > 0) {
      context.save();
      context.lineJoin = 'round';
      context.miterLimit = 2;
      context.lineWidth = strokeSize * 2;
      context.strokeStyle = part.stroke?.color ?? '#000000';
      context.strokeText(val, (b.left + b.right) / 2, b.bottom);
      context.restore();
    }
    context.fillText(val, (b.left + b.right) / 2, b.bottom);
    context.restore();
    return;
  }

  const parsedBoxPrice = dynamicTexts?.boxPrice ? sanitizePrice(dynamicTexts.boxPrice) : null;
  const value =
    part.role === 'whole'
      ? whole
      : part.role === 'fraction'
        ? fraction
        : part.role === 'boxWhole'
          ? (parsedBoxPrice?.whole ?? (part.originalText ?? '0').trim())
          : part.role === 'boxFraction'
            ? (parsedBoxPrice?.fraction ?? (part.originalText ?? '00').trim())
            : ',';
  const resolvedFont = resolveFontFamily(part.fontFamily, 'Zullia, sans-serif');

  // O tamanho da fonte é o nativo do PSD (part.fontSize × transform), sem
  // trava exclusiva da prévia: a exportação PSD não tem essa trava, então
  // cortá-la aqui fazia a prévia mostrar o preço menor que o Photoshop.
  // A proteção contra subir sobre título/complemento continua em
  // computeSafePriceFontSize, cujo fator a exportação também aplica.
  let localFontSize = part.fontSize || height * 1.14;

  // Trava de segurança: impede que números subam sobre sabor (complement), título ou linha divisória superior,
  // ignorando camadas laterais do próprio preço (centavos, traço, vírgula e peso/unidade)
  localFontSize = computeSafePriceFontSize(part, localFontSize, artwork);

  const fontStr = `400 ${localFontSize}px ${resolvedFont}`;

  const isPriceNumber =
    part.role === 'whole' ||
    part.role === 'fraction' ||
    part.role === 'decimal' ||
    part.role === 'boxWhole' ||
    part.role === 'boxFraction' ||
    part.role === 'boxDecimal';
  const defaultShadow =
    part.role === 'boxWhole' || part.role === 'boxFraction' || part.role === 'boxDecimal'
      ? { dx: 4.5, dy: 7.8, blur: 0, color: '#000000' }
      : { dx: 6, dy: 10, blur: 0, color: '#000000' };
  const effectiveShadow = part.shadow || (isPriceNumber ? defaultShadow : undefined);

  if (part.transform && part.fontSize) {
    if (part.role === 'boxWhole') {
      const [a, bm, c, d, e, f] = part.transform;
      context.font = fontStr;
      const isUnchanged = value === (part.originalText ?? '').trim();
      if (isUnchanged) {
        renderTransformedGlyphs(context, value, part.transform, fontStr, effectiveColor, part.stroke, effectiveShadow);
        context.restore();
        return;
      }
      const measuredLocal = Math.max(1, context.measureText(value).width);
      const origLocal = Math.max(1, context.measureText(part.originalText || '00').width);
      const scaleX = Math.hypot(a, bm);
      const boxQtyPart = artwork?.boxParts?.find(p => p.role === 'boxQuantity');
      const boxFracPart = artwork?.boxParts?.find(p => p.role === 'boxFraction');
      const safeLeft = boxQtyPart ? Math.max(b.left - 30, boxQtyPart.bounds.right + 12) : Math.max(40, b.left - 30);
      const safeRight = boxFracPart ? Math.min(b.right + 12, boxFracPart.bounds.left - 8) : b.right + 12;
      const availBoxW = Math.max(b.right - b.left, safeRight - safeLeft);
      // Mesma fórmula da exportação PSD (priceLayout.computeBoxWholeFit):
      // sem ela, a prévia comprimia o 107 para caber e a exportação não.
      const { hScale, deltaU } = computeBoxWholeFit({
        measuredLocal,
        origLocal,
        scaleX,
        availBoxW,
      });
      const targetTx = e + deltaU * a;
      const finalTransform: [number, number, number, number, number, number] = [
        a * hScale,
        bm * hScale,
        c,
        d,
        targetTx,
        f,
      ];
      renderTransformedGlyphs(context, value, finalTransform, fontStr, effectiveColor, part.stroke, effectiveShadow);
      context.restore();
      return;
    }

    if (part.role === 'whole') {
      const [a, bm, c, d, e, f] = part.transform;
      context.font = fontStr;

      const isUnchanged = value === (part.originalText ?? '').trim();
      if (isUnchanged) {
        renderTransformedGlyphs(context, value, part.transform, fontStr, effectiveColor, part.stroke, effectiveShadow);
        context.restore();
        return;
      }

      // Medição precisa no espaço do transform. ATENÇÃO: neste ponto a
      // fonte do contexto já é a fonte REDUZIDA pela trava de segurança
      // (fontStr vem de computeSafePriceFontSize) — as medições já estão no
      // tamanho final, por isso o fit partilhado entra SEM safeFactor.
      const measuredLocal = Math.max(1, context.measureText(value).width);
      const origLocal = Math.max(1, context.measureText(part.originalText || '0').width);
      const scaleX = Math.hypot(a, bm);

      // Mantém a escala natural 1.0; só comprime se exceder o limite seguro
      // da página. Composição ÚNICA com as exportações
      // (priceLayout.computeWholeWidthFit): trava primeiro, fit depois.
      const available = wholeAdjustment.availableWidth;
      const { hScale, deltaU } = computeWholeWidthFit({
        origLocal,
        measuredLocal,
        scaleX,
        availableWidth: available,
      });
      const targetTx = e + deltaU * a;
      // Trava de baseline vertical: para textos horizontais, preserva exatamente f sem oscilar para cima
      const targetTy = Math.abs(wholeAdjustment.originalRotDeg) > 1.2 ? f + deltaU * bm : f;

      const finalTransform: [number, number, number, number, number, number] = [
        a * hScale,
        bm * hScale,
        c,
        d,
        targetTx,
        targetTy,
      ];

      renderTransformedGlyphs(context, value, finalTransform, fontStr, effectiveColor, part.stroke, effectiveShadow);
      context.restore();
      return;
    }

    // Centavos e vírgula usam o transform original do PSD com renderização precisa de sombra e stroke
    renderTransformedGlyphs(context, value, part.transform, fontStr, effectiveColor, part.stroke, effectiveShadow);
    context.restore();
    return;
  }

  const fracPart = artwork?.priceParts?.find(p => p.role === 'fraction');
  const wholePart = artwork?.priceParts?.find(p => p.role === 'whole');
  const refPart = fracPart || wholePart;
  const refHeight = refPart ? (refPart.bounds.bottom - refPart.bounds.top) : height;
  const fontSize = part.role === 'decimal' ? refHeight * 0.48 : (part.role === 'whole' ? height * 1.25 : height * 1.18);
  context.font = `400 ${fontSize}px ${quoteFont(font)}, Zullia, sans-serif`;
  context.textBaseline = 'alphabetic';
  if (part.role === 'whole') {
    const available = wholeAdjustment.availableWidth;
    const measured = Math.max(1, context.measureText(value).width);
    const hScale = computeHorizontalScale(measured, available);
    const targetRight = Math.min(wholeAdjustment.safeRightLimit, b.right);

    if (effectiveShadow && (effectiveShadow.dx !== 0 || effectiveShadow.dy !== 0)) {
      context.save();
      context.textAlign = 'right';
      context.translate(targetRight + effectiveShadow.dx, b.bottom + effectiveShadow.dy);
      context.scale(hScale, 1);
      context.fillStyle = effectiveShadow.color || '#000000';
      context.fillText(value, 0, 0);
      context.restore();
    }

    context.save();
    context.textAlign = 'right';
    context.translate(targetRight, b.bottom);
    context.scale(hScale, 1);
    context.fillStyle = effectiveColor;
    context.fillText(value, 0, 0);
    context.restore();
  } else {
    if (effectiveShadow && (effectiveShadow.dx !== 0 || effectiveShadow.dy !== 0)) {
      context.save();
      context.textAlign = 'left';
      context.fillStyle = effectiveShadow.color || '#000000';
      context.fillText(value, b.left + effectiveShadow.dx, b.bottom + effectiveShadow.dy);
      context.restore();
    }
    context.save();
    context.textAlign = 'left';
    context.fillStyle = effectiveColor;
    context.fillText(value, b.left, b.bottom);
    context.restore();
  }
  context.restore();
}

function drawTextLayer(
  context: CanvasRenderingContext2D,
  part: ImportedPricePart,
  text: string,
  fallbackFont: string,
  strokeOutline: boolean,
  artwork?: ImportedArtwork
) {
  const b = part.bounds;
  const height = Math.max(1, b.bottom - b.top);
  const resolvedFamily = resolveFontFamily(part.fontFamily, fallbackFont);
  const fallbackWeight = /black|ariblk|impact/i.test(resolvedFamily) ? '900' : '400';
  const baseWeight = resolveFontWeight(part.fontFamily, fallbackWeight);
  const fontWeight = part.fauxBold && baseWeight === '400' ? '700' : baseWeight;
  const fontStyle = part.fauxItalic ? 'italic ' : '';
  const fontName = resolvedFamily;

  // Medidor de largura contextualizado
  const measureTextWidth = (txt: string, fontPx: number): number => {
    context.save();
    context.font = `${fontStyle}${fontWeight} ${fontPx}px ${fontName}`;
    const m = context.measureText(txt);
    context.restore();
    return Math.max(1, m.width);
  };

  const adj = computeTextLayoutAdjustment(part, text, measureTextWidth, artwork);
  const lines = adj.lines;
  const finalFontSize = adj.fontSize;
  const hScale = adj.horizontalScale;
  const lineHeight = adj.lineHeight;

  const hasStroke = strokeOutline && Boolean(part.stroke && part.stroke.size > 0);
  const strokeSize = part.stroke?.size ?? 0;

  const textScaleX =
    typeof part.horizontalScale === 'number' && Number.isFinite(part.horizontalScale) && part.horizontalScale > 0
      ? part.horizontalScale
      : 1;
  const textScaleY =
    typeof part.verticalScale === 'number' && Number.isFinite(part.verticalScale) && part.verticalScale > 0
      ? part.verticalScale
      : 1;

  if (part.transform) {
    const [a, bm, c, d, e, f] = part.transform;
    const rawScaleY = Math.hypot(c, d);
    // Se fontSize não foi salvo no .skcartaz legado, deriva a partir dos bounds reais do PSD
    const effectiveFontSize = part.fontSize
      ? finalFontSize
      : Math.max(8, (height / 0.72) / Math.max(0.1, rawScaleY));

    // Preserva proporção vertical nativa do PSD mesmo em .skcartaz legados onde verticalScale não foi persistido
    let effScaleY = textScaleY;
    if (
      part.verticalScale == null &&
      part.fontSize &&
      lines.length === 1 &&
      (part.role === 'category' || part.role === 'complement')
    ) {
      const predictedCapH = effectiveFontSize * rawScaleY * 0.72;
      if (predictedCapH > 4 && height > predictedCapH * 1.15) {
        effScaleY = Math.min(2.5, height / predictedCapH);
      }
    }
    const effScaleX = textScaleX;

    const scaledA = a * effScaleX;
    const scaledB = bm * effScaleX;
    const scaledC = c * effScaleY;
    const scaledD = d * effScaleY;
    const scaleY = Math.hypot(scaledC, scaledD);
    const localStrokeWidth = Math.max(1, (strokeSize / Math.max(1, scaleY)) * 2);
    const targetCenterX = (b.left + b.right) / 2;
    const localTargetX = Math.abs(scaledA) > 0.001 ? (targetCenterX - e) / scaledA : 0;

    context.save();
    context.transform(scaledA, scaledB, scaledC, scaledD, e, f);
    context.translate(localTargetX, 0);
    context.scale(hScale, 1);
    context.font = `${fontStyle}${fontWeight} ${effectiveFontSize}px ${fontName}`;
    context.textAlign = 'center';
    context.textBaseline = 'alphabetic';

    const numLines = lines.length;
    const effLineHeight = part.fontSize ? lineHeight : effectiveFontSize * 1.1;
    // Quando multilinha, centraliza o bloco verticalmente em torno da baseline original
    const startY = numLines > 1 ? -((numLines - 1) * effLineHeight) / 2 : 0;

    lines.forEach((lineText, idx) => {
      const lineY = startY + idx * effLineHeight;
      if (hasStroke) {
        context.save();
        context.lineJoin = 'round';
        context.lineWidth = localStrokeWidth;
        context.strokeStyle = part.stroke?.color ?? '#000000';
        context.strokeText(lineText, 0, lineY);
        context.restore();
      }
      context.fillText(lineText, 0, lineY);
    });

    context.restore();
    return;
  }

  const cx = (b.left + b.right) / 2;
  const cy = (b.top + b.bottom) / 2;
  const numLines = lines.length;
  // Sem transform, garante que a altura de caixa de letras maiúsculas acompanhe os bounds reais do PSD
  const fallbackFontSize =
    !part.fontSize && numLines === 1 && (part.role === 'category' || part.role === 'complement')
      ? Math.max(finalFontSize, Math.round(height / 0.74))
      : finalFontSize;
  const boundsW = Math.max(20, b.right - b.left);
  let fallbackHScale = hScale * textScaleX;
  if (!part.fontSize && numLines === 1 && (part.role === 'category' || part.role === 'complement')) {
    const measuredW = measureTextWidth(lines[0], fallbackFontSize);
    if (measuredW > boundsW * 1.05) {
      fallbackHScale = Math.max(0.45, Math.min(1, boundsW / measuredW));
    }
  }
  const effLineHeight = numLines > 1 ? lineHeight : fallbackFontSize * 1.1;
  const startY = cy - ((numLines - 1) * effLineHeight) / 2;

  context.save();
  context.translate(cx, startY);
  context.scale(fallbackHScale, textScaleY);
  context.font = `${fontStyle}${fontWeight} ${fallbackFontSize}px ${fontName}`;
  context.textAlign = 'center';
  context.textBaseline = 'middle';

  lines.forEach((lineText, idx) => {
    const lineY = idx * effLineHeight;
    if (hasStroke) {
      context.save();
      context.lineJoin = 'round';
      context.lineWidth = Math.max(1, strokeSize * 2);
      context.strokeStyle = part.stroke?.color ?? '#000000';
      context.strokeText(lineText, 0, lineY);
      context.restore();
    }
    context.fillText(lineText, 0, lineY);
  });

  context.restore();
}

function quoteFont(value: string) {
  return `"${value.replace(/["\\]/g, '')}"`;
}

export type ImportedPngOptions = {
  width?: number;
  height?: number;
  validityText?: string;
  dynamicTexts?: DynamicPosterTexts;
};

export async function importedPng(
  artwork: ImportedArtwork,
  price: string,
  options?: ImportedPngOptions
): Promise<string> {
  const canvas = document.createElement('canvas');
  canvas.classList?.add(VALIDITY_TEXT_CLASS);
  const width = options?.width ?? 1748;
  const height = options?.height ?? 2480;
  await drawImported(
    canvas,
    artwork,
    price,
    width,
    height,
    options?.validityText,
    options?.dynamicTexts
  );
  return canvas.toDataURL('image/png');
}
