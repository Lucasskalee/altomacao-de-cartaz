/**
 * Conversão de formato de cartazes de PSD importado (2026-12-12).
 *
 * Plano aprovado: ~/workspace/plano-conversao-a6-a5-2026-12-12/
 * PLANO-CONVERSAO-A6-A5.md (decisões D1–D7 do Lucas). Diagnóstico de
 * origem: a troca de formato do editor só mudava o RÓTULO do papel em
 * `document.layout` — o PSD exportado nascia sempre com o canvas do
 * PSD-fonte, porque nenhuma função reescalava a arte.
 *
 * Esta é a correção, ADITIVA: uma ação explícita e separada,
 * "Converter formato…", que produz uma CÓPIA do PSD já nascida no
 * formato-alvo. O arquivo-fonte nunca é tocado; o fluxo de salvamento
 * aprovado (Salvar = só PSD; Salvar projeto = só .skcartaz) não muda;
 * nenhuma regra de layout de modalidade é alterada — a conversão é uma
 * operação de CANVAS (geometria), não de composição.
 *
 * Política geométrica (D1/D2/D3):
 * - canvas-fonte MEDIDO no PSD real (nunca presumido de "A6"/"A5");
 * - canvas-alvo = tabela de formatos do app × DPI do documento
 *   (a mesma fórmula de checkPosterResolution, generalizada do 300 fixo
 *   para o DPI real; o DPI é PRESERVADO, nunca forçado);
 * - fator UNIFORME f = min(fx, fy) — nunca anisotrópico (distorceria
 *   textos/sombras), nunca corte (preencher pela largura cortaria o
 *   bloco de preço ancorado na base); a sobra vira margem CENTRADA,
 *   dividida dos dois lados, e nasce branca no composite (D6).
 *
 * A cópia grava, nos metadados v2, os originais JÁ convertidos (canvas e
 * originais viajam juntos — a lição do Sintoma 2 do diagnóstico) e um
 * registro `conversion` com o retrato pré-conversão (D7), que sustenta a
 * volta guiada "Restaurar formato original" sem recomputar fator.
 */

import { readPsd, writePsd, type Layer, type Psd } from 'ag-psd';
import type { PosterFormatConfig } from '../formatos/types';
import { getFormatDimensionsMm } from '../formatos/service';
import {
  buildCompositeCanvasFromLayers,
  collectSkaleeOriginals,
  defaultDirectExportIo,
  preparePsdForWriting,
  renderTextLayerToBitmap,
  type ArtworkPartBounds,
  type PsdLayerAdjustmentSpec,
  type ScantechDirectExportIo,
} from './directExport';
import {
  attachSkaleeMetadataToPsd,
  cloneSkaleeSourcePrintSettings,
  type SkaleeBox,
  type SkaleeFormatConversionRecord,
  type SkaleeOriginalEntry,
  type SkaleeSourcePrintSettings,
  type SkaleeTransform6,
  type SkaleeVirtualPart,
} from './skaleePsdMetadata';

// ---------------------------------------------------------------------------
// Plano de conversão (funções puras)
// ---------------------------------------------------------------------------

export type FormatConversionPlan = {
  sourceCanvas: { width: number; height: number };
  targetCanvas: { width: number; height: number };
  /** DPI do documento (preservado — decisão D3). */
  ppi: number;
  fx: number;
  fy: number;
  /** Fator uniforme aplicado: min(fx, fy) — decisão D1. */
  factor: number;
  /** Tamanho da arte após a escala uniforme. */
  scaledWidth: number;
  scaledHeight: number;
  /** Deslocamento de centralização (a sobra dividida dos dois lados). */
  offsetX: number;
  offsetY: number;
  /** Canvas-alvo idêntico ao canvas atual: nada a converter. */
  isNoop: boolean;
};

export function computeConversionPlan(
  sourceCanvas: { width: number; height: number },
  targetConfig: PosterFormatConfig,
  ppi: number
): FormatConversionPlan {
  const mm = getFormatDimensionsMm(targetConfig);
  const safePpi = Number.isFinite(ppi) && ppi > 0 ? ppi : 72;
  const targetCanvas = {
    width: Math.max(1, Math.round((mm.width / 25.4) * safePpi)),
    height: Math.max(1, Math.round((mm.height / 25.4) * safePpi)),
  };
  const fx = targetCanvas.width / sourceCanvas.width;
  const fy = targetCanvas.height / sourceCanvas.height;
  const factor = Math.min(fx, fy);
  const scaledWidth = Math.round(factor * sourceCanvas.width);
  const scaledHeight = Math.round(factor * sourceCanvas.height);
  return {
    sourceCanvas: { ...sourceCanvas },
    targetCanvas,
    ppi: safePpi,
    fx,
    fy,
    factor,
    scaledWidth,
    scaledHeight,
    offsetX: Math.round((targetCanvas.width - scaledWidth) / 2),
    offsetY: Math.round((targetCanvas.height - scaledHeight) / 2),
    isNoop:
      targetCanvas.width === sourceCanvas.width &&
      targetCanvas.height === sourceCanvas.height,
  };
}

/**
 * Plano da VOLTA ao formato original: a inversa exata do plano gravado
 * no registro — fator 1/f e deslocamento −o/f, sem recalcular nada a
 * partir de rótulos de formato. Os ORIGINAIS da volta não vêm deste
 * plano: vêm do registro, bit a bit (ver convertPsdFormatDirect).
 */
export function computeRestorePlan(record: SkaleeFormatConversionRecord): FormatConversionPlan {
  const factor = 1 / record.factor;
  return {
    sourceCanvas: { ...record.toCanvas },
    targetCanvas: { ...record.fromCanvas },
    ppi: record.ppi,
    fx: factor,
    fy: factor,
    factor,
    scaledWidth: record.fromCanvas.width,
    scaledHeight: record.fromCanvas.height,
    offsetX: -record.offsetX / record.factor,
    offsetY: -record.offsetY / record.factor,
    isNoop: false,
  };
}

// ---------------------------------------------------------------------------
// Mapeamento geométrico (funções puras) — p' = f·p + o, mesmo f nos 2 eixos
// ---------------------------------------------------------------------------

export function mapPointWithPlan(x: number, y: number, plan: FormatConversionPlan): { x: number; y: number } {
  return {
    x: plan.factor * x + plan.offsetX,
    y: plan.factor * y + plan.offsetY,
  };
}

export function mapBoxWithPlan(box: SkaleeBox, plan: FormatConversionPlan): SkaleeBox {
  return {
    left: Math.round(plan.factor * box.left + plan.offsetX),
    top: Math.round(plan.factor * box.top + plan.offsetY),
    right: Math.round(plan.factor * box.right + plan.offsetX),
    bottom: Math.round(plan.factor * box.bottom + plan.offsetY),
  };
}

