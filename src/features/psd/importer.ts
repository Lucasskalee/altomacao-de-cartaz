import { readPsd, type ColorMode, type Layer, type Psd, type RGB, type RGBA, type FRGB, type CMYK, type Grayscale } from 'ag-psd';
import type { ImportedArtwork, ImportedBoxRole, ImportedLayerInfo, ImportedPricePart, ImportedPriceRole, ImportedRole, ImportedTextRole, PosterTemplateModel } from '../cartazes/types';
import { normalizeValidityTransform, resolveFontFamily, resolveFontWeight } from '../../components/editor/importedRenderer';
import {
  checkSkaleePartConsistency,
  readSkaleeMetadataFromPsd,
  type SkaleeFormatConversionRecord,
  type SkaleeMetadataReadResult,
  type SkaleeStoredAdjustment,
} from '../scantech/skaleePsdMetadata';
import type { ImportedArtworkProvenance } from '../cartazes/types';

export const PSD_COLOR_MODE = {
  Bitmap: 0,
  Grayscale: 1,
  Indexed: 2,
  RGB: 3,
  CMYK: 4,
  Multichannel: 7,
  Duotone: 8,
  Lab: 9,
} as const;

export const PSD_MAX_BYTES = 80 * 1024 * 1024;
export type PsdRoleMap = Partial<Record<ImportedPriceRole, string>>;
export type PsdTemplateRoleMap = Partial<Record<ImportedTextRole, string>>;
export type PsdBoxRoleMap = Partial<Record<ImportedBoxRole, string>>;
export type PsdProductMetadata = { name: string; complement: string; unit: string; price: string; validityText: string };
export type PsdAnalysis = {
  fileName: string; sourcePath?: string | null; hash: string; width: number; height: number; resolutionPpi: number;
  originalPreview: string; layers: ImportedLayerInfo[]; suggested: PsdRoleMap; metadata: PsdProductMetadata; warnings: string[];
  psd: Psd; runtime: Map<string, Layer>;
  templateSuggested?: PsdTemplateRoleMap;
  boxSuggested?: PsdBoxRoleMap;
  detectedModel?: PosterTemplateModel;
  compositeSynthesized?: boolean;
  /** Metadados versionados do Skalee gravados no XMP (F-02, 2026-12-10). */
  skaleeMetadata?: SkaleeMetadataReadResult;
};

export function detectPosterModel(layers: ImportedLayerInfo[]): PosterTemplateModel {
  const hasVencimento = layers.some(l =>
    l.visible && /vencimento|pr[oó]ximo\s+ao\s+vencimento|n[aã]o\s+efetuamos\s+a\s+troca/i.test(l.text ?? l.name)
  );
  if (hasVencimento) return 'vencimento';
  const hasCaixa = layers.some(l =>
    l.visible && /caixa\s+com|fardo\s+com|und\b/i.test(l.text ?? l.name)
  );
  if (hasCaixa) return 'caixa';
  return 'oferta';
}

export function isCompositeSolidBlackOrEmpty(canvas?: HTMLCanvasElement): boolean {
  if (!canvas || !canvas.width || !canvas.height) return true;
  const isDomCanvas = typeof HTMLCanvasElement !== 'undefined' && canvas instanceof HTMLCanvasElement;
  try {
    let data: Uint8ClampedArray | undefined;
    if (isDomCanvas && typeof document !== 'undefined' && typeof document.createElement === 'function') {
      const sample = document.createElement('canvas');
      sample.width = 32;
      sample.height = 32;
      const sampleCtx = sample.getContext('2d');
      if (sampleCtx && typeof sampleCtx.drawImage === 'function' && typeof sampleCtx.getImageData === 'function') {
        sampleCtx.clearRect?.(0, 0, 32, 32);
        sampleCtx.drawImage(canvas, 0, 0, 32, 32);
        data = sampleCtx.getImageData(0, 0, 32, 32)?.data;
      }
    }
    if (!data) {
      const ctx = (canvas as any).getContext?.('2d');
      if (ctx && typeof ctx.getImageData === 'function') {
        const sw = Math.min(canvas.width, 64);
        const sh = Math.min(canvas.height, 64);
        data = ctx.getImageData(0, 0, sw, sh)?.data;
      }
    }
    if (!data || data.length < 4) return false;
    let allBlackOpaque = true;
    let allTransparent = true;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const a = data[i + 3];
      if (a > 2) allTransparent = false;
      if (!(r <= 3 && g <= 3 && b <= 3 && a >= 250)) allBlackOpaque = false;
      if (!allBlackOpaque && !allTransparent) return false;
    }
    if (allBlackOpaque) return true;
    return isDomCanvas && allTransparent;
  } catch {
    return false;
  }
}

function hasDrawableVisibleLayers(layers: Layer[], parentVisible = true): boolean {
  for (const layer of layers) {
    const visible = parentVisible && !layer.hidden;
    if (!visible) continue;
    if (layer.children) {
      if (hasDrawableVisibleLayers(layer.children, visible)) return true;
      continue;
    }
    if (layer.canvas || layer.imageData) return true;
    if (layer.vectorFill?.type === 'color' && (layer.right ?? 0) > (layer.left ?? 0) && (layer.bottom ?? 0) > (layer.top ?? 0)) {
      return true;
    }
    if (layer.text?.text?.trim()) return true;
  }
  return false;
}

function canvasWithWhiteBackground(sourceCanvas: HTMLCanvasElement): string {
  if (typeof document === 'undefined') return sourceCanvas.toDataURL('image/png');
  const canvas = document.createElement('canvas');
  canvas.width = sourceCanvas.width;
  canvas.height = sourceCanvas.height;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    if (typeof ctx.fillRect === 'function') {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    if (typeof ctx.drawImage === 'function') {
      ctx.drawImage(sourceCanvas, 0, 0);
    }
    return canvas.toDataURL('image/png');
  }
  return sourceCanvas.toDataURL('image/png');
}

function composeFullPreviewFromLayers(psd: Psd): string {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    if (psd.canvas) return psd.canvas.toDataURL('image/png');
    throw new Error('Canvas indisponível para compor a prévia do PSD.');
  }
  const canvas = document.createElement('canvas');
  canvas.width = psd.width;
  canvas.height = psd.height;
  const context = canvas.getContext('2d');
  if (!context) {
    if (psd.canvas) return psd.canvas.toDataURL('image/png');
    throw new Error('Canvas indisponível para compor a prévia do PSD.');
  }
  if (typeof context.fillRect === 'function') {
    context.fillStyle = '#FFFFFF';
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  drawLayers(context, psd.children ?? [], '', new Set(), true, true);
  return canvas.toDataURL('image/png');
}

