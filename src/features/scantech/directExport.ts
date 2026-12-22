import { readPsd, writePsd, initializeCanvas, type Layer, type Psd } from 'ag-psd';
import type { ScantechExportJob, ScantechExportJobResult, ScantechExportBatchResult } from './types';
import type {
  ImportedArtwork,
  ImportedLayerInfo,
  ImportedPricePart,
  ImportedTextRole,
  PosterTemplateModel,
} from '../cartazes/types';
import { isTauri, invoke } from '@tauri-apps/api/core';
import { readPsdByPath } from '../psd/service';
import { colorHex } from '../psd/importer';
import { computeTextLayoutAdjustment } from '../psd/textAdjustment';
import {
  buildDynamicBoxParts,
  composeScantechValidityLine,
  isBoxPriceGroupRole,
  isVirtualBoxLayerId,
  isVirtualLayerId,
  normalizeValidityTransform,
  partHasEffectiveAdjustment,
  resolveFontFamily,
  resolveFontWeight,
  VIRTUAL_BOX_LAYER_IDS,
  type EditablePartsBoxContext,
} from '../../components/editor/importedRenderer';
import { OFFICIAL_BOX_LAYERS, BOX_TEMPLATE_CANVAS, OFFICIAL_UN_LAYER_META, OFFICIAL_UN_LAYER_DEFLATED_BASE64 } from './boxModelTemplate';
import {
  attachSkaleeMetadataToPsd,
  checkSkaleePartConsistency,
  layerFinalGeometryBox,
  readSkaleeMetadataFromPsd,
  SKALEE_PART_CONSISTENCY_TOLERANCE_PX,
  type SkaleeBox,
  type SkaleeOriginalEntry,
  type SkaleeStoredAdjustment,
  type SkaleeStoredPart,
  type SkaleeVirtualPart,
} from './skaleePsdMetadata';
import {
  boxDividerYForPosterModel,
  boxWholeHorizontalCompression,
  computeBoxWholeFit,
  computeCaixaGroupLayout,
  computeDestaqueGroupLayout,
  computeScantechCaixaGroupLayout,
  computePriceGroupExpansion,
  computeSafePriceFactor,
  computeUpperObstacleBottom,
  computeWholePriceLimits,
  computeWholeWidthFit,
  estimateZulliaWidth,
  expandBoxAroundPivotX,
  expandTransformAroundPivotX,
  PRICE_EXPANSION_RULE_VERSION,
  transformDistortion,
  type GroupPriceLayout,
  type PriceExpansionObstacle,
  type PriceExpansionPartInput,
  type PriceExpansionPlan,
  type PriceGroupExpansion,
  type WholePriceObstacle,
} from './priceLayout';
import {
  computeTransformedTextBitmapBounds,
  type TextLineMetrics,
} from './textBitmapBounds';

let canvasReady = false;
export function ensureCanvasInitialized(): void {
  if (canvasReady) return;
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    canvasReady = true;
    return;
  }
  const makeImageData = (w: number, h: number) => ({
    data: new Uint8ClampedArray(w * h * 4),
    width: w,
    height: h,
  });
  initializeCanvas(
    ((w: number, h: number) => ({
      width: w,
      height: h,
      getContext: () => ({
        getImageData: (_x: number, _y: number, cw: number, ch: number) => makeImageData(cw, ch),
        createImageData: (cw: number, ch: number) => makeImageData(cw, ch),
        putImageData: () => {},
      }),
    })) as any,
    makeImageData as any
  );
  canvasReady = true;
}

/**
 * Contexto de medição para a geometria dinâmica da faixa da caixa
 * (buildDynamicBoxParts): usa o canvas real quando disponível — a MESMA
 * medição da prévia. No canvas simulado dos testes (measureText devolve
 * len×10), devolve um contexto determinístico por razão de caractere,
 * igual ao fallback interno de measureBoxTextWidth, para a geometria não
 * depender de larguras fictícias.
 */
function resolveBoxMeasureContext(): any {
  const scratch = createLayerCanvas(10, 10);
  const ctx = scratch?.getContext?.('2d');
  if (!ctx || typeof ctx.measureText !== 'function') return null;
  try {
    ctx.font = '50px "Zullia", sans-serif';
    const probe = ctx.measureText('0000').width;
    if (probe === 4 * 10) {
      const fake: any = {
        font: '',
        measureText: (t: string) => {
          const m = /(\d+(?:\.\d+)?)px/.exec(String(fake.font ?? ''));
          const fs = m ? parseFloat(m[1]) : 50;
          return { width: Math.max(fs * 0.5, t.length * fs * 0.54) };
        },
        save: () => undefined,
        restore: () => undefined,
      };
      return fake;
    }
  } catch {
    // medição indisponível: usa o contexto real abaixo
  }
  return ctx;
}

export function resolveLayerByPath(
  container: { children?: Layer[] },
  pathStr: string | null | undefined
): Layer | null {
  if (!pathStr || !container?.children) return null;

  // 1. Tenta resolver como índice numérico (ex: "22" ou "0.2")
  const parts = pathStr.split('.');
  let current: any = container;
  let isNumeric = true;
  for (const part of parts) {
    const idx = parseInt(part, 10);
    if (isNaN(idx) || !current?.children || idx < 0 || idx >= current.children.length) {
      isNumeric = false;
      break;
    }
    current = current.children[idx];
  }
  if (isNumeric && current && current !== container) {
    return current;
  }

  // 2. Fallback: busca por nome exato da camada
  for (const child of container.children) {
    if (child.name === pathStr) return child;
    if (child.children) {
      const found = resolveLayerByPath(child, pathStr);
      if (found) return found;
    }
  }

  return null;
}

function createLayerCanvas(w: number, h: number): any {
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  const makeImageData = (cw: number, ch: number) => ({
    data: new Uint8ClampedArray(cw * ch * 4),
    width: cw,
    height: ch,
  });
  return {
    width: w,
    height: h,
    getContext: () => ({
      getImageData: (_x: number, _y: number, cw: number, ch: number) => makeImageData(cw, ch),
      createImageData: (cw: number, ch: number) => makeImageData(cw, ch),
      putImageData: () => {},
      clearRect: () => {},
      fillText: () => {},
      strokeText: () => {},
      save: () => {},
      restore: () => {},
      setTransform: () => {},
      measureText: (txt: string) => ({ width: txt.length * 10 }),
      translate: () => {},
      rotate: () => {},
      beginPath: () => {},
      ellipse: () => {},
      fill: () => {},
      stroke: () => {},
    }),
  };
}

function renderUnBadgeToCanvas(width: number, height: number): any {
  const canvas = createLayerCanvas(width, height);
  const ctx = canvas.getContext?.('2d');
  if (!ctx) return canvas;

  ctx.save?.();
  ctx.clearRect?.(0, 0, width, height);

  const cx = width / 2;
  const cy = height / 2;
  const rx = Math.max(25, width * 0.46);
  const ry = Math.max(18, height * 0.40);

  ctx.translate?.(cx, cy);
  ctx.rotate?.(-0.06);
  ctx.beginPath?.();
  ctx.ellipse?.(0, 0, rx, ry, 0, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill?.();
  ctx.lineWidth = Math.max(5, Math.round(ry * 0.18));
  ctx.strokeStyle = '#000000';
  ctx.stroke?.();

  const fontPx = Math.round(ry * 1.25);
  ctx.font = `900 ${fontPx}px "Arial Black", ArialMT, Impact, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#000000';
  ctx.fillText?.('UN', 0, 2);
  ctx.restore?.();

  return canvas;
}

/**
 * Calcula a matriz afim de transformação de Reais ajustada com precisão cirúrgica,
 * garantindo alinhamento à direita junto à vírgula e escala horizontal para evitar
 * colisões com centavos ou limites da página no Photoshop CS6.
 */
export function computeAdjustedWholeTransform(
  wholeLayer: Layer,
  newWhole: string,
  fractionLayer?: Layer | null,
  canvasWidth = 1179,
  extraObstacleLayers?: Array<Layer | null | undefined>,
  safeFactor = 1,
  originalTextOverride?: string,
  // Geometria do ARTWORK (.skcartaz): quando informada, o fit nasce do
  // transform ORIGINAL do inteiro e os limites vêm dos bounds/transforms
  // originais — nunca do estado assado do PSD-fonte. Sem isto, salvar a
  // partir de um PSD já exportado recalculava o fit sobre o resultado do
  // fit anterior e o ajuste manual era reaplicado por cima (rotação de
  // 180° desfeita, inteiro 1,66× mais largo, 71% do glifo fora da página
  // no Achocolatado real — diagnóstico 2026-12-09).
  geometryOverride?: {
    baseTransform?: readonly number[] | null;
    wholeLeft?: number;
    wholeRight?: number;
    /** Transforms originais dos obstáculos, na ordem [fração, ...extras]. */
    obstacleTransforms?: ReadonlyArray<readonly number[] | null | undefined>;
  } | null
): {
  transform: [number, number, number, number, number, number];
  horizontalScale: number;
} | null {
  if (!wholeLayer.text?.transform || wholeLayer.text.transform.length !== 6) {
    return null;
  }
  const baseTransform =
    geometryOverride?.baseTransform && geometryOverride.baseTransform.length === 6
      ? geometryOverride.baseTransform
      : wholeLayer.text.transform;
  const [a, bm, c, d, e, f] = baseTransform;
  // O lote troca o texto da camada ANTES de chamar esta função; sem o
  // override, o "texto original" lido seria o texto NOVO e o deltaU de
  // recentralização sairia de outra âncora (prévia/individual usam o texto
  // original do PSD). Quem já chamou com o texto original não muda nada.
  const origText = (originalTextOverride ?? wholeLayer.text.text ?? '0').trim() || '0';
  const value = newWhole.trim();

  // Espelho da prévia (drawPart, ramo do inteiro): texto INALTERADO é
  // desenhado com o transform original puro, SEM fit de largura — o fit
  // só existe para acomodar dígitos novos. Sem esta guarda, a exportação
  // comprimia e recentralizava preços que não mudaram (no Achocolatado
  // real: hScale 0,948 aplicado pela exportação × 1,0 na prévia para o
  // mesmo "8", quebrando o espelho prévia×PSD em ~40px).
  if (value === origText) {
    return {
      transform: [a, bm, c, d, e, f] as [number, number, number, number, number, number],
      horizontalScale: 1,
    };
  }
  const fontSize = typeof wholeLayer.text.style?.fontSize === 'number' && wholeLayer.text.style.fontSize > 0
    ? wholeLayer.text.style.fontSize
    : 50;

  // Medição no espaço do transform usando canvas se disponível, com fallback para métricas Zullia
  // (estimador partilhado com a prévia em priceLayout.ts).
  let origLocal = 0;
  let measuredLocal = 0;

  const canvas = createLayerCanvas(10, 10);
  const ctx = canvas?.getContext?.('2d');
  if (ctx && typeof ctx.measureText === 'function') {
    ctx.font = `400 ${fontSize}px "Zullia", sans-serif`;
    origLocal = ctx.measureText(origText).width;
    measuredLocal = ctx.measureText(value).width;
  }

  if (origLocal <= 0 || isNaN(origLocal) || origLocal === origText.length * 10) {
    origLocal = estimateZulliaWidth(origText, fontSize);
  }
  if (measuredLocal <= 0 || isNaN(measuredLocal) || measuredLocal === value.length * 10) {
    measuredLocal = estimateZulliaWidth(value, fontSize);
  }

  const scaleX = Math.hypot(a, bm);

  // Limites horizontais partilhados com a prévia
  // (priceLayout.computeWholePriceLimits): a esquerda do obstáculo vem da
  // matriz transform, nunca do layer.left inflado por padding de bitmap.
  // Antes a exportação usava max(34% do canvas, vão), o que deixava passar
  // texto largo sem comprimir — a prévia comprimia.
  const obstacleLayers: Array<Layer | null | undefined> = [
    fractionLayer,
    ...(extraObstacleLayers ?? []),
  ];
  const toObstacle = (layer?: Layer | null, obstacleIndex = -1): WholePriceObstacle | null => {
    if (!layer?.text) return null;
    const overrideTransform =
      obstacleIndex >= 0 ? geometryOverride?.obstacleTransforms?.[obstacleIndex] : undefined;
    return {
      text: (layer.text.text || '99').trim() || '99',
      fontSize:
        typeof layer.text.style?.fontSize === 'number' && layer.text.style.fontSize > 0
          ? layer.text.style.fontSize
          : 50,
      transform:
        overrideTransform && overrideTransform.length === 6
          ? (overrideTransform as [number, number, number, number, number, number])
          : layer.text.transform && layer.text.transform.length === 6
            ? (layer.text.transform as [number, number, number, number, number, number])
            : null,
      boundsLeft: typeof layer.left === 'number' ? layer.left : canvasWidth * 0.52,
    };
  };
  const { availableWidth } = computeWholePriceLimits({
    wholeLeft:
      typeof geometryOverride?.wholeLeft === 'number'
        ? geometryOverride.wholeLeft
        : typeof wholeLayer.left === 'number'
          ? wholeLayer.left
          : 0,
    wholeRight:
      typeof geometryOverride?.wholeRight === 'number'
        ? geometryOverride.wholeRight
        : typeof wholeLayer.right === 'number'
          ? wholeLayer.right
          : canvasWidth,
    obstacles: obstacleLayers
      .map((layer, idx) => toObstacle(layer, idx))
      .filter((o): o is WholePriceObstacle => o !== null),
  });

  // Composição ÚNICA com a prévia (priceLayout.computeWholeWidthFit):
  // trava de segurança PRIMEIRO, fit de largura sobre o texto já reduzido.
  // Antes a exportação fazia o fit na fonte cheia (computeHorizontalScale
  // sobre a largura integral, piso 0,35 — a guarda de "mesmo ou menos
  // dígitos" e o piso 0,48 já tinham sido removidos) e aplicava a redução
  // depois, na matriz: com os dois ajustes juntos (ex.: 999,99 com
  // obstáculo) o PSD saía com largura = disponível × fator, ~21% menor
  // que a prévia, e o deltaU também divergia. O fator em si continua sendo
  // aplicado pelo chamador na matriz (applySafePriceFactorIfAny /
  // applyBatchSafePriceFactor) — aqui ele só entra na MEDIÇÃO do fit.
  const { hScale, deltaU } = computeWholeWidthFit({
    origLocal,
    measuredLocal,
    scaleX,
    availableWidth,
    safeFactor,
  });
  const targetTx = e + deltaU * a;
  // Trava de baseline: se o texto for horizontal, mantém estritamente f sem flutuar para cima ou para baixo
  const isHorizontal = Math.abs(bm) < 0.15;
  const targetTy = isHorizontal ? f : f + deltaU * bm;

  return {
    transform: [
      a * hScale,
      bm * hScale,
      c,
      d,
      targetTx,
      targetTy,
    ],
    horizontalScale: hScale,
  };
}

/**
 * Renderiza o texto atualizado diretamente no canal de bitmap (layer.canvas) com bounds expandidos
 * e matriz afim de transformação (transform).
 * No Photoshop CS6, camadas de texto dependem do canal de bitmap para exibição imediata ao abrir o arquivo.
 * Se o bitmap for descartado, o Photoshop CS6 colapsa os bounds da camada para 0x0, deixando o texto invisível.
 * Se o bitmap for estreito, o texto e os efeitos (traçado de 74px e dropShadow) são cortados nas bordas.
 * Esta função mede o texto de verdade e calcula os bounds pela geometria
 * transformada completa (textBitmapBounds.computeTransformedTextBitmapBounds:
 * cantos do retângulo local mapeados pela matriz + margem de efeitos, com o
 * limite da página aplicado só no fim), aplica a matriz afim nativa
 * (setTransform) e desenha o novo texto com a cor e baseline exatos da
 * camada, garantindo exibição instantânea, completa e sem cortes — inclusive
 * com rotações/escalas manuais do editor, que são preservadas, nunca
 * normalizadas.
 */
export function renderTextLayerToBitmap(
  layer: Layer,
  newText: string,
  docWidth?: number,
  docHeight?: number,
  previousTextLength?: number
): void {
  // Descarta os pixels legados antigos em cache
  delete layer.imageData;

  const rawLeft = layer.left ?? 0;
  const rawRight = layer.right ?? rawLeft;
  const rawTop = layer.top ?? 0;
  const rawBottom = layer.bottom ?? rawTop;

  const transform = layer.text?.transform;
  const hasTransform = Array.isArray(transform) && transform.length === 6;

  const style = layer.text?.style ?? layer.text?.styleRuns?.[0]?.style;
  const hScale =
    typeof style?.horizontalScale === 'number' && Number.isFinite(style.horizontalScale) && style.horizontalScale > 0
      ? style.horizontalScale
      : 1;
  const vScale =
    typeof style?.verticalScale === 'number' && Number.isFinite(style.verticalScale) && style.verticalScale > 0
      ? style.verticalScale
      : 1;
  const lines = newText
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter((l, idx, arr) => l.length > 0 || arr.length === 1);
  const longestLineLen = Math.max(1, ...lines.map(l => l.length));

  const oldLen =
    typeof previousTextLength === 'number' && previousTextLength > 0
      ? previousTextLength
      : Math.max(1, (layer.text?.text ?? '').trim().length);
  const charDiff = Math.max(0, longestLineLen - oldLen);
  const extraWidth = charDiff * 160;

  const fontName = style?.font?.name ?? 'Zullia';
  const fontFamily = resolveFontFamily(fontName, '"Brush Hand New", Arial, Impact, sans-serif');
  const fontWeight = style?.fauxBold ? '700' : resolveFontWeight(fontName, '400');
  const fontStyle = style?.fauxItalic ? 'italic ' : '';
  const fontSize = typeof style?.fontSize === 'number' && style.fontSize > 0 ? style.fontSize : 50;
  const effLeading =
    style?.autoLeading === false && typeof style.leading === 'number' && style.leading > 0
      ? style.leading
      : fontSize * 1.1;
  const fontString = `${fontStyle}${fontWeight} ${fontSize}px ${fontFamily}`;
  const justification =
    layer.text?.paragraphStyle?.justification ??
    layer.text?.paragraphStyleRuns?.[0]?.style?.justification;
  const resolvedAlign: CanvasTextAlign =
    justification === 'left' || justification === 'justify-left'
      ? 'left'
      : justification === 'right' || justification === 'justify-right'
        ? 'right'
        : 'center';

  let newLeft: number;
  let newTop: number;
  let newRight: number;
  let newBottom: number;

  if (hasTransform) {
    // Caixa pela geometria transformada real (textBitmapBounds): mede cada
    // linha no canvas (métricas reais da fonte; no canvas simulado dos
    // testes, que devolve len*10, cai para o estimador Zullia partilhado
    // com a prévia) e mapeia os 4 cantos do retângulo local do texto pela
    // matriz completa. A estimativa antiga — só módulos da matriz e
    // ascent/descent fixos em torno da âncora — cortava 45–50% do glifo em
    // camadas rotacionadas (diagnóstico 2026-12-08).
    const scratch = createLayerCanvas(10, 10);
    const mctx = scratch?.getContext?.('2d');
    const lineMetrics: TextLineMetrics[] = lines.map(line => {
      let inkLeft: number | null = null;
      let inkRight: number | null = null;
      let ascent = fontSize * 1.05;
      let descent = fontSize * 0.35;
      if (mctx && typeof mctx.measureText === 'function') {
        try {
          mctx.font = fontString;
          mctx.textAlign = resolvedAlign;
          const m = mctx.measureText(line);
          if (
            m &&
            typeof m.width === 'number' &&
            m.width > 0 &&
            m.width !== line.length * 10
          ) {
            if (
              typeof m.actualBoundingBoxLeft === 'number' &&
              typeof m.actualBoundingBoxRight === 'number'
            ) {
              // Intervalo de tinta em relação ao ponto de alinhamento —
              // inclui o bearing negativo (a tinta passa da largura de
              // avanço; sem isto rotações cortavam ~3px da borda do glifo).
              inkLeft = -m.actualBoundingBoxLeft;
              inkRight = m.actualBoundingBoxRight;
            } else {
              inkLeft =
                resolvedAlign === 'left' ? 0 : resolvedAlign === 'right' ? -m.width : -m.width / 2;
              inkRight = inkLeft + m.width;
            }
            if (typeof m.actualBoundingBoxAscent === 'number' && m.actualBoundingBoxAscent > 0) {
              ascent = m.actualBoundingBoxAscent;
            }
            if (typeof m.actualBoundingBoxDescent === 'number' && m.actualBoundingBoxDescent >= 0) {
              descent = m.actualBoundingBoxDescent;
            }
          }
        } catch {
          // medição indisponível: fica o estimador abaixo
        }
      }
      if (inkLeft === null || inkRight === null) {
        const w = estimateZulliaWidth(line, fontSize);
        inkLeft = resolvedAlign === 'left' ? 0 : resolvedAlign === 'right' ? -w : -w / 2;
        inkRight = inkLeft + w;
      }
      return { left: inkLeft, right: inkRight, ascent, descent };
    });

    // Margem de efeitos com a MESMA matemática do composite
    // (applyCompositeLayerShadow): sombra desloca a tinta e o blur a
    // espalha; o traço externo/centrado cresce para fora do glifo.
    let shadowMargin: { dx: number; dy: number; blur: number } | null = null;
    const shadow = layer.effects?.dropShadow?.find(item => item.enabled !== false);
    if (shadow) {
      const dist =
        typeof shadow.distance === 'number' ? shadow.distance : (shadow.distance?.value ?? 0);
      const angle = typeof shadow.angle === 'number' ? shadow.angle : 120;
      const size = typeof shadow.size === 'number' ? shadow.size : (shadow.size?.value ?? 0);
      if (dist !== 0 || size !== 0) {
        const angleRad = (angle * Math.PI) / 180;
        shadowMargin = {
          dx: -Math.cos(angleRad) * dist,
          dy: Math.sin(angleRad) * dist,
          blur: size,
        };
      }
    }
    let strokeOutset = 0;
    const stroke = layer.effects?.stroke?.find(item => item.enabled !== false);
    if (stroke) {
      const size = typeof stroke.size === 'number' ? stroke.size : (stroke.size?.value ?? 0);
      strokeOutset = stroke.position === 'inside' ? 0 : stroke.position === 'center' ? size / 2 : size;
    }

    const bounds = computeTransformedTextBitmapBounds({
      transform: transform as [number, number, number, number, number, number],
      hScale,
      vScale,
      lines: lineMetrics,
      leading: effLeading,
      shadow: shadowMargin,
      strokeOutset,
      pad: 2,
      docWidth,
      docHeight,
    });
    newLeft = bounds.left;
    newTop = bounds.top;
    newRight = bounds.right;
    newBottom = bounds.bottom;
  } else {
    const padX = 80 + extraWidth;
    const padY = 50;
    newLeft = Math.max(0, Math.round(rawLeft - padX));
    newRight =
      typeof docWidth === 'number' && docWidth > 0
        ? Math.min(docWidth, Math.round(rawRight + padX))
        : Math.round(rawRight + padX);
    newTop = Math.max(0, Math.round(rawTop - padY));
    newBottom =
      typeof docHeight === 'number' && docHeight > 0
        ? Math.min(docHeight, Math.round(rawBottom + padY))
        : Math.round(rawBottom + padY);
    newRight = Math.max(newLeft + 1, newRight);
    newBottom = Math.max(newTop + 1, newBottom);
  }

  layer.left = newLeft;
  layer.right = newRight;
  layer.top = newTop;
  layer.bottom = newBottom;

  const width = Math.max(1, layer.right - layer.left);
  const height = Math.max(1, layer.bottom - layer.top);

  const canvas = createLayerCanvas(width, height);
  layer.canvas = canvas;

  try {
    const ctx = canvas.getContext?.('2d');
    if (ctx) {
      ctx.clearRect?.(0, 0, width, height);
      ctx.save?.();

      // Nunca assamos layer.effects.stroke dentro de layer.canvas: o Photoshop aplica o efeito Stroke
      // dinamicamente sobre os pixels da camada; assar strokeText aqui causava traçado duplo/borrado
      // em textos como "PILSEN / LATA - 269ML" e "CAIXA COM" até clicar na camada no Photoshop.
      // O preview composto (buildCompositeCanvasFromLayers) aplica layer.effects.stroke uma única vez.
      delete (layer as any).__skaleeBitmapHasStroke;
      ctx.fillStyle = colorHex(style?.fillColor as any, 'title');

      if (hasTransform) {
        const [a, b, c, d, tx, ty] = transform;
        const localTx = tx - newLeft;
        const localTy = ty - newTop;

        // Aplica a matriz afim + horizontalScale/verticalScale nativos do Photoshop
        ctx.setTransform?.(a * hScale, b * hScale, c * vScale, d * vScale, localTx, localTy);
        ctx.textAlign = resolvedAlign;
        ctx.textBaseline = 'alphabetic';
        ctx.font = fontString;

        lines.forEach((lineText, idx) => {
          const lineY = idx * effLeading;
          ctx.fillText?.(lineText, 0, lineY);
        });
      } else {
        const fontSize = Math.max(12, Math.round((height / Math.max(1, lines.length)) * 0.75));
        const effLeading = fontSize * 1.15;
        ctx.font = `${fontStyle}${fontWeight} ${fontSize}px ${fontFamily}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const startY = height / 2 - ((lines.length - 1) * effLeading) / 2;
        lines.forEach((lineText, idx) => {
          const lineY = startY + idx * effLeading;
          ctx.fillText?.(lineText, width / 2, lineY);
        });
      }

      ctx.restore?.();
    }
  } catch {
    // mock / fallback
  }
}

function mapBlendMode(mode: Layer['blendMode']): GlobalCompositeOperation {
  const supported: Partial<Record<NonNullable<Layer['blendMode']>, GlobalCompositeOperation>> = {
    normal: 'source-over',
    multiply: 'multiply',
    screen: 'screen',
    overlay: 'overlay',
    darken: 'darken',
    lighten: 'lighten',
    difference: 'difference',
    exclusion: 'exclusion',
    'color dodge': 'color-dodge',
    'color burn': 'color-burn',
    'hard light': 'hard-light',
    'soft light': 'soft-light',
    hue: 'hue',
    saturation: 'saturation',
    color: 'color',
    luminosity: 'luminosity',
  };
  return supported[mode ?? 'normal'] ?? 'source-over';
}

function applyCompositeLayerShadow(ctx: CanvasRenderingContext2D, layer: Layer): void {
  const shadow = layer.effects?.dropShadow?.find(item => item.enabled !== false);
  if (!shadow) return;
  const rawDist = typeof shadow.distance === 'number' ? shadow.distance : (shadow.distance?.value ?? 0);
  const rawAngle = typeof shadow.angle === 'number' ? shadow.angle : 120;
  const angle = (rawAngle * Math.PI) / 180;
  const size = typeof shadow.size === 'number' ? shadow.size : (shadow.size?.value ?? 0);
  if (rawDist === 0 && size === 0) return;
  ctx.shadowOffsetX = -Math.cos(angle) * rawDist;
  ctx.shadowOffsetY = Math.sin(angle) * rawDist;
  ctx.shadowBlur = size;
  ctx.shadowColor = colorHex(shadow.color as any, 'title');
}

/**
 * Reconstrói a imagem achatada (composite) do PSD a partir das camadas visíveis com fundo branco.
 * Evita que o ag-psd grave uma prévia global preta (R=0,G=0,B=0,A=255) quando psd.canvas foi removido,
 * garantindo exibição fiel imediata no Condutor de Impressão e visualizadores de arquivos.
 */
export function buildCompositeCanvasFromLayers(psd: Psd): HTMLCanvasElement | null {
  if (
    typeof document === 'undefined' ||
    typeof document.createElement !== 'function' ||
    typeof HTMLCanvasElement === 'undefined' ||
    !psd.width ||
    !psd.height
  ) {
    return null;
  }

  try {
    const composite = document.createElement('canvas');
    composite.width = psd.width;
    composite.height = psd.height;
    const ctx = composite.getContext('2d');
    if (!ctx) return null;

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, psd.width, psd.height);

    const drawTree = (layers: Layer[], parentVisible: boolean) => {
      for (const layer of layers) {
        const visible = parentVisible && !layer.hidden;
        if (!visible) continue;
        if (layer.children) {
          drawTree(layer.children, visible);
          continue;
        }

        const left = layer.left ?? 0;
        const top = layer.top ?? 0;
        const alpha = typeof layer.opacity === 'number'
          ? Math.min(1, layer.opacity > 1 ? layer.opacity / 255 : layer.opacity)
          : 1;

        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.globalCompositeOperation = mapBlendMode(layer.blendMode);

        const drawSourceWithStroke = (source: HTMLCanvasElement) => {
          const alreadyStroked = Boolean((layer as any).__skaleeBitmapHasStroke);
          const activeStroke = alreadyStroked ? undefined : layer.effects?.stroke?.find(item => item.enabled !== false);
          const rawSize = activeStroke
            ? (typeof activeStroke.size === 'number' ? activeStroke.size : (activeStroke.size?.value ?? 0))
            : 0;
          const pos = activeStroke?.position ?? 'outside';
          const radius = pos === 'inside' ? 0 : Math.min(10, pos === 'center' ? rawSize / 2 : rawSize);
          if (radius >= 0.5 && source.width > 0 && source.height > 0) {
            const tint = document.createElement('canvas');
            tint.width = source.width;
            tint.height = source.height;
            const tctx = tint.getContext('2d');
            if (tctx) {
              tctx.drawImage(source, 0, 0);
              tctx.globalCompositeOperation = 'source-in';
              tctx.fillStyle = colorHex(activeStroke?.color as any, 'title');
              tctx.fillRect(0, 0, tint.width, tint.height);
              const rings = radius > 1.5 ? [radius * 0.5, radius] : [radius];
              for (const r of rings) {
                const steps = r >= 2 ? 12 : 8;
                for (let i = 0; i < steps; i++) {
                  const angle = (i * Math.PI * 2) / steps;
                  ctx.drawImage(tint, left + Math.cos(angle) * r, top + Math.sin(angle) * r);
                }
              }
            }
          }
          ctx.drawImage(source, left, top);
        };

        if (layer.canvas) {
          applyCompositeLayerShadow(ctx, layer);
          drawSourceWithStroke(layer.canvas as HTMLCanvasElement);
        } else if (layer.imageData && layer.imageData.width > 0 && layer.imageData.height > 0) {
          const tmp = document.createElement('canvas');
          tmp.width = layer.imageData.width;
          tmp.height = layer.imageData.height;
          const tmpCtx = tmp.getContext('2d');
          if (tmpCtx) {
            const imgData =
              typeof ImageData !== 'undefined' && layer.imageData instanceof ImageData
                ? layer.imageData
                : new ImageData(
                    new Uint8ClampedArray(layer.imageData.data),
                    layer.imageData.width,
                    layer.imageData.height
                  );
            tmpCtx.putImageData(imgData, 0, 0);
            applyCompositeLayerShadow(ctx, layer);
            drawSourceWithStroke(tmp);
          }
        } else if (layer.vectorFill?.type === 'color') {
          const width = (layer.right ?? left) - left;
          const height = (layer.bottom ?? top) - top;
          if (width > 0 && height > 0) {
            applyCompositeLayerShadow(ctx, layer);
            ctx.fillStyle = colorHex(layer.vectorFill.color as any, 'title');
            ctx.fillRect(left, top, width, height);
          }
        }

        ctx.restore();
      }
    };

    drawTree(psd.children ?? [], true);
    return composite;
  } catch {
    return null;
  }
}

export function invalidateTextLayerPixelCache(layer: Layer): void {
  delete layer.canvas;
  delete layer.imageData;
}

export function findFirstTextLayerMatching(
  container: { children?: Layer[] },
  pattern: RegExp
): Layer | null {
  if (!container?.children) return null;
  for (const layer of container.children) {
    if (!layer.hidden && layer.text && pattern.test(layer.text.text || '')) {
      return layer;
    }
    if (layer.children) {
      const found = findFirstTextLayerMatching(layer, pattern);
      if (found) return found;
    }
  }
  return null;
}

/**
 * Harmoniza a camada de data de validade e as camadas irmãs do rodapé de vencimento
 * (VENCIMENTO, ITEM PRÓXIMO AO VENCIMENTO, NÃO EFETUAMOS A TROCA) no PSD exportado:
 * - Padroniza camadas em Arial para Arial-BoldMT (peso 700, sem fauxBold duplicado),
 *   garantindo consistência entre letras e números (fim do contraste Arial Bold x Regular)
 * - Remove esticamento horizontal excessivo da data (ex.: 1.288x -> ~0.76x acompanhando "VENCIMENTO")
 * Retorna as camadas irmãs do rodapé que tiveram a fonte atualizada (para re-renderização de bitmap).
 */
