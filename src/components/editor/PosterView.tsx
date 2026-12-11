import { useEffect, useRef, useState } from 'react';
import type { ImportedArtwork, PartAdjustment, PosterTemplateModel } from '../../features/cartazes/types';
import {
  clampPartAdjustment,
  computeExpansionPlanForPrice,
  computeGroupAxisScaleAdjustments,
  computeGroupRotationAdjustments,
  computeGroupScaleAdjustments,
  computeGroupSnapAdjustment,
  computeSnapAdjustment,
  drawImported,
  getEditableParts,
  getEffectivePartBoundsInArtwork,
  getEffectivePartScales,
  getLockedGroupParts,
  getPartKey,
  getPartLayoutTransform,
  getPartsIntersectingRect,
  getRotateHandleGeometry,
  getUnionPartBounds,
  getUnrotatedPartBoxInArtwork,
  isPointInPartBounds,
  normalizeArtworkRect,
  snapRotationAngle,
  type ArtworkPriceExpansionPlan,
  type ClampedPartAdjustment,
  type MarqueePreview,
  type SnapGuides,
} from './importedRenderer';
import { extractSerializableArtwork, type PreparedPosterRenderPlan } from './posterRenderPlan';
import { preparePosterRenderOffThread } from './posterRenderWorkerClient';
import {
  DEFAULT_FORMAT_CONFIG,
  PosterFormatConfig,
} from '../../features/formatos/types';
import {
  getFormatDimensionsMm,
  getFormatLabel,
} from '../../features/formatos/service';
import {
  ExpositorPanelInfo,
  sliceCanvasIntoA3Panels,
} from '../../features/formatos/expositor';

export type Poster = {
  name: string;
  detail: string;
  price: string;
  unit: string;
  category?: string;
  artwork?: ImportedArtwork;
  validityText?: string;
  formatConfig?: PosterFormatConfig;
  expositorPanel?: ExpositorPanelInfo;
  hasBoxPrice?: boolean;
  boxQuantity?: number;
  boxUnitLabel?: string;
  boxPrice?: string;
  boxPackageType?: 'caixa' | 'fardo';
  boxPackageLabel?: string;
  unitBadgeMode?: 'auto' | 'un' | 'text';
  productImage?: { dataUrl: string; fileName?: string; bounds?: { left: number; top: number; right: number; bottom: number } };
  /** Comando explícito "Expandir preços" do documento (regra 2026-12-11). */
  priceExpansion?: boolean;
  posterModel?: PosterTemplateModel;
  showSurgicalGuides?: boolean;
};

export const initial: Poster = { name: 'REPOLHO', detail: 'VERDE', price: '2,89', unit: 'KG' };
export const sanitizePrice = (value: string) => {
  const normalized = value.replace(/[^\d,.]/g, '').replace('.', ',');
  const [whole = '0', fraction = ''] = normalized.split(',');
  return { whole: whole || '0', fraction: (fraction + '00').slice(0, 2) };
};

/**
 * Calcula a nova escala de uma camada ao usar a rolagem do mouse (wheel).
 * Rolagem para cima (deltaY < 0) aumenta; rolagem para baixo (deltaY > 0) diminui.
 * Segurar Shift aplica passo fino (1% em vez de 4%).
 */
export function computeWheelScaledValue(
  currentScale: number,
  deltaY: number,
  finePrecision = false
): number {
  if (!Number.isFinite(deltaY) || deltaY === 0) {
    return clampPartAdjustment({ dx: 0, dy: 0, scale: currentScale }).scale;
  }
  const step = finePrecision ? 0.01 : 0.04;
  const direction = deltaY < 0 ? 1 : -1;
  const rawNext = Number((currentScale + direction * step).toFixed(2));
  return clampPartAdjustment({ dx: 0, dy: 0, scale: rawNext }).scale;
}

export function PosterView({
  poster,
  isPrint = false,
  formatConfig,
  onRendered,
  showGrid = false,
  selectedPartKey = null,
  selectedPartKeys,
  lockPriceGroup = false,
  marqueeMode = false,
  onSelectPart,
  onSelectParts,
  onDoubleClickPart,
  onMarqueeComplete,
  onUpdatePartAdjustment,
  onUpdateMultiplePartAdjustments,
}: {
  poster: Poster;
  isPrint?: boolean;
  formatConfig?: PosterFormatConfig;
  onRendered?: () => void;
  showGrid?: boolean;
  selectedPartKey?: string | null;
  selectedPartKeys?: string[];
  lockPriceGroup?: boolean;
  marqueeMode?: boolean;
  onSelectPart?: (partKey: string | null) => void;
  onSelectParts?: (partKeys: string[]) => void;
  onDoubleClickPart?: (partKey: string) => void;
  onMarqueeComplete?: () => void;
  onUpdatePartAdjustment?: (partKey: string, adjustment: PartAdjustment) => void;
  onUpdateMultiplePartAdjustments?: (updates: Record<string, PartAdjustment>) => void;
}) {
  const activeFormat = formatConfig || poster.formatConfig || DEFAULT_FORMAT_CONFIG;
  const isExpositorPanel = Boolean(poster.expositorPanel);
  const dims = getFormatDimensionsMm(activeFormat);
  const widthMm = isExpositorPanel ? 297 : dims.width;
  const heightMm = isExpositorPanel ? 420 : dims.height;
  const isLandscape = heightMm < widthMm;

  const posterStyle: React.CSSProperties = isPrint
    ? {
        width: `${widthMm}mm`,
        height: `${heightMm}mm`,
      }
    : {
        aspectRatio: `${widthMm} / ${heightMm}`,
        width: isLandscape ? 560 : 444,
        height: isLandscape ? Math.round(560 * (heightMm / widthMm)) : Math.round(444 * (heightMm / widthMm)),
        maxWidth: '100%',
        position: 'relative',
      };

  const onRenderedRef = useRef(onRendered);
  onRenderedRef.current = onRendered;

  useEffect(() => {
    if (!poster.artwork) {
      if (typeof document !== 'undefined' && 'fonts' in document) {
        document.fonts.ready
          .then(() => onRenderedRef.current?.())
          .catch(() => onRenderedRef.current?.());
      } else {
        onRenderedRef.current?.();
      }
    }
  }, [
    poster.name,
    poster.detail,
    poster.price,
    poster.unit,
    poster.hasBoxPrice,
    poster.boxQuantity,
    poster.boxUnitLabel,
    poster.boxPrice,
    poster.boxPackageType,
    poster.boxPackageLabel,
    poster.posterModel,
    poster.artwork,
    activeFormat,
  ]);

  if (poster.artwork) {
    return (
      <ImportedPosterView
        poster={poster}
        isPrint={isPrint}
        formatConfig={activeFormat}
        onRendered={onRendered}
        showGrid={showGrid}
        selectedPartKey={selectedPartKey}
        selectedPartKeys={selectedPartKeys}
        lockPriceGroup={lockPriceGroup}
        marqueeMode={marqueeMode}
        onSelectPart={onSelectPart}
        onSelectParts={onSelectParts}
        onDoubleClickPart={onDoubleClickPart}
        onMarqueeComplete={onMarqueeComplete}
        onUpdatePartAdjustment={onUpdatePartAdjustment}
        onUpdateMultiplePartAdjustments={onUpdateMultiplePartAdjustments}
      />
    );
  }
  const { whole, fraction } = sanitizePrice(poster.price);
  return (
    <div
      className={`poster${poster.posterModel === 'destaque' ? ' poster-destaque' : ''}`}
      style={posterStyle}
      aria-label={`Prévia do cartaz ${getFormatLabel(activeFormat)}`}
    >
      <div className="poster-content">
        <div className="poster-name">{poster.name || 'PRODUTO'}</div>
        <div className="poster-rule" />
        <div className="poster-detail">{poster.detail || '\u00a0'}</div>
        <div className="poster-price">
          <span className="price-whole">{whole}</span>
          <div className="price-right">
            <span className="price-fraction">{fraction}</span>
            <span className="fraction-rule" />
            <span className="price-unit">{poster.unit || 'UN'}</span>
          </div>
        </div>
        {poster.validityText?.trim() && (
          <div className="poster-validity sk-validity-text">{poster.validityText.trim()}</div>
        )}
      </div>

      {/* Overlay visual da grade 2×2 para prévia do Expositor A3 no editor */}
      {activeFormat.paper === 'expositor-a3-2x2' && !isPrint && !isExpositorPanel && (
        <div
          className="expositor-preview-overlay"
          style={{
            position: 'absolute',
            inset: 0,
            pointerEvents: 'none',
            border: '2px solid rgba(37, 99, 235, 0.45)',
            boxSizing: 'border-box',
          }}
        >
          <div
            style={{
              position: 'absolute',
              top: 0,
              bottom: 0,
              left: '50%',
              width: 1,
              borderLeft: '1.5px dashed rgba(37, 99, 235, 0.7)',
            }}
          />
          <div
            style={{
              position: 'absolute',
              left: 0,
              right: 0,
              top: '50%',
              height: 1,
              borderTop: '1.5px dashed rgba(37, 99, 235, 0.7)',
            }}
          />
          <span style={{ position: 'absolute', top: 8, left: 8, background: 'rgba(30, 64, 175, 0.85)', color: '#fff', fontSize: 10, padding: '2px 6px', borderRadius: 4, fontWeight: 700 }}>
            Folha 1 (A3)
          </span>
          <span style={{ position: 'absolute', top: 8, right: 8, background: 'rgba(30, 64, 175, 0.85)', color: '#fff', fontSize: 10, padding: '2px 6px', borderRadius: 4, fontWeight: 700 }}>
            Folha 2 (A3)
          </span>
          <span style={{ position: 'absolute', bottom: 8, left: 8, background: 'rgba(30, 64, 175, 0.85)', color: '#fff', fontSize: 10, padding: '2px 6px', borderRadius: 4, fontWeight: 700 }}>
            Folha 3 (A3)
          </span>
          <span style={{ position: 'absolute', bottom: 8, right: 8, background: 'rgba(30, 64, 175, 0.85)', color: '#fff', fontSize: 10, padding: '2px 6px', borderRadius: 4, fontWeight: 700 }}>
            Folha 4 (A3)
          </span>
        </div>
      )}
    </div>
  );
}