export async function analyzePsd(bytes: ArrayBuffer, fileName: string, sourcePath: string | null = null): Promise<PsdAnalysis> {
  if (bytes.byteLength < 26 || bytes.byteLength > PSD_MAX_BYTES) throw new Error('O PSD deve ter entre 26 bytes e 80 MB.');
  const signature = new TextDecoder('ascii').decode(bytes.slice(0, 4));
  if (signature !== '8BPS') throw new Error('Arquivo inválido: assinatura PSD não encontrada.');
  let psd: Psd;
  try {
    psd = readPsd(bytes, { skipThumbnail: true, skipLinkedFilesData: true, totalMemoryLimit: 512 * 1024 * 1024, throwForMissingFeatures: false });
  } catch (error) { throw new Error(`Não foi possível interpretar o PSD: ${String(error)}`); }
  if (psd.width < 1 || psd.height < 1 || psd.width > 10_000 || psd.height > 10_000) throw new Error('Dimensões PSD fora do limite de 10.000 × 10.000 px.');
  const supportedColorModes: number[] = [
    PSD_COLOR_MODE.RGB, // 3
    PSD_COLOR_MODE.CMYK, // 4
    PSD_COLOR_MODE.Grayscale, // 1
    PSD_COLOR_MODE.Indexed, // 2
  ];
  if (psd.colorMode !== undefined && !supportedColorModes.includes(psd.colorMode)) {
    const modeName =
      psd.colorMode === PSD_COLOR_MODE.Bitmap
        ? 'Bitmap'
        : psd.colorMode === PSD_COLOR_MODE.Multichannel
        ? 'Multichannel'
        : psd.colorMode === PSD_COLOR_MODE.Duotone
        ? 'Duotone'
        : psd.colorMode === PSD_COLOR_MODE.Lab
        ? 'Lab'
        : `Código ${psd.colorMode}`;
    throw new Error(`Modo de cor não suportado (${modeName}). Utilize arquivos PSD nos modos RGB, CMYK ou Tons de Cinza.`);
  }
  const supportedBits = [8, 16, 32];
  if (psd.bitsPerChannel !== undefined && !supportedBits.includes(psd.bitsPerChannel)) {
    throw new Error(`Profundidade de cor (${psd.bitsPerChannel} bits por canal) não suportada. Utilize PSD com 8 ou 16 bits por canal.`);
  }
  const runtime = new Map<string, Layer>();
  const layers: ImportedLayerInfo[] = [];
  flatten(psd.children ?? [], 0, '', true, runtime, layers);
  if (layers.length > 300) throw new Error('O PSD excede o limite de 300 camadas.');
  const hasDrawableLayers = hasDrawableVisibleLayers(psd.children ?? [], true);
  if (!psd.canvas && !hasDrawableLayers) {
    throw new Error('O PSD não contém uma composição visual utilizável.');
  }
  const compositeSynthesized = Boolean((!psd.canvas || isCompositeSolidBlackOrEmpty(psd.canvas)) && hasDrawableLayers);
  const originalPreview = compositeSynthesized
    ? composeFullPreviewFromLayers(psd)
    : canvasWithWhiteBackground(psd.canvas!);
  const suggested = suggest(layers);
  const metadata = extractMetadata(layers, suggested);
  const warnings: string[] = [];
  if (psd.colorMode === PSD_COLOR_MODE.CMYK) {
    warnings.push('O PSD original está em CMYK (padrão gráfico de impressão); a prévia foi convertida automaticamente para RGB com preservação visual.');
  } else if (psd.colorMode === PSD_COLOR_MODE.Grayscale) {
    warnings.push('O PSD original está em Tons de Cinza (Grayscale).');
  }
  if (psd.bitsPerChannel && psd.bitsPerChannel > 8) {
    warnings.push(`O PSD possui alta fidelidade de cor (${psd.bitsPerChannel} bits por canal) e foi adaptado para visualização.`);
  }
  const ratio = psd.width / psd.height, a5 = 148 / 210;
  if (Math.abs(ratio - a5) / a5 > .005) warnings.push('A proporção difere do A5; será aplicado encaixe proporcional com margens, sem distorção.');
  if (!suggested.whole || !suggested.fraction) warnings.push('Confirme manualmente as camadas de reais e centavos.');
  if (!metadata.price) warnings.push('O preço original não pôde ser reconhecido automaticamente nas camadas. Informe o preço e confirme o mapeamento.');
  const resolutionPpi = psd.imageResources?.resolutionInfo?.horizontalResolution ?? 72;
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(value => value.toString(16).padStart(2,'0')).join('');
  const templateSuggested = suggestTemplateLayers(layers, suggested);
  const boxSuggested = suggestBoxLayers(layers, suggested);
  const detectedModel = detectPosterModel(layers);
  // Procedência (F-02): um PSD exportado pelo próprio Skalee Cartaz traz
  // metadados versionados no XMP com a geometria ORIGINAL das partes; a
  // restauração acontece em buildArtwork, após a checagem de consistência
  // por parte. Metadado incompatível degrada para "PSD externo" + aviso.
  const skaleeMetadata = readSkaleeMetadataFromPsd(psd);
  if (skaleeMetadata.status === 'incompatible') {
    warnings.push(`Metadados do Skalee Cartaz ilegíveis neste PSD (${skaleeMetadata.reason}); o arquivo foi tratado como PSD externo, sem restauração de geometria.`);
  }
  return { fileName, sourcePath, hash, width: psd.width, height: psd.height, resolutionPpi, originalPreview, layers, suggested, metadata, warnings, psd, runtime, templateSuggested, boxSuggested, detectedModel, compositeSynthesized, skaleeMetadata };
}

function flatten(source: Layer[], depth: number, prefix: string, parentVisible: boolean, runtime: Map<string, Layer>, result: ImportedLayerInfo[]) {
  source.forEach((layer, index) => {
    const id = prefix ? `${prefix}.${index}` : String(index);
    const visible = parentVisible && !layer.hidden;
    runtime.set(id, layer);
    const bounds = { left: layer.left ?? 0, top: layer.top ?? 0, right: layer.right ?? 0, bottom: layer.bottom ?? 0 };
    const type = layer.children ? 'group' : layer.text ? 'text' : layer.vectorFill || layer.vectorStroke ? 'vector' : layer.canvas ? 'raster' : 'empty';
    const baseStyle = layer.text?.style;
    const runStyle = layer.text?.styleRuns?.[0]?.style;
    const fontName = baseStyle?.font?.name ?? runStyle?.font?.name;
    result.push({ id, name: layer.name || `Camada ${index + 1}`, type, visible, depth, bounds, text: layer.text?.text?.trim() || undefined, font: fontName });
    if (layer.children) flatten(layer.children, depth + 1, id, visible, runtime, result);
  });
}

function suggest(layers: ImportedLayerInfo[]): PsdRoleMap {
  const visible = layers.filter(layer => layer.visible);
  const byText = (pattern: RegExp) => visible.find(layer => pattern.test(layer.text?.trim() ?? ''))?.id;

  // Detecta se existe divisória ou seção de caixa fechada / atacado
  const boxLayer = visible.find(l => /caixa\s+com|fardo\s+com/i.test(l.text ?? l.name));
  const boxDivider = visible.find(l => /rectangle\s*2\s*c[oó]pia/i.test(l.name));
  const boxCutoffY = boxDivider ? boxDivider.bounds.top : boxLayer ? boxLayer.bounds.top : Infinity;

  const fractionRuleId =
    visible.find(layer => layer.bounds.top < boxCutoffY && /rectangle\s*3|linha.*cent|cent.*linha/i.test(layer.name))?.id ??
    visible.find(layer => /rectangle\s*3|linha.*cent|cent.*linha/i.test(layer.name))?.id;

  const decimalCandidates = visible.filter(layer => layer.text?.trim() === ',' || /^,\s*c[oó]pia/i.test(layer.name) || /^\.\s*c[oó]pia/i.test(layer.name));
  const decimalId =
    decimalCandidates.find(l => l.bounds.top < boxCutoffY)?.id ??
    byText(/^,$/);

  const validityPattern = /(oferta\s+v[aá]lida|v[aá]lid[ao]\s+at[eé]|v[aá]lid[ao]\s+de\b|promo[cç][aã]o\s+v[aá]lida)/i;
  const validityId =
    visible.find(layer => layer.type === 'text' && validityPattern.test(layer.text ?? layer.name))?.id ??
    visible.find(layer => layer.type === 'text' && /\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/.test(layer.text ?? '') && layer.bounds.top > 900)?.id;

  const allNumeric = visible.filter(layer => {
    if (layer.id === decimalId || layer.id === fractionRuleId || layer.id === validityId) return false;
    const text = (layer.text ?? layer.name ?? '').trim();
    return /^\d{1,3}$/.test(text);
  });

  // Filtra candidatos numéricos do Preço Unitário Principal (ficam acima da linha/seção da caixa)
  let unitNumeric = allNumeric.filter(l => l.bounds.top < boxCutoffY);
  if (unitNumeric.length < 2 && allNumeric.length >= 2) {
    const sortedByTop = [...allNumeric].sort((a, b) => a.bounds.top - b.bounds.top);
    const medianTop = (sortedByTop[0].bounds.top + sortedByTop[sortedByTop.length - 1].bounds.top) / 2;
    if (allNumeric.length >= 4) {
      unitNumeric = allNumeric.filter(l => l.bounds.top <= medianTop + 50);
    } else {
      unitNumeric = allNumeric;
    }
  }

  if (unitNumeric.length >= 2) {
    // Em cartazes, os Reais (parte inteira) ficam à esquerda e os Centavos (2 dígitos) ficam à direita
    const sortedByLeft = [...unitNumeric].sort((a, b) => {
      const centerA = (a.bounds.left + a.bounds.right) / 2;
      const centerB = (b.bounds.left + b.bounds.right) / 2;
      if (Math.abs(centerA - centerB) > 10) return centerA - centerB;
      const heightA = a.bounds.bottom - a.bounds.top;
      const heightB = b.bounds.bottom - b.bounds.top;
      return heightB - heightA;
    });
    const wholeCandidate = sortedByLeft[0];
    const fractionCandidate =
      sortedByLeft.slice(1).find(layer => {
        const text = (layer.text ?? layer.name ?? '').trim();
        const sameBand = Math.abs(layer.bounds.top - wholeCandidate.bounds.top) < 350;
        return /^\d{2}$/.test(text) && sameBand;
      }) ??
      sortedByLeft.slice(1).find(layer => /^\d{2}$/.test((layer.text ?? layer.name ?? '').trim())) ??
      sortedByLeft[1];

    return {
      whole: wholeCandidate?.id,
      fraction: fractionCandidate?.id,
      decimal: decimalId,
      fractionRule: fractionRuleId,
      validity: validityId,
    };
  }

  return {
    whole: byText(/^\d{1,3}$/),
    fraction:
      visible.find(layer => /^\d{2}$/.test(layer.text?.trim() ?? '') && layer.id !== byText(/^\d{1,3}$/))?.id ??
      visible.find(layer => /^\d{2}$/.test(layer.name))?.id,
    decimal: decimalId,
    fractionRule: fractionRuleId,
    validity: validityId,
  };
}

const VENCIMENTO_FOOTER_PATTERN =
  /^(?:vencimento|item\s+pr[oó]ximo\s+ao\s+vencimento|n[aã]o\s+efetuamos\s+a\s+troca)\b/i;

const MEAT_OR_FOOD_COMPLEMENT_PATTERN =
  /^(?:SU[IÍ]NO|BOVINO|FRANGO|AVE|PEIXE|COSTELA|ALCATRA|PICANHA|BISTECA|LOMBO|PERNIL|COXA|PEITO|FIL[EÉ]|AC[EÉ]M|PATINHO|PALETA|FRALDINHA|CUPIM|MO[IÍ]DA|LINGUI[CÇ]A|SALSICHA|INTEGRAL|DESNATADO|SEMIDESNATADO|LIGHT|ZERO|TRADICIONAL|ORIGINAL|NATURAL|SABORES|MISTO|DOCE|SALGADO|EXTRA|ESPECIAL|CL[AÁ]SSICO|CLASSICO|PREMIUM)$/i;