export function harmonizeValidityLayerWithVencimento(psd: Psd, valLayer: Layer): Layer[] {
  if (!valLayer.text) return [];

  const VENCIMENTO_FOOTER_RE = /^\s*(?:vencimento|item\s+pr[oó]ximo\s+ao\s+vencimento|n[aã]o\s+efetuamos\s+a\s+troca)\b/i;
  const footerSiblings: Layer[] = [];
  let vencimentoLabelSibling: Layer | null = null;

  const collectSiblings = (layers?: Layer[]) => {
    if (!layers) return;
    for (const l of layers) {
      if (l === valLayer || l.hidden) continue;
      const textStr = (l.text?.text || l.name || '').trim();
      if (l.text && VENCIMENTO_FOOTER_RE.test(textStr)) {
        footerSiblings.push(l);
        if (!vencimentoLabelSibling && /^\s*vencimento\b/i.test(textStr)) {
          vencimentoLabelSibling = l;
        }
      }
      if (l.children) {
        collectSiblings(l.children);
      }
    }
  };

  collectSiblings(psd.children);

  const promoteArialLayerToBold = (target: Layer): boolean => {
    if (!target.text) return false;
    const baseStyle = target.text.style ?? target.text.styleRuns?.[0]?.style;
    const fontName = baseStyle?.font?.name;
    if (fontName && !/arial/i.test(fontName)) return false;

    let changed = false;
    const applyBold = (st?: NonNullable<Layer['text']>['style']) => {
      if (!st) return;
      const currentName = st.font?.name;
      if (currentName && !/arial/i.test(currentName)) return;
      if (currentName !== 'Arial-BoldMT') {
        st.font = { ...(st.font ?? {}), name: 'Arial-BoldMT' };
        changed = true;
      }
      if (st.fauxBold) {
        st.fauxBold = false;
        changed = true;
      }
    };

    if (!target.text.style && !Array.isArray(target.text.styleRuns)) {
      target.text.style = { font: { name: 'Arial-BoldMT' }, fauxBold: false };
      changed = true;
    } else {
      applyBold(target.text.style);
      if (Array.isArray(target.text.styleRuns)) {
        for (const run of target.text.styleRuns) {
          applyBold(run.style);
        }
      }
    }
    return changed;
  };

  // 1. Padroniza a data de validade e os textos irmãos de vencimento em Arial-BoldMT (peso 700)
  promoteArialLayerToBold(valLayer);
  const updatedSiblings: Layer[] = [];
  for (const sib of footerSiblings) {
    if (promoteArialLayerToBold(sib)) {
      updatedSiblings.push(sib);
    }
  }

  // 2. Normaliza proporção horizontal se a matriz de texto estiver esticada (> 1.12x)
  if (Array.isArray(valLayer.text.transform) && valLayer.text.transform.length === 6) {
    const rawTransform = valLayer.text.transform as [number, number, number, number, number, number];
    const bounds =
      typeof valLayer.left === 'number' &&
      typeof valLayer.right === 'number' &&
      valLayer.right > valLayer.left
        ? {
            left: valLayer.left,
            top: valLayer.top ?? 0,
            right: valLayer.right,
            bottom: valLayer.bottom ?? 0,
          }
        : undefined;
    const sibLayer = vencimentoLabelSibling as Layer | null;
    const sibTransform =
      Array.isArray(sibLayer?.text?.transform) && sibLayer.text.transform.length === 6
        ? (sibLayer.text.transform as [number, number, number, number, number, number])
        : undefined;
    const origScaleX = Math.hypot(rawTransform[0], rawTransform[1]);
    const normalized = normalizeValidityTransform(rawTransform, bounds, sibTransform);
    const newScaleX = Math.hypot(normalized[0], normalized[1]);
    valLayer.text.transform = normalized;
    if (bounds && origScaleX > 0.01 && newScaleX / origScaleX < 0.99) {
      valLayer.right = Math.round(bounds.left + (bounds.right - bounds.left) * (newScaleX / origScaleX));
    }
  }

  return updatedSiblings;
}

/**
 * Rodapé de vencimento no PSD exportado para cartazes de OFERTA cuja camada
 * de validade é o texto solto "OFERTA VÁLIDA ATÉ <data>" — paridade com a
 * prévia (importedRenderer.resolveOfertaValidityFooterDate /
 * drawVencimentoFooterSection sem avisos), decisão do Lucas (2026-12-09):
 * a camada solta é OCULTADA e o rodapé (faixa branca + linha divisória +
 * camada de texto editável "VENCIMENTO <data>") entra como camadas novas
 * no topo do documento, com a MESMA geometria proporcional da prévia.
 */
export const OFERTA_VALIDADE_ATE_LAYER_RE = /(?:oferta\s+v[aá]lida\s+at[eé]|v[aá]lid[ao]\s+at[eé])/i;

function collectAllPsdLayers(container: { children?: Layer[] }, out: Layer[] = []): Layer[] {
  if (!container?.children) return out;
  for (const layer of container.children) {
    out.push(layer);
    if (layer.children) collectAllPsdLayers(layer, out);
  }
  return out;
}

/**
 * Extrai a data de um texto de validade removendo o prefixo e normalizando
 * os espaços em volta da barra: "OFERTA VÁLIDA ATÉ 31 / 12" -> "31/12".
 */
export function extractValidityDateFromText(raw?: string | null): string | null {
  if (!raw) return null;
  const cleaned = raw
    .replace(/^(?:oferta\s+v[aá]lida\s+at[eé]|v[aá]lid[ao]\s+at[eé]|vencimento)\s*/i, '')
    .replace(/\s*\/\s*/g, '/')
    .trim();
  const match = cleaned.match(/\d{1,2}\/\d{1,2}(?:\/\d{2,4})?/);
  return match ? match[0] : null;
}

/**
 * Data do rodapé para o PSD exportado, ou null quando o documento não tem
 * camada/texto no padrão "OFERTA VÁLIDA ATÉ". Fonte da data, nesta ordem:
 * campo de validade do job/payload; camada correspondente VISÍVEL (em
 * duplicadas empilhadas vale a visível); camada resolvida pelo id; qualquer
 * camada correspondente.
 */
export function resolveOfertaValidityFooterDateInPsd(
  psd: Psd,
  opts: { validityText?: string | null; validityLayerId?: string | null }
): string | null {
  const allLayers = collectAllPsdLayers(psd);
  const matching = allLayers.filter(
    l => l.text && OFERTA_VALIDADE_ATE_LAYER_RE.test(l.text.text || '')
  );
  const resolved = opts.validityLayerId ? resolveLayerByPath(psd, opts.validityLayerId) : null;
  const fieldText = (opts.validityText ?? '').trim();
  const hasPattern =
    matching.length > 0 ||
    OFERTA_VALIDADE_ATE_LAYER_RE.test(fieldText) ||
    Boolean(resolved?.text && OFERTA_VALIDADE_ATE_LAYER_RE.test(resolved.text.text || ''));
  if (!hasPattern) return null;
  const visibleMatch = matching.find(l => !l.hidden);
  return (
    extractValidityDateFromText(fieldText) ??
    extractValidityDateFromText(visibleMatch?.text?.text) ??
    extractValidityDateFromText(resolved?.text?.text) ??
    extractValidityDateFromText(matching[0]?.text?.text)
  );
}

/**
 * Oculta as camadas soltas "OFERTA VÁLIDA ATÉ" (e a camada de validade
 * resolvida) e acrescenta o rodapé de vencimento sem avisos: uma camada
 * raster com a faixa branca + linha divisória + sublinhado e uma camada de
 * TEXTO editável "VENCIMENTO <data>" (Arial-BoldMT, como as camadas nativas
 * do rodapé de vencimento harmonizadas acima), com bitmap renderizado pela
 * mesma renderTextLayerToBitmap de todas as camadas — o composite
 * reconstruído e o Photoshop mostram o rodapé igual ao da prévia.
 */
/**
 * Piloto Scantech (2026-12-18): grava o vetor de sombra FIXADO do perfil
 * como efeito dropShadow nas camadas do grupo de preço do job (inteiro,
 * fração, vírgula, traço + equivalentes da faixa de caixa). Substitui o
 * dropShadow existente nessas camadas — o padrão define a sombra.
 * Convenção de ângulo = a do composite deste app: offsetX = −cos(ângulo)
 * × distância; offsetY = sin(ângulo) × distância.
 */
export function applyStandardShadowToPsd(
  psd: Psd,
  job: ScantechExportJob,
  shadow: { dx: number; dy: number; blur: number }
): void {
  const distance = Math.hypot(shadow.dx, shadow.dy);
  if (!(distance > 0) && !(shadow.blur > 0)) return;
  const angleDeg =
    ((Math.atan2(shadow.dy, -shadow.dx) * 180) / Math.PI + 360) % 360;
  const effect = {
    enabled: true,
    blendMode: 'multiply',
    color: { r: 0, g: 0, b: 0 },
    opacity: 1,
    useGlobalLight: false,
    angle: Math.round(angleDeg),
    distance: { value: Math.round(distance), units: 'Pixels' },
    choke: { value: 0, units: 'Pixels' },
    size: { value: Math.round(shadow.blur), units: 'Pixels' },
  };
  const layerIds = [
    job.wholeLayerId,
    job.fractionLayerId,
    job.decimalLayerId,
    job.fractionRuleLayerId,
    job.boxLayerIds?.whole,
    job.boxLayerIds?.fraction,
    job.boxLayerIds?.decimal,
    job.boxLayerIds?.fractionRule,
  ].filter((id): id is string => typeof id === 'string' && Boolean(id));
  for (const layerId of layerIds) {
    const layer = resolveLayerByPath(psd, layerId);
    if (!layer) continue;
    layer.effects = { ...(layer.effects ?? {}), dropShadow: [effect] } as typeof layer.effects;
  }
}

export function applyOfertaValidityFooterToPsd(
  psd: Psd,
  dateText: string,
  validityLayerId?: string | null
): boolean {
  const W = psd.width ?? 0;
  const H = psd.height ?? 0;
  if (!W || !H || !dateText) return false;

  // Geometria idêntica à da prévia (drawVencimentoFooterSection).
  const lineY = Math.round(H * 0.888);
  const lineLeft = Math.round(W * 0.065);
  const lineRight = Math.round(W * 0.935);
  const barThickness = Math.max(6, Math.round(H * 0.0075));
  const titleFontSize = Math.max(16, Math.round(H * 0.024));
  const titleY = Math.round(H * 0.922);
  const headingText = `VENCIMENTO ${dateText.toUpperCase()}`;

  // 1. Oculta o texto solto: todas as camadas no padrão + a resolvida.
  for (const layer of collectAllPsdLayers(psd)) {
    if (layer.text && OFERTA_VALIDADE_ATE_LAYER_RE.test(layer.text.text || '')) {
      layer.hidden = true;
    }
  }
  if (validityLayerId) {
    const resolved = resolveLayerByPath(psd, validityLayerId);
    if (resolved?.text) resolved.hidden = true;
  }

  // Largura do título para o sublinhado (mesma regra da prévia).
  const scratch = createLayerCanvas(10, 10);
  const mctx = scratch?.getContext?.('2d');
  let headingWidth = headingText.length * titleFontSize * 0.62;
  if (mctx && typeof mctx.measureText === 'function') {
    try {
      mctx.font = `900 ${titleFontSize}px "Arial Black", ArialMT, Arial, sans-serif`;
      const measured = mctx.measureText(headingText).width;
      if (measured > 0 && measured !== headingText.length * 10) headingWidth = measured;
    } catch {
      // sem medição real: fica a estimativa
    }
  }
  const underlineW = Math.min(
    Math.round(W * 0.44),
    Math.max(Math.round(W * 0.36), Math.round(headingWidth) + 8)
  );
  const underlineY = Math.round(H * 0.927);
  const underlineH = Math.max(3, Math.round(H * 0.004));

  // 2. Faixa raster: fundo branco + linha divisória + sublinhado.
  const bandTop = lineY - barThickness;
  const bandCanvas = createLayerCanvas(W, H - bandTop);
  const bctx = bandCanvas?.getContext?.('2d');
  if (bctx) {
    bctx.fillStyle = '#ffffff';
    bctx.fillRect(0, 0, W, H - bandTop);
    bctx.fillStyle = '#000000';
    bctx.fillRect(lineLeft, lineY - bandTop, lineRight - lineLeft, barThickness);
    bctx.fillRect(lineLeft, underlineY - bandTop, underlineW, underlineH);
  }
  const bandLayer = {
    name: 'Rodapé Vencimento (faixa)',
    left: 0,
    top: bandTop,
    right: W,
    bottom: H,
    canvas: bandCanvas,
  } as unknown as Layer;

  // 3. Título como camada de texto editável com bitmap fiel.
  const headingLayer = {
    name: headingText,
    left: lineLeft,
    top: Math.max(0, Math.round(titleY - titleFontSize * 1.05)),
    right: Math.min(W, Math.round(lineLeft + headingWidth + 16)),
    bottom: Math.min(H, Math.round(titleY + titleFontSize * 0.35)),
    text: {
      text: headingText,
      transform: [1, 0, 0, 1, lineLeft, titleY],
      style: {
        font: { name: 'Arial-BoldMT' },
        fontSize: titleFontSize,
        fillColor: { r: 0, g: 0, b: 0 },
      },
      paragraphStyle: { justification: 'left' },
    },
  } as unknown as Layer;
  renderTextLayerToBitmap(headingLayer, headingText, W, H);

  if (!psd.children) psd.children = [];
  psd.children.push(bandLayer, headingLayer);
  return true;
}

/**
 * Camada de validade NOVA no PSD exportado para cartazes Scantech de PSD
 * personalizado SEM camada de validade (correção 2026-12-22, caso
 * Achocolatado do Lucas): a troca de modelo preserva a arte importada e o
 * PSD-fonte pode não ter camada onde gravar a linha — antes, a validade do
 * documento simplesmente sumia na exportação. A linha composta
 * "OFERTA VÁLIDA ATÉ <data>" entra como camada de TEXTO editável nova no
 * topo do documento, com bitmap renderizado pela mesma
 * renderTextLayerToBitmap de todas as camadas. Geometria: a MESMA da
 * prévia (paridade pixel a pixel com drawScantechValiditySection, em
 * importedRenderer) — faixa x 179–962 e, desde o ajuste fino de
 * 2026-12-22, faixa y **1682–1754** no canvas 1178×1770 (pé extremo do
 * cartaz, altura 72px; antes era a faixa da camada nativa, 1599–1695, e
 * a linha encostava na unidade/preço das artes importadas). Transform:
 * fontSize 24 × scaleY 3,0 = 72px efetivos; scaleX 2,514 = scaleY ×
 * 0,838 (a compressão horizontal do template); âncora centrada em
 * x≈570, baseline y≈1751,8; Impact, preto. Camada NATIVA de validade,
 * quando existe, não passa por aqui — nada muda pra ela.
 */
export function applyScantechValidityLineToPsd(psd: Psd, lineText: string): boolean {
  const W = psd.width ?? 0;
  const H = psd.height ?? 0;
  if (!W || !H || !lineText) return false;

  const layer = {
    name: lineText,
    left: Math.round((W * 179) / 1178),
    top: Math.round((H * 1682) / 1770),
    right: Math.round((W * 962) / 1178),
    bottom: Math.round((H * 1754) / 1770),
    text: {
      text: lineText,
      transform: [
        (W / 1178) * 2.514,
        0,
        0,
        (H / 1770) * 3,
        (W * 570.4111957929792) / 1178,
        (H * 1751.84) / 1770,
      ],
      style: {
        font: { name: 'Impact' },
        fontSize: 24,
        fillColor: { r: 0, g: 0, b: 0 },
      },
      paragraphStyle: { justification: 'center' },
    },
  } as unknown as Layer;
  renderTextLayerToBitmap(layer, lineText, W, H);

  if (!psd.children) psd.children = [];
  psd.children.push(layer);
  return true;
}

export function validateExportJobBasics(job: ScantechExportJob): string | null {
  if (!job.wholeValue || !job.wholeValue.trim() || !/^\d+$/.test(job.wholeValue.trim())) {
    return `F7 ${job.f7}: Parte inteira do preço (Reais) inválida.`;
  }
  if (!job.fractionValue || !job.fractionValue.trim() || !/^\d{2}$/.test(job.fractionValue.trim())) {
    return `F7 ${job.f7}: Centavos do preço inválidos (devem ter 2 dígitos).`;
  }
  if (!job.sourcePsdPath || !job.sourcePsdPath.trim()) {
    return `F7 ${job.f7}: Arquivo PSD original não vinculado.`;
  }
  if (!job.outputPsdPath || !job.outputPsdPath.trim()) {
    return `F7 ${job.f7}: Caminho de destino para gravação do PSD não informado.`;
  }
  const normSrc = job.sourcePsdPath.replace(/\\/g, '/').toLowerCase();
  const normDst = job.outputPsdPath.replace(/\\/g, '/').toLowerCase();
  if (!job.allowSamePath && normSrc === normDst) {
    return `F7 ${job.f7}: Bloqueado por segurança: o arquivo de saída não pode sobrescrever o PSD original.`;
  }
  return null;
}

export type ScantechDirectExportIo = {
  readSourcePsd: (sourcePath: string) => Promise<ArrayBuffer>;
  writeOutputPsd: (
    outputPath: string,
    sourcePsdPath: string,
    bytes: Uint8Array,
    allowSamePath?: boolean
  ) => Promise<{ fileSize: number }>;
};

export const defaultDirectExportIo: ScantechDirectExportIo = {
  readSourcePsd: async (sourcePath: string) => {
    if (isTauri()) {
      const { buffer } = await readPsdByPath(sourcePath);
      return buffer;
    }
    const proc = (globalThis as any).process;
    if (proc?.versions?.node) {
      const dynamicImport = new Function('m', 'return import(m)');
      const fs = await dynamicImport('node:fs/promises');
      const buf = await fs.readFile(sourcePath);
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    }
    throw new Error('Ambiente não suportado para leitura de PSD.');
  },
  writeOutputPsd: async (
    outputPath: string,
    sourcePsdPath: string,
    bytes: Uint8Array,
    allowSamePath = false
  ) => {
    if (isTauri()) {
      const res = await invoke<{ fileSize: number }>('write_scantech_psd', {
        request: {
          outputPath,
          sourcePsdPath,
          bytes: Array.from(bytes),
          allowSamePath: Boolean(allowSamePath),
        },
      });
      return res;
    }
    const proc = (globalThis as any).process;
    if (proc?.versions?.node) {
      const dynamicImport = new Function('m', 'return import(m)');
      const fs = await dynamicImport('node:fs/promises');
      const pathModule = await dynamicImport('node:path');
      const parent = pathModule.dirname(outputPath);
      await fs.mkdir(parent, { recursive: true });
      await fs.writeFile(outputPath, bytes);
      const stat = await fs.stat(outputPath);
      return { fileSize: stat.size };
    }
    throw new Error('Ambiente não suportado para gravação de PSD.');
  },
};

export function preparePsdForWriting(psd: Psd) {
  psd.colorMode = 3; // ColorMode.RGB
  psd.bitsPerChannel = 8;
  const cleanLayer = (layer: Layer) => {
    if (layer.rawData && (layer.rawData.bitsPerChannel !== 8 || layer.rawData.colorMode !== 3)) {
      delete (layer as any).rawData;
    }
    if (layer.children) {
      layer.children.forEach(cleanLayer);
    }
  };
  (psd.children ?? []).forEach(cleanLayer);
}

/**
 * Varredura de obstáculos superiores — UMA única coleta para a exportação
 * individual e a em lote (antes cada caminho tinha a sua cópia recursiva).
 * A visibilidade EFETIVA propaga dos grupos: uma camada dentro de um grupo
 * oculto entra com `visible: false`, igual ao importador da prévia
 * (features/psd/importer: `parentVisible && !layer.hidden`). Sem a
 * propagação, uma barrinha invisível (grupo oculto) encolhia o preço no
 * PSD exportado sem encolher na prévia.
 */
export function collectObstacleScanLayers(
  root: { children?: Layer[] },
  excluded: Set<Layer>
): Array<{ top: number; bottom: number; visible: boolean }> {
  const out: Array<{ top: number; bottom: number; visible: boolean }> = [];
  const walk = (container: { children?: Layer[] }, parentVisible: boolean): void => {
    if (!container.children) return;
    for (const child of container.children) {
      const visible = parentVisible && !child.hidden;
      if (
        !excluded.has(child) &&
        typeof child.top === 'number' &&
        typeof child.bottom === 'number'
      ) {
        out.push({ top: child.top, bottom: child.bottom, visible });
      }
      if (child.children) walk(child, visible);
    }
  };
  walk(root, true);
  return out;
}