export function mapTransformWithPlan(
  transform: SkaleeTransform6,
  plan: FormatConversionPlan
): SkaleeTransform6 {
  const [a, b, c, d, tx, ty] = transform;
  const f = plan.factor;
  return [f * a, f * b, f * c, f * d, f * tx + plan.offsetX, f * ty + plan.offsetY];
}

/**
 * Ajuste manual sob a conversão: dx/dy são deslocamentos em px do canvas
 * (escalam com ele); scale/scaleX/scaleY/rotação são adimensionais/ângulo
 * e ficam INTOCADOS — ajuste manual nunca é normalizado nem removido.
 * origBounds/origTransform (a geometria original pareada ao ajuste) são
 * mapeados como os demais originais.
 */
export function mapAdjustmentSpecWithPlan(
  spec: PsdLayerAdjustmentSpec,
  plan: FormatConversionPlan
): PsdLayerAdjustmentSpec {
  return {
    ...spec,
    dx: Math.round(spec.dx * plan.factor),
    dy: Math.round(spec.dy * plan.factor),
    ...(spec.origBounds ? { origBounds: mapBoxWithPlan(spec.origBounds, plan) } : {}),
    ...(spec.origTransform
      ? { origTransform: mapTransformWithPlan(spec.origTransform, plan) }
      : {}),
  };
}

/** Aplica o mapeamento aos três mapas de geometria do artwork. */
export function mapArtworkGeometryForConversion(
  input: {
    artworkBounds?: Record<string, ArtworkPartBounds>;
    artworkTransforms?: Record<string, SkaleeTransform6>;
    layerAdjustments?: Record<string, PsdLayerAdjustmentSpec>;
  },
  plan: FormatConversionPlan
): {
  artworkBounds: Record<string, ArtworkPartBounds>;
  artworkTransforms: Record<string, SkaleeTransform6>;
  layerAdjustments: Record<string, PsdLayerAdjustmentSpec>;
} {
  const artworkBounds: Record<string, ArtworkPartBounds> = {};
  for (const [layerId, box] of Object.entries(input.artworkBounds ?? {})) {
    artworkBounds[layerId] = mapBoxWithPlan(box, plan);
  }
  const artworkTransforms: Record<string, SkaleeTransform6> = {};
  for (const [layerId, transform] of Object.entries(input.artworkTransforms ?? {})) {
    if (Array.isArray(transform) && transform.length === 6) {
      artworkTransforms[layerId] = mapTransformWithPlan(transform, plan);
    }
  }
  const layerAdjustments: Record<string, PsdLayerAdjustmentSpec> = {};
  for (const [layerId, spec] of Object.entries(input.layerAdjustments ?? {})) {
    layerAdjustments[layerId] = mapAdjustmentSpecWithPlan(spec, plan);
  }
  return { artworkBounds, artworkTransforms, layerAdjustments };
}

// ---------------------------------------------------------------------------
// Aplicação sobre o PSD (cópia profunda lida dos bytes da fonte)
// ---------------------------------------------------------------------------

function createConversionCanvas(width: number, height: number): any | null {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return null;
  }
  try {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, width);
    canvas.height = Math.max(1, height);
    return canvas;
  } catch {
    return null;
  }
}

/** Redesenha um bitmap no novo tamanho com suavização de alta qualidade. */
function scaleCanvasBitmap(source: any, newWidth: number, newHeight: number): any | null {
  if (!source || newWidth < 1 || newHeight < 1) return null;
  const out = createConversionCanvas(newWidth, newHeight);
  if (!out) return null;
  try {
    const ctx = out.getContext?.('2d');
    if (!ctx || typeof ctx.drawImage !== 'function') return null;
    ctx.imageSmoothingEnabled = true;
    if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, newWidth, newHeight);
    return out;
  } catch {
    return null;
  }
}

function imageDataToCanvas(imageData: { data: Uint8ClampedArray; width: number; height: number }): any | null {
  const out = createConversionCanvas(imageData.width, imageData.height);
  if (!out) return null;
  try {
    const ctx = out.getContext?.('2d');
    if (!ctx || typeof ctx.putImageData !== 'function') return null;
    const img =
      typeof ImageData !== 'undefined' && imageData instanceof ImageData
        ? imageData
        : new (ImageData as any)(
            new Uint8ClampedArray(imageData.data),
            imageData.width,
            imageData.height
          );
    ctx.putImageData(img, 0, 0);
    return out;
  } catch {
    return null;
  }
}

function scaleEffectMeasure(value: unknown, factor: number): unknown {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.round(value * factor * 100) / 100;
  }
  if (
    value &&
    typeof value === 'object' &&
    typeof (value as { value?: unknown }).value === 'number' &&
    Number.isFinite((value as { value: number }).value)
  ) {
    // Mesmo critério do precedente da faixa da caixa (directExport):
    // medidas {value} de efeito são inteiras em px.
    return { ...(value as object), value: Math.round((value as { value: number }).value * factor) };
  }
  return value;
}

/**
 * Efeitos de camada sob a conversão: distância e tamanho da sombra e
 * tamanho do traço escalam com o canvas (ângulo e demais propriedades
 * intactos) — mesmo critério do transplante de camadas da faixa da caixa.
 */
function scaleLayerEffects(layer: Layer, factor: number): void {
  const effects = (layer as any).effects as
    | { dropShadow?: unknown; stroke?: unknown }
    | undefined;
  if (!effects) return;
  const scaleList = (list: unknown, apply: (item: any) => void): void => {
    if (Array.isArray(list)) list.forEach(apply);
    else if (list && typeof list === 'object') apply(list);
  };
  scaleList(effects.dropShadow, item => {
    if ('distance' in item) item.distance = scaleEffectMeasure(item.distance, factor);
    if ('size' in item) item.size = scaleEffectMeasure(item.size, factor);
  });
  scaleList(effects.stroke, item => {
    if ('size' in item) item.size = scaleEffectMeasure(item.size, factor);
  });
}

function setMappedBounds(layer: Layer, plan: FormatConversionPlan): SkaleeBox {
  const mapped = mapBoxWithPlan(
    {
      left: layer.left ?? 0,
      top: layer.top ?? 0,
      right: layer.right ?? 0,
      bottom: layer.bottom ?? 0,
    },
    plan
  );
  layer.left = mapped.left;
  layer.top = mapped.top;
  layer.right = mapped.right;
  layer.bottom = mapped.bottom;
  return mapped;
}

