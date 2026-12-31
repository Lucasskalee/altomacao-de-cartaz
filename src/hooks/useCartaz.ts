import { useEffect, useRef, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type { Cartaz, ImportedPricePart, PartAdjustment, PosterTemplateModel } from '../features/cartazes/types';
import type { ConfirmDialogRequest } from '../components/common/ConfirmModal';
import { type AsyncSaveProgress, yieldToMain } from '../features/cartazes/asyncSave';
import { createDocument, deserialize, duplicate, serialize } from '../features/cartazes/serialization';
import { formatCentsBr } from '../features/cartazes/presentation';
import { priceToCents, fileName } from '../features/cartazes/validation';
import {
  applyBoxQuantityToProduct,
  applyManualBoxPriceToProduct,
  applyToggleBoxPriceToProduct,
  applyUnitPriceToProduct,
  calculateBoxPriceCents,
  normalizeBoxQuantity,
  isBoxPriceSuppressedForDocument,
  productWithEffectiveBoxPrice,
  recalculateBoxPriceForProduct,
  resolveEffectiveBoxPriceCents,
} from '../features/cartazes/boxPrice';
import * as storage from '../features/cartazes/storage';
import {
  assertPsdExportOk,
  deriveCompanionPaths,
  forcePathExtension,
  planSaveWrites,
  resolveSaveFlowKind,
} from '../features/cartazes/saveFlow';
import { isNativeDocument } from '../features/cartazes/nativeArt';
import { digitsOnly } from '../features/cartazes/f7';
import { resolveAutoSaveTargetPath } from '../features/cartazes/folders';
import {
  buildDynamicBoxParts,
  buildDynamicProductImagePart,
  clampPartAdjustment,
  getDestaqueTopDividerParts,
  getPartKey,
  hasNativeBoxParts,
  isVirtualBoxLayerId,
  isVirtualDestaqueDividerLayerId,
  isVirtualProductImageLayerId,
  repairInvertedPsdArtwork,
} from '../components/editor/importedRenderer';
import { readPsdByPath, selectPsd } from '../features/psd/service';
import {
  buildSourceRelinkDialogRequest,
  buildSourceRepairNote,
  classifySourceReadFailure,
  findSourceRepairCandidate,
  relinkPathFileName,
  sourceRelinkAbortedMessage,
} from '../features/psd/sourceRelink';
import { analyzePsd, buildArtwork } from '../features/psd/importer';
import { hasUnmappedTextLayersInArtwork, prepareLinkedArtworkAutomatically } from '../features/psd/editLinkedArtwork';
import { exportDerivedPsdDirect, extractLayerAdjustmentsFromArtwork, extractLayerAdjustmentsForExport, extractArtworkPartBounds, extractArtworkPartTransforms, extractArtworkOriginalTexts } from '../features/scantech/directExport';
import { buildScantechModelDocument } from '../features/scantech/modelFolder';
import {
  computeConversionPlan,
  computeRestorePlan,
  convertPsdFormatDirect,
  type FormatConversionPlan,
} from '../features/scantech/formatConversion';
import {
  computeExpositorDriverPlan,
  prepareExpositorDriverPsdDirect,
  type ExpositorDriverPrepPlan,
} from '../features/scantech/expositorDriverPrep';
import { STANDARD_PAPER_DIMENSIONS_MM } from '../features/formatos/types';
import type { PosterFormatConfig } from '../features/formatos/types';
import type { SkaleeFormatConversionRecord } from '../features/scantech/skaleePsdMetadata';
import { createOfficialDocument, fetchTemplateBuffer, getPosterModel, switchPosterModel } from '../features/psd/templateService';
import { renderCartazPreviewDataUrl } from '../components/library/PosterThumbnail';
import { recordSaveVersion } from '../features/cartazes/saveHistory';
import {
  extractLinkedPsdFileName,
  isOfficialStarterPsdName,
  isSamePsdPath,
  replacePathFileName,
  type PsdConflictRequest,
  type PsdConflictResolution,
} from '../features/psd/exportFileName';

export type UseCartazOptions = {
  confirmAction?: (request: ConfirmDialogRequest) => Promise<boolean>;
  resolvePsdConflict?: (request: PsdConflictRequest) => Promise<PsdConflictResolution>;
};

/**
 * Conversão de formato (2026-12-12, plano aprovado D1–D7): elegibilidade
 * da ação "Converter formato…". Só documentos com PSD derivado e fonte
 * acessível — documentos clássicos renderizam no papel de verdade e
 * ficam fora do escopo, por desenho.
 */
export function getFormatConversionEligibility(
  doc: Cartaz
): { ok: true } | { ok: false; reason: string } {
  if (doc.layout.template !== 'imported-psd') {
    return {
      ok: false,
      reason: 'A conversão de formato só se aplica a cartazes de PSD importado; documentos clássicos já nascem no papel escolhido.',
    };
  }
  if (!doc.layout.artwork?.source?.sourcePath) {
    return {
      ok: false,
      reason: 'O PSD-fonte deste cartaz não está acessível; a conversão lê a arte do arquivo original.',
    };
  }
  return { ok: true };
}

/** Nome da cópia convertida (decisão D4): sufixo " a5" (papel em minúsculas). */
export function buildConvertedPsdFileName(sourceFileName: string, targetPaper: string): string {
  const base = sourceFileName.replace(/\.psd$/i, '');
  const suffix = targetPaper === 'custom' ? ' convertido' : ` ${targetPaper.toLowerCase()}`;
  return `${base}${suffix}.psd`;
}

/**
 * Nome do arquivo da volta guiada: troca o sufixo do formato convertido
 * pelo do formato original (ex.: "...lata 350g a5.psd" → "...lata 350g
 * a6.psd"). O arquivo ORIGINAL (sem sufixo) nunca é o destino — ele
 * continua intacto em disco como referência.
 */
export function buildRestoredPsdFileName(
  currentFileName: string,
  record: SkaleeFormatConversionRecord
): string {
  const base = currentFileName.replace(/\.psd$/i, '');
  const toSuffix = ` ${record.toPaper.toLowerCase()}`;
  const stripped = base.toLowerCase().endsWith(toSuffix)
    ? base.slice(0, base.length - toSuffix.length)
    : base;
  return `${stripped} ${record.fromPaper.toLowerCase()}.psd`;
}

/**
 * Elegibilidade da ação "Preparar cópia para Expositor 2×2 (driver
 * Epson)…" (2026-12-15, proposta aprovada D1–D8): a mesma base da
 * conversão (PSD importado com fonte acessível), mais as regras da v1 —
 * fonte embutida de modelo oficial fica fora (a leitura é por caminho,
 * como na conversão) e a arte-fonte precisa estar em RETRATO.
 */
export function getExpositorDriverEligibility(
  doc: Cartaz
): { ok: true } | { ok: false; reason: string } {
  const base = getFormatConversionEligibility(doc);
  if (!base.ok) {
    return {
      ok: false,
      reason: base.reason
        .replace('A conversão de formato', 'A preparação do Expositor 2×2')
        .replace('a conversão lê a arte do arquivo original', 'a preparação lê a arte do arquivo original'),
    };
  }
  if (doc.layout.template !== 'imported-psd') {
    return { ok: false, reason: 'A preparação do Expositor 2×2 só se aplica a cartazes de PSD importado.' };
  }
  const artwork = doc.layout.artwork;
  const sourcePath = artwork?.source?.sourcePath ?? '';
  if (sourcePath.startsWith('/templates/')) {
    return {
      ok: false,
      reason: 'A fonte deste cartaz é um modelo oficial embutido; a preparação do Expositor 2×2 lê o PSD-fonte por caminho, como a conversão de formato.',
    };
  }
  if (artwork && artwork.canvas.width > artwork.canvas.height) {
    return {
      ok: false,
      reason: 'A arte-fonte está em paisagem; a preparação do Expositor 2×2 (driver Epson) cobre apenas artes em retrato nesta versão.',
    };
  }
  return { ok: true };
}

/**
 * Nome da cópia do Expositor 2×2/driver (decisão D2):
 * "<nome> expositor-driver-a3-<ppi>.psd". O PPI entra no nome porque
 * duas cópias podem ter o mesmo A3 físico com densidades diferentes.
 * Rodar a ação sobre uma cópia já preparada NÃO empilha o sufixo: o
 * sufixo anterior é reconhecido e substituído.
 */
export function buildExpositorDriverPsdFileName(sourceFileName: string, targetPpi: number): string {
  const base = sourceFileName
    .replace(/\.psd$/i, '')
    .replace(/ expositor-driver-a3-\d+$/i, '');
  return `${base} expositor-driver-a3-${targetPpi}.psd`;
}

/** Config do formato SELECIONADO no documento (o layout é a seleção). */
export function buildSelectedFormatConfig(doc: Cartaz): PosterFormatConfig {
  return {
    paper: doc.layout.paper,
    orientation: doc.layout.orientation,
    ...(doc.layout.customWidthMm ? { customWidthMm: doc.layout.customWidthMm } : {}),
    ...(doc.layout.customHeightMm ? { customHeightMm: doc.layout.customHeightMm } : {}),
  };
}

/**
 * Rótulo do formato-padrão mais próximo do canvas MEDIDO da arte (nunca
 * presumido de nome de arquivo): compara o canvas em mm com a tabela do
 * app nas duas orientações e aceita o papel com menor desvio máximo por
 * eixo até 15 mm — os arquivos reais de loja desviam alguns mm do nominal
 * (ex.: 99,82×149,86 mm é A6). Fora dessa faixa, o canvas é 'custom'.
 */
export function deriveCanvasPaperLabel(
  canvas: { width: number; height: number },
  ppi: number
): string {
  const safePpi = Math.max(1, ppi || 72);
  const widthMm = (canvas.width / safePpi) * 25.4;
  const heightMm = (canvas.height / safePpi) * 25.4;
  let best: { paper: string; deviation: number } | null = null;
  for (const [paper, dims] of Object.entries(STANDARD_PAPER_DIMENSIONS_MM)) {
    const portrait = Math.max(Math.abs(widthMm - dims.width), Math.abs(heightMm - dims.height));
    const landscape = Math.max(Math.abs(widthMm - dims.height), Math.abs(heightMm - dims.width));
    const deviation = Math.min(portrait, landscape);
    if (!best || deviation < best.deviation) best = { paper, deviation };
  }
  return best && best.deviation <= 15 ? best.paper : 'custom';
}

export type SaveFormatConversionDecision =
  | { kind: 'none'; reason: string }
  | {
      kind: 'convert';
      targetConfig: PosterFormatConfig;
      plan: FormatConversionPlan;
      /** Rótulo do formato real do canvas atual (origem da conversão). */
      fromPaper: string;
    }
  | {
      kind: 'restore';
      targetConfig: PosterFormatConfig;
      plan: FormatConversionPlan;
      record: SkaleeFormatConversionRecord;
    };

/**
 * Decisão do GATILHO de conversão pelo salvamento (desenho aprovado pelo
 * Lucas, 2026-12-12) — função pura, sem efeitos:
 * - fora: documentos clássicos, fonte inacessível ou embutida (templates),
 *   e o Expositor A3 2×2 (modo de distribuição de impressão, não tamanho
 *   de cartaz — selecionar Expositor nunca dispara conversão);
 * - 'none' quando o formato selecionado É o formato real do canvas —
 *   identificado pelo canvas MEDIDO (rótulo mais próximo + orientação),
 *   não pelo canvas nominal da tabela: um PSD de loja em 1179×1770 px
 *   com A6 selecionado salva exatamente como hoje, sem conversão;
 * - 'restore' quando o documento é uma cópia convertida COM registro e o
 *   formato selecionado é o formato de ORIGEM do registro (a volta usa a
 *   restauração bit a bit do registro, não uma conversão nova);
 * - 'convert' nos demais casos de divergência real.
 */
export function decideSaveFormatConversion(doc: Cartaz): SaveFormatConversionDecision {
  if (doc.layout.template !== 'imported-psd') {
    return { kind: 'none', reason: 'documento clássico: salvamento normal' };
  }
  const artwork = doc.layout.artwork;
  const sourcePath = artwork?.source?.sourcePath;
  if (!sourcePath) {
    return { kind: 'none', reason: 'sem PSD-fonte acessível: salvamento normal' };
  }
  if (sourcePath.startsWith('/templates/')) {
    return { kind: 'none', reason: 'fonte é modelo oficial embutido: salvamento normal' };
  }
  const targetConfig = buildSelectedFormatConfig(doc);
  if (targetConfig.paper === 'expositor-a3-2x2') {
    return { kind: 'none', reason: 'expositor é modo de distribuição: nunca converte no salvamento' };
  }
  const ppi = artwork.canvas.resolutionPpi;
  const plan = computeConversionPlan(artwork.canvas, targetConfig, ppi);
  if (plan.isNoop) {
    return { kind: 'none', reason: 'canvas-alvo idêntico ao canvas atual' };
  }
  const record = artwork.conversion;
  const onConvertedCopy = Boolean(
    record &&
      artwork.canvas.width === record.toCanvas.width &&
      artwork.canvas.height === record.toCanvas.height
  );
  if (record && onConvertedCopy) {
    const targetIsLandscape = plan.targetCanvas.width > plan.targetCanvas.height;
    const originIsLandscape = record.fromCanvas.width > record.fromCanvas.height;
    const customDimsMatch =
      record.fromPaper !== 'custom' ||
      (plan.targetCanvas.width === record.fromCanvas.width &&
        plan.targetCanvas.height === record.fromCanvas.height);
    if (
      targetConfig.paper === record.fromPaper &&
      targetIsLandscape === originIsLandscape &&
      customDimsMatch
    ) {
      return { kind: 'restore', targetConfig, plan, record };
    }
  }
  const canvasLabel = onConvertedCopy && record ? record.toPaper : deriveCanvasPaperLabel(artwork.canvas, ppi);
  const canvasIsLandscape = artwork.canvas.width > artwork.canvas.height;
  const selectedIsLandscape = targetConfig.orientation === 'landscape';
  if (targetConfig.paper === canvasLabel && selectedIsLandscape === canvasIsLandscape) {
    if (
      targetConfig.paper !== 'custom' ||
      (Math.abs(plan.targetCanvas.width - artwork.canvas.width) <= 2 &&
        Math.abs(plan.targetCanvas.height - artwork.canvas.height) <= 2)
    ) {
      return { kind: 'none', reason: 'formato selecionado é o formato real do canvas' };
    }
  }
  return { kind: 'convert', targetConfig, plan, fromPaper: canvasLabel };
}

/**
 * PPI efetivo da arte após uma ampliação (fator > 1): ppi ÷ fator.
 * Retorna o valor arredondado quando ele fica abaixo de 150 (limiar do
 * aviso não bloqueante do desenho) e null quando não há aviso.
 */
export function saveConversionEffectivePpiWarning(plan: FormatConversionPlan): number | null {
  if (plan.factor <= 1) return null;
  const effective = plan.ppi / plan.factor;
  return effective < 150 ? Math.round(effective) : null;
}

/**
 * Mensagem de sucesso do salvamento COM conversão/restauração: declara o
 * arquivo gerado, o canvas resultante, o fator e que o original não foi
 * alterado; ampliações grandes acrescentam o aviso informativo de PPI
 * efetivo (não bloqueante).
 */
export function buildSaveConversionNotice(input: {
  kind: 'converted' | 'restored';
  outputPath: string;
  plan: FormatConversionPlan;
}): string {
  const fileName = input.outputPath.split(/[\\/]/).pop() || input.outputPath;
  const { width, height } = input.plan.targetCanvas;
  if (input.kind === 'restored') {
    return `Salvo com restauração do formato original: o arquivo "${fileName}" foi gerado a partir do registro de conversão (canvas ${width}×${height} px) e é o documento atual. O PSD original e a cópia convertida não foram alterados.`;
  }
  const warning = saveConversionEffectivePpiWarning(input.plan);
  const warningNote =
    warning !== null
      ? ` Atenção: a ampliação reduziu a resolução efetiva da arte para ≈${warning} DPI.`
      : '';
  return `Salvo com conversão de formato: a cópia "${fileName}" foi gerada (canvas ${width}×${height} px, fator ${input.plan.factor.toFixed(4)}) e é o documento atual. O PSD original não foi alterado.${warningNote}`;
}

export type SaveConversionSummary = {
  kind: 'converted' | 'restored';
  outputPath: string;
  targetCanvas: { width: number; height: number };
  factor: number;
  effectivePpiWarning: number | null;
};

export type SaveCartazResult = {
  /** Caminho do artefato gravado; null SOMENTE no salvamento abortado. */
  path: string | null;
  document: Cartaz;
  autoSavedFolderName?: string;
  /** Presente quando o salvamento disparou a conversão de formato. */
  conversion?: SaveConversionSummary;
  /** O usuário cancelou a confirmação da cópia: NADA foi gravado. */
  aborted?: boolean;
  /** Mensagem pronta para exibir (conversão/restauração ou abortamento). */
  notice?: string;
};

export type SaveCartazOptions = {
  skipOverwriteConfirm?: boolean;
  isAutoSave?: boolean;
  libraryRoot?: string | null;
  onProgress?: (progress: AsyncSaveProgress) => void;
  /**
   * Mantido por compatibilidade: desde 2026-12-11 Salvar/Salvar Como têm o PSD
   * como artefato (decisão do Lucas) — a opção não muda mais o comportamento.
   * (Desde 2026-12-23, um .skcartaz companheiro existente é atualizado junto;
   * nenhum é criado.)
   */
  exportPsdOnly?: boolean;
  /** Comando explícito "Salvar projeto": grava SOMENTE o documento .skcartaz. */
  saveProjectOnly?: boolean;
  /**
   * Suprime o gatilho de conversão de formato pelo salvamento. Usado pela
   * edição em lote, que está FORA do escopo do gatilho (desenho aprovado
   * em 2026-12-12: o comportamento do lote não muda).
   */
  suppressFormatConversion?: boolean;
};

/**
 * Pure state transition keeping `price` (string input) and `document.product.priceCents`
 * permanently synchronized whether edited in the Main Editor or in the Surgical Layer Editor.
 */
export function applyProductFieldChange(
  doc: Cartaz,
  currentPrice: string,
  field: string,
  value: unknown
): { document: Cartaz; price: string } {
  const resolveUnit = (): number => {
    try {
      return priceToCents(currentPrice);
    } catch {
      return doc.product.priceCents;
    }
  };

  if (field === 'price') {
    const nextPrice = String(value ?? '');
    let nextCents = doc.product.priceCents;
    try {
      nextCents = priceToCents(nextPrice);
    } catch {
      // Keep last valid cents while the user is mid-typing (e.g., "12," or empty)
    }
    const nextProduct = applyUnitPriceToProduct(doc.product, nextCents);
    const unchanged =
      nextProduct.priceCents === doc.product.priceCents &&
      nextProduct.boxPriceCents === doc.product.boxPriceCents &&
      nextProduct.boxPriceManual === doc.product.boxPriceManual;
    return {
      price: nextPrice,
      document: unchanged ? doc : { ...doc, product: nextProduct },
    };
  }

  if (field === 'priceCents') {
    const numeric = typeof value === 'number' ? value : Number(value);
    const safeCents = Number.isFinite(numeric) && numeric >= 0 ? Math.min(99_999_999, Math.round(numeric)) : 0;
    return {
      price: formatCentsBr(safeCents),
      document: { ...doc, product: applyUnitPriceToProduct(doc.product, safeCents) },
    };
  }

  if (field === 'boxQuantity') {
    const qty = normalizeBoxQuantity(value);
    return {
      price: currentPrice,
      document: {
        ...doc,
        product: applyBoxQuantityToProduct({ ...doc.product, priceCents: resolveUnit() }, qty),
      },
    };
  }

  if (field === 'boxPriceCents') {
    const numeric = typeof value === 'number' ? value : Number(value);
    const safeCents = Number.isFinite(numeric) && numeric >= 0 ? Math.min(99_999_999, Math.round(numeric)) : 0;
    return {
      price: currentPrice,
      document: {
        ...doc,
        product: applyManualBoxPriceToProduct(doc.product, safeCents, resolveUnit()),
      },
    };
  }

  if (field === 'hasBoxPrice') {
    return {
      price: currentPrice,
      document: {
        ...doc,
        product: applyToggleBoxPriceToProduct(doc.product, Boolean(value), resolveUnit()),
      },
    };
  }

  const normalizedValue = field === 'productCode' && typeof value === 'string' ? digitsOnly(value) : value;
  return {
    price: currentPrice,
    document: { ...doc, product: { ...doc.product, [field]: normalizedValue } },
  };
}

/**
 * Gera o nome sugerido para "Salvar" / "Salvar Como".
 * Quando o cartaz veio de um PSD real da loja, mantém o nome EXATO do arquivo PSD original.
 * Para modelos oficiais em branco ou cartazes clássicos, usa a descrição do produto com o F7 por último.
 */
export function buildSuggestedSaveFileName(d: Cartaz): string {
  if (d.layout.template === 'imported-psd') {
    const linkedPsdName = extractLinkedPsdFileName({
      sourceFileName: d.layout.artwork?.source?.fileName,
      sourcePath: d.layout.artwork?.source?.sourcePath,
    });
    if (linkedPsdName) {
      return linkedPsdName;
    }
  }

  const f7 = (d.product.productCode ?? '').trim();
  const category = (d.product.category ?? '').trim();
  const name = (d.product.name ?? '').trim();
  const complement = (d.product.complement ?? '').trim();

  const normForCompare = (s: string) =>
    s
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();

  const parts: string[] = [];
  const normCategory = normForCompare(category);
  const normName = normForCompare(name);
  const normComplement = normForCompare(complement);

  const genericCategories = new Set(['mercearia', 'destaque', 'bebidas', 'ofertas', 'oferta']);
  if (
    category &&
    !genericCategories.has(normCategory) &&
    (!normName || !normName.startsWith(normCategory))
  ) {
    parts.push(category);
  }
  if (name) {
    parts.push(name);
  }
  if (complement && normComplement && !normName.includes(normComplement)) {
    parts.push(complement);
  }

  let descBase = fileName(parts.join(' ') || 'cartaz').replace(/\.skcartaz$/i, '');
  if (f7) {
    const cleanF7 = fileName(f7).replace(/\.skcartaz$/i, '');
    if (cleanF7) {
      descBase =
        descBase
          .replace(new RegExp(`^${cleanF7}-+`, 'i'), '')
          .replace(new RegExp(`-+${cleanF7}$`, 'i'), '') || 'cartaz';
      return `${descBase}-${cleanF7}.psd`;
    }
  }
  return `${descBase}.psd`;
}

function hasNonTransformOverride(part: ImportedPricePart): boolean {
  return Boolean(
    part.customColor || part.hidden || part.customText !== undefined || part.strokeSizeOverride !== undefined
  );
}

/**
 * Pure helper applying or resetting a direct canvas adjustment (dx, dy, scale, scaleX, scaleY, rotation)
 * on a specific ImportedPricePart (`role:layerId`) or resetting all layers (`'*'`).
 */
export function applyPartAdjustmentToDocument(
  doc: Cartaz,
  partKey: string,
  adjustment: PartAdjustment | null
): Cartaz {
  if (doc.layout.template !== 'imported-psd') return doc;
  const resetAll = partKey === '*' && adjustment === null;
  const normalizedAdj = adjustment ? clampPartAdjustment(adjustment) : null;
  const isIdentity =
    !normalizedAdj ||
    (normalizedAdj.dx === 0 &&
      normalizedAdj.dy === 0 &&
      normalizedAdj.scale === 1 &&
      (normalizedAdj.scaleX ?? 1) === 1 &&
      (normalizedAdj.scaleY ?? 1) === 1 &&
      (normalizedAdj.rotation ?? 0) === 0);

  const mapParts = (parts?: ImportedPricePart[]) => {
    if (!parts) return parts;
    let changed = false;
    const next = parts.map(part => {
      if (!resetAll && getPartKey(part) !== partKey) return part;
      changed = true;
      if (isIdentity) {
        const { adjustments: _removed, ...rest } = part;
        if (resetAll) {
          const { customColor: _c, hidden: _h, strokeSizeOverride: _s, ...cleanRest } = rest;
          return cleanRest;
        }
        return rest;
      }
      return { ...part, adjustments: normalizedAdj };
    });
    return changed ? next : parts;
  };

  const nextPriceParts = mapParts(doc.layout.artwork.priceParts) ?? doc.layout.artwork.priceParts;
  const nextTemplateParts = mapParts(doc.layout.artwork.templateParts);

  let nextBoxParts = doc.layout.artwork.boxParts;
  let nextExtraParts = doc.layout.artwork.extraParts;

  if (resetAll) {
    if (nextBoxParts && nextBoxParts.length > 0) {
      let boxChanged = false;
      const cleaned: ImportedPricePart[] = [];
      for (const part of nextBoxParts) {
        if (isVirtualBoxLayerId(part.layerId)) {
          boxChanged = true;
          continue;
        }
        if (part.adjustments || part.customColor || part.hidden) {
          const { adjustments: _removed, customColor: _c, hidden: _h, ...rest } = part;
          cleaned.push(rest);
          boxChanged = true;
        } else {
          cleaned.push(part);
        }
      }
      if (boxChanged) {
        nextBoxParts = cleaned.length > 0 ? cleaned : undefined;
      }
    }
    if (nextExtraParts && nextExtraParts.length > 0) {
      let extraChanged = false;
      const cleaned: ImportedPricePart[] = [];
      for (const part of nextExtraParts) {
        if (
          isVirtualProductImageLayerId(part.layerId) ||
          isVirtualDestaqueDividerLayerId(part.layerId)
        ) {
          extraChanged = true;
          continue;
        }
        if (part.adjustments || part.customColor || part.hidden) {
          const { adjustments: _removed, customColor: _c, hidden: _h, ...rest } = part;
          cleaned.push(rest);
          extraChanged = true;
        } else {
          cleaned.push(part);
        }
      }
      if (extraChanged) {
        nextExtraParts = cleaned.length > 0 ? cleaned : undefined;
      }
    }
  } else {
    const existingBoxIdx = nextBoxParts?.findIndex(part => getPartKey(part) === partKey) ?? -1;
    const existingExtraIdx = nextExtraParts?.findIndex(part => getPartKey(part) === partKey) ?? -1;

    if (existingBoxIdx >= 0 && nextBoxParts) {
      const targetPart = nextBoxParts[existingBoxIdx];
      if (isIdentity && isVirtualBoxLayerId(targetPart.layerId) && !hasNonTransformOverride(targetPart)) {
        const filtered = nextBoxParts.filter((_, idx) => idx !== existingBoxIdx);
        nextBoxParts = filtered.length > 0 ? filtered : undefined;
      } else {
        const updated = [...nextBoxParts];
        if (isIdentity) {
          const { adjustments: _removed, ...rest } = targetPart;
          updated[existingBoxIdx] = rest;
        } else {
          updated[existingBoxIdx] = { ...targetPart, adjustments: normalizedAdj };
        }
        nextBoxParts = updated;
      }
    } else if (existingExtraIdx >= 0 && nextExtraParts) {
      const targetPart = nextExtraParts[existingExtraIdx];
      if (
        isIdentity &&
        (isVirtualProductImageLayerId(targetPart.layerId) ||
          isVirtualDestaqueDividerLayerId(targetPart.layerId)) &&
        !hasNonTransformOverride(targetPart)
      ) {
        const filtered = nextExtraParts.filter((_, idx) => idx !== existingExtraIdx);
        nextExtraParts = filtered.length > 0 ? filtered : undefined;
      } else {
        const updated = [...nextExtraParts];
        if (isIdentity) {
          const { adjustments: _removed, ...rest } = targetPart;
          updated[existingExtraIdx] = rest;
        } else {
          updated[existingExtraIdx] = { ...targetPart, adjustments: normalizedAdj };
        }
        nextExtraParts = updated;
      }
    } else if (
      nextPriceParts === doc.layout.artwork.priceParts &&
      nextTemplateParts === doc.layout.artwork.templateParts
    ) {
      const sepIdx = partKey.indexOf(':');
      const targetLayerId = sepIdx >= 0 ? partKey.slice(sepIdx + 1) : '';
      if (isVirtualBoxLayerId(targetLayerId) && !isIdentity) {
        const boxQty = normalizeBoxQuantity(doc.product.boxQuantity);
        const boxCents = resolveEffectiveBoxPriceCents(doc.product) ?? calculateBoxPriceCents(doc.product.priceCents, boxQty);
        const dynamicParts = buildDynamicBoxParts(doc.layout.artwork, {
          hasBoxPrice: true,
          boxPrice: formatCentsBr(boxCents),
          boxQuantity: boxQty,
          boxUnitLabel: doc.product.boxUnitLabel || 'UND.',
          boxPackageType: doc.product.boxPackageType,
          boxPackageLabel: doc.product.boxPackageLabel,
        });
        const matched = dynamicParts.find(part => getPartKey(part) === partKey);
        if (matched) {
          nextBoxParts = [...(nextBoxParts ?? []), { ...matched, adjustments: normalizedAdj }];
        }
      } else if (isVirtualProductImageLayerId(targetLayerId) && !isIdentity && doc.product.productImage?.dataUrl) {
        const prodPart = buildDynamicProductImagePart(doc.layout.artwork, doc.product.productImage);
        if (prodPart && getPartKey(prodPart) === partKey) {
          nextExtraParts = [...(nextExtraParts ?? []), { ...prodPart, adjustments: normalizedAdj }];
        }
      } else if (isVirtualDestaqueDividerLayerId(targetLayerId) && !isIdentity) {
        const dividerPart = getDestaqueTopDividerParts(doc.layout.artwork).find(
          part => getPartKey(part) === partKey
        );
        if (dividerPart) {
          nextExtraParts = [...(nextExtraParts ?? []), { ...dividerPart, adjustments: normalizedAdj }];
        }
      }
    }
  }

  if (
    nextPriceParts === doc.layout.artwork.priceParts &&
    nextTemplateParts === doc.layout.artwork.templateParts &&
    nextBoxParts === doc.layout.artwork.boxParts &&
    nextExtraParts === doc.layout.artwork.extraParts
  ) {
    return doc;
  }

  return {
    ...doc,
    layout: {
      ...doc.layout,
      artwork: {
        ...doc.layout.artwork,
        priceParts: nextPriceParts,
        templateParts: nextTemplateParts,
        ...(nextBoxParts !== undefined ? { boxParts: nextBoxParts } : { boxParts: undefined }),
        ...(nextExtraParts !== undefined ? { extraParts: nextExtraParts } : { extraParts: undefined }),
      },
    },
  };
}

export type PartPropertyPatch = {
  customText?: string | null;
  customColor?: string | null;
  hidden?: boolean;
  /** Override de traçado da parte de texto (ver strokeOverride.ts):
   * número >= 0 define o tamanho (0 = sem traçado); null restaura o
   * traçado original do PSD removendo o campo. */
  strokeSizeOverride?: number | null;
};

/**
 * Pure helper updating non-geometric properties (customText, customColor, hidden)
 * on any editable part across priceParts, templateParts, boxParts, or extraParts
 * (materializing virtual box / productImage parts automatically when needed).
 */
export function applyPartPropertyUpdateToDocument(
  doc: Cartaz,
  partKey: string,
  patch: PartPropertyPatch
): Cartaz {
  if (doc.layout.template !== 'imported-psd') return doc;

  const applyPatchToPart = (part: ImportedPricePart): ImportedPricePart => {
    const next: ImportedPricePart = { ...part };
    if (patch.customText !== undefined) {
      if (patch.customText === null) {
        delete next.customText;
      } else {
        next.customText = patch.customText;
      }
    }
    if (patch.customColor !== undefined) {
      if (patch.customColor === null || !patch.customColor.trim()) {
        delete next.customColor;
      } else {
        next.customColor = patch.customColor.trim();
      }
    }
    if (patch.hidden !== undefined) {
      if (patch.hidden) {
        next.hidden = true;
      } else {
        delete next.hidden;
      }
    }
    if (patch.strokeSizeOverride !== undefined) {
      if (patch.strokeSizeOverride === null) {
        delete next.strokeSizeOverride;
      } else if (
        typeof patch.strokeSizeOverride === 'number' &&
        Number.isFinite(patch.strokeSizeOverride) &&
        patch.strokeSizeOverride >= 0
      ) {
        next.strokeSizeOverride = patch.strokeSizeOverride;
      }
    }
    return next;
  };

  let matched = false;
  const mapParts = (parts?: ImportedPricePart[]) => {
    if (!parts) return parts;
    let changed = false;
    const next = parts.map(part => {
      if (getPartKey(part) !== partKey) return part;
      matched = true;
      changed = true;
      return applyPatchToPart(part);
    });
    return changed ? next : parts;
  };

  const nextPriceParts = mapParts(doc.layout.artwork.priceParts) ?? doc.layout.artwork.priceParts;
  const nextTemplateParts = mapParts(doc.layout.artwork.templateParts);
  let nextBoxParts = doc.layout.artwork.boxParts;
  let nextExtraParts = doc.layout.artwork.extraParts;

  if (!matched && nextBoxParts) {
    const idx = nextBoxParts.findIndex(p => getPartKey(p) === partKey);
    if (idx >= 0) {
      matched = true;
      const updated = applyPatchToPart(nextBoxParts[idx]);
      if (isVirtualBoxLayerId(updated.layerId) && !updated.adjustments && !hasNonTransformOverride(updated)) {
        const filtered = nextBoxParts.filter((_, i) => i !== idx);
        nextBoxParts = filtered.length > 0 ? filtered : undefined;
      } else {
        const copy = [...nextBoxParts];
        copy[idx] = updated;
        nextBoxParts = copy;
      }
    }
  }

  if (!matched && nextExtraParts) {
    const idx = nextExtraParts.findIndex(p => getPartKey(p) === partKey);
    if (idx >= 0) {
      matched = true;
      const updated = applyPatchToPart(nextExtraParts[idx]);
      if (
        (isVirtualProductImageLayerId(updated.layerId) ||
          isVirtualDestaqueDividerLayerId(updated.layerId)) &&
        !updated.adjustments &&
        !hasNonTransformOverride(updated)
      ) {
        const filtered = nextExtraParts.filter((_, i) => i !== idx);
        nextExtraParts = filtered.length > 0 ? filtered : undefined;
      } else {
        const copy = [...nextExtraParts];
        copy[idx] = updated;
        nextExtraParts = copy;
      }
    }
  }

  if (!matched) {
    const sepIdx = partKey.indexOf(':');
    const targetLayerId = sepIdx >= 0 ? partKey.slice(sepIdx + 1) : '';
    if (isVirtualBoxLayerId(targetLayerId)) {
      const boxQty = normalizeBoxQuantity(doc.product.boxQuantity);
      const boxCents = resolveEffectiveBoxPriceCents(doc.product) ?? calculateBoxPriceCents(doc.product.priceCents, boxQty);
      const dynamicParts = buildDynamicBoxParts(doc.layout.artwork, {
        hasBoxPrice: true,
        boxPrice: formatCentsBr(boxCents),
        boxQuantity: boxQty,
        boxUnitLabel: doc.product.boxUnitLabel || 'UND.',
        boxPackageType: doc.product.boxPackageType,
        boxPackageLabel: doc.product.boxPackageLabel,
      });
      const dyn = dynamicParts.find(p => getPartKey(p) === partKey);
      if (dyn) {
        const updated = applyPatchToPart(dyn);
        if (updated.adjustments || hasNonTransformOverride(updated)) {
          nextBoxParts = [...(nextBoxParts ?? []), updated];
          matched = true;
        }
      }
    } else if (isVirtualProductImageLayerId(targetLayerId) && doc.product.productImage?.dataUrl) {
      const prodPart = buildDynamicProductImagePart(doc.layout.artwork, doc.product.productImage);
      if (prodPart && getPartKey(prodPart) === partKey) {
        const updated = applyPatchToPart(prodPart);
        if (updated.adjustments || hasNonTransformOverride(updated)) {
          nextExtraParts = [...(nextExtraParts ?? []), updated];
          matched = true;
        }
      }
    } else if (isVirtualDestaqueDividerLayerId(targetLayerId)) {
      const dividerPart = getDestaqueTopDividerParts(doc.layout.artwork).find(
        p => getPartKey(p) === partKey
      );
      if (dividerPart) {
        const updated = applyPatchToPart(dividerPart);
        if (updated.adjustments || hasNonTransformOverride(updated)) {
          nextExtraParts = [...(nextExtraParts ?? []), updated];
          matched = true;
        }
      }
    }
  }

  if (!matched) return doc;

  return {
    ...doc,
    layout: {
      ...doc.layout,
      artwork: {
        ...doc.layout.artwork,
        priceParts: nextPriceParts,
        templateParts: nextTemplateParts,
        ...(nextBoxParts !== undefined ? { boxParts: nextBoxParts } : { boxParts: undefined }),
        ...(nextExtraParts !== undefined ? { extraParts: nextExtraParts } : { extraParts: undefined }),
      },
    },
  };
}

function extractNativeBoxFieldsFromArtwork(
  artwork: Cartaz['layout'] extends infer L ? L extends { template: 'imported-psd'; artwork: infer A } ? A : never : never,
  unitPriceCents?: number
): Partial<Cartaz['product']> {
  if (!hasNativeBoxParts(artwork) || !artwork.boxParts?.length) return {};
  const labelText = artwork.boxParts.find(p => p.role === 'boxLabel')?.originalText?.trim() ?? '';
  const qtyText = artwork.boxParts.find(p => p.role === 'boxQuantity')?.originalText?.trim() ?? '';
  const wholeText = artwork.boxParts.find(p => p.role === 'boxWhole')?.originalText?.trim() ?? '';
  const fracText = artwork.boxParts.find(p => p.role === 'boxFraction')?.originalText?.trim() ?? '';

  const qtyMatch = qtyText.match(/^(\d+)\s*(.*)$/);
  const boxQuantity = qtyMatch ? Math.max(1, parseInt(qtyMatch[1], 10)) : 12;
  const boxUnitLabel = (qtyMatch?.[2] || 'UND.').trim().toUpperCase() || 'UND.';
  let boxPriceCents: number | undefined;
  if (wholeText) {
    try {
      boxPriceCents = priceToCents(`${wholeText},${(fracText || '00').padStart(2, '0').slice(0, 2)}`);
    } catch {
      boxPriceCents = undefined;
    }
  }
  const isFardo = /fardo/i.test(labelText);
  const autoMatches =
    unitPriceCents !== undefined &&
    boxPriceCents !== undefined &&
    boxPriceCents === calculateBoxPriceCents(unitPriceCents, boxQuantity);
  return {
    hasBoxPrice: true,
    boxQuantity,
    boxUnitLabel,
    ...(boxPriceCents !== undefined ? { boxPriceCents } : {}),
    ...(autoMatches || boxPriceCents === undefined ? { boxPriceManual: false } : {}),
    boxPackageType: isFardo ? 'fardo' : 'caixa',
    ...(labelText ? { boxPackageLabel: labelText.toUpperCase() } : {}),
  };
}

/**
 * Applies multiple part adjustments atomically in a single document update
 * (used when moving/scaling the Price Group together).
 */
export function applyPartAdjustmentsBatchToDocument(
  doc: Cartaz,
  updates: Record<string, PartAdjustment | null>
): Cartaz {
  if (doc.layout.template !== 'imported-psd') return doc;
  const keys = Object.keys(updates);
  if (keys.length === 0) return doc;
  let nextDoc = doc;
  for (const key of keys) {
    nextDoc = applyPartAdjustmentToDocument(nextDoc, key, updates[key]);
  }
  return nextDoc;
}

export function useCartaz(options?: UseCartazOptions) {
  const [document, setDocument] = useState(createDocument);
  const [price, setPrice] = useState('2,89');
  const [path, setPath] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [revision, setRevision] = useState(0);

  const documentRef = useRef(document);
  documentRef.current = document;
  const priceRef = useRef(price);
  priceRef.current = price;
  const pathRef = useRef(path);
  pathRef.current = path;
  const revisionRef = useRef(0);
  const backedUpPathRef = useRef<string | null>(null);

  const bumpRevision = () => {
    revisionRef.current += 1;
    setRevision(revisionRef.current);
  };

  const markDirty = () => {
    bumpRevision();
    setDirty(true);
  };

  const confirmDiscard = async (): Promise<boolean> => {
    if (!dirty) return true;
    if (isTauri()) {
      return await storage.files<boolean>({ action: 'confirmDiscard' });
    }
    if (options?.confirmAction) {
      return await options.confirmAction({
        title: 'Descartar alterações não salvas?',
        description: 'Existem edições pendentes no cartaz atual. Se continuar sem salvar, essas alterações serão perdidas.',
        confirmLabel: 'Descartar alterações',
        cancelLabel: 'Voltar ao editor',
        tone: 'warning',
      });
    }
    return true;
  };

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    getCurrentWindow().onCloseRequested(async event => {
      event.preventDefault();
      try { if (!dirty || await storage.files<boolean>({ action: 'confirmDiscard' })) await getCurrentWindow().destroy(); }
      catch { /* Keep window open when confirmation fails. */ }
    }).then(fn => { if (disposed) fn(); else unlisten = fn; });
    return () => { disposed = true; unlisten?.(); };
  }, [dirty]);
  useEffect(() => {
    const guard = (event: BeforeUnloadEvent) => { if (dirty) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [dirty]);
  const load = (d: Cartaz, p: string | null, changed = false) => {
    const formattedPrice = formatCentsBr(d.product.priceCents);
    documentRef.current = d;
    priceRef.current = formattedPrice;
    pathRef.current = p;
    backedUpPathRef.current = null;
    bumpRevision();
    setDocument(d); setPrice(formattedPrice); setPath(p); setDirty(changed);
  };
  const current = (): Cartaz => {
    const baseDoc = documentRef.current;
    const nextUnitCents = priceToCents(priceRef.current);
    return {
      ...baseDoc,
      product:
        baseDoc.product.priceCents === nextUnitCents
          ? baseDoc.product
          : applyUnitPriceToProduct(baseDoc.product, nextUnitCents),
    };
  };

  /**
   * Persistência da reconexão da fonte: grava o documento reconectado no
   * .skcartaz companheiro EXISTENTE (o mesmo artefato do comando "Salvar
   * projeto") para a correção valer nas próximas aberturas. Sem
   * companheiro em disco, nada é criado: a reconexão vale na sessão e o
   * próximo salvamento de PSD torna o arquivo gravado a nova fonte.
   * Falha aqui nunca bloqueia a operação em curso.
   */
  const persistSourceRelink = (doc: Cartaz, docPath: string | null) => {
    if (!docPath || !isTauri()) return;
    const { skPath } = deriveCompanionPaths(docPath);
    void (async () => {
      try {
        if (await storage.fileExists(skPath)) {
          await storage.saveDocument(skPath, doc, true);
        }
      } catch {
        // Persistência da reconexão nunca bloqueia a operação em curso
      }
    })();
  };

  /**
   * Reconecta o documento corrente a um novo PSD-fonte (estado + registro
   * persistido). Usada pela recuperação de leitura e pela montagem (App).
   */
  const relinkDocumentSource = (newSourcePath: string, newFileName: string) => {
    const base = documentRef.current;
    if (base.layout.template !== 'imported-psd') return;
    const updated: Cartaz = {
      ...base,
      layout: {
        ...base.layout,
        artwork: {
          ...base.layout.artwork,
          source: { ...base.layout.artwork.source, sourcePath: newSourcePath, fileName: newFileName },
        },
      },
    };
    documentRef.current = updated;
    setDocument(updated);
    persistSourceRelink(updated, pathRef.current);
  };

  type SourceRelocationOutcome =
    | { status: 'relinked'; sourcePath: string; fileName: string }
    | { status: 'cancelled' }
    | { status: 'unavailable' };

  /**
   * Recuperação de leitura da fonte (desenho aprovado, 2026-12-14):
   * informa o caminho que falhou, oferece o diálogo nativo para LOCALIZAR
   * o PSD-fonte (a escolha também autoriza a família do arquivo na camada
   * de armazenamento) e reconecta o documento. Cancelar em qualquer etapa
   * → 'cancelled' e o chamador aborta a operação sem gravar nada. Sem
   * ambiente desktop ou sem diálogo de confirmação disponível →
   * 'unavailable' e o erro original segue seu curso.
   */
  const relocateSourceWithDialog = async (failedPath: string): Promise<SourceRelocationOutcome> => {
    if (!isTauri() || !options?.confirmAction) return { status: 'unavailable' };
    const confirmed = await options.confirmAction(buildSourceRelinkDialogRequest(failedPath));
    if (!confirmed) return { status: 'cancelled' };
    const picked = await selectPsd();
    if (!picked) return { status: 'cancelled' };
    relinkDocumentSource(picked.path, picked.name);
    return { status: 'relinked', sourcePath: picked.path, fileName: picked.name };
  };

  /**
   * Conferência na abertura (desenho aprovado, 2026-12-14): se o
   * sourcePsdPath registrado não resolve para um arquivo existente,
   * procura o candidato de reparo na pasta de onde o documento foi aberto
   * (mesmo nome de arquivo, candidato único — ver findSourceRepairCandidate).
   * Sem reparo possível, o documento abre como sempre e a recuperação por
   * localização resolve na hora de salvar/exportar/converter.
   */
  const validateAndRepairSourceLink = async (
    doc: Cartaz,
    openedFromPath: string
  ): Promise<{ doc: Cartaz; note?: string; repairedPath?: string }> => {
    if (!isTauri() || doc.layout.template !== 'imported-psd') return { doc };
    // Arte NATIVA (Etapa 2 do Incluir Arte, 2026-12-29): NUNCA reparar —
    // ela não tem vínculo com PSD e um PSD homônimo na biblioteca jamais
    // pode ser associado a ela. A guarda é pelo marcador, explícita: nem
    // a procura de candidato roda para um documento nativo. (Hoje o
    // sourcePath nulo já curto-circuitaria logo abaixo; a guarda torna a
    // regra estrutural, não um efeito colateral do campo vazio.)
    if (isNativeDocument(doc)) return { doc };
    const sourcePath = doc.layout.artwork?.source?.sourcePath;
    if (!sourcePath || sourcePath.startsWith('/templates/')) return { doc };
    let exists: boolean | null = null;
    try {
      exists = await storage.fileExists(sourcePath);
    } catch {
      exists = null; // sem conseguir verificar (ex.: autorização), não mexe
    }
    if (exists !== false) return { doc };
    let entryPaths: string[] = [];
    try {
      const lib = await storage.listFiles();
      entryPaths = lib.entries.filter(e => !e.folder).map(e => e.path);
    } catch {
      return { doc };
    }
    const candidate = findSourceRepairCandidate({
      sourcePath,
      openedFromPath,
      folderEntryPaths: entryPaths,
    });
    if (!candidate) return { doc };
    const repaired: Cartaz = {
      ...doc,
      layout: {
        ...doc.layout,
        artwork: {
          ...doc.layout.artwork,
          source: { ...doc.layout.artwork.source, sourcePath: candidate },
        },
      },
    };
    return { doc: repaired, note: buildSourceRepairNote(candidate), repairedPath: candidate };
  };

  type SaveConversionRunOutcome =
    | { status: 'done'; outputPath: string; kind: 'converted' | 'restored'; plan: FormatConversionPlan }
    | { status: 'picker-cancelled' }
    | { status: 'aborted'; notice: string }
    | { status: 'none' };

  /**
   * Executa a conversão/restauração do GATILHO de salvamento: espelha os
   * passos das ações explícitas "Converter formato…" e "Restaurar formato
   * original" (mesma nomeação, mesma confirmação de substituição, mesmo
   * motor) SEM alterá-las, e troca o documento corrente para o arquivo
   * gerado. Quem chama (save) grava em seguida as edições atuais nele.
   * No Salvar Como, o caminho é o escolhido pelo usuário no diálogo
   * nativo (que já confirma sobrescrita); escolher o próprio PSD-fonte é
   * recusado — o original nunca é sobrescrito por este gatilho.
   */
  const runSaveFormatConversion = async (
    decision: Exclude<SaveFormatConversionDecision, { kind: 'none' }>,
    snapshotDoc: Cartaz,
    runOpts: { as: boolean }
  ): Promise<SaveConversionRunOutcome> => {
    if (snapshotDoc.layout.template !== 'imported-psd') return { status: 'none' };
    const artwork = snapshotDoc.layout.artwork;
    const sourcePath = artwork.source.sourcePath as string;
    const derivedFileName =
      decision.kind === 'restore'
        ? buildRestoredPsdFileName(artwork.source.fileName, decision.record)
        : buildConvertedPsdFileName(artwork.source.fileName, decision.targetConfig.paper);
    let fileName = derivedFileName;
    let outputPath: string;
    if (runOpts.as) {
      const chosen = await storage.chooseSave(derivedFileName);
      if (!chosen) return { status: 'picker-cancelled' };
      outputPath = forcePathExtension(chosen, 'psd');
      fileName = outputPath.split(/[\\/]/).pop() || derivedFileName;
      if (isSamePsdPath(outputPath, sourcePath)) {
        throw new Error('Salvar como exige outro nome para preservar o original.');
      }
    } else {
      const folderBase = pathRef.current ?? sourcePath;
      outputPath = replacePathFileName(folderBase, fileName);
      if (isSamePsdPath(outputPath, sourcePath)) {
        fileName = fileName.replace(/\.psd$/i, ' (2).psd');
        outputPath = replacePathFileName(folderBase, fileName);
      }
      // A MESMA confirmação das ações explícitas. Cancelar aqui cancela o
      // salvamento inteiro, sem gravar nada (desenho aprovado).
      if (isTauri() && (await storage.fileExists(outputPath))) {
        const confirmed = options?.confirmAction
          ? await options.confirmAction(
              decision.kind === 'restore'
                ? {
                    title: 'O arquivo restaurado já existe',
                    description: `O arquivo "${fileName}" já existe. Deseja substituí-lo pela nova restauração? O original e a cópia convertida não serão tocados.`,
                    note: 'Somente o arquivo restaurado anterior é substituído. Cancelar interrompe o salvamento sem gravar nada.',
                    confirmLabel: 'Substituir restauração',
                    cancelLabel: 'Cancelar',
                    tone: 'warning',
                  }
                : {
                    title: 'A cópia convertida já existe',
                    description: `O arquivo "${fileName}" já existe. Ele é uma cópia gerada por uma conversão anterior — o PSD original não será tocado. Deseja substituir a cópia?`,
                    note: 'Somente a cópia convertida é substituída; o arquivo-fonte permanece intacto. Cancelar interrompe o salvamento sem gravar nada.',
                    confirmLabel: 'Substituir cópia',
                    cancelLabel: 'Cancelar',
                    tone: 'warning',
                  }
            )
          : false;
        if (!confirmed) {
          return {
            status: 'aborted',
            notice:
              decision.kind === 'restore'
                ? `Salvamento cancelado: o arquivo restaurado "${fileName}" já existe e foi preservado. Nenhum arquivo foi gravado.`
                : `Salvamento cancelado: a cópia convertida "${fileName}" já existe e foi preservada. Nenhum arquivo foi gravado.`,
          };
        }
      }
    }

    const rolesByLayerId = new Map<string, string>();
    for (const part of [
      ...artwork.priceParts,
      ...(artwork.templateParts ?? []),
      ...(artwork.boxParts ?? []),
      ...(artwork.extraParts ?? []),
    ]) {
      if (part?.layerId && !rolesByLayerId.has(part.layerId)) {
        rolesByLayerId.set(part.layerId, part.role);
      }
    }
    const buildRequest = (srcPath: string) =>
      decision.kind === 'restore'
        ? {
            sourcePsdPath: srcPath,
            outputPsdPath: outputPath,
            mode: getPosterModel(snapshotDoc),
            restoreFrom: decision.record,
          }
        : {
            sourcePsdPath: srcPath,
            outputPsdPath: outputPath,
            mode: getPosterModel(snapshotDoc),
            targetConfig: decision.targetConfig,
            fromPaper: decision.fromPaper,
            ppi: artwork.canvas.resolutionPpi,
            artworkBounds: extractArtworkPartBounds(artwork),
            artworkTransforms: extractArtworkPartTransforms(artwork),
            artworkOriginalTexts: extractArtworkOriginalTexts(artwork),
            layerAdjustments: extractLayerAdjustmentsFromArtwork(artwork),
            rolesByLayerId,
          };
    let res = await convertPsdFormatDirect(buildRequest(sourcePath));
    if (!res.ok && !res.noop && classifySourceReadFailure(res.error)) {
      // Recuperação de leitura (2026-12-14): localiza a fonte, reconecta
      // e repete a conversão/restauração UMA vez. Cancelar aborta o
      // salvamento inteiro sem gravar nada.
      const relocation = await relocateSourceWithDialog(sourcePath);
      if (relocation.status === 'cancelled') {
        throw new Error(sourceRelinkAbortedMessage('Salvamento'));
      }
      if (relocation.status === 'relinked') {
        res = await convertPsdFormatDirect(buildRequest(relocation.sourcePath));
      }
    }
    if (!res.ok) {
      if (res.noop) return { status: 'none' };
      throw new Error(
        res.error ||
          (decision.kind === 'restore'
            ? 'Falha ao restaurar o formato original do cartaz.'
            : 'Falha ao converter o formato do cartaz.')
      );
    }
    const derived = await readPsdByPath(outputPath);
    const analysis = await analyzePsd(derived.buffer, derived.name, derived.path);
    const newArtwork = buildArtwork(analysis, analysis.suggested, analysis.templateSuggested);
    const knownPapers = ['A6', 'A5', 'A4', 'A3', 'expositor-a3-2x2', 'custom'] as const;
    const restoredPaper =
      decision.kind === 'restore' &&
      (knownPapers as readonly string[]).includes(decision.record.fromPaper)
        ? (decision.record.fromPaper as (typeof knownPapers)[number])
        : null;
    const newDoc: Cartaz = {
      ...snapshotDoc,
      id: crypto.randomUUID(),
      layout: {
        template: 'imported-psd',
        paper: restoredPaper ?? decision.targetConfig.paper,
        orientation:
          decision.kind === 'restore'
            ? snapshotDoc.layout.orientation
            : decision.targetConfig.orientation,
        ...(decision.kind === 'convert' && decision.targetConfig.customWidthMm
          ? { customWidthMm: decision.targetConfig.customWidthMm }
          : {}),
        ...(decision.kind === 'convert' && decision.targetConfig.customHeightMm
          ? { customHeightMm: decision.targetConfig.customHeightMm }
          : {}),
        artwork: newArtwork,
      },
      metadata: { ...snapshotDoc.metadata, updatedAt: new Date().toISOString() },
    };
    load(newDoc, outputPath, false);
    return {
      status: 'done',
      outputPath,
      kind: decision.kind === 'restore' ? 'restored' : 'converted',
      plan:
        res.plan ??
        (decision.kind === 'restore' ? computeRestorePlan(decision.record) : decision.plan),
    };
  };
  const posterModel: PosterTemplateModel = getPosterModel(document);
  return {
    document, price, path, dirty, revision, current, posterModel,
    async switchModel(targetModel: PosterTemplateModel) {
      try {
        const updated = await switchPosterModel(current(), targetModel);
        load(updated, pathRef.current, true);
        return true;
      } catch (err) {
        console.error('Erro ao alternar modelo do cartaz:', err);
        return false;
      }
    },
    async newOfficial(targetModel: PosterTemplateModel) {
      if (!await confirmDiscard()) return false;
      try {
        const doc = await createOfficialDocument(targetModel);
        load(doc, null, true);
        return true;
      } catch (err) {
        console.error('Erro ao criar cartaz com modelo oficial:', err);
        return false;
      }
    },
    fixInvertedPsdLayers() {
      const currentDoc = documentRef.current;
      if (currentDoc.layout.template !== 'imported-psd') return;
      const { artwork, correctedPriceCents } = repairInvertedPsdArtwork(currentDoc.layout.artwork);
      setDocument(d => d.layout.template === 'imported-psd' ? ({
        ...d,
        product: { ...d.product, priceCents: correctedPriceCents ?? d.product.priceCents },
        layout: { ...d.layout, artwork },
      }) : d);
      if (correctedPriceCents !== null) {
        const formatted = formatCentsBr(correctedPriceCents);
        priceRef.current = formatted;
        setPrice(formatted);
      }
      markDirty();
    },
    async refreshSaved(paths: string[]) {
      const normalize = (value: string) => value.replace(/\//g, '\\').toLowerCase();
      if (!dirty && path && paths.some(value => normalize(value) === normalize(path))) load(await storage.openDocument(path), path);
    },
    change(field: string, value: unknown) {
      const resolveLiveUnitCents = (fallbackCents: number): number => {
        try {
          return priceToCents(priceRef.current);
        } catch {
          return fallbackCents;
        }
      };

      if (field === 'price') {
        const nextPrice = String(value ?? '');
        priceRef.current = nextPrice;
        setPrice(nextPrice);
        try {
          const parsedCents = priceToCents(nextPrice);
          setDocument(d => {
            const nextProduct = applyUnitPriceToProduct(d.product, parsedCents);
            return d.product.priceCents === nextProduct.priceCents &&
              d.product.boxPriceCents === nextProduct.boxPriceCents &&
              d.product.boxPriceManual === nextProduct.boxPriceManual
              ? d
              : { ...d, product: nextProduct };
          });
        } catch {
          // Keep previous valid priceCents while user finishes typing
        }
      } else if (field === 'priceCents') {
        const numeric = typeof value === 'number' ? value : Number(value);
        const safeCents = Number.isFinite(numeric) && numeric >= 0 ? Math.min(99_999_999, Math.round(numeric)) : 0;
        const formatted = formatCentsBr(safeCents);
        priceRef.current = formatted;
        setPrice(formatted);
        setDocument(d => ({ ...d, product: applyUnitPriceToProduct(d.product, safeCents) }));
      } else if (field === 'boxQuantity') {
        const qty = normalizeBoxQuantity(value);
        setDocument(d => ({
          ...d,
          product: applyBoxQuantityToProduct(
            { ...d.product, priceCents: resolveLiveUnitCents(d.product.priceCents) },
            qty
          ),
        }));
      } else if (field === 'boxPriceCents') {
        const numeric = typeof value === 'number' ? value : Number(value);
        const safeCents = Number.isFinite(numeric) && numeric >= 0 ? Math.min(99_999_999, Math.round(numeric)) : 0;
        setDocument(d => ({
          ...d,
          product: applyManualBoxPriceToProduct(d.product, safeCents, resolveLiveUnitCents(d.product.priceCents)),
        }));
      } else if (field === 'hasBoxPrice') {
        const enabled = Boolean(value);
        setDocument(d => ({
          ...d,
          product: applyToggleBoxPriceToProduct(d.product, enabled, resolveLiveUnitCents(d.product.priceCents)),
        }));
      } else {
        setDocument(d => ({
          ...d,
          product: {
            ...d.product,
            [field]: field === 'productCode' && typeof value === 'string' ? digitsOnly(value) : value,
          },
        }));
      }
      markDirty();
    },
    recalculateBoxPrice() {
      setDocument(d => {
        let liveUnitCents = d.product.priceCents;
        try {
          liveUnitCents = priceToCents(priceRef.current);
        } catch {
          // fallback to stored priceCents
        }
        return {
          ...d,
          product: recalculateBoxPriceForProduct(d.product, liveUnitCents),
        };
      });
      markDirty();
    },
    changeLayout(patch: Partial<Cartaz['layout']>) {
      setDocument(d => ({ ...d, layout: { ...d.layout, ...patch } as Cartaz['layout'] }));
      markDirty();
    },
    updatePartAdjustment(partKey: string, adjustment: PartAdjustment) {
      setDocument(d => applyPartAdjustmentToDocument(d, partKey, adjustment));
      markDirty();
    },
    updateMultiplePartAdjustments(updates: Record<string, PartAdjustment | null>) {
      setDocument(d => applyPartAdjustmentsBatchToDocument(d, updates));
      markDirty();
    },
    updatePartProperty(partKey: string, patch: PartPropertyPatch) {
      setDocument(d => applyPartPropertyUpdateToDocument(d, partKey, patch));
      markDirty();
    },
    resetPartAdjustments(partKey?: string) {
      setDocument(d => applyPartAdjustmentToDocument(d, partKey ?? '*', null));
      markDirty();
    },
    async newDocument() { if (await confirmDiscard()) { load(createDocument(), null, true); return true; } return false; },
    async openReferencePsd() {
      if (!await confirmDiscard()) return false;
      const selected = await selectPsd();
      if (!selected) return false;
      const analysis = await analyzePsd(selected.buffer, selected.name, selected.path ?? null);
      if (!analysis.suggested.whole || !analysis.suggested.fraction) {
        throw new Error('Não foi possível identificar as camadas de reais e centavos no PSD.');
      }
      const artwork = buildArtwork(analysis, analysis.suggested, analysis.templateSuggested);
      const catText = artwork.templateParts?.find(p => p.role === 'category')?.originalText ?? '';
      const titleText = artwork.templateParts?.find(p => p.role === 'title')?.originalText ?? analysis.metadata.name;
      const compText = artwork.templateParts?.find(p => p.role === 'complement')?.originalText ?? analysis.metadata.complement;
      const packText = artwork.templateParts?.find(p => p.role === 'packaging')?.originalText ?? analysis.metadata.unit;
      const valText = artwork.priceParts?.find(p => p.role === 'validity')?.originalText ?? analysis.metadata.validityText ?? '';
      const initialPriceCents = analysis.metadata.price ? priceToCents(analysis.metadata.price) : 289;
      const boxFields = extractNativeBoxFieldsFromArtwork(artwork, initialPriceCents);
      const now = new Date().toISOString();
      const doc: Cartaz = {
        schemaVersion: 1,
        id: crypto.randomUUID(),
        product: {
          name: titleText.toUpperCase(),
          complement: compText.toUpperCase(),
          unit: packText.toUpperCase() || 'UN',
          priceCents: initialPriceCents,
          productCode: null,
          category: catText.toUpperCase(),
          validityText: valText,
          ...boxFields,
        },
        layout: {
          template: 'imported-psd',
          paper: 'A5',
          orientation: 'portrait',
          artwork,
        },
        metadata: {
          createdAt: now,
          updatedAt: now,
        },
      };
      load(doc, null, true);
      return true;
    },
    /**
     * Abre uma arte da Pasta de modelos Scantech (Frente 1, 2026-12-22):
     * lê o PSD pelo caminho, analisa e nasce um documento Scantech com a
     * arte preservada (buildScantechModelDocument). Sem caminho salvo —
     * o documento é novo, como no openReferencePsd.
     */
    async openScantechModelPsd(entryPath: string) {
      if (!await confirmDiscard()) return false;
      const source = await readPsdByPath(entryPath);
      const analysis = await analyzePsd(source.buffer, source.name, source.path);
      if (!analysis.suggested.whole || !analysis.suggested.fraction) {
        throw new Error('Não foi possível identificar as camadas de reais e centavos no PSD.');
      }
      const doc = buildScantechModelDocument(analysis);
      load(doc, null, true);
      return true;
    },
    async open(p?: string, prepareTexts = false, preloadedDoc?: Cartaz | null) {
      if (!await confirmDiscard()) return null;
      const selected = p ?? await storage.chooseOpen();
      if (!selected) return null;
      let document: Cartaz = null as any;
      let preparationError = '';
      let prepared = false;

      if (preloadedDoc) {
        const cloned = deserialize(serialize(preloadedDoc));
        document = cloned;
        if (
          cloned.layout.template === 'imported-psd' &&
          (!cloned.layout.artwork.templateParts?.length || hasUnmappedTextLayersInArtwork(cloned.layout.artwork))
        ) {
          const sourcePath = cloned.layout.artwork.source.sourcePath;
          if (sourcePath) {
            try {
              const source = await readPsdByPath(sourcePath);
              const analysis = await analyzePsd(source.buffer, source.name, source.path);
              document = prepareLinkedArtworkAutomatically(cloned, analysis);
              prepared = true;
            } catch (ex) {
              if (prepareTexts) {
                preparationError = ex instanceof Error ? ex.message : String(ex);
              }
            }
          } else if (prepareTexts && !cloned.layout.artwork.templateParts?.length) {
            preparationError = 'O caminho do PSD original não está registrado.';
          }
        }
        const repair = await validateAndRepairSourceLink(document, selected);
        document = repair.doc;
        load(document, selected, prepareTexts && prepared);
        if (repair.repairedPath) persistSourceRelink(document, selected);
        return { prepared, preparationError, sourceRepairNote: repair.note };
      }

      if (selected.toLowerCase().endsWith('.psd')) {
        const companionPath = selected.replace(/\.psd$/i, '.skcartaz');
        let companionLoaded = false;
        try {
          document = await storage.openDocument(companionPath);
          companionLoaded = true;
        } catch {
          // Sem companion ou companion inacessível; abre diretamente do PSD
        }

        if (!companionLoaded) {
          try {
            const source = await readPsdByPath(selected);
            const analysis = await analyzePsd(source.buffer, source.name, source.path);
            const artwork = buildArtwork(analysis, analysis.suggested, analysis.templateSuggested);
            const catText = artwork.templateParts?.find(p => p.role === 'category')?.originalText ?? '';
            const titleText = artwork.templateParts?.find(p => p.role === 'title')?.originalText ?? analysis.metadata.name;
            const compText = artwork.templateParts?.find(p => p.role === 'complement')?.originalText ?? analysis.metadata.complement;
            const packText = artwork.templateParts?.find(p => p.role === 'packaging')?.originalText ?? analysis.metadata.unit;
            const valText = artwork.priceParts?.find(p => p.role === 'validity')?.originalText ?? analysis.metadata.validityText ?? '';
            const now = new Date().toISOString();
            const upperPath = (source.path || source.name).toUpperCase();
            const detectedPaper =
              upperPath.includes('MÉDIO') || upperPath.includes('MEDIO') || upperPath.includes('A5')
                ? 'A5'
                : upperPath.includes('A4')
                ? 'A4'
                : upperPath.includes('A3')
                ? 'A3'
                : upperPath.includes('EXTERNO') || upperPath.includes('2X2')
                ? 'expositor-a3-2x2'
                : 'A6';
            const initialPriceCents = analysis.metadata.price ? priceToCents(analysis.metadata.price) : 289;
            const boxFields = extractNativeBoxFieldsFromArtwork(artwork, initialPriceCents);
            document = {
              schemaVersion: 1,
              id: crypto.randomUUID(),
              product: {
                name: (titleText || 'PRODUTO').toUpperCase(),
                complement: (compText || '').toUpperCase(),
                unit: (packText || 'UN').toUpperCase(),
                priceCents: initialPriceCents,
                productCode: null,
                category: catText.toUpperCase(),
                validityText: valText,
                ...boxFields,
              },
              layout: {
                template: 'imported-psd',
                paper: detectedPaper,
                orientation: 'portrait',
                artwork,
              },
              metadata: {
                createdAt: now,
                updatedAt: now,
              },
            };
            prepared = true;
          } catch (ex) {
            throw new Error(`Falha ao abrir arquivo PSD: ${ex instanceof Error ? ex.message : String(ex)}`);
          }
        }
      } else {
        const original = await storage.openDocument(selected);
        document = original;
        if (
          original.layout.template === 'imported-psd' &&
          (!original.layout.artwork.templateParts?.length || hasUnmappedTextLayersInArtwork(original.layout.artwork))
        ) {
          const sourcePath = original.layout.artwork.source.sourcePath;
          if (sourcePath) {
            try {
              const source = await readPsdByPath(sourcePath);
              const analysis = await analyzePsd(source.buffer, source.name, source.path);
              document = prepareLinkedArtworkAutomatically(original, analysis);
              prepared = true;
            } catch (ex) {
              if (prepareTexts) {
                preparationError = ex instanceof Error ? ex.message : String(ex);
              }
            }
          } else if (prepareTexts && !original.layout.artwork.templateParts?.length) {
            preparationError = 'O caminho do PSD original não está registrado.';
          }
        }
      }
      const repair = await validateAndRepairSourceLink(document, selected);
      document = repair.doc;
      load(document, selected, prepareTexts && prepared);
      if (repair.repairedPath) persistSourceRelink(document, selected);
      void recordSaveVersion(document, selected, 'opened').catch(() => {});
      return { prepared, preparationError, sourceRepairNote: repair.note };
    },
    stageDocument(d: Cartaz, expectedPath: string | null) {
      if (path !== expectedPath) throw new Error('O cartaz aberto no editor mudou. Reabra-o pela pasta de ofertas antes de continuar.');
      load(d, expectedPath, true);
    },
    async save(as = false, saveOpts?: SaveCartazOptions): Promise<SaveCartazResult | null> {
      const isAutoSave = Boolean(saveOpts?.isAutoSave);
      // Fluxos de salvamento (decisão do Lucas, 2026-12-11 + correção de
      // 2026-12-23 + Etapa 1 de 2026-12-24; regras em saveFlow.ts):
      // - 'psd' (Salvar / Salvar Como): grava o PSD derivado e, se já existir
      //   um .skcartaz companheiro do destino, atualiza-o junto; se o
      //   salvamento CRIA um PSD novo gerenciado, o companion nasce com ele
      //   (Etapa 1) — sobre PSD preexistente, criar continua proibido.
      // - 'project' ("Salvar projeto", comando explícito): grava SOMENTE o .skcartaz.
      // - 'autosave': não grava arquivo algum; só o snapshot interno de recuperação.
      const flowKind = resolveSaveFlowKind(saveOpts);
      const report = (percent: number, stage: string) => {
        saveOpts?.onProgress?.({ percent, stage });
      };

      let activePath = pathRef.current;
      if (isAutoSave && !activePath) {
        return null;
      }

      const hasDerivedPsd = documentRef.current.layout.template === 'imported-psd';
      // Arte nativa (Etapa 2, 2026-12-29): o plano força o fluxo de
      // projeto e bloqueia a geração do PSD com motivo — ver saveFlow.ts.
      const plan = planSaveWrites(flowKind, hasDerivedPsd, isNativeDocument(documentRef.current));
      const nativePsdBlockedReason = plan.psdBlockedReason;

      // Se os arquivos do cartaz foram apagados fora do app com o cartaz aberto,
      // o caminho guardado aponta para arquivos inexistentes e o salvamento
      // insistia nele, repetindo "Falha ao salvar" e o pedido de autorização.
      // Revalida uma única vez: se NENHUM dos artefatos (PSD/.skcartaz) existe
      // mais, limpa o caminho guardado e avisa para usar Salvar Como; no
      // auto-salvar apenas desiste em silêncio (ele nem grava arquivos mais).
      if (!as && activePath && isTauri() && flowKind !== 'autosave') {
        const companions = deriveCompanionPaths(activePath);
        const checkExists = async (p: string): Promise<boolean> => {
          try {
            return await storage.fileExists(p);
          } catch {
            return true; // sem conseguir verificar, não bloqueia o salvamento
          }
        };
        const [psdExists, skExists] = await Promise.all([
          checkExists(companions.psdPath),
          checkExists(companions.skPath),
        ]);
        if (!psdExists && !skExists) {
          pathRef.current = null;
          setPath(null);
          backedUpPathRef.current = null;
          report(0, 'O arquivo do cartaz foi removido. Use Salvar Como para escolher um novo destino.');
          activePath = null;
        }
      }

      // `let` (não `const`): o gatilho de conversão pelo salvamento pode
      // trocar o documento corrente para a cópia convertida no meio do
      // salvamento, e o restante do fluxo passa a operar sobre ela.
      let snapshotRevision = revisionRef.current;
      let snapshotDocId = documentRef.current.id;
      let d = as && activePath ? duplicate(current()) : current();
      const updatedAt = new Date().toISOString();
      d.metadata = { ...d.metadata, updatedAt };

      report(18, 'Validando e preparando cartaz…');
      await yieldToMain();

      // Atualiza a miniatura (originalPreview) com a renderização real dos textos/preço/validade atuais
      // para que cartazes criados a partir de outro modelo sempre exibam a prévia atualizada na biblioteca e no condutor.
      if (d.layout.template === 'imported-psd') {
        const freshPreview = await renderCartazPreviewDataUrl(d, 420);
        if (freshPreview) {
          d.layout = {
            ...d.layout,
            artwork: {
              ...d.layout.artwork,
              originalPreview: freshPreview,
            },
          };
        }
      }

      // AUTO-SALVAR (novo comportamento): não deposita .skcartaz nem PSD ao lado
      // dos arquivos do usuário. O progresso fica guardado apenas no snapshot
      // interno de recuperação (histórico de versões, dados internos do app),
      // restaurável pelo painel "Versões". A pasta do usuário só recebe arquivos
      // por ação deliberada: Salvar/Salvar Como (PSD) ou Salvar projeto (.skcartaz).
      if (flowKind === 'autosave') {
        if (!activePath) return null; // autosave exige documento com destino (ver guarda no início)
        report(55, 'Guardando cópia de recuperação interna…');
        await yieldToMain();
        await recordSaveVersion(d, activePath, 'autosave');
        const sameDocStillOpen = documentRef.current.id === snapshotDocId;
        if (sameDocStillOpen && revisionRef.current === snapshotRevision) {
          setDocument(prev => ({
            ...prev,
            layout:
              prev.layout.template === 'imported-psd' && d.layout.template === 'imported-psd'
                ? {
                    ...prev.layout,
                    artwork: {
                      ...prev.layout.artwork,
                      originalPreview: d.layout.artwork.originalPreview,
                    },
                  }
                : prev.layout,
            metadata: { ...prev.metadata, updatedAt },
          }));
          setDirty(false);
        }
        report(100, 'Cópia de recuperação interna atualizada');
        return { path: activePath, document: d, autoSavedFolderName: undefined };
      }

      const suggestedPsdName = buildSuggestedSaveFileName(d);
      const cleanBase = suggestedPsdName.replace(/\.psd$/i, '');
      const suggestedSkName = `${cleanBase}.skcartaz`;

      // Web Preview / Demo fallback so debounced async save and progress UI work seamlessly without freezing
      if (!isTauri()) {
        const webRoot = saveOpts?.libraryRoot || 'C:\\Skalee\\Cartazes';
        const autoRoute =
          !as && !isAutoSave
            ? resolveAutoSaveTargetPath({
                doc: d,
                activePath,
                libraryRoot: webRoot,
                suggestedFileName: suggestedPsdName,
              })
            : null;
        const selected = plan.writePsd
          ? as
            ? `${webRoot}\\${cleanBase} (copia).psd`
            : autoRoute?.shouldRouteToFolder
            ? autoRoute.targetPsdPath
            : !activePath
            ? `${webRoot}\\${cleanBase}.psd`
            : deriveCompanionPaths(activePath).psdPath
          : as
          ? `${webRoot}\\${cleanBase} (copia).skcartaz`
          : autoRoute?.shouldRouteToFolder
          ? autoRoute.targetSkPath
          : !activePath
          ? `${webRoot}\\${cleanBase}.skcartaz`
          : deriveCompanionPaths(activePath).skPath;

        report(55, 'Serializando alterações…');
        await yieldToMain();
        await new Promise(resolve => setTimeout(resolve, 120));
        report(90, 'Atualizando biblioteca local…');
        await yieldToMain();

        const sameDocStillOpen = documentRef.current.id === snapshotDocId;
        if (as || sameDocStillOpen) {
          pathRef.current = selected;
          setPath(selected);
          if (as) {
            load(d, selected, false);
          } else if (revisionRef.current === snapshotRevision) {
            setDocument(prev => ({
              ...prev,
              layout:
                prev.layout.template === 'imported-psd' && d.layout.template === 'imported-psd'
                  ? {
                      ...prev.layout,
                      artwork: {
                        ...prev.layout.artwork,
                        originalPreview: d.layout.artwork.originalPreview,
                      },
                    }
                  : prev.layout,
              metadata: { ...prev.metadata, updatedAt },
            }));
            setDirty(false);
          }
        }
        try {
          await recordSaveVersion(d, selected, as ? 'save-as' : 'manual');
        } catch {
          // Histórico de salvamento nunca bloqueia a gravação
        }
        report(100, autoRoute?.shouldRouteToFolder ? `Salvo em ${autoRoute.folderName}` : 'Salvo localmente');
        return {
          path: selected,
          document: d,
          autoSavedFolderName: autoRoute?.shouldRouteToFolder ? autoRoute.folderName : undefined,
          ...(nativePsdBlockedReason ? { notice: nativePsdBlockedReason } : {}),
        };
      }

      // GATILHO DE CONVERSÃO PELO SALVAMENTO (decisão do Lucas, 2026-12-12):
      // Salvar/Salvar Como um PSD importado cujo formato SELECIONADO difere
      // do formato real do canvas converte ANTES de gravar: gera a cópia
      // convertida (ou o arquivo restaurado, na volta ao formato de origem
      // do registro), troca o documento corrente para ela e o salvamento
      // normal, logo abaixo, grava as edições atuais NELA. O arquivo
      // original nunca é sobrescrito por este gatilho. Fora do gatilho:
      // autosave (snapshot interno), "Salvar projeto" (fluxo 'project'),
      // edição em lote (suppressFormatConversion), documentos clássicos e
      // formato selecionado igual ao real (decisão pura em
      // decideSaveFormatConversion).
      let saveConversion: {
        outputPath: string;
        kind: 'converted' | 'restored';
        plan: FormatConversionPlan;
      } | null = null;
      if (
        flowKind === 'psd' &&
        plan.writePsd &&
        !isAutoSave &&
        !saveOpts?.suppressFormatConversion
      ) {
        const conversionDecision = decideSaveFormatConversion(d);
        if (conversionDecision.kind !== 'none') {
          report(
            30,
            conversionDecision.kind === 'restore'
              ? 'Restaurando o formato original do cartaz…'
              : 'Convertendo o formato do cartaz…'
          );
          const outcome = await runSaveFormatConversion(conversionDecision, d, { as });
          if (outcome.status === 'picker-cancelled') return null;
          if (outcome.status === 'aborted') {
            // Cancelar a substituição da cópia cancela o SALVAMENTO
            // INTEIRO: nada foi gravado (desenho aprovado).
            return {
              path: null,
              document: d,
              autoSavedFolderName: undefined,
              aborted: true,
              notice: outcome.notice,
            };
          }
          if (outcome.status === 'done') {
            saveConversion = {
              outputPath: outcome.outputPath,
              kind: outcome.kind,
              plan: outcome.plan,
            };
            activePath = outcome.outputPath;
            // O documento corrente agora é a cópia: destino, exportação
            // das edições e reconciliação final operam sobre ela.
            d = current();
            snapshotDocId = d.id;
            snapshotRevision = revisionRef.current;
          }
          // outcome 'none' (o motor recusou como no-op ao reler o disco):
          // segue o salvamento normal, sem conversão.
        }
      }

      let effectiveLibraryRoot = saveOpts?.libraryRoot ?? null;
      if (!as && !isAutoSave && !effectiveLibraryRoot) {
        try {
          effectiveLibraryRoot = (await storage.listFiles()).root;
        } catch {
          effectiveLibraryRoot = null;
        }
      }
      const autoRoute =
        !saveConversion && !as && !isAutoSave
          ? resolveAutoSaveTargetPath({
              doc: d,
              activePath,
              libraryRoot: effectiveLibraryRoot,
              suggestedFileName: suggestedPsdName,
            })
          : null;

      // O destino é resolvido para O ARTEFATO do fluxo: Salvar/Salvar Como miram
      // o PSD; "Salvar projeto" (e documentos clássicos) miram o .skcartaz.
      // Nenhum fluxo manual grava os dois.
      const writingPsd = plan.writePsd;
      let selected: string | null = null;
      let autoSavedFolderName: string | undefined;
      if (saveConversion) {
        // Destino forçado: o arquivo gerado pela conversão/restauração —
        // sem roteamento de pasta e sem novo diálogo de destino.
        selected = saveConversion.outputPath;
      } else if (autoRoute?.shouldRouteToFolder && effectiveLibraryRoot) {
        try {
          await storage.createFolder(effectiveLibraryRoot, autoRoute.folderName);
        } catch {
          // Pasta já existe no disco — segue normalmente
        }
        selected = writingPsd ? autoRoute.targetPsdPath : autoRoute.targetSkPath;
        autoSavedFolderName = autoRoute.folderName;
      } else if (as || !activePath) {
        const chosen = await storage.chooseSave(writingPsd ? suggestedPsdName : suggestedSkName);
        selected = chosen ? forcePathExtension(chosen, writingPsd ? 'psd' : 'skcartaz') : null;
      } else {
        const companions = deriveCompanionPaths(activePath);
        selected = writingPsd ? companions.psdPath : companions.skPath;
      }
      if (!selected) return null;

      let resolvedSelected = selected;
      let { psdPath: destPsdPath, skPath: destSkPath } = deriveCompanionPaths(selected);
      let allowSamePathExport = false;

      const srcPath = d.layout.template === 'imported-psd' ? d.layout.artwork?.source?.sourcePath : null;
      const targetsSameStorePsd = Boolean(
        writingPsd &&
          d.layout.template === 'imported-psd' &&
          srcPath &&
          !isOfficialStarterPsdName(srcPath) &&
          isSamePsdPath(destPsdPath, srcPath)
      );

      if (saveConversion) {
        // A cópia acabou de ser gerada pelo gatilho (e a substituição dela,
        // confirmada naquele passo): a exportação das edições atuais grava
        // nela mesma, tendo a própria cópia como fonte — mesmo caminho
        // autorizado, sem modal de conflito e sem a guarda de "outro nome"
        // do Salvar Como (o caminho foi escolhido/derivado na conversão).
        allowSamePathExport = true;
      } else if (targetsSameStorePsd && options?.resolvePsdConflict && !saveOpts?.skipOverwriteConfirm) {
        const currentTargetName = destPsdPath.split(/[\\/]/).pop() || suggestedPsdName;
        const resolution = await options.resolvePsdConflict({
          currentFileName: currentTargetName,
          destinationPath: destPsdPath,
          isSameAsSource: true,
        });
        if (resolution.action === 'cancel') return null;
        if (resolution.action === 'replace') {
          allowSamePathExport = true;
        } else if (resolution.action === 'rename') {
          destPsdPath = replacePathFileName(destPsdPath, resolution.newFileName);
          destSkPath = deriveCompanionPaths(destPsdPath).skPath;
          resolvedSelected = destPsdPath;
          allowSamePathExport = false;
        }
      } else if (as && activePath) {
        const activeCompanions = deriveCompanionPaths(activePath);
        const activeArtifactPath = writingPsd ? activeCompanions.psdPath : activeCompanions.skPath;
        if (resolvedSelected === activeArtifactPath) {
          throw new Error('Salvar como exige outro nome para preservar o original.');
        }
      }

      const activeArtifactPath = activePath
        ? writingPsd
          ? deriveCompanionPaths(activePath).psdPath
          : deriveCompanionPaths(activePath).skPath
        : null;
      const isOverwritingActiveFile = !as && activeArtifactPath !== null && resolvedSelected === activeArtifactPath;
      if (!allowSamePathExport && isOverwritingActiveFile && targetsSameStorePsd) {
        allowSamePathExport = true;
      }

      // Confirmação acessível ao sobrescrever o artefato atual (apenas no
      // salvamento manual quando não houve modal de conflito PSD). O backup
      // .bak.skcartaz é criado pelo fluxo que sobrescreve o .skcartaz e,
      // desde a correção de 2026-12-23, também antes de atualizar um
      // companion existente no fluxo de PSD (lá embaixo, junto da exportação).
      if (isOverwritingActiveFile) {
        const docName = resolvedSelected.split(/[\\/]/).pop() || 'cartaz';
        const skipConfirm =
          Boolean(saveOpts?.skipOverwriteConfirm) ||
          Boolean(saveConversion) ||
          (targetsSameStorePsd && Boolean(options?.resolvePsdConflict));
        const confirmed = skipConfirm
          ? true
          : options?.confirmAction
          ? await options.confirmAction(
              writingPsd
                ? {
                    title: 'Salvar alterações no cartaz existente?',
                    description: `O arquivo PSD "${docName}" será atualizado com os textos e camadas atuais.`,
                    note: 'O PSD é o artefato deste salvamento. Se já existir um documento .skcartaz companheiro deste cartaz, ele será atualizado junto (com backup .bak.skcartaz); nenhum .skcartaz novo é criado.',
                    confirmLabel: 'Salvar PSD',
                    cancelLabel: 'Cancelar',
                    tone: 'primary',
                  }
                : {
                    title: 'Salvar alterações no cartaz existente?',
                    description: `As novas alterações serão gravadas em "${docName}".`,
                    note: 'Um backup de segurança (.bak.skcartaz) da versão anterior será criado automaticamente antes de sobrescrever.',
                    confirmLabel: 'Salvar e criar backup',
                    cancelLabel: 'Cancelar',
                    tone: 'primary',
                  }
            )
          : true;
        if (!confirmed) return null;

        if (!writingPsd && backedUpPathRef.current !== destSkPath) {
          report(32, 'Criando cópia de segurança…');
          await yieldToMain();
          try {
            const oldContent = await storage.files<string>({ action: 'read', path: destSkPath });
            const backupPath = destSkPath.replace(/\.skcartaz$/i, '') + '.bak.skcartaz';
            await storage.files<string>({ action: 'save', path: backupPath, content: oldContent, overwrite: true });
            backedUpPathRef.current = destSkPath;
          } catch {
            // Backup não bloqueia o salvamento
          }
        }
      }

      // Etapa 1 (2026-12-24): o destino deste salvamento é um PSD NOVO
      // gerenciado pelo app? A fronteira é a existência do arquivo ANTES de
      // qualquer gravação deste salvamento:
      // - com conversão/restauração pelo salvamento, a cópia é gerada por
      //   ESTA operação (o gatilho nunca sobrescreve o original; substituir
      //   uma cópia anterior foi confirmado explicitamente nela) — a cópia
      //   (re)nasce aqui;
      // - sem conversão, basta o destino não existir no disco neste ponto
      //   (Salvar Como para nome novo, primeiro salvamento roteado, primeiro
      //   salvamento de um documento): nada gravou o destino ainda.
      // PSD que já existia NUNCA é "novo": salvar sobre ele segue sem criar
      // companion (decisão de 2026-12-11). Sem conseguir verificar, presume-se
      // que existia — na dúvida, não criar.
      let destinationPsdIsNew = false;
      if (writingPsd && plan.createCompanionForNewPsd) {
        if (saveConversion) {
          destinationPsdIsNew = true;
        } else {
          const destPsdExisted = await storage.fileExists(destPsdPath).catch(() => true);
          destinationPsdIsNew = !destPsdExisted;
        }
      }

      // Fluxo 'psd' (Salvar / Salvar Como): o PSD derivado é o artefato.
      // A exportação roda sempre neste fluxo — a trava de segurança de mesmo
      // caminho mora dentro de exportDerivedPsdDirect (retorna ok:false) e o
      // resultado é conferido com assertPsdExportOk logo abaixo: erro de
      // gravação do PSD NUNCA é engolido; ele aborta o salvamento e aparece
      // para o usuário. Confirmada a exportação, um .skcartaz companheiro
      // EXISTENTE do destino é atualizado (bloco seguinte, correção 2026-12-23).
      // Reconexão da fonte ocorrida NESTE salvamento (recuperação de leitura
      // dentro da exportação): a sincronização do companion preserva o
      // registro da fonte localizada — desenho de 2026-12-14 (persistSourceRelink).
      let relinkedSourceInSave: { sourcePath: string; fileName: string } | null = null;
      if (writingPsd && d.layout.template === 'imported-psd') {
          report(48, 'Atualizando camadas do arquivo PSD…');
          await yieldToMain();

          const wholePart = d.layout.artwork.priceParts.find(p => p.role === 'whole');
          const fractionPart = d.layout.artwork.priceParts.find(p => p.role === 'fraction');
          const catPart = d.layout.artwork.templateParts?.find(p => p.role === 'category');
          const titlePart = d.layout.artwork.templateParts?.find(p => p.role === 'title');
          const compPart = d.layout.artwork.templateParts?.find(p => p.role === 'complement');
          const packPart = d.layout.artwork.templateParts?.find(p => p.role === 'packaging');
          const valPart = d.layout.artwork.priceParts.find(p => p.role === 'validity');
          const wholeVal = formatCentsBr(d.product.priceCents).split(',')[0];
          const fractionVal = formatCentsBr(d.product.priceCents).split(',')[1];
          // Regra de formato (2026-12-17): no A6 a faixa de caixa não sai
          // nem no PSD salvo; os dados de caixa do documento são preservados.
          const boxProduct = productWithEffectiveBoxPrice(d.product, d.layout.paper);
          const effectiveBoxCents = resolveEffectiveBoxPriceCents(boxProduct);
          const boxWholeVal = effectiveBoxCents !== undefined
            ? String(Math.floor(effectiveBoxCents / 100))
            : undefined;
          const boxFractionVal = effectiveBoxCents !== undefined
            ? String(effectiveBoxCents % 100).padStart(2, '0')
            : undefined;

          let sourceBuffer: ArrayBuffer | undefined;
          let sourcePathToUse = srcPath;
          if (!srcPath || srcPath.startsWith('/templates/')) {
            try {
              sourceBuffer = await fetchTemplateBuffer(getPosterModel(d));
              sourcePathToUse = undefined;
            } catch {
              // fallback
            }
          }

          const artworkForExport = d.layout.artwork;
          const buildExportPayload = (srcPath: string | undefined) => ({
              sourcePsdPath: srcPath,
              sourcePsdBuffer: sourceBuffer,
              outputPsdPath: destPsdPath,
              allowSamePath: allowSamePathExport,
              category: (d.product as any).category,
              title: d.product.name,
              complement: d.product.complement,
              packaging: d.product.unit,
              whole: wholeVal,
              fraction: fractionVal,
              validityText: (d.product as any).validityText,
              hasBoxPrice: Boolean((boxProduct as any).hasBoxPrice),
              boxQuantity: Number((d.product as any).boxQuantity) || 12,
              boxUnitLabel: ((d.product as any).boxUnitLabel as string) || 'UND.',
              boxWhole: boxWholeVal,
              boxFraction: boxFractionVal,
              boxPackageType: (d.product as any).boxPackageType,
              boxPackageLabel: (d.product as any).boxPackageLabel,
              unitBadgeMode: (d.product as any).unitBadgeMode,
              posterModel: getPosterModel(d),
              forcePriceExpansion: Boolean((d.product as any).priceExpansion),
              layerAdjustments: extractLayerAdjustmentsForExport(
                artworkForExport,
                isBoxPriceSuppressedForDocument(d.product, d.layout.paper)
              ),
              artworkBounds: extractArtworkPartBounds(artworkForExport),
              artworkTransforms: extractArtworkPartTransforms(artworkForExport),
              artworkOriginalTexts: extractArtworkOriginalTexts(artworkForExport),
              roles: {
                wholeLayerId: wholePart?.layerId,
                fractionLayerId: fractionPart?.layerId,
                decimalLayerId: artworkForExport.priceParts.find(p => p.role === 'decimal')?.layerId,
                fractionRuleLayerId: artworkForExport.priceParts.find(p => p.role === 'fractionRule')?.layerId,
                categoryLayerId: catPart?.layerId,
                titleLayerId: titlePart?.layerId,
                complementLayerId: compPart?.layerId,
                packagingLayerId: packPart?.layerId,
                validityLayerId: valPart?.layerId,
                boxDividerLayerId: artworkForExport.boxParts?.find(p => p.role === 'boxDivider' && !isVirtualBoxLayerId(p.layerId))?.layerId,
                boxLabelLayerId: artworkForExport.boxParts?.find(p => p.role === 'boxLabel' && !isVirtualBoxLayerId(p.layerId))?.layerId,
                boxQtyLayerId: artworkForExport.boxParts?.find(p => p.role === 'boxQuantity' && !isVirtualBoxLayerId(p.layerId))?.layerId,
                boxWholeLayerId: artworkForExport.boxParts?.find(p => p.role === 'boxWhole' && !isVirtualBoxLayerId(p.layerId))?.layerId,
                boxFractionLayerId: artworkForExport.boxParts?.find(p => p.role === 'boxFraction' && !isVirtualBoxLayerId(p.layerId))?.layerId,
                boxFractionRuleLayerId: artworkForExport.boxParts?.find(p => p.role === 'boxFractionRule' && !isVirtualBoxLayerId(p.layerId))?.layerId,
                boxDecimalLayerId: artworkForExport.boxParts?.find(p => p.role === 'boxDecimal' && !isVirtualBoxLayerId(p.layerId))?.layerId,
              },
            });
          let exp = await exportDerivedPsdDirect(buildExportPayload(sourcePathToUse || undefined));
          if (
            !exp.ok &&
            !sourceBuffer &&
            srcPath &&
            !saveOpts?.suppressFormatConversion &&
            classifySourceReadFailure(exp.error)
          ) {
            // Recuperação de leitura (2026-12-14): a fonte registrada não
            // pôde ser lida (movida/renomeada ou sem autorização). Localiza,
            // reconecta e repete a exportação UMA vez; cancelar aborta o
            // salvamento sem gravar nada. O salvamento a serviço da edição
            // em lote (suppressFormatConversion) fica FORA: o lote mantém o
            // comportamento atual de erro, sem diálogo no meio.
            const relocation = await relocateSourceWithDialog(srcPath);
            if (relocation.status === 'cancelled') {
              throw new Error(sourceRelinkAbortedMessage('Salvamento'));
            }
            if (relocation.status === 'relinked') {
              relinkedSourceInSave = { sourcePath: relocation.sourcePath, fileName: relocation.fileName };
              exp = await exportDerivedPsdDirect(buildExportPayload(relocation.sourcePath));
            }
          }
          // Sem try/catch silencioso: ok:false (inclusive a trava de mesmo
          // caminho) e qualquer exceção da gravação/leitura abortam o
          // salvamento com o erro visível para o usuário.
          assertPsdExportOk(exp);
          report(70, 'Verificando integridade do PSD…');
          await yieldToMain();
          const derived = await readPsdByPath(destPsdPath);
          const analysis = await analyzePsd(derived.buffer, derived.name, derived.path);
          d.layout.artwork.source = {
            ...d.layout.artwork.source,
            fileName: analysis.fileName,
            sha256: analysis.hash,
            sourcePath: destPsdPath,
          };
      }

      // Correção 2026-12-23 (bug "salvar não persiste", Opção 1 do Lucas):
      // a reabertura lê PRIMEIRO o .skcartaz companheiro do destino — se ele
      // existe e fica congelado, ele vence o PSD recém-gravado e as edições
      // "somem" ao fechar/reabrir (o F7, aliás, só vive no documento). Então,
      // com a exportação do PSD já confirmada e a fonte reconciliada em `d`,
      // um companion EXISTENTE é atualizado com o documento atual, reusando o
      // mecanismo do fluxo de projeto (backup .bak.skcartaz + saveDocument).
      // Companion inexistente NÃO é criado sobre PSD preexistente: a decisão
      // de 2026-12-11 ("Salvar não cria arquivo irmão") fica intacta — só
      // acaba o companion desatualizado. (A exceção da Etapa 1, para PSD
      // novo criado por este salvamento, está no parágrafo seguinte.) O destino aqui é sempre o caminho FINAL do documento
      // (destSkPath deriva de `selected`, já resolvido: conversão, roteamento
      // de pasta ou caminho ativo), que é o companion que a reabertura vai ler.
      // Erro ao gravar o companion PROPAGA, como no fluxo de projeto: falhar
      // em silêncio recriaria exatamente este bug.
      //
      // Etapa 1 (2026-12-24): se o companion NÃO existe mas este salvamento
      // CRIOU um PSD novo gerenciado (destinationPsdIsNew: cópia de
      // conversão, Salvar Como para destino inexistente, primeiro
      // salvamento roteado), o companion NASCE junto, com o mesmo documento
      // — sem ele, o PSD novo é órfão e a biblioteca o classifica como
      // inválido após o reinício. A criação é sem backup (não há versão
      // anterior) e sem sobrescrever (o companion não existe por hipótese);
      // erro também propaga. PSD preexistente sem companion continua sem
      // companion: a decisão de 2026-12-11 vale onde ela nasceu.
      if (plan.syncExistingCompanion || plan.createCompanionForNewPsd) {
        const companionExists = await storage.fileExists(destSkPath).catch(() => false);
        // Se a fonte foi RECONECTADA neste salvamento, o companion guarda o
        // registro da fonte localizada (caminho/nome/hash do documento
        // reconectado, já em documentRef) — não o destino da exportação,
        // que a reconciliação acima apontou em `d`. É o mesmo registro que
        // persistSourceRelink grava; aqui ele viaja junto das edições.
        let docToSync = d;
        if (relinkedSourceInSave && d.layout.template === 'imported-psd') {
          const refDoc = documentRef.current;
          if (
            refDoc.layout.template === 'imported-psd' &&
            refDoc.layout.artwork.source.sourcePath === relinkedSourceInSave.sourcePath
          ) {
            docToSync = {
              ...d,
              layout: {
                ...d.layout,
                artwork: { ...d.layout.artwork, source: refDoc.layout.artwork.source },
              },
            };
          }
        }
        if (companionExists) {
          report(78, 'Atualizando documento companheiro…');
          await yieldToMain();
          try {
            const oldContent = await storage.files<string>({ action: 'read', path: destSkPath });
            const backupPath = destSkPath.replace(/\.skcartaz$/i, '') + '.bak.skcartaz';
            await storage.files<string>({ action: 'save', path: backupPath, content: oldContent, overwrite: true });
          } catch {
            // Backup não bloqueia a atualização (mesma tolerância do fluxo de projeto)
          }
          await storage.saveDocument(destSkPath, docToSync, true);
        } else if (plan.createCompanionForNewPsd && destinationPsdIsNew) {
          report(78, 'Gravando documento companheiro…');
          await yieldToMain();
          await storage.saveDocument(destSkPath, docToSync, false);
        }
      }

      // O .skcartaz como artefato só é gravado quando o plano do fluxo manda:
      // no comando explícito "Salvar projeto" (ou em documentos clássicos,
      // cuja única forma de arquivo é o próprio documento). No fluxo de PSD
      // este bloco é pulado — nenhum arquivo irmão é CRIADO por ele (um
      // companion existente já foi atualizado no bloco acima).
      if (plan.writeSkcartaz) {
        report(84, 'Gravando arquivo no disco…');
        await yieldToMain();
        const allowOverwriteAutoRouted = Boolean(autoSavedFolderName);
        if (allowOverwriteAutoRouted) {
          try {
            const existingContent = await storage.files<string>({ action: 'read', path: destSkPath });
            const backupPath = destSkPath.replace(/\.skcartaz$/i, '') + '.bak.skcartaz';
            await storage.files<string>({ action: 'save', path: backupPath, content: existingContent, overwrite: true });
          } catch {
            // Arquivo ainda não existia na pasta de destino — segue sem backup
          }
        }
        // Neste fluxo o .skcartaz É o artefato: erro de gravação propaga.
        await storage.saveDocument(
          destSkPath,
          d,
          isOverwritingActiveFile || allowOverwriteAutoRouted
        );
      }

      // Reconcilia estado sem sobrescrever edições digitadas enquanto o arquivo gravava
      const sameDocStillOpen = documentRef.current.id === snapshotDocId;
      if (as) {
        load(d, resolvedSelected, false);
      } else if (sameDocStillOpen) {
        pathRef.current = resolvedSelected;
        setPath(resolvedSelected);
        if (revisionRef.current === snapshotRevision) {
          setDocument(prev => {
            const nextLayout =
              prev.layout.template === 'imported-psd' && d.layout.template === 'imported-psd'
                ? {
                    ...prev.layout,
                    artwork: {
                      ...prev.layout.artwork,
                      source: d.layout.artwork.source,
                      originalPreview: d.layout.artwork.originalPreview,
                    },
                  }
                : prev.layout;
            return {
              ...prev,
              layout: nextLayout,
              metadata: { ...prev.metadata, updatedAt },
            };
          });
          setDirty(false);
        }
      }

      try {
        await recordSaveVersion(d, resolvedSelected, as ? 'save-as' : 'manual');
      } catch {
        // Histórico de salvamento nunca bloqueia a gravação
      }

      report(100, autoSavedFolderName ? `Salvo em ${autoSavedFolderName}` : 'Salvo no computador');
      if (saveConversion) {
        return {
          path: resolvedSelected,
          document: d,
          autoSavedFolderName,
          conversion: {
            kind: saveConversion.kind,
            outputPath: saveConversion.outputPath,
            targetCanvas: saveConversion.plan.targetCanvas,
            factor: saveConversion.plan.factor,
            effectivePpiWarning: saveConversionEffectivePpiWarning(saveConversion.plan),
          },
          notice: buildSaveConversionNotice({
            kind: saveConversion.kind,
            outputPath: saveConversion.outputPath,
            plan: saveConversion.plan,
          }),
        };
      }
      return {
        path: resolvedSelected,
        document: d,
        autoSavedFolderName,
        ...(nativePsdBlockedReason ? { notice: nativePsdBlockedReason } : {}),
      };
    },
    /**
     * Ação explícita "Converter formato…" (2026-12-12, plano D1–D7):
     * gera uma CÓPIA do PSD já nascida no formato-alvo e a abre como
     * documento corrente (D5). O original nunca é tocado; o fluxo de
     * salvamento não é usado nem alterado por este comando.
     */
    async convertFormat(targetConfig: PosterFormatConfig) {
      const d = current();
      const eligibility = getFormatConversionEligibility(d);
      if (!eligibility.ok) throw new Error(eligibility.reason);
      if (d.layout.template !== 'imported-psd') {
        throw new Error('A conversão de formato só se aplica a cartazes de PSD importado.');
      }
      const artwork = d.layout.artwork;
      const sourcePath = artwork.source.sourcePath as string;
      const plan = computeConversionPlan(
        artwork.canvas,
        targetConfig,
        artwork.canvas.resolutionPpi
      );
      if (plan.isNoop) {
        return { status: 'noop' as const, plan, outputPath: null as string | null };
      }
      const folderBase = pathRef.current ?? sourcePath;
      let fileName = buildConvertedPsdFileName(artwork.source.fileName, targetConfig.paper);
      let outputPath = replacePathFileName(folderBase, fileName);
      if (isSamePsdPath(outputPath, sourcePath)) {
        fileName = fileName.replace(/\.psd$/i, ' (2).psd');
        outputPath = replacePathFileName(folderBase, fileName);
      }
      if (isTauri() && (await storage.fileExists(outputPath))) {
        const confirmed = options?.confirmAction
          ? await options.confirmAction({
              title: 'A cópia convertida já existe',
              description: `O arquivo "${fileName}" já existe. Ele é uma cópia gerada por uma conversão anterior — o PSD original não será tocado. Deseja substituir a cópia?`,
              note: 'Somente a cópia convertida é substituída; o arquivo-fonte permanece intacto.',
              confirmLabel: 'Substituir cópia',
              cancelLabel: 'Cancelar',
              tone: 'warning',
            })
          : false;
        if (!confirmed) return { status: 'cancelled' as const, plan, outputPath };
      }
      const rolesByLayerId = new Map<string, string>();
      for (const part of [
        ...artwork.priceParts,
        ...(artwork.templateParts ?? []),
        ...(artwork.boxParts ?? []),
        ...(artwork.extraParts ?? []),
      ]) {
        if (part?.layerId && !rolesByLayerId.has(part.layerId)) {
          rolesByLayerId.set(part.layerId, part.role);
        }
      }
      const buildRequest = (srcPath: string) => ({
        sourcePsdPath: srcPath,
        outputPsdPath: outputPath,
        mode: getPosterModel(d),
        targetConfig,
        fromPaper: d.layout.paper,
        ppi: artwork.canvas.resolutionPpi,
        artworkBounds: extractArtworkPartBounds(artwork),
        artworkTransforms: extractArtworkPartTransforms(artwork),
        artworkOriginalTexts: extractArtworkOriginalTexts(artwork),
        layerAdjustments: extractLayerAdjustmentsFromArtwork(artwork),
        rolesByLayerId,
      });
      let res = await convertPsdFormatDirect(buildRequest(sourcePath));
      if (!res.ok && !res.noop && classifySourceReadFailure(res.error)) {
        // Recuperação de leitura (2026-12-14): localiza a fonte,
        // reconecta e repete a conversão UMA vez. Cancelar aborta sem
        // gravar nada.
        const relocation = await relocateSourceWithDialog(sourcePath);
        if (relocation.status === 'cancelled') {
          throw new Error(sourceRelinkAbortedMessage('Conversão de formato'));
        }
        if (relocation.status === 'relinked') {
          res = await convertPsdFormatDirect(buildRequest(relocation.sourcePath));
        }
      }
      if (!res.ok) {
        if (res.noop) {
          return { status: 'noop' as const, plan: res.plan ?? plan, outputPath: null as string | null };
        }
        throw new Error(res.error || 'Falha ao converter o formato do cartaz.');
      }
      const derived = await readPsdByPath(outputPath);
      const analysis = await analyzePsd(derived.buffer, derived.name, derived.path);
      const newArtwork = buildArtwork(analysis, analysis.suggested, analysis.templateSuggested);
      const newDoc: Cartaz = {
        ...d,
        id: crypto.randomUUID(),
        layout: {
          template: 'imported-psd',
          paper: targetConfig.paper,
          orientation: targetConfig.orientation,
          ...(targetConfig.customWidthMm
            ? { customWidthMm: targetConfig.customWidthMm }
            : {}),
          ...(targetConfig.customHeightMm
            ? { customHeightMm: targetConfig.customHeightMm }
            : {}),
          artwork: newArtwork,
        },
        metadata: { ...d.metadata, updatedAt: new Date().toISOString() },
      };
      // Etapa 1 (2026-12-24): a cópia convertida é um PSD novo gerenciado
      // pelo app — ela nasce COM o documento companheiro (.skcartaz), com
      // o documento convertido (a fonte dele é a própria cópia). Sem o
      // companion, a biblioteca só enxerga o documento em sessão (via
      // upsert em memória) e classifica a cópia como inválida após o
      // reinício. Sobrescrever é o caso da cópia substituída com
      // confirmação acima: o companion antigo era da cópia anterior.
      // Falha aqui aborta a troca de documento (o original segue aberto);
      // a cópia em disco fica como estava antes da Etapa 1 e o erro é
      // visível — nada de sucesso silencioso.
      if (isTauri()) {
        await storage.saveDocument(deriveCompanionPaths(outputPath).skPath, newDoc, true);
      }
      load(newDoc, outputPath, false);
      return {
        status: 'converted' as const,
        plan: res.plan ?? plan,
        outputPath,
        printPrep: res.printPrep,
      };
    },
    /**
     * Ação explícita "Preparar cópia para Expositor 2×2 (driver
     * Epson)…" (2026-12-15, proposta aprovada D1–D8): gera UMA cópia
     * nova em A3 exato no PPI-alvo (300/450/600), com as edições atuais
     * aplicadas, pronta para o CS6 imprimir pelo modo "2x2 Pôster" do
     * driver Epson. Exportação TERMINAL (D3): o documento corrente NÃO
     * muda — o original continua aberto e editável, e a cópia (que a
     * 450/600 PPI excede os tetos de reanálise do editor) não é
     * reaberta. O arquivo-fonte nunca é tocado.
     */
    async prepareExpositorDriverCopy(targetPpi: number) {
      const d = current();
      const eligibility = getExpositorDriverEligibility(d);
      if (!eligibility.ok) throw new Error(eligibility.reason);
      if (d.layout.template !== 'imported-psd') {
        throw new Error('A preparação do Expositor 2×2 só se aplica a cartazes de PSD importado.');
      }
      const artwork = d.layout.artwork;
      const sourcePath = artwork.source.sourcePath as string;
      const plan: ExpositorDriverPrepPlan = computeExpositorDriverPlan(
        artwork.canvas,
        artwork.canvas.resolutionPpi,
        targetPpi
      );
      const folderBase = pathRef.current ?? sourcePath;
      const fileName = buildExpositorDriverPsdFileName(artwork.source.fileName, targetPpi);
      const outputPath = replacePathFileName(folderBase, fileName);
      if (isTauri() && (await storage.fileExists(outputPath))) {
        const confirmed = options?.confirmAction
          ? await options.confirmAction({
              title: 'A cópia do Expositor já existe',
              description: `O arquivo "${fileName}" já existe. Ele é uma cópia gerada por uma preparação anterior — o PSD original não será tocado. Deseja substituir a cópia?`,
              note: 'Somente a cópia do Expositor é substituída; o arquivo-fonte permanece intacto.',
              confirmLabel: 'Substituir cópia',
              cancelLabel: 'Cancelar',
              tone: 'warning',
            })
          : false;
        if (!confirmed) return { status: 'cancelled' as const, plan, outputPath };
      }
      const rolesByLayerId = new Map<string, string>();
      for (const part of [
        ...artwork.priceParts,
        ...(artwork.templateParts ?? []),
        ...(artwork.boxParts ?? []),
        ...(artwork.extraParts ?? []),
      ]) {
        if (part?.layerId && !rolesByLayerId.has(part.layerId)) {
          rolesByLayerId.set(part.layerId, part.role);
        }
      }
      const wholePart = artwork.priceParts.find(p => p.role === 'whole');
      const fractionPart = artwork.priceParts.find(p => p.role === 'fraction');
      const catPart = artwork.templateParts?.find(p => p.role === 'category');
      const titlePart = artwork.templateParts?.find(p => p.role === 'title');
      const compPart = artwork.templateParts?.find(p => p.role === 'complement');
      const packPart = artwork.templateParts?.find(p => p.role === 'packaging');
      const valPart = artwork.priceParts.find(p => p.role === 'validity');
      const effectiveBoxCents = resolveEffectiveBoxPriceCents(d.product);
      const buildRequest = (srcPath: string) => ({
        sourcePsdPath: srcPath,
        outputPsdPath: outputPath,
        mode: getPosterModel(d),
        targetPpi,
        sourcePpi: artwork.canvas.resolutionPpi,
        artworkBounds: extractArtworkPartBounds(artwork),
        artworkTransforms: extractArtworkPartTransforms(artwork),
        artworkOriginalTexts: extractArtworkOriginalTexts(artwork),
        layerAdjustments: extractLayerAdjustmentsFromArtwork(artwork),
        rolesByLayerId,
        edits: {
          category: (d.product as any).category,
          title: d.product.name,
          complement: d.product.complement,
          packaging: d.product.unit,
          whole: formatCentsBr(d.product.priceCents).split(',')[0],
          fraction: formatCentsBr(d.product.priceCents).split(',')[1],
          validityText: (d.product as any).validityText,
          hasBoxPrice: Boolean((d.product as any).hasBoxPrice),
          boxQuantity: Number((d.product as any).boxQuantity) || 12,
          boxUnitLabel: ((d.product as any).boxUnitLabel as string) || 'UND.',
          boxWhole:
            effectiveBoxCents !== undefined ? String(Math.floor(effectiveBoxCents / 100)) : undefined,
          boxFraction:
            effectiveBoxCents !== undefined
              ? String(effectiveBoxCents % 100).padStart(2, '0')
              : undefined,
          boxPackageType: (d.product as any).boxPackageType,
          boxPackageLabel: (d.product as any).boxPackageLabel,
          unitBadgeMode: (d.product as any).unitBadgeMode,
          posterModel: getPosterModel(d),
          forcePriceExpansion: Boolean((d.product as any).priceExpansion),
          roles: {
            wholeLayerId: wholePart?.layerId,
            fractionLayerId: fractionPart?.layerId,
            decimalLayerId: artwork.priceParts.find(p => p.role === 'decimal')?.layerId,
            fractionRuleLayerId: artwork.priceParts.find(p => p.role === 'fractionRule')?.layerId,
            categoryLayerId: catPart?.layerId,
            titleLayerId: titlePart?.layerId,
            complementLayerId: compPart?.layerId,
            packagingLayerId: packPart?.layerId,
            validityLayerId: valPart?.layerId,
            boxDividerLayerId: artwork.boxParts?.find(p => p.role === 'boxDivider' && !isVirtualBoxLayerId(p.layerId))?.layerId,
            boxLabelLayerId: artwork.boxParts?.find(p => p.role === 'boxLabel' && !isVirtualBoxLayerId(p.layerId))?.layerId,
            boxQtyLayerId: artwork.boxParts?.find(p => p.role === 'boxQuantity' && !isVirtualBoxLayerId(p.layerId))?.layerId,
            boxWholeLayerId: artwork.boxParts?.find(p => p.role === 'boxWhole' && !isVirtualBoxLayerId(p.layerId))?.layerId,
            boxFractionLayerId: artwork.boxParts?.find(p => p.role === 'boxFraction' && !isVirtualBoxLayerId(p.layerId))?.layerId,
            boxFractionRuleLayerId: artwork.boxParts?.find(p => p.role === 'boxFractionRule' && !isVirtualBoxLayerId(p.layerId))?.layerId,
            boxDecimalLayerId: artwork.boxParts?.find(p => p.role === 'boxDecimal' && !isVirtualBoxLayerId(p.layerId))?.layerId,
          },
        },
      });
      let res = await prepareExpositorDriverPsdDirect(buildRequest(sourcePath));
      if (!res.ok && !res.noop && classifySourceReadFailure(res.error)) {
        // Recuperação de leitura (2026-12-14): localiza a fonte,
        // reconecta e repete a preparação UMA vez. Cancelar aborta sem
        // gravar nada.
        const relocation = await relocateSourceWithDialog(sourcePath);
        if (relocation.status === 'cancelled') {
          throw new Error(sourceRelinkAbortedMessage('Preparação do Expositor 2×2'));
        }
        if (relocation.status === 'relinked') {
          res = await prepareExpositorDriverPsdDirect(buildRequest(relocation.sourcePath));
        }
      }
      if (!res.ok) {
        if (res.noop) {
          return { status: 'noop' as const, plan: res.plan ?? plan, outputPath: null as string | null };
        }
        throw new Error(res.error || 'Falha ao preparar a cópia do Expositor 2×2.');
      }
      // D3: o documento corrente NÃO é trocado — a cópia é um arquivo de
      // saída para o CS6, não um novo documento de trabalho.
      return {
        status: 'prepared' as const,
        plan: res.plan ?? plan,
        outputPath,
        printPrep: res.printPrep,
        record: res.record,
        validation: res.validation,
      };
    },
    /**
     * Volta guiada "Restaurar formato original": só existe quando o
     * documento aberto é uma cópia convertida com registro (metadados
     * v2). Reconstrói o PSD no canvas original com os originais DO
     * REGISTRO (bit a bit) num arquivo novo — o original em disco e a
     * cópia convertida permanecem intactos.
     */
    async restoreConvertedFormat() {
      const d = current();
      if (d.layout.template !== 'imported-psd') {
        throw new Error('Este cartaz não é uma cópia convertida de PSD importado.');
      }
      const artwork = d.layout.artwork;
      const record = artwork.conversion;
      if (!record) {
        throw new Error('Este cartaz não possui registro de conversão de formato.');
      }
      const sourcePath = artwork.source.sourcePath;
      if (!sourcePath) {
        throw new Error('O PSD convertido não está acessível para restaurar o formato.');
      }
      if (
        artwork.canvas.width !== record.toCanvas.width ||
        artwork.canvas.height !== record.toCanvas.height
      ) {
        throw new Error('O canvas atual não corresponde ao da cópia convertida registrada.');
      }
      const folderBase = pathRef.current ?? sourcePath;
      let fileName = buildRestoredPsdFileName(artwork.source.fileName, record);
      let outputPath = replacePathFileName(folderBase, fileName);
      if (isSamePsdPath(outputPath, sourcePath)) {
        fileName = fileName.replace(/\.psd$/i, ' (2).psd');
        outputPath = replacePathFileName(folderBase, fileName);
      }
      if (isTauri() && (await storage.fileExists(outputPath))) {
        const confirmed = options?.confirmAction
          ? await options.confirmAction({
              title: 'O arquivo restaurado já existe',
              description: `O arquivo "${fileName}" já existe. Deseja substituí-lo pela nova restauração? O original e a cópia convertida não serão tocados.`,
              note: 'Somente o arquivo restaurado anterior é substituído.',
              confirmLabel: 'Substituir restauração',
              cancelLabel: 'Cancelar',
              tone: 'warning',
            })
          : false;
        if (!confirmed) return { status: 'cancelled' as const, outputPath };
      }
      const buildRequest = (srcPath: string) => ({
        sourcePsdPath: srcPath,
        outputPsdPath: outputPath,
        mode: getPosterModel(d),
        restoreFrom: record,
      });
      let res = await convertPsdFormatDirect(buildRequest(sourcePath));
      if (!res.ok && !res.noop && classifySourceReadFailure(res.error)) {
        // Recuperação de leitura (2026-12-14): localiza a fonte,
        // reconecta e repete a restauração UMA vez. Cancelar aborta sem
        // gravar nada.
        const relocation = await relocateSourceWithDialog(sourcePath);
        if (relocation.status === 'cancelled') {
          throw new Error(sourceRelinkAbortedMessage('Restauração de formato'));
        }
        if (relocation.status === 'relinked') {
          res = await convertPsdFormatDirect(buildRequest(relocation.sourcePath));
        }
      }
      if (!res.ok) {
        throw new Error(res.error || 'Falha ao restaurar o formato original.');
      }
      const derived = await readPsdByPath(outputPath);
      const analysis = await analyzePsd(derived.buffer, derived.name, derived.path);
      const newArtwork = buildArtwork(analysis, analysis.suggested, analysis.templateSuggested);
      const knownPapers = ['A6', 'A5', 'A4', 'A3', 'expositor-a3-2x2', 'custom'] as const;
      const restoredPaper = (knownPapers as readonly string[]).includes(record.fromPaper)
        ? (record.fromPaper as (typeof knownPapers)[number])
        : d.layout.paper;
      const newDoc: Cartaz = {
        ...d,
        id: crypto.randomUUID(),
        layout: {
          template: 'imported-psd',
          paper: restoredPaper,
          orientation: d.layout.orientation,
          artwork: newArtwork,
        },
        metadata: { ...d.metadata, updatedAt: new Date().toISOString() },
      };
      // Etapa 1 (2026-12-24): o arquivo restaurado é um PSD novo
      // gerenciado, como a cópia convertida — nasce COM o documento
      // companheiro (ver convertFormat). Falha aborta a troca de
      // documento com o erro visível.
      if (isTauri()) {
        await storage.saveDocument(deriveCompanionPaths(outputPath).skPath, newDoc, true);
      }
      load(newDoc, outputPath, false);
      return { status: 'restored' as const, outputPath };
    },
    async openSnapshot(snapshotDoc: Cartaz, filePath: string | null = null) {
      if (!await confirmDiscard()) return false;
      const cloned = deserialize(serialize(snapshotDoc));
      load(cloned, filePath, !filePath);
      return true;
    },
    /**
     * Etapa 4 do Incluir Arte (2026-12-31): grava o documento corrente
     * num destino NOVO da biblioteca — é o "Salvar na Biblioteca" da
     * inclusão. Usa a gravação de documento com `overwrite = false`:
     * destino já existente é RECUSADO com erro, nunca sobrescrito em
     * silêncio. Em caso de sucesso, o editor adota o destino como
     * caminho do documento (dirty limpo) e devolve o documento gravado
     * (com o preço do campo e a prévia atualizados, como no Salvar).
     * Em caso de erro, nada muda no editor: o documento segue aberto e
     * não salvo, para tentar de novo ou cancelar a inclusão.
     */
    async saveAsNewFile(destination: string): Promise<Cartaz> {
      const d = current();
      const updatedAt = new Date().toISOString();
      d.metadata = { ...d.metadata, updatedAt };
      // Mesma atualização de prévia do Salvar: a miniatura da biblioteca
      // nasce com os textos/preço atuais do documento.
      if (d.layout.template === 'imported-psd') {
        const freshPreview = await renderCartazPreviewDataUrl(d, 420);
        if (freshPreview) {
          d.layout = {
            ...d.layout,
            artwork: {
              ...d.layout.artwork,
              originalPreview: freshPreview,
            },
          };
        }
      }
      await storage.saveDocument(destination, d);
      load(d, destination, false);
      return d;
    },
    async restoreVersion(snapshotDoc: Cartaz) {
      let currentDocSnapshot: Cartaz = documentRef.current;
      try {
        currentDocSnapshot = current();
      } catch {
        // Mantém o último documento válido se o campo de preço estiver incompleto durante a digitação
      }
      try {
        await recordSaveVersion(currentDocSnapshot, pathRef.current, 'pre-restore');
      } catch {
        // Nunca bloqueia a restauração caso o armazenamento de histórico falhe
      }
      const cloned: Cartaz =
        typeof structuredClone === 'function'
          ? structuredClone(snapshotDoc)
          : (JSON.parse(JSON.stringify(snapshotDoc)) as Cartaz);
      cloned.id = documentRef.current.id;
      load(cloned, pathRef.current, true);
      return true;
    },
    async duplicate() { if (await confirmDiscard()) { load(duplicate(current()), null, true); return true; } return false; },
    /**
     * Reconexão pública da fonte (correção 2026-12-14): fluxos fora do
     * hook que leem o PSD-fonte pelo caminho (a montagem no App) chamam
     * isto após o usuário localizar o arquivo, para o documento aberto —
     * e o seu registro — passarem a apontar para o caminho novo.
     */
    relinkSourcePath(newSourcePath: string, newFileName: string) {
      relinkDocumentSource(newSourcePath, newFileName);
    },
    relocate(old: string, next: string) { if (path === old || path?.startsWith(old + '\\') || path?.startsWith(old + '/')) setPath(next + path.slice(old.length)); },
    removed(old: string) { if (path === old || path?.startsWith(old + '\\') || path?.startsWith(old + '/')) { setPath(null); markDirty(); } },
  };
}