export async function executeScantechDirectExportJob(
  job: ScantechExportJob,
  io: ScantechDirectExportIo = defaultDirectExportIo
): Promise<ScantechExportJobResult> {
  const basicErr = validateExportJobBasics(job);
  if (basicErr) {
    return {
      itemId: job.itemId,
      f7: job.f7,
      ok: false,
      outputPsdPath: job.outputPsdPath,
      error: basicErr,
      warnings: [],
      wholeApplied: null,
      fractionApplied: null,
      validityApplied: null,
      horizontalScaleApplied: null,
      normalizedTransform: null,
      fileSize: null,
    };
  }

  ensureCanvasInitialized();

  let rawBuffer: ArrayBuffer;
  try {
    rawBuffer = await io.readSourcePsd(job.sourcePsdPath);
  } catch (e) {
    return {
      itemId: job.itemId,
      f7: job.f7,
      ok: false,
      outputPsdPath: job.outputPsdPath,
      error: `Não foi possível ler o PSD original: ${e instanceof Error ? e.message : String(e)}`,
      warnings: [],
      wholeApplied: null,
      fractionApplied: null,
      validityApplied: null,
      horizontalScaleApplied: null,
      normalizedTransform: null,
      fileSize: null,
    };
  }

  let psd: Psd;
  try {
    psd = readPsd(rawBuffer, { useImageData: true, throwForMissingFeatures: false });
  } catch (e) {
    return {
      itemId: job.itemId,
      f7: job.f7,
      ok: false,
      outputPsdPath: job.outputPsdPath,
      error: `Falha ao interpretar a estrutura do PSD: ${e instanceof Error ? e.message : String(e)}`,
      warnings: [],
      wholeApplied: null,
      fractionApplied: null,
      validityApplied: null,
      horizontalScaleApplied: null,
      normalizedTransform: null,
      fileSize: null,
    };
  }

  // Procedência do PSD-fonte (F-02/L-01, 2026-12-10): se o arquivo-fonte
  // foi exportado pelo próprio Skalee Cartaz, os metadados do XMP trazem
  // a geometria ORIGINAL das partes. Partes consistentes com o final
  // gravado entram como referência geométrica do lote (trava de
  // segurança e base do fit), no mesmo papel dos bounds do artwork na
  // exportação individual — sem isto, um lote sobre um PSD já exportado
  // media os bounds assados e divergia do individual.
  const batchMetadataParts = new Map<string, SkaleeStoredPart>();
  const batchSourceMetadata = readSkaleeMetadataFromPsd(psd);
  if (batchSourceMetadata.status === 'ok') {
    const consistency = checkSkaleePartConsistency(psd, batchSourceMetadata.metadata);
    for (const part of batchSourceMetadata.metadata.parts) {
      if (consistency.get(part.layerId) === 'consistent') {
        batchMetadataParts.set(part.layerId, part);
      }
    }
  }
  // Bounds de referência de uma parte no lote (L-01): payload do job
  // (artwork) → metadados do PSD-fonte → origBounds do spec de ajuste →
  // bounds correntes da camada (legado). É a MESMA precedência da
  // exportação individual (artworkBoundsFor).
  const batchBoundsFor = (
    layerId: string | null | undefined,
    layer: Layer | null
  ): ArtworkPartBounds => {
    if (layerId) {
      const fromJob = job.artworkBounds?.[layerId];
      if (fromJob) return fromJob;
      const fromMetadata = batchMetadataParts.get(layerId)?.originalBounds;
      if (fromMetadata) return fromMetadata;
      const fromSpec = job.layerAdjustments?.[layerId]?.origBounds;
      if (fromSpec) return fromSpec;
    }
    return {
      left: layer && typeof layer.left === 'number' ? layer.left : 0,
      top: layer && typeof layer.top === 'number' ? layer.top : 0,
      right: layer && typeof layer.right === 'number' ? layer.right : 0,
      bottom: layer && typeof layer.bottom === 'number' ? layer.bottom : 0,
    };
  };

  const wholeLayer = resolveLayerByPath(psd, job.wholeLayerId);
  if (!wholeLayer || !wholeLayer.text) {
    return {
      itemId: job.itemId,
      f7: job.f7,
      ok: false,
      outputPsdPath: job.outputPsdPath,
      error: `Camada de Reais (${job.wholeLayerId}) não encontrada no PSD ou não é uma camada de texto editável.`,
      warnings: [],
      wholeApplied: null,
      fractionApplied: null,
      validityApplied: null,
      horizontalScaleApplied: null,
      normalizedTransform: null,
      fileSize: null,
    };
  }

  const fractionLayer = resolveLayerByPath(psd, job.fractionLayerId);
  if (!fractionLayer || !fractionLayer.text) {
    return {
      itemId: job.itemId,
      f7: job.f7,
      ok: false,
      outputPsdPath: job.outputPsdPath,
      error: `Camada de Centavos (${job.fractionLayerId}) não encontrada no PSD ou não é uma camada de texto editável.`,
      warnings: [],
      wholeApplied: null,
      fractionApplied: null,
      validityApplied: null,
      horizontalScaleApplied: null,
      normalizedTransform: null,
      fileSize: null,
    };
  }

  // Trava de segurança do obstáculo superior — MESMA varredura da prévia
  // (computeSafePriceFontSize) e da exportação individual
  // (applySafePriceFactorIfAny), via priceLayout.computeUpperObstacleBottom
  // + computeSafePriceFactor. Sem ela, o lote era o único caminho que
  // exportava o preço sem o encolhimento: num PSD de loja com uma camada
  // colada acima do preço (barrinha/underline sob o título, caso Amstel
  // 269ml 2,79), a prévia encolhia o inteiro por 0,79 e o PSD da fila de
  // impressão saía ~26% maior que o editor mostrava. Calculado UMA vez,
  // antes de qualquer renderização de bitmap (que expande os bounds das
  // camadas de preço e mudaria a varredura), e aplicado ao final do ajuste
  // dos transforms, igual à exportação individual.
  // Topo do bloco de preço pela geometria do ARTWORK (L-01): com os
  // bounds assados do PSD-fonte, um lote sobre PSD já exportado media o
  // bloco no espaço final e a trava divergia da exportação individual.
  const batchPriceBlockTop = Math.min(
    batchBoundsFor(job.wholeLayerId, wholeLayer).top,
    batchBoundsFor(job.fractionLayerId, fractionLayer).top
  );
  const batchExcludedLayers = new Set<Layer>([wholeLayer, fractionLayer]);
  const batchDecimalLayer = job.decimalLayerId ? resolveLayerByPath(psd, job.decimalLayerId) : null;
  const batchFractionRuleLayer = job.fractionRuleLayerId
    ? resolveLayerByPath(psd, job.fractionRuleLayerId)
    : null;

  // Expansão horizontal do conjunto principal (regra 2026-12-11): plano
  // calculado AGORA, da geometria original (batchBoundsFor — a mesma
  // precedência da exportação individual), antes de qualquer mutação.
  // O lote é um fluxo de dados (planilha → PSD): o gatilho é a edição de
  // dados — preço do job diferente do texto original da parte. Sem caixa
  // neste fluxo: só o conjunto principal participa.
  const batchExpansionPlan = ((): PriceExpansionPlan | null => {
    const snapshot = snapshotPsdLayersForExpansion(psd);
    const snapshotById = new Map(snapshot.map(entry => [entry.id, entry]));
    const digits = (value?: string | null) => (value ?? '').replace(/\D/g, '');
    const originalTextFor = (id: string | null | undefined): string | undefined =>
      (id ? job.artworkOriginalTexts?.[id] : undefined) ??
      (id ? batchMetadataParts.get(id)?.originalText ?? undefined : undefined) ??
      (id ? snapshotById.get(id)?.text : undefined);
    const originalTransformFor = (
      id: string | null | undefined,
      layer: Layer | null
    ): readonly number[] | null | undefined =>
      (id ? job.artworkTransforms?.[id] : undefined) ??
      (id ? batchMetadataParts.get(id)?.originalTransform ?? undefined : undefined) ??
      layer?.text?.transform;
    const partInput = (
      role: string,
      id: string | null | undefined,
      layer: Layer | null
    ): PriceExpansionPartInput | null => {
      if (!id || !layer) return null;
      const spec = job.layerAdjustments?.[id];
      return {
        role,
        box: batchBoundsFor(id, layer),
        distortion:
          role === 'whole' || role === 'fraction'
            ? transformDistortion(originalTransformFor(id, layer))
            : null,
        hasManualAdjustment: specHasEffectiveAdjustment(spec),
        visible: !spec?.hidden && (snapshotById.get(id)?.visible ?? true),
      };
    };
    const mainInputs = [
      partInput('whole', job.wholeLayerId, wholeLayer),
      partInput('fraction', job.fractionLayerId, fractionLayer),
      partInput('decimal', job.decimalLayerId, batchDecimalLayer),
      partInput('fractionRule', job.fractionRuleLayerId, batchFractionRuleLayer),
    ].filter((input): input is PriceExpansionPartInput => input !== null);
    const mainDataChanged =
      digits(job.wholeValue) !== digits(originalTextFor(job.wholeLayerId)) ||
      digits(job.fractionValue) !== digits(originalTextFor(job.fractionLayerId));
    const memberIds = new Set(
      [
        job.wholeLayerId,
        job.fractionLayerId,
        job.decimalLayerId,
        job.fractionRuleLayerId,
        job.validityLayerId,
      ].filter((id): id is string => Boolean(id))
    );
    const obstacles: PriceExpansionObstacle[] = snapshot
      .filter(
        entry =>
          entry.visible &&
          !entry.hasChildren &&
          !memberIds.has(entry.id) &&
          entry.box.right > entry.box.left &&
          entry.box.bottom > entry.box.top
      )
      .map(entry => ({ ...entry.box, visible: true }));
    const main = computePriceGroupExpansion({ canvasW: psd.width, parts: mainInputs, obstacles });
    return {
      main: mainDataChanged
        ? main
        : { ...main, factor: 1, occupancyAfter: main.occupancyBefore },
      box: {
        factor: 1,
        pivotX: psd.width / 2,
        regionLeft: 0,
        regionRight: psd.width,
        groupLeft: 0,
        groupRight: 0,
        occupancyBefore: 0,
        occupancyAfter: 0,
        suppressedByAdjustment: false,
        limitedBy: 'empty' as const,
      },
      mainTriggered: mainDataChanged,
      boxTriggered: false,
    };
  })();
  if (batchDecimalLayer) batchExcludedLayers.add(batchDecimalLayer);
  if (batchFractionRuleLayer) batchExcludedLayers.add(batchFractionRuleLayer);
  // Título/complemento seguem a MESMA regra da exportação individual
  // (getSafePriceObstacle): fora da varredura genérica quando há bounds do
  // artwork — os bounds crus do PSD (caixa de bitmap assada) contavam o
  // título com a base bem abaixo da real e a trava do lote encolhia o
  // preço onde o individual não encolhia (divergência medida na
  // homologação v2, H15). Eles entram pelo termo próprio abaixo.
  const batchTitleLayer = job.titleLayerId ? resolveLayerByPath(psd, job.titleLayerId) : null;
  const batchComplementLayer = job.complementLayerId
    ? resolveLayerByPath(psd, job.complementLayerId)
    : null;
  const batchTitleArt = job.titleLayerId ? batchBoundsFor(job.titleLayerId, batchTitleLayer) : null;
  const batchComplementArt = job.complementLayerId
    ? batchBoundsFor(job.complementLayerId, batchComplementLayer)
    : null;
  const batchTitleFromArtwork = Boolean(
    job.titleLayerId && job.artworkBounds?.[job.titleLayerId]
  );
  const batchComplementFromArtwork = Boolean(
    job.complementLayerId && job.artworkBounds?.[job.complementLayerId]
  );
  if (batchTitleFromArtwork && batchTitleLayer) batchExcludedLayers.add(batchTitleLayer);
  if (batchComplementFromArtwork && batchComplementLayer) {
    batchExcludedLayers.add(batchComplementLayer);
  }
  // Coleta partilhada com a exportação individual (collectObstacleScanLayers):
  // visibilidade efetiva propagada dos grupos, igual à prévia.
  const batchObstacleScanLayers = collectObstacleScanLayers(psd, batchExcludedLayers);
  const batchScanBottom = Number.isFinite(batchPriceBlockTop)
    ? computeUpperObstacleBottom(batchObstacleScanLayers, batchPriceBlockTop, psd.height)
    : 0;
  const batchTitleBottom =
    batchTitleArt && batchTitleArt.top < batchPriceBlockTop - 10 ? batchTitleArt.bottom : 0;
  const batchComplementBottom =
    batchComplementArt && batchComplementArt.top < batchPriceBlockTop - 10
      ? batchComplementArt.bottom
      : 0;
  const batchObstacleBottom = Math.max(batchScanBottom, batchTitleBottom, batchComplementBottom);
  // Fator da trava do INTEIRO, calculado ANTES de qualquer ajuste: entra na
  // medição do fit de largura (computeAdjustedWholeTransform) para a ordem
  // das operações ser a da prévia — trava primeiro, fit depois. O fator em
  // si continua aplicado na matriz por applyBatchSafePriceFactor, ao final.
  const batchWholeBounds = batchBoundsFor(job.wholeLayerId, wholeLayer);
  const batchWholeSafeFactor = computeSafePriceFactor({
    boundsTop: batchWholeBounds.top,
    boundsBottom: batchWholeBounds.bottom,
    obstacleBottom: batchObstacleBottom,
  });
  const applyBatchSafePriceFactor = (layer: Layer, layerId?: string | null): void => {
    if (!layer.text?.transform || layer.text.transform.length !== 6) return;
    const bounds = batchBoundsFor(layerId, layer);
    const factor = computeSafePriceFactor({
      boundsTop: bounds.top,
      boundsBottom: bounds.bottom,
      obstacleBottom: batchObstacleBottom,
    });
    if (factor < 1) {
      const t = layer.text.transform;
      t[0] *= factor;
      t[1] *= factor;
      t[2] *= factor;
      t[3] *= factor;
    }
  };

  // Texto ORIGINAL do inteiro, capturado antes da troca: o fit de largura
  // recentraliza a partir dele (deltaU), igual à prévia e à exportação
  // individual — depois da troca ele se perderia e a âncora do lote
  // divergiria das demais (o texto novo viraria a própria referência).
  // Quando o job traz o texto do ARTWORK, ele é a referência (é o texto
  // pareado com a geometria original); o texto da camada-fonte pode ser
  // o de uma exportação anterior (cadeia P14, 2026-12-10).
  const batchOriginalWholeText =
    (job.wholeLayerId ? job.artworkOriginalTexts?.[job.wholeLayerId] : undefined) ??
    (job.wholeLayerId ? batchMetadataParts.get(job.wholeLayerId)?.originalText : undefined) ??
    (wholeLayer.text.text || '0').trim();

  // Altera os textos usando os valores da planilha
  wholeLayer.text.text = job.wholeValue.trim();
  fractionLayer.text.text = job.fractionValue.trim();

  // Rodapé de vencimento no lugar do "OFERTA VÁLIDA ATÉ" solto (decisão do
  // Lucas, 2026-12-09): detectado ANTES de qualquer troca de texto, porque
  // a data pode vir do texto original da camada. Com o rodapé ativo, a
  // camada solta não é atualizada nem renderizada — ela é ocultada e o
  // rodapé é acrescentado ao final (applyOfertaValidityFooterToPsd),
  // igual à prévia e à exportação individual.
  // Piloto Scantech (2026-12-18): dentro do fluxo do piloto a conversão
  // NUNCA se aplica — o Scantech mantém sua linha solta de validade.
  // Fora do piloto (standardProfile ausente), o comportamento é o de hoje.
  const ofertaFooterDate = job.standardProfile
    ? null
    : resolveOfertaValidityFooterDateInPsd(psd, {
        validityText: job.validityText,
        validityLayerId: job.validityLayerId,
      });

  let validityApplied = '';
  if (job.validityText && !ofertaFooterDate) {
    let validityLayer = resolveLayerByPath(psd, job.validityLayerId);
    if (!validityLayer || !validityLayer.text) {
      validityLayer = findFirstTextLayerMatching(
        psd,
        /(oferta\s+v[aá]lida|v[aá]lid[ao]\s+at[eé]|v[aá]lid[ao]\s+de\b|promo[cç][aã]o|vencimento|\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b)/i
      );
    }
    if (validityLayer && validityLayer.text) {
      validityLayer.text.text = job.validityText.trim();
      const updatedFooterSiblings = harmonizeValidityLayerWithVencimento(psd, validityLayer);
      for (const sib of updatedFooterSiblings) {
        if (sib.text?.text) {
          renderTextLayerToBitmap(sib, sib.text.text, psd.width, psd.height);
        }
      }
      validityApplied = validityLayer.text.text;
    }
  }

  // Descarta o composite global antigo (com preços desatualizados achatados)
  delete psd.canvas;
  delete psd.imageData;

  // Rebase da trava (correção 2026-12-11, Ponto 2 — mesmo defeito da
  // exportação individual): inteiro e fração partem do transform
  // ORIGINAL antes de qualquer ajuste desta exportação. Sem isto,
  // applyBatchSafePriceFactor multiplicava a trava sobre o transform
  // preservado do PSD-fonte — que, a partir da segunda exportação, já
  // continha o fator anterior — e a fração encolhia ×fator por ciclo,
  // sem estabilizar. Fontes de originais, na precedência que o próprio
  // lote já usa (batchFitBaseTransform/batchObstacleTransformFor):
  // spec do job → job.artworkTransforms → metadados de procedência do
  // PSD-fonte. As normalizações e o fit abaixo SUBSTITUEM o transform a
  // partir de bases originais, logo o rebase não os altera — ele só
  // garante a base correta quando nenhum deles atua (e corrige a
  // leitura de escala/rotação da normalização, que passa a ler o
  // transform original, sem o encolhimento acumulado). Sem fonte de
  // geometria original, o transform corrente é mantido.
  const batchOriginalTransformFor = (
    layerId: string | null | undefined
  ): readonly number[] | undefined =>
    (layerId ? job.layerAdjustments?.[layerId]?.origTransform : undefined) ??
    (layerId ? job.artworkTransforms?.[layerId] : undefined) ??
    (layerId ? batchMetadataParts.get(layerId)?.originalTransform ?? undefined : undefined);
  const rebaseBatchTransformFromOriginal = (
    layer: Layer,
    layerId: string | null | undefined
  ): void => {
    const original = batchOriginalTransformFor(layerId);
    if (
      original &&
      original.length === 6 &&
      layer.text?.transform &&
      layer.text.transform.length === 6
    ) {
      layer.text.transform = [...original] as [number, number, number, number, number, number];
    }
  };
  rebaseBatchTransformFromOriginal(wholeLayer, job.wholeLayerId);
  rebaseBatchTransformFromOriginal(fractionLayer, job.fractionLayerId);

  let normalizedTransformApplied = false;
  let appliedHScale = 1.0;

  if (Array.isArray(job.normalizedTransform) && job.normalizedTransform.length === 6) {
    wholeLayer.text.transform = [...job.normalizedTransform];
    normalizedTransformApplied = true;
  } else if (wholeLayer.text.transform && wholeLayer.text.transform.length === 6) {
    const [xx, xy, yx, yy, tx, ty] = wholeLayer.text.transform;
    const scaleX = Math.hypot(xx, xy);
    const rotRad = Math.atan2(xy, xx);
    const rotDeg = (rotRad * 180) / Math.PI;
    const skewDeg = (Math.atan2(yx, yy) * 180) / Math.PI;
    let rotDelta = job.rotateDeltaDeg ?? 0;
    let skewDelta = job.skewDeltaDeg ?? 0;
    const isOnes = /^1{2,}$/.test(job.wholeValue.trim());

    if (rotDelta === 0 && skewDelta === 0 && isOnes && (Math.abs(rotDeg) > 0.8 || skewDeg - rotDeg < 13.5)) {
      rotDelta = Math.abs(rotDeg) > 0.8 ? -rotDeg : 0;
      const afterRot = skewDeg - rotDelta;
      const targetSkew = Math.min(17.5, Math.max(afterRot, 15.6));
      skewDelta = targetSkew - afterRot;
    }

    if (Math.abs(rotDelta) > 0.1 || Math.abs(skewDelta) > 0.1) {
      const targetSkew = skewDeg + skewDelta;
      const normXx = scaleX;
      const normXy = 0;
      const normYy = yy * Math.cos(rotRad) - yx * Math.sin(rotRad);
      const normYx = normYy * Math.tan((targetSkew * Math.PI) / 180);
      wholeLayer.text.transform = [normXx, normXy, normYx, normYy, tx, ty];
      normalizedTransformApplied = true;
    }
  }

  // Mesmos argumentos da exportação individual: obstáculos laterais
  // (centavos + vírgula + traço), fator da trava na medição do fit e texto
  // original do PSD como âncora do deltaU.
  // Fit a partir da geometria ORIGINAL do artwork (specs do job), como na
  // exportação individual — sem isto o lote recalculava sobre o estado
  // assado do PSD-fonte e divergia a cada salvamento (Etapa 1, 2026-12-09).
  const batchWholeSpec = job.wholeLayerId ? job.layerAdjustments?.[job.wholeLayerId] : undefined;
  // Base do fit: spec do job → transform ORIGINAL do artwork no payload
  // (L-01) → metadados de procedência do PSD-fonte (F-02). Sem base, o fit
  // media a geometria assada do arquivo e divergia a cada salvamento.
  const batchJobWholeTransform = job.wholeLayerId
    ? job.artworkTransforms?.[job.wholeLayerId]
    : undefined;
  const batchMetaWhole = job.wholeLayerId ? batchMetadataParts.get(job.wholeLayerId) : undefined;
  const batchFitBaseTransform =
    batchWholeSpec?.origTransform ?? batchJobWholeTransform ?? batchMetaWhole?.originalTransform ?? undefined;
  const batchFitBaseBounds =
    batchWholeSpec?.origBounds ??
    (job.wholeLayerId ? job.artworkBounds?.[job.wholeLayerId] : undefined) ??
    batchMetaWhole?.originalBounds;
  const batchObstacleTransformFor = (
    layerId: string | null | undefined
  ): [number, number, number, number, number, number] | undefined => {
    if (!layerId) return undefined;
    return (
      job.layerAdjustments?.[layerId]?.origTransform ??
      job.artworkTransforms?.[layerId] ??
      batchMetadataParts.get(layerId)?.originalTransform ??
      undefined
    );
  };
  const adjJob = computeAdjustedWholeTransform(
    wholeLayer,
    job.wholeValue,
    fractionLayer,
    psd.width,
    [batchDecimalLayer, batchFractionRuleLayer],
    batchWholeSafeFactor,
    batchOriginalWholeText,
    batchFitBaseTransform
      ? {
          baseTransform: batchFitBaseTransform,
          wholeLeft: batchFitBaseBounds?.left,
          wholeRight: batchFitBaseBounds?.right,
          obstacleTransforms: [
            batchObstacleTransformFor(job.fractionLayerId),
            batchObstacleTransformFor(job.decimalLayerId),
            batchObstacleTransformFor(job.fractionRuleLayerId),
          ],
        }
      : null
  );
  if (adjJob) {
    wholeLayer.text.transform = adjJob.transform;
    normalizedTransformApplied = true;
    if (wholeLayer.text.style) wholeLayer.text.style.horizontalScale = 1;
    if (Array.isArray(wholeLayer.text.styleRuns)) {
      for (const run of wholeLayer.text.styleRuns) {
        if (run.style) run.style.horizontalScale = 1;
      }
    }
    if (adjJob.horizontalScale < 1) {
      appliedHScale = Math.min(appliedHScale, adjJob.horizontalScale);
    }
  } else if (typeof job.horizontalScale === 'number' && job.horizontalScale > 0 && job.horizontalScale < 1) {
    appliedHScale = job.horizontalScale;
    if (wholeLayer.text.style) {
      wholeLayer.text.style.horizontalScale = appliedHScale;
    }
    if (Array.isArray(wholeLayer.text.styleRuns)) {
      for (const run of wholeLayer.text.styleRuns) {
        if (run.style) run.style.horizontalScale = appliedHScale;
      }
    }
  }

  // Ajustes manuais do editor (job.layerAdjustments) — paridade com a
  // exportação individual: o manual compõe SOBRE o transform já
  // auto-ajustado (normalização + fit de largura), nunca o substitui nem é
  // aplicado duas vezes. Antes desta etapa o lote ignorava os ajustes: uma
  // rotação de 180° feita no editor saía só na exportação individual, e o
  // PSD da fila divergia do estado final do editor. Cada camada entra UMA
  // vez (appliedBatchAdjustmentIds); rotate/skew do job são da normalização
  // automática do template e não contêm o ajuste manual, logo não há
  // duplicação com eles.
  const batchLayerAdjustments = job.layerAdjustments ?? {};
  const appliedBatchAdjustmentIds = new Set<string>();
  const applyBatchAdjustment = (
    layer: Layer | null,
    layerId: string | null | undefined,
    isAutoAdjustedWhole = false,
    rebaseToCurrent = false
  ): boolean => {
    if (!layer || !layerId) return false;
    const spec = batchLayerAdjustments[layerId];
    if (!spec || appliedBatchAdjustmentIds.has(layerId)) return false;
    appliedBatchAdjustmentIds.add(layerId);
    const effectiveSpec: PsdLayerAdjustmentSpec =
      rebaseToCurrent && layer.text?.transform && layer.text.transform.length === 6
        ? {
            ...spec,
            origTransform: [...layer.text.transform] as [number, number, number, number, number, number],
          }
        : spec;
    // Mesma reposição da exportação individual (exceto a camada de
    // validade, cuja harmonização de rodapé não muda nesta correção).
    return applyPartAdjustmentToPsdLayer(
      layer,
      effectiveSpec,
      isAutoAdjustedWhole,
      !rebaseToCurrent && layerId !== job.validityLayerId
    );
  };
  // O inteiro segue a regra do individual: se houve auto-ajuste (transform
  // normalizado ou fit), o manual é rebaseado para o transform corrente.
  const batchWholeAutoAdjusted = normalizedTransformApplied;
  applyBatchAdjustment(wholeLayer, job.wholeLayerId, batchWholeAutoAdjusted, batchWholeAutoAdjusted);
  applyBatchAdjustment(fractionLayer, job.fractionLayerId);
  if (batchDecimalLayer) {
    const changed = applyBatchAdjustment(batchDecimalLayer, job.decimalLayerId);
    if (changed && batchDecimalLayer.text) {
      renderTextLayerToBitmap(batchDecimalLayer, batchDecimalLayer.text.text || '', psd.width, psd.height);
    }
  }
  if (batchFractionRuleLayer) {
    const changed = applyBatchAdjustment(batchFractionRuleLayer, job.fractionRuleLayerId);
    if (changed && batchFractionRuleLayer.text) {
      renderTextLayerToBitmap(batchFractionRuleLayer, batchFractionRuleLayer.text.text || '', psd.width, psd.height);
    }
  }

  // Trava de segurança do obstáculo superior: aplicada depois de todos os
  // ajustes de transform (normalizedTransform / computeAdjustedWholeTransform
  // / horizontalScale) e antes de renderizar os bitmaps, igual à exportação
  // individual — o fator vai na matriz (aplicar também na fonte seria escala²).
  applyBatchSafePriceFactor(wholeLayer, job.wholeLayerId);
  applyBatchSafePriceFactor(fractionLayer, job.fractionLayerId);

  // Renderiza os bitmaps atualizados com matriz afim e bounds expandidos para exibição
  // imediata no Photoshop CS6 sem cortes e com a tipografia Zullia exata.
  renderTextLayerToBitmap(wholeLayer, job.wholeValue, psd.width, psd.height);
  renderTextLayerToBitmap(fractionLayer, job.fractionValue, psd.width, psd.height);
  if (validityApplied) {
    let validityLayer = resolveLayerByPath(psd, job.validityLayerId);
    if (!validityLayer || !validityLayer.text) {
      validityLayer = findFirstTextLayerMatching(
        psd,
        /(oferta\s+v[aá]lida|v[aá]lid[ao]\s+at[eé]|v[aá]lid[ao]\s+de\b|promo[cç][aã]o|vencimento|\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b)/i
      );
    }
    if (validityLayer && validityLayer.text) {
      applyBatchAdjustment(validityLayer, job.validityLayerId);
      renderTextLayerToBitmap(validityLayer, validityApplied, psd.width, psd.height);
    }
  }

  // Varredura dos ajustes restantes (título, complemento, embalagem/unidade
  // e qualquer outra camada editável do artwork) — mesmo papel da varredura
  // final da exportação individual: aplica o ajuste e re-renderiza o bitmap
  // da camada de texto, para o lote reproduzir o estado final do editor
  // também fora do bloco de preço (ex.: grupo centavos+traço+vírgula+unidade
  // deslocado junto no editor).
  for (const [layerId, spec] of Object.entries(batchLayerAdjustments)) {
    if (appliedBatchAdjustmentIds.has(layerId)) continue;
    if (isVirtualLayerId(layerId)) continue;
    const layer = resolveLayerByPath(psd, layerId);
    if (!layer) continue;
    appliedBatchAdjustmentIds.add(layerId);
    const changed = applyPartAdjustmentToPsdLayer(layer, spec, false, true);
    if (changed && layer.text) {
      renderTextLayerToBitmap(layer, layer.text.text || '', psd.width, psd.height);
    }
  }

  // Rodapé de vencimento (sem avisos) substituindo o "OFERTA VÁLIDA ATÉ"
  // solto: aplicado depois de todos os ajustes/renderizações, para a
  // ocultação da camada valer no composite e no arquivo final.
  if (ofertaFooterDate) {
    applyOfertaValidityFooterToPsd(psd, ofertaFooterDate, job.validityLayerId);
  }

  // Piloto Scantech (2026-12-18): sem texto de validade confirmado, a
  // linha solta não pode aparecer com a data gravada na arte — no fluxo
  // do piloto a camada é ocultada (a política de dados N4 proíbe exibir
  // validade sem fonte confirmada). Fora do piloto, nada muda.
  if (job.standardProfile && !job.validityText) {
    const pilotValidityLayer = resolveLayerByPath(psd, job.validityLayerId);
    if (pilotValidityLayer?.text) {
      pilotValidityLayer.hidden = true;
    }
  }

  // Piloto Scantech (2026-12-18): sombra FIXADA do perfil gravada como
  // efeito nas camadas do grupo de preço (inteiro, fração, vírgula e
  // traço — e os equivalentes da faixa de caixa, cujo total reutiliza o
  // vetor do unitário). Unidade/selo nunca recebem sombra. Aplicada
  // antes do composite para a imagem achatada carregar a mesma sombra.
  if (job.standardProfile && job.standardShadow) {
    applyStandardShadowToPsd(psd, job, job.standardShadow);
  }

  // Expansão horizontal (regra 2026-12-11): sobre as camadas finais do
  // conjunto principal, antes do composto e dos avisos — mesmo ponto da
  // exportação individual. Mesma idempotência contra fonte já expandida:
  // camada que já está na geometria final registrada nos metadados da
  // fonte recebe só o fator líquido (novo ÷ antigo).
  if (batchExpansionPlan && batchExpansionPlan.main.factor > 1) {
    const recordedMain =
      batchSourceMetadata.status === 'ok' ? batchSourceMetadata.metadata.expansion?.main ?? 1 : 1;
    const recordedFinalById = new Map<string, SkaleeBox>();
    if (batchSourceMetadata.status === 'ok') {
      for (const part of batchSourceMetadata.metadata.parts) {
        recordedFinalById.set(part.layerId, part.finalBounds);
      }
    }
    const batchEntries: Array<{ layer: Layer | null | undefined; layerId?: string }> = [
      { layer: wholeLayer, layerId: job.wholeLayerId ?? undefined },
      { layer: fractionLayer, layerId: job.fractionLayerId ?? undefined },
      { layer: batchDecimalLayer, layerId: job.decimalLayerId ?? undefined },
      { layer: batchFractionRuleLayer, layerId: job.fractionRuleLayerId ?? undefined },
    ];
    for (const { layer, layerId } of batchEntries) {
      if (!layer) continue;
      let effective = batchExpansionPlan.main.factor;
      const recordedFinal = layerId ? recordedFinalById.get(layerId) : undefined;
      if (recordedMain > 1 && recordedFinal) {
        const currentBox = layerFinalGeometryBox(layer);
        const alreadyExpanded =
          Math.abs(currentBox.left - recordedFinal.left) <= SKALEE_PART_CONSISTENCY_TOLERANCE_PX &&
          Math.abs(currentBox.top - recordedFinal.top) <= SKALEE_PART_CONSISTENCY_TOLERANCE_PX &&
          Math.abs(currentBox.right - recordedFinal.right) <= SKALEE_PART_CONSISTENCY_TOLERANCE_PX &&
          Math.abs(currentBox.bottom - recordedFinal.bottom) <= SKALEE_PART_CONSISTENCY_TOLERANCE_PX;
        if (alreadyExpanded) effective = batchExpansionPlan.main.factor / recordedMain;
      }
      if (Math.abs(effective - 1) > 1e-9) {
        applyPriceExpansionToLayers(
          [layer],
          { ...batchExpansionPlan.main, factor: effective },
          psd.width,
          psd.height
        );
      }
    }
  }

  const rebuiltComposite = buildCompositeCanvasFromLayers(psd);
  if (rebuiltComposite) {
    psd.canvas = rebuiltComposite;
    delete psd.imageData;
  } else {
    delete psd.canvas;
    delete psd.imageData;
  }

  // Rede de segurança (Etapa 5): mede o AABB final das camadas de preço e
  // AVISA se algum glifo sair da página — sem bloquear e sem mover nada.
  // Paridade com a exportação individual (correção da faixa virtual,
  // 2026-12-11): o lote também verifica as camadas de preço da caixa
  // injetadas — sem isso, os avisos dos dois fluxos divergiam quando um
  // glifo da faixa saía da página (P20/P32).
  const batchInjectedBoxLayers: Layer[] = [];
  const collectBatchInjectedBoxLayers = (container: { children?: Layer[] }) => {
    if (!container?.children) return;
    for (const child of container.children) {
      if (
        child.text &&
        !child.hidden &&
        (child.name === '46' ||
          child.name === '68' ||
          child.name === '32' ||
          child.name === '28' ||
          child.name === '20' ||
          child.name === ',  cópia 3' ||
          child.name === ', cópia 3')
      ) {
        batchInjectedBoxLayers.push(child);
      }
      if (child.children) collectBatchInjectedBoxLayers(child);
    }
  };
  collectBatchInjectedBoxLayers(psd);
  const exportWarnings = collectOffPagePriceWarnings(psd, [
    { layer: wholeLayer, label: 'inteiro do preço' },
    { layer: fractionLayer, label: 'centavos do preço' },
    { layer: batchDecimalLayer, label: 'vírgula do preço' },
    ...batchInjectedBoxLayers.map(layer => ({ layer, label: 'preço da caixa' })),
  ]);
  for (const warning of exportWarnings) {
    console.warn(`[Skalee Cartaz] ${warning}`);
  }

  let outBytes: ArrayBuffer;
  try {
    // Metadados de procedência (F-02, 2026-12-10): mesma gravação da
    // exportação individual — o PSD do lote também carrega a geometria
    // original das partes para uma reimportação futura.
    attachSkaleeMetadataToPsd(psd, {
      mode: 'oferta',
      ...collectSkaleeOriginals({
        artworkBounds: job.artworkBounds,
        artworkTransforms: job.artworkTransforms,
        artworkOriginalTexts: job.artworkOriginalTexts,
        layerAdjustments: job.layerAdjustments,
        rolesByLayerId: new Map(
          [
            [job.wholeLayerId, 'whole'],
            [job.fractionLayerId, 'fraction'],
            [job.decimalLayerId, 'decimal'],
            [job.fractionRuleLayerId, 'fractionRule'],
            [job.validityLayerId, 'validity'],
          ].filter((entry): entry is [string, string] => typeof entry[0] === 'string' && Boolean(entry[0]))
        ),
      }),
      expansion: {
        ruleVersion: PRICE_EXPANSION_RULE_VERSION,
        main: batchExpansionPlan?.main.factor ?? 1,
        box: 1,
      },
    });
    preparePsdForWriting(psd);
    outBytes = writePsd(psd, { invalidateTextLayers: true });
  } catch (e) {
    return {
      itemId: job.itemId,
      f7: job.f7,
      ok: false,
      outputPsdPath: job.outputPsdPath,
      error: `Falha ao codificar novo arquivo PSD: ${e instanceof Error ? e.message : String(e)}`,
      warnings: [],
      wholeApplied: null,
      fractionApplied: null,
      validityApplied: null,
      horizontalScaleApplied: null,
      normalizedTransform: null,
      fileSize: null,
    };
  }

  let fileSize: number;
  try {
    const writeRes = await io.writeOutputPsd(
      job.outputPsdPath,
      job.sourcePsdPath,
      new Uint8Array(outBytes),
      Boolean(job.allowSamePath)
    );
    fileSize = writeRes.fileSize;
  } catch (e) {
    return {
      itemId: job.itemId,
      f7: job.f7,
      ok: false,
      outputPsdPath: job.outputPsdPath,
      error: `Erro ao gravar arquivo PSD de destino: ${e instanceof Error ? e.message : String(e)}`,
      warnings: [],
      wholeApplied: null,
      fractionApplied: null,
      validityApplied: null,
      horizontalScaleApplied: null,
      normalizedTransform: null,
      fileSize: null,
    };
  }

  return {
    itemId: job.itemId,
    f7: job.f7,
    ok: true,
    outputPsdPath: job.outputPsdPath,
    error: null,
    warnings: exportWarnings,
    wholeApplied: job.wholeValue.trim(),
    fractionApplied: job.fractionValue.trim(),
    validityApplied: validityApplied || null,
    horizontalScaleApplied: appliedHScale,
    normalizedTransform: normalizedTransformApplied,
    expansionMainFactor: batchExpansionPlan?.main.factor ?? null,
    fileSize,
  };
}

export async function exportScantechPsdsDirect(
  jobs: ScantechExportJob[],
  io: ScantechDirectExportIo = defaultDirectExportIo
): Promise<ScantechExportBatchResult> {
  if (jobs.length === 0) {
    return {
      photoshopVersion: null,
      directExport: true,
      engine: 'ag-psd (direto)',
      results: [],
    };
  }

  const results: ScantechExportJobResult[] = [];
  for (const job of jobs) {
    const res = await executeScantechDirectExportJob(job, io);
    results.push(res);
  }

  return {
    photoshopVersion: null,
    directExport: true,
    engine: 'ag-psd (direto)',
    results,
  };
}

export type PsdLayerAdjustmentSpec = {
  layerId: string;
  dx: number;
  dy: number;
  scale: number;
  scaleX?: number;
  scaleY?: number;
  rotation?: number;
  customText?: string;
  customColor?: string;
  hidden?: boolean;
  origBounds?: { left: number; top: number; right: number; bottom: number };
  origTransform?: [number, number, number, number, number, number];
};

function parseHexToRgb(hex?: string | null): { r: number; g: number; b: number } | null {
  if (!hex) return null;
  const clean = hex.trim().replace(/^#/, '');
  if (/^[0-9a-f]{6}$/i.test(clean)) {
    return {
      r: parseInt(clean.slice(0, 2), 16),
      g: parseInt(clean.slice(2, 4), 16),
      b: parseInt(clean.slice(4, 6), 16),
    };
  }
  if (/^[0-9a-f]{3}$/i.test(clean)) {
    return {
      r: parseInt(clean[0] + clean[0], 16),
      g: parseInt(clean[1] + clean[1], 16),
      b: parseInt(clean[2] + clean[2], 16),
    };
  }
  return null;
}

function normalizePsdRotationDeg(raw?: number | null): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0;
  let deg = ((raw % 360) + 360) % 360;
  if (deg > 180) deg -= 360;
  const rounded = Math.round(deg * 10) / 10;
  return Object.is(rounded, -0) || Math.abs(rounded) < 0.05 ? 0 : rounded;
}

/**
 * Extracts non-identity per-layer visual adjustments (dx, dy, scale, scaleX, scaleY, rotation)
 * and property overrides (customText, customColor, hidden) from a Cartaz artwork
 * so PSD exports preserve every manual edit done in the editor.
 */
export function extractLayerAdjustmentsFromArtwork(
  artwork?: ImportedArtwork | null
): Record<string, PsdLayerAdjustmentSpec> {
  const result: Record<string, PsdLayerAdjustmentSpec> = {};
  if (!artwork) return result;
  const allParts = [
    ...(artwork.priceParts ?? []),
    ...(artwork.templateParts ?? []),
    ...(artwork.boxParts ?? []),
    ...(artwork.extraParts ?? []),
  ];
  for (const part of allParts) {
    if (!part?.layerId) continue;
    const adj = part.adjustments;
    const dx = Math.max(-600, Math.min(600, Math.round(adj?.dx ?? 0)));
    const dy = Math.max(-800, Math.min(800, Math.round(adj?.dy ?? 0)));
    const rawScale = typeof adj?.scale === 'number' && Number.isFinite(adj.scale)
      ? adj.scale
      : 1;
    const scale = Number(Math.max(0.4, Math.min(2.5, rawScale)).toFixed(2));
    const rawScaleX = typeof adj?.scaleX === 'number' && Number.isFinite(adj.scaleX)
      ? adj.scaleX
      : 1;
    const rawScaleY = typeof adj?.scaleY === 'number' && Number.isFinite(adj.scaleY)
      ? adj.scaleY
      : 1;
    const scaleX = Number(Math.max(0.3, Math.min(2.5, rawScaleX)).toFixed(2));
    const scaleY = Number(Math.max(0.3, Math.min(2.5, rawScaleY)).toFixed(2));
    const rotation = normalizePsdRotationDeg(adj?.rotation);
    const hasTransform =
      dx !== 0 ||
      dy !== 0 ||
      Math.abs(scale - 1) >= 0.001 ||
      Math.abs(scaleX - 1) >= 0.001 ||
      Math.abs(scaleY - 1) >= 0.001 ||
      rotation !== 0;
    const hasCustomText = part.customText !== undefined;
    const hasCustomColor = Boolean(part.customColor && part.customColor.trim());
    const isHidden = Boolean(part.hidden);
    if (!hasTransform && !hasCustomText && !hasCustomColor && !isHidden) {
      continue;
    }
    result[part.layerId] = {
      layerId: part.layerId,
      dx,
      dy,
      scale,
      ...(scaleX !== 1 ? { scaleX } : {}),
      ...(scaleY !== 1 ? { scaleY } : {}),
      ...(rotation !== 0 ? { rotation } : {}),
      ...(hasCustomText ? { customText: part.customText } : {}),
      ...(hasCustomColor ? { customColor: part.customColor!.trim() } : {}),
      ...(isHidden ? { hidden: true } : {}),
      origBounds: part.bounds ? { ...part.bounds } : undefined,
      origTransform:
        Array.isArray(part.transform) && part.transform.length === 6
          ? ([...part.transform] as [number, number, number, number, number, number])
          : undefined,
    };
  }
  return result;
}

/**
 * Textos ORIGINAIS das partes no artwork, por layerId — o texto pareado
 * com a geometria original. O fit do inteiro precisa dele: ler o texto
 * "original" da camada do PSD-fonte quebra quando a fonte é um PSD já
 * exportado (o texto gravado é o da exportação anterior, não o da
 * geometria) — diagnóstico da cadeia P14, 2026-12-10.
 */
export function extractArtworkOriginalTexts(
  artwork?: ImportedArtwork | null
): Record<string, string> {
  const result: Record<string, string> = {};
  if (!artwork) return result;
  const allParts = [
    ...(artwork.priceParts ?? []),
    ...(artwork.templateParts ?? []),
    ...(artwork.boxParts ?? []),
    ...(artwork.extraParts ?? []),
  ];
  for (const part of allParts) {
    if (!part?.layerId) continue;
    if (typeof part.originalText === 'string' && part.originalText.length > 0) {
      result[part.layerId] = part.originalText;
    }
  }
  return result;
}

/**
 * Ajustes de exportação com a opção de ESCONDER as camadas nativas da
 * faixa de caixa (regra de formato, 2026-12-17: no A6 a faixa nunca sai).
 * Sem o flag, é exatamente `extractLayerAdjustmentsFromArtwork`. Com o
 * flag, cada parte de caixa NÃO virtual ganha `hidden: true` — fundido
 * com o ajuste manual existente, que é preservado (dx/dy/escala/rotação/
 * texto/cor) — para o PSD exportado não mostrar a faixa que a prévia
 * também não mostra. As camadas continuam no arquivo, apenas ocultas;
 * os dados de caixa do documento não são tocados.
 */
export function extractLayerAdjustmentsForExport(
  artwork: ImportedArtwork | null | undefined,
  hideNativeBoxParts: boolean
): Record<string, PsdLayerAdjustmentSpec> {
  const result = extractLayerAdjustmentsFromArtwork(artwork);
  if (!hideNativeBoxParts || !artwork) return result;
  for (const part of artwork.boxParts ?? []) {
    if (!part?.layerId || isVirtualBoxLayerId(part.layerId)) continue;
    const existing = result[part.layerId];
    if (existing) {
      result[part.layerId] = { ...existing, hidden: true };
    } else {
      result[part.layerId] = {
        layerId: part.layerId,
        dx: 0,
        dy: 0,
        scale: 1,
        hidden: true,
        origBounds: part.bounds ? { ...part.bounds } : undefined,
        origTransform:
          Array.isArray(part.transform) && part.transform.length === 6
            ? ([...part.transform] as [number, number, number, number, number, number])
            : undefined,
      };
    }
  }
  return result;
}

export type ArtworkPartBounds = { left: number; top: number; right: number; bottom: number };

/**
 * Transforms ORIGINAIS (TySh) das partes no artwork, por layerId — a base
 * do fit do inteiro e dos obstáculos na exportação (ver
 * extractArtworkPartBounds). Separado dos specs de ajuste porque o fit
 * precisa da geometria mesmo quando a parte NÃO tem ajuste manual.
 */
export function extractArtworkPartTransforms(
  artwork?: ImportedArtwork | null
): Record<string, [number, number, number, number, number, number]> {
  const result: Record<string, [number, number, number, number, number, number]> = {};
  if (!artwork) return result;
  const allParts = [
    ...(artwork.priceParts ?? []),
    ...(artwork.templateParts ?? []),
    ...(artwork.boxParts ?? []),
    ...(artwork.extraParts ?? []),
  ];
  for (const part of allParts) {
    if (!part?.layerId) continue;
    if (Array.isArray(part.transform) && part.transform.length === 6) {
      result[part.layerId] = [...part.transform] as [number, number, number, number, number, number];
    }
  }
  return result;
}

/**
 * Bounds de TODAS as partes no ARTWORK (.skcartaz), indexados por layerId —
 * a geometria de referência dos layouts de grupo (caixa/destaque) na
 * exportação. Sem isto, a exportação recalculava o layout a partir dos
 * bounds pós-render do PSD-fonte, que mudam a cada salvamento (o app
 * reaponta a fonte para o PSD já exportado): o espelho prévia×PSD quebrava
 * e salvar duas vezes deslocava o preço de novo (correção 2026-12-09).
 */
export function extractArtworkPartBounds(
  artwork?: ImportedArtwork | null
): Record<string, ArtworkPartBounds> {
  const result: Record<string, ArtworkPartBounds> = {};
  if (!artwork) return result;
  const allParts = [
    ...(artwork.priceParts ?? []),
    ...(artwork.templateParts ?? []),
    ...(artwork.boxParts ?? []),
    ...(artwork.extraParts ?? []),
  ];
  for (const part of allParts) {
    if (!part?.layerId || !part.bounds) continue;
    const { left, top, right, bottom } = part.bounds;
    if (
      typeof left === 'number' &&
      typeof top === 'number' &&
      typeof right === 'number' &&
      typeof bottom === 'number' &&
      right > left &&
      bottom > top
    ) {
      result[part.layerId] = { left, top, right, bottom };
    }
  }
  return result;
}

/**
 * Synchronizes `layer.text.style`, `styleRuns`, and `paragraphStyleRuns` so that
 * Photoshop's TySh text engine applies the updated fontSize, horizontalScale, and leading
 * uniformly across 100% of the new text (even when the new text is longer than the original).
 */
export function syncTextLayerStyleRuns(
  layer: Layer,
  text: string,
  patch?: {
    fontSize?: number;
    horizontalScale?: number;
    verticalScale?: number;
    leading?: number;
    autoLeading?: boolean;
  }
): void {
  if (!layer.text) return;
  const firstRunStyle = Array.isArray(layer.text.styleRuns) ? layer.text.styleRuns[0]?.style : undefined;
  const mergedStyle: Record<string, any> = {
    ...(firstRunStyle ?? {}),
    ...(layer.text.style ?? {}),
  };
  if (patch) {
    if (patch.fontSize !== undefined) mergedStyle.fontSize = patch.fontSize;
    if (patch.horizontalScale !== undefined) mergedStyle.horizontalScale = patch.horizontalScale;
    if (patch.verticalScale !== undefined) mergedStyle.verticalScale = patch.verticalScale;
    if (patch.leading !== undefined) mergedStyle.leading = patch.leading;
    if (patch.autoLeading !== undefined) mergedStyle.autoLeading = patch.autoLeading;
  }
  layer.text.style = mergedStyle;
  // Photoshop TySh expects run lengths to cover text.length + 1 (trailing \r).
  const fullLen = text.length + 1;
  if (Array.isArray(layer.text.styleRuns) && layer.text.styleRuns.length > 0) {
    layer.text.styleRuns = [{ length: fullLen, style: { ...mergedStyle } }];
  } else if (patch && (patch.fontSize !== undefined || patch.horizontalScale !== undefined || patch.leading !== undefined)) {
    layer.text.styleRuns = [{ length: fullLen, style: { ...mergedStyle } }];
  }
  if (Array.isArray(layer.text.paragraphStyleRuns) && layer.text.paragraphStyleRuns.length > 0) {
    const basePara = {
      ...(layer.text.paragraphStyle ?? {}),
      ...(layer.text.paragraphStyleRuns[0]?.style ?? {}),
    };
    layer.text.paragraphStyleRuns = [{ length: fullLen, style: basePara }];
  }
}