/** Reescala o bitmap da camada para o tamanho da caixa dada (se houver). */
function rescaleLayerBitmap(layer: Layer, targetBox: SkaleeBox): void {
  const newWidth = targetBox.right - targetBox.left;
  const newHeight = targetBox.bottom - targetBox.top;
  if (newWidth < 1 || newHeight < 1) return;
  let source: any = (layer as any).canvas ?? null;
  if (!source && (layer as any).imageData && (layer as any).imageData.width > 0) {
    source = imageDataToCanvas((layer as any).imageData);
  }
  if (!source) return;
  if (source.width === newWidth && source.height === newHeight) return;
  const scaled = scaleCanvasBitmap(source, newWidth, newHeight);
  if (scaled) {
    (layer as any).canvas = scaled;
    delete (layer as any).imageData;
  }
}

function mapMaskGeometry(layer: Layer, plan: FormatConversionPlan): void {
  for (const key of ['mask', 'realMask'] as const) {
    const mask = (layer as any)[key] as
      | { left?: number; top?: number; right?: number; bottom?: number; canvas?: any }
      | undefined;
    if (!mask) continue;
    if (
      typeof mask.left === 'number' &&
      typeof mask.top === 'number' &&
      typeof mask.right === 'number' &&
      typeof mask.bottom === 'number'
    ) {
      const mapped = mapBoxWithPlan(
        { left: mask.left, top: mask.top, right: mask.right, bottom: mask.bottom },
        plan
      );
      if (mask.canvas) {
        const scaled = scaleCanvasBitmap(
          mask.canvas,
          Math.max(1, mapped.right - mapped.left),
          Math.max(1, mapped.bottom - mapped.top)
        );
        if (scaled) mask.canvas = scaled;
      }
      mask.left = mapped.left;
      mask.top = mapped.top;
      mask.right = mapped.right;
      mask.bottom = mapped.bottom;
    }
  }
}

function vectorKnotBox(layer: Layer): SkaleeBox | null {
  const paths = (layer as any).vectorMask?.paths as
    | Array<{ knots?: Array<{ points?: number[] }> }>
    | undefined;
  if (!paths || paths.length === 0) return null;
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  let found = false;
  for (const path of paths) {
    for (const knot of path.knots ?? []) {
      const points = knot.points ?? [];
      for (let i = 0; i + 1 < points.length; i += 2) {
        found = true;
        if (points[i] < left) left = points[i];
        if (points[i] > right) right = points[i];
        if (points[i + 1] < top) top = points[i + 1];
        if (points[i + 1] > bottom) bottom = points[i + 1];
      }
    }
  }
  if (!found) return null;
  return {
    left: Math.round(left),
    top: Math.round(top),
    right: Math.round(right),
    bottom: Math.round(bottom),
  };
}

function convertLayer(layer: Layer, plan: FormatConversionPlan): void {
  scaleLayerEffects(layer, plan.factor);
  if (layer.children) {
    for (const child of layer.children) convertLayer(child, plan);
  }

  const textTransform = (layer as any).text?.transform as number[] | undefined;
  const hasTextTransform = Boolean(
    (layer as any).text && Array.isArray(textTransform) && textTransform.length === 6
  );
  if (hasTextTransform) {
    // Texto: re-renderizado do transform TySh REESCALADO pelo caminho
    // existente — nasce nítido no tamanho novo, sem interpolação de
    // bitmap (o elemento comercial crítico não passa por drawImage).
    (layer as any).text.transform = mapTransformWithPlan(
      textTransform as SkaleeTransform6,
      plan
    );
    setMappedBounds(layer, plan);
    renderTextLayerToBitmap(
      layer,
      (layer as any).text.text ?? '',
      plan.targetCanvas.width,
      plan.targetCanvas.height
    );
    mapMaskGeometry(layer, plan);
    return;
  }

  const paths = (layer as any).vectorMask?.paths as
    | Array<{ knots?: Array<{ points?: number[] }> }>
    | undefined;
  if (paths && paths.length > 0) {
    // Forma vetorial: os nós são coordenadas absolutas de canvas —
    // mapeados um a um; os bounds derivam dos nós (mesma convenção de
    // layerFinalGeometryBox/updateBoundsFromVectorMask).
    for (const path of paths) {
      for (const knot of path.knots ?? []) {
        const points = knot.points;
        if (!Array.isArray(points)) continue;
        for (let i = 0; i + 1 < points.length; i += 2) {
          points[i] = plan.factor * points[i] + plan.offsetX;
          points[i + 1] = plan.factor * points[i + 1] + plan.offsetY;
        }
      }
    }
    const knotBox = vectorKnotBox(layer);
    if (knotBox) {
      rescaleLayerBitmap(layer, knotBox);
      layer.left = knotBox.left;
      layer.top = knotBox.top;
      layer.right = knotBox.right;
      layer.bottom = knotBox.bottom;
    } else {
      const mapped = setMappedBounds(layer, plan);
      rescaleLayerBitmap(layer, mapped);
    }
    mapMaskGeometry(layer, plan);
    return;
  }

  // Raster (e texto sem transform): bitmap reescalado + bounds mapeados.
  const mapped = mapBoxWithPlan(
    {
      left: layer.left ?? 0,
      top: layer.top ?? 0,
      right: layer.right ?? 0,
      bottom: layer.bottom ?? 0,
    },
    plan
  );
  rescaleLayerBitmap(layer, mapped);
  layer.left = mapped.left;
  layer.top = mapped.top;
  layer.right = mapped.right;
  layer.bottom = mapped.bottom;
  mapMaskGeometry(layer, plan);
}

/**
 * Aplica o plano a um PSD já lido dos bytes da fonte (a leitura É a
 * cópia profunda: o objeto é novo e o arquivo em disco não é tocado).
 * Muta `psd`: canvas-alvo, geometria de todas as camadas e composite
 * reconstruído (as faixas de margem nascem com o fundo branco do
 * composite — decisão D6).
 */
export function applyConversionToPsd(psd: Psd, plan: FormatConversionPlan): void {
  psd.width = plan.targetCanvas.width;
  psd.height = plan.targetCanvas.height;
  for (const layer of psd.children ?? []) convertLayer(layer, plan);
  const composite = buildCompositeCanvasFromLayers(psd);
  if (composite) {
    (psd as any).canvas = composite;
    delete (psd as any).imageData;
  } else {
    delete (psd as any).canvas;
    delete (psd as any).imageData;
  }
}