const PACKAGING_UNIT_TOKEN =
  '(?:KG|GR|G|ML|LT|LTS|L|UNID|UNIDADE|UND|UN|PCT|CX|FD|FARDO|BDJ|BANDEJA|MA[CÇ]O|DZ|D[UÚ]ZIA|P[CÇ]|PE[CÇ]A|POTE|SACH[EÊ]|TP|PACK|GF|GARRAFA|SC|SACO|LATA|PET|LONG\\s*NECK|VIDRO|BISNAGA|REFIL|FRASCO|ROLO|CADA)';

const PACKAGING_STANDALONE_PATTERN = new RegExp(
  `^(?:-?\\s*\\d+(?:[.,]\\d+)?\\s*(?:X\\s*\\d+(?:[.,]\\d+)?\\s*)?(?:KG|GR|G|ML|LT|LTS|L|CM|M|MM|UNID|UNIDADE|UND|UN|PCT|CX|FD|BDJ|DZ|P[CÇ])\\.?|-?\\s*(?:${PACKAGING_UNIT_TOKEN})\\.?|(?:LATA|PET|PCT|CX|SC|BDJ|TP|POTE|SACH[EÊ]|FRASCO|GF|GARRAFA|FD|FARDO|PACK|LONG\\s*NECK)\\s*(?:C\\/\\s*\\d+|\\d+(?:[.,]\\d+)?\\s*(?:X\\s*\\d+(?:[.,]\\d+)?\\s*)?(?:KG|GR|G|ML|LT|LTS|L|UNID|UND|UN)?)\\.?|(?:CX\\s*)?C\\/\\s*\\d+\\s*(?:UNID|UND|UN|G|GR|KG|ML|L)?\\.?|\\d+(?:[.,]\\d+)?\\s*CM\\s*X\\s*\\d+(?:[.,]\\d+)?\\s*(?:M|CM)\\.?)$`,
  'i'
);

export function isVencimentoFooterText(raw: string): boolean {
  return VENCIMENTO_FOOTER_PATTERN.test(raw.trim());
}

export function isPackagingText(raw: string): boolean {
  const text = raw.replace(/\s+/g, ' ').trim();
  if (!text || text.length > 24) return false;
  if (MEAT_OR_FOOD_COMPLEMENT_PATTERN.test(text)) return false;
  if (isVencimentoFooterText(text)) return false;
  if (/^\d{1,2}\/\d{1,2}(?:\/\d{2,4})?$/.test(text)) return false;
  return PACKAGING_STANDALONE_PATTERN.test(text);
}

