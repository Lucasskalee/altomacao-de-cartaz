/**
 * Piloto "A6 no topo da folha A4" — exportação da montagem em PSD A4
 * separado (plano §3.5; decisões D1/D4/D5/D6; critérios 1 e 3).
 *
 * - Arquivo NOVO `<nome>-montagem-a4.psd`, com a mesma guarda da
 *   conversão: nunca grava sobre o PSD-fonte; o original nunca é
 *   aberto para escrita.
 * - Canvas = a folha (210×297 mm no DPI do documento-fonte), fundo
 *   branco; conteúdo = a arte como UMA camada de imagem (D1),
 *   renderizada DIRETAMENTE no tamanho final em pixels a partir do
 *   composite nativo da fonte (uma única reamostragem — critério 1,
 *   nitidez), com a transparência da arte preservada na camada: o
 *   branco vem da folha, não é cozinhado na camada (cuidado do Lucas).
 * - Configurações de impressão 100%/sem fit pelo mecanismo da
 *   conversão (`applyRealSizePrintSettings`), importado sem alteração:
 *   como a "imagem" é a folha inteira, o arquivo nasce com escala
 *   100%, Left = 0, Top = 0.
 * - Portão de conflito (D4): com a área imprimível VALIDADA, se a arte
 *   não couber na posição/tamanho escolhidos, NADA é gravado. Sem área
 *   validada, vale a exportação de teste com o aviso "área imprimível
 *   não validada" (D6). Em todo caso, o resultado DECLARA qualquer
 *   conteúdo fora da área imprimível conhecida (ou fora da folha) —
 *   declarar é o limite da automação: nenhuma compensação silenciosa.
 * - A exportação lê o `MountingState` e NUNCA o altera.
 */

import { readPsd, writePsd, type Layer, type Psd } from 'ag-psd';
import {
  defaultDirectExportIo,
  preparePsdForWriting,
  type ScantechDirectExportIo,
} from '../scantech/directExport';
import {
  applyRealSizePrintSettings,
  type PrintPrepReport,
} from '../scantech/formatConversion';
import { colorHex } from '../psd/importer';
import type { MountingState, OverflowMm, PrintableArea } from './types';
import {
  computeOverflow,
  describeScale,
  hasOverflow,
  mountingToPixels,
  naturalSizeMm,
} from './geometry';

/** Fábrica de canvas injetável (testes); o padrão usa o DOM. */
export type MontagemCanvasFactory = (width: number, height: number) => any;

export const defaultMontagemCanvasFactory: MontagemCanvasFactory = (width, height) => {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    throw new Error('Canvas indisponível neste ambiente para renderizar a montagem.');
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
};

// ---------------------------------------------------------------------------
// Composite transparente da arte-fonte
//
// Espelha a varredura de `buildCompositeCanvasFromLayers`
// (scantech/directExport) — visibilidade propagada, opacidade, blend,
// sombra e traço — com UMA diferença deliberada: o fundo NÃO é pintado
// de branco. A camada da montagem guarda a arte com a sua
// transparência; quem põe o branco é a folha por baixo dela.
// ---------------------------------------------------------------------------