function buildArtworkContextFromPsd(
  psd: Psd,
  roles: DerivedPsdPayload['roles']
): ImportedArtwork {
  const layers: ImportedLayerInfo[] = [];
  const collect = (nodes: Layer[] | undefined, prefix = '', depth = 0) => {
    if (!nodes) return;
    nodes.forEach((node, idx) => {
      const id = prefix ? `${prefix}/${idx}` : String(idx);
      const hasKids = Array.isArray(node.children) && node.children.length > 0;
      const type: ImportedLayerInfo['type'] = hasKids
        ? 'group'
        : node.text
          ? 'text'
          : node.vectorMask || node.vectorFill
            ? 'vector'
            : node.canvas || node.imageData
              ? 'raster'
              : 'empty';
      layers.push({
        id,
        name: node.name ?? '',
        type,
        visible: !node.hidden,
        depth,
        text: node.text?.text,
        font: node.text?.style?.font?.name ?? node.text?.styleRuns?.[0]?.style?.font?.name,
        bounds: {
          left: node.left ?? 0,
          top: node.top ?? 0,
          right: node.right ?? 0,
          bottom: node.bottom ?? 0,
        },
      });
      if (hasKids) collect(node.children, id, depth + 1);
    });
  };
  collect(psd.children);

  const makePartStub = (role: ImportedPricePart['role'], layerId?: string): ImportedPricePart | null => {
    if (!layerId) return null;
    const info = layers.find(l => l.id === layerId);
    if (!info) return null;
    return {
      role,
      layerId,
      bounds: { ...info.bounds },
      color: '#000000',
      originalText: info.text,
    };
  };

  const priceParts = [
    makePartStub('whole', roles.wholeLayerId),
    makePartStub('fraction', roles.fractionLayerId),
    makePartStub('decimal', roles.decimalLayerId),
    makePartStub('fractionRule', roles.fractionRuleLayerId),
    makePartStub('validity', roles.validityLayerId),
  ].filter((p): p is ImportedPricePart => Boolean(p));

  const templateParts = [
    makePartStub('category', roles.categoryLayerId),
    makePartStub('title', roles.titleLayerId),
    makePartStub('complement', roles.complementLayerId),
    makePartStub('packaging', roles.packagingLayerId),
  ].filter((p): p is ImportedPricePart => Boolean(p));

  return {
    kind: 'imported-psd',
    compatibility: 'ready',
    source: { fileName: 'derived.psd', sha256: '' },
    canvas: { width: psd.width || 1178, height: psd.height || 1770, resolutionPpi: 150, fit: 'contain' },
    staticBackground: '',
    originalPreview: '',
    priceParts,
    templateParts,
    layers,
    warnings: [],
  };
}

/**
 * Applies the exact same `computeTextLayoutAdjustment` used by the live Skalee preview
 * (`importedRenderer.ts`) directly onto a PSD template text layer (`category`, `title`,
 * `complement`, `packaging`), updating `text`, `fontSize`, `horizontalScale`, `leading`,
 * `styleRuns`, and multiline vertical centering so Photoshop displays and edits the text
 * at the exact reduced size and position shown in Skalee.
 */
export function applyTemplateTextLayoutToPsdLayer(
  psd: Psd,
  layer: Layer,
  role: ImportedTextRole,
  layerId: string,
  rawText: string,
  artworkCtx: ImportedArtwork,
  origBoundsOverride?: { left: number; top: number; right: number; bottom: number }
): {
  text: string;
  multilineShiftY: number;
  previousTextLength: number;
  appliedAutoLayout: boolean;
} {
  const previousTextLength = Math.max(1, (layer.text?.text ?? '').trim().length);
  const trimmed = rawText.trim();
  if (!layer.text) {
    return { text: trimmed, multilineShiftY: 0, previousTextLength, appliedAutoLayout: false };
  }

  const rawBounds = origBoundsOverride ?? {
    left: layer.left ?? 0,
    top: layer.top ?? 0,
    right: layer.right ?? 0,
    bottom: layer.bottom ?? 0,
  };
  const hasRealBounds = rawBounds.right > rawBounds.left && rawBounds.bottom > rawBounds.top;
  const hasTransform =
    Array.isArray(layer.text.transform) &&
    layer.text.transform.length === 6 &&
    (Math.abs(layer.text.transform[0] - 1) > 0.001 ||
      Math.abs(layer.text.transform[3] - 1) > 0.001 ||
      Math.abs(layer.text.transform[4]) > 0.001 ||
      Math.abs(layer.text.transform[5]) > 0.001);

  const baseStyle = layer.text.style ?? layer.text.styleRuns?.[0]?.style;
  const currentFontSize =
    typeof baseStyle?.fontSize === 'number' && baseStyle.fontSize > 0
      ? baseStyle.fontSize
      : undefined;

  // Fallback compatível apenas para PSDs sintéticos sem bounds E sem transform (ex.: testes legados)
  if (!hasRealBounds && !hasTransform) {
    layer.text.text = trimmed;
    if (role === 'title' && currentFontSize && (trimmed.length > 20 || trimmed.includes('\n'))) {
      const charCount = trimmed.length;
      let scaleFactor = 1.0;
      if (charCount > 35) scaleFactor = 0.65;
      else if (charCount > 26) scaleFactor = 0.75;
      else if (charCount > 20) scaleFactor = 0.85;
      const newFontSize = Math.round(currentFontSize * scaleFactor);
      syncTextLayerStyleRuns(layer, trimmed, { fontSize: newFontSize });
      return { text: trimmed, multilineShiftY: 0, previousTextLength, appliedAutoLayout: true };
    }
    syncTextLayerStyleRuns(layer, trimmed);
    return { text: trimmed, multilineShiftY: 0, previousTextLength, appliedAutoLayout: false };
  }

  const bounds = hasRealBounds
    ? rawBounds
    : (() => {
        const t = layer.text!.transform!;
        const sy = Math.max(0.1, Math.hypot(t[2], t[3]));
        const estH = Math.max(24, Math.round((currentFontSize ?? 50) * sy));
        return {
          left: 40,
          right: Math.max(200, (psd.width || 1178) - 40),
          top: Math.max(0, Math.round(t[5] - estH)),
          bottom: Math.round(t[5]),
        };
      })();

  const fontName = baseStyle?.font?.name;
  const fallbackFont =
    role === 'title' || role === 'packaging'
      ? '"Brush Hand New", BrushHandNew, cursive, sans-serif'
      : 'ArialMT, Arial, Helvetica, sans-serif';
  const resolvedFamily = resolveFontFamily(fontName, fallbackFont);
  const fallbackWeight = /black|ariblk|impact/i.test(resolvedFamily) ? '900' : '400';
  const baseWeight = resolveFontWeight(fontName, fallbackWeight);
  const fontWeight = baseStyle?.fauxBold && baseWeight === '400' ? '700' : baseWeight;
  const fontStyle = baseStyle?.fauxItalic ? 'italic ' : '';

  const useNativeMeasure =
    typeof document !== 'undefined' &&
    typeof document.createElement === 'function' &&
    typeof HTMLCanvasElement !== 'undefined';
  const measureCanvas = useNativeMeasure ? createLayerCanvas(1, 1) : null;
  const measureCtx = measureCanvas?.getContext?.('2d');
  const measureTextWidth = (txt: string, fontPx: number): number => {
    if (measureCtx && typeof measureCtx.measureText === 'function') {
      try {
        measureCtx.font = `${fontStyle}${fontWeight} ${fontPx}px ${resolvedFamily}`;
        const m = measureCtx.measureText(txt);
        if (m && typeof m.width === 'number' && Number.isFinite(m.width) && m.width > 0) {
          return Math.max(1, m.width);
        }
      } catch {
        // fall through to deterministic approximation
      }
    }
    return Math.max(1, txt.length * fontPx * 0.62);
  };

  const part: ImportedPricePart = {
    role,
    layerId,
    bounds,
    fontFamily: fontName,
    fontSize: currentFontSize,
    originalText: layer.text.text,
    transform:
      Array.isArray(layer.text.transform) && layer.text.transform.length === 6
        ? ([...layer.text.transform] as [number, number, number, number, number, number])
        : undefined,
    fauxBold: Boolean(baseStyle?.fauxBold),
    fauxItalic: Boolean(baseStyle?.fauxItalic),
    horizontalScale:
      typeof baseStyle?.horizontalScale === 'number' && baseStyle.horizontalScale > 0
        ? baseStyle.horizontalScale
        : undefined,
    verticalScale:
      typeof baseStyle?.verticalScale === 'number' && baseStyle.verticalScale > 0
        ? baseStyle.verticalScale
        : undefined,
    color: colorHex(baseStyle?.fillColor as any, role),
  };

  const adj = computeTextLayoutAdjustment(part, trimmed, measureTextWidth, artworkCtx);
  const finalText = adj.lines.join('\n');
  layer.text.text = finalText;

  const origHScale =
    typeof baseStyle?.horizontalScale === 'number' && Number.isFinite(baseStyle.horizontalScale) && baseStyle.horizontalScale > 0
      ? baseStyle.horizontalScale
      : 1;
  const origVScale =
    typeof baseStyle?.verticalScale === 'number' && Number.isFinite(baseStyle.verticalScale) && baseStyle.verticalScale > 0
      ? baseStyle.verticalScale
      : 1;

  if (adj.appliedAdjustment) {
    const nextFontSize = Math.max(8, Math.round(adj.fontSize));
    const nextHScale = Number(Math.max(0.35, Math.min(2.5, origHScale * adj.horizontalScale)).toFixed(4));
    const needsLeadingUpdate = adj.lines.length > 1 || nextFontSize < (currentFontSize ?? adj.originalFontSize);
    syncTextLayerStyleRuns(layer, finalText, {
      fontSize: nextFontSize,
      horizontalScale: nextHScale,
      ...(needsLeadingUpdate
        ? { leading: Number(adj.lineHeight.toFixed(2)), autoLeading: false }
        : {}),
    });
  } else {
    syncTextLayerStyleRuns(layer, finalText);
  }

  let multilineShiftY = 0;
  if (adj.lines.length > 1 && Array.isArray(layer.text.transform) && layer.text.transform.length === 6) {
    const scaleY = Math.hypot(layer.text.transform[2], layer.text.transform[3]) * origVScale;
    multilineShiftY = -(((adj.lines.length - 1) * adj.lineHeight) / 2) * scaleY;
    layer.text.transform[5] += multilineShiftY;

    const currentJust = layer.text.paragraphStyle?.justification;
    if (currentJust === 'left' || currentJust === 'right') {
      layer.text.transform[4] = (bounds.left + bounds.right) / 2;
      if (!layer.text.paragraphStyle) layer.text.paragraphStyle = {};
      layer.text.paragraphStyle.justification = 'center';
      if (Array.isArray(layer.text.paragraphStyleRuns) && layer.text.paragraphStyleRuns.length > 0) {
        layer.text.paragraphStyleRuns = [{ length: finalText.length + 1, style: { ...layer.text.paragraphStyle } }];
      }
    }
  }

  // Keep canvas bounds within the PSD page after auto-layout so subsequent manual adjustments have valid centers
  if (typeof psd.width === 'number' && psd.width > 0 && typeof layer.left === 'number' && typeof layer.right === 'number') {
    layer.left = Math.max(0, Math.min(psd.width, layer.left));
    layer.right = Math.max(layer.left + 1, Math.min(psd.width, layer.right));
  }

  return {
    text: finalText,
    multilineShiftY,
    previousTextLength,
    appliedAutoLayout: adj.appliedAdjustment,
  };
}

/**
 * Applies a user's manual layer adjustment (dx, dy, scale, scaleX, scaleY, rotation)
 * and property overrides (customText, customColor, hidden) to a Photoshop layer
 * (text transform, fontSize fallback, fill color, bounds, and vectorMask knots) idempotently.
 */
/**
 * Sincroniza os bounds gravados da camada com os nós da máscara vetorial
 * (a geometria real das camadas de forma). Promovida a nível de módulo em
 * 2026-12-09: applyPartAdjustmentToPsdLayer também precisa dela (P9).
 */
function updateBoundsFromVectorMask(layer: Layer): void {
  const paths = layer.vectorMask?.paths;
  if (!paths || paths.length === 0) return;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const path of paths) {
    for (const knot of path.knots ?? []) {
      const pts = knot.points;
      if (!Array.isArray(pts)) continue;
      for (let i = 0; i < pts.length; i += 2) {
        const px = pts[i];
        const py = pts[i + 1];
        if (Number.isFinite(px) && Number.isFinite(py)) {
          if (px < minX) minX = px;
          if (px > maxX) maxX = px;
          if (py < minY) minY = py;
          if (py > maxY) maxY = py;
        }
      }
    }
  }
  if (Number.isFinite(minX) && maxX > minX && maxY > minY) {
    layer.left = Math.round(minX);
    layer.right = Math.round(maxX);
    layer.top = Math.round(minY);
    layer.bottom = Math.round(maxY);
    if (layer.mask) {
      layer.mask.left = layer.left;
      layer.mask.right = layer.right;
      layer.mask.top = layer.top;
      layer.mask.bottom = layer.bottom;
    }
  }
}

export function applyPartAdjustmentToPsdLayer(
  layer: Layer,
  adj: PsdLayerAdjustmentSpec,
  isAutoAdjustedWhole = false,
  // Quando true e o spec traz o transform de referência (origTransform), a
  // camada é REPOSTA nesse transform antes de compor o ajuste manual.
  // É o que torna a composição idempotente e idêntica à prévia numa
  // re-exportação: sem a reposição, o ajuste compunha sobre o resultado
  // assado da exportação anterior e a geometria derivava a cada
  // salvamento (fração do Achocolatado subia ~4px por exportação).
  // Correção 2026-12-09 (Etapas 1/2, P9/P10).
  resetToOrigTransform = false
): boolean {
  // Camadas de forma (régua do preço, divisória): os bounds gravados podem
  // estar defasados (o ag-psd os deriva do canvas/bitmap), enquanto a
  // geometria real vive nos nós da máscara vetorial. Sincronizar ANTES de
  // qualquer medição de largura/altura — sem isto, uma re-exportação media
  // a largura velha e reaplicava o scaleX sobre nós já escalados, e a
  // forma derivava a cada salvamento (régua do Achocolatado: ~25px por
  // exportação). Correção 2026-12-09 (P9).
  if (layer.vectorMask?.paths?.length) {
    updateBoundsFromVectorMask(layer);
  }

  let propertyChanged = false;

  if (adj.hidden === true) {
    layer.hidden = true;
    propertyChanged = true;
  }

  if (adj.customText !== undefined && layer.text) {
    layer.text.text = adj.customText;
    syncTextLayerStyleRuns(layer, adj.customText);
    propertyChanged = true;
  }

  if (adj.customColor) {
    const rgb = parseHexToRgb(adj.customColor);
    if (rgb) {
      if (layer.text) {
        if (!layer.text.style) {
          layer.text.style = {};
        }
        layer.text.style.fillColor = { r: rgb.r, g: rgb.g, b: rgb.b };
        if (Array.isArray(layer.text.styleRuns)) {
          for (const run of layer.text.styleRuns) {
            if (run.style) {
              run.style.fillColor = { r: rgb.r, g: rgb.g, b: rgb.b };
            }
          }
        }
        propertyChanged = true;
      } else if (layer.vectorFill && 'color' in layer.vectorFill) {
        (layer.vectorFill as { color: { r: number; g: number; b: number } }).color = {
          r: rgb.r,
          g: rgb.g,
          b: rgb.b,
        };
        propertyChanged = true;
      }
    }
  }

  const dx = Math.max(-600, Math.min(600, Math.round(adj.dx ?? 0)));
  const dy = Math.max(-800, Math.min(800, Math.round(adj.dy ?? 0)));
  const scale = Number(Math.max(0.4, Math.min(2.5, adj.scale ?? 1)).toFixed(2));
  const rawScaleX = typeof adj.scaleX === 'number' && Number.isFinite(adj.scaleX) ? adj.scaleX : 1;
  const rawScaleY = typeof adj.scaleY === 'number' && Number.isFinite(adj.scaleY) ? adj.scaleY : 1;
  const scaleX = Number(Math.max(0.3, Math.min(2.5, rawScaleX)).toFixed(2));
  const scaleY = Number(Math.max(0.3, Math.min(2.5, rawScaleY)).toFixed(2));
  const totalScaleX = Number(Math.max(0.25, Math.min(3.0, scale * scaleX)).toFixed(3));
  const totalScaleY = Number(Math.max(0.25, Math.min(3.0, scale * scaleY)).toFixed(3));
  const rotation = normalizePsdRotationDeg(adj.rotation);
  if (
    dx === 0 &&
    dy === 0 &&
    Math.abs(totalScaleX - 1) < 0.001 &&
    Math.abs(totalScaleY - 1) < 0.001 &&
    rotation === 0
  ) {
    return propertyChanged;
  }

  const rad = (rotation * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);

  const hasBounds =
    typeof layer.left === 'number' &&
    typeof layer.right === 'number' &&
    typeof layer.top === 'number' &&
    typeof layer.bottom === 'number' &&
    layer.right > layer.left &&
    layer.bottom > layer.top;

  const origBounds = adj.origBounds;
  const origCx = origBounds
    ? (origBounds.left + origBounds.right) / 2
    : hasBounds
      ? (layer.left! + layer.right!) / 2
      : layer.text?.transform?.[4] ?? 0;
  const origCy = origBounds
    ? (origBounds.top + origBounds.bottom) / 2
    : hasBounds
      ? (layer.top! + layer.bottom!) / 2
      : layer.text?.transform?.[5] ?? 0;

  let effectiveScaleX = totalScaleX;
  let effectiveScaleY = totalScaleY;
  let deltaDx = dx;
  let deltaDy = dy;
  let pivotX = origCx;
  let pivotY = origCy;

  if (
    resetToOrigTransform &&
    layer.text?.transform &&
    layer.text.transform.length === 6 &&
    adj.origTransform &&
    adj.origTransform.length === 6
  ) {
    layer.text.transform = [...adj.origTransform] as [number, number, number, number, number, number];
  }

  if (layer.text?.transform && layer.text.transform.length === 6) {
    const [a, b, c, d, tx, ty] = layer.text.transform;
    // Base pristina: o transform atual da camada É o transform de
    // referência do ajuste (primeira exportação a partir do PSD original,
    // ou o inteiro logo após o fit, cujo resultado o chamador passa como
    // origTransform de referência). Nesse caso a composição é a EXATA da
    // prévia (drawPart: translate(cx+dx, cy+dy) · rotate · scale ·
    // translate(−cx, −cy) aplicado SOBRE o transform da parte): escala e
    // rotação atuam no quadro do documento (linhas da matriz). O ramo
    // relativo abaixo escala as COLUNAS (quadro local do glifo) — com o
    // shear da Zullia (c ≈ 3,25), um scaleX de 1,66 no quadro errado
    // deslocava o "8" do Achocolatado em ~40px entre prévia e PSD
    // (correção 2026-12-09, P10).
    const pristineBase =
      adj.origTransform &&
      adj.origTransform.length === 6 &&
      adj.origBounds &&
      Math.abs(a - adj.origTransform[0]) < 0.01 &&
      Math.abs(b - adj.origTransform[1]) < 0.01 &&
      Math.abs(c - adj.origTransform[2]) < 0.01 &&
      Math.abs(d - adj.origTransform[3]) < 0.01 &&
      Math.abs(tx - adj.origTransform[4]) < 0.5 &&
      Math.abs(ty - adj.origTransform[5]) < 0.5
        ? adj.origTransform
        : null;
    if (pristineBase) {
      const [a0, b0, c0, d0, tx0, ty0] = pristineBase;
      const ux = (tx0 - origCx) * totalScaleX;
      const uy = (ty0 - origCy) * totalScaleY;
      layer.text.transform = [
        cos * totalScaleX * a0 - sin * totalScaleY * b0,
        sin * totalScaleX * a0 + cos * totalScaleY * b0,
        cos * totalScaleX * c0 - sin * totalScaleY * d0,
        sin * totalScaleX * c0 + cos * totalScaleY * d0,
        origCx + dx + ux * cos - uy * sin,
        origCy + dy + ux * sin + uy * cos,
      ];
      effectiveScaleX = totalScaleX;
      effectiveScaleY = totalScaleY;
      deltaDx = dx;
      deltaDy = dy;
      pivotX = origCx;
      pivotY = origCy;
    } else if (rotation !== 0 && adj.origTransform && adj.origTransform.length === 6 && !isAutoAdjustedWhole) {
      const [a0, b0, c0, d0, tx0, ty0] = adj.origTransform;
      const nextA = cos * totalScaleX * a0 - sin * totalScaleY * b0;
      const nextB = sin * totalScaleX * a0 + cos * totalScaleY * b0;
      const nextC = cos * totalScaleX * c0 - sin * totalScaleY * d0;
      const nextD = sin * totalScaleX * c0 + cos * totalScaleY * d0;
      const ux = (tx0 - origCx) * totalScaleX;
      const uy = (ty0 - origCy) * totalScaleY;
      const nextTx = origCx + dx + ux * cos - uy * sin;
      const nextTy = origCy + dy + ux * sin + uy * cos;
      layer.text.transform = [nextA, nextB, nextC, nextD, nextTx, nextTy];
    } else {
      if (adj.origTransform && adj.origTransform.length === 6) {
        const origScaleX = Math.hypot(adj.origTransform[0], adj.origTransform[1]);
        const curScaleX = Math.hypot(a, b);
        const origScaleY = Math.hypot(adj.origTransform[2], adj.origTransform[3]);
        const curScaleY = Math.hypot(c, d);
        if (origScaleX > 0.0001 && curScaleX > 0.0001) {
          effectiveScaleX = (origScaleX * totalScaleX) / curScaleX;
        }
        if (origScaleY > 0.0001 && curScaleY > 0.0001) {
          effectiveScaleY = (origScaleY * totalScaleY) / curScaleY;
        }
        if (!isAutoAdjustedWhole) {
          const targetTx = origCx + (adj.origTransform[4] - origCx) * totalScaleX + dx;
          const targetTy = origCy + (adj.origTransform[5] - origCy) * totalScaleY + dy;
          deltaDx = targetTx - tx;
          deltaDy = targetTy - ty;
          pivotX = tx;
          pivotY = ty;
        } else {
          // Pivô no centro dos bounds ORIGINAIS (artwork) quando eles
          // existem: os bounds correntes da camada podem ser a caixa de
          // bitmap assada de uma exportação anterior (no Achocolatado,
          // 0,0→568,1253), e girar 180° em torno dela lançava a âncora
          // para fora da página (y ≈ −450). Com o pivô original, a
          // composição é exatamente a da prévia: escala/rotação em torno
          // do centro da parte + deslocamento.
          const curCx = origBounds
            ? origCx
            : hasBounds
              ? (layer.left! + layer.right!) / 2
              : tx;
          const curCy = origBounds
            ? origCy
            : hasBounds
              ? (layer.top! + layer.bottom!) / 2
              : ty;
          pivotX = curCx;
          pivotY = curCy;
          const expectedTy = origCy + (adj.origTransform[5] - origCy) * totalScaleY + dy;
          deltaDy = expectedTy - ty;
        }
      } else if (hasBounds) {
        pivotX = (layer.left! + layer.right!) / 2;
        pivotY = (layer.top! + layer.bottom!) / 2;
      }

      // Guarda de rotação, análoga à razão de escala acima: se a matriz
      // atual já carrega parte da rotação do ajuste em relação ao transform
      // original (PSD-fonte já exportado uma vez), aplica só o RESTANTE —
      // sem ela, salvar duas vezes recompunha a rotação cheia sobre o
      // resultado anterior (diagnóstico 2026-12-09).
      let remainingRotation = rotation;
      if (rotation !== 0 && adj.origTransform && adj.origTransform.length === 6) {
        const origAngleDeg = (Math.atan2(adj.origTransform[1], adj.origTransform[0]) * 180) / Math.PI;
        const curAngleDeg = (Math.atan2(b, a) * 180) / Math.PI;
        const appliedDeg = ((curAngleDeg - origAngleDeg + 540) % 360) - 180;
        remainingRotation = ((rotation - appliedDeg + 540) % 360) - 180;
      }
      const remRad = (remainingRotation * Math.PI) / 180;
      const remCos = Math.cos(remRad);
      const remSin = Math.sin(remRad);

      const scaledA = a * effectiveScaleX;
      const scaledB = b * effectiveScaleX;
      const scaledC = c * effectiveScaleY;
      const scaledD = d * effectiveScaleY;
      const nextA = remainingRotation !== 0 ? remCos * scaledA - remSin * scaledB : scaledA;
      const nextB = remainingRotation !== 0 ? remSin * scaledA + remCos * scaledB : scaledB;
      const nextC = remainingRotation !== 0 ? remCos * scaledC - remSin * scaledD : scaledC;
      const nextD = remainingRotation !== 0 ? remSin * scaledC + remCos * scaledD : scaledD;
      const baseNextTx = isAutoAdjustedWhole
        ? pivotX + (tx - pivotX) * effectiveScaleX + deltaDx
        : tx + deltaDx;
      const baseNextTy = ty + deltaDy;
      let nextTx = baseNextTx;
      let nextTy = baseNextTy;
      if (remainingRotation !== 0) {
        const rx = baseNextTx - (pivotX + deltaDx);
        const ry = baseNextTy - (pivotY + deltaDy);
        nextTx = pivotX + deltaDx + rx * remCos - ry * remSin;
        nextTy = pivotY + deltaDy + rx * remSin + ry * remCos;
      }
      layer.text.transform = [nextA, nextB, nextC, nextD, nextTx, nextTy];
    }
  } else if (layer.text?.style?.fontSize) {
    const nextSize = Math.max(4, Math.round(layer.text.style.fontSize * effectiveScaleY));
    layer.text.style.fontSize = nextSize;
    if (Math.abs(effectiveScaleX - effectiveScaleY) > 0.01) {
      const hRatio = Number((effectiveScaleX / Math.max(0.1, effectiveScaleY)).toFixed(3));
      layer.text.style.horizontalScale = Number(((layer.text.style.horizontalScale ?? 1) * hRatio).toFixed(3));
    }
    if (Array.isArray(layer.text.styleRuns)) {
      for (const run of layer.text.styleRuns) {
        if (run.style?.fontSize) {
          run.style.fontSize = Math.max(4, Math.round(run.style.fontSize * effectiveScaleY));
        }
      }
    }
  } else if (hasBounds && origBounds) {
    const curW = Math.max(1, layer.right! - layer.left!);
    const origW = Math.max(1, origBounds.right - origBounds.left);
    const curH = Math.max(1, layer.bottom! - layer.top!);
    const origH = Math.max(1, origBounds.bottom - origBounds.top);
    effectiveScaleX = (origW * totalScaleX) / curW;
    effectiveScaleY = (origH * totalScaleY) / curH;
    const curCx = (layer.left! + layer.right!) / 2;
    const curCy = (layer.top! + layer.bottom!) / 2;
    pivotX = curCx;
    pivotY = curCy;
    deltaDx = origCx + dx - curCx;
    deltaDy = origCy + dy - curCy;
  }

  if (hasBounds) {
    const curCx = (layer.left! + layer.right!) / 2;
    const curCy = (layer.top! + layer.bottom!) / 2;
    const rawHalfW = origBounds && !isAutoAdjustedWhole
      ? ((origBounds.right - origBounds.left) / 2) * totalScaleX
      : ((layer.right! - layer.left!) / 2) * effectiveScaleX;
    const rawHalfH = origBounds
      ? ((origBounds.bottom - origBounds.top) / 2) * totalScaleY
      : ((layer.bottom! - layer.top!) / 2) * effectiveScaleY;
    const absCos = Math.abs(cos);
    const absSin = Math.abs(sin);
    const targetHalfW = rotation !== 0 ? rawHalfW * absCos + rawHalfH * absSin : rawHalfW;
    const targetHalfH = rotation !== 0 ? rawHalfW * absSin + rawHalfH * absCos : rawHalfH;
    const nextCx = origBounds && !isAutoAdjustedWhole ? origCx + dx : curCx + deltaDx;
    const nextCy = origBounds ? origCy + dy : curCy + deltaDy;
    layer.left = Math.round(nextCx - targetHalfW);
    layer.right = Math.round(nextCx + targetHalfW);
    layer.top = Math.round(nextCy - targetHalfH);
    layer.bottom = Math.round(nextCy + targetHalfH);
  }

  if (layer.vectorMask?.paths) {
    for (const path of layer.vectorMask.paths) {
      if (path.knots) {
        for (const knot of path.knots) {
          if (Array.isArray(knot.points)) {
            for (let i = 0; i < knot.points.length; i += 2) {
              const px = knot.points[i];
              const py = knot.points[i + 1];
              knot.points[i] = pivotX + (px - pivotX) * effectiveScaleX + deltaDx;
              knot.points[i + 1] = pivotY + (py - pivotY) * effectiveScaleY + deltaDy;
            }
          }
        }
      }
    }
  }

  return true;
}

/**
 * AABB final do glifo de uma camada de texto, calculado com a MESMA
 * fórmula dos bitmaps (computeTransformedTextBitmapBounds) e as métricas
 * estimadas partilhadas (estimateZulliaWidth, como no fallback de
 * renderTextLayerToBitmap), SEM recorte da página — é o "para onde a
 * tinta vai" de verdade, incluindo rotações e escalas manuais.
 */
export function measureTextLayerGlyphBounds(
  layer: Layer
): { left: number; top: number; right: number; bottom: number } | null {
  const transform = layer.text?.transform;
  if (!layer.text || !Array.isArray(transform) || transform.length !== 6) return null;
  const style = layer.text.style ?? layer.text.styleRuns?.[0]?.style;
  const fontSize =
    typeof style?.fontSize === 'number' && style.fontSize > 0 ? style.fontSize : 50;
  const hScale =
    typeof style?.horizontalScale === 'number' && Number.isFinite(style.horizontalScale) && style.horizontalScale > 0
      ? style.horizontalScale
      : 1;
  const vScale =
    typeof style?.verticalScale === 'number' && Number.isFinite(style.verticalScale) && style.verticalScale > 0
      ? style.verticalScale
      : 1;
  const justification =
    layer.text.paragraphStyle?.justification ?? layer.text.paragraphStyleRuns?.[0]?.style?.justification;
  const align = justification === 'left' || justification === 'justify-left'
    ? 'left'
    : justification === 'right' || justification === 'justify-right'
      ? 'right'
      : 'center';
  const rawLines = (layer.text.text ?? '')
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter((l, idx, arr) => l.length > 0 || arr.length === 1);
  // Métricas reais de canvas quando disponíveis (mesma medição de
  // renderTextLayerToBitmap); no canvas simulado (largura = len×10) ou
  // sem medição, cai para o estimador Zullia partilhado.
  const fontName = style?.font?.name ?? 'Zullia';
  const fontFamily = resolveFontFamily(fontName, '"Brush Hand New", Arial, Impact, sans-serif');
  const fontWeight = style?.fauxBold ? '700' : resolveFontWeight(fontName, '400');
  const fontStylePrefix = style?.fauxItalic ? 'italic ' : '';
  const fontString = `${fontStylePrefix}${fontWeight} ${fontSize}px ${fontFamily}`;
  const scratch = createLayerCanvas(10, 10);
  const mctx = scratch?.getContext?.('2d');
  const lines: TextLineMetrics[] = rawLines.map(line => {
    let inkLeft: number | null = null;
    let inkRight: number | null = null;
    let ascent = fontSize * 1.05;
    let descent = fontSize * 0.35;
    if (mctx && typeof mctx.measureText === 'function') {
      try {
        mctx.font = fontString;
        mctx.textAlign = align;
        const m = mctx.measureText(line);
        if (m && typeof m.width === 'number' && m.width > 0 && m.width !== line.length * 10) {
          if (typeof m.actualBoundingBoxLeft === 'number' && typeof m.actualBoundingBoxRight === 'number') {
            inkLeft = -m.actualBoundingBoxLeft;
            inkRight = m.actualBoundingBoxRight;
          } else {
            inkLeft = align === 'left' ? 0 : align === 'right' ? -m.width : -m.width / 2;
            inkRight = inkLeft + m.width;
          }
          if (typeof m.actualBoundingBoxAscent === 'number' && m.actualBoundingBoxAscent > 0) {
            ascent = m.actualBoundingBoxAscent;
          }
          if (typeof m.actualBoundingBoxDescent === 'number' && m.actualBoundingBoxDescent >= 0) {
            descent = m.actualBoundingBoxDescent;
          }
        }
      } catch {
        // medição indisponível: estimador abaixo
      }
    }
    if (inkLeft === null || inkRight === null) {
      const w = estimateZulliaWidth(line, fontSize);
      inkLeft = align === 'left' ? 0 : align === 'right' ? -w : -w / 2;
      inkRight = inkLeft + w;
    }
    return { left: inkLeft, right: inkRight, ascent, descent };
  });
  const leading =
    style?.autoLeading === false && typeof style.leading === 'number' && style.leading > 0
      ? style.leading
      : fontSize * 1.1;
  return computeTransformedTextBitmapBounds({
    transform: transform as [number, number, number, number, number, number],
    hScale,
    vScale,
    lines,
    leading,
    pad: 2,
  });
}