function ImportedPosterView({
  poster,
  isPrint = false,
  formatConfig = DEFAULT_FORMAT_CONFIG,
  onRendered,
  showGrid = false,
  selectedPartKey = null,
  selectedPartKeys,
  lockPriceGroup = false,
  marqueeMode = false,
  onSelectPart,
  onSelectParts,
  onDoubleClickPart,
  onMarqueeComplete,
  onUpdatePartAdjustment,
  onUpdateMultiplePartAdjustments,
}: {
  poster: Poster & { artwork?: ImportedArtwork };
  isPrint?: boolean;
  formatConfig?: PosterFormatConfig;
  onRendered?: () => void;
  showGrid?: boolean;
  selectedPartKey?: string | null;
  selectedPartKeys?: string[];
  lockPriceGroup?: boolean;
  marqueeMode?: boolean;
  onSelectPart?: (partKey: string | null) => void;
  onSelectParts?: (partKeys: string[]) => void;
  onDoubleClickPart?: (partKey: string) => void;
  onMarqueeComplete?: () => void;
  onUpdatePartAdjustment?: (partKey: string, adjustment: PartAdjustment) => void;
  onUpdateMultiplePartAdjustments?: (updates: Record<string, PartAdjustment>) => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const onRenderedRef = useRef(onRendered);
  onRenderedRef.current = onRendered;
  const interactive =
    !isPrint &&
    Boolean((onSelectPart || onSelectParts) && onUpdatePartAdjustment && poster.artwork);
  const [dragCursor, setDragCursor] = useState<
    'default' | 'grab' | 'grabbing' | 'nwse-resize' | 'nesw-resize' | 'ew-resize' | 'ns-resize' | 'crosshair'
  >('default');
  const [activeSnapGuides, setActiveSnapGuides] = useState<SnapGuides | null>(null);
  const [marqueePreview, setMarqueePreview] = useState<MarqueePreview | null>(null);
  const [transformReadout, setTransformReadout] = useState<{ x: number; y: number; text: string } | null>(null);

  const activeSelectedKeys: string[] =
    selectedPartKeys !== undefined
      ? selectedPartKeys
      : selectedPartKey
        ? [selectedPartKey]
        : [];

  const commitSelection = (keys: string[]) => {
    const unique = Array.from(new Set(keys));
    if (onSelectParts) {
      onSelectParts(unique);
    } else {
      onSelectPart?.(unique[0] ?? null);
    }
  };

  const isExpositorPanel = Boolean(poster.expositorPanel);
  const dims = getFormatDimensionsMm(formatConfig);
  const widthMm = isExpositorPanel ? 297 : dims.width;
  const heightMm = isExpositorPanel ? 420 : dims.height;

  const dragStateRef = useRef<
    | {
        mode: 'move';
        partKey: string;
        startArtX: number;
        startArtY: number;
        origAdj: ClampedPartAdjustment;
        groupInitial: Record<string, ClampedPartAdjustment> | null;
      }
    | {
        mode: 'resize';
        handle: 'nw' | 'ne' | 'sw' | 'se';
        partKey: string;
        startArtX: number;
        startArtY: number;
        origAdj: ClampedPartAdjustment;
        centerX: number;
        centerY: number;
        startDist: number;
        pivotX: number;
        pivotY: number;
        origUnion: { left: number; top: number; right: number; bottom: number };
        groupInitial: Record<string, ClampedPartAdjustment>;
      }
    | {
        mode: 'axis-resize';
        handle: 'n' | 's' | 'w' | 'e';
        partKey: string;
        startArtX: number;
        startArtY: number;
        pivotX: number;
        pivotY: number;
        origUnion: { left: number; top: number; right: number; bottom: number };
        groupInitial: Record<string, ClampedPartAdjustment>;
      }
    | {
        mode: 'shift-stretch';
        partKey: string;
        clickedPartKey: string | null;
        startArtX: number;
        startArtY: number;
        centerX: number;
        centerY: number;
        origUnion: { left: number; top: number; right: number; bottom: number };
        groupInitial: Record<string, ClampedPartAdjustment>;
        moved: boolean;
      }
    | {
        mode: 'rotate';
        partKey: string;
        centerX: number;
        centerY: number;
        startAngleRad: number;
        origRotation: number;
        groupInitial: Record<string, ClampedPartAdjustment>;
      }
    | {
        mode: 'marquee';
        startArtX: number;
        startArtY: number;
        additive: boolean;
        baseSelection: string[];
        fromToolMode: boolean;
      }
    | null
  >(null);

  const clientToArtworkPoint = (clientX: number, clientY: number) => {
    const canvas = ref.current;
    const artwork = poster.artwork;
    if (!canvas || !artwork || !canvas.width || !canvas.height) return null;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const bitmapScale = Math.min(rect.width / canvas.width, rect.height / canvas.height);
    const bitmapOffsetX = (rect.width - canvas.width * bitmapScale) / 2;
    const bitmapOffsetY = (rect.height - canvas.height * bitmapScale) / 2;
    const canvasX = (clientX - rect.left - bitmapOffsetX) / bitmapScale;
    const canvasY = (clientY - rect.top - bitmapOffsetY) / bitmapScale;
    const artScale = Math.min(canvas.width / artwork.canvas.width, canvas.height / artwork.canvas.height);
    const artOffsetX = (canvas.width - artwork.canvas.width * artScale) / 2;
    const artOffsetY = (canvas.height - artwork.canvas.height * artScale) / 2;
    return {
      x: (canvasX - artOffsetX) / artScale,
      y: (canvasY - artOffsetY) / artScale,
    };
  };

  // Plano de expansão da INTERAÇÃO (correção 2026-12-11, Ponto 1): o
  // MESMO cálculo do passe de renderização (computeExpansionPlanForPrice
  // com os mesmos textos dinâmicos que o desenho recebe via
  // dynamicPayload), cacheado por identidade do artwork + campos do
  // poster. Moldura de seleção, hit-test, alças, marquee, snap e
  // shift+arrastar passam a ler a geometria EXPANDIDA — idêntica à
  // desenhada — em vez da geometria sem expansão. Como o plano deriva
  // do estado corrente, durante um arrastar o conjunto arrastado tem
  // ajuste manual e o seu fator é 1 (supressão), nos dois lados.
  const interactionPlanCacheRef = useRef<{
    artwork: ImportedArtwork | null;
    key: string;
    plan: ArtworkPriceExpansionPlan | null;
  }>({ artwork: null, key: '', plan: null });
  const getInteractionExpansionPlan = (): ArtworkPriceExpansionPlan | null => {
    const artwork = poster.artwork;
    if (!artwork) return null;
    const key = [
      poster.price,
      poster.hasBoxPrice ? '1' : '0',
      poster.boxPrice ?? '',
      poster.boxQuantity ?? '',
      poster.boxUnitLabel ?? '',
      poster.boxPackageType ?? '',
      poster.boxPackageLabel ?? '',
      poster.priceExpansion ? '1' : '0',
    ].join('|');
    const cache = interactionPlanCacheRef.current;
    if (cache.artwork === artwork && cache.key === key) return cache.plan;
    const plan = computeExpansionPlanForPrice(
      artwork,
      poster.price,
      {
        hasBoxPrice: poster.hasBoxPrice,
        boxPrice: poster.boxPrice,
        boxQuantity: poster.boxQuantity,
        boxUnitLabel: poster.boxUnitLabel,
        boxPackageType: poster.boxPackageType,
        boxPackageLabel: poster.boxPackageLabel,
        forcePriceExpansion: poster.priceExpansion,
      },
      ref.current?.getContext('2d') ?? null
    );
    interactionPlanCacheRef.current = { artwork, key, plan };
    return plan;
  };

  const getSelectionHandleHit = (
    pt: { x: number; y: number },
    parts: ReturnType<typeof getEditableParts>,
    keys: string[],
    canvasWidth: number,
    canvasHeight: number
  ): {
    handle: 'nw' | 'ne' | 'sw' | 'se' | 'n' | 's' | 'w' | 'e' | 'rotate';
    cursor: 'nwse-resize' | 'nesw-resize' | 'ew-resize' | 'ns-resize' | 'grab';
    union: { left: number; top: number; right: number; bottom: number };
  } | null => {
    if (keys.length === 0) return null;
    const keySet = new Set(keys);
    const selectedParts = parts.filter(p => keySet.has(getPartKey(p)));
    if (selectedParts.length === 0) return null;

    const pad = Math.max(4, canvasWidth * 0.006);
    const handleRadius = Math.max(22, canvasWidth * 0.026);

    let testPt = pt;
    let boxLeft: number;
    let boxRight: number;
    let boxTop: number;
    let boxBottom: number;
    let union: { left: number; top: number; right: number; bottom: number };

    if (selectedParts.length === 1) {
      const box = getUnrotatedPartBoxInArtwork(selectedParts[0], poster.artwork, poster.hasBoxPrice, getInteractionExpansionPlan());
      union = { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
      boxLeft = box.left - pad;
      boxRight = box.right + pad;
      boxTop = box.top - pad;
      boxBottom = box.bottom + pad;
      if (box.rotation !== 0) {
        const rad = (-box.rotation * Math.PI) / 180;
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);
        const rx = pt.x - box.cx;
        const ry = pt.y - box.cy;
        testPt = {
          x: box.cx + rx * cos - ry * sin,
          y: box.cy + rx * sin + ry * cos,
        };
      }
    } else {
      const groupUnion = getUnionPartBounds(selectedParts, poster.artwork, poster.hasBoxPrice, getInteractionExpansionPlan());
      if (!groupUnion) return null;
      union = groupUnion;
      boxLeft = groupUnion.left - pad;
      boxRight = groupUnion.right + pad;
      boxTop = groupUnion.top - pad;
      boxBottom = groupUnion.bottom + pad;
    }

    const rotateGeom = getRotateHandleGeometry(
      { left: boxLeft, top: boxTop, right: boxRight, bottom: boxBottom },
      canvasWidth,
      canvasHeight
    );
    if (Math.hypot(testPt.x - rotateGeom.knobX, testPt.y - rotateGeom.knobY) <= Math.max(handleRadius, rotateGeom.knobRadius + 12)) {
      return { handle: 'rotate', cursor: 'grab', union };
    }

    const midX = (boxLeft + boxRight) / 2;
    const midY = (boxTop + boxBottom) / 2;
    const handles: Array<{
      handle: 'nw' | 'ne' | 'sw' | 'se' | 'n' | 's' | 'w' | 'e';
      x: number;
      y: number;
      cursor: 'nwse-resize' | 'nesw-resize' | 'ew-resize' | 'ns-resize';
    }> = [
      { handle: 'nw', x: boxLeft, y: boxTop, cursor: 'nwse-resize' },
      { handle: 'ne', x: boxRight, y: boxTop, cursor: 'nesw-resize' },
      { handle: 'sw', x: boxLeft, y: boxBottom, cursor: 'nesw-resize' },
      { handle: 'se', x: boxRight, y: boxBottom, cursor: 'nwse-resize' },
      { handle: 'n', x: midX, y: boxTop, cursor: 'ns-resize' },
      { handle: 's', x: midX, y: boxBottom, cursor: 'ns-resize' },
      { handle: 'w', x: boxLeft, y: midY, cursor: 'ew-resize' },
      { handle: 'e', x: boxRight, y: midY, cursor: 'ew-resize' },
    ];
    for (const h of handles) {
      if (Math.hypot(testPt.x - h.x, testPt.y - h.y) <= handleRadius) {
        return { handle: h.handle, cursor: h.cursor, union };
      }
    }
    return null;
  };

  const formatTransformBadge = (
    primaryAdj: PartAdjustment | undefined,
    union: { left: number; top: number; right: number; bottom: number },
    ratioX: number,
    ratioY: number,
    canvasW: number,
    canvasH: number
  ) => {
    const { sx, sy } = getEffectivePartScales(primaryAdj);
    const lPct = Math.round(sx * 100);
    const aPct = Math.round(sy * 100);
    const curWcm = canvasW > 0 ? (((union.right - union.left) * ratioX) / canvasW) * (widthMm / 10) : 0;
    const curHcm = canvasH > 0 ? (((union.bottom - union.top) * ratioY) / canvasH) * (heightMm / 10) : 0;
    const dimText =
      Math.abs(ratioY - 1) < 0.005
        ? `${curWcm.toFixed(2).replace('.', ',')} cm`
        : Math.abs(ratioX - 1) < 0.005
          ? `${curHcm.toFixed(2).replace('.', ',')} cm`
          : `${curWcm.toFixed(1).replace('.', ',')}×${curHcm.toFixed(1).replace('.', ',')} cm`;
    return `L: ${lPct}% · A: ${aPct}% · ${dimText}`;
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!interactive || !poster.artwork || event.button !== 0) return;
    const pt = clientToArtworkPoint(event.clientX, event.clientY);
    if (!pt) return;

    const parts = getEditableParts(poster.artwork, poster);
    const pad = Math.max(8, poster.artwork.canvas.width * 0.01);
    const expansionPlan = getInteractionExpansionPlan();

    const buildAdjustmentMap = (keys: string[]) => {
      const keySet = new Set(keys);
      const map: Record<string, ClampedPartAdjustment> = {};
      for (const p of parts) {
        const k = getPartKey(p);
        if (keySet.has(k)) {
          map[k] = clampPartAdjustment(p.adjustments);
        }
      }
      return map;
    };

    const buildGroupInitial = (keys: string[]) => {
      if (!onUpdateMultiplePartAdjustments || keys.length <= 1) return null;
      const map = buildAdjustmentMap(keys);
      return Object.keys(map).length > 1 ? map : null;
    };

    const capturePriceGroup = (partRole: (typeof parts)[number]['role']) => {
      if (!lockPriceGroup || !onUpdateMultiplePartAdjustments) {
        return null;
      }
      const lockedParts = getLockedGroupParts(parts, partRole);
      if (lockedParts.length <= 1) return null;
      const map: Record<string, ClampedPartAdjustment> = {};
      for (const p of lockedParts) {
        map[getPartKey(p)] = clampPartAdjustment(p.adjustments);
      }
      return Object.keys(map).length > 1 ? map : null;
    };

    const resolveActiveTransformMap = (primaryPart: (typeof parts)[number]) => {
      const group =
        activeSelectedKeys.length > 1
          ? buildGroupInitial(activeSelectedKeys)
          : capturePriceGroup(primaryPart.role);
      if (group) return group;
      return { [getPartKey(primaryPart)]: clampPartAdjustment(primaryPart.adjustments) };
    };

    const startMarquee = () => {
      dragStateRef.current = {
        mode: 'marquee',
        startArtX: pt.x,
        startArtY: pt.y,
        additive: event.shiftKey,
        baseSelection: activeSelectedKeys,
        fromToolMode: marqueeMode,
      };
      setMarqueePreview({
        rect: normalizeArtworkRect(pt.x, pt.y, pt.x, pt.y),
        widthCm: 0,
        heightCm: 0,
      });
      event.currentTarget.setPointerCapture(event.pointerId);
      setDragCursor('crosshair');
    };

    // 0. Explicit marquee tool mode: dragging anywhere creates a selection rectangle
    if (marqueeMode) {
      startMarquee();
      return;
    }

    // 1. Check all transform handles (rotation knob + 4 corners + 4 middle edges for L/A independent scaling)
    if (activeSelectedKeys.length > 0) {
      const handleHit = getSelectionHandleHit(
        pt,
        parts,
        activeSelectedKeys,
        poster.artwork.canvas.width,
        poster.artwork.canvas.height
      );
      if (handleHit) {
        const primaryKey = activeSelectedKeys[0];
        const primaryPart = parts.find(p => getPartKey(p) === primaryKey);
        if (primaryPart) {
          const currentAdj = clampPartAdjustment(primaryPart.adjustments);
          const groupMap = resolveActiveTransformMap(primaryPart);
          const targetParts = parts.filter(p => Object.prototype.hasOwnProperty.call(groupMap, getPartKey(p)));
          const targetUnion = getUnionPartBounds(targetParts, poster.artwork, poster.hasBoxPrice, expansionPlan) ?? handleHit.union;
          const cx = (targetUnion.left + targetUnion.right) / 2;
          const cy = (targetUnion.top + targetUnion.bottom) / 2;

          if (handleHit.handle === 'rotate') {
            dragStateRef.current = {
              mode: 'rotate',
              partKey: primaryKey,
              centerX: cx,
              centerY: cy,
              startAngleRad: Math.atan2(pt.y - cy, pt.x - cx),
              origRotation: currentAdj.rotation ?? 0,
              groupInitial: groupMap,
            };
            event.currentTarget.setPointerCapture(event.pointerId);
            setDragCursor('grabbing');
            return;
          } else if (handleHit.handle === 'n' || handleHit.handle === 's' || handleHit.handle === 'w' || handleHit.handle === 'e') {
            const pivotX =
              handleHit.handle === 'e' ? targetUnion.left : handleHit.handle === 'w' ? targetUnion.right : cx;
            const pivotY =
              handleHit.handle === 's' ? targetUnion.top : handleHit.handle === 'n' ? targetUnion.bottom : cy;
            dragStateRef.current = {
              mode: 'axis-resize',
              handle: handleHit.handle,
              partKey: primaryKey,
              startArtX: pt.x,
              startArtY: pt.y,
              pivotX,
              pivotY,
              origUnion: targetUnion,
              groupInitial: groupMap,
            };
          } else {
            const pivotX = handleHit.handle === 'ne' || handleHit.handle === 'se' ? targetUnion.left : targetUnion.right;
            const pivotY = handleHit.handle === 'sw' || handleHit.handle === 'se' ? targetUnion.top : targetUnion.bottom;
            dragStateRef.current = {
              mode: 'resize',
              handle: handleHit.handle,
              partKey: primaryKey,
              startArtX: pt.x,
              startArtY: pt.y,
              origAdj: currentAdj,
              centerX: cx,
              centerY: cy,
              startDist: Math.max(16, Math.hypot(pt.x - cx, pt.y - cy)),
              pivotX,
              pivotY,
              origUnion: targetUnion,
              groupInitial: groupMap,
            };
          }
          event.currentTarget.setPointerCapture(event.pointerId);
          setDragCursor(handleHit.cursor);
          return;
        }
      }
    }

    // 2. Hit-test all visible editable parts (smallest area wins when overlapping, e.g. comma/fraction/packaging vs whole)
    const visibleParts = parts.filter(part => !part.hidden);
    const hits = visibleParts
      .map(part => {
        const eff = getEffectivePartBoundsInArtwork(part, poster.artwork, poster.hasBoxPrice, expansionPlan);
        const hit = isPointInPartBounds(pt, part, pad, poster.artwork, poster.hasBoxPrice, expansionPlan);
        const area = Math.max(1, (eff.right - eff.left) * (eff.bottom - eff.top));
        return { part, eff, hit, area };
      })
      .filter(item => item.hit)
      .sort((a, b) => a.area - b.area);

    // 2a. Shift + Mouse:
    // - Se clicou em camada NÃO selecionada: adiciona à seleção múltipla (Shift+clique).
    // - Se já existe camada selecionada ("ligada") e pressionou Shift sobre ela (ou dentro do bloco
    //   de múltiplas camadas selecionadas): ativa esticar/achatar livre (Largura L / Altura A) ao arrastar!
    if (event.shiftKey) {
      const hitKey = hits.length > 0 ? getPartKey(hits[0].part) : null;
      const clickedSelectedLayer = Boolean(hitKey && activeSelectedKeys.includes(hitKey));
      let insideSelectedUnion = false;
      let selectedUnion: { left: number; top: number; right: number; bottom: number } | null = null;
      if (activeSelectedKeys.length > 0) {
        const keySet = new Set(activeSelectedKeys);
        const selParts = parts.filter(p => keySet.has(getPartKey(p)));
        selectedUnion = getUnionPartBounds(selParts, poster.artwork, poster.hasBoxPrice, expansionPlan);
        if (
          selectedUnion &&
          pt.x >= selectedUnion.left - pad &&
          pt.x <= selectedUnion.right + pad &&
          pt.y >= selectedUnion.top - pad &&
          pt.y <= selectedUnion.bottom + pad
        ) {
          insideSelectedUnion = true;
        }
      }

      if (activeSelectedKeys.length > 0 && (clickedSelectedLayer || (insideSelectedUnion && !hitKey))) {
        const primaryKey = activeSelectedKeys[0];
        const primaryPart = parts.find(p => getPartKey(p) === primaryKey);
        if (primaryPart) {
          const groupMap = resolveActiveTransformMap(primaryPart);
          const targetParts = parts.filter(p => Object.prototype.hasOwnProperty.call(groupMap, getPartKey(p)));
          const targetUnion =
            getUnionPartBounds(targetParts, poster.artwork, poster.hasBoxPrice, expansionPlan) ??
            selectedUnion ??
            getEffectivePartBoundsInArtwork(primaryPart, poster.artwork, poster.hasBoxPrice, expansionPlan);
          dragStateRef.current = {
            mode: 'shift-stretch',
            partKey: primaryKey,
            clickedPartKey: hitKey,
            startArtX: pt.x,
            startArtY: pt.y,
            centerX: (targetUnion.left + targetUnion.right) / 2,
            centerY: (targetUnion.top + targetUnion.bottom) / 2,
            origUnion: targetUnion,
            groupInitial: groupMap,
            moved: false,
          };
          event.currentTarget.setPointerCapture(event.pointerId);
          setDragCursor('ew-resize');
          return;
        }
      }

      if (hits.length > 0 && hitKey) {
        const nextKeys = activeSelectedKeys.includes(hitKey)
          ? activeSelectedKeys.filter(k => k !== hitKey)
          : [...activeSelectedKeys, hitKey];
        commitSelection(nextKeys);
        setDragCursor('grab');
        return;
      }
    }

    // 2b. Clicking on a layer (either already part of a multi-selection or a single layer)
    if (hits.length > 0) {
      const chosen = hits[0].part;
      const key = getPartKey(chosen);
      const keepMultiSelection = activeSelectedKeys.length > 1 && activeSelectedKeys.includes(key);
      if (!keepMultiSelection) {
        commitSelection([key]);
      }
      const currentAdj = clampPartAdjustment(chosen.adjustments);
      const groupInitial = keepMultiSelection
        ? buildGroupInitial(activeSelectedKeys)
        : capturePriceGroup(chosen.role);
      dragStateRef.current = {
        mode: 'move',
        partKey: key,
        startArtX: pt.x,
        startArtY: pt.y,
        origAdj: currentAdj,
        groupInitial,
      };
      event.currentTarget.setPointerCapture(event.pointerId);
      setDragCursor('grabbing');
      return;
    }

    // 2c. Clicking inside the gap of an active multi-selection box moves the entire selected group
    if (!event.shiftKey && activeSelectedKeys.length > 1) {
      const keySet = new Set(activeSelectedKeys);
      const selectedParts = parts.filter(p => keySet.has(getPartKey(p)));
      const union = getUnionPartBounds(selectedParts, poster.artwork, poster.hasBoxPrice, expansionPlan);
      if (
        union &&
        pt.x >= union.left - pad &&
        pt.x <= union.right + pad &&
        pt.y >= union.top - pad &&
        pt.y <= union.bottom + pad
      ) {
        const primary = selectedParts[0];
        const primaryKey = getPartKey(primary);
        const currentAdj = clampPartAdjustment(primary.adjustments);
        dragStateRef.current = {
          mode: 'move',
          partKey: primaryKey,
          startArtX: pt.x,
          startArtY: pt.y,
          origAdj: currentAdj,
          groupInitial: buildGroupInitial(activeSelectedKeys),
        };
        event.currentTarget.setPointerCapture(event.pointerId);
        setDragCursor('grabbing');
        return;
      }
    }

    // 3. Empty canvas click & drag starts Photoshop-style marquee selection box
    startMarquee();
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!interactive || !poster.artwork) return;
    const pt = clientToArtworkPoint(event.clientX, event.clientY);
    if (!pt) return;

    const expansionPlan = getInteractionExpansionPlan();
    const drag = dragStateRef.current;
    if (drag) {
      if (drag.mode === 'marquee') {
        const rect = normalizeArtworkRect(drag.startArtX, drag.startArtY, pt.x, pt.y);
        const widthCm =
          poster.artwork.canvas.width > 0
            ? ((rect.right - rect.left) / poster.artwork.canvas.width) * (widthMm / 10)
            : undefined;
        const heightCm =
          poster.artwork.canvas.height > 0
            ? ((rect.bottom - rect.top) / poster.artwork.canvas.height) * (heightMm / 10)
            : undefined;
        setMarqueePreview({ rect, widthCm, heightCm });
        return;
      }

      const parts = getEditableParts(poster.artwork, poster);
      const draggedPart = parts.find(p => getPartKey(p) === drag.partKey);
      const applyBatchOrSingle = (batch: Record<string, PartAdjustment>) => {
        const keys = Object.keys(batch);
        if (keys.length === 0) return;
        if (keys.length > 1 && onUpdateMultiplePartAdjustments) {
          onUpdateMultiplePartAdjustments(batch);
        } else {
          const k = keys[0];
          onUpdatePartAdjustment?.(k, batch[k]);
        }
      };

      if (drag.mode === 'move') {
        if (drag.groupInitial && onUpdateMultiplePartAdjustments) {
          const groupKeys = new Set(Object.keys(drag.groupInitial));
          const groupParts = parts.filter(p => groupKeys.has(getPartKey(p)));
          const siblings = parts.filter(p => !groupKeys.has(getPartKey(p)));
          const rawArtDeltaX = Math.round(pt.x - drag.startArtX);
          const rawArtDeltaY = Math.round(pt.y - drag.startArtY);

          let artDeltaX = rawArtDeltaX;
          let artDeltaY = rawArtDeltaY;
          let guides: SnapGuides | null = null;
          if (!event.altKey) {
            const snapped = computeGroupSnapAdjustment(
              groupParts,
              rawArtDeltaX,
              rawArtDeltaY,
              drag.groupInitial,
              poster.artwork,
              siblings,
              showGrid,
              poster.hasBoxPrice,
              expansionPlan
            );
            artDeltaX = snapped.deltaX;
            artDeltaY = snapped.deltaY;
            guides =
              snapped.guides.verticalX !== null || snapped.guides.horizontalY !== null
                ? snapped.guides
                : null;
          }
          setActiveSnapGuides(guides);

          const partByKey = new Map(groupParts.map(p => [getPartKey(p), p] as const));
          const batch: Record<string, PartAdjustment> = {};
          for (const [k, init] of Object.entries(drag.groupInitial)) {
            const targetPart = partByKey.get(k);
            const lt = targetPart
              ? getPartLayoutTransform(targetPart, poster.artwork, poster.hasBoxPrice)
              : null;
            const partScale = lt && lt.scale > 0 ? lt.scale : 1;
            batch[k] = clampPartAdjustment({
              ...init,
              dx: init.dx + Math.round(artDeltaX / partScale),
              dy: init.dy + Math.round(artDeltaY / partScale),
            });
          }
          onUpdateMultiplePartAdjustments(batch);
        } else {
          const layoutTransform = draggedPart
            ? getPartLayoutTransform(draggedPart, poster.artwork, poster.hasBoxPrice)
            : null;
          const moveScale = layoutTransform ? layoutTransform.scale : 1;
          const rawDeltaX = Math.round((pt.x - drag.startArtX) / moveScale);
          const rawDeltaY = Math.round((pt.y - drag.startArtY) / moveScale);
          const rawDx = Math.round(drag.origAdj.dx + rawDeltaX);
          const rawDy = Math.round(drag.origAdj.dy + rawDeltaY);
          let finalDx = rawDx;
          let finalDy = rawDy;
          let guides: SnapGuides | null = null;

          // Hold Alt to bypass magnetic snapping (Photoshop convention)
          if (draggedPart && !event.altKey) {
            const siblings = parts.filter(p => getPartKey(p) !== drag.partKey);
            const snapped = computeSnapAdjustment(
              draggedPart,
              rawDx,
              rawDy,
              drag.origAdj.scale,
              poster.artwork,
              siblings,
              showGrid,
              drag.origAdj.scaleX ?? 1,
              drag.origAdj.scaleY ?? 1,
              poster.hasBoxPrice,
              expansionPlan
            );
            finalDx = snapped.dx;
            finalDy = snapped.dy;
            guides =
              snapped.guides.verticalX !== null || snapped.guides.horizontalY !== null
                ? snapped.guides
                : null;
          }
          setActiveSnapGuides(guides);
          onUpdatePartAdjustment?.(drag.partKey, {
            ...drag.origAdj,
            dx: finalDx,
            dy: finalDy,
          });
        }
        return;
      }

      if (drag.mode === 'rotate') {
        setActiveSnapGuides(null);
        const groupKeys = new Set(Object.keys(drag.groupInitial));
        const groupParts = parts.filter(p => groupKeys.has(getPartKey(p)));
        const currentAngleRad = Math.atan2(pt.y - drag.centerY, pt.x - drag.centerX);
        const rawDeltaDeg = ((currentAngleRad - drag.startAngleRad) * 180) / Math.PI;
        const snapped = snapRotationAngle(drag.origRotation + rawDeltaDeg, {
          snap15: event.shiftKey,
          disableMagnetic: event.altKey,
        });
        const appliedDeltaDeg = snapped.angle - drag.origRotation;
        const batch = computeGroupRotationAdjustments(
          groupParts,
          drag.groupInitial,
          drag.centerX,
          drag.centerY,
          appliedDeltaDeg,
          poster.artwork,
          poster.hasBoxPrice
        );
        applyBatchOrSingle(batch);
        const angleLabel = Number.isInteger(snapped.angle)
          ? `${snapped.angle}°`
          : `${snapped.angle.toFixed(1).replace('.', ',')}°`;
        setTransformReadout({
          x: pt.x,
          y: pt.y,
          text: snapped.angle === 0 ? 'Rotação: 0° (alinhado)' : `Rotação: ${angleLabel}`,
        });
        return;
      }

      if (drag.mode === 'axis-resize') {
        setActiveSnapGuides(null);
        const groupKeys = new Set(Object.keys(drag.groupInitial));
        const groupParts = parts.filter(p => groupKeys.has(getPartKey(p)));
        const origW = Math.max(24, drag.origUnion.right - drag.origUnion.left);
        const origH = Math.max(24, drag.origUnion.bottom - drag.origUnion.top);
        let ratioX = 1;
        let ratioY = 1;
        if (drag.handle === 'e') {
          ratioX = Math.max(0.2, (pt.x - drag.pivotX) / origW);
        } else if (drag.handle === 'w') {
          ratioX = Math.max(0.2, (drag.pivotX - pt.x) / origW);
        } else if (drag.handle === 's') {
          ratioY = Math.max(0.2, (pt.y - drag.pivotY) / origH);
        } else if (drag.handle === 'n') {
          ratioY = Math.max(0.2, (drag.pivotY - pt.y) / origH);
        }
        const batch = computeGroupAxisScaleAdjustments(
          groupParts,
          drag.groupInitial,
          drag.pivotX,
          drag.pivotY,
          ratioX,
          ratioY,
          poster.artwork,
          poster.hasBoxPrice
        );
        applyBatchOrSingle(batch);
        setTransformReadout({
          x: pt.x,
          y: pt.y,
          text: formatTransformBadge(
            batch[drag.partKey],
            drag.origUnion,
            ratioX,
            ratioY,
            poster.artwork.canvas.width,
            poster.artwork.canvas.height
          ),
        });
        return;
      }

      if (drag.mode === 'shift-stretch') {
        const deltaX = pt.x - drag.startArtX;
        const deltaY = pt.y - drag.startArtY;
        if (!drag.moved && Math.hypot(deltaX, deltaY) < 5) {
          return;
        }
        drag.moved = true;
        setActiveSnapGuides(null);

        const groupKeys = new Set(Object.keys(drag.groupInitial));
        const groupParts = parts.filter(p => groupKeys.has(getPartKey(p)));
        const origW = Math.max(60, drag.origUnion.right - drag.origUnion.left);
        const origH = Math.max(40, drag.origUnion.bottom - drag.origUnion.top);

        // Eixo predominante evita distorcer altura sem querer ao achatar largura (e vice-versa)
        const absX = Math.abs(deltaX);
        const absY = Math.abs(deltaY);
        let ratioX = 1;
        let ratioY = 1;
        if (absX > absY * 1.6) {
          ratioX = Math.max(0.25, (origW + deltaX * 2) / origW);
          if (dragCursor !== 'ew-resize') setDragCursor('ew-resize');
        } else if (absY > absX * 1.6) {
          ratioY = Math.max(0.25, (origH + deltaY * 2) / origH);
          if (dragCursor !== 'ns-resize') setDragCursor('ns-resize');
        } else {
          ratioX = Math.max(0.25, (origW + deltaX * 2) / origW);
          ratioY = Math.max(0.25, (origH + deltaY * 2) / origH);
          if (dragCursor !== 'nwse-resize') setDragCursor('nwse-resize');
        }

        const batch = computeGroupAxisScaleAdjustments(
          groupParts,
          drag.groupInitial,
          drag.centerX,
          drag.centerY,
          ratioX,
          ratioY,
          poster.artwork,
          poster.hasBoxPrice
        );
        applyBatchOrSingle(batch);
        setTransformReadout({
          x: pt.x,
          y: pt.y,
          text: formatTransformBadge(
            batch[drag.partKey],
            drag.origUnion,
            ratioX,
            ratioY,
            poster.artwork.canvas.width,
            poster.artwork.canvas.height
          ),
        });
        return;
      }

      // Corner resize: proportional by default; hold Shift for free independent Width/Height transform
      setActiveSnapGuides(null);
      const groupKeys = new Set(Object.keys(drag.groupInitial));
      const groupParts = parts.filter(p => groupKeys.has(getPartKey(p)));
      if (event.shiftKey) {
        const origW = Math.max(24, drag.origUnion.right - drag.origUnion.left);
        const origH = Math.max(24, drag.origUnion.bottom - drag.origUnion.top);
        const rawW = drag.handle === 'ne' || drag.handle === 'se' ? pt.x - drag.pivotX : drag.pivotX - pt.x;
        const rawH = drag.handle === 'sw' || drag.handle === 'se' ? pt.y - drag.pivotY : drag.pivotY - pt.y;
        const ratioX = Math.max(0.2, rawW / origW);
        const ratioY = Math.max(0.2, rawH / origH);
        const batch = computeGroupAxisScaleAdjustments(
          groupParts,
          drag.groupInitial,
          drag.pivotX,
          drag.pivotY,
          ratioX,
          ratioY,
          poster.artwork,
          poster.hasBoxPrice
        );
        applyBatchOrSingle(batch);
        setTransformReadout({
          x: pt.x,
          y: pt.y,
          text: formatTransformBadge(
            batch[drag.partKey],
            drag.origUnion,
            ratioX,
            ratioY,
            poster.artwork.canvas.width,
            poster.artwork.canvas.height
          ),
        });
      } else {
        const currentDist = Math.max(12, Math.hypot(pt.x - drag.centerX, pt.y - drag.centerY));
        const ratio = currentDist / drag.startDist;
        const batch = computeGroupScaleAdjustments(
          groupParts,
          drag.groupInitial,
          drag.centerX,
          drag.centerY,
          ratio,
          poster.artwork,
          poster.hasBoxPrice
        );
        applyBatchOrSingle(batch);
        setTransformReadout({
          x: pt.x,
          y: pt.y,
          text: formatTransformBadge(
            batch[drag.partKey],
            drag.origUnion,
            ratio,
            ratio,
            poster.artwork.canvas.width,
            poster.artwork.canvas.height
          ),
        });
      }
      return;
    }

    // Hover cursor affordance
    if (marqueeMode) {
      if (dragCursor !== 'crosshair') setDragCursor('crosshair');
      return;
    }
    const parts = getEditableParts(poster.artwork, poster);
    if (activeSelectedKeys.length > 0) {
      const handleHit = getSelectionHandleHit(
        pt,
        parts,
        activeSelectedKeys,
        poster.artwork.canvas.width,
        poster.artwork.canvas.height
      );
      if (handleHit) {
        if (dragCursor !== handleHit.cursor) setDragCursor(handleHit.cursor);
        return;
      }
    }
    const pad = Math.max(8, poster.artwork.canvas.width * 0.01);
    const overPart = parts.find(
      part => !part.hidden && isPointInPartBounds(pt, part, pad, poster.artwork, poster.hasBoxPrice, expansionPlan)
    );
    let overGroupBox = false;
    if (!overPart && activeSelectedKeys.length > 1) {
      const keySet = new Set(activeSelectedKeys);
      const union = getUnionPartBounds(
        parts.filter(p => keySet.has(getPartKey(p))),
        poster.artwork,
        poster.hasBoxPrice,
        expansionPlan
      );
      if (
        union &&
        pt.x >= union.left - pad &&
        pt.x <= union.right + pad &&
        pt.y >= union.top - pad &&
        pt.y <= union.bottom + pad
      ) {
        overGroupBox = true;
      }
    }
    const overSelectedWithShift =
      event.shiftKey &&
      activeSelectedKeys.length > 0 &&
      (Boolean(overPart && activeSelectedKeys.includes(getPartKey(overPart))) || overGroupBox);
    const nextCursor = overSelectedWithShift
      ? 'ew-resize'
      : overPart || overGroupBox
        ? 'grab'
        : 'crosshair';
    if (dragCursor !== nextCursor) setDragCursor(nextCursor);
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragStateRef.current;
    if (!drag) return;

    dragStateRef.current = null;
    setActiveSnapGuides(null);
    setTransformReadout(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }

    if (drag.mode === 'shift-stretch') {
      // Shift+clique rápido (sem arrastar) numa camada dentro de seleção múltipla remove-a da seleção
      if (!drag.moved && drag.clickedPartKey && activeSelectedKeys.length > 1) {
        commitSelection(activeSelectedKeys.filter(k => k !== drag.clickedPartKey));
      }
      setDragCursor('grab');
      return;
    }

    if (drag.mode === 'marquee') {
      setMarqueePreview(null);
      const pt = clientToArtworkPoint(event.clientX, event.clientY);
      if (pt && poster.artwork) {
        const dist = Math.hypot(pt.x - drag.startArtX, pt.y - drag.startArtY);
        if (dist < 6) {
          if (!drag.additive) {
            commitSelection([]);
          }
        } else {
          const rect = normalizeArtworkRect(drag.startArtX, drag.startArtY, pt.x, pt.y);
          const parts = getEditableParts(poster.artwork, poster).filter(part => !part.hidden);
          const matchedKeys = getPartsIntersectingRect(
            parts,
            rect,
            poster.artwork,
            poster.hasBoxPrice,
            getInteractionExpansionPlan()
          ).map(getPartKey);
          const nextKeys = drag.additive
            ? Array.from(new Set([...drag.baseSelection, ...matchedKeys]))
            : matchedKeys;
          commitSelection(nextKeys);
        }
      }
      if (drag.fromToolMode) {
        onMarqueeComplete?.();
      }
      setDragCursor('default');
      return;
    }

    setDragCursor('grab');
  };

  const handleDoubleClick = (event: React.MouseEvent<HTMLCanvasElement>) => {
    if (!interactive || !poster.artwork || !onDoubleClickPart) return;
    const pt = clientToArtworkPoint(event.clientX, event.clientY);
    if (!pt) return;
    const parts = getEditableParts(poster.artwork, poster).filter(part => !part.hidden);
    const pad = Math.max(8, poster.artwork.canvas.width * 0.01);
    const dblExpansionPlan = getInteractionExpansionPlan();
    const hits = parts
      .map(part => {
        const eff = getEffectivePartBoundsInArtwork(part, poster.artwork, poster.hasBoxPrice, dblExpansionPlan);
        const hit = isPointInPartBounds(pt, part, pad, poster.artwork, poster.hasBoxPrice, dblExpansionPlan);
        const area = Math.max(1, (eff.right - eff.left) * (eff.bottom - eff.top));
        return { part, hit, area };
      })
      .filter(item => item.hit)
      .sort((a, b) => a.area - b.area);
    if (hits.length > 0) {
      const key = getPartKey(hits[0].part);
      commitSelection([key]);
      onDoubleClickPart(key);
    }
  };

  // Mantém referência atualizada para rolagem rápida do mouse sem recriar o listener
  const wheelStateRef = useRef({
    interactive,
    artwork: poster.artwork,
    boxContext: {
      price: poster.price,
      priceExpansion: poster.priceExpansion,
      hasBoxPrice: poster.hasBoxPrice,
      boxPrice: poster.boxPrice,
      boxQuantity: poster.boxQuantity,
      boxUnitLabel: poster.boxUnitLabel,
      boxPackageType: poster.boxPackageType,
      boxPackageLabel: poster.boxPackageLabel,
      productImage: poster.productImage,
    },
    activeSelectedKeys,
    lockPriceGroup,
    onUpdatePartAdjustment,
    onUpdateMultiplePartAdjustments,
  });
  wheelStateRef.current = {
    interactive,
    artwork: poster.artwork,
    boxContext: {
      price: poster.price,
      priceExpansion: poster.priceExpansion,
      hasBoxPrice: poster.hasBoxPrice,
      boxPrice: poster.boxPrice,
      boxQuantity: poster.boxQuantity,
      boxUnitLabel: poster.boxUnitLabel,
      boxPackageType: poster.boxPackageType,
      boxPackageLabel: poster.boxPackageLabel,
      productImage: poster.productImage,
    },
    activeSelectedKeys,
    lockPriceGroup,
    onUpdatePartAdjustment,
    onUpdateMultiplePartAdjustments,
  };

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || isPrint) return;

    const handleWheel = (event: WheelEvent) => {
      const state = wheelStateRef.current;
      if (!state.interactive || !state.artwork || state.activeSelectedKeys.length === 0) return;
      if (!Number.isFinite(event.deltaY) || event.deltaY === 0) return;

      const parts = getEditableParts(state.artwork, state.boxContext);
      const primaryKey = state.activeSelectedKeys[0];
      const activePart = parts.find(p => getPartKey(p) === primaryKey);
      if (!activePart) return;

      // Ponto 1 (2026-12-11): os pivôs da rolagem usam a união EXPANDIDA,
      // como as demais superfícies de interação.
      const wheelExpansionPlan = computeExpansionPlanForPrice(
        state.artwork,
        state.boxContext.price ?? '',
        {
          hasBoxPrice: state.boxContext.hasBoxPrice,
          boxPrice: state.boxContext.boxPrice,
          boxQuantity: state.boxContext.boxQuantity,
          boxUnitLabel: state.boxContext.boxUnitLabel,
          boxPackageType: state.boxContext.boxPackageType,
          boxPackageLabel: state.boxContext.boxPackageLabel,
          forcePriceExpansion: state.boxContext.priceExpansion,
        },
        canvas.getContext('2d')
      );

      // Bloqueia a rolagem da página enquanto redimensiona a(s) camada(s) selecionada(s)
      event.preventDefault();

      const currentAdj = clampPartAdjustment(activePart.adjustments);
      const nextScale = computeWheelScaledValue(currentAdj.scale, event.deltaY, event.shiftKey);
      if (nextScale === currentAdj.scale) return;

      const ratio = currentAdj.scale > 0 ? nextScale / currentAdj.scale : 1;

      if (state.activeSelectedKeys.length > 1 && state.onUpdateMultiplePartAdjustments) {
        const keySet = new Set(state.activeSelectedKeys);
        const selectedParts = parts.filter(p => keySet.has(getPartKey(p)));
        const union = getUnionPartBounds(selectedParts, state.artwork, state.boxContext.hasBoxPrice, wheelExpansionPlan);
        if (union && selectedParts.length > 1) {
          const initialMap: Record<string, ClampedPartAdjustment> = {};
          for (const p of selectedParts) {
            initialMap[getPartKey(p)] = clampPartAdjustment(p.adjustments);
          }
          const batch = computeGroupScaleAdjustments(
            selectedParts,
            initialMap,
            (union.left + union.right) / 2,
            (union.top + union.bottom) / 2,
            ratio,
            state.artwork,
            state.boxContext.hasBoxPrice
          );
          state.onUpdateMultiplePartAdjustments(batch);
          return;
        }
      }

      if (state.lockPriceGroup && state.onUpdateMultiplePartAdjustments) {
        const priceParts = getLockedGroupParts(parts, activePart.role);
        const union = getUnionPartBounds(priceParts, state.artwork, state.boxContext.hasBoxPrice, wheelExpansionPlan);
        const initialMap: Record<string, ClampedPartAdjustment> = {};
        for (const p of priceParts) {
          initialMap[getPartKey(p)] = clampPartAdjustment(p.adjustments);
        }
        if (union && priceParts.length > 1) {
          const batch = computeGroupScaleAdjustments(
            priceParts,
            initialMap,
            (union.left + union.right) / 2,
            (union.top + union.bottom) / 2,
            ratio,
            state.artwork,
            state.boxContext.hasBoxPrice
          );
          state.onUpdateMultiplePartAdjustments(batch);
          return;
        }
      }

      state.onUpdatePartAdjustment?.(primaryKey, {
        ...currentAdj,
        scale: nextScale,
      });
    };

    canvas.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      canvas.removeEventListener('wheel', handleWheel);
    };
  }, [isPrint]);

  const isLandscape = heightMm < widthMm;

  // Preserva proporção exata nativa da arte PSD caso disponível para evitar bordas vazias
  const nativeAspect = poster.artwork?.canvas?.width && poster.artwork?.canvas?.height
    ? `${poster.artwork.canvas.width} / ${poster.artwork.canvas.height}`
    : `${widthMm} / ${heightMm}`;

  const posterStyle: React.CSSProperties = isPrint
    ? {
        width: `${widthMm}mm`,
        height: `${heightMm}mm`,
      }
    : {
        aspectRatio: nativeAspect,
        width: isLandscape ? 560 : 444,
        height: isLandscape ? Math.round(560 * (heightMm / widthMm)) : Math.round(444 * (heightMm / widthMm)),
        maxWidth: '100%',
        position: 'relative',
      };

  useEffect(() => {
    const canvas = ref.current;
    let cancelled = false;
    let rafId: number | null = null;
    const abortController = typeof AbortController !== 'undefined' ? new AbortController() : null;

    const schedulePaint = (paintFn: () => void) => {
      if (cancelled) return;
      if (!isPrint && typeof window !== 'undefined' && 'requestAnimationFrame' in window) {
        rafId = window.requestAnimationFrame(() => {
          rafId = null;
          if (!cancelled) paintFn();
        });
      } else {
        paintFn();
      }
    };

    const executeDraw = async () => {
      if (cancelled) return;
      if (canvas && poster.artwork) {
        const dynamicPayload = {
          category: poster.category,
          name: poster.name,
          complement: poster.detail,
          unit: poster.unit,
          hasBoxPrice: poster.hasBoxPrice,
          boxQuantity: poster.boxQuantity,
          boxUnitLabel: poster.boxUnitLabel,
          boxPrice: poster.boxPrice,
          boxPackageType: poster.boxPackageType,
          boxPackageLabel: poster.boxPackageLabel,
          unitBadgeMode: poster.unitBadgeMode,
          forcePriceExpansion: poster.priceExpansion,
          productImage: poster.productImage,
          showSurgicalGuides: isPrint ? false : poster.showSurgicalGuides,
          showGrid: isPrint ? false : showGrid,
          selectedPartKey: isPrint ? null : (activeSelectedKeys[0] ?? null),
          selectedPartKeys: isPrint ? null : activeSelectedKeys,
          marqueePreview: isPrint ? null : marqueePreview,
          activeSnapGuides: isPrint ? null : activeSnapGuides,
          transformReadout: isPrint ? null : transformReadout,
        };

        const serializableDynamic = {
          category: dynamicPayload.category,
          name: dynamicPayload.name,
          complement: dynamicPayload.complement,
          unit: dynamicPayload.unit,
          hasBoxPrice: dynamicPayload.hasBoxPrice,
          boxQuantity: dynamicPayload.boxQuantity,
          boxUnitLabel: dynamicPayload.boxUnitLabel,
          boxPrice: dynamicPayload.boxPrice,
          boxPackageType: dynamicPayload.boxPackageType,
          boxPackageLabel: dynamicPayload.boxPackageLabel,
          unitBadgeMode: dynamicPayload.unitBadgeMode,
          forcePriceExpansion: dynamicPayload.forcePriceExpansion,
          hasProductImage: Boolean(poster.productImage?.dataUrl),
          productImageBounds: poster.productImage?.bounds,
          showSurgicalGuides: dynamicPayload.showSurgicalGuides,
          showGrid: dynamicPayload.showGrid,
          selectedPartKey: dynamicPayload.selectedPartKey,
          selectedPartKeys: dynamicPayload.selectedPartKeys,
          marqueePreview: dynamicPayload.marqueePreview,
          activeSnapGuides: dynamicPayload.activeSnapGuides,
        };

        if (poster.expositorPanel) {
          // Modo Expositor A3: prepara serialização no WebWorker (no preview) e extrai quadrante A3
          const fullW = isPrint ? 3508 : 1754;
          const fullH = isPrint ? 4960 : 2480;
          let preparedPlan: PreparedPosterRenderPlan | undefined;
          if (!isPrint) {
            try {
              preparedPlan = await preparePosterRenderOffThread(
                {
                  artwork: extractSerializableArtwork(poster.artwork),
                  price: poster.price,
                  outputWidth: fullW,
                  outputHeight: fullH,
                  validityText: poster.validityText,
                  dynamicTexts: serializableDynamic,
                },
                abortController?.signal
              );
            } catch {
              if (cancelled) return;
            }
          }
          if (cancelled || !poster.artwork) return;

          schedulePaint(() => {
            if (cancelled || !poster.artwork) return;
            const fullCanvas = document.createElement('canvas');
            void drawImported(
              fullCanvas,
              poster.artwork,
              poster.price,
              fullW,
              fullH,
              poster.validityText,
              dynamicPayload,
              preparedPlan
            )
              .then(() => {
                if (cancelled) return;
                const panels = sliceCanvasIntoA3Panels(fullCanvas, isPrint ? 300 : 150);
                const targetPanel = panels[poster.expositorPanel!.index] || panels[0];
                if (canvas.width !== targetPanel.width) canvas.width = targetPanel.width;
                if (canvas.height !== targetPanel.height) canvas.height = targetPanel.height;
                const ctx = canvas.getContext('2d');
                if (ctx) {
                  ctx.drawImage(targetPanel, 0, 0);
                }
                fullCanvas.width = 0;
                fullCanvas.height = 0;
                panels.forEach(p => { p.width = 0; p.height = 0; });
                onRenderedRef.current?.();
              })
              .catch(() => {
                if (!cancelled) onRenderedRef.current?.();
              });
          });
        } else {
          // Modo Padrão: gera a 300 DPI proporcional ao formato
          let targetW: number;
          let targetH: number;
          if (isPrint) {
            targetW = Math.round((widthMm / 25.4) * 300);
            targetH = Math.round((heightMm / 25.4) * 300);
          } else if (poster.artwork?.canvas?.width && poster.artwork?.canvas?.height) {
            const artRatio = poster.artwork.canvas.width / poster.artwork.canvas.height;
            const baseH = Math.round(heightMm * 6);
            targetH = baseH;
            targetW = Math.round(baseH * artRatio);
          } else {
            targetW = Math.round(widthMm * 6);
            targetH = Math.round(heightMm * 6);
          }

          let preparedPlan: PreparedPosterRenderPlan | undefined;
          if (!isPrint) {
            try {
              preparedPlan = await preparePosterRenderOffThread(
                {
                  artwork: extractSerializableArtwork(poster.artwork),
                  price: poster.price,
                  outputWidth: targetW,
                  outputHeight: targetH,
                  validityText: poster.validityText,
                  dynamicTexts: serializableDynamic,
                },
                abortController?.signal
              );
            } catch {
              if (cancelled) return;
            }
          }
          if (cancelled || !poster.artwork) return;

          schedulePaint(() => {
            if (cancelled || !poster.artwork) return;
            void drawImported(
              canvas,
              poster.artwork,
              poster.price,
              targetW,
              targetH,
              poster.validityText,
              dynamicPayload,
              preparedPlan
            )
              .then(() => {
                if (!cancelled) {
                  onRenderedRef.current?.();
                }
              })
              .catch(() => {
                if (!cancelled) {
                  onRenderedRef.current?.();
                }
              });
          });
        }
      } else {
        onRenderedRef.current?.();
      }
    };

    void executeDraw();

    return () => {
      cancelled = true;
      abortController?.abort();
      if (rafId !== null && typeof window !== 'undefined') {
        window.cancelAnimationFrame(rafId);
      }
      if (canvas && isPrint) {
        canvas.width = 0;
        canvas.height = 0;
      }
    };
  }, [
    poster.artwork,
    poster.artwork?.posterModel,
    poster.posterModel,
    poster.price,
    poster.validityText,
    poster.category,
    poster.name,
    poster.detail,
    poster.unit,
    poster.hasBoxPrice,
    poster.boxQuantity,
    poster.boxUnitLabel,
    poster.boxPrice,
    poster.boxPackageType,
    poster.boxPackageLabel,
    poster.productImage,
    poster.showSurgicalGuides,
    poster.expositorPanel,
    isPrint,
    widthMm,
    heightMm,
    showGrid,
    selectedPartKey,
    selectedPartKeys,
    marqueePreview,
    activeSnapGuides,
    transformReadout,
  ]);

  return (
    <div
      className="poster imported-poster"
      style={posterStyle}
      aria-label={`Prévia da arte PSD em ${getFormatLabel(formatConfig)}`}
    >
      <canvas
        ref={ref}
        className="sk-validity-text"
        onPointerDown={interactive ? handlePointerDown : undefined}
        onPointerMove={interactive ? handlePointerMove : undefined}
        onPointerUp={interactive ? handlePointerUp : undefined}
        onPointerCancel={interactive ? handlePointerUp : undefined}
        onDoubleClick={interactive ? handleDoubleClick : undefined}
        style={{
          width: '100%',
          height: '100%',
          objectFit: 'contain',
          display: 'block',
          fontFamily: 'Arial, sans-serif',
          fontWeight: 700,
          cursor: interactive ? dragCursor : undefined,
          touchAction: interactive ? 'none' : undefined,
        }}
      />

      {/* Overlay visual da grade 2×2 para prévia do Expositor A3 no editor */}
      {formatConfig.paper === 'expositor-a3-2x2' && !isPrint && !isExpositorPanel && (
        <div
          className="expositor-preview-overlay"
          style={{
            position: 'absolute',
            inset: 0,
            pointerEvents: 'none',
            border: '2px solid rgba(37, 99, 235, 0.45)',
            boxSizing: 'border-box',
          }}
        >
          <div
            style={{
              position: 'absolute',
              top: 0,
              bottom: 0,
              left: '50%',
              width: 1,
              borderLeft: '1.5px dashed rgba(37, 99, 235, 0.7)',
            }}
          />
          <div
            style={{
              position: 'absolute',
              left: 0,
              right: 0,
              top: '50%',
              height: 1,
              borderTop: '1.5px dashed rgba(37, 99, 235, 0.7)',
            }}
          />
          <span style={{ position: 'absolute', top: 8, left: 8, background: 'rgba(30, 64, 175, 0.85)', color: '#fff', fontSize: 10, padding: '2px 6px', borderRadius: 4, fontWeight: 700 }}>
            Folha 1 (A3)
          </span>
          <span style={{ position: 'absolute', top: 8, right: 8, background: 'rgba(30, 64, 175, 0.85)', color: '#fff', fontSize: 10, padding: '2px 6px', borderRadius: 4, fontWeight: 700 }}>
            Folha 2 (A3)
          </span>
          <span style={{ position: 'absolute', bottom: 8, left: 8, background: 'rgba(30, 64, 175, 0.85)', color: '#fff', fontSize: 10, padding: '2px 6px', borderRadius: 4, fontWeight: 700 }}>
            Folha 3 (A3)
          </span>
          <span style={{ position: 'absolute', bottom: 8, right: 8, background: 'rgba(30, 64, 175, 0.85)', color: '#fff', fontSize: 10, padding: '2px 6px', borderRadius: 4, fontWeight: 700 }}>
            Folha 4 (A3)
          </span>
        </div>
      )}
    </div>
  );
}