function mapBlendMode(mode: Layer['blendMode']): string {
  const supported: Record<string, string> = {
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

function applyLayerShadow(ctx: any, layer: Layer): void {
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

function hasDrawableLayers(layers: Layer[], parentVisible: boolean): boolean {
  for (const layer of layers) {
    const visible = parentVisible && !layer.hidden;
    if (!visible) continue;
    if (layer.children) {
      if (hasDrawableLayers(layer.children, visible)) return true;
      continue;
    }
    if (layer.canvas || layer.imageData) return true;
    if (layer.vectorFill?.type === 'color' && (layer.right ?? 0) > (layer.left ?? 0) && (layer.bottom ?? 0) > (layer.top ?? 0)) return true;
  }
  return false;
}

/**
 * Composite da arte no tamanho NATIVO da fonte, com fundo
 * transparente. Sem camadas desenháveis, cai para o composite gravado
 * no próprio arquivo (`psd.canvas`), como o importador faz.
 */
export function buildArtCompositeCanvas(psd: Psd, createCanvas: MontagemCanvasFactory): any | null {
  if (!psd.width || !psd.height) return null;
  if (!hasDrawableLayers(psd.children ?? [], true)) {
    return (psd as any).canvas ?? null;
  }
  try {
    const composite = createCanvas(psd.width, psd.height);
    const ctx = composite.getContext('2d');
    if (!ctx) return (psd as any).canvas ?? null;

    const drawSourceWithStroke = (source: any, left: number, top: number, layer: Layer) => {
      const alreadyStroked = Boolean((layer as any).__skaleeBitmapHasStroke);
      const activeStroke = alreadyStroked
        ? undefined
        : layer.effects?.stroke?.find(item => item.enabled !== false);
      const rawSize = activeStroke
        ? (typeof activeStroke.size === 'number' ? activeStroke.size : (activeStroke.size?.value ?? 0))
        : 0;
      const pos = activeStroke?.position ?? 'outside';
      const radius = pos === 'inside' ? 0 : Math.min(10, pos === 'center' ? rawSize / 2 : rawSize);
      if (radius >= 0.5 && source.width > 0 && source.height > 0) {
        const tint = createCanvas(source.width, source.height);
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
        if (layer.canvas) {
          applyLayerShadow(ctx, layer);
          drawSourceWithStroke(layer.canvas, left, top, layer);
        } else if (layer.imageData && layer.imageData.width > 0 && layer.imageData.height > 0) {
          const tmp = createCanvas(layer.imageData.width, layer.imageData.height);
          const tmpCtx = tmp.getContext('2d');
          if (tmpCtx) {
            const ImageDataCtor = (globalThis as any).ImageData;
            const imgData = ImageDataCtor && layer.imageData instanceof ImageDataCtor
              ? layer.imageData
              : { data: new Uint8ClampedArray(layer.imageData.data), width: layer.imageData.width, height: layer.imageData.height };
            tmpCtx.putImageData(imgData, 0, 0);
            applyLayerShadow(ctx, layer);
            drawSourceWithStroke(tmp, left, top, layer);
          }
        } else if (layer.vectorFill?.type === 'color') {
          const width = (layer.right ?? left) - left;
          const height = (layer.bottom ?? top) - top;
          if (width > 0 && height > 0) {
            applyLayerShadow(ctx, layer);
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
    return (psd as any).canvas ?? null;
  }
}

// ---------------------------------------------------------------------------
// Exportação
// ---------------------------------------------------------------------------

export interface MontagemExportRequest {
  sourcePsdPath?: string;
  sourcePsdBuffer?: ArrayBuffer;
  outputPsdPath: string;
  state: MountingState;
  printableArea: PrintableArea;
  createCanvas?: MontagemCanvasFactory;
}

export interface MontagemExportResult {
  ok: boolean;
  error?: string;
  /** Portão D4: área validada + arte que não cabe ⇒ nada foi gravado. */
  blockedByConflict?: boolean;
  outputPsdPath: string;
  bytes?: Uint8Array;
  canvasPx?: { width: number; height: number };
  layerPx?: { left: number; top: number; width: number; height: number };
  scale?: number;
  effectivePpi?: number;
  /** Critério 1: ampliação além da resolução nativa, declarada. */
  upscaleWarning?: string;
  printableAreaValidated: boolean;
  /** Decisão D6: exportação de teste, sem garantia contra corte. */
  areaWarning?: string;
  /** Declaração de transbordo (critério 3) — nunca compensado. */
  overflowsAreaMm?: OverflowMm;
  overflowsSheetMm?: OverflowMm;
  printPrep?: PrintPrepReport;
}

/** Nome sugerido da montagem (D5): `<nome>-montagem-a4.psd`. */
export function buildMontagemFileName(sourceFileName: string): string {
  const base = sourceFileName.replace(/\.psd$/i, '');
  return `${base}-montagem-a4.psd`;
}

function normalizePathKey(path: string): string {
  return path.replace(/\\/g, '/').toLowerCase();
}

function cloneImageResources(ir: Psd['imageResources'], ppi: number): Psd['imageResources'] {
  const cloned: Psd['imageResources'] = ir ? { ...ir } : {};
  if (ir?.printScale) cloned.printScale = { ...ir.printScale };
  if (ir?.printStyle) {
    cloned.printStyle = JSON.parse(JSON.stringify(ir.printStyle)) as typeof ir.printStyle;
  }
  if (ir?.windowsDevMode) cloned.windowsDevMode = ir.windowsDevMode.slice();
  if (!cloned.resolutionInfo) {
    cloned.resolutionInfo = {
      horizontalResolution: ppi,
      horizontalResolutionUnit: 'PPI',
      widthUnit: 'Inches',
      verticalResolution: ppi,
      verticalResolutionUnit: 'PPI',
      heightUnit: 'Inches',
    } as NonNullable<Psd['imageResources']>['resolutionInfo'];
  }
  return cloned;
}

export async function exportMontagemPsd(
  request: MontagemExportRequest,
  io: ScantechDirectExportIo = defaultDirectExportIo
): Promise<MontagemExportResult> {
  const { state, printableArea } = request;
  const scaleInfo = describeScale(state);
  const overflowsAreaMm = computeOverflow(state, printableArea);
  const overflowsSheetMm = computeOverflow(state, {
    leftMm: 0,
    topMm: 0,
    widthMm: state.sheet.widthMm,
    heightMm: state.sheet.heightMm,
    validated: true,
  });
  const declarations: Pick<
    MontagemExportResult,
    | 'scale'
    | 'effectivePpi'
    | 'printableAreaValidated'
    | 'areaWarning'
    | 'upscaleWarning'
    | 'overflowsAreaMm'
    | 'overflowsSheetMm'
  > = {
    scale: scaleInfo.scale,
    effectivePpi: scaleInfo.effectivePpi,
    printableAreaValidated: printableArea.validated,
    areaWarning: printableArea.validated ? undefined : 'área imprimível não validada',
    upscaleWarning: scaleInfo.upscaled
      ? `Ampliação além da resolução nativa da arte: escala de ${scaleInfo.percent.toFixed(1).replace('.', ',')}% ` +
        `com PPI efetivo ≈ ${Math.round(scaleInfo.effectivePpi)} (fonte a ${state.ppi} PPI). ` +
        'Confira a legibilidade de preços e textos pequenos no Photoshop antes de imprimir.'
      : undefined,
    overflowsAreaMm,
    overflowsSheetMm,
  };
  const fail = (error: string, extra?: Partial<MontagemExportResult>): MontagemExportResult => ({
    ok: false,
    error,
    outputPsdPath: request.outputPsdPath,
    ...declarations,
    ...extra,
  });

  // Guarda permanente: a montagem NUNCA sobrescreve o PSD-fonte.
  if (
    request.sourcePsdPath &&
    normalizePathKey(request.sourcePsdPath) === normalizePathKey(request.outputPsdPath)
  ) {
    return fail('Bloqueado por segurança: a montagem nunca sobrescreve o PSD-fonte.');
  }

  // Portão de conflito (D4): área validada + transbordo ⇒ nada é
  // gravado; reposicionar ou aceitar um tamanho menor é gesto do
  // operador. Sem área validada não há portão (D6).
  if (printableArea.validated && hasOverflow(overflowsAreaMm)) {
    return fail(
      'Exportação bloqueada: a arte não cabe na área imprimível validada nesta posição/tamanho. ' +
        'Reposicione a arte ou aceite um tamanho proporcional menor — nada foi gravado e nenhum ajuste foi aplicado.',
      { blockedByConflict: true }
    );
  }

  let rawBuffer: ArrayBuffer;
  try {
    if (request.sourcePsdBuffer) {
      rawBuffer = request.sourcePsdBuffer;
    } else if (request.sourcePsdPath) {
      rawBuffer = await io.readSourcePsd(request.sourcePsdPath);
    } else {
      return fail('PSD-fonte não informado para a montagem.');
    }
  } catch (e) {
    return fail(`Falha ao ler o PSD-fonte: ${e instanceof Error ? e.message : String(e)}`);
  }

  let sourcePsd: Psd;
  try {
    sourcePsd = readPsd(rawBuffer, { useImageData: true, throwForMissingFeatures: false });
  } catch (e) {
    return fail(`Falha ao interpretar o PSD-fonte: ${e instanceof Error ? e.message : String(e)}`);
  }
  const nat = naturalSizeMm(state);
  if (
    Math.abs(sourcePsd.width - state.artNaturalPx.width) > 0 ||
    Math.abs(sourcePsd.height - state.artNaturalPx.height) > 0
  ) {
    // O estado foi montado para outra arte: exportar misturaria
    // geometrias. Recusar é o comportamento honesto.
    return fail(
      `O PSD-fonte (${sourcePsd.width}×${sourcePsd.height} px) não corresponde à arte da montagem ` +
        `(${state.artNaturalPx.width}×${state.artNaturalPx.height} px, ${nat.widthMm.toFixed(1)}×${nat.heightMm.toFixed(1)} mm).`
    );
  }

  const createCanvas = request.createCanvas ?? defaultMontagemCanvasFactory;
  const pixels = mountingToPixels(state);

  let montage: Psd;
  let printPrep: PrintPrepReport;
  try {
    const composite = buildArtCompositeCanvas(sourcePsd, createCanvas);
    if (!composite) {
      return fail('Não foi possível compor a imagem da arte a partir do PSD-fonte.');
    }
    // Camada única renderizada DIRETAMENTE no tamanho final em px
    // (uma única reamostragem a partir do composite nativo).
    const layerCanvas = createCanvas(pixels.layer.width, pixels.layer.height);
    const layerCtx = layerCanvas.getContext('2d');
    if (!layerCtx) return fail('Canvas indisponível para renderizar a camada da montagem.');
    layerCtx.drawImage(composite, 0, 0, pixels.layer.width, pixels.layer.height);

    // Folha: fundo branco + a camada na posição — é o composite que o
    // Photoshop mostra e imprime.
    const sheetCanvas = createCanvas(pixels.canvas.width, pixels.canvas.height);
    const sheetCtx = sheetCanvas.getContext('2d');
    if (!sheetCtx) return fail('Canvas indisponível para compor a folha da montagem.');
    sheetCtx.fillStyle = '#FFFFFF';
    sheetCtx.fillRect(0, 0, pixels.canvas.width, pixels.canvas.height);
    sheetCtx.drawImage(layerCanvas, pixels.layer.left, pixels.layer.top);

    montage = {
      width: pixels.canvas.width,
      height: pixels.canvas.height,
      colorMode: 3,
      bitsPerChannel: 8,
      imageResources: cloneImageResources(sourcePsd.imageResources, state.ppi),
      children: [
        {
          name: 'Arte (montagem)',
          left: pixels.layer.left,
          top: pixels.layer.top,
          right: pixels.layer.left + pixels.layer.width,
          bottom: pixels.layer.top + pixels.layer.height,
          canvas: layerCanvas,
        },
      ],
      canvas: sheetCanvas,
    } as unknown as Psd;

    // 100%/sem fit: a "imagem" é a folha inteira ⇒ Left = 0, Top = 0.
    printPrep = applyRealSizePrintSettings(montage, {
      imageWidthMm: state.sheet.widthMm,
      ppi: state.ppi,
    });
  } catch (e) {
    return fail(`Falha ao montar o PSD da montagem: ${e instanceof Error ? e.message : String(e)}`);
  }

  let outBytes: ArrayBuffer;
  try {
    preparePsdForWriting(montage);
    outBytes = writePsd(montage);
  } catch (e) {
    return fail(`Falha ao serializar o PSD da montagem: ${e instanceof Error ? e.message : String(e)}`);
  }

  try {
    await io.writeOutputPsd(
      request.outputPsdPath,
      request.sourcePsdPath || '',
      new Uint8Array(outBytes),
      false
    );
  } catch (e) {
    return fail(`Falha ao gravar o PSD da montagem: ${e instanceof Error ? e.message : String(e)}`);
  }

  return {
    ok: true,
    outputPsdPath: request.outputPsdPath,
    bytes: new Uint8Array(outBytes),
    canvasPx: pixels.canvas,
    layerPx: pixels.layer,
    printPrep,
    ...declarations,
  };
}
