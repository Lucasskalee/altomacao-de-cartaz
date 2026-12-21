import type { ImportedArtwork } from '../cartazes/types';
import type { ColumnMapping } from '../ofertas/excel';
import type { PsdLayerAdjustmentSpec } from './directExport';

export type PhotoshopStatus = {
  available: boolean;
  exePath: string | null;
  version: string | null;
  productName: string | null;
  automationMode: string;
  details: string;
};

export type ScannedPsdEntry = {
  name: string;
  path: string;
  size: number;
  modifiedAt?: number | null;
};

export type ScantechItemStatus = 'pronto' | 'sem-psd' | 'inconsistente' | 'exportado' | 'erro-exportacao';

export type VisualApproval = {
  f7: string;
  priceCents: number;
  validityText: string;
  sourcePsdSha256: string | null;
  approvedAt: string;
};

export type ScantechItem = {
  id: string;
  rowNumber: number;
  f7: string;
  description: string;
  priceCents: number;
  previousPriceCents?: number | null;
  startDateIso: string | null;
  endDateIso: string | null;
  customValidityText: string | null;
  sourcePsdPath: string | null;
  sourcePsdName: string | null;
  cartazId: string | null;
  cartazPath: string | null;
  wholeLayerId: string | null;
  fractionLayerId: string | null;
  decimalLayerId: string | null;
  fractionRuleLayerId: string | null;
  validityLayerId: string | null;
  originalValidityText: string | null;
  selected: boolean;
  status: ScantechItemStatus;
  issues: string[];
  importedPriceWarning?: string | null;
  sourcePsdSha256?: string | null;
  visualApproval?: VisualApproval | null;
  /**
   * Piloto Scantech (2026-12-18): conjunto versionado de ajustes do
   * padrão Scantech v1 aplicado ao item. Vive no item, nunca na arte;
   * reverter = voltar a null. Ver features/scantech/applyStandard.ts.
   */
  appliedStandard?: import('./applyStandard').ScantechAppliedStandard | null;
  exportedPsdPath: string | null;
  exportedAt: string | null;
  exportError: string | null;
};

export type ScantechCampaign = {
  schemaVersion: 1;
  id: string;
  name: string;
  globalStartDate: string | null;
  globalEndDate: string;
  psdSourceFolder: string | null;
  exportFolder: string | null;
  archived: boolean;
  sourceExcel?: {
    fileName: string;
    sheetName: string;
    headerRowIndex: number;
    mapping: ColumnMapping;
    importedAt: string;
  } | null;
  items: ScantechItem[];
  createdAt: string;
  updatedAt: string;
};

export type ScantechItemView = {
  item: ScantechItem;
  effectiveEndDate: string;
  effectiveStartDate: string | null;
  resolvedValidityText: string;
  wholeValue: string;
  fractionValue: string;
  artwork: ImportedArtwork | null;
  hasInvertedLayers: boolean;
  widthWarning: string | null;
  isVisuallyApproved: boolean;
  realErrors: string[];
  blockingReasons: string[];
  canExport: boolean;
};

export type ScantechExportJob = {
  itemId: string;
  f7: string;
  description: string;
  sourcePsdPath: string;
  outputPsdPath: string;
  wholeLayerId: string;
  fractionLayerId: string;
  decimalLayerId?: string | null;
  fractionRuleLayerId?: string | null;
  validityLayerId?: string | null;
  wholeValue: string;
  fractionValue: string;
  validityText?: string | null;
  rotateDeltaDeg?: number | null;
  skewDeltaDeg?: number | null;
  safeLeftLimit?: number | null;
  safeRightLimit?: number | null;
  horizontalScale?: number | null;
  normalizedTransform?: [number, number, number, number, number, number] | null;
  /**
   * Ajustes manuais do editor (dx/dy/escala/rotação/texto/cor/visibilidade)
   * por camada, extraídos do artwork com a MESMA extração da exportação
   * individual (extractLayerAdjustmentsFromArtwork). Sem este campo, o lote
   * ignorava as transformações manuais e divergia do estado final do editor.
   * Aplicados uma única vez, sobre o transform já auto-ajustado.
   */
  layerAdjustments?: Record<string, PsdLayerAdjustmentSpec>;
  /**
   * Bounds ORIGINAIS das partes no artwork, por layerId (L-01, correção
   * pós-homologação 2026-12-10): a trava de segurança do lote passa a
   * medir a geometria do artwork — a mesma referência da exportação
   * individual — em vez dos bounds assados do PSD-fonte. Extraídos do
   * artwork com extractArtworkPartBounds, como no payload individual.
   */
  artworkBounds?: Record<string, { left: number; top: number; right: number; bottom: number }>;
  /** Transforms ORIGINAIS (TySh) das partes no artwork, por layerId. */
  artworkTransforms?: Record<string, [number, number, number, number, number, number]>;
  /** Textos ORIGINAIS das partes no artwork, por layerId (fit do inteiro). */
  artworkOriginalTexts?: Record<string, string>;
  /**
   * Camadas de título/complemento do artwork (L-01): a varredura de
   * obstáculos do lote as trata como a exportação individual — fora da
   * varredura genérica, entrando pelo termo próprio com os bounds do
   * artwork. Sem estes ids, o lote volta ao comportamento anterior.
   */
  titleLayerId?: string | null;
  complementLayerId?: string | null;
  allowSamePath?: boolean;
  /**
   * Piloto Scantech (2026-12-18): marcador do fluxo do piloto. Quando
   * presente, a conversão de rodapé do build 127 NUNCA se aplica (o
   * Scantech mantém sua linha solta de validade) e a sombra fixada do
   * perfil é gravada nas camadas de preço. Fora do piloto: ausente.
   */
  standardProfile?: 'scantech-v1' | null;
  /** Vetor de sombra do padrão (px), vindo do conjunto aplicado ao item. */
  standardShadow?: { dx: number; dy: number; blur: number } | null;
  /** Piloto Scantech: ids das camadas da faixa de caixa (sombra do total). */
  boxLayerIds?: {
    whole?: string | null;
    fraction?: string | null;
    decimal?: string | null;
    fractionRule?: string | null;
  } | null;
};

export type ScantechExportJobResult = {
  itemId: string;
  f7: string;
  ok: boolean;
  outputPsdPath: string;
  error: string | null;
  warnings: string[];
  wholeApplied: string | null;
  fractionApplied: string | null;
  validityApplied: string | null;
  horizontalScaleApplied?: number | null;
  normalizedTransform?: boolean | null;
  /** Fator da expansão horizontal aplicado ao conjunto principal (regra 2026-12-11). */
  expansionMainFactor?: number | null;
  fileSize: number | null;
};

export type ScantechExportBatchResult = {
  photoshopVersion?: string | null;
  directExport?: boolean;
  engine?: string;
  results: ScantechExportJobResult[];
};