// ---------------------------------------------------------------------------
// Configurações de impressão gravadas (image resources 1062/1083)
// ---------------------------------------------------------------------------
//
// Ajuste aprovado pelo Lucas em 2026-12-12, POSTERIOR ao plano D1–D7.
// Os PSDs da loja carregam as configurações de impressão do Photoshop:
// 1062 PrintScale (style, x, y em polegadas, scale) e 1083 PrintStyle
// (descritor: pagePosition, Left/Top em pontos — a 'Distance' do
// descritor — e Scl). As posições são offsets do canto superior
// esquerdo da ÁREA IMPRIMÍVEL (é nesse referencial que o "Center Image"
// do Photoshop centraliza "in the printable area", manuais Adobe
// CS3–CS6; no fixture, y = 0 e x = 1,25 pol ≈ centrado nesse
// referencial). Até aqui a conversão os preservava byte a byte, SEM
// ajuste: a escala gravada era calibrada para o canvas ANTIGO — no
// fixture, 139,95% era o que levava a arte de ~A6 (149,86 mm) à altura
// do A5 (209,74 mm) na impressão; sobre o canvas A5, a mesma escala a
// levaria a ~1,4× A5.
//
// Comportamento ÚNICO (decisão do Lucas, 2026-12-12, que REMOVEU por
// completo o ajuste ÷f que dividia a escala gravada pelo fator): a
// cópia nasce pronta para imprimir no Photoshop em TAMANHO REAL —
// escala 100%, fit desligado (style 'user defined'), Top = 0 (topo
// da área imprimível) e Left CALCULADO para centrar a imagem na
// horizontal sobre a mídia gravada no DevMode da própria cópia
// (nunca uma constante). A configuração explícita substitui inclusive
// um estilo calculado pelo Photoshop ('centered'/'size to fit')
// gravado na fonte: é o preço de a cópia nascer pronta — e o retrato
// pré-ajuste no registro permite à volta restaurar o estilo original
// byte a byte. Se a posição não puder ser calculada com segurança
// (sem blocos de impressão, mídia desconhecida ou imagem maior que
// a mídia), ela fica VERBATIM e o resultado expõe o ajuste manual no
// CS6 (fallback obrigatório) — posição chutada nunca é gravada.
//
// Os blocos 1082 (PrintInformation — impressora/cores/prova), 1011
// (PrintFlags — marcas booleanas) e 10000 (PrintFlagsInfo — sangria,
// zero no fixture) não carregam escala/posição da imagem: nunca são
// alterados. O 1085 (WindowsDevMode) só é LIDO, para a mídia — nunca
// reescrito (é blob do driver; no fixture, dmScale = 100 inativo, ou
// seja, puro page setup). EXCEÇÃO PONTUAL (2026-12-16, autorizada
// pelo Lucas, SÓ na cópia do Expositor 2×2/driver): o campo
// dmPaperSize do DEVMODE é gravado para A3 por
// `setDevModePaperSize` — um único campo padrão do Windows, com
// todos os demais bytes do bloco (inclusive os privados do driver)
// byte a byte idênticos; a conversão comum e a montagem continuam
// sem tocar no 1085. O cropRect do 1083 fica intocado: está
// dormente (cropWhenPrinting = false) e sua semântica é de recorte do
// documento, não de posição na folha. O retrato pré-ajuste vai para o
// registro `conversion` (sourcePrintSettings) e a volta o restaura.

export type PrintPrepReport = {
  /** Preparação única da conversão: 'realSize' (tamanho real). */
  mode: 'realSize';
  /** A escala gravada foi alterada (fixada em 100%). */
  scaleAdjusted: boolean;
  scaleBefore?: number;
  scaleAfter?: number;
  /** A posição calculada foi gravada. */
  positionWritten: boolean;
  /** Posição NÃO gravada (verbatim) — ver manualSteps. */
  positionFallback: boolean;
  /** Largura da mídia usada no cálculo (mm), quando conhecida. */
  mediaWidthMm?: number;
  /** Left gravado (mm), quando a posição foi calculada. */
  leftMm?: number;
  /** Ajuste manual no CS6, quando a posição caiu no fallback. */
  manualSteps?: string;
  warnings: string[];
};

/** Retrato dos blocos 1062/1083 do PSD como lido (null = nenhum bloco). */
export function snapshotSourcePrintSettings(psd: Psd): SkaleeSourcePrintSettings | null {
  const ir = psd.imageResources;
  if (!ir || (!ir.printScale && !ir.printStyle)) return null;
  return {
    printScale: ir.printScale
      ? {
          style: ir.printScale.style ?? 'centered',
          x: ir.printScale.x ?? 0,
          y: ir.printScale.y ?? 0,
          scale: ir.printScale.scale ?? 0,
        }
      : null,
    printStyle: ir.printStyle
      ? (JSON.parse(JSON.stringify(ir.printStyle)) as SkaleeSourcePrintSettings['printStyle'])
      : null,
  };
}

/**
 * Restaura os blocos 1062/1083 do retrato (volta guiada): os valores
 * voltam do registro e a serialização do ag-psd sobre os mesmos
 * valores reproduz os bytes originais. Bloco registrado como `null`
 * (não existia na fonte) é removido.
 */
export function restoreSourcePrintSettings(
  psd: Psd,
  snapshot: SkaleeSourcePrintSettings
): void {
  const ir = (psd.imageResources ??= {});
  const cloned = cloneSkaleeSourcePrintSettings(snapshot);
  if (cloned.printScale) {
    ir.printScale = cloned.printScale as NonNullable<typeof ir.printScale>;
  } else {
    delete ir.printScale;
  }
  if (cloned.printStyle) {
    ir.printStyle = cloned.printStyle as NonNullable<typeof ir.printStyle>;
  } else {
    delete ir.printStyle;
  }
}

// --- Mídia (folha) a partir do WindowsDevMode (1085) — somente leitura ---

export type PrintMediaInfo = {
  /** Largura da folha (mm), na orientação gravada. */
  paperWidthMm: number;
  /** Altura da folha (mm), na orientação gravada. */
  paperHeightMm: number;
  source: 'devmode-fields' | 'paper-size-table';
  /** Escala do driver (Page Setup): 100 = neutra. */
  driverScale: number;
  /** Bit DM_SCALE ativo no DEVMODE. */
  driverScaleActive: boolean;
};

const DM_PAPERLENGTH = 0x0004;
const DM_PAPERWIDTH = 0x0008;
const DM_SCALE_BIT = 0x0010;

/** Tamanhos nomeados do Windows (retrato, mm) — reserva quando o
 * DEVMODE não traz dmPaperWidth/dmPaperLength explícitos. */
