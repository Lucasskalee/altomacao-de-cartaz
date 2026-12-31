import type { SkaleeFormatConversionRecord } from '../scantech/skaleePsdMetadata';

export type ImportedPriceRole = 'whole' | 'fraction' | 'decimal' | 'fractionRule' | 'validity';
export type ImportedTextRole = 'category' | 'title' | 'complement' | 'packaging';
export type ImportedBoxRole =
  | 'boxDivider'
  | 'boxLabel'
  | 'boxQuantity'
  | 'boxWhole'
  | 'boxFraction'
  | 'boxFractionRule'
  | 'boxDecimal';
export type ImportedExtraRole = 'extraText' | 'extraShape' | 'extraGraphic';
export type ImportedRole = ImportedPriceRole | ImportedTextRole | ImportedBoxRole | ImportedExtraRole;
export type ImportedLayerInfo = {
  id: string; name: string; type: 'text' | 'raster' | 'vector' | 'group' | 'empty';
  visible: boolean; depth: number; text?: string; font?: string;
  bounds: { left: number; top: number; right: number; bottom: number };
};
export type PartAdjustment = {
  dx?: number;
  dy?: number;
  scale?: number;
  scaleX?: number;
  scaleY?: number;
  rotation?: number;
};
export type ImportedPricePart = {
  role: ImportedRole; layerId: string;
  bounds: { left: number; top: number; right: number; bottom: number };
  fontFamily?: string; fontSize?: number; originalText?: string; transform?: [number,number,number,number,number,number];
  fauxBold?: boolean;
  fauxItalic?: boolean;
  horizontalScale?: number;
  verticalScale?: number;
  color: string; shadow?: { dx: number; dy: number; blur: number; color: string };
  stroke?: { size: number; color: string };
  /** Tamanho do traçado definido no app, por cima do traçado do PSD:
   * 0 = sem traçado; ausente = traçado original. Só modula um traçado
   * existente (nunca cria um novo) e só vale para partes de texto do
   * modelo (templateParts) — partes de preço não usam este campo. */
  strokeSizeOverride?: number;
  adjustments?: PartAdjustment;
  label?: string;
  customText?: string;
  customColor?: string;
  hidden?: boolean;
  imageDataUrl?: string;
  shapeRadius?: number;
};
export type PosterTemplateModel = 'oferta' | 'destaque' | 'vencimento' | 'scantech' | 'caixa';

/**
 * Procedência de um artwork importado (correção pós-homologação
 * 2026-12-10, F-02): 'external' = PSD de terceiros/sem metadados do
 * Skalee (a geometria lida é a da arte); 'skalee' = PSD exportado pelo
 * próprio Skalee Cartaz, com a geometria ORIGINAL restaurada dos
 * metadados versionados gravados no XMP; 'skalee-stale' = PSD do Skalee
 * editado depois da exportação — as partes divergentes adotaram a
 * geometria atual (ver staleLayerIds) e só as consistentes foram
 * restauradas.
 */
export type ImportedArtworkProvenance = {
  kind: 'external' | 'skalee' | 'skalee-stale';
  metadataVersion?: number;
  restoredLayerIds: string[];
  staleLayerIds: string[];
  notes: string[];
};

export type ImportedArtwork = {
  kind: 'imported-psd'; compatibility: 'ready' | 'requires-preparation';
  source: { fileName: string; sha256: string; sourcePath?: string | null };
  canvas: { width: number; height: number; resolutionPpi: number; fit: 'contain' };
  staticBackground: string; originalPreview: string;
  priceParts: ImportedPricePart[]; layers: ImportedLayerInfo[]; warnings: string[];
  provenance?: ImportedArtworkProvenance;
  /**
   * Registro de conversão de formato (2026-12-12): presente apenas
   * quando o PSD aberto é uma cópia gerada por "Converter formato…" —
   * é ele que habilita a volta guiada "Restaurar formato original".
   * Vem dos metadados v2 do próprio arquivo (importador), nunca de
   * inferência por nome de arquivo.
   */
  conversion?: SkaleeFormatConversionRecord;
  templateParts?: ImportedPricePart[];
  boxParts?: ImportedPricePart[];
  extraParts?: ImportedPricePart[];
  isReferenceTemplate?: boolean;
  posterModel?: PosterTemplateModel;
};
export type PaperFormat = 'A6' | 'A5' | 'A4' | 'A3' | 'expositor-a3-2x2' | 'custom';
export type LayoutOrientation = 'portrait' | 'landscape';
export type ClassicLayout = { template: 'oferta-classica'; paper: PaperFormat; orientation: LayoutOrientation; customWidthMm?: number; customHeightMm?: number; [key: string]: unknown };
export type ImportedLayout = { template: 'imported-psd'; paper: PaperFormat; orientation: LayoutOrientation; customWidthMm?: number; customHeightMm?: number; artwork: ImportedArtwork; [key: string]: unknown };

export type BoxPackageType = 'caixa' | 'fardo';
export type UnitBadgeMode = 'auto' | 'un' | 'text';
export type ProductImageAsset = {
  dataUrl: string;
  fileName?: string;
  bounds?: { left: number; top: number; right: number; bottom: number };
};

export type CartazProduct = {
  name: string;
  complement: string;
  priceCents: number;
  unit: string;
  productCode?: string | null;
  category?: string;
  validityText?: string;
  hasBoxPrice?: boolean;
  boxQuantity?: number;
  boxUnitLabel?: string;
  boxPriceCents?: number;
  boxPriceManual?: boolean;
  boxPackageType?: BoxPackageType;
  boxPackageLabel?: string;
  unitBadgeMode?: UnitBadgeMode;
  productImage?: ProductImageAsset;
  posterModel?: PosterTemplateModel;
  /**
   * Comando explícito "Expandir preços" (regra 2026-12-11): quando true,
   * a expansão horizontal dos conjuntos de preço atua mesmo sem edição
   * de dados. Ausente/false = a regra só atua quando o preço é editado.
   * Não se aplica ao modelo Vencimento (congelado).
   */
  priceExpansion?: boolean;
  [key: string]: unknown;
};

export type Cartaz = {
  schemaVersion: 1;
  id: string;
  product: CartazProduct;
  layout: ClassicLayout | ImportedLayout;
  metadata: {
    createdAt: string;
    updatedAt: string;
    /**
     * Identidade da arte (Etapa 2 do Incluir Arte, 2026-12-29):
     * 'native' = arte nativa, documento .skcartaz independente sem PSD
     * vinculado (ver nativeArt.ts). Ausente = arte vinculada (legado).
     * Mora em metadata de propósito: layout.artwork.kind é o
     * discriminador do motor de renderização e não é tocado.
     */
    documentKind?: 'native';
    [key: string]: unknown;
  };
  [key: string]: unknown;
};
export type Entry = { path: string; name: string; folder: boolean; content?: string; error?: string; modifiedAt?: number };
export type Library = { root: string; entries: Entry[] };
