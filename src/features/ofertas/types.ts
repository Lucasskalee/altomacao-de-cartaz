import type { Cartaz, PaperFormat } from '../cartazes/types';
import type { IndexedCartaz } from '../cartazes/f7';
import type { ScannedPsdEntry } from '../scantech/types';
import type { ColumnMapping } from './excel';

export type PrintStatus = 'pendente' | 'preparado' | 'impresso';

export type CampaignPosterState = {
  cartazId: string;
  cartazPath: string;
  selected: boolean;
  copies: number;
  status: PrintStatus;
  printedAt?: string | null;
};

export type CampaignItem = {
  id: string;
  rowNumber: number;
  f7: string;
  description: string;
  scheduledPriceCents: number;
  conflicting: boolean;
  issues: string[];
  posters: CampaignPosterState[];
};

export type OfferCampaign = {
  schemaVersion: 1;
  id: string;
  name: string;
  campaignDate: string;
  archived: boolean;
  includeBoxPosters?: boolean;
  sourceExcel?: {
    fileName: string;
    sheetName: string;
    headerRowIndex: number;
    mapping: ColumnMapping;
    importedAt: string;
  } | null;
  items: CampaignItem[];
  createdAt: string;
  updatedAt: string;
};

export type ExcelImportMode = 'merge' | 'replace';

export type CampaignMatchView = {
  item: CampaignItem;
  matchedPosters: {
    state: CampaignPosterState;
    libraryCartaz: IndexedCartaz | null;
    currentPriceCents: number | null;
    scheduledDocument: Cartaz | null;
    appliedPriceCents: number | null;
    hasInvertedLayers: boolean;
    priceMismatchReason: string | null;
  }[];
  unlinkedLibraryPosters: IndexedCartaz[];
  availableBoxLibraryPosters: IndexedCartaz[];
  hasConflict: boolean;
  missingPoster: boolean;
};

export type PsdImportOfferContext = {
  folderId: string;
  offerItemId: string;
  productCode: string;
  description: string;
  futurePriceCents: number;
  mode?: 'replace' | 'add';
  initialPaper?: PaperFormat;
};

export type PsdSuggestionReason = 'f7-exact' | 'description-similar' | 'no-suggestion';

export type PsdCandidateMatch = {
  psd: ScannedPsdEntry;
  reason: 'f7-exact' | 'description-similar';
  score: number;
  matchedTerms: string[];
};

export type CampaignItemPsdSuggestion = {
  item: CampaignItem;
  reason: PsdSuggestionReason;
  reasonLabel: string;
  candidates: PsdCandidateMatch[];
  recommendedPsd: ScannedPsdEntry | null;
  ambiguous: boolean;
  ambiguityReason: string | null;
  autoSelectForBatch: boolean;
  alreadyLinked: boolean;
};

export type PsdPairingSelection = {
  psdPath: string;
  includedInBatch: boolean;
  reviewedByUser: boolean;
};

export type PsdBatchConfirmationItem = {
  item: CampaignItem;
  psd: ScannedPsdEntry;
  reason: PsdSuggestionReason;
  reasonLabel: string;
  reviewedByUser: boolean;
};

export type PsdBatchConfirmationSummary = {
  toLink: PsdBatchConfirmationItem[];
  exactF7Count: number;
  reviewedManualOrDescriptionCount: number;
  skippedAmbiguousOrUnreviewedCount: number;
  skippedNoSuggestionCount: number;
  alreadyLinkedCount: number;
};

export type PsdBatchLinkError = {
  itemId: string;
  f7: string;
  description: string;
  psdName: string;
  psdPath: string;
  error: string;
};

export type PsdBatchLinkResult = {
  campaign: OfferCampaign;
  linkedCount: number;
  errors: PsdBatchLinkError[];
  success: boolean;
  message: string;
  linkedPaths?: Record<string, string>;
};