const PAPER_SIZE_TABLE_MM: Record<number, { width: number; height: number }> = {
  1: { width: 215.9, height: 279.4 }, // Letter
  5: { width: 215.9, height: 355.6 }, // Legal
  8: { width: 297, height: 420 }, // A3
  9: { width: 210, height: 297 }, // A4
  11: { width: 148, height: 210 }, // A5
  13: { width: 182, height: 257 }, // B5 (JIS)
  70: { width: 105, height: 148 }, // A6
};

/**
 * Lê a mídia do DEVMODE gravado. O DEVMODE Unicode fica após um
 * prefixo do Photoshop (12 B no fixture); a base é LOCALIZADA por
 * validação estrita (versão, dmSize, campos de papel sãos) — nunca
 * presumida. Retorna null quando nada valida: mídia desconhecida.
 */
export function readPrintMediaFromDevMode(
  devMode: Uint8Array | undefined
): PrintMediaInfo | null {
  if (!devMode || devMode.length < 100) return null;
  const view = new DataView(devMode.buffer, devMode.byteOffset, devMode.byteLength);
  for (let base = 0; base <= 64 && base + 100 <= devMode.length; base += 1) {
    const specVersion = view.getUint16(base + 64, true);
    if (specVersion !== 0x0400 && specVersion !== 0x0401) continue;
    const dmSize = view.getUint16(base + 68, true);
    if (dmSize < 188 || dmSize > 512 || base + dmSize > devMode.length) continue;
    const fields = view.getUint32(base + 72, true);
    const orientation = view.getInt16(base + 76, true);
    const paperSize = view.getInt16(base + 78, true);
    const driverScale = view.getInt16(base + 84, true);
    let widthMm: number | undefined;
    let heightMm: number | undefined;
    let source: PrintMediaInfo['source'] | undefined;
    if (fields & DM_PAPERWIDTH && fields & DM_PAPERLENGTH) {
      const w10 = view.getInt16(base + 82, true);
      const l10 = view.getInt16(base + 80, true);
      if (w10 >= 500 && w10 <= 12000 && l10 >= 500 && l10 <= 12000) {
        widthMm = w10 / 10;
        heightMm = l10 / 10;
        source = 'devmode-fields';
      }
    }
    if (widthMm === undefined || heightMm === undefined) {
      const named = PAPER_SIZE_TABLE_MM[paperSize];
      if (!named) continue;
      widthMm = orientation === 2 ? named.height : named.width;
      heightMm = orientation === 2 ? named.width : named.height;
      source = 'paper-size-table';
    }
    return {
      paperWidthMm: widthMm,
      paperHeightMm: heightMm,
      source: source!,
      driverScale,
      driverScaleActive: Boolean(fields & DM_SCALE_BIT),
    };
  }
  return null;
}

// --- Tamanho do papel no DEVMODE (1085) — escrita de UM campo ---------
//
// Adição de 2026-12-16 (autorizada pelo Lucas) para a cópia do
// Expositor 2×2/driver nascer com a "configuração de impressão
// pronta": além da escala/posição (1062/1083), o TAMANHO DO PAPEL
// gravado no arquivo passa a ser A3. O DEVMODE é um blob do driver e
// a regra histórica é nunca reescrevê-lo; a exceção é cirúrgica:
// apenas o campo padrão `dmPaperSize` (int16 no deslocamento 78 do
// DEVMODE, layout público do Windows) é alterado, sobre uma CÓPIA do
// bloco — todos os outros bytes, inclusive os privados do driver
// (onde mora, por exemplo, o "Multi pg"/2x2 Pôster da Epson, que
// continua sendo ajuste manual no driver), ficam byte a byte
// idênticos. A base do DEVMODE dentro do bloco é localizada pela
// MESMA validação estrita da leitura (versão + dmSize íntegro +
// campo dentro dos limites); sem bloco ou sem validação, nada é
// tocado e o chamador reporta o passo manual restante.

/** DMPAPER_A3 — código padrão do Windows para a folha A3. */
export const DMPAPER_A3 = 8;

/** Deslocamento do campo dmPaperSize dentro do DEVMODE. */
const DM_PAPERSIZE_OFFSET = 78;

/**
 * Localiza a base do DEVMODE dentro do bloco 1085 (que pode trazer
 * um prefixo do Photoshop), validando versão e dmSize. Retorna null
 * quando nada valida — mesmo critério conservador da leitura.
 */
export function locateDevModeBase(devMode: Uint8Array | undefined): number | null {
  if (!devMode || devMode.length < 100) return null;
  const view = new DataView(devMode.buffer, devMode.byteOffset, devMode.byteLength);
  for (let base = 0; base <= 64 && base + 100 <= devMode.length; base += 1) {
    const specVersion = view.getUint16(base + 64, true);
    if (specVersion !== 0x0400 && specVersion !== 0x0401) continue;
    const dmSize = view.getUint16(base + 68, true);
    if (dmSize < 188 || dmSize > 512 || base + dmSize > devMode.length) continue;
    // O campo dmPaperSize (int16) precisa caber no DEVMODE declarado.
    if (DM_PAPERSIZE_OFFSET + 2 > dmSize) continue;
    return base;
  }
  return null;
}

export type DevModePaperSizeResult = {
  /** O campo dmPaperSize foi gravado no bloco da cópia. */
  written: boolean;
  /** Valor encontrado antes da gravação (quando havia DEVMODE válido). */
  paperSizeBefore?: number;
  /** Motivo honesto quando nada foi gravado. */
  reason?: string;
};

/**
 * Grava SOMENTE o campo dmPaperSize do DEVMODE (1085) do PSD —
 * nenhum outro byte do bloco muda. Sem bloco ou com bloco inválido,
 * retorna `written: false` com o motivo, sem tocar em nada.
 */
export function setDevModePaperSize(psd: Psd, paperSize: number): DevModePaperSizeResult {
  const ir = psd.imageResources;
  const devMode = ir?.windowsDevMode;
  if (!devMode) {
    return { written: false, reason: 'o arquivo não traz o bloco de configurações da impressora (DEVMODE)' };
  }
  const base = locateDevModeBase(devMode);
  if (base === null) {
    return { written: false, reason: 'o DEVMODE gravado no arquivo não pôde ser validado com segurança' };
  }
  const view = new DataView(devMode.buffer, devMode.byteOffset, devMode.byteLength);
  const paperSizeBefore = view.getInt16(base + DM_PAPERSIZE_OFFSET, true);
  const next = new Uint8Array(devMode);
  new DataView(next.buffer).setInt16(base + DM_PAPERSIZE_OFFSET, paperSize, true);
  ir!.windowsDevMode = next;
  return { written: true, paperSizeBefore };
}