/**
 * Limites REAIS da tinta de uma camada de texto (F-01, correção
 * pós-homologação 2026-12-10): renderiza a camada num clone, SEM recorte
 * da página (renderTextLayerToBitmap sem docWidth/docHeight), e mede a
 * caixa dos pixels com alfa > 32 no bitmap resultante — a mesma régua
 * dos testes de pixels. Substitui a estimativa por métricas de fonte,
 * que acusava excesso onde só havia a margem interna do bitmap (falso
 * positivo do Red Bull 250 na homologação v1: estimativa −71px contra
 * tinta real a partir de 46px). Sombra e traço NÃO são assados no bitmap
 * da camada (quem os aplica é o composite/Photoshop), logo a medição é
 * da tinta principal do glifo, sem os efeitos. Camada vazia ou totalmente
 * transparente devolve null (sem tinta, sem aviso). Sem canvas disponível
 * para medir, cai para a estimativa por métricas
 * (measureTextLayerGlyphBounds).
 */
export function measureTextLayerInkBounds(
  layer: Layer
): { left: number; top: number; right: number; bottom: number } | null {
  if (!layer.text) return null;
  const text = layer.text.text ?? '';
  if (!text.trim()) return null;
  try {
    const probe: Layer = { ...layer };
    delete (probe as unknown as Record<string, unknown>).canvas;
    delete (probe as unknown as Record<string, unknown>).imageData;
    renderTextLayerToBitmap(probe, text);
    const canvas = (probe as unknown as Record<string, unknown>).canvas as
      | { width: number; height: number; getContext?: (kind: string) => unknown }
      | undefined;
    if (!canvas || typeof canvas.getContext !== 'function') {
      return measureTextLayerGlyphBounds(layer);
    }
    const ctx = canvas.getContext('2d') as
      | { getImageData?: (x: number, y: number, w: number, h: number) => { data: ArrayLike<number> } }
      | null;
    if (!ctx || typeof ctx.getImageData !== 'function') {
      return measureTextLayerGlyphBounds(layer);
    }
    const width = canvas.width | 0;
    const height = canvas.height | 0;
    if (!(width > 0 && height > 0)) return null;
    const data = ctx.getImageData(0, 0, width, height).data;
    const ALPHA_MIN = 32;
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < height; y++) {
      const rowStart = y * width * 4 + 3; // canal alfa do primeiro pixel da linha
      for (let x = 0; x < width; x++) {
        if (data[rowStart + x * 4] > ALPHA_MIN) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) return null;
    const originLeft = probe.left ?? 0;
    const originTop = probe.top ?? 0;
    return {
      left: originLeft + minX,
      top: originTop + minY,
      right: originLeft + maxX + 1,
      bottom: originTop + maxY + 1,
    };
  } catch {
    return measureTextLayerGlyphBounds(layer);
  }
}

/**
 * Rede de segurança da exportação (Etapa 5 da correção 2026-12-09): mede
 * o AABB final das camadas de preço e devolve avisos estruturados para
 * qualquer glifo que ultrapasse a página. NUNCA bloqueia a exportação e
 * NUNCA move conteúdo — transformações manuais são intencionais; o aviso
 * só torna o eventual corte visível para o usuário. Desde a correção
 * F-01 (2026-12-10) a medição é a TINTA REAL da camada
 * (measureTextLayerInkBounds), não a caixa estimada do bitmap.
 */
export function collectOffPagePriceWarnings(
  psd: Psd,
  candidates: Array<{ layer: Layer | null | undefined; label: string }>
): string[] {
  const warnings: string[] = [];
  const pageW = typeof psd.width === 'number' ? psd.width : 0;
  const pageH = typeof psd.height === 'number' ? psd.height : 0;
  if (!(pageW > 0 && pageH > 0)) return warnings;
  const seen = new Set<Layer>();
  for (const { layer, label } of candidates) {
    if (!layer || layer.hidden || seen.has(layer)) continue;
    seen.add(layer);
    const box = measureTextLayerInkBounds(layer);
    if (!box) continue;
    const overflowLeft = Math.max(0, -box.left);
    const overflowTop = Math.max(0, -box.top);
    const overflowRight = Math.max(0, box.right - pageW);
    const overflowBottom = Math.max(0, box.bottom - pageH);
    if (overflowLeft > 2 || overflowTop > 2 || overflowRight > 2 || overflowBottom > 2) {
      warnings.push(
        `Camada de preço "${layer.name ?? label}" (${label}) ultrapassa a página ${pageW}×${pageH}: ` +
          `glifo em ${box.left},${box.top}→${box.right},${box.bottom} ` +
          `(excesso: esquerda ${overflowLeft}px, topo ${overflowTop}px, direita ${overflowRight}px, base ${overflowBottom}px).`
      );
    }
  }
  return warnings;
}

export type DerivedPsdPayload = {
  sourcePsdPath?: string | null;
  sourcePsdBuffer?: ArrayBuffer;
  outputPsdPath: string;
  allowSamePath?: boolean;
  category?: string;
  title: string;
  complement?: string;
  packaging?: string;
  whole: string;
  fraction: string;
  validityText?: string;
  hasBoxPrice?: boolean;
  boxQuantity?: number;
  boxUnitLabel?: string;
  boxWhole?: string;
  boxFraction?: string;
  boxPackageType?: 'caixa' | 'fardo';
  boxPackageLabel?: string;
  unitBadgeMode?: 'auto' | 'un' | 'text';
  productImage?: { dataUrl: string; fileName?: string };
  posterModel?: PosterTemplateModel;
  /**
   * Comando explícito do usuário ("Expandir preços" no documento): força
   * a expansão horizontal dos conjuntos de preço mesmo sem edição de
   * dados. Sem ele, a regra só atua quando o preço do payload difere do
   * texto original gravado no artwork (ver computePriceGroupExpansion).
   */
  forcePriceExpansion?: boolean;
  /**
   * Versão do bloco de metadados XMP a gravar (correção 2026-12-11,
   * Ponto 3). Ausente = versão corrente (v2, com o registro da
   * expansão). `1` = cópia compatível: bloco v1 sem o registro de
   * expansão, para as builds 128/129 abrirem o arquivo COM restauração
   * de geometria. Usado pelo comando "Exportar cópia compatível (v1)",
   * que grava sempre num arquivo separado — nunca sobre o PSD v2.
   */
  metadataVersion?: 1 | 2;
  layerAdjustments?: Record<string, PsdLayerAdjustmentSpec>;
  /**
   * Bounds das partes no artwork (.skcartaz) por layerId — geometria de
   * referência dos layouts de grupo caixa/destaque (ver
   * extractArtworkPartBounds). Quando ausente, a exportação cai para os
   * bounds correntes do PSD (comportamento legado).
   */
  artworkBounds?: Record<string, ArtworkPartBounds>;
  /** Transforms originais (TySh) das partes no artwork, por layerId. */
  artworkTransforms?: Record<string, [number, number, number, number, number, number]>;
  /**
   * Textos ORIGINAIS das partes no artwork, por layerId — o fit do
   * inteiro pareia o transform original com ESTE texto, não com o texto
   * gravado no PSD-fonte (que pode ser de uma exportação anterior).
   */
  artworkOriginalTexts?: Record<string, string>;
  roles: {
    categoryLayerId?: string;
    titleLayerId?: string;
    complementLayerId?: string;
    packagingLayerId?: string;
    wholeLayerId?: string;
    fractionLayerId?: string;
    decimalLayerId?: string;
    fractionRuleLayerId?: string;
    validityLayerId?: string;
    boxDividerLayerId?: string;
    boxLabelLayerId?: string;
    boxQtyLayerId?: string;
    boxWholeLayerId?: string;
    boxFractionLayerId?: string;
    boxFractionRuleLayerId?: string;
    boxDecimalLayerId?: string;
  };
};

function toSkaleeStoredAdjustment(
  spec: PsdLayerAdjustmentSpec | undefined
): SkaleeStoredAdjustment | null {
  if (!spec) return null;
  return {
    dx: spec.dx,
    dy: spec.dy,
    scale: spec.scale,
    ...(typeof spec.scaleX === 'number' ? { scaleX: spec.scaleX } : {}),
    ...(typeof spec.scaleY === 'number' ? { scaleY: spec.scaleY } : {}),
    ...(typeof spec.rotation === 'number' ? { rotation: spec.rotation } : {}),
    ...(spec.customText !== undefined ? { customText: spec.customText } : {}),
    ...(spec.customColor !== undefined ? { customColor: spec.customColor } : {}),
    ...(spec.hidden ? { hidden: true } : {}),
  };
}

/**
 * Expansão horizontal dos conjuntos de preço (regra aprovada em
 * 2026-12-11) — lado da exportação. O PLANO (fator por conjunto) é
 * calculado da geometria ORIGINAL do artwork (payload), com a mesma
 * função pura e as mesmas entradas da prévia
 * (priceLayout.computePriceGroupExpansion); a APLICAÇÃO acontece no fim
 * da exportação, sobre as camadas já renderizadas, e o fator aplicado é
 * gravado nos metadados XMP v2. Como a reimportação restaura a geometria
 * original (F-02), o plano recalculado é o mesmo — o fator nunca se
 * multiplica entre ciclos.
 */

export type ExpansionLayerSnapshotEntry = {
  id: string;
  name: string;
  text?: string;
  box: { left: number; top: number; right: number; bottom: number };
  visible: boolean;
  hasChildren: boolean;
};

/**
 * Fotografia das camadas do PSD-fonte ANTES de qualquer mutação, com ids
 * no esquema do importador ("0", "1.2", ...) e visibilidade efetiva
 * (grupo oculto oculta os filhos). É a fonte dos obstáculos do plano de
 * expansão na exportação — o equivalente ao artwork.layers da prévia.
 */
export function snapshotPsdLayersForExpansion(psd: Psd): ExpansionLayerSnapshotEntry[] {
  const entries: ExpansionLayerSnapshotEntry[] = [];
  const walk = (nodes: Layer[] | undefined, prefix: string, parentVisible: boolean) => {
    if (!nodes) return;
    nodes.forEach((node, index) => {
      const id = prefix ? `${prefix}.${index}` : String(index);
      const visible = parentVisible && !node.hidden;
      entries.push({
        id,
        name: node.name ?? '',
        text: node.text?.text,
        box: {
          left: node.left ?? 0,
          top: node.top ?? 0,
          right: node.right ?? 0,
          bottom: node.bottom ?? 0,
        },
        visible,
        hasChildren: Array.isArray(node.children) && node.children.length > 0,
      });
      if (node.children) walk(node.children, id, visible);
    });
  };
  walk(psd.children, '', true);
  return entries;
}

/** Ajuste manual EFETIVO num spec (mesma noção da prévia). */
export function specHasEffectiveAdjustment(spec: PsdLayerAdjustmentSpec | undefined): boolean {
  if (!spec) return false;
  const sx = (spec.scale ?? 1) * (spec.scaleX ?? 1);
  const sy = (spec.scale ?? 1) * (spec.scaleY ?? 1);
  return (
    (spec.dx ?? 0) !== 0 ||
    (spec.dy ?? 0) !== 0 ||
    (spec.rotation ?? 0) !== 0 ||
    sx !== 1 ||
    sy !== 1
  );
}

function mapBoxThroughGroupLayout(
  box: { left: number; top: number; right: number; bottom: number },
  layout: GroupPriceLayout
): { left: number; top: number; right: number; bottom: number } {
  return {
    left: layout.centerX + (box.left - layout.centerX) * layout.scale,
    top: layout.effectiveCenterY + (box.top - layout.origCenterY) * layout.scale,
    right: layout.centerX + (box.right - layout.centerX) * layout.scale,
    bottom: layout.effectiveCenterY + (box.bottom - layout.origCenterY) * layout.scale,
  };
}

/**
 * Aplica o fator de expansão às camadas FINAIS de um conjunto: bounds e
 * matriz TySh expandem na horizontal em torno do pivô do plano, os nós do
 * vetor (traço) acompanham, e o bitmap de cada camada de texto é
 * re-renderizado a partir da matriz final — o cálculo de bounds do bitmap
 * (textBitmapBounds) enxerga a matriz inteira, então as proteções
 * anti-corte continuam valendo sobre a geometria expandida. Altura,
 * posição vertical e dy da sombra não mudam.
 */
export function applyPriceExpansionToLayers(
  layers: Array<Layer | null | undefined>,
  expansion: PriceGroupExpansion,
  canvasW: number,
  canvasH: number
): void {
  if (!expansion || expansion.factor <= 1) return;
  const { factor, pivotX } = expansion;
  for (const layer of layers) {
    if (!layer || layer.hidden) continue;
    if (
      typeof layer.left === 'number' &&
      typeof layer.right === 'number' &&
      typeof layer.top === 'number' &&
      typeof layer.bottom === 'number'
    ) {
      const expanded = expandBoxAroundPivotX(
        { left: layer.left, top: layer.top, right: layer.right, bottom: layer.bottom },
        factor,
        pivotX
      );
      layer.left = Math.round(expanded.left);
      layer.right = Math.round(expanded.right);
    }
    if (layer.text?.transform && layer.text.transform.length === 6) {
      layer.text.transform = expandTransformAroundPivotX(layer.text.transform, factor, pivotX);
    }
    if (layer.vectorMask?.paths) {
      for (const path of layer.vectorMask.paths) {
        if (path.knots) {
          for (const knot of path.knots) {
            if (Array.isArray(knot.points)) {
              for (let i = 0; i < knot.points.length; i += 2) {
                knot.points[i] = pivotX + (knot.points[i] - pivotX) * factor;
              }
            }
          }
        }
      }
      updateBoundsFromVectorMask(layer);
    }
    if (layer.text?.text) {
      renderTextLayerToBitmap(layer, layer.text.text, canvasW, canvasH);
    }
  }
}

/**
 * Geometria ORIGINAL (pré-layout) das partes, para os metadados de
 * procedência gravados no PSD exportado (F-02, 2026-12-10). Fontes, em
 * ordem de precedência: bounds/transforms do artwork no payload/job;
 * origBounds/origTransform dos specs de ajuste. Partes REAIS viram
 * `originals` (conferidas contra a geometria final na reimportação);
 * partes VIRTUAIS da caixa viram `virtualParts` (a faixa é gerada a cada
 * exportação — o que se preserva é o ajuste manual de cada papel).
 */
export function collectSkaleeOriginals(input: {
  artworkBounds?: Record<string, ArtworkPartBounds>;
  artworkTransforms?: Record<string, [number, number, number, number, number, number]>;
  artworkOriginalTexts?: Record<string, string>;
  layerAdjustments?: Record<string, PsdLayerAdjustmentSpec>;
  rolesByLayerId: Map<string, string>;
}): { originals: SkaleeOriginalEntry[]; virtualParts: SkaleeVirtualPart[] } {
  const byLayerId = new Map<string, SkaleeOriginalEntry>();
  const ensure = (layerId: string): SkaleeOriginalEntry => {
    let entry = byLayerId.get(layerId);
    if (!entry) {
      entry = {
        layerId,
        role: input.rolesByLayerId.get(layerId) ?? 'part',
        bounds: { left: 0, top: 0, right: 0, bottom: 0 },
        transform: null,
        adjustment: null,
      };
      byLayerId.set(layerId, entry);
    }
    return entry;
  };
  for (const [layerId, bounds] of Object.entries(input.artworkBounds ?? {})) {
    if (isVirtualLayerId(layerId)) continue;
    ensure(layerId).bounds = { ...bounds };
  }
  for (const [layerId, transform] of Object.entries(input.artworkTransforms ?? {})) {
    if (isVirtualLayerId(layerId)) continue;
    if (Array.isArray(transform) && transform.length === 6) {
      ensure(layerId).transform = [...transform] as [number, number, number, number, number, number];
    }
  }
  for (const [layerId, spec] of Object.entries(input.layerAdjustments ?? {})) {
    if (isVirtualLayerId(layerId) && !isVirtualBoxLayerId(layerId)) continue;
    const entry = ensure(layerId);
    if (spec.origBounds) entry.bounds = { ...spec.origBounds };
    if (spec.origTransform && spec.origTransform.length === 6) {
      entry.transform = [...spec.origTransform] as [number, number, number, number, number, number];
    }
    entry.adjustment = toSkaleeStoredAdjustment(spec);
  }
  for (const [layerId, text] of Object.entries(input.artworkOriginalTexts ?? {})) {
    // Partes virtuais da caixa também guardam o texto original: é ele que
    // permite ao editor reconstruir a faixa (e o layout de grupo da prévia)
    // quando o PSD exportado é reimportado.
    if (isVirtualLayerId(layerId) && !isVirtualBoxLayerId(layerId)) continue;
    if (typeof text === 'string' && text.length > 0 && byLayerId.has(layerId)) {
      byLayerId.get(layerId)!.originalText = text;
    }
  }
  const valid = [...byLayerId.values()].filter(
    entry => entry.bounds.right > entry.bounds.left && entry.bounds.bottom > entry.bounds.top
  );
  const virtualRoleById = new Map(
    Object.entries(VIRTUAL_BOX_LAYER_IDS).map(([role, id]) => [id as string, role])
  );
  return {
    originals: valid.filter(entry => !isVirtualBoxLayerId(entry.layerId)),
    virtualParts: valid
      .filter(entry => isVirtualBoxLayerId(entry.layerId))
      .map(entry => ({
        layerId: entry.layerId,
        role: virtualRoleById.get(entry.layerId) ?? entry.role,
        bounds: entry.bounds,
        adjustment: entry.adjustment,
        ...(entry.originalText ? { text: entry.originalText } : {}),
      })),
  };
}

function rolesMapFromDerivedPayload(
  roles: DerivedPsdPayload['roles']
): Map<string, string> {
  const map = new Map<string, string>();
  for (const [key, layerId] of Object.entries(roles)) {
    if (typeof layerId === 'string' && layerId) {
      map.set(layerId, key.replace(/LayerId$/, ''));
    }
  }
  return map;
}