export function suggestTemplateLayers(
  layers: ImportedLayerInfo[],
  priceRoles: PsdRoleMap
): PsdTemplateRoleMap {
  const excluded = new Set(Object.values(priceRoles).filter(Boolean) as string[]);

  const wholeLayer = priceRoles.whole ? layers.find(l => l.id === priceRoles.whole) : undefined;
  const fractionLayer = priceRoles.fraction ? layers.find(l => l.id === priceRoles.fraction) : undefined;
  const boxLayer = layers.find(l => l.visible && /caixa\s+com|fardo\s+com/i.test(l.text ?? l.name));
  const boxDivider = layers.find(l => l.visible && /rectangle\s*2\s*c[oó]pia/i.test(l.name));
  const boxCutoffY = boxDivider ? boxDivider.bounds.top : boxLayer ? boxLayer.bounds.top : Infinity;

  const inferredHeight = Math.max(
    1,
    ...layers.filter(l => l.visible).map(l => l.bounds.bottom || 0)
  );
  const priceTopCandidates = [wholeLayer?.bounds.top, fractionLayer?.bounds.top].filter(
    (v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0
  );
  const priceBottomCandidates = [wholeLayer?.bounds.bottom, fractionLayer?.bounds.bottom].filter(
    (v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0
  );
  const priceTop = priceTopCandidates.length > 0 ? Math.min(...priceTopCandidates) : inferredHeight * 0.55;
  const priceBottom = priceBottomCandidates.length > 0 ? Math.max(...priceBottomCandidates) : inferredHeight * 0.88;

  // Filtra camadas que NÃO devem ser sugeridas como títulos textuais (números, vírgulas, caixas, rodapé de vencimento)
  const isExcludedText = (l: ImportedLayerInfo) => {
    const raw = (l.text ?? l.name ?? '').replace(/\s+/g, ' ').trim();
    if (!raw) return true;
    if (/^\d{1,4}$/.test(raw)) return true; // Números puros (centavos, inteiros soltos)
    if (/^,\s*c[oó]pia/i.test(l.name) || /^\.\s*c[oó]pia/i.test(l.name) || raw === ',') return true; // Vírgulas
    if (/caixa\s+com|fardo\s+com/i.test(raw)) return true; // Termos de caixa/fardo
    if (/^\d+\s*und\.?$/i.test(raw) && (boxCutoffY < Infinity && l.bounds.top >= boxCutoffY - 30)) return true; // "12 UND." dentro da faixa de caixa
    if (isVencimentoFooterText(raw)) return true; // Rodapé institucional de vencimento
    if (/^\d{1,2}\/\d{1,2}(?:\/\d{2,4})?$/.test(raw)) return true; // Datas de validade
    if (/rectangle|shape|camada\s*\d+/i.test(l.name) && !l.text) return true;
    return false;
  };

  const visible = layers.filter(
    layer =>
      layer.visible &&
      layer.type === 'text' &&
      !excluded.has(layer.id) &&
      !isExcludedText(layer) &&
      layer.bounds.top < boxCutoffY
  );

  const layerArea = (l: ImportedLayerInfo) =>
    Math.max(1, (l.bounds.right - l.bounds.left) * (l.bounds.bottom - l.bounds.top));

  // 1. Embalagem / Gramagem (ex.: 180G, 200G, 300G, 1,5L, 2,5KG, KG, UN, LT, PCT, LATA 350ML, 12X350ML)
  // Detectada primeiro para que uma camada BrushHandNew de peso ("300G") nunca roube o papel de Título.
  const regexPackagingCandidates = visible.filter(l => isPackagingText(l.text ?? l.name));
  const priceZoneTop = priceTop - Math.max(24, inferredHeight * 0.02);
  const priceZoneBottom = priceBottom + Math.max(80, inferredHeight * 0.08);
  const isInPriceUnitZone = (l: ImportedLayerInfo) => {
    if (priceTopCandidates.length === 0) return false;
    const cy = (l.bounds.top + l.bounds.bottom) / 2;
    return l.bounds.top >= priceZoneTop && cy <= priceZoneBottom;
  };

  let packagingCandidate: ImportedLayerInfo | undefined =
    regexPackagingCandidates.find(isInPriceUnitZone) ??
    regexPackagingCandidates[0];

  // Fallback posicional: texto curto posicionado abaixo dos centavos / ao lado dos reais (zona da gramagem)
  if (!packagingCandidate && priceTopCandidates.length > 0) {
    const fractionBottom = fractionLayer?.bounds.bottom ?? priceTop + (priceBottom - priceTop) * 0.45;
    const wholeMidX = wholeLayer ? (wholeLayer.bounds.left + wholeLayer.bounds.right) / 2 : 0;
    packagingCandidate = visible.find(l => {
      const raw = (l.text ?? l.name ?? '').replace(/\s+/g, ' ').trim();
      if (!raw || raw.length > 20) return false;
      if (MEAT_OR_FOOD_COMPLEMENT_PATTERN.test(raw)) return false;
      const inVerticalUnitSpot = l.bounds.top >= fractionBottom - 35 && l.bounds.top <= priceZoneBottom;
      const rightOfWhole = wholeLayer ? (l.bounds.left + l.bounds.right) / 2 >= wholeMidX : true;
      return inVerticalUnitSpot && rightOfWhole;
    });
  }

  const packagingId = packagingCandidate?.id;

  // 2. Letras do produto (Categoria, Nome Principal, Complemento) posicionadas acima do bloco de preço
  const upperCutoffY =
    priceTopCandidates.length > 0
      ? priceTop + Math.max(24, inferredHeight * 0.02)
      : Math.max(1200, inferredHeight * 0.72);

  const upperTextLayers = visible
    .filter(l => l.id !== packagingId && l.bounds.top < upperCutoffY)
    .sort((a, b) => a.bounds.top - b.bounds.top);

  const isCategoryHint = (l: ImportedLayerInfo) =>
    /cerveja|refrigerante|bebida|horti|alimento|mercearia|limpeza|padaria|acougue|açougue|latic[ií]nio|queijo|iogurte|sobremesa|biscoito|macarr[aã]o|caf[eé]|suco|leite|arroz|feij[aã]o|a[cç][uú]car|ra[cç][aã]o|higiene|perfumaria|frios|congelad/i.test(
      l.text ?? l.name
    );

  const brushUpper = upperTextLayers.filter(l => /brush/i.test(l.font ?? ''));
  let titleCandidate: ImportedLayerInfo | undefined;

  if (brushUpper.length === 1) {
    titleCandidate = brushUpper[0];
  } else if (brushUpper.length > 1) {
    // Quando há mais de uma camada Brush (ex.: CARRÉ + SUINO), prioriza a de maior área que não seja corte/complemento
    const nonComplementBrush = brushUpper.filter(l => !MEAT_OR_FOOD_COMPLEMENT_PATTERN.test((l.text ?? l.name).trim()));
    const pool = nonComplementBrush.length > 0 ? nonComplementBrush : brushUpper;
    titleCandidate = [...pool].sort((a, b) => layerArea(b) - layerArea(a))[0];
  } else if (upperTextLayers.length >= 3) {
    const byArea = [...upperTextLayers].sort((a, b) => layerArea(b) - layerArea(a));
    // Se a linha do topo parece categoria e a do meio tem área comparável, prefere a do meio como título
    if (
      byArea[0].id === upperTextLayers[0].id &&
      (isCategoryHint(upperTextLayers[0]) || /arial/i.test(upperTextLayers[0].font ?? '')) &&
      layerArea(upperTextLayers[1]) >= layerArea(upperTextLayers[0]) * 0.65
    ) {
      titleCandidate = upperTextLayers[1];
    } else {
      titleCandidate = byArea[0];
    }
  } else if (upperTextLayers.length === 2) {
    const [first, second] = upperTextLayers;
    if (
      layerArea(second) >= layerArea(first) * 1.15 ||
      (isCategoryHint(first) &&
        layerArea(second) >= layerArea(first) * 0.7 &&
        !MEAT_OR_FOOD_COMPLEMENT_PATTERN.test((second.text ?? second.name).trim()))
    ) {
      titleCandidate = second;
    } else {
      titleCandidate = first;
    }
  } else {
    titleCandidate = upperTextLayers[0];
  }

  const titleId = titleCandidate?.id;

  const categoryPool = upperTextLayers.filter(
    l => l.id !== titleId && (titleCandidate ? l.bounds.top < titleCandidate.bounds.top : true)
  );
  const categoryCandidate =
    categoryPool.find(l => isCategoryHint(l) || /arial/i.test(l.font ?? '')) ??
    categoryPool[0];
  const categoryId = categoryCandidate?.id;

  const complementCandidate =
    upperTextLayers.find(
      l =>
        l.id !== titleId &&
        l.id !== categoryId &&
        (titleCandidate ? l.bounds.top > titleCandidate.bounds.top : true)
    ) ??
    upperTextLayers.find(l => l.id !== titleId && l.id !== categoryId);

  const complementId = complementCandidate?.id;

  return {
    category: categoryId,
    title: titleId,
    complement: complementId,
    packaging: packagingId,
  };
}

export function suggestBoxLayers(
  layers: ImportedLayerInfo[],
  priceRoles: PsdRoleMap
): PsdBoxRoleMap {
  const visible = layers.filter(layer => layer.visible);
  const excluded = new Set(Object.values(priceRoles).filter(Boolean) as string[]);

  const boxLabelLayer = visible.find(
    l => !excluded.has(l.id) && l.type === 'text' && /caixa\s+com|fardo\s+com/i.test(l.text ?? l.name)
  );
  const boxDividerLayer = visible.find(
    l => !excluded.has(l.id) && /rectangle\s*2\s*c[oó]pia/i.test(l.name)
  );

  // Só classifica seção de caixa nativa quando existe marcador explícito (CAIXA COM / FARDO COM ou Rectangle 2 cópia)
  if (!boxLabelLayer && !boxDividerLayer) {
    return {};
  }

  const boxCutoffY = boxDividerLayer
    ? boxDividerLayer.bounds.top
    : Math.max(0, boxLabelLayer!.bounds.top - 40);

  const inBoxBand = visible.filter(
    l => !excluded.has(l.id) && l.bounds.top >= boxCutoffY - 30
  );

  const boxQuantityLayer = inBoxBand.find(
    l =>
      l.id !== boxLabelLayer?.id &&
      l.type === 'text' &&
      /^\d+\s*(?:und|unid|un|cx|pct|fardo|fd)\.?\s*$/i.test((l.text ?? l.name).trim())
  );

  const boxFractionRuleLayer = inBoxBand.find(
    l =>
      l.id !== boxDividerLayer?.id &&
      (/rectangle\s*3|linha.*cent|cent.*linha/i.test(l.name) ||
        (l.type === 'vector' && l.bounds.top > boxCutoffY + 20))
  );

  const boxDecimalLayer = inBoxBand.find(
    l =>
      l.type === 'text' &&
      (l.text?.trim() === ',' || /^,\s*c[oó]pia/i.test(l.name) || /^\.\s*c[oó]pia/i.test(l.name))
  );

  const usedInBox = new Set(
    [boxDividerLayer?.id, boxLabelLayer?.id, boxQuantityLayer?.id, boxFractionRuleLayer?.id, boxDecimalLayer?.id].filter(
      Boolean
    ) as string[]
  );

  const boxNumericLayers = inBoxBand
    .filter(l => {
      if (usedInBox.has(l.id) || l.type !== 'text') return false;
      const txt = (l.text ?? l.name ?? '').trim();
      return /^\d{1,4}$/.test(txt);
    })
    .sort((a, b) => {
      const cxA = (a.bounds.left + a.bounds.right) / 2;
      const cxB = (b.bounds.left + b.bounds.right) / 2;
      if (Math.abs(cxA - cxB) > 8) return cxA - cxB;
      return (b.bounds.bottom - b.bounds.top) - (a.bounds.bottom - a.bounds.top);
    });

  const boxWholeLayer = boxNumericLayers[0];
  const boxFractionLayer =
    boxNumericLayers.slice(1).find(l => /^\d{2}$/.test((l.text ?? l.name ?? '').trim())) ??
    boxNumericLayers[1];

  // Se não há rótulo nem números de caixa, não caracteriza seção de caixa completa
  if (!boxLabelLayer && !boxWholeLayer && !boxQuantityLayer) {
    return {};
  }

  const result: PsdBoxRoleMap = {};
  if (boxDividerLayer) result.boxDivider = boxDividerLayer.id;
  if (boxLabelLayer) result.boxLabel = boxLabelLayer.id;
  if (boxQuantityLayer) result.boxQuantity = boxQuantityLayer.id;
  if (boxWholeLayer) result.boxWhole = boxWholeLayer.id;
  if (boxFractionLayer) result.boxFraction = boxFractionLayer.id;
  if (boxFractionRuleLayer) result.boxFractionRule = boxFractionRuleLayer.id;
  if (boxDecimalLayer) result.boxDecimal = boxDecimalLayer.id;
  return result;
}

export function extractPriceFromRoles(layers: ImportedLayerInfo[], roles: PsdRoleMap): string {
  if (!roles.whole || !roles.fraction) return '';
  const wholeLayer = layers.find(layer => layer.id === roles.whole);
  const fractionLayer = layers.find(layer => layer.id === roles.fraction);
  const wholeRaw = (wholeLayer?.text ?? wholeLayer?.name ?? '').trim();
  const fractionRaw = (fractionLayer?.text ?? fractionLayer?.name ?? '').trim();
  if (!/^\d{1,6}$/.test(wholeRaw) || !/^\d{1,2}$/.test(fractionRaw)) return '';
  return `${wholeRaw},${fractionRaw.padEnd(2, '0')}`;
}

export function extractValidityFromRoles(layers: ImportedLayerInfo[], roles: PsdRoleMap): string {
  if (!roles.validity) return '';
  const validityLayer = layers.find(layer => layer.id === roles.validity);
  return (validityLayer?.text ?? validityLayer?.name ?? '').trim();
}

export function extractMetadata(layers: ImportedLayerInfo[], roles: PsdRoleMap): PsdProductMetadata {
  const excluded = new Set(Object.values(roles).filter(Boolean));
  const validityRegex = /(oferta\s+v[aá]lida|v[aá]lid[ao]\s+at[eé]|v[aá]lid[ao]\s+de\b)/i;
  const visible = layers.filter(layer => layer.visible && !excluded.has(layer.id));

  const templateRoles = suggestTemplateLayers(layers, roles);
  const packagingLayer = templateRoles.packaging
    ? layers.find(l => l.id === templateRoles.packaging)
    : undefined;
  const unitLayer =
    packagingLayer ?? visible.find(layer => isPackagingText((layer.text ?? layer.name).trim()));
  const unit = unitLayer ? (unitLayer.text ?? unitLayer.name).trim().toUpperCase().slice(0, 12) : '';

  let name = '';
  let complement = '';

  if (templateRoles.title) {
    const tLayer = layers.find(l => l.id === templateRoles.title);
    name = (tLayer?.text ?? tLayer?.name ?? '').trim().toUpperCase().slice(0, 100);
  }
  if (templateRoles.complement) {
    const cLayer = layers.find(l => l.id === templateRoles.complement);
    complement = (cLayer?.text ?? cLayer?.name ?? '').trim().toUpperCase().slice(0, 100);
  }
  if (!name) {
    const textLayers = visible
      .filter(
        layer =>
          layer.type === 'text' &&
          layer.text &&
          layer.id !== unitLayer?.id &&
          !/^[\d,.\sR$]+$/i.test(layer.text.trim()) &&
          !isPackagingText(layer.text.trim()) &&
          !isVencimentoFooterText(layer.text.trim()) &&
          !validityRegex.test(layer.text.trim())
      )
      .sort((a, b) => a.bounds.top - b.bounds.top);
    name = (textLayers[0]?.text ?? '').trim().toUpperCase().slice(0, 100);
    complement = (textLayers[1]?.text ?? '').trim().toUpperCase().slice(0, 100);
  }

  const price = extractPriceFromRoles(layers, roles);
  const validityText = extractValidityFromRoles(layers, roles);
  return { name, complement, unit, price, validityText };
}

export function buildArtwork(
  analysis: PsdAnalysis,
  roles: PsdRoleMap,
  templateRoles?: PsdTemplateRoleMap,
  boxRoles?: PsdBoxRoleMap
): ImportedArtwork {
  if (!roles.whole || !roles.fraction) throw new Error('Selecione as camadas de reais e centavos.');
  const selected = new Set(Object.values(roles).filter(Boolean) as string[]);
  if (selected.size !== Object.values(roles).filter(Boolean).length) throw new Error('Cada função do preço deve usar uma camada diferente.');
  const rawTemplateRoles = templateRoles ?? analysis.templateSuggested ?? {};
  const effectiveTemplateRoles: PsdTemplateRoleMap = {};
  const usedTemplateIds = new Set<string>();
  for (const role of ['category', 'title', 'complement', 'packaging'] as const) {
    const id = rawTemplateRoles[role];
    if (id && !selected.has(id) && !usedTemplateIds.has(id) && analysis.runtime.has(id)) {
      effectiveTemplateRoles[role] = id;
      usedTemplateIds.add(id);
    }
  }
  const templateSelected = new Set(Object.values(effectiveTemplateRoles).filter(Boolean) as string[]);
  // Conjunto de partes que o PSD trazia quando foi exportado pelo Skalee
  // (metadados do XMP). Com procedência comprovada, ele é a fronteira do
  // artwork: as camadas da faixa de caixa INJETADA por uma exportação
  // anterior (clones gerados pelo app, ausentes dos metadados) NÃO são
  // partes nativas da arte — se virarem boxParts, a reexportação desvia
  // para o ramo nativo, que não aplica o layout de grupo do preço, e o
  // cartaz volta maior que o exportado. No caminho injetado, a faixa é
  // removida e reconstruída da geometria original restaurada. Numa
  // exportação NATIVA de verdade, as partes da caixa estão nos metadados
  // e nada é filtrado.
  const storedPartIds: Set<string> | null =
    analysis.skaleeMetadata?.status === 'ok'
      ? new Set(analysis.skaleeMetadata.metadata.parts.map(part => part.layerId))
      : null;
  const rawBoxRoles = boxRoles ?? analysis.boxSuggested ?? suggestBoxLayers(analysis.layers, roles);
  const effectiveBoxRoles: PsdBoxRoleMap = {};
  const usedBoxIds = new Set<string>();
  const droppedBandIds = new Set<string>();
  for (const role of ['boxDivider', 'boxLabel', 'boxQuantity', 'boxWhole', 'boxFraction', 'boxFractionRule', 'boxDecimal'] as const) {
    const id = rawBoxRoles[role];
    if (id && !selected.has(id) && !templateSelected.has(id) && !usedBoxIds.has(id) && analysis.runtime.has(id)) {
      if (storedPartIds && !storedPartIds.has(id)) {
        // Camada da faixa injetada por exportação anterior: não é parte,
        // mas também não entra no fundo estático (a prévia desenha a
        // faixa dinâmica das partes virtuais restauradas).
        droppedBandIds.add(id);
        continue;
      }
      effectiveBoxRoles[role] = id;
      usedBoxIds.add(id);
    }
  }
  const allExcluded = new Set([...selected, ...templateSelected, ...usedBoxIds, ...droppedBandIds]);
  const extraParts = (
    analysis.templateSuggested !== undefined || analysis.boxSuggested !== undefined
      ? extractExtraEditableParts(analysis, allExcluded)
      : []
  ).filter(part => !storedPartIds || storedPartIds.has(part.layerId));
  for (const extra of extraParts) {
    allExcluded.add(extra.layerId);
  }
  const staticBackground = composeStatic(analysis, allExcluded);
  const priceParts = (Object.entries(roles) as [ImportedPriceRole,string | undefined][]).flatMap(([role,id]) => id ? [partFromLayer(role,id,analysis)] : []);
  const templateParts = (Object.entries(effectiveTemplateRoles) as [ImportedTextRole, string | undefined][]).flatMap(([role, id]) =>
    id ? [partFromLayer(role, id, analysis)] : []
  );
  const boxParts = (Object.entries(effectiveBoxRoles) as [ImportedBoxRole, string | undefined][]).flatMap(([role, id]) =>
    id ? [partFromLayer(role, id, analysis)] : []
  );
  // Restauração de procedência (F-02, correção pós-homologação 2026-12-10):
  // se o PSD foi exportado pelo próprio Skalee Cartaz, os metadados
  // versionados do XMP guardam a geometria ORIGINAL (pré-layout) de cada
  // parte. Parte consistente com o final gravado → bounds/transform/
  // ajustes voltam aos originais, e o artwork reimportado se comporta
  // exatamente como o documento .skcartaz que gerou a exportação (o
  // layout de caixa/destaque volta a ser função pura da geometria
  // original, sem reaplicação cumulativa). Parte divergente (editada no
  // Photoshop após a exportação) → mantém a geometria atual como nova
  // geometria da parte e é sinalizada; camada ausente → nada a restaurar.
  let provenance: ImportedArtworkProvenance = {
    kind: 'external',
    restoredLayerIds: [],
    staleLayerIds: [],
    notes: [],
  };
  // Registro de conversão de formato (2026-12-12): se este PSD é uma
  // cópia de "Converter formato…", o registro viaja para o artwork e
  // habilita a volta guiada no editor. Não interfere na restauração.
  let conversionRecord: SkaleeFormatConversionRecord | undefined;
  const provenanceWarnings: string[] = [];
  const applyStoredAdjustment = (
    part: ImportedPricePart,
    adj: SkaleeStoredAdjustment
  ): void => {
    part.adjustments = {
      ...(adj.dx !== 0 ? { dx: adj.dx } : {}),
      ...(adj.dy !== 0 ? { dy: adj.dy } : {}),
      ...(adj.scale !== 1 ? { scale: adj.scale } : {}),
      ...(typeof adj.scaleX === 'number' ? { scaleX: adj.scaleX } : {}),
      ...(typeof adj.scaleY === 'number' ? { scaleY: adj.scaleY } : {}),
      ...(typeof adj.rotation === 'number' && adj.rotation !== 0
        ? { rotation: adj.rotation }
        : {}),
    };
    if (adj.customText !== undefined) part.customText = adj.customText;
    if (adj.customColor !== undefined) part.customColor = adj.customColor;
    if (adj.hidden) part.hidden = true;
  };
  if (analysis.skaleeMetadata?.status === 'ok') {
    const stored = analysis.skaleeMetadata.metadata;
    if (stored.conversion) conversionRecord = stored.conversion;
    const consistency = checkSkaleePartConsistency(analysis.psd, stored);
    const storedByLayerId = new Map(stored.parts.map(part => [part.layerId, part]));
    const restoredLayerIds: string[] = [];
    const staleLayerIds: string[] = [];
    const allParts = [...priceParts, ...templateParts, ...boxParts, ...extraParts];
    for (const part of allParts) {
      const storedPart = storedByLayerId.get(part.layerId);
      if (!storedPart) continue;
      const state = consistency.get(part.layerId);
      if (state === 'consistent') {
        part.bounds = { ...storedPart.originalBounds };
        if (storedPart.originalTransform) {
          part.transform = [...storedPart.originalTransform] as ImportedPricePart['transform'];
        }
        // O texto original volta a ser o da geometria restaurada — sem
        // isto a prévia e o fit pareiam o transform original com o texto
        // gravado no arquivo (o da última exportação).
        if (typeof storedPart.originalText === 'string' && storedPart.originalText.length > 0) {
          part.originalText = storedPart.originalText;
        }
        if (storedPart.adjustment) applyStoredAdjustment(part, storedPart.adjustment);
        restoredLayerIds.push(part.layerId);
      } else if (state === 'stale') {
        staleLayerIds.push(part.layerId);
      }
    }
    // Partes VIRTUAIS da caixa: a faixa injetada não tem camada na arte
    // original; o que se restaura é a parte virtual com o ajuste manual
    // gravado, como no documento .skcartaz — sem isto a faixa reexportada
    // perdia o ajuste de grupo e mudava de tamanho na primeira
    // reexportação (diagnóstico da cadeia P12, 2026-12-10).
    for (const virtualPart of stored.virtualParts ?? []) {
      if (boxParts.some(part => part.role === virtualPart.role)) continue;
      const restoredVirtual: ImportedPricePart = {
        role: virtualPart.role as ImportedPricePart['role'],
        layerId: virtualPart.layerId,
        bounds: { ...virtualPart.bounds },
        color: priceParts.find(part => part.role === 'whole')?.color ?? '#d72502',
        ...(virtualPart.text ? { originalText: virtualPart.text } : {}),
      };
      if (virtualPart.adjustment) applyStoredAdjustment(restoredVirtual, virtualPart.adjustment);
      boxParts.push(restoredVirtual);
      restoredLayerIds.push(virtualPart.layerId);
    }
    provenance = {
      kind: staleLayerIds.length > 0 ? 'skalee-stale' : 'skalee',
      metadataVersion: stored.version,
      restoredLayerIds,
      staleLayerIds,
      notes: [],
    };
    if (staleLayerIds.length > 0) {
      provenanceWarnings.push(
        `Este PSD foi exportado pelo Skalee Cartaz e editado depois (${staleLayerIds.length} camada(s) divergem do arquivo gravado). A geometria atual dessas camadas foi adotada; as demais voltaram à geometria original da arte.`
      );
    }
  }
  const warnings = [...analysis.warnings, ...provenanceWarnings], preparation: string[] = [];
  const wholePart = priceParts.find(item => item.role === 'whole');
  const fractionPart = priceParts.find(item => item.role === 'fraction');
  if (wholePart && fractionPart) {
    const wholeCenterX = (wholePart.bounds.left + wholePart.bounds.right) / 2;
    const fractionCenterX = (fractionPart.bounds.left + fractionPart.bounds.right) / 2;
    if (wholeCenterX > fractionCenterX + 8) {
      preparation.push('As camadas de Reais e Centavos estão invertidas (Reais posicionado à direita dos Centavos). Inverta o mapeamento antes de salvar.');
    }
  }
  for (const id of selected) {
    const layer = analysis.runtime.get(id!);
    const role=(Object.entries(roles) as [ImportedPriceRole,string | undefined][]).find(([,value])=>value===id)?.[0];
    if (!layer || layer.hidden) preparation.push(`A camada dinâmica ${id} não está visível.`);
    if (role === 'validity') {
      if (!layer?.text) preparation.push(`A camada de validade ${layer?.name ?? id} deve ser uma camada de texto editável.`);
    } else if (role !== 'fractionRule' && (!layer?.text || !/zullia/i.test((layer.text.style ?? layer.text.styleRuns?.[0]?.style)?.font?.name ?? ''))) {
      preparation.push(`A camada ${layer?.name ?? id} não usa texto Zullia compatível com o piloto.`);
    }
  }
  for(const layer of analysis.runtime.values()) {
    const hasRasterMask = Boolean((layer.mask && !layer.mask.disabled && !layer.mask.fromVectorData) || (layer.realMask && !layer.realMask.disabled));
    if(!layer.hidden&&(layer.clipping||hasRasterMask)) preparation.push(`A camada ${layer.name ?? '(sem nome)'} usa máscara ou recorte ainda não suportado.`);
  }
  warnings.push(...new Set(preparation));
  const hasFatalInversion = preparation.some(p => p.includes('invertidas'));
  return {
    kind: 'imported-psd', compatibility: hasFatalInversion ? 'requires-preparation' : 'ready',
    source: { fileName: analysis.fileName, sha256: analysis.hash, sourcePath: analysis.sourcePath ?? null },
    canvas: { width: analysis.width, height: analysis.height, resolutionPpi: analysis.resolutionPpi, fit: 'contain' },
    staticBackground, originalPreview: analysis.originalPreview, priceParts,
    // Camadas da faixa injetada por uma exportação anterior (droppedBandIds)
    // continuam listadas, mas NÃO como conteúdo visível da arte: sem isto o
    // editor detectava "caixa nativa" pelo texto 'CAIXA COM' da faixa
    // injetada e deixava de aplicar o layout de caixa sobre o artwork
    // reimportado (prévia divergente do documento, medida na homologação
    // v2/H19). A faixa exibida é a dinâmica, das partes virtuais.
    layers:
      droppedBandIds.size > 0
        ? analysis.layers.map(info =>
            droppedBandIds.has(info.id) ? { ...info, visible: false } : info
          )
        : analysis.layers,
    warnings,
    provenance,
    ...(conversionRecord ? { conversion: conversionRecord } : {}),
    templateParts,
    ...(boxParts.length > 0 ? { boxParts } : {}),
    ...(extraParts.length > 0 ? { extraParts } : {}),
    isReferenceTemplate: Boolean(templateParts && templateParts.length > 0),
    posterModel: analysis.detectedModel ?? detectPosterModel(analysis.layers),
  };
}

function isBackdropLayer(info: ImportedLayerInfo, canvasW: number, canvasH: number): boolean {
  const w = Math.max(0, info.bounds.right - info.bounds.left);
  const h = Math.max(0, info.bounds.bottom - info.bounds.top);
  const canvasArea = Math.max(1, canvasW * canvasH);
  const area = w * h;
  if (area >= canvasArea * 0.55) return true;
  if (w >= canvasW * 0.92 && h >= canvasH * 0.5) return true;
  if (/^(?:background|plano\s+de\s+fundo|fundo|bg)$/i.test(info.name.trim()) && area >= canvasArea * 0.3) {
    return true;
  }
  return false;
}

function buildExtraLayerLabel(
  info: ImportedLayerInfo,
  kind: 'extraText' | 'extraShape' | 'extraGraphic',
  canvasW: number,
  canvasH: number
): string {
  if (kind === 'extraText') {
    const clean = (info.text || info.name || 'Texto').replace(/\s+/g, ' ').trim();
    const short = clean.length > 26 ? `${clean.slice(0, 25)}…` : clean;
    return `Texto · ${short}`;
  }
  if (kind === 'extraShape') {
    const w = info.bounds.right - info.bounds.left;
    const h = info.bounds.bottom - info.bounds.top;
    const isHorizontalBar = h <= Math.max(44, canvasH * 0.04) && w >= canvasW * 0.25;
    if (isHorizontalBar) {
      return info.bounds.top > canvasH * 0.65 ? 'Linha divisória (rodapé)' : 'Linha divisória';
    }
    if (h <= Math.max(32, canvasH * 0.03) && w >= canvasW * 0.08) {
      return info.bounds.top > canvasH * 0.65 ? 'Traço (rodapé)' : 'Traço';
    }
    const cleanName = (info.name || 'Forma').trim();
    return `Forma · ${cleanName.length > 22 ? `${cleanName.slice(0, 21)}…` : cleanName}`;
  }
  const cleanName = (info.name || 'Imagem').trim();
  if (/^un$/i.test(cleanName)) return 'Selo · UN';
  return `Imagem · ${cleanName.length > 22 ? `${cleanName.slice(0, 21)}…` : cleanName}`;
}

function extractExtraEditableParts(
  analysis: PsdAnalysis,
  excluded: Set<string>
): ImportedPricePart[] {
  const extras: ImportedPricePart[] = [];
  const canvasW = analysis.width;
  const canvasH = analysis.height;

  for (const info of analysis.layers) {
    if (!info.visible || excluded.has(info.id)) continue;
    if (info.type === 'group' || info.type === 'empty') continue;
    const layer = analysis.runtime.get(info.id);
    if (!layer || layer.hidden) continue;
    if (typeof layer.opacity === 'number' && layer.opacity <= 0) continue;

    const w = info.bounds.right - info.bounds.left;
    const h = info.bounds.bottom - info.bounds.top;
    const hasTransform = Array.isArray(layer.text?.transform) && layer.text.transform.length === 6;
    if ((w <= 0 || h <= 0) && !(info.type === 'text' && info.text?.trim() && hasTransform)) {
      continue;
    }
    if (isBackdropLayer(info, canvasW, canvasH)) continue;

    if (info.type === 'text' && info.text?.trim()) {
      const part = partFromLayer('extraText', info.id, analysis);
      part.label = buildExtraLayerLabel(info, 'extraText', canvasW, canvasH);
      if (isArialVencimentoFooterLayer(layer)) {
        const st = layer.text?.style ?? layer.text?.styleRuns?.[0]?.style;
        const fn = st?.font?.name || '';
        if (!st?.fauxBold && !/bold|black|heavy/i.test(fn)) {
          part.fauxBold = true;
        }
      }
      extras.push(part);
      continue;
    }

    if (info.type === 'vector' && layer.vectorFill?.type === 'color' && w > 0 && h > 0) {
      const part = partFromLayer('extraShape', info.id, analysis);
      part.label = buildExtraLayerLabel(info, 'extraShape', canvasW, canvasH);
      if (/rounded/i.test(info.name)) {
        part.shapeRadius = Math.max(2, Math.round(Math.min(w, h) / 2));
      }
      extras.push(part);
      continue;
    }

    if (info.type === 'raster' && layer.canvas && w > 0 && h > 0) {
      const rawCanvas = layer.canvas as unknown as { toDataURL?: (type?: string) => string };
      if (typeof rawCanvas.toDataURL === 'function') {
        try {
          const dataUrl = rawCanvas.toDataURL('image/png');
          if (dataUrl && dataUrl.startsWith('data:image/')) {
            const part = partFromLayer('extraGraphic', info.id, analysis);
            part.label = buildExtraLayerLabel(info, 'extraGraphic', canvasW, canvasH);
            part.imageDataUrl = dataUrl;
            extras.push(part);
          }
        } catch {
          // Mantém camada raster no staticBackground caso não seja serializável
        }
      }
    }
  }

  return extras;
}

function composeStatic(analysis: PsdAnalysis, excluded: Set<string>): string {
  const canvas = document.createElement('canvas'); canvas.width = analysis.width; canvas.height = analysis.height;
  const context = canvas.getContext('2d'); if (!context) throw new Error('Canvas indisponível para compor a arte.');
  if (typeof context.fillRect === 'function') {
    context.fillStyle = '#FFFFFF';
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  drawLayers(context, analysis.psd.children ?? [], '', excluded, true, true);
  return canvas.toDataURL('image/png');
}

function applyLayerDropShadow(context: CanvasRenderingContext2D, layer: Layer) {
  const shadow = layer.effects?.dropShadow?.find(item => item.enabled !== false);
  if (!shadow) return;
  const rawDist = typeof shadow.distance === 'number' ? shadow.distance : (shadow.distance?.value ?? 0);
  const rawAngle = typeof shadow.angle === 'number' ? shadow.angle : 120;
  const angle = (rawAngle * Math.PI) / 180;
  const size = typeof shadow.size === 'number' ? shadow.size : (shadow.size?.value ?? 0);
  if (rawDist === 0 && size === 0) return;
  context.shadowOffsetX = -Math.cos(angle) * rawDist;
  context.shadowOffsetY = Math.sin(angle) * rawDist;
  context.shadowBlur = size;
  const hex = colorHex(shadow.color as any, 'title');
  const rawOpacity = typeof shadow.opacity === 'number' && Number.isFinite(shadow.opacity) ? shadow.opacity : 1;
  const opacity = Math.max(0, Math.min(1, rawOpacity > 1 ? rawOpacity / 255 : rawOpacity));
  if (opacity < 0.99 && /^#[0-9a-f]{6}$/i.test(hex)) {
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    context.shadowColor = `rgba(${r}, ${g}, ${b}, ${Number(opacity.toFixed(3))})`;
  } else {
    context.shadowColor = hex;
  }
}

function getEnabledStroke(layer: Layer): { size: number; color: string; position: string } | null {
  const stroke = layer.effects?.stroke?.find(item => item.enabled !== false);
  if (!stroke) return null;
  const rawSize = typeof stroke.size === 'number' ? stroke.size : (stroke.size?.value ?? 0);
  if (!Number.isFinite(rawSize) || rawSize <= 0) return null;
  return {
    size: rawSize,
    color: colorHex(stroke.color as any, 'title'),
    position: stroke.position ?? 'outside',
  };
}

function drawStrokedLayerCanvas(context: CanvasRenderingContext2D, layer: Layer) {
  const source = layer.canvas;
  if (!source) return;
  const left = layer.left ?? 0;
  const top = layer.top ?? 0;
  const stroke = getEnabledStroke(layer);

  if (
    stroke &&
    stroke.position !== 'inside' &&
    typeof document !== 'undefined' &&
    typeof document.createElement === 'function'
  ) {
    const radius = Math.min(10, stroke.position === 'center' ? stroke.size / 2 : stroke.size);
    const w = (source as HTMLCanvasElement).width || 0;
    const h = (source as HTMLCanvasElement).height || 0;
    if (radius >= 0.5 && w > 0 && h > 0) {
      try {
        const tint = document.createElement('canvas');
        tint.width = w;
        tint.height = h;
        const tctx = tint.getContext('2d');
        if (tctx && typeof tctx.drawImage === 'function' && typeof tctx.fillRect === 'function') {
          tctx.drawImage(source as CanvasImageSource, 0, 0);
          tctx.globalCompositeOperation = 'source-in';
          tctx.fillStyle = stroke.color;
          tctx.fillRect(0, 0, w, h);

          // Desenha anéis de dilatação para reproduzir o traçado externo do Photoshop
          const rings = radius > 1.5 ? [radius * 0.5, radius] : [radius];
          for (const r of rings) {
            const steps = r >= 2 ? 12 : 8;
            for (let i = 0; i < steps; i++) {
              const angle = (i * Math.PI * 2) / steps;
              context.drawImage(
                tint,
                left + Math.cos(angle) * r,
                top + Math.sin(angle) * r
              );
            }
          }
        }
      } catch {
        // Fallback seguro em ambientes mock/headless
      }
    }
  }

  context.drawImage(source as CanvasImageSource, left, top);
}

function isArialVencimentoFooterLayer(layer: Layer): boolean {
  const txt = (layer.text?.text ?? layer.name ?? '').trim();
  if (!txt) return false;
  if (!/^(?:vencimento|item\s+pr[oó]ximo\s+ao\s+vencimento|n[aã]o\s+efetuamos\s+a\s+troca)\b/i.test(txt)) {
    return false;
  }
  const style = layer.text?.style ?? layer.text?.styleRuns?.[0]?.style;
  const fontName = style?.font?.name;
  return !fontName || /arial/i.test(fontName);
}

function drawFallbackTextLayer(
  context: CanvasRenderingContext2D,
  layer: Layer,
  weightOverride?: string
) {
  const text = layer.text?.text?.trim();
  if (!text) return;
  const style = layer.text?.style ?? layer.text?.styleRuns?.[0]?.style;
  const fontName = style?.font?.name;
  const fontFamily = resolveFontFamily(fontName, 'Arial, sans-serif');
  const fontWeight = weightOverride ?? (style?.fauxBold ? '700' : resolveFontWeight(fontName, '400'));
  const fontStyle = style?.fauxItalic ? 'italic ' : '';
  const fontSize = typeof style?.fontSize === 'number' && style.fontSize > 0 ? style.fontSize : 50;
  const fillColor = colorHex(style?.fillColor as any, 'title');
  const transform = layer.text?.transform;
  const stroke = getEnabledStroke(layer);
  context.fillStyle = fillColor;
  context.font = `${fontStyle}${fontWeight} ${fontSize}px ${fontFamily}`;
  if (Array.isArray(transform) && transform.length === 6 && typeof context.transform === 'function') {
    const [a, b, c, d, tx, ty] = transform;
    context.transform(a, b, c, d, tx, ty);
    context.textAlign = 'center';
    context.textBaseline = 'alphabetic';
    if (stroke && typeof context.strokeText === 'function') {
      const avgScale = Math.max(0.1, (Math.hypot(a, b) + Math.hypot(c, d)) / 2);
      context.save();
      context.lineJoin = 'round';
      context.miterLimit = 2;
      context.lineWidth = Math.max(1, (stroke.size / avgScale) * 2);
      context.strokeStyle = stroke.color;
      context.strokeText(text, 0, 0);
      context.restore();
    }
    context.fillText?.(text, 0, 0);
  } else {
    const left = layer.left ?? 0;
    const top = layer.top ?? 0;
    const width = Math.max(1, (layer.right ?? left) - left);
    const height = Math.max(1, (layer.bottom ?? top) - top);
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    if (stroke && typeof context.strokeText === 'function') {
      context.save();
      context.lineJoin = 'round';
      context.miterLimit = 2;
      context.lineWidth = Math.max(1, stroke.size * 2);
      context.strokeStyle = stroke.color;
      context.strokeText(text, left + width / 2, top + height / 2);
      context.restore();
    }
    context.fillText?.(text, left + width / 2, top + height / 2);
  }
}

function drawLayers(
  context: CanvasRenderingContext2D,
  layers: Layer[],
  prefix: string,
  excluded: Set<string>,
  parentVisible: boolean,
  applyEffects = false
) {
  for (let index = 0; index < layers.length; index++) {
    const layer = layers[index], id = prefix ? `${prefix}.${index}` : String(index), visible = parentVisible && !layer.hidden;
    if (!visible || excluded.has(id)) continue;
    if (layer.children) { drawLayers(context, layer.children, id, excluded, visible, applyEffects); continue; }
    context.save();
    context.globalAlpha = typeof layer.opacity === 'number' ? Math.min(1, layer.opacity > 1 ? layer.opacity / 255 : layer.opacity) : 1;
    context.globalCompositeOperation = blend(layer.blendMode);
    const isRegularArialVencimentoFooter =
      applyEffects &&
      isArialVencimentoFooterLayer(layer) &&
      (() => {
        const st = layer.text?.style ?? layer.text?.styleRuns?.[0]?.style;
        const fn = st?.font?.name || '';
        return !st?.fauxBold && !/bold|black|heavy/i.test(fn);
      })();

    if (isRegularArialVencimentoFooter) {
      applyLayerDropShadow(context, layer);
      drawFallbackTextLayer(context, layer, '700');
    } else if (layer.canvas) {
      if (applyEffects) applyLayerDropShadow(context, layer);
      drawStrokedLayerCanvas(context, layer);
    } else if (layer.vectorFill?.type === 'color') {
      const left = layer.left ?? 0;
      const top = layer.top ?? 0;
      const width = (layer.right ?? left) - left;
      const height = (layer.bottom ?? top) - top;
      if (width > 0 && height > 0) {
        if (applyEffects) applyLayerDropShadow(context, layer);
        context.fillStyle = colorHex(layer.vectorFill.color as any, 'title');
        context.fillRect?.(left, top, width, height);
      }
    } else if (applyEffects && layer.text?.text?.trim()) {
      applyLayerDropShadow(context, layer);
      drawFallbackTextLayer(context, layer);
    }
    context.restore();
  }
}

function blend(mode: Layer['blendMode']): GlobalCompositeOperation {
  const supported: Partial<Record<NonNullable<Layer['blendMode']>,GlobalCompositeOperation>> = { normal:'source-over', multiply:'multiply', screen:'screen', overlay:'overlay', darken:'darken', lighten:'lighten', difference:'difference', exclusion:'exclusion', 'color dodge':'color-dodge', 'color burn':'color-burn', 'hard light':'hard-light', 'soft light':'soft-light', hue:'hue', saturation:'saturation', color:'color', luminosity:'luminosity' };
  return supported[mode ?? 'normal'] ?? 'source-over';
}

function partFromLayer(role: ImportedRole, id: string, analysis: PsdAnalysis): ImportedPricePart {
  const layer = analysis.runtime.get(id); if (!layer) throw new Error('Camada mapeada não encontrada.');
  const info = analysis.layers.find(item => item.id === id)!;
  const baseStyle = layer.text?.style;
  const runStyle = layer.text?.styleRuns?.[0]?.style;
  let fontFamily = baseStyle?.font?.name ?? runStyle?.font?.name;
  const fontSize = baseStyle?.fontSize ?? runStyle?.fontSize;
  const fillColor = baseStyle?.fillColor ?? runStyle?.fillColor;
  let fauxBold = Boolean(baseStyle?.fauxBold ?? runStyle?.fauxBold);
  const fauxItalic = Boolean(baseStyle?.fauxItalic ?? runStyle?.fauxItalic);
  const rawHScale = baseStyle?.horizontalScale ?? runStyle?.horizontalScale;
  const rawVScale = baseStyle?.verticalScale ?? runStyle?.verticalScale;
  const horizontalScale = typeof rawHScale === 'number' && Number.isFinite(rawHScale) && rawHScale > 0 && Math.abs(rawHScale - 1) > 0.005
    ? rawHScale
    : undefined;
  const verticalScale = typeof rawVScale === 'number' && Number.isFinite(rawVScale) && rawVScale > 0 && Math.abs(rawVScale - 1) > 0.005
    ? rawVScale
    : undefined;
  const shadow = layer.effects?.dropShadow?.find(item => item.enabled !== false);
  let stroke = layer.effects?.stroke?.find(item => item.enabled !== false);
  let transform = layer.text?.transform as ImportedPricePart['transform'];
  let bounds = { ...info.bounds };

  // Fallback para camadas de texto sem cache rasterizado (bounds 0x0 no PSD): sintetiza caixa clicável a partir do transform
  if (
    (bounds.right <= bounds.left || bounds.bottom <= bounds.top) &&
    Array.isArray(transform) &&
    transform.length === 6
  ) {
    const scaleX = Math.max(0.1, Math.hypot(transform[0], transform[1]));
    const scaleY = Math.max(0.1, Math.hypot(transform[2], transform[3]));
    const estH = Math.max(24, Math.round((fontSize ?? 48) * scaleY));
    const charCount = Math.max(1, (layer.text?.text?.trim() ?? '').length);
    const estW = Math.max(estH * 0.8, Math.round(charCount * (fontSize ?? 48) * 0.58 * scaleX));
    const cx = Math.round(transform[4]);
    const baselineY = Math.round(transform[5]);
    bounds = {
      left: Math.max(0, Math.round(cx - estW / 2)),
      top: Math.max(0, Math.round(baselineY - estH * 0.85)),
      right: Math.min(analysis.width, Math.round(cx + estW / 2)),
      bottom: Math.min(analysis.height, Math.round(baselineY + estH * 0.15)),
    };
  }

  // Em modelos de Vencimento, harmoniza proporção e peso tipográfico da data (ex.: "06/12")
  // com a camada irmã "VENCIMENTO" para evitar mismatch Arial Bold x Arial Regular ou esticamento 1.6x.
  if (role === 'validity') {
    const valCy = (bounds.top + bounds.bottom) / 2;
    let vencimentoSibling: Layer | undefined;
    for (const [sibId, sibLayer] of analysis.runtime.entries()) {
      if (sibId === id || sibLayer.hidden || !sibLayer.text) continue;
      const sibText = (sibLayer.text.text ?? sibLayer.name ?? '').trim();
      if (!/^vencimento\b/i.test(sibText)) continue;
      const sibTop = sibLayer.top ?? 0;
      const sibBottom = sibLayer.bottom ?? sibTop;
      const sibCy = (sibTop + sibBottom) / 2;
      if (Math.abs(sibCy - valCy) <= 60) {
        vencimentoSibling = sibLayer;
        break;
      }
    }

    if (vencimentoSibling?.text && !stroke) {
      stroke = vencimentoSibling.effects?.stroke?.find(item => item.enabled !== false);
    }

    // Padroniza textos de validade em Arial para Arial-BoldMT (peso 700), evitando divergência
    // entre letras em Arial Bold e números em Arial Regular (sem duplicar com fauxBold).
    if (!fontFamily || /arial/i.test(fontFamily)) {
      fontFamily = 'Arial-BoldMT';
      fauxBold = false;
    }

    if (Array.isArray(transform) && transform.length === 6) {
      const origScaleX = Math.hypot(transform[0], transform[1]);
      const sibTransform =
        Array.isArray(vencimentoSibling?.text?.transform) && vencimentoSibling.text.transform.length === 6
          ? (vencimentoSibling.text.transform as [number, number, number, number, number, number])
          : undefined;
      const normalized = normalizeValidityTransform(transform, bounds, sibTransform);
      const newScaleX = Math.hypot(normalized[0], normalized[1]);
      if (origScaleX > 0.01 && newScaleX / origScaleX < 0.99 && bounds.right > bounds.left) {
        const factor = newScaleX / origScaleX;
        bounds = {
          ...bounds,
          right: Math.round(bounds.left + (bounds.right - bounds.left) * factor),
        };
      }
      transform = normalized;
    }
  }

  const rawDist = typeof shadow?.distance === 'number' ? shadow.distance : (shadow?.distance?.value ?? 0);
  const isUnitPrice = role === 'whole' || role === 'fraction' || role === 'decimal' || role === 'fractionRule';
  const isBoxPrice = role === 'boxWhole' || role === 'boxFraction' || role === 'boxDecimal' || role === 'boxFractionRule';
  const distance = rawDist || (isUnitPrice ? 12 : isBoxPrice ? 8 : 0);
  const rawAngle = typeof shadow?.angle === 'number' ? shadow.angle : 120;
  const angle = rawAngle * Math.PI / 180;
  const size = typeof shadow?.size === 'number' ? shadow.size : (shadow?.size?.value ?? 0);
  const hasShadow = Boolean(shadow || isUnitPrice || isBoxPrice);
  const isVectorFillRole =
    role === 'fractionRule' ||
    role === 'boxFractionRule' ||
    role === 'boxDivider' ||
    role === 'extraShape';
  return {
    role, layerId: id, bounds, fontFamily,
    fontSize, originalText: layer.text?.text?.trim(), transform,
    ...(fauxBold ? { fauxBold: true } : {}),
    ...(fauxItalic ? { fauxItalic: true } : {}),
    ...(horizontalScale !== undefined ? { horizontalScale } : {}),
    ...(verticalScale !== undefined ? { verticalScale } : {}),
    color: colorHex((isVectorFillRole && layer.vectorFill?.type === 'color' ? layer.vectorFill.color : fillColor) as any, role),
    shadow: hasShadow ? { dx: -Math.cos(angle) * distance, dy: Math.sin(angle) * distance, blur: size, color: '#000000' } : undefined,
    stroke: stroke ? { size: typeof stroke.size === 'number' ? stroke.size : (stroke.size?.value ?? 0), color: '#000000' } : undefined,
  };
}

export function colorHex(color?: RGB | RGBA | FRGB | CMYK | Grayscale | { [key: string]: unknown }, role?: ImportedRole): string {
  const isBlackDefaultRole =
    role === 'validity' ||
    role === 'category' ||
    role === 'complement' ||
    role === 'title' ||
    role === 'packaging' ||
    role === 'boxDivider' ||
    role === 'boxLabel' ||
    role === 'boxQuantity' ||
    role === 'extraText' ||
    role === 'extraShape' ||
    role === 'extraGraphic';
  if (!color) {
    return isBlackDefaultRole ? '#000000' : '#c74624';
  }
  if ('fr' in color && typeof color.fr === 'number') {
    const values = [color.fr, (color as FRGB).fg, (color as FRGB).fb].map(v => Math.round(Math.max(0, Math.min(255, v * 255))));
    return `#${values.map(v => v.toString(16).padStart(2, '0')).join('')}`;
  }
  if ('c' in color && 'm' in color && 'y' in color && 'k' in color) {
    const cVal = Number(color.c) || 0;
    const mVal = Number(color.m) || 0;
    const yVal = Number(color.y) || 0;
    const kVal = Number(color.k) || 0;
    const c = Math.max(0, Math.min(1, cVal > 1 ? cVal / 255 : cVal));
    const m = Math.max(0, Math.min(1, mVal > 1 ? mVal / 255 : mVal));
    const y = Math.max(0, Math.min(1, yVal > 1 ? yVal / 255 : yVal));
    const k = Math.max(0, Math.min(1, kVal > 1 ? kVal / 255 : kVal));
    const r = Math.round(255 * (1 - c) * (1 - k));
    const g = Math.round(255 * (1 - m) * (1 - k));
    const b = Math.round(255 * (1 - y) * (1 - k));
    if (r <= 18 && g <= 18 && b <= 18) {
      return '#000000';
    }
    return `#${[r, g, b].map(v => v.toString(16).padStart(2, '0')).join('')}`;
  }
  if ('k' in color && !('c' in color)) {
    const kVal = Number(color.k) || 0;
    const k = Math.max(0, Math.min(255, kVal > 1 ? kVal : kVal * 255));
    const val = Math.round(255 - k);
    if (val <= 18) {
      return '#000000';
    }
    const hex = val.toString(16).padStart(2, '0');
    return `#${hex}${hex}${hex}`;
  }
  if ('r' in color && 'g' in color && 'b' in color) {
    const values = [(color as RGB).r, (color as RGB).g, (color as RGB).b].map(v => Math.round(Math.max(0, Math.min(255, Number(v) || 0))));
    if (values.every(v => v <= 18)) {
      return '#000000';
    }
    return `#${values.map(v => v.toString(16).padStart(2, '0')).join('')}`;
  }
  return isBlackDefaultRole ? '#000000' : '#c74624';
}