// --- Preparação única: imprimir em tamanho real ---

const MM_PER_INCH = 25.4;
const POINTS_PER_INCH = 72;
const DISTANCE_UNITS = new Set([
  'Millimeters',
  'Centimeters',
  'Inches',
  'Points',
  'Picas',
  'Pixels',
  'Distance',
]);

function mmToPrintUnits(mm: number, units: string, ppi: number): number {
  switch (units) {
    case 'Millimeters':
      return mm;
    case 'Centimeters':
      return mm / 10;
    case 'Inches':
      return mm / MM_PER_INCH;
    case 'Picas':
      return (mm / MM_PER_INCH) * 6;
    case 'Pixels':
      return (mm / MM_PER_INCH) * ppi;
    case 'Points':
    case 'Distance':
    default:
      // 'Distance' do descritor é expressa em pontos (fixture: Left 90
      // no 1083 = x 1,25 pol no 1062).
      return (mm / MM_PER_INCH) * POINTS_PER_INCH;
  }
}

function printUnitsValue(
  mm: number,
  preferredUnits: string | undefined,
  ppi: number
): { value: number; units: string } {
  const units =
    preferredUnits && DISTANCE_UNITS.has(preferredUnits) ? preferredUnits : 'Distance';
  return { value: mmToPrintUnits(mm, units, ppi), units };
}

function buildRealSizeManualSteps(
  reason: string,
  imageWidthMm: number,
  media: PrintMediaInfo | null
): string {
  const img = imageWidthMm.toFixed(1).replace('.', ',');
  const base =
    `A posição de impressão não foi gravada (${reason}) e ficou como estava no arquivo. ` +
    `Para imprimir esta cópia em tamanho real no Photoshop (CS6): Arquivo → Imprimir; ` +
    `em "Posição e Tamanho", desmarque "Centralizar Imagem" e "Ajustar à Mídia"; ` +
    `defina Escala = 100%, Superior = 0 e Esquerda = (largura da folha − ${img} mm) ÷ 2`;
  if (!media) return `${base}.`;
  const leftCm = ((media.paperWidthMm - imageWidthMm) / 20).toFixed(2).replace('.', ',');
  return `${base} — na folha gravada neste arquivo (${media.paperWidthMm} mm de largura), Esquerda = ${leftCm} cm.`;
}

/**
 * Grava na cópia a configuração "imprimir em tamanho real": escala
 * 100%, fit desligado, Top = 0 e Left calculado para centrar a imagem
 * na horizontal sobre a mídia do DevMode. Sem mídia conhecida, com
 * imagem maior que a mídia ou sem nenhum bloco de impressão, a
 * POSIÇÃO fica verbatim (fallback) e o relatório traz o ajuste manual;
 * a escala ainda vai a 100% quando ela é viva (estilo explícito).
 */