export async function exportDerivedPsdDirect(
  payload: DerivedPsdPayload,
  io: ScantechDirectExportIo = defaultDirectExportIo
): Promise<{
  ok: boolean;
  error?: string;
  outputPsdPath: string;
  bytes?: Uint8Array;
  warnings?: string[];
  /** Expansão horizontal aplicada por conjunto (null no modelo Vencimento). */
  expansion?: {
    main: { factor: number; pivotX: number };
    box: { factor: number; pivotX: number };
  } | null;
}> {
  if (!payload.sourcePsdBuffer && (!payload.sourcePsdPath || !payload.sourcePsdPath.trim())) {
    return { ok: false, error: 'Arquivo PSD de referência não informado.', outputPsdPath: payload.outputPsdPath };
  }
  if (!payload.outputPsdPath || !payload.outputPsdPath.trim()) {
    return { ok: false, error: 'Caminho de saída do PSD não informado.', outputPsdPath: payload.outputPsdPath };
  }
  const normSrc = (payload.sourcePsdPath || '').replace(/\\/g, '/').toLowerCase();
  const normDst = payload.outputPsdPath.replace(/\\/g, '/').toLowerCase();
  if (normSrc && normSrc === normDst && !payload.allowSamePath) {
    return { ok: false, error: 'Bloqueado por segurança: o arquivo de saída não pode sobrescrever o PSD de referência original.', outputPsdPath: payload.outputPsdPath };
  }

  // Guarda F-03 (homologação v3, 2026-12-10): os campos de caixa só têm
  // significado com hasBoxPrice=true. Se um chamador enviar boxWhole/
  // boxFraction/boxQuantity com a caixa desligada, o motor os ignora por
  // completo — antes, a mera presença de boxWhole/boxFraction ligava a
  // geometria de caixa e aplicava a escala de grupo 0,64 sobre o preço
  // unitário, encolhendo fração/vírgula/embalagem ×0,64 a cada ciclo de
  // reimportação. A normalização acontece aqui, na entrada, para valer
  // para TODOS os pontos que consomem esses campos (exportação direta e
  // em lote passam por esta função). Com hasBoxPrice=true o payload segue
  // intacto. O objeto do chamador não é mutado.
  if (!payload.hasBoxPrice && (payload.boxWhole || payload.boxFraction || payload.boxQuantity != null)) {
    payload = { ...payload, boxWhole: undefined, boxFraction: undefined, boxQuantity: undefined };
  }

  ensureCanvasInitialized();

  let rawBuffer: ArrayBuffer;
  if (payload.sourcePsdBuffer) {
    rawBuffer = payload.sourcePsdBuffer;
  } else {
    try {
      rawBuffer = await io.readSourcePsd(payload.sourcePsdPath!);
    } catch (e) {
      return { ok: false, error: `Falha ao ler o PSD de referência: ${e instanceof Error ? e.message : String(e)}`, outputPsdPath: payload.outputPsdPath };
    }
  }

  let psd: Psd;
  try {
    psd = readPsd(rawBuffer, { useImageData: true, throwForMissingFeatures: false });
  } catch (e) {
    return { ok: false, error: `Falha ao interpretar o PSD: ${e instanceof Error ? e.message : String(e)}`, outputPsdPath: payload.outputPsdPath };
  }

  let updatedAnyText = false;
  let resolvedWholeLayer: Layer | null = null;
  let resolvedFractionLayer: Layer | null = null;
  const appliedAdjustmentLayerIds = new Set<string>();
  const layerAdjustments = payload.layerAdjustments ?? {};
  const artworkCtx = buildArtworkContextFromPsd(psd, payload.roles);

  // Expansão horizontal dos conjuntos de preço (regra 2026-12-11):
  // fotografia das camadas ANTES de qualquer mutação (fonte dos
  // obstáculos) e plano calculado da geometria ORIGINAL do artwork —
  // as mesmas entradas e a mesma função pura da prévia
  // (computeArtworkExpansionPlan), para o fator ser idêntico nos dois
  // lados. A aplicação acontece no fim da exportação, sobre as camadas
  // finais, e o fator é gravado nos metadados XMP v2.
  const expansionSnapshot = snapshotPsdLayersForExpansion(psd);
  const buildDerivedExpansionPlan = (): PriceExpansionPlan | null => {
    if (payload.posterModel === 'vencimento') return null;
    const canvasW = psd.width;
    const canvasH = psd.height;
    const roles = payload.roles;
    const forced = payload.forcePriceExpansion === true;
    const snapshotById = new Map(expansionSnapshot.map(entry => [entry.id, entry]));
    const hasNativeBoxText = expansionSnapshot.some(
      entry => entry.visible && /caixa\s+com|fardo\s+com/i.test(entry.text ?? entry.name)
    );
    const resolveArt = (id?: string) => {
      const layer = id ? resolveLayerByPath(psd, id) : null;
      return { layer, bounds: artworkBoundsFor(id, layer) };
    };
    const groupArtBounds = [
      roles.wholeLayerId,
      roles.fractionLayerId,
      roles.decimalLayerId,
      roles.fractionRuleLayerId,
      roles.packagingLayerId,
    ]
      .map(id => resolveArt(id).bounds)
      .filter((b): b is ArtworkPartBounds => b !== null);
    // Layout de grupo (destaque / caixa virtual) sobre os bounds do
    // artwork — espelho de getPartLayoutTransform da prévia.
    let layout: GroupPriceLayout | null = null;
    if (groupArtBounds.length > 0) {
      if (payload.posterModel === 'destaque') {
        const topBounds = [roles.categoryLayerId, roles.titleLayerId, roles.complementLayerId]
          .map(id => resolveArt(id).bounds)
          .filter((b): b is ArtworkPartBounds => b !== null);
        let shiftedTextsBottom: number | null = null;
        if (topBounds.length > 0) {
          const topMinY = Math.min(...topBounds.map(b => b.top));
          const topMaxY = Math.max(...topBounds.map(b => b.bottom));
          const targetTopY = Math.round(canvasH * 0.065);
          const topShiftY = topMinY > targetTopY ? targetTopY - topMinY : 0;
          shiftedTextsBottom = topMaxY + topShiftY;
        }
        const caixaActive = Boolean(payload.hasBoxPrice && !hasNativeBoxText);
        layout = computeDestaqueGroupLayout({
          canvasW,
          canvasH,
          priceMinX: Math.min(...groupArtBounds.map(b => b.left)),
          priceMaxX: Math.max(...groupArtBounds.map(b => b.right)),
          priceMinY: Math.min(...groupArtBounds.map(b => b.top)),
          priceMaxY: Math.max(...groupArtBounds.map(b => b.bottom)),
          availTop:
            shiftedTextsBottom !== null
              ? shiftedTextsBottom + Math.round(canvasH * 0.032)
              : Math.round(canvasH * 0.12),
          availBottom: caixaActive
            ? Math.round(canvasH * 0.821) - Math.round(canvasH * 0.022)
            : Math.round(canvasH * 0.945),
          caixaActive,
        });
      } else if (payload.hasBoxPrice && !hasNativeBoxText) {
        const wholeArt = resolveArt(roles.wholeLayerId).bounds;
        const fracArt = resolveArt(roles.fractionLayerId).bounds;
        const titleArt = resolveArt(roles.titleLayerId).bounds;
        const compArt = resolveArt(roles.complementLayerId).bounds;
        const groupArgs = {
          canvasW,
          canvasH,
          priceTop: wholeArt
            ? Math.min(wholeArt.top, fracArt?.top ?? wholeArt.top)
            : canvasH * 0.5,
          priceBottom: wholeArt
            ? Math.max(wholeArt.bottom, fracArt?.bottom ?? wholeArt.bottom)
            : canvasH * 0.8,
          obstacleBottom: Math.max(compArt?.bottom ?? 0, titleArt?.bottom ?? 0),
        };
        // Scantech com caixa: variante G2 (priceLayout), como na prévia.
        layout =
          payload.posterModel === 'scantech'
            ? computeScantechCaixaGroupLayout(groupArgs)
            : computeCaixaGroupLayout(groupArgs);
      }
    }
    const partInput = (
      role: string,
      id: string | undefined,
      applyLayout: boolean
    ): PriceExpansionPartInput | null => {
      if (!id) return null;
      const { layer, bounds } = resolveArt(id);
      if (!bounds) return null;
      const spec = layerAdjustments[id];
      return {
        role,
        box: applyLayout && layout ? mapBoxThroughGroupLayout(bounds, layout) : bounds,
        distortion:
          role === 'whole' || role === 'fraction' || role === 'boxWhole' || role === 'boxFraction'
            ? transformDistortion(payload.artworkTransforms?.[id] ?? layer?.text?.transform)
            : null,
        hasManualAdjustment: specHasEffectiveAdjustment(spec),
        visible: !spec?.hidden && (snapshotById.get(id)?.visible ?? true),
      };
    };
    const mainInputs = (
      [
        ['whole', roles.wholeLayerId],
        ['fraction', roles.fractionLayerId],
        ['decimal', roles.decimalLayerId],
        ['fractionRule', roles.fractionRuleLayerId],
        ['packaging', roles.packagingLayerId],
      ] as Array<[string, string | undefined]>
    )
      .map(([role, id]) => partInput(role, id, true))
      .filter((input): input is PriceExpansionPartInput => input !== null);

    const hasNativeBoxStructure = Boolean(
      roles.boxWholeLayerId && resolveLayerByPath(psd, roles.boxWholeLayerId)
    );
    let boxInputs: PriceExpansionPartInput[] = [];
    let boxDataChanged = false;
    // Mobiliário da faixa VIRTUAL (rótulo/quantidade/divisória): não é
    // camada do PSD-fonte, mas ocupa a coluna esquerda da faixa — entra
    // como obstáculo explícito do plano (na faixa nativa ele é camada
    // real e chega pela fotografia, fora de memberIds).
    const boxFurnitureObstacles: PriceExpansionObstacle[] = [];
    if (hasNativeBoxStructure) {
      boxInputs = (
        [
          ['boxWhole', roles.boxWholeLayerId],
          ['boxFraction', roles.boxFractionLayerId],
          ['boxFractionRule', roles.boxFractionRuleLayerId],
          ['boxDecimal', roles.boxDecimalLayerId],
        ] as Array<[string, string | undefined]>
      )
        .map(([role, id]) => partInput(role, id, false))
        .filter((input): input is PriceExpansionPartInput => input !== null);
    } else if (payload.hasBoxPrice || payload.boxWhole) {
      const virtualStubs: ImportedPricePart[] = (
        Object.entries(VIRTUAL_BOX_LAYER_IDS) as Array<[string, string]>
      )
        .map(([role, layerId]) => {
          const spec = layerAdjustments[layerId];
          if (!spec) return null;
          const stub: ImportedPricePart = {
            role: role as ImportedPricePart['role'],
            layerId,
            bounds: spec.origBounds ?? { left: 0, top: 0, right: 0, bottom: 0 },
            color: '#000000',
            ...(specHasEffectiveAdjustment(spec) || spec.hidden
              ? {
                  adjustments: {
                    ...(spec.dx ? { dx: spec.dx } : {}),
                    ...(spec.dy ? { dy: spec.dy } : {}),
                    ...(spec.scale !== 1 ? { scale: spec.scale } : {}),
                    ...(typeof spec.scaleX === 'number' ? { scaleX: spec.scaleX } : {}),
                    ...(typeof spec.scaleY === 'number' ? { scaleY: spec.scaleY } : {}),
                    ...(typeof spec.rotation === 'number' && spec.rotation !== 0
                      ? { rotation: spec.rotation }
                      : {}),
                  },
                }
              : {}),
            ...(spec.hidden ? { hidden: true } : {}),
          };
          return stub;
        })
        .filter((stub): stub is ImportedPricePart => stub !== null);
      const dynamicParts = buildDynamicBoxParts(
        { ...artworkCtx, posterModel: payload.posterModel, boxParts: virtualStubs },
        {
          hasBoxPrice: true,
          boxPrice: `${payload.boxWhole ?? '0'},${payload.boxFraction ?? '00'}`,
          boxQuantity: payload.boxQuantity ?? 12,
          boxUnitLabel: payload.boxUnitLabel ?? 'UND.',
          boxPackageType: payload.boxPackageType ?? 'caixa',
          boxPackageLabel: payload.boxPackageLabel,
        },
        resolveBoxMeasureContext()
      );
      boxInputs = dynamicParts
        .filter(part => isBoxPriceGroupRole(part.role))
        .map(part => ({
          role: part.role,
          box: part.bounds,
          distortion: null,
          hasManualAdjustment: partHasEffectiveAdjustment(part),
          visible: !part.hidden,
        }));
      for (const part of dynamicParts) {
        if (
          (part.role === 'boxLabel' || part.role === 'boxQuantity' || part.role === 'boxDivider') &&
          !part.hidden
        ) {
          boxFurnitureObstacles.push({ ...part.bounds, visible: true });
        }
      }
      // Faixa virtual: a geometria nasce dos dados atuais — gatilho de
      // dados sempre verdadeiro quando a faixa está ativa (como na prévia).
      boxDataChanged = true;
    }

    const digits = (value?: string | null) => (value ?? '').replace(/\D/g, '');
    const originalTextFor = (id?: string): string | undefined =>
      (id ? payload.artworkOriginalTexts?.[id] : undefined) ??
      (id ? snapshotById.get(id)?.text : undefined);
    const mainDataChanged =
      digits(payload.whole) !== digits(originalTextFor(roles.wholeLayerId)) ||
      digits(payload.fraction) !== digits(originalTextFor(roles.fractionLayerId));
    if (hasNativeBoxStructure) {
      boxDataChanged =
        digits(payload.boxWhole) !== digits(originalTextFor(roles.boxWholeLayerId)) ||
        digits(payload.boxFraction) !== digits(originalTextFor(roles.boxFractionLayerId));
    }
    const mainTriggered = forced || mainDataChanged;
    const boxTriggered = boxInputs.length > 0 && (forced || boxDataChanged);

    const memberIds = new Set(
      [
        roles.wholeLayerId,
        roles.fractionLayerId,
        roles.decimalLayerId,
        roles.fractionRuleLayerId,
        roles.packagingLayerId,
        roles.validityLayerId,
        roles.boxWholeLayerId,
        roles.boxFractionLayerId,
        roles.boxFractionRuleLayerId,
        roles.boxDecimalLayerId,
      ].filter((id): id is string => Boolean(id))
    );
    const obstacles: PriceExpansionObstacle[] = [
      ...expansionSnapshot
        .filter(
          entry =>
            entry.visible &&
            !entry.hasChildren &&
            !memberIds.has(entry.id) &&
            entry.box.right > entry.box.left &&
            entry.box.bottom > entry.box.top
        )
        .map(entry => ({ ...entry.box, visible: true })),
      ...boxFurnitureObstacles,
    ];

    const finalize = (expansion: PriceGroupExpansion, triggered: boolean): PriceGroupExpansion =>
      triggered
        ? expansion
        : { ...expansion, factor: 1, occupancyAfter: expansion.occupancyBefore };
    return {
      main: finalize(
        computePriceGroupExpansion({ canvasW, parts: mainInputs, obstacles }),
        mainTriggered
      ),
      box: finalize(
        computePriceGroupExpansion({ canvasW, parts: boxInputs, obstacles }),
        boxTriggered
      ),
      mainTriggered,
      boxTriggered,
    };
  };
  // Referências das camadas injetadas da faixa virtual, por id virtual —
  // preenchido na seção de caixa para a aplicação da expansão no fim.
  const injectedBoxLayersByVirtualId = new Map<string, Layer>();

  const applySavedAdjustmentIfAny = (
    layer: Layer | null,
    layerId?: string,
    isAutoAdjustedWhole = false,
    multilineShiftY = 0,
    // Transform de referência já com o ajuste automático (fit) aplicado: o
    // ajuste manual do editor deve multiplicar esse transform, não o original
    // — sem isso o re-base descartaria o hScale do fit e a exportação sairia
    // maior que a prévia.
    rebaseOrigTransform?: [number, number, number, number, number, number]
  ) => {
    if (!layer || !layerId) return false;
    const spec = layerAdjustments[layerId];
    if (!spec) return false;
    appliedAdjustmentLayerIds.add(layerId);
    const baseOrigTransform = rebaseOrigTransform ?? spec.origTransform;
    const effectiveSpec: PsdLayerAdjustmentSpec =
      multilineShiftY !== 0 && Array.isArray(baseOrigTransform) && baseOrigTransform.length === 6
        ? {
            ...spec,
            origTransform: [
              baseOrigTransform[0],
              baseOrigTransform[1],
              baseOrigTransform[2],
              baseOrigTransform[3],
              baseOrigTransform[4],
              baseOrigTransform[5] + multilineShiftY,
            ],
          }
        : rebaseOrigTransform
          ? { ...spec, origTransform: rebaseOrigTransform }
          : spec;
    // A camada de validade fica fora da reposição: a harmonização com o
    // modelo Vencimento (harmonizeValidityLayerWithVencimento) pode ter
    // acabado de normalizar o transform dela, e o rodapé de vencimento
    // não muda de comportamento nesta correção.
    return applyPartAdjustmentToPsdLayer(
      layer,
      effectiveSpec,
      isAutoAdjustedWhole,
      layerId !== payload.roles.validityLayerId
    );
  };

  // Espelho da trava de segurança da prévia (computeSafePriceFontSize):
  // quando o bloco de preço começa antes do título/complemento terminar, a
  // prévia encolhe o fontSize pelo mesmo fator — aqui o fator vai na matriz
  // transform (o tamanho efetivo no Photoshop é fontSize × transform;
  // aplicar nos dois seria escala²). Sem isso, a prévia mostrava o preço
  // menor que o PSD exportado. O obstáculo superior usa a MESMA varredura
  // da prévia (priceLayout.computeUpperObstacleBottom): todas as camadas
  // acima do preço contam — inclusive a barrinha/underline sob o título dos
  // PSDs de loja, que termina colada no topo do preço. Antes esta função só
  // olhava título/complemento e, num PSD como o da Amstel 269ml (2,79), a
  // prévia encolhia o inteiro por 0,79 e a exportação não encolhia nada.
  // Geometria do ARTWORK para os layouts de grupo (caixa/destaque) e para
  // a trava de segurança: bounds salvos no .skcartaz por papel —
  // payload.artworkBounds primeiro, depois o origBounds do spec de
  // ajuste — com fallback para os bounds correntes da camada quando o
  // payload não traz a geometria (payloads legados). Os bounds pós-render
  // do PSD NÃO são fonte estável: mudam a cada salvamento e quebravam o
  // espelho prévia×PSD (correção 2026-12-09).
  const artworkBoundsFor = (
    roleId: string | undefined,
    layer: Layer | null
  ): ArtworkPartBounds | null => {
    if (roleId) {
      const fromPayload = payload.artworkBounds?.[roleId];
      if (fromPayload) return fromPayload;
      const specBounds = layerAdjustments[roleId]?.origBounds;
      if (specBounds) return specBounds;
    }
    if (
      layer &&
      typeof layer.left === 'number' &&
      typeof layer.right === 'number' &&
      typeof layer.top === 'number' &&
      typeof layer.bottom === 'number' &&
      layer.right > layer.left &&
      layer.bottom > layer.top
    ) {
      return { left: layer.left, top: layer.top, right: layer.right, bottom: layer.bottom };
    }
    return null;
  };

  // Variante ESTRITA (sem fallback para os bounds correntes): usada pela
  // trava de segurança, cuja referência na prévia são os bounds ORIGINAIS
  // das partes no artwork. Com os bounds correntes, o fator era calculado
  // sobre a geometria já ajustada/renderizada — no destaque sintético, o
  // scale manual de 1,1× do inteiro baixava o topo de 815 para 771 e a
  // exportação encolhia o preço por 0,9876 enquanto a prévia não encolhia
  // nada (correção 2026-12-09, P10b).
  const artworkBoundsStrict = (roleId?: string): ArtworkPartBounds | null => {
    if (!roleId) return null;
    return payload.artworkBounds?.[roleId] ?? layerAdjustments[roleId]?.origBounds ?? null;
  };

  let safeObstacleCache: { priceBlockTop: number; obstacleBottom: number } | null = null;
  const getSafePriceObstacle = (layer: Layer): { priceBlockTop: number; obstacleBottom: number } => {
    if (safeObstacleCache) return safeObstacleCache;
    const titleLayer = payload.roles.titleLayerId
      ? resolveLayerByPath(psd, payload.roles.titleLayerId)
      : null;
    const compLayer = payload.roles.complementLayerId
      ? resolveLayerByPath(psd, payload.roles.complementLayerId)
      : null;
    const titleArt = artworkBoundsStrict(payload.roles.titleLayerId);
    const compArt = artworkBoundsStrict(payload.roles.complementLayerId);

    // Topo do bloco de preço (inteiro/centavos), igual ao da prévia: os
    // bounds ORIGINAIS das partes no artwork, quando o payload os traz —
    // os bounds correntes das camadas já podem estar ajustados/renderizados.
    const strictTops = [
      artworkBoundsStrict(payload.roles.wholeLayerId)?.top,
      artworkBoundsStrict(payload.roles.fractionLayerId)?.top,
    ].filter((v): v is number => typeof v === 'number');
    const priceBlockTop =
      strictTops.length > 0
        ? Math.min(...strictTops)
        : (() => {
            const priceTops = [resolvedWholeLayer, resolvedFractionLayer, layer]
              .map(l => (l && typeof l.top === 'number' ? l.top : null))
              .filter((v): v is number => v !== null);
            return priceTops.length > 0 ? Math.min(...priceTops) : 0;
          })();

    // Camadas do próprio preço não são obstáculo (mesma exclusão da prévia:
    // priceParts + embalagem).
    const excludedLayers = new Set<Layer>();
    for (const roleId of [
      payload.roles.wholeLayerId,
      payload.roles.fractionLayerId,
      payload.roles.decimalLayerId,
      payload.roles.fractionRuleLayerId,
      payload.roles.packagingLayerId,
    ]) {
      const excluded = roleId ? resolveLayerByPath(psd, roleId) : null;
      if (excluded) excludedLayers.add(excluded);
    }
    if (resolvedWholeLayer) excludedLayers.add(resolvedWholeLayer);
    if (resolvedFractionLayer) excludedLayers.add(resolvedFractionLayer);
    excludedLayers.add(layer);
    // Título/complemento contam pelos bounds do ARTWORK (termos próprios
    // abaixo); quando eles existem, as camadas saem da varredura genérica
    // para os bounds crus do PSD (caixa de bitmap assada de salvamentos
    // anteriores) não contarem em dobro nem acima da prévia.
    if (titleArt && titleLayer) excludedLayers.add(titleLayer);
    if (compArt && compLayer) excludedLayers.add(compLayer);

    // Coleta partilhada com o lote (collectObstacleScanLayers): visibilidade
    // efetiva propagada dos grupos, igual à prévia.
    const obstacleScanLayers = collectObstacleScanLayers(psd, excludedLayers);

    // Título/complemento entram com a condição própria da prévia
    // (só contam se começam acima da faixa de preço), medidos nos bounds
    // do artwork quando disponíveis.
    const titleBottom = titleArt
      ? titleArt.top < priceBlockTop - 10
        ? titleArt.bottom
        : 0
      : titleLayer &&
          typeof titleLayer.bottom === 'number' &&
          typeof titleLayer.top === 'number' &&
          titleLayer.top < priceBlockTop - 10
        ? titleLayer.bottom
        : 0;
    const compBottom = compArt
      ? compArt.top < priceBlockTop - 10
        ? compArt.bottom
        : 0
      : compLayer &&
          typeof compLayer.bottom === 'number' &&
          typeof compLayer.top === 'number' &&
          compLayer.top < priceBlockTop - 10
        ? compLayer.bottom
        : 0;
    const obstacleBottom = Math.max(
      computeUpperObstacleBottom(obstacleScanLayers, priceBlockTop, psd.height),
      titleBottom,
      compBottom
    );
    // Cacheado: a chamada seguinte (centavos) acontece depois que o inteiro
    // já foi renderizado em bitmap, o que expande os bounds dele e mudaria
    // priceBlockTop/varredura — a prévia usa um único obstáculo pro bloco.
    safeObstacleCache = { priceBlockTop, obstacleBottom };
    return safeObstacleCache;
  };

  // Fator da trava de uma camada, sem aplicar: o do INTEIRO precisa ser
  // conhecido ANTES do fit de largura (computeAdjustedWholeTransform),
  // para a ordem das operações ser a da prévia — trava primeiro, fit
  // sobre o texto já reduzido. Aplicar o fator continua sendo papel de
  // applySafePriceFactorIfAny, na matriz, ao final do ajuste.
  const getSafePriceFactor = (layer: Layer | null): number => {
    if (!layer) return 1;
    const { obstacleBottom } = getSafePriceObstacle(layer);
    // Bounds da camada na trava = bounds ORIGINAIS da parte no artwork
    // (prévia: computeSafePriceFontSize sobre part.bounds), nunca os
    // bounds correntes — que a esta altura já carregam ajuste manual,
    // fit e/ou bitmap renderizado.
    const strict =
      layer === resolvedWholeLayer
        ? artworkBoundsStrict(payload.roles.wholeLayerId)
        : layer === resolvedFractionLayer
          ? artworkBoundsStrict(payload.roles.fractionLayerId)
          : null;
    return computeSafePriceFactor({
      boundsTop: strict ? strict.top : typeof layer.top === 'number' ? layer.top : 0,
      boundsBottom: strict ? strict.bottom : typeof layer.bottom === 'number' ? layer.bottom : 0,
      obstacleBottom,
    });
  };

  const applySafePriceFactorIfAny = (layer: Layer | null): void => {
    if (!layer?.text?.transform || layer.text.transform.length !== 6) return;
    const factor = getSafePriceFactor(layer);
    if (factor < 1) {
      const t = layer.text.transform;
      t[0] *= factor;
      t[1] *= factor;
      t[2] *= factor;
      t[3] *= factor;
    }
  };

  // Plano de expansão calculado com as camadas ainda pristinas (o
  // fallback de artworkBoundsFor lê os bounds correntes); a aplicação é
  // no fim da exportação, sobre as camadas finais.
  const expansionPlan = buildDerivedExpansionPlan();

  if (payload.roles.wholeLayerId) {
    resolvedWholeLayer = resolveLayerByPath(psd, payload.roles.wholeLayerId);
    if (resolvedWholeLayer && resolvedWholeLayer.text) {
      const fractionLayer = payload.roles.fractionLayerId
        ? resolveLayerByPath(psd, payload.roles.fractionLayerId)
        : null;
      resolvedFractionLayer = fractionLayer;
      const decimalLayer = payload.roles.decimalLayerId
        ? resolveLayerByPath(psd, payload.roles.decimalLayerId)
        : null;
      const fractionRuleLayer = payload.roles.fractionRuleLayerId
        ? resolveLayerByPath(psd, payload.roles.fractionRuleLayerId)
        : null;
      // Fit calculado da geometria do ARTWORK (transform/bounds originais),
      // nunca do estado assado do PSD-fonte: é o que torna salvar/exportar
      // idempotente (correção 2026-12-09, Etapa 1).
      const wholeIdForFit = payload.roles.wholeLayerId;
      const wholeSpecForFit = wholeIdForFit ? layerAdjustments[wholeIdForFit] : undefined;
      const wholeBaseTransform =
        (wholeIdForFit ? payload.artworkTransforms?.[wholeIdForFit] : undefined) ??
        wholeSpecForFit?.origTransform;
      const wholeArtBounds =
        (wholeIdForFit ? payload.artworkBounds?.[wholeIdForFit] : undefined) ??
        wholeSpecForFit?.origBounds;
      const obstacleOrigTransform = (roleId?: string) =>
        (roleId ? payload.artworkTransforms?.[roleId] : undefined) ??
        (roleId ? layerAdjustments[roleId]?.origTransform : undefined);
      const adj = computeAdjustedWholeTransform(
        resolvedWholeLayer,
        payload.whole,
        fractionLayer,
        psd.width,
        [decimalLayer, fractionRuleLayer],
        getSafePriceFactor(resolvedWholeLayer),
        // Texto pareado com a geometria original (artwork), quando o
        // payload o traz — nunca o texto assado do PSD-fonte.
        wholeIdForFit ? payload.artworkOriginalTexts?.[wholeIdForFit] : undefined,
        wholeBaseTransform
          ? {
              baseTransform: wholeBaseTransform,
              wholeLeft: wholeArtBounds?.left,
              wholeRight: wholeArtBounds?.right,
              obstacleTransforms: [
                obstacleOrigTransform(payload.roles.fractionLayerId),
                obstacleOrigTransform(payload.roles.decimalLayerId),
                obstacleOrigTransform(payload.roles.fractionRuleLayerId),
              ],
            }
          : null
      );
      if (adj) {
        // adj.transform já aplica adj.horizontalScale em [a, bm]; NÃO duplicar em style.horizontalScale (evita hScale²)!
        resolvedWholeLayer.text.transform = adj.transform;
        if (resolvedWholeLayer.text.style) {
          resolvedWholeLayer.text.style.horizontalScale = 1;
        }
        if (Array.isArray(resolvedWholeLayer.text.styleRuns)) {
          for (const run of resolvedWholeLayer.text.styleRuns) {
            if (run.style) run.style.horizontalScale = 1;
          }
        }
      }
      resolvedWholeLayer.text.text = payload.whole.trim();
      syncTextLayerStyleRuns(resolvedWholeLayer, resolvedWholeLayer.text.text);
      // O ajuste manual é aplicado sobre o transform já ajustado (fit): sem
      // o re-base, ele descartaria o hScale e a exportação sairia maior que
      // a prévia quando o usuário aumenta o tamanho no editor.
      applySavedAdjustmentIfAny(
        resolvedWholeLayer,
        payload.roles.wholeLayerId,
        Boolean(adj),
        0,
        adj ? [...adj.transform] : undefined
      );
      applySafePriceFactorIfAny(resolvedWholeLayer);
      renderTextLayerToBitmap(resolvedWholeLayer, payload.whole, psd.width, psd.height);
      updatedAnyText = true;
    }
  }

  if (payload.roles.fractionLayerId) {
    const fractionLayer = resolveLayerByPath(psd, payload.roles.fractionLayerId);
    resolvedFractionLayer = fractionLayer;
    if (fractionLayer && fractionLayer.text) {
      fractionLayer.text.text = payload.fraction.trim();
      // Rebase da fração (correção 2026-12-11, Ponto 2 — causa raiz da
      // deriva de ~4px do P46): restabelece o transform de trabalho a
      // partir da geometria ORIGINAL, com a MESMA fonte e prioridade do
      // inteiro (payload.artworkTransforms → spec.origTransform), ANTES
      // do ajuste salvo e da trava vertical. Sem isto, a trava
      // (applySafePriceFactorIfAny) multiplicava o fator sobre o
      // transform PRESERVADO do PSD-fonte — que, a partir da segunda
      // exportação, já continha o fator anterior — e a fração encolhia
      // ×fator a cada ciclo (medido na Sukita: a ×0,99610/ciclo, topo da
      // tinta +2px/ciclo, sem estabilizar). O inteiro nunca sofreu
      // porque o transform dele é recomposto do original a cada
      // exportação. Com spec de ajuste, applySavedAdjustmentIfAny faz o
      // seu próprio rebase a partir de spec.origTransform (comportamento
      // inalterado); sem spec, é este rebase que quebra a acumulação.
      // Os originais gravados nos metadados nunca foram envenenados
      // pela deriva — a correção é auto-curativa: um PSD já derivado
      // volta ao tamanho correto na primeira exportação após a correção.
      // Sem fonte de geometria original (payload legado), o transform
      // corrente é mantido — comportamento de hoje.
      const fractionOrigTransform =
        payload.artworkTransforms?.[payload.roles.fractionLayerId] ??
        layerAdjustments[payload.roles.fractionLayerId]?.origTransform;
      if (
        fractionOrigTransform &&
        fractionOrigTransform.length === 6 &&
        fractionLayer.text.transform &&
        fractionLayer.text.transform.length === 6
      ) {
        fractionLayer.text.transform = [...fractionOrigTransform] as [
          number, number, number, number, number, number,
        ];
      }
      applySavedAdjustmentIfAny(fractionLayer, payload.roles.fractionLayerId);
      applySafePriceFactorIfAny(fractionLayer);
      renderTextLayerToBitmap(fractionLayer, payload.fraction, psd.width, psd.height);
      updatedAnyText = true;
    }
  }

  if (payload.category && payload.roles.categoryLayerId) {
    const catLayer = resolveLayerByPath(psd, payload.roles.categoryLayerId);
    if (catLayer && catLayer.text) {
      const layoutRes = applyTemplateTextLayoutToPsdLayer(
        psd,
        catLayer,
        'category',
        payload.roles.categoryLayerId,
        payload.category,
        artworkCtx,
        layerAdjustments[payload.roles.categoryLayerId]?.origBounds
      );
      applySavedAdjustmentIfAny(catLayer, payload.roles.categoryLayerId, false, layoutRes.multilineShiftY);
      renderTextLayerToBitmap(catLayer, catLayer.text.text, psd.width, psd.height, layoutRes.previousTextLength);
      updatedAnyText = true;
    }
  }

  if (payload.title && payload.roles.titleLayerId) {
    const titleLayer = resolveLayerByPath(psd, payload.roles.titleLayerId);
    if (titleLayer && titleLayer.text) {
      const layoutRes = applyTemplateTextLayoutToPsdLayer(
        psd,
        titleLayer,
        'title',
        payload.roles.titleLayerId,
        payload.title,
        artworkCtx,
        layerAdjustments[payload.roles.titleLayerId]?.origBounds
      );
      applySavedAdjustmentIfAny(titleLayer, payload.roles.titleLayerId, false, layoutRes.multilineShiftY);
      renderTextLayerToBitmap(titleLayer, titleLayer.text.text, psd.width, psd.height, layoutRes.previousTextLength);
      updatedAnyText = true;
    }
  }

  if (payload.complement && payload.roles.complementLayerId) {
    const compLayer = resolveLayerByPath(psd, payload.roles.complementLayerId);
    if (compLayer && compLayer.text) {
      const layoutRes = applyTemplateTextLayoutToPsdLayer(
        psd,
        compLayer,
        'complement',
        payload.roles.complementLayerId,
        payload.complement,
        artworkCtx,
        layerAdjustments[payload.roles.complementLayerId]?.origBounds
      );
      applySavedAdjustmentIfAny(compLayer, payload.roles.complementLayerId, false, layoutRes.multilineShiftY);
      renderTextLayerToBitmap(compLayer, compLayer.text.text, psd.width, psd.height, layoutRes.previousTextLength);
      updatedAnyText = true;
    }
  }

  if (payload.packaging && payload.roles.packagingLayerId) {
    const packLayer = resolveLayerByPath(psd, payload.roles.packagingLayerId);
    if (packLayer && packLayer.text) {
      const layoutRes = applyTemplateTextLayoutToPsdLayer(
        psd,
        packLayer,
        'packaging',
        payload.roles.packagingLayerId,
        payload.packaging,
        artworkCtx,
        layerAdjustments[payload.roles.packagingLayerId]?.origBounds
      );
      applySavedAdjustmentIfAny(packLayer, payload.roles.packagingLayerId, false, layoutRes.multilineShiftY);
      renderTextLayerToBitmap(packLayer, packLayer.text.text, psd.width, psd.height, layoutRes.previousTextLength);
      updatedAnyText = true;
    }
  }

  // Rodapé de vencimento no lugar do "OFERTA VÁLIDA ATÉ" solto (decisão do
  // Lucas, 2026-12-09): detectado ANTES da troca de texto abaixo. Com o
  // rodapé ativo, a camada solta não é atualizada — é ocultada e o rodapé
  // entra ao final (applyOfertaValidityFooterToPsd), igual à prévia e ao
  // lote. O modelo Vencimento fica fora: lá o rodapé é nativo do template.
  // O modelo Scantech também fica fora: ele mantém sua linha solta nativa
  // (a conversão nunca se aplica ao Scantech, como no piloto de 2026-12-18)
  // e a data gravada na arte-fonte nunca é usada como dado do cartaz.
  const ofertaFooterDate =
    payload.posterModel === 'vencimento' || payload.posterModel === 'scantech'
      ? null
      : resolveOfertaValidityFooterDateInPsd(psd, {
          validityText: payload.validityText,
          validityLayerId: payload.roles.validityLayerId,
        });

  // Scantech em PSD personalizado sem camada de validade (correção
  // 2026-12-22): se nenhuma camada existente receber a linha abaixo, ela
  // fica pendente e entra como camada NOVA ao final da exportação
  // (applyScantechValidityLineToPsd) — sem isto a validade do documento
  // sumia no PSD exportado, igual sumia na prévia.
  let scantechValidityLinePending: string | null = null;

  if (payload.validityText && !ofertaFooterDate) {
    let valLayer = resolveLayerByPath(psd, payload.roles.validityLayerId);
    if (!valLayer || !valLayer.text) {
      valLayer = findFirstTextLayerMatching(
        psd,
        /(oferta\s+v[aá]lida|v[aá]lid[ao]\s+at[eé]|v[aá]lid[ao]\s+de\b|promo[cç][aã]o|vencimento|\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b)/i
      );
    }
    if (payload.posterModel === 'scantech' && !(valLayer && valLayer.text)) {
      const composed = composeScantechValidityLine(payload.validityText);
      if (composed) scantechValidityLinePending = composed;
    }
    if (valLayer && valLayer.text) {
      // Modelo Scantech: grava a linha composta "OFERTA VÁLIDA ATÉ <data>"
      // (o documento guarda só a data; paridade com a prévia, que compõe
      // via composeScantechValidityLine no drawPart). Demais modelos:
      // texto do documento como digitado, comportamento de sempre.
      valLayer.text.text =
        payload.posterModel === 'scantech'
          ? composeScantechValidityLine(payload.validityText)
          : payload.validityText.trim();
      const updatedFooterSiblings = harmonizeValidityLayerWithVencimento(psd, valLayer);
      applySavedAdjustmentIfAny(valLayer, payload.roles.validityLayerId);
      renderTextLayerToBitmap(valLayer, valLayer.text.text, psd.width, psd.height);
      for (const sib of updatedFooterSiblings) {
        if (sib.text?.text) {
          renderTextLayerToBitmap(sib, sib.text.text, psd.width, psd.height);
        }
      }
      updatedAnyText = true;
    }
  }

  const deferredNativeBoxLayerIds = new Set<string>();
  if (payload.hasBoxPrice || payload.boxWhole) {
    for (const id of [
      payload.roles.boxDividerLayerId,
      payload.roles.boxLabelLayerId,
      payload.roles.boxQtyLayerId,
      payload.roles.boxWholeLayerId,
      payload.roles.boxFractionLayerId,
      payload.roles.boxFractionRuleLayerId,
      payload.roles.boxDecimalLayerId,
    ]) {
      if (id) deferredNativeBoxLayerIds.add(id);
    }
  }

  // Aplica quaisquer ajustes manuais de posição/tamanho/texto/cor/visibilidade restantes
  // (ex.: vírgula, traço dos centavos, divisórias, selos, textos extras de vencimento, etc.).
  for (const [layerId, spec] of Object.entries(layerAdjustments)) {
    if (appliedAdjustmentLayerIds.has(layerId)) continue;
    if (isVirtualLayerId(layerId) || deferredNativeBoxLayerIds.has(layerId)) continue;
    const layer = resolveLayerByPath(psd, layerId);
    if (!layer) continue;
    const changed = applyPartAdjustmentToPsdLayer(layer, spec, false, true);
    if (changed) {
      if (layer.text) {
        renderTextLayerToBitmap(layer, layer.text.text || '', psd.width, psd.height);
      }
      updatedAnyText = true;
    }
  }

function removeBoxLayersRecursively(container: { children?: Layer[] }, names: Set<string>): void {
  if (!container?.children) return;
  container.children = container.children.filter(l => {
    const cleanName = (l.name || '').trim();
    return !names.has(cleanName) && !names.has(l.name || '');
  });
  for (const child of container.children) {
    if (child.children) {
      removeBoxLayersRecursively(child, names);
    }
  }
}

function resolveRgbFillColorFromLayer(
  layer: Layer | null | undefined,
  fallback: { r: number; g: number; b: number } = { r: 199, g: 70, b: 36 }
): { r: number; g: number; b: number } {
  const fc = layer?.text?.style?.fillColor ?? layer?.text?.styleRuns?.[0]?.style?.fillColor;
  if (fc && typeof fc === 'object') {
    if ('r' in fc && 'g' in fc && 'b' in fc) {
      const r = Math.max(0, Math.min(255, Math.round(Number((fc as any).r) || 0)));
      const g = Math.max(0, Math.min(255, Math.round(Number((fc as any).g) || 0)));
      const b = Math.max(0, Math.min(255, Math.round(Number((fc as any).b) || 0)));
      if (r + g + b > 30) return { r, g, b };
    } else if ('fr' in fc && 'fg' in fc && 'fb' in fc) {
      const r = Math.max(0, Math.min(255, Math.round((Number((fc as any).fr) || 0) * 255)));
      const g = Math.max(0, Math.min(255, Math.round((Number((fc as any).fg) || 0) * 255)));
      const b = Math.max(0, Math.min(255, Math.round((Number((fc as any).fb) || 0) * 255)));
      if (r + g + b > 30) return { r, g, b };
    }
  }
  return { ...fallback };
}


function scaleAndCenterPriceLayer(
  layer: Layer,
  canvasW: number,
  canvasH: number,
  origCenterY = canvasH * 0.65,
  targetCenterY = canvasH * 0.63,
  scale = 0.64,
  maxBottom?: number
): void {
  const centerX = canvasW / 2;

  let clampShiftY = 0;
  if (typeof layer.top === 'number' && typeof layer.bottom === 'number') {
    const h = (layer.bottom - layer.top) * scale;
    let midY = targetCenterY + ((layer.top + layer.bottom) / 2 - origCenterY) * scale;
    const currentBottom = Math.round(midY + h / 2);
    if (typeof maxBottom === 'number' && currentBottom > maxBottom) {
      clampShiftY = -(currentBottom - maxBottom);
      midY += clampShiftY;
    }
    layer.top = Math.round(midY - h / 2);
    layer.bottom = Math.round(midY + h / 2);
  }
  if (typeof layer.left === 'number' && typeof layer.right === 'number') {
    const w = (layer.right - layer.left) * scale;
    const midX = centerX + ((layer.left + layer.right) / 2 - centerX) * scale;
    layer.left = Math.round(midX - w / 2);
    layer.right = Math.round(midX + w / 2);
  }

  if (layer.text?.transform && layer.text.transform.length === 6) {
    const t = layer.text.transform;
    const a = t[0] * scale;
    const b = t[1] * scale;
    const c = t[2] * scale;
    const d = t[3] * scale;
    const tx = centerX + (t[4] - centerX) * scale;
    let ty = targetCenterY + (t[5] - origCenterY) * scale + clampShiftY;
    if (typeof maxBottom === 'number' && ty > maxBottom) {
      ty = maxBottom;
    }
    layer.text.transform = [a, b, c, d, tx, ty];
  } else {
    // Somente quando NÃO existe matriz transform aplicamos a escala em fontSize (evita redução dupla scale²!)
    if (layer.text?.style?.fontSize) {
      layer.text.style.fontSize = Math.round(layer.text.style.fontSize * scale);
    }
    if (layer.text?.styleRuns) {
      for (const run of layer.text.styleRuns) {
        if (run.style?.fontSize) {
          run.style.fontSize = Math.round(run.style.fontSize * scale);
        }
      }
    }
  }

  if (layer.vectorMask?.paths) {
    for (const path of layer.vectorMask.paths) {
      if (path.knots) {
        for (const knot of path.knots) {
          if (Array.isArray(knot.points)) {
            for (let i = 0; i < knot.points.length; i += 2) {
              const realX = knot.points[i];
              const realY = knot.points[i + 1];
              knot.points[i] = centerX + (realX - centerX) * scale;
              knot.points[i + 1] = targetCenterY + (realY - origCenterY) * scale + clampShiftY;
            }
          }
        }
      }
    }
    updateBoundsFromVectorMask(layer);
  }
}



  // Modo Destaque: oculta cabeçalhos/fundos estáticos para economizar tinta (fundo branco limpo),
  // sobe os textos do produto para o topo e amplia o bloco de preço no espaço liberado.
  if (payload.posterModel === 'destaque') {
    const canvasW = psd.width;
    const canvasH = psd.height;

    const catLayer = resolveLayerByPath(psd, payload.roles.categoryLayerId);
    const titleLayer = resolveLayerByPath(psd, payload.roles.titleLayerId);
    const compLayer = resolveLayerByPath(psd, payload.roles.complementLayerId);
    const wholeLayer = resolvedWholeLayer || resolveLayerByPath(psd, payload.roles.wholeLayerId);
    const fracLayer = resolvedFractionLayer || resolveLayerByPath(psd, payload.roles.fractionLayerId);
    const packLayer = resolveLayerByPath(psd, payload.roles.packagingLayerId);
    const ruleLayer =
      resolveLayerByPath(psd, payload.roles.fractionRuleLayerId) ||
      psd.children?.find(l => l.name === 'Rectangle 3') ||
      null;
    const commaLayer =
      resolveLayerByPath(psd, payload.roles.decimalLayerId) ||
      findFirstTextLayerMatching(psd, /^,\s*(?:c[oó]pia)?$/i);

    const keepLayers = new Set<Layer>();
    for (const l of [catLayer, titleLayer, compLayer, wholeLayer, fracLayer, packLayer, ruleLayer, commaLayer]) {
      if (l) keepLayers.add(l);
    }

    const hideNonDestaqueLayers = (container: { children?: Layer[] }) => {
      if (!container.children) return;
      for (const child of container.children) {
        if (keepLayers.has(child)) continue;
        if (child.children && child.children.length > 0) {
          hideNonDestaqueLayers(child);
          const hasKeptDescendant = child.children.some(c => !c.hidden);
          if (!hasKeptDescendant) child.hidden = true;
        } else {
          child.hidden = true;
        }
      }
    };
    hideNonDestaqueLayers(psd);

    const topLayers = [catLayer, titleLayer, compLayer].filter((l): l is Layer => Boolean(l));
    const targetTopY = Math.round(canvasH * 0.065);
    // Deslocamento dos textos do topo calculado dos bounds do ARTWORK
    // (mesma entrada da prévia), não dos bounds pós-render do PSD.
    const topArtBounds = [
      artworkBoundsFor(payload.roles.categoryLayerId, catLayer),
      artworkBoundsFor(payload.roles.titleLayerId, titleLayer),
      artworkBoundsFor(payload.roles.complementLayerId, compLayer),
    ].filter((b): b is ArtworkPartBounds => b !== null);
    let topShiftY = 0;
    let shiftedTextsBottom: number | null = null;
    if (topArtBounds.length > 0) {
      const topMinY = Math.min(...topArtBounds.map(b => b.top));
      const topMaxY = Math.max(...topArtBounds.map(b => b.bottom));
      topShiftY = topMinY > targetTopY ? targetTopY - topMinY : 0;
      shiftedTextsBottom = topMaxY + topShiftY;
    } else {
      const topYs = topLayers
        .map(l => (typeof l.top === 'number' ? l.top : l.text?.transform?.[5]))
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
      const minTopY = topYs.length > 0 ? Math.min(...topYs) : Math.round(canvasH * 0.28);
      topShiftY = minTopY > targetTopY ? targetTopY - minTopY : 0;
    }

    if (topShiftY !== 0) {
      // O deslocamento é função da geometria ORIGINAL do artwork (F-02):
      // a camada é primeiro recomposta nos bounds/transform originais e só
      // então deslocada. Sem a recomposição, reexportar um PSD de destaque
      // já exportado — cujas camadas já estão deslocadas — aplicava o
      // deslocamento de novo a cada ciclo (título/categoria/complemento
      // subiam sem parar na cadeia de reimportação; homologação v2,
      // CADEIA-PSD).
      const topLayerEntries: Array<{ layer: Layer | null; roleId: string | undefined }> = [
        { layer: catLayer, roleId: payload.roles.categoryLayerId },
        { layer: titleLayer, roleId: payload.roles.titleLayerId },
        { layer: compLayer, roleId: payload.roles.complementLayerId },
      ];
      for (const { layer: l, roleId } of topLayerEntries) {
        if (!l) continue;
        const origTransform = roleId ? payload.artworkTransforms?.[roleId] : undefined;
        const origBounds = roleId ? artworkBoundsStrict(roleId) : null;
        if (origTransform && l.text) {
          l.text.transform = [...origTransform] as [number, number, number, number, number, number];
        }
        if (origBounds) {
          l.left = origBounds.left;
          l.right = origBounds.right;
          l.top = origBounds.top;
          l.bottom = origBounds.bottom;
        }
        if (typeof l.top === 'number') l.top = Math.round(l.top + topShiftY);
        if (typeof l.bottom === 'number') l.bottom = Math.round(l.bottom + topShiftY);
        if (l.text?.transform) {
          l.text.transform[5] += topShiftY;
        }
        if (l.text?.text) {
          renderTextLayerToBitmap(l, l.text.text, canvasW, canvasH);
        }
      }
    }

    // No preço unitário (sem Caixa Fechada), amplia e centraliza o preço no espaço livre abaixo dos textos.
    // Layout de grupo ÚNICO (priceLayout.computeDestaqueGroupLayout) a
    // partir dos bounds do artwork — a mesma fórmula e as mesmas entradas
    // da prévia; antes a exportação recalculava dos bounds pós-render com
    // piso de escala 0,75 (prévia: 0,72) e o inteiro saía 430–810px acima
    // da prévia, com pixels fora da página (diagnóstico 2026-12-09).
    if (!payload.hasBoxPrice && !payload.boxWhole && !payload.boxFraction) {
      const priceGroup = [wholeLayer, fracLayer, packLayer, ruleLayer, commaLayer].filter(
        (l): l is Layer => Boolean(l)
      );
      const groupBounds = [
        artworkBoundsFor(payload.roles.wholeLayerId, wholeLayer),
        artworkBoundsFor(payload.roles.fractionLayerId, fracLayer),
        artworkBoundsFor(payload.roles.decimalLayerId, commaLayer),
        artworkBoundsFor(payload.roles.fractionRuleLayerId, ruleLayer),
        artworkBoundsFor(payload.roles.packagingLayerId, packLayer),
      ].filter((b): b is ArtworkPartBounds => b !== null);

      if (groupBounds.length > 0 && priceGroup.length > 0) {
        const availBottom = Math.round(canvasH * 0.945);
        const layout = computeDestaqueGroupLayout({
          canvasW,
          canvasH,
          priceMinX: Math.min(...groupBounds.map(b => b.left)),
          priceMaxX: Math.max(...groupBounds.map(b => b.right)),
          priceMinY: Math.min(...groupBounds.map(b => b.top)),
          priceMaxY: Math.max(...groupBounds.map(b => b.bottom)),
          availTop:
            shiftedTextsBottom !== null
              ? shiftedTextsBottom + Math.round(canvasH * 0.032)
              : Math.round(canvasH * 0.12),
          availBottom,
          caixaActive: false,
        });

        for (const l of priceGroup) {
          scaleAndCenterPriceLayer(l, canvasW, canvasH, layout.origCenterY, layout.effectiveCenterY, layout.scale, availBottom);
          if (l.text?.text) {
            renderTextLayerToBitmap(l, l.text.text, canvasW, canvasH);
          }
        }
      }
    }

    updatedAnyText = true;
  }

  // Atualização dos campos de Caixa Fechada / Atacado
  if (payload.hasBoxPrice || payload.boxWhole || payload.boxFraction) {
    const mainWholeId = payload.roles.wholeLayerId;
    const mainFractionId = payload.roles.fractionLayerId;

    // Estrutura de caixa NATIVA só existe quando o papel do inteiro da
    // caixa resolve para uma camada real do PSD. A busca por texto
    // ("CAIXA COM") foi removida da detecção: ela enxergava a faixa que a
    // PRÓPRIA exportação injetou no salvamento anterior e desviava a
    // reexportação para o caminho nativo, que reaplicava os ajustes
    // virtuais sobre os clones já assados (a faixa encolhia a cada
    // salvamento — diagnóstico 2026-12-09). Cartaz de caixa virtual cai
    // sempre no caminho injetado, que remove a faixa anterior e a recria
    // da geometria do artwork.
    const hasNativeBoxStructure = Boolean(
      payload.roles.boxWholeLayerId && resolveLayerByPath(psd, payload.roles.boxWholeLayerId)
    );

    const boxDivider = psd.children?.find(l => /rectangle\s*2\s*c[oó]pia/i.test(l.name || ''));
    const boxLabel = findFirstTextLayerMatching(psd, /caixa\s+com|fardo\s+com/i);
    const boxCutoffY = boxDivider?.top ?? boxLabel?.top ?? (psd.height * 0.70);

    let bWholeLayer: Layer | null = null;
    let bFracLayer: Layer | null = null;

    if (hasNativeBoxStructure) {
      bWholeLayer = resolveLayerByPath(psd, payload.roles.boxWholeLayerId);
      bFracLayer = resolveLayerByPath(psd, payload.roles.boxFractionLayerId);

      const boxAreaNumericLayers: Layer[] = [];
      const collectBoxNumeric = (container: { children?: Layer[] }) => {
        if (!container?.children) return;
        for (const child of container.children) {
          if (!child.hidden && child.text && typeof child.top === 'number' && child.top >= boxCutoffY - 60) {
            if (child !== resolvedWholeLayer && child !== resolvedFractionLayer) {
              const txt = (child.text.text || child.name || '').trim();
              if (/^\d{1,4}$/.test(txt)) {
                boxAreaNumericLayers.push(child);
              }
            }
          }
          if (child.children) collectBoxNumeric(child);
        }
      };
      collectBoxNumeric(psd);

      boxAreaNumericLayers.sort((a, b) => (a.left ?? 0) - (b.left ?? 0));

      if (!bWholeLayer && boxAreaNumericLayers.length > 0) {
        bWholeLayer = boxAreaNumericLayers[0];
      }
      if (!bFracLayer && boxAreaNumericLayers.length > 1) {
        bFracLayer = boxAreaNumericLayers.slice(1).find(l => /^\d{2}$/.test((l.text?.text || l.name || '').trim())) ?? boxAreaNumericLayers[1];
      }
    }

    if (!hasNativeBoxStructure && (payload.hasBoxPrice || payload.boxWhole)) {
      // Injeta cirurgicamente as camadas do formato de caixa no PSD para o Photoshop CS6
      // Calibrado fielmente a partir do modelo_de_caixa.psd oficial
      const canvasW = psd.width;
      const canvasH = psd.height;

      // 1. Limpa camadas de caixa pré-existentes de exportações anteriores para evitar duplicações
      const BOX_LAYER_NAMES = new Set([
        'Rectangle 2 cópia',
        'Rectangle 3 cópia 2',
        'CAIXA COM ',
        'CAIXA COM',
        'FARDO COM ',
        'FARDO COM',
        '12 UND. ',
        '12 UND.',
        '46',
        '68',
        '32',
        '20',
        '28',
        ',  cópia 3',
        ', cópia 3',
        ',  cópia 1',
        ', cópia 1',
        'UN',
      ]);

      // IMPORTANTE: Captura referências das camadas de preço ANTES de remover camadas para evitar
      // que o deslocamento de índices em psd.children anule a busca por layerId.
      const mainWhole = resolvedWholeLayer || resolveLayerByPath(psd, mainWholeId);
      const mainFrac = resolvedFractionLayer || resolveLayerByPath(psd, mainFractionId);
      removeBoxLayersRecursively(psd, BOX_LAYER_NAMES);

      // 2. Reduz e centraliza a camada de preço unitário (vermelho) no espaço entre o título e a caixa.
      // Layout de grupo ÚNICO (priceLayout) calculado dos bounds do
      // ARTWORK — as mesmas entradas da prévia. Antes a exportação usava
      // os bounds pós-render do inteiro (que mudam a cada salvamento),
      // obstáculo dos bounds assados do título/complemento, altura só do
      // inteiro e margem de −18px na divisória (prévia: vão
      // inteiro+fração e −12px): a base do preço saía +61px no PSD e
      // salvar de novo deslocava tudo outra vez (diagnóstico 2026-12-09).
      const compLayer = resolveLayerByPath(psd, payload.roles.complementLayerId);
      const titleLayer = resolveLayerByPath(psd, payload.roles.titleLayerId);
      const catLayerForBox = resolveLayerByPath(psd, payload.roles.categoryLayerId);
      const wholeArt = artworkBoundsFor(mainWholeId, mainWhole);
      const fracArt = artworkBoundsFor(mainFractionId, mainFrac);
      const titleArt = artworkBoundsFor(payload.roles.titleLayerId, titleLayer);
      const compArt = artworkBoundsFor(payload.roles.complementLayerId, compLayer);
      const isDestaqueBox = payload.posterModel === 'destaque';
      // Divisória: modelos comuns 0,821H; Scantech = G2 (faixa empilhada
      // acima da validade), via boxDividerYForPosterModel.
      const boxDividerY = boxDividerYForPosterModel(payload.posterModel, canvasH);
      let groupLayout: GroupPriceLayout;
      if (isDestaqueBox) {
        const groupBounds = [
          wholeArt,
          fracArt,
          artworkBoundsFor(payload.roles.decimalLayerId, resolveLayerByPath(psd, payload.roles.decimalLayerId)),
          artworkBoundsFor(payload.roles.fractionRuleLayerId, resolveLayerByPath(psd, payload.roles.fractionRuleLayerId)),
          artworkBoundsFor(payload.roles.packagingLayerId, resolveLayerByPath(psd, payload.roles.packagingLayerId)),
        ].filter((b): b is ArtworkPartBounds => b !== null);
        const topArtBounds = [
          artworkBoundsFor(payload.roles.categoryLayerId, catLayerForBox),
          titleArt,
          compArt,
        ].filter((b): b is ArtworkPartBounds => b !== null);
        let shiftedTextsBottom: number | null = null;
        if (topArtBounds.length > 0) {
          const topMinY = Math.min(...topArtBounds.map(b => b.top));
          const topMaxY = Math.max(...topArtBounds.map(b => b.bottom));
          const targetTopY = Math.round(canvasH * 0.065);
          const topShiftY = topMinY > targetTopY ? targetTopY - topMinY : 0;
          shiftedTextsBottom = topMaxY + topShiftY;
        }
        groupLayout =
          groupBounds.length > 0
            ? computeDestaqueGroupLayout({
                canvasW,
                canvasH,
                priceMinX: Math.min(...groupBounds.map(b => b.left)),
                priceMaxX: Math.max(...groupBounds.map(b => b.right)),
                priceMinY: Math.min(...groupBounds.map(b => b.top)),
                priceMaxY: Math.max(...groupBounds.map(b => b.bottom)),
                availTop:
                  shiftedTextsBottom !== null
                    ? shiftedTextsBottom + Math.round(canvasH * 0.032)
                    : Math.round(canvasH * 0.12),
                availBottom: boxDividerY - Math.round(canvasH * 0.022),
                caixaActive: true,
              })
            : computeCaixaGroupLayout({
                canvasW,
                canvasH,
                priceTop: canvasH * 0.5,
                priceBottom: canvasH * 0.8,
                obstacleBottom: 0,
              });
      } else {
        const groupArgs = {
          canvasW,
          canvasH,
          priceTop: wholeArt
            ? Math.min(wholeArt.top, fracArt?.top ?? wholeArt.top)
            : canvasH * 0.5,
          priceBottom: wholeArt
            ? Math.max(wholeArt.bottom, fracArt?.bottom ?? wholeArt.bottom)
            : canvasH * 0.8,
          obstacleBottom: Math.max(compArt?.bottom ?? 0, titleArt?.bottom ?? 0),
        };
        // Scantech com caixa: variante G2 (priceLayout) — a MESMA
        // fórmula da prévia e do plano de expansão acima.
        groupLayout =
          payload.posterModel === 'scantech'
            ? computeScantechCaixaGroupLayout(groupArgs)
            : computeCaixaGroupLayout(groupArgs);
      }
      const origPriceCenterY = groupLayout.origCenterY;
      const effectiveCenterY = groupLayout.effectiveCenterY;
      const scale = groupLayout.scale;
      const maxBottomLimit = boxDividerY - 12;

      if (mainWhole && mainWhole.text) {
        scaleAndCenterPriceLayer(mainWhole, canvasW, canvasH, origPriceCenterY, effectiveCenterY, scale, maxBottomLimit);
        renderTextLayerToBitmap(mainWhole, mainWhole.text.text, psd.width, psd.height);
      }
      if (mainFrac && mainFrac.text) {
        scaleAndCenterPriceLayer(mainFrac, canvasW, canvasH, origPriceCenterY, effectiveCenterY, scale, maxBottomLimit);
        renderTextLayerToBitmap(mainFrac, mainFrac.text.text, psd.width, psd.height);
      }

      const isUnUnit = /^(?:UN|UND|UND\.)$/i.test(payload.packaging ?? '');
      const hasVolInComplement = Boolean(
        payload.complement && (
          payload.complement.includes('-') ||
          /\b\d+\s*(?:ML|L|KG|G|GR)\b/i.test(payload.complement)
        )
      );
      const hasVolInTitle = Boolean(
        payload.title && /\b\d+\s*(?:ML|L|KG|G|GR)\b/i.test(payload.title)
      );
      const shouldUseUnBadge = (
        payload.unitBadgeMode === 'un' ||
        (payload.unitBadgeMode !== 'text' && (isUnUnit || hasVolInComplement || hasVolInTitle))
      );

      if (payload.roles.packagingLayerId) {
        const packLayer = resolveLayerByPath(psd, payload.roles.packagingLayerId);
        if (packLayer) {
          if (shouldUseUnBadge) {
            packLayer.hidden = true;
          } else {
            scaleAndCenterPriceLayer(packLayer, canvasW, canvasH, origPriceCenterY, effectiveCenterY, scale, maxBottomLimit);
            if (packLayer.text) renderTextLayerToBitmap(packLayer, packLayer.text.text, psd.width, psd.height);
          }
        }
      }
      if (payload.roles.fractionRuleLayerId) {
        const ruleLayer = resolveLayerByPath(psd, payload.roles.fractionRuleLayerId);
        if (ruleLayer) {
          scaleAndCenterPriceLayer(ruleLayer, canvasW, canvasH, origPriceCenterY, effectiveCenterY, scale, maxBottomLimit);
        }
      } else {
        const fallbackRule = psd.children?.find(l => l.name === 'Rectangle 3');
        if (fallbackRule && fallbackRule.name !== 'Rectangle 3 cópia 2') {
          scaleAndCenterPriceLayer(fallbackRule, canvasW, canvasH, origPriceCenterY, effectiveCenterY, scale, maxBottomLimit);
        }
      }
      // Vírgula unitária: resolve pelo PAPEL primeiro — a busca por texto
      // pode casar a vírgula da caixa de uma exportação anterior e o
      // ajuste manual (scaleX) não chegava à camada certa (Etapa 4).
      const commaUnitLayer =
        resolveLayerByPath(psd, payload.roles.decimalLayerId) ||
        findFirstTextLayerMatching(psd, /^,\s*(?:c[oó]pia)?$/i);
      if (commaUnitLayer && commaUnitLayer.text && commaUnitLayer !== mainWhole && commaUnitLayer !== mainFrac) {
        scaleAndCenterPriceLayer(commaUnitLayer, canvasW, canvasH, origPriceCenterY, effectiveCenterY, scale, maxBottomLimit);
        renderTextLayerToBitmap(commaUnitLayer, commaUnitLayer.text.text, psd.width, psd.height);
      }

      // 3. Injeta as 7 camadas oficiais calibradas fielmente a partir do modelo_de_caixa.psd
      const scaleX = canvasW / BOX_TEMPLATE_CANVAS.width;
      const scaleY = canvasH / BOX_TEMPLATE_CANVAS.height;
      const uniformTextScale = Math.min(scaleX, scaleY);
      // Deslocamento inferior de −1,5% REMOVIDO (correção 2026-12-09,
      // Etapa 3): a prévia desenha a faixa exatamente na geometria de
      // buildDynamicBoxParts, sem deslocamento — o shift deixava a faixa
      // exportada ~27px acima da prévia num canvas de 1770px.
      const safeBottomShiftY = 0;

      const bWhole = payload.boxWhole ?? '0';
      const bFrac = payload.boxFraction ?? '00';
      const qtyStr = `${payload.boxQuantity ?? 12} ${(payload.boxUnitLabel ?? 'UND.').toUpperCase()} `;

      // Geometria MEDIDA da faixa — a mesma que a prévia desenha
      // (buildDynamicBoxParts). Os clones do template fixo 886×1240 eram
      // anisotrópicos (sy/sx ≈ 1,395 no inteiro da caixa): o "107" saía
      // com ~269px no PSD contra ~377px da prévia. Os transforms dos
      // clones são reconstruídos sobre esta geometria (Etapa 3).
      const dynamicBoxContext: EditablePartsBoxContext = {
        hasBoxPrice: true,
        boxPrice: `${bWhole},${bFrac}`,
        boxQuantity: payload.boxQuantity ?? 12,
        boxUnitLabel: payload.boxUnitLabel ?? 'UND.',
        boxPackageType: payload.boxPackageType,
        boxPackageLabel: payload.boxPackageLabel,
      };
      const dynamicBoxParts = buildDynamicBoxParts(
        {
          canvas: { width: canvasW, height: canvasH },
          posterModel: payload.posterModel,
          priceParts: [],
          templateParts: [],
          boxParts: [],
          layers: [],
        } as unknown as ImportedArtwork,
        dynamicBoxContext,
        resolveBoxMeasureContext()
      );
      const dynamicPartByVirtualId = new Map<string, (typeof dynamicBoxParts)[number]>();
      for (const part of dynamicBoxParts) {
        dynamicPartByVirtualId.set(part.layerId, part);
      }
      const boxBaselineOffsetByRole: Record<string, number> = {
        boxWhole: 0.08,
        boxFraction: 0.08,
        boxLabel: 0.12,
        boxQuantity: 0.12,
        boxDecimal: 0.16,
      };

      const newBoxLayers: Layer[] = [];
      // Herda a cor EXATA do preço unitário do próprio cartaz (CMYK nativo ou RGB terracota #c84724)
      const mainWholeFill: any = mainWhole?.text?.style?.fillColor ?? mainWhole?.text?.styleRuns?.[0]?.style?.fillColor;
      const boxPriceRgb: any =
        mainWholeFill && typeof mainWholeFill === 'object' && 'c' in mainWholeFill && 'm' in mainWholeFill && 'y' in mainWholeFill && 'k' in mainWholeFill
          ? { ...mainWholeFill }
          : resolveRgbFillColorFromLayer(mainWhole, { r: 199, g: 70, b: 36 });
      const blackRgb = { r: 0, g: 0, b: 0 };

      // Injeta selo oval UN oficial se ativado
      if (shouldUseUnBadge) {
        const unLayerCloned: Layer = {
          name: 'UN',
          top: Math.round(OFFICIAL_UN_LAYER_META.top * scaleY),
          left: Math.round(OFFICIAL_UN_LAYER_META.left * scaleX),
          bottom: Math.round(OFFICIAL_UN_LAYER_META.bottom * scaleY),
          right: Math.round(OFFICIAL_UN_LAYER_META.right * scaleX),
          blendMode: 'normal',
          opacity: 1,
          hidden: false,
        };
        const unW = Math.max(1, (unLayerCloned.right ?? 0) - (unLayerCloned.left ?? 0));
        const unH = Math.max(1, (unLayerCloned.bottom ?? 0) - (unLayerCloned.top ?? 0));
        unLayerCloned.canvas = renderUnBadgeToCanvas(unW, unH);
        newBoxLayers.push(unLayerCloned);
      }
      for (const templateLayer of OFFICIAL_BOX_LAYERS) {
        const cloned: Layer = JSON.parse(JSON.stringify(templateLayer));

        if (typeof cloned.left === 'number') cloned.left = Math.round(cloned.left * scaleX);
        if (typeof cloned.right === 'number') cloned.right = Math.round(cloned.right * scaleX);
        if (typeof cloned.top === 'number') cloned.top = Math.round(cloned.top * scaleY) - safeBottomShiftY;
        if (typeof cloned.bottom === 'number') cloned.bottom = Math.round(cloned.bottom * scaleY) - safeBottomShiftY;

        if (cloned.text && cloned.text.transform) {
          // Usa escala uniforme nos vetores da fonte para evitar esticamento vertical extra entre 886x1240 e 1179x1770
          cloned.text.transform[0] *= uniformTextScale;
          cloned.text.transform[1] *= uniformTextScale;
          cloned.text.transform[2] *= uniformTextScale;
          cloned.text.transform[3] *= uniformTextScale;
          cloned.text.transform[4] *= scaleX;
          cloned.text.transform[5] = cloned.text.transform[5] * scaleY - safeBottomShiftY;
        }

        // Escala proporcionalmente distância e tamanho da sombra projetada das camadas da caixa
        const avgBoxScale = (scaleX + scaleY) / 2;
        if (cloned.effects?.dropShadow && Math.abs(avgBoxScale - 1) > 0.02) {
          for (const ds of cloned.effects.dropShadow) {
            if (ds.distance && typeof ds.distance.value === 'number') {
              ds.distance.value = Math.max(1, Math.round(ds.distance.value * avgBoxScale));
            }
            if (ds.size && typeof ds.size.value === 'number') {
              ds.size.value = Math.max(0, Math.round(ds.size.value * avgBoxScale));
            }
          }
        }

        // Escala knots do vectorMask para o canvas destino e recalcula bounds reais
        if (cloned.vectorMask?.paths) {
          for (const path of cloned.vectorMask.paths) {
            if (path.knots) {
              for (const knot of path.knots) {
                if (Array.isArray(knot.points)) {
                  for (let i = 0; i < knot.points.length; i += 2) {
                    knot.points[i] *= scaleX;
                    knot.points[i + 1] = knot.points[i + 1] * scaleY - safeBottomShiftY;
                  }
                }
              }
            }
          }
          updateBoundsFromVectorMask(cloned);
        }

        let virtualBoxId: string | null = null;
        if (cloned.name === '46' || cloned.name === '32') {
          virtualBoxId = VIRTUAL_BOX_LAYER_IDS.boxWhole;
          cloned.name = '46';
          if (cloned.text) {
            cloned.text.text = bWhole;
            if (cloned.text.style) cloned.text.style.fillColor = { ...boxPriceRgb };
            if (cloned.text.styleRuns) {
              for (const run of cloned.text.styleRuns) {
                if (run.style) run.style.fillColor = { ...boxPriceRgb };
              }
            }
            // Para valores de caixa com 3 dígitos (ex: R$ 131,88), comprime horizontalmente
            // apenas 1x na matriz transform (sem duplicar em style.horizontalScale!)
            if (bWhole.length >= 3 && cloned.text.transform) {
              // Mesma compressão do template oficial usada pela prévia
              // (priceLayout.boxWholeHorizontalCompression).
              const hComp = boxWholeHorizontalCompression(bWhole.length);
              cloned.text.transform[0] *= hComp;
              if (cloned.text.style) cloned.text.style.horizontalScale = 1;
              if (cloned.text.styleRuns) {
                for (const run of cloned.text.styleRuns) {
                  if (run.style) run.style.horizontalScale = 1;
                }
              }
              cloned.text.transform[4] += (1 - hComp) * 55 * scaleX;
            }
            syncTextLayerStyleRuns(cloned, cloned.text.text);
          }
        } else if (cloned.name === '68' || cloned.name === '28') {
          virtualBoxId = VIRTUAL_BOX_LAYER_IDS.boxFraction;
          cloned.name = '68';
          if (cloned.text) {
            cloned.text.text = bFrac;
            if (cloned.text.style) cloned.text.style.fillColor = { ...boxPriceRgb };
            if (cloned.text.styleRuns) {
              for (const run of cloned.text.styleRuns) {
                if (run.style) run.style.fillColor = { ...boxPriceRgb };
              }
            }
            syncTextLayerStyleRuns(cloned, cloned.text.text);
          }
        } else if (cloned.name === ',  cópia 3' || cloned.name === ', cópia 3') {
          virtualBoxId = VIRTUAL_BOX_LAYER_IDS.boxDecimal;
          if (cloned.text?.style) cloned.text.style.fillColor = { ...boxPriceRgb };
          if (cloned.text?.styleRuns) {
            for (const run of cloned.text.styleRuns) {
              if (run.style) run.style.fillColor = { ...boxPriceRgb };
            }
          }
          if (cloned.text) syncTextLayerStyleRuns(cloned, cloned.text.text);
        } else if (cloned.name === 'Rectangle 2 cópia') {
          virtualBoxId = VIRTUAL_BOX_LAYER_IDS.boxDivider;
          if (cloned.vectorFill && 'color' in cloned.vectorFill) {
            (cloned.vectorFill as { color: { r: number; g: number; b: number } }).color = { ...blackRgb };
          }
        } else if (cloned.name === 'Rectangle 3 cópia 2') {
          virtualBoxId = VIRTUAL_BOX_LAYER_IDS.boxFractionRule;
          if (cloned.vectorFill && 'color' in cloned.vectorFill) {
            (cloned.vectorFill as { color: { r: number; g: number; b: number } }).color = { ...boxPriceRgb };
          }
        } else if (cloned.name && cloned.name.includes('UND.')) {
          virtualBoxId = VIRTUAL_BOX_LAYER_IDS.boxQuantity;
          cloned.name = '12 UND. ';
          if (cloned.text) {
            cloned.text.text = qtyStr;
            if (cloned.text.style) cloned.text.style.fillColor = { ...blackRgb };
            if (cloned.text.styleRuns) {
              for (const run of cloned.text.styleRuns) {
                if (run.style) run.style.fillColor = { ...blackRgb };
              }
            }
            // Limita razão vertical excessiva para legibilidade limpa no Photoshop
            if (cloned.text.transform && cloned.text.transform.length === 6) {
              const sxT = Math.hypot(cloned.text.transform[0], cloned.text.transform[1]);
              const syT = Math.hypot(cloned.text.transform[2], cloned.text.transform[3]);
              if (sxT > 0.01 && syT / sxT > 1.38) {
                const factor = (sxT * 1.38) / syT;
                cloned.text.transform[2] *= factor;
                cloned.text.transform[3] *= factor;
              }
            }
            syncTextLayerStyleRuns(cloned, cloned.text.text);
          }
        } else if (cloned.name && (cloned.name.includes('CAIXA COM') || cloned.name.includes('FARDO COM'))) {
          virtualBoxId = VIRTUAL_BOX_LAYER_IDS.boxLabel;
          const isFardo = payload.boxPackageType === 'fardo' || /fardo/i.test(payload.boxPackageLabel ?? '');
          const labelText = isFardo ? 'FARDO COM ' : 'CAIXA COM ';
          cloned.name = labelText;
          if (cloned.text) {
            cloned.text.text = labelText;
            if (cloned.text.style) cloned.text.style.fillColor = { ...blackRgb };
            if (cloned.text.styleRuns) {
              for (const run of cloned.text.styleRuns) {
                if (run.style) run.style.fillColor = { ...blackRgb };
              }
            }
            // Limita razão vertical excessiva (evita CAIXA COM super espremido)
            if (cloned.text.transform && cloned.text.transform.length === 6) {
              const sxT = Math.hypot(cloned.text.transform[0], cloned.text.transform[1]);
              const syT = Math.hypot(cloned.text.transform[2], cloned.text.transform[3]);
              if (sxT > 0.01 && syT / sxT > 1.38) {
                const factor = (sxT * 1.38) / syT;
                cloned.text.transform[2] *= factor;
                cloned.text.transform[3] *= factor;
              }
            }
            syncTextLayerStyleRuns(cloned, cloned.text.text);
          }
        }

        // Reconstrução sobre a geometria medida da prévia (Etapa 3): o
        // transform do clone passa a ser isotrópico na fonte dinâmica da
        // parte (sx = sy = fontPx/50, com a compressão horizontal oficial
        // no inteiro da caixa), âncora no centro/baseline dos bounds
        // dinâmicos; as formas (divisória/régua) têm os knots remapeados
        // afim do retângulo do template para o retângulo dinâmico. Os
        // bounds da camada viram os bounds dinâmicos — é sobre eles que o
        // ajuste manual pivota, como na prévia.
        const dynPart = virtualBoxId ? dynamicPartByVirtualId.get(virtualBoxId) : undefined;
        if (dynPart && cloned.text && cloned.text.transform) {
          const role = (Object.keys(VIRTUAL_BOX_LAYER_IDS) as Array<keyof typeof VIRTUAL_BOX_LAYER_IDS>)
            .find(key => VIRTUAL_BOX_LAYER_IDS[key] === virtualBoxId);
          const fontPx = dynPart.fontSize ?? 50;
          const baseFontSize =
            typeof cloned.text.style?.fontSize === 'number' && cloned.text.style.fontSize > 0
              ? cloned.text.style.fontSize
              : 50;
          const isoScale = fontPx / baseFontSize;
          // Compressão horizontal: o inteiro usa a regra oficial por nº
          // de dígitos; rótulo, quantidade e vírgula usam a razão sx/sy
          // do template carregada na parte dinâmica (calibração
          // 2026-12-11 da faixa virtual — antes saíam isotrópicos:
          // rótulo esticado, quantidade achatada, vírgula menor).
          const dynHScale =
            typeof dynPart.horizontalScale === 'number' && dynPart.horizontalScale > 0
              ? dynPart.horizontalScale
              : 1;
          const hComp =
            role === 'boxWhole'
              ? boxWholeHorizontalCompression((cloned.text.text ?? '').trim().length)
              : role === 'boxLabel' || role === 'boxQuantity' || role === 'boxDecimal'
                ? dynHScale
                : 1;
          const baselineOffset = (role ? boxBaselineOffsetByRole[role] : undefined) ?? 0.08;
          cloned.text.transform = [
            isoScale * hComp,
            0,
            0,
            isoScale,
            (dynPart.bounds.left + dynPart.bounds.right) / 2,
            dynPart.bounds.bottom - fontPx * baselineOffset,
          ];
          if (cloned.text.style) cloned.text.style.horizontalScale = 1;
          if (Array.isArray(cloned.text.styleRuns)) {
            for (const run of cloned.text.styleRuns) {
              if (run.style) run.style.horizontalScale = 1;
            }
          }
          cloned.left = dynPart.bounds.left;
          cloned.right = dynPart.bounds.right;
          cloned.top = dynPart.bounds.top;
          cloned.bottom = dynPart.bounds.bottom;
        } else if (dynPart && cloned.vectorMask?.paths) {
          const curLeft = typeof cloned.left === 'number' ? cloned.left : dynPart.bounds.left;
          const curTop = typeof cloned.top === 'number' ? cloned.top : dynPart.bounds.top;
          const curW = Math.max(1, (typeof cloned.right === 'number' ? cloned.right : curLeft + 1) - curLeft);
          const curH = Math.max(1, (typeof cloned.bottom === 'number' ? cloned.bottom : curTop + 1) - curTop);
          const dynW = Math.max(1, dynPart.bounds.right - dynPart.bounds.left);
          const dynH = Math.max(1, dynPart.bounds.bottom - dynPart.bounds.top);
          for (const path of cloned.vectorMask.paths) {
            if (!path.knots) continue;
            for (const knot of path.knots) {
              if (!Array.isArray(knot.points)) continue;
              for (let i = 0; i < knot.points.length; i += 2) {
                knot.points[i] = dynPart.bounds.left + ((knot.points[i] - curLeft) / curW) * dynW;
                knot.points[i + 1] = dynPart.bounds.top + ((knot.points[i + 1] - curTop) / curH) * dynH;
              }
            }
          }
          updateBoundsFromVectorMask(cloned);
        }

        if (virtualBoxId && layerAdjustments[virtualBoxId]) {
          appliedAdjustmentLayerIds.add(virtualBoxId);
          applyPartAdjustmentToPsdLayer(
            cloned,
            {
              ...layerAdjustments[virtualBoxId],
              // Base pristina sobre a geometria DINÂMICA recém-construída:
              // o ajuste manual compõe exatamente como na prévia
              // (applyPartAdjustmentTransform sobre a parte dinâmica —
              // escala/rotação em torno do centro dos bounds dinâmicos).
              // Com os bounds virtuais salvos e sem origTransform, a
              // composição escalava a partir da ÂNCORA do clone: na
              // vírgula da caixa (scale 2,5× salvo), o glifo saía
              // ~45px acima da prévia (correção 2026-12-09, P10a).
              origBounds:
                typeof cloned.left === 'number' &&
                typeof cloned.right === 'number' &&
                typeof cloned.top === 'number' &&
                typeof cloned.bottom === 'number' &&
                cloned.right > cloned.left &&
                cloned.bottom > cloned.top
                  ? {
                      left: cloned.left,
                      top: cloned.top,
                      right: cloned.right,
                      bottom: cloned.bottom,
                    }
                  : layerAdjustments[virtualBoxId].origBounds,
              origTransform:
                cloned.text?.transform && cloned.text.transform.length === 6
                  ? ([...cloned.text.transform] as [number, number, number, number, number, number])
                  : undefined,
            },
            false
          );
        }

        if (cloned.text) {
          renderTextLayerToBitmap(cloned, cloned.text.text, psd.width, psd.height);
        }

        if (virtualBoxId) injectedBoxLayersByVirtualId.set(virtualBoxId, cloned);
        newBoxLayers.push(cloned);
      }

      if (!psd.children) psd.children = [];
      psd.children.push(...newBoxLayers);
      updatedAnyText = true;
    } else {
      const applyBoxAdjustment = (
        layer: Layer | null | undefined,
        nativeLayerId: string | undefined,
        virtualLayerId: string,
        // Transform de referência já com o ajuste automático (fit) aplicado —
        // o ajuste manual deve multiplicá-lo, não o original (ver
        // applySavedAdjustmentIfAny).
        rebaseOrigTransform?: [number, number, number, number, number, number]
      ): boolean => {
        if (!layer) return false;
        if (nativeLayerId && layerAdjustments[nativeLayerId] && !appliedAdjustmentLayerIds.has(nativeLayerId)) {
          appliedAdjustmentLayerIds.add(nativeLayerId);
          return applyPartAdjustmentToPsdLayer(
            layer,
            rebaseOrigTransform
              ? { ...layerAdjustments[nativeLayerId], origTransform: rebaseOrigTransform }
              : layerAdjustments[nativeLayerId],
            false
          );
        }
        if (layerAdjustments[virtualLayerId] && !appliedAdjustmentLayerIds.has(virtualLayerId)) {
          appliedAdjustmentLayerIds.add(virtualLayerId);
          return applyPartAdjustmentToPsdLayer(
            layer,
            {
              ...layerAdjustments[virtualLayerId],
              origBounds: undefined,
              origTransform: undefined,
            },
            false
          );
        }
        return false;
      };

      const findLayerByName = (container: { children?: Layer[] }, pattern: RegExp): Layer | null => {
        if (!container?.children) return null;
        for (const child of container.children) {
          if (pattern.test(child.name || '')) return child;
          if (child.children) {
            const found = findLayerByName(child, pattern);
            if (found) return found;
          }
        }
        return null;
      };

      const mainUnitWhole = resolvedWholeLayer || resolveLayerByPath(psd, mainWholeId);
      const mainUnitFrac = resolvedFractionLayer || resolveLayerByPath(psd, mainFractionId);
      const blackRgb = { r: 0, g: 0, b: 0 };
      const isRgbDoc = psd.colorMode !== 4;

      const isCmykColor = (fc: any): boolean =>
        Boolean(fc && typeof fc === 'object' && 'c' in fc && 'm' in fc && 'y' in fc && 'k' in fc);

      const isRgbColor = (fc: any): boolean =>
        Boolean(fc && typeof fc === 'object' && 'r' in fc && 'g' in fc && 'b' in fc);

      const isLegacyInjectedNeonRed = (fc: any): boolean => {
        if (!isRgbColor(fc)) return false;
        const r = Number(fc.r) || 0;
        const g = Number(fc.g) || 0;
        const b = Number(fc.b) || 0;
        return r >= 210 && g <= 45 && b <= 10;
      };

      const isLegacyFallbackTerracotta = (fc: any): boolean => {
        if (!isRgbColor(fc)) return false;
        const r = Math.round(Number(fc.r) || 0);
        const g = Math.round(Number(fc.g) || 0);
        const b = Math.round(Number(fc.b) || 0);
        return Math.abs(r - 199) <= 2 && Math.abs(g - 70) <= 2 && Math.abs(b - 36) <= 2;
      };

      const getLayerFillColor = (layer: Layer | null | undefined): any =>
        layer?.text?.style?.fillColor ??
        layer?.text?.styleRuns?.[0]?.style?.fillColor ??
        (layer?.vectorFill && 'color' in layer.vectorFill ? (layer.vectorFill as any).color : undefined);

      // Espelha a cor EXATA do preço unitário (seja CMYK nativo da loja ou RGB terracota),
      // evitando divergência entre preço unitário (ex.: 5,99) e preço da caixa (ex.: 47,92).
      const mainUnitFillColor = getLayerFillColor(mainUnitWhole) ?? getLayerFillColor(mainUnitFrac);
      const unitIsCmyk = isCmykColor(mainUnitFillColor);
      const targetBoxPriceColor: any = unitIsCmyk
        ? { ...mainUnitFillColor }
        : resolveRgbFillColorFromLayer(mainUnitWhole, { r: 199, g: 70, b: 36 });

      const needsBoxPriceColorHeal = (fc: any): boolean => {
        if (!fc || typeof fc !== 'object') return false;
        if (unitIsCmyk) {
          // Quando o unitário é CMYK, cura apenas camadas de caixa que foram alteradas para RGB (neon red ou fallback terracota)
          return isLegacyInjectedNeonRed(fc) || isLegacyFallbackTerracotta(fc);
        }
        // Quando o unitário é RGB, cura vermelho neon antigo ou CMYK misturado
        if (isRgbDoc && isCmykColor(fc)) return true;
        return isLegacyInjectedNeonRed(fc);
      };

      // Detecta PSD de caixa gerado por versões anteriores (< v0.11.2), que injetavam vermelho neon {215,37,2}
      // e aplicavam dupla redução (transform * 0.64 E fontSize * 0.64 -> ~30..34pt) no preço unitário superior.
      const hadLegacyInjectedBox =
        isLegacyInjectedNeonRed(getLayerFillColor(bWholeLayer)) ||
        isLegacyInjectedNeonRed(getLayerFillColor(bFracLayer));

      if (hadLegacyInjectedBox) {
        const restoreDoubleShrunkUnitLayer = (layer: Layer | null | undefined): void => {
          if (!layer?.text?.transform || layer.text.transform.length !== 6) return;
          const fs = layer.text.style?.fontSize ?? layer.text.styleRuns?.[0]?.style?.fontSize;
          const sy = Math.hypot(layer.text.transform[2], layer.text.transform[3]);
          if (typeof fs === 'number' && fs >= 20 && fs <= 42 && sy >= 1.5) {
            if (!layer.text.style) layer.text.style = {};
            layer.text.style.fontSize = 50;
            if (Array.isArray(layer.text.styleRuns)) {
              for (const run of layer.text.styleRuns) {
                if (run.style) run.style.fontSize = 50;
              }
            }
            syncTextLayerStyleRuns(layer, layer.text.text || '');
            renderTextLayerToBitmap(layer, layer.text.text || '', psd.width, psd.height);
            updatedAnyText = true;
          }
        };

        restoreDoubleShrunkUnitLayer(mainUnitWhole);
        restoreDoubleShrunkUnitLayer(mainUnitFrac);
        const unitCommaLayer =
          resolveLayerByPath(psd, payload.roles.decimalLayerId) ??
          findFirstTextLayerMatching(psd, /^,\s*(?:c[oó]pia)?$/i);
        if (unitCommaLayer && unitCommaLayer !== mainUnitWhole && unitCommaLayer !== mainUnitFrac) {
          restoreDoubleShrunkUnitLayer(unitCommaLayer);
        }
        const unitPackLayer = resolveLayerByPath(psd, payload.roles.packagingLayerId);
        if (unitPackLayer && unitPackLayer !== mainUnitWhole && unitPackLayer !== mainUnitFrac) {
          restoreDoubleShrunkUnitLayer(unitPackLayer);
        }
      }

      const healNativeBoxPriceLayer = (layer: Layer | null | undefined): boolean => {
        if (!layer) return false;
        let healed = false;
        if (layer.text) {
          const fc = layer.text.style?.fillColor ?? layer.text.styleRuns?.[0]?.style?.fillColor;
          if (needsBoxPriceColorHeal(fc)) {
            if (!layer.text.style) layer.text.style = {};
            layer.text.style.fillColor = { ...targetBoxPriceColor };
            if (Array.isArray(layer.text.styleRuns)) {
              for (const run of layer.text.styleRuns) {
                if (run.style) run.style.fillColor = { ...targetBoxPriceColor };
              }
            }
            healed = true;
          }
        } else if (layer.vectorFill && 'color' in layer.vectorFill && needsBoxPriceColorHeal((layer.vectorFill as any).color)) {
          (layer.vectorFill as { color: any }).color = { ...targetBoxPriceColor };
          healed = true;
        }
        return healed;
      };

      const healNativeBoxBlackLayer = (layer: Layer | null | undefined, normalizeAspect = false): boolean => {
        if (!layer) return false;
        let healed = false;
        if (layer.text) {
          const fc = layer.text.style?.fillColor ?? layer.text.styleRuns?.[0]?.style?.fillColor;
          if (isRgbDoc && !unitIsCmyk && fc && typeof fc === 'object' && 'c' in fc) {
            if (!layer.text.style) layer.text.style = {};
            layer.text.style.fillColor = { ...blackRgb };
            if (Array.isArray(layer.text.styleRuns)) {
              for (const run of layer.text.styleRuns) {
                if (run.style) run.style.fillColor = { ...blackRgb };
              }
            }
            healed = true;
          }
          // Só normaliza proporção vertical de CAIXA COM / 12 UND. em PSDs legados injetados pelo app;
          // nunca distorce camadas desenhadas nativamente no Photoshop (evita desalinhar cópias empilhadas).
          if (normalizeAspect && hadLegacyInjectedBox && layer.text.transform && layer.text.transform.length === 6) {
            const sxT = Math.hypot(layer.text.transform[0], layer.text.transform[1]);
            const syT = Math.hypot(layer.text.transform[2], layer.text.transform[3]);
            if (sxT > 0.01 && syT / sxT > 1.38) {
              const factor = (sxT * 1.38) / syT;
              layer.text.transform[2] *= factor;
              layer.text.transform[3] *= factor;
              healed = true;
            }
          }
        } else if (isRgbDoc && !unitIsCmyk && layer.vectorFill && 'color' in layer.vectorFill && typeof (layer.vectorFill as any).color === 'object' && 'c' in (layer.vectorFill as any).color) {
          (layer.vectorFill as { color: { r: number; g: number; b: number } }).color = { ...blackRgb };
          healed = true;
        }
        return healed;
      };

      const normalizeLabelCompare = (s?: string | null) =>
        (s || '').replace(/\s+/g, ' ').trim().toUpperCase();

      const hasBloatedLegacyBitmap = (layer: Layer): boolean => {
        const tx = layer.text?.transform?.[4];
        return layer.left === 0 && typeof tx === 'number' && tx > 150;
      };

      const hideStackedDuplicateTextLayers = (primary: Layer, pattern: RegExp): boolean => {
        const ptx = primary.text?.transform?.[4];
        const pty = primary.text?.transform?.[5];
        if (typeof ptx !== 'number' || typeof pty !== 'number') return false;
        let hidAny = false;
        const walk = (container: { children?: Layer[] }) => {
          if (!container?.children) return;
          for (const child of container.children) {
            if (child !== primary && !child.hidden && child.text?.transform && child.text.transform.length === 6) {
              const txt = child.text.text || child.name || '';
              if (pattern.test(txt)) {
                const dist = Math.hypot(child.text.transform[4] - ptx, child.text.transform[5] - pty);
                if (dist <= 20) {
                  child.hidden = true;
                  hidAny = true;
                }
              }
            }
            if (child.children) walk(child);
          }
        };
        walk(psd);
        return hidAny;
      };

      // A vírgula da caixa precisa ser regenerada quando o preço da caixa muda,
      // mesmo que só o inteiro/centavos tenham mudado de texto.
      let boxPriceTextChanged = false;
      if (bWholeLayer && bWholeLayer.text) {
        const nextWhole = payload.boxWhole ? payload.boxWhole.trim() : null;
        const originalBoxWholeText = bWholeLayer.text.text || '';
        const textChanged = Boolean(nextWhole && normalizeLabelCompare(bWholeLayer.text.text) !== normalizeLabelCompare(nextWhole));
        if (textChanged) boxPriceTextChanged = true;
        if (textChanged && nextWhole) {
          bWholeLayer.text.text = nextWhole;
        }
        const healed = healNativeBoxPriceLayer(bWholeLayer);
        // Ajuste de largura do inteiro da caixa — espelho exato da prévia
        // (drawPart, ramo boxWhole / priceLayout.computeBoxWholeFit). Antes
        // a exportação substituía o texto mantendo o transform, sem nenhum
        // ajuste de largura: ao aumentar o tamanho no editor, o 107,40
        // estourava sobre "CAIXA COM 12 UND." enquanto a prévia o comprimia.
        // O fit roda ANTES do ajuste manual (como na prévia, que ajusta e
        // depois escala o contexto): o ajuste manual é aplicado sobre o
        // transform já ajustado, via re-base — sem isso ele descartaria o fit.
        if (bWholeLayer.text.transform && bWholeLayer.text.transform.length === 6) {
          const t = bWholeLayer.text.transform;
          const fontSize = typeof bWholeLayer.text.style?.fontSize === 'number' && bWholeLayer.text.style.fontSize > 0
            ? bWholeLayer.text.style.fontSize
            : 50;
          let measuredLocal = 0;
          let origLocal = 0;
          const fitCanvas = createLayerCanvas(10, 10);
          const fitCtx = fitCanvas?.getContext?.('2d');
          if (fitCtx && typeof fitCtx.measureText === 'function') {
            fitCtx.font = `400 ${fontSize}px "Zullia", sans-serif`;
            measuredLocal = fitCtx.measureText(bWholeLayer.text.text).width;
            origLocal = fitCtx.measureText(originalBoxWholeText).width;
          }
          if (!(measuredLocal > 0) || measuredLocal === bWholeLayer.text.text.length * 10) {
            measuredLocal = estimateZulliaWidth(bWholeLayer.text.text, fontSize);
          }
          if (!(origLocal > 0) || origLocal === originalBoxWholeText.length * 10) {
            origLocal = estimateZulliaWidth(originalBoxWholeText, fontSize);
          }
          const scaleX = Math.hypot(t[0], t[1]);
          const earlyQtyLayer = resolveLayerByPath(psd, payload.roles.boxQtyLayerId)
            ?? findFirstTextLayerMatching(psd, /^\d+\s*(?:UND|UN|CX|PCT)\.?\s*$/i);
          const bLeft = typeof bWholeLayer.left === 'number' ? bWholeLayer.left : 0;
          const bRight = typeof bWholeLayer.right === 'number' ? bWholeLayer.right : bLeft;
          // PSDs sintéticos sem bitmap têm bounds degenerados (right == left):
          // nesse caso deriva a largura original do transform, em vez de
          // esmagar o preço no piso 0,45. PSDs reais do Photoshop têm bounds.
          const boxOrigW = bRight > bLeft ? bRight - bLeft : origLocal * scaleX;
          const safeLeft = earlyQtyLayer && typeof earlyQtyLayer.right === 'number'
            ? Math.max(bLeft - 30, earlyQtyLayer.right + 12)
            : Math.max(40, bLeft - 30);
          const safeRight = bFracLayer && typeof bFracLayer.left === 'number'
            ? Math.min(bRight + 12, bFracLayer.left - 8)
            : bRight + 12;
          const availBoxW = Math.max(boxOrigW, safeRight - safeLeft);
          const { hScale, deltaU } = computeBoxWholeFit({ measuredLocal, origLocal, scaleX, availBoxW });
          if (hScale !== 1) {
            // Recentra com o `a` original, igual à prévia (targetTx = e + deltaU * a).
            const origA = t[0];
            t[0] *= hScale;
            t[1] *= hScale;
            t[4] += deltaU * origA;
          }
        }
        const adjChanged = applyBoxAdjustment(
          bWholeLayer,
          payload.roles.boxWholeLayerId,
          VIRTUAL_BOX_LAYER_IDS.boxWhole,
          bWholeLayer.text.transform && bWholeLayer.text.transform.length === 6
            ? ([...bWholeLayer.text.transform] as [number, number, number, number, number, number])
            : undefined
        );
        if (textChanged || adjChanged || healed) {
          syncTextLayerStyleRuns(bWholeLayer, bWholeLayer.text.text);
          renderTextLayerToBitmap(bWholeLayer, bWholeLayer.text.text, psd.width, psd.height);
          updatedAnyText = true;
        }
      }

      if (!bFracLayer || !bFracLayer.text) {
        bFracLayer = resolveLayerByPath(psd, payload.roles.boxFractionLayerId);
      }
      if (bFracLayer && bFracLayer.text) {
        const nextFrac = payload.boxFraction ? payload.boxFraction.trim() : null;
        const textChanged = Boolean(nextFrac && normalizeLabelCompare(bFracLayer.text.text) !== normalizeLabelCompare(nextFrac));
        if (textChanged) boxPriceTextChanged = true;
        if (textChanged && nextFrac) {
          bFracLayer.text.text = nextFrac;
        }
        const healed = healNativeBoxPriceLayer(bFracLayer);
        const adjChanged = applyBoxAdjustment(
          bFracLayer,
          payload.roles.boxFractionLayerId,
          VIRTUAL_BOX_LAYER_IDS.boxFraction
        );
        if (textChanged || adjChanged || healed) {
          syncTextLayerStyleRuns(bFracLayer, bFracLayer.text.text);
          renderTextLayerToBitmap(bFracLayer, bFracLayer.text.text, psd.width, psd.height);
          updatedAnyText = true;
        }
      }

      let bQtyLayer = resolveLayerByPath(psd, payload.roles.boxQtyLayerId);
      if (!bQtyLayer || !bQtyLayer.text) {
        bQtyLayer = findFirstTextLayerMatching(psd, /^\d+\s*(?:UND|UN|CX|PCT)\.?\s*$/i);
      }
      if (bQtyLayer && bQtyLayer.text) {
        const hasQtyPayload = payload.boxQuantity != null || Boolean(payload.boxUnitLabel);
        const nextQtyStr = hasQtyPayload ? `${payload.boxQuantity ?? 12} ${payload.boxUnitLabel ?? 'UND.'} ` : null;
        const textChanged = Boolean(
          nextQtyStr && normalizeLabelCompare(bQtyLayer.text.text) !== normalizeLabelCompare(nextQtyStr)
        );
        if (textChanged && nextQtyStr) {
          bQtyLayer.text.text = nextQtyStr;
        }
        const healed = healNativeBoxBlackLayer(bQtyLayer, true);
        const adjChanged = applyBoxAdjustment(
          bQtyLayer,
          payload.roles.boxQtyLayerId,
          VIRTUAL_BOX_LAYER_IDS.boxQuantity
        );
        const hidDup = hideStackedDuplicateTextLayers(bQtyLayer, /^\d+\s*(?:UND|UN|CX|PCT)\.?\s*$/i);
        const bloatedLegacy = hasBloatedLegacyBitmap(bQtyLayer);
        if (textChanged || adjChanged || healed || hidDup || bloatedLegacy) {
          syncTextLayerStyleRuns(bQtyLayer, bQtyLayer.text.text);
          renderTextLayerToBitmap(bQtyLayer, bQtyLayer.text.text, psd.width, psd.height);
          updatedAnyText = true;
        }
      }

      let bLabelLayer = resolveLayerByPath(psd, payload.roles.boxLabelLayerId);
      if (!bLabelLayer || !bLabelLayer.text) {
        bLabelLayer = findFirstTextLayerMatching(psd, /caixa\s+com|fardo\s+com/i);
      }
      if (bLabelLayer && bLabelLayer.text) {
        const hasLabelPayload = Boolean(payload.boxPackageType || payload.boxPackageLabel);
        const isFardo = payload.boxPackageType === 'fardo' || /fardo/i.test(payload.boxPackageLabel ?? '');
        const nextLabelText = hasLabelPayload
          ? payload.boxPackageLabel?.trim()
            ? `${payload.boxPackageLabel.trim().toUpperCase()} `
            : isFardo
              ? 'FARDO COM '
              : 'CAIXA COM '
          : null;
        const textChanged = Boolean(
          nextLabelText && normalizeLabelCompare(bLabelLayer.text.text) !== normalizeLabelCompare(nextLabelText)
        );
        if (textChanged && nextLabelText) {
          bLabelLayer.text.text = nextLabelText;
        }
        const healed = healNativeBoxBlackLayer(bLabelLayer, true);
        const adjChanged = applyBoxAdjustment(
          bLabelLayer,
          payload.roles.boxLabelLayerId,
          VIRTUAL_BOX_LAYER_IDS.boxLabel
        );
        const hidDup = hideStackedDuplicateTextLayers(bLabelLayer, /caixa\s+com|fardo\s+com/i);
        const bloatedLegacy = hasBloatedLegacyBitmap(bLabelLayer);
        if (textChanged || adjChanged || healed || hidDup || bloatedLegacy) {
          syncTextLayerStyleRuns(bLabelLayer, bLabelLayer.text.text);
          renderTextLayerToBitmap(bLabelLayer, bLabelLayer.text.text, psd.width, psd.height);
          updatedAnyText = true;
        }
      }

      const bDividerLayer =
        resolveLayerByPath(psd, payload.roles.boxDividerLayerId) ??
        findLayerByName(psd, /^rectangle\s*2\s*c[oó]pia$/i);
      const dividerHealed = healNativeBoxBlackLayer(bDividerLayer, false);
      if (applyBoxAdjustment(bDividerLayer, payload.roles.boxDividerLayerId, VIRTUAL_BOX_LAYER_IDS.boxDivider) || dividerHealed) {
        updatedAnyText = true;
      }

      const bRuleLayer =
        resolveLayerByPath(psd, payload.roles.boxFractionRuleLayerId) ??
        findLayerByName(psd, /^rectangle\s*3\s*c[oó]pia\s*2$/i);
      const ruleHealed = healNativeBoxPriceLayer(bRuleLayer);
      if (applyBoxAdjustment(bRuleLayer, payload.roles.boxFractionRuleLayerId, VIRTUAL_BOX_LAYER_IDS.boxFractionRule) || ruleHealed) {
        updatedAnyText = true;
      }

      let bDecimalLayer = resolveLayerByPath(psd, payload.roles.boxDecimalLayerId);
      if (!bDecimalLayer) {
        bDecimalLayer = findLayerByName(psd, /^,\s*c[oó]pia\s*3$/i);
      }
      const decHealed = healNativeBoxPriceLayer(bDecimalLayer);
      const decAdjusted = applyBoxAdjustment(bDecimalLayer, payload.roles.boxDecimalLayerId, VIRTUAL_BOX_LAYER_IDS.boxDecimal);
      // Bug: a vírgula da caixa ficava pequena e baixa no modo Caixa Fechada.
      // Nos PSDs nativos da loja, o inteiro e os centavos da caixa são curados e
      // têm o bitmap regenerado, mas a vírgula só era regenerada quando um ajuste
      // manual ou uma cura de cor a tocava — nunca era escalada junto com o
      // inteiro. Equaliza a escala da vírgula com a do inteiro da caixa e a
      // reposiciona entre o inteiro e os centavos, na mesma linha de base.
      let decScaled = false;
      if (bDecimalLayer?.text && bWholeLayer?.text) {
        const wholeT = bWholeLayer.text.transform;
        const decT = bDecimalLayer.text.transform;
        if (wholeT && wholeT.length === 6 && decT && decT.length === 6) {
          const wholeSx = Math.hypot(wholeT[0], wholeT[1]);
          const wholeSy = Math.hypot(wholeT[2], wholeT[3]);
          const decSx = Math.hypot(decT[0], decT[1]);
          const decSy = Math.hypot(decT[2], decT[3]);
          if (wholeSx > 0.01 && wholeSy > 0.01 && decSx > 0.01 && decSy > 0.01) {
            const sxRatio = wholeSx / decSx;
            const syRatio = wholeSy / decSy;
            const needsScale = sxRatio < 0.9 || sxRatio > 1.1 || syRatio < 0.9 || syRatio > 1.1;
            if (needsScale) {
              decT[0] *= sxRatio;
              decT[1] *= sxRatio;
              decT[2] *= syRatio;
              decT[3] *= syRatio;
              // Mesma linha de base do inteiro; tx no vão entre o inteiro e os centavos.
              decT[5] = wholeT[5];
              const fracT = bFracLayer?.text?.transform;
              if (fracT && fracT.length === 6 && Number.isFinite(fracT[4]) && fracT[4] > wholeT[4]) {
                decT[4] = (wholeT[4] + fracT[4]) / 2;
              }
              decScaled = true;
            } else if (boxPriceTextChanged) {
              // Escala já correta, mas o preço mudou: realinha a vírgula com o inteiro.
              decT[5] = wholeT[5];
              const fracT = bFracLayer?.text?.transform;
              if (fracT && fracT.length === 6 && Number.isFinite(fracT[4]) && fracT[4] > wholeT[4]) {
                decT[4] = (wholeT[4] + fracT[4]) / 2;
              }
              decScaled = true;
            }
          }
        } else {
          // Sem matriz transform: equaliza pelo fontSize do inteiro da caixa.
          const wholeFs = bWholeLayer.text.style?.fontSize ?? bWholeLayer.text.styleRuns?.[0]?.style?.fontSize;
          const decFs = bDecimalLayer.text.style?.fontSize ?? bDecimalLayer.text.styleRuns?.[0]?.style?.fontSize;
          if (typeof wholeFs === 'number' && typeof decFs === 'number' && decFs > 0 && Math.abs(wholeFs / decFs - 1) > 0.1) {
            if (!bDecimalLayer.text.style) bDecimalLayer.text.style = {};
            bDecimalLayer.text.style.fontSize = wholeFs;
            if (Array.isArray(bDecimalLayer.text.styleRuns)) {
              for (const run of bDecimalLayer.text.styleRuns) {
                if (run.style) run.style.fontSize = wholeFs;
              }
            }
            decScaled = true;
          }
        }
      }
      if (decAdjusted || decHealed || decScaled || boxPriceTextChanged) {
        if (bDecimalLayer?.text) {
          syncTextLayerStyleRuns(bDecimalLayer, bDecimalLayer.text.text || ',');
          renderTextLayerToBitmap(bDecimalLayer, bDecimalLayer.text.text || ',', psd.width, psd.height);
        }
        updatedAnyText = true;
      }
    }
  }

  // Rodapé de vencimento (sem avisos) substituindo o "OFERTA VÁLIDA ATÉ"
  // solto: por último, depois de ajustes e das camadas de caixa, para a
  // ocultação valer e o rodapé ficar no topo do documento.
  if (ofertaFooterDate) {
    if (applyOfertaValidityFooterToPsd(psd, ofertaFooterDate, payload.roles.validityLayerId)) {
      updatedAnyText = true;
    }
  }

  // Modelo Scantech sem validade no documento: a camada solta de validade
  // da arte-fonte é OCULTADA — a data gravada no template (a do produto
  // doador) não é dado deste cartaz. Validade vazia = nenhuma linha de
  // validade no PSD exportado, igual à prévia. Por último, junto da
  // ocultação do rodapé, para nada reexibir a camada depois.
  if (payload.posterModel === 'scantech' && !(payload.validityText ?? '').trim()) {
    let valLayer = resolveLayerByPath(psd, payload.roles.validityLayerId);
    if (!valLayer || !valLayer.text) {
      valLayer = findFirstTextLayerMatching(
        psd,
        /(oferta\s+v[aá]lida|v[aá]lid[ao]\s+at[eé]|v[aá]lid[ao]\s+de\b|promo[cç][aã]o|vencimento|\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b)/i
      );
    }
    if (valLayer && !valLayer.hidden) {
      valLayer.hidden = true;
      updatedAnyText = true;
    }
  }

  // Modelo Scantech em PSD personalizado sem camada de validade: a linha
  // composta entra como camada de texto editável NOVA, no topo do
  // documento — paridade com a seção dinâmica da prévia
  // (drawScantechValiditySection). Por último, junto das ocultações de
  // rodapé, para a camada ficar no topo e nada a esconder depois.
  if (scantechValidityLinePending) {
    if (applyScantechValidityLineToPsd(psd, scantechValidityLinePending)) {
      updatedAnyText = true;
    }
  }

  // Expansão horizontal dos conjuntos de preço (regra 2026-12-11):
  // aplicada sobre as camadas FINAIS (depois de fit, layouts de grupo,
  // ajustes manuais — que suprimem o conjunto no plano — e rodapé),
  // antes da reconstrução do composto e da rede de avisos, para os dois
  // refletirem a geometria expandida. Fator 1 = nenhuma mudança.
  //
  // Idempotência contra uma FONTE já expandida: o fluxo principal
  // recompõe o inteiro a partir do artwork a cada exportação, mas
  // PRESERVA o transform atual de fração/vírgula/traço quando nada muda
  // para elas. Se a fonte é um export anterior com a expansão registrada
  // (metadados v2) e a camada chega a esta fase exatamente na geometria
  // final registrada (finalBounds, mesma comparação do F-02), ela JÁ
  // está expandida pelo fator antigo: aplica-se só o fator LÍQUIDO
  // (novo ÷ antigo) em torno do pivô do plano atual — sem isto, o fator
  // multiplicaria a cada ciclo exportar → reexportar.
  if (expansionPlan && (expansionPlan.main.factor > 1 || expansionPlan.box.factor > 1)) {
    const sourceMeta = readSkaleeMetadataFromPsd(psd);
    const recordedExpansion = sourceMeta.status === 'ok' ? sourceMeta.metadata.expansion : undefined;
    const recordedFinalById = new Map<string, SkaleeBox>();
    if (sourceMeta.status === 'ok') {
      for (const part of sourceMeta.metadata.parts) {
        recordedFinalById.set(part.layerId, part.finalBounds);
      }
    }
    const applyGroupIdempotent = (
      entries: Array<{ layer: Layer | null | undefined; layerId?: string }>,
      group: PriceGroupExpansion,
      recordedFactor: number
    ) => {
      for (const { layer, layerId } of entries) {
        if (!layer) continue;
        let effective = group.factor;
        const recordedFinal = layerId ? recordedFinalById.get(layerId) : undefined;
        if (recordedFactor > 1 && recordedFinal) {
          const currentBox = layerFinalGeometryBox(layer);
          const alreadyExpanded =
            Math.abs(currentBox.left - recordedFinal.left) <= SKALEE_PART_CONSISTENCY_TOLERANCE_PX &&
            Math.abs(currentBox.top - recordedFinal.top) <= SKALEE_PART_CONSISTENCY_TOLERANCE_PX &&
            Math.abs(currentBox.right - recordedFinal.right) <= SKALEE_PART_CONSISTENCY_TOLERANCE_PX &&
            Math.abs(currentBox.bottom - recordedFinal.bottom) <= SKALEE_PART_CONSISTENCY_TOLERANCE_PX;
          if (alreadyExpanded) effective = group.factor / recordedFactor;
        }
        if (Math.abs(effective - 1) > 1e-9) {
          applyPriceExpansionToLayers([layer], { ...group, factor: effective }, psd.width, psd.height);
          updatedAnyText = true;
        }
      }
    };
    if (expansionPlan.main.factor > 1) {
      applyGroupIdempotent(
        [
          { layer: resolveLayerByPath(psd, payload.roles.wholeLayerId), layerId: payload.roles.wholeLayerId },
          { layer: resolveLayerByPath(psd, payload.roles.fractionLayerId), layerId: payload.roles.fractionLayerId },
          { layer: resolveLayerByPath(psd, payload.roles.decimalLayerId), layerId: payload.roles.decimalLayerId },
          { layer: resolveLayerByPath(psd, payload.roles.fractionRuleLayerId), layerId: payload.roles.fractionRuleLayerId },
          { layer: resolveLayerByPath(psd, payload.roles.packagingLayerId), layerId: payload.roles.packagingLayerId },
        ],
        expansionPlan.main,
        recordedExpansion?.main ?? 1
      );
    }
    if (expansionPlan.box.factor > 1) {
      applyGroupIdempotent(
        [
          { layer: resolveLayerByPath(psd, payload.roles.boxWholeLayerId), layerId: payload.roles.boxWholeLayerId },
          { layer: resolveLayerByPath(psd, payload.roles.boxFractionLayerId), layerId: payload.roles.boxFractionLayerId },
          { layer: resolveLayerByPath(psd, payload.roles.boxFractionRuleLayerId), layerId: payload.roles.boxFractionRuleLayerId },
          { layer: resolveLayerByPath(psd, payload.roles.boxDecimalLayerId), layerId: payload.roles.boxDecimalLayerId },
          // Camadas injetadas da faixa virtual nascem de templates a cada
          // exportação — nunca chegam pré-expandidas (sem layerId real).
          { layer: injectedBoxLayersByVirtualId.get(VIRTUAL_BOX_LAYER_IDS.boxWhole) },
          { layer: injectedBoxLayersByVirtualId.get(VIRTUAL_BOX_LAYER_IDS.boxFraction) },
          { layer: injectedBoxLayersByVirtualId.get(VIRTUAL_BOX_LAYER_IDS.boxFractionRule) },
          { layer: injectedBoxLayersByVirtualId.get(VIRTUAL_BOX_LAYER_IDS.boxDecimal) },
        ],
        expansionPlan.box,
        recordedExpansion?.box ?? 1
      );
    }
  }

  if (updatedAnyText) {
    const rebuiltComposite = buildCompositeCanvasFromLayers(psd);
    if (rebuiltComposite) {
      psd.canvas = rebuiltComposite;
      delete psd.imageData;
    } else {
      delete psd.canvas;
      delete psd.imageData;
    }
  }

  // Rede de segurança (Etapa 5): mede o AABB final das camadas de preço e
  // AVISA se algum glifo sair da página — sem bloquear e sem mover nada.
  const injectedBoxPriceLayers: Layer[] = [];
  const collectInjectedBoxLayers = (container: { children?: Layer[] }) => {
    if (!container?.children) return;
    for (const child of container.children) {
      if (
        child.text &&
        !child.hidden &&
        (child.name === '46' ||
          child.name === '68' ||
          child.name === '32' ||
          child.name === '28' ||
          child.name === '20' ||
          child.name === ',  cópia 3' ||
          child.name === ', cópia 3')
      ) {
        injectedBoxPriceLayers.push(child);
      }
      if (child.children) collectInjectedBoxLayers(child);
    }
  };
  collectInjectedBoxLayers(psd);
  const exportWarnings = collectOffPagePriceWarnings(psd, [
    { layer: resolvedWholeLayer, label: 'inteiro do preço' },
    { layer: resolvedFractionLayer, label: 'centavos do preço' },
    { layer: resolveLayerByPath(psd, payload.roles.decimalLayerId), label: 'vírgula do preço' },
    {
      layer: resolveLayerByPath(psd, payload.roles.boxWholeLayerId),
      label: 'inteiro da caixa',
    },
    {
      layer: resolveLayerByPath(psd, payload.roles.boxFractionLayerId),
      label: 'centavos da caixa',
    },
    ...injectedBoxPriceLayers.map(layer => ({ layer, label: 'preço da caixa' })),
  ]);
  for (const warning of exportWarnings) {
    console.warn(`[Skalee Cartaz] ${warning}`);
  }

  let outBytes: ArrayBuffer;
  try {
    // Metadados de procedência (F-02, 2026-12-10): ÚLTIMA mutação antes de
    // gravar — registra a geometria ORIGINAL das partes e a geometria
    // final deste arquivo, para uma reimportação futura restaurar os
    // originais em vez de reaplicar o layout sobre o resultado dele.
    // Procedência do Expositor 2×2/driver (2026-12-15): se a FONTE desta
    // exportação é uma cópia preparada (registro `expositorDriver` no
    // XMP), o registro VIAJA para o arquivo gravado — a aplicação das
    // edições atuais sobre a cópia (fluxo da ação própria) não pode
    // apagar a procedência que identifica o arquivo. Arquivos sem o
    // registro seguem exatamente como antes (o campo é omitido).
    const sourceExpositorDriver = (() => {
      const meta = readSkaleeMetadataFromPsd(psd);
      return meta.status === 'ok' ? meta.metadata.expositorDriver : undefined;
    })();
    attachSkaleeMetadataToPsd(psd, {
      mode: payload.posterModel ?? (payload.hasBoxPrice ? 'caixa' : 'oferta'),
      ...collectSkaleeOriginals({
        artworkBounds: payload.artworkBounds,
        artworkTransforms: payload.artworkTransforms,
        artworkOriginalTexts: payload.artworkOriginalTexts,
        layerAdjustments: payload.layerAdjustments,
        rolesByLayerId: rolesMapFromDerivedPayload(payload.roles),
      }),
      ...(sourceExpositorDriver ? { expositorDriver: sourceExpositorDriver } : {}),
      expansion: {
        ruleVersion: PRICE_EXPANSION_RULE_VERSION,
        main: expansionPlan?.main.factor ?? 1,
        box: expansionPlan?.box.factor ?? 1,
      },
      // Cópia compatível (Ponto 3): com metadataVersion 1 o bloco sai
      // sem o registro de expansão (ver skaleePsdMetadata).
      ...(payload.metadataVersion ? { version: payload.metadataVersion } : {}),
    });
    preparePsdForWriting(psd);
    outBytes = writePsd(psd, { invalidateTextLayers: true });
  } catch (e) {
    return { ok: false, error: `Falha ao serializar PSD atualizado: ${e instanceof Error ? e.message : String(e)}`, outputPsdPath: payload.outputPsdPath };
  }

  try {
    if (payload.allowSamePath && normSrc === normDst) {
      try {
        await io.writeOutputPsd(payload.outputPsdPath + '.bak', payload.sourcePsdPath || '', new Uint8Array(rawBuffer));
      } catch {
        // backup do PSD anterior
      }
    }
    await io.writeOutputPsd(
      payload.outputPsdPath,
      payload.sourcePsdPath || '',
      new Uint8Array(outBytes),
      Boolean(payload.allowSamePath)
    );
  } catch (e) {
    return { ok: false, error: `Falha ao gravar PSD derivado: ${e instanceof Error ? e.message : String(e)}`, outputPsdPath: payload.outputPsdPath };
  }

  return {
    ok: true,
    outputPsdPath: payload.outputPsdPath,
    bytes: new Uint8Array(outBytes),
    ...(exportWarnings.length > 0 ? { warnings: exportWarnings } : {}),
    expansion: expansionPlan
      ? {
          main: { factor: expansionPlan.main.factor, pivotX: expansionPlan.main.pivotX },
          box: { factor: expansionPlan.box.factor, pivotX: expansionPlan.box.pivotX },
        }
      : null,
  };
}