export function applyRealSizePrintSettings(
  psd: Psd,
  input: {
    imageWidthMm: number;
    ppi: number;
    /**
     * Exigência de mídia (aditivo, 2026-12-15 — preparação do Expositor
     * 2×2/driver): quando presente, a posição calculada só é gravada se
     * a mídia lida do DEVMODE for a folha exigida (retrato, tolerância
     * de 1 mm); fora dela, o resultado é o fallback atual (posição
     * verbatim + checklist), com o motivo nomeando a folha esperada.
     * Ausente (conversão comum e montagem), o comportamento é o de sempre.
     */
    requireMedia?: { widthMm: number; heightMm: number; label: string };
    /**
     * Folha-alvo FORÇADA (aditivo, 2026-12-16 — cópia do Expositor
     * 2×2/driver com a "configuração de impressão pronta", autorizada
     * pelo Lucas): quando presente, a posição calculada é gravada
     * para ESTA folha, mesmo que a mídia lida do DEVMODE seja outra
     * (ou ilegível) — a cópia É esta folha por construção, então a
     * exigência do `requireMedia` não se aplica; a divergência com a
     * folha gravada vira um aviso no relatório, não um fallback. Sem
     * blocos de impressão (1062/1083), o fallback continua: nenhum
     * bloco é inventado. Ausente, o comportamento é o de sempre.
     */
    targetMedia?: { widthMm: number; heightMm: number; label: string };
    /**
     * Sincronizar `printStyle.resolution` com o PPI do arquivo ao gravar
     * a posição (aditivo, 2026-12-15): a preparação do Expositor muda o
     * PPI do documento, e o descritor 1083 carrega a resolução junto.
     * A conversão comum nunca muda o PPI — por isso o padrão é NÃO tocar.
     */
    syncStyleResolution?: boolean;
  }
): PrintPrepReport {
  const warnings: string[] = [];
  const ir = psd.imageResources;
  const media = readPrintMediaFromDevMode(ir?.windowsDevMode);
  if (media?.driverScaleActive && media.driverScale !== 100) {
    warnings.push(
      `A escala da configuração de página do driver está em ${media.driverScale}% (Page Setup) e foi preservada; confira para não somar escalas.`
    );
  }
  const scaleBefore = ir?.printScale?.scale ?? ir?.printStyle?.scale;
  const fallback = (reason: string): PrintPrepReport => {
    // Posição verbatim; a escala só é fixada onde ela é VIVA (estilo
    // explícito) — trocar o estilo ativaria x/y dormentes, o que
    // mudaria a posição gravada, e isso o fallback proíbe.
    let scaleAdjusted = false;
    if (ir) {
      const explicitStyle = ir.printScale
        ? ir.printScale.style === 'user defined'
        : ir.printStyle?.pagePosition === 'PgPs.userDefined';
      if (explicitStyle) {
        if (ir.printScale && typeof ir.printScale.scale === 'number') {
          ir.printScale.scale = 1;
          scaleAdjusted = true;
        }
        if (ir.printStyle && typeof ir.printStyle.scale === 'number') {
          ir.printStyle.scale = 1;
          scaleAdjusted = true;
        }
      }
    }
    return {
      mode: 'realSize',
      scaleAdjusted,
      scaleBefore,
      scaleAfter: scaleAdjusted ? 1 : scaleBefore,
      positionWritten: false,
      positionFallback: true,
      mediaWidthMm: media?.paperWidthMm,
      manualSteps: buildRealSizeManualSteps(reason, input.imageWidthMm, media),
      warnings,
    };
  };

  if (!ir || (!ir.printScale && !ir.printStyle)) {
    return fallback('o arquivo não traz blocos de impressão gravados');
  }
  // Largura EFETIVA da mídia para o cálculo da posição: a folha do
  // DEVMODE, ou a folha-alvo forçada (targetMedia) quando o chamador
  // garante que a cópia É aquela folha — nesse caso a mídia gravada
  // divergente não bloqueia a gravação; ela vira aviso no relatório.
  let calcMediaWidthMm: number;
  if (input.targetMedia) {
    calcMediaWidthMm = input.targetMedia.widthMm;
    if (
      media &&
      (Math.abs(media.paperWidthMm - input.targetMedia.widthMm) > 1 ||
        Math.abs(media.paperHeightMm - input.targetMedia.heightMm) > 1)
    ) {
      warnings.push(
        `A folha gravada no arquivo era ${media.paperWidthMm} × ${media.paperHeightMm} mm; a posição de impressão foi gravada para ${input.targetMedia.label}, que é a folha desta cópia.`
      );
    }
  } else {
    if (!media) {
      return fallback('a folha (mídia) gravada no arquivo não pôde ser lida com segurança');
    }
    if (input.requireMedia) {
      const mediaMatches =
        Math.abs(media.paperWidthMm - input.requireMedia.widthMm) <= 1 &&
        Math.abs(media.paperHeightMm - input.requireMedia.heightMm) <= 1 &&
        media.paperHeightMm >= media.paperWidthMm;
      if (!mediaMatches) {
        return fallback(
          `a folha gravada no arquivo não é ${input.requireMedia.label} — a posição não foi forçada sobre a folha errada`
        );
      }
    }
    calcMediaWidthMm = media.paperWidthMm;
  }
  if (input.imageWidthMm > calcMediaWidthMm + 0.5) {
    return fallback('a imagem em tamanho real é mais larga que a folha gravada');
  }

  const leftMm = (calcMediaWidthMm - input.imageWidthMm) / 2;
  ir.printScale = {
    style: 'user defined',
    x: leftMm / MM_PER_INCH,
    y: 0,
    scale: 1,
  } as NonNullable<typeof ir.printScale>;
  if (!ir.printStyle) {
    // Companheiro do 1062: só os campos desta configuração + a
    // resolução do documento; os demais saem dos padrões do próprio
    // escritor do ag-psd (marcas desligadas, fundo branco).
    ir.printStyle = {
      pagePosition: 'PgPs.userDefined',
      scale: 1,
      left: printUnitsValue(leftMm, 'Distance', input.ppi),
      top: { value: 0, units: 'Distance' },
      resolution: { value: input.ppi, units: 'Pixels' },
      vectorData: true,
    } as NonNullable<typeof ir.printStyle>;
  } else {
    ir.printStyle.pagePosition = 'PgPs.userDefined';
    ir.printStyle.scale = 1;
    ir.printStyle.left = printUnitsValue(
      leftMm,
      ir.printStyle.left?.units,
      input.ppi
    ) as NonNullable<typeof ir.printStyle>['left'];
    ir.printStyle.top = printUnitsValue(
      0,
      ir.printStyle.top?.units,
      input.ppi
    ) as NonNullable<typeof ir.printStyle>['top'];
    if (input.syncStyleResolution) {
      // O documento mudou de PPI (preparação do Expositor): o descritor
      // passa a declarar a resolução NOVA, coerente com o ResolutionInfo.
      ir.printStyle.resolution = { value: input.ppi, units: 'Pixels' };
    }
  }
  return {
    mode: 'realSize',
    scaleAdjusted: true,
    scaleBefore,
    scaleAfter: 1,
    positionWritten: true,
    positionFallback: false,
    mediaWidthMm: calcMediaWidthMm,
    leftMm,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Orquestração: ler fonte → converter → gravar cópia (nunca a fonte)
// ---------------------------------------------------------------------------

export type FormatConversionRequest = {
  sourcePsdPath?: string;
  sourcePsdBuffer?: ArrayBuffer;
  outputPsdPath: string;
  /** Modo/modelo gravado nos metadados ('oferta' | 'caixa' | ...). */
  mode: string;
  /** Conversão nova: formato-alvo escolhido na ação. */
  targetConfig?: PosterFormatConfig;
  /** Rótulo do formato de origem (ex.: 'A6') para o registro. */
  fromPaper?: string;
  /** Rótulo do formato-alvo para o registro (padrão: targetConfig.paper). */
  toPaper?: string;
  /** DPI do documento (padrão: o resolutionInfo do PSD-fonte). */
  ppi?: number;
  artworkBounds?: Record<string, ArtworkPartBounds>;
  artworkTransforms?: Record<string, SkaleeTransform6>;
  artworkOriginalTexts?: Record<string, string>;
  layerAdjustments?: Record<string, PsdLayerAdjustmentSpec>;
  rolesByLayerId?: Map<string, string>;
  /**
   * Volta guiada: quando presente, `targetConfig` é ignorado e a
   * conversão é a inversa do registro — originais restaurados DELE,
   * bit a bit, e o arquivo resultante NÃO carrega registro novo.
   */
  restoreFrom?: SkaleeFormatConversionRecord | null;
};

export type FormatConversionResult = {
  ok: boolean;
  error?: string;
  /** A arte já está no formato-alvo: nenhum arquivo foi gerado. */
  noop?: boolean;
  outputPsdPath: string;
  bytes?: Uint8Array;
  plan?: FormatConversionPlan;
  /** Resultado da preparação de impressão (tamanho real). */
  printPrep?: PrintPrepReport;
};

function normalizePathKey(path: string): string {
  return path.replace(/\\/g, '/').toLowerCase();
}

export async function convertPsdFormatDirect(
  request: FormatConversionRequest,
  io: ScantechDirectExportIo = defaultDirectExportIo
): Promise<FormatConversionResult> {
  const fail = (error: string, extra?: Partial<FormatConversionResult>): FormatConversionResult => ({
    ok: false,
    error,
    outputPsdPath: request.outputPsdPath,
    ...extra,
  });

  // Guarda permanente: a conversão NUNCA sobrescreve o PSD-fonte.
  if (
    request.sourcePsdPath &&
    normalizePathKey(request.sourcePsdPath) === normalizePathKey(request.outputPsdPath)
  ) {
    return fail('Bloqueado por segurança: a conversão nunca sobrescreve o PSD-fonte.');
  }

  let rawBuffer: ArrayBuffer;
  try {
    if (request.sourcePsdBuffer) {
      rawBuffer = request.sourcePsdBuffer;
    } else if (request.sourcePsdPath) {
      rawBuffer = await io.readSourcePsd(request.sourcePsdPath);
    } else {
      return fail('PSD-fonte não informado para a conversão.');
    }
  } catch (e) {
    return fail(`Falha ao ler o PSD-fonte: ${e instanceof Error ? e.message : String(e)}`);
  }

  let psd: Psd;
  try {
    psd = readPsd(rawBuffer, { throwForMissingFeatures: false });
  } catch (e) {
    return fail(`Falha ao interpretar o PSD-fonte: ${e instanceof Error ? e.message : String(e)}`);
  }

  const ppi =
    request.ppi ??
    psd.imageResources?.resolutionInfo?.horizontalResolution ??
    72;

  let plan: FormatConversionPlan;
  let originals: SkaleeOriginalEntry[];
  let virtualParts: SkaleeVirtualPart[];
  let conversionRecord: SkaleeFormatConversionRecord | null = null;

  if (request.restoreFrom) {
    const record = request.restoreFrom;
    if (psd.width !== record.toCanvas.width || psd.height !== record.toCanvas.height) {
      return fail(
        `O arquivo atual (${psd.width}×${psd.height}) não é a cópia convertida registrada (${record.toCanvas.width}×${record.toCanvas.height}); a volta guiada não se aplica.`
      );
    }
    plan = computeRestorePlan(record);
    originals = record.sourceOriginals.map(entry => ({
      layerId: entry.layerId,
      role: entry.role,
      bounds: { ...entry.originalBounds },
      transform: entry.originalTransform ? [...entry.originalTransform] : null,
      adjustment: entry.adjustment ? { ...entry.adjustment } : null,
      originalText: entry.originalText,
    }));
    virtualParts = (record.sourceVirtualParts ?? []).map(part => ({
      ...part,
      bounds: { ...part.bounds },
      adjustment: part.adjustment ? { ...part.adjustment } : null,
    }));
  } else {
    if (!request.targetConfig) return fail('Formato-alvo não informado para a conversão.');
    plan = computeConversionPlan(
      { width: psd.width, height: psd.height },
      request.targetConfig,
      ppi
    );
    if (plan.isNoop) {
      return fail('A arte já está neste formato; nenhum arquivo foi gerado.', {
        noop: true,
        plan,
      });
    }
    const rolesByLayerId = request.rolesByLayerId ?? new Map<string, string>();
    // Retrato PRÉ-conversão (para o registro) e originais CONVERTIDOS
    // (para os metadados da cópia) saem da mesma coleta, sobre os mapas
    // crus e sobre os mapas mapeados, respectivamente.
    const sourceCollected = collectSkaleeOriginals({
      artworkBounds: request.artworkBounds,
      artworkTransforms: request.artworkTransforms,
      artworkOriginalTexts: request.artworkOriginalTexts,
      layerAdjustments: request.layerAdjustments,
      rolesByLayerId,
    });
    const mapped = mapArtworkGeometryForConversion(
      {
        artworkBounds: request.artworkBounds,
        artworkTransforms: request.artworkTransforms,
        layerAdjustments: request.layerAdjustments,
      },
      plan
    );
    const convertedCollected = collectSkaleeOriginals({
      artworkBounds: mapped.artworkBounds,
      artworkTransforms: mapped.artworkTransforms,
      artworkOriginalTexts: request.artworkOriginalTexts,
      layerAdjustments: mapped.layerAdjustments,
      rolesByLayerId,
    });
    originals = convertedCollected.originals;
    virtualParts = convertedCollected.virtualParts;
    conversionRecord = {
      fromPaper: request.fromPaper ?? '',
      toPaper: request.toPaper ?? request.targetConfig.paper,
      fromCanvas: { width: psd.width, height: psd.height },
      toCanvas: { ...plan.targetCanvas },
      ppi: plan.ppi,
      factor: plan.factor,
      offsetX: plan.offsetX,
      offsetY: plan.offsetY,
      convertedAt: new Date().toISOString(),
      sourceOriginals: sourceCollected.originals.map(entry => ({
        layerId: entry.layerId,
        role: entry.role,
        originalBounds: { ...entry.bounds },
        originalTransform: entry.transform ? [...entry.transform] : null,
        originalText: entry.originalText ?? null,
        adjustment: entry.adjustment ? { ...entry.adjustment } : null,
      })),
      ...(sourceCollected.virtualParts.length > 0
        ? { sourceVirtualParts: sourceCollected.virtualParts }
        : {}),
      // Retrato dos blocos de impressão PRÉ-ajuste (a volta os restaura
      // byte a byte). Só quando a fonte tem ao menos um dos blocos.
      ...(() => {
        const printSettings = snapshotSourcePrintSettings(psd);
        return printSettings ? { sourcePrintSettings: printSettings } : {};
      })(),
    };
  }

  applyConversionToPsd(psd, plan);

  // Preparação das configurações de impressão gravadas (2026-12-12):
  // na volta, os blocos voltam do retrato do registro; na ida, a
  // cópia é SEMPRE preparada em tamanho real (o ÷f foi removido por
  // decisão do Lucas — ver o cabeçalho da seção de impressão).
  let printPrep: PrintPrepReport | undefined;
  if (request.restoreFrom) {
    if (request.restoreFrom.sourcePrintSettings) {
      restoreSourcePrintSettings(psd, request.restoreFrom.sourcePrintSettings);
    }
  } else {
    printPrep = applyRealSizePrintSettings(psd, {
      imageWidthMm: (plan.targetCanvas.width / plan.ppi) * MM_PER_INCH,
      ppi: plan.ppi,
    });
  }

  let outBytes: ArrayBuffer;
  try {
    // Metadados por último, como em toda exportação: originais (já
    // convertidos, ou os do registro na volta) + registro de conversão
    // apenas na ida. Sem registro, o arquivo da volta volta a ser "o
    // original" do ponto de vista geométrico.
    attachSkaleeMetadataToPsd(psd, {
      mode: request.mode,
      originals,
      virtualParts,
      ...(conversionRecord ? { conversion: conversionRecord } : {}),
    });
    preparePsdForWriting(psd);
    outBytes = writePsd(psd, { invalidateTextLayers: true });
  } catch (e) {
    return fail(`Falha ao serializar o PSD convertido: ${e instanceof Error ? e.message : String(e)}`);
  }

  try {
    await io.writeOutputPsd(
      request.outputPsdPath,
      request.sourcePsdPath || '',
      new Uint8Array(outBytes),
      false
    );
  } catch (e) {
    return fail(`Falha ao gravar o PSD convertido: ${e instanceof Error ? e.message : String(e)}`);
  }

  return {
    ok: true,
    outputPsdPath: request.outputPsdPath,
    bytes: new Uint8Array(outBytes),
    plan,
    ...(printPrep ? { printPrep } : {}),
  };
}
