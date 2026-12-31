import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PosterView, type Poster } from './components/editor/PosterView';
import { EditorQuickSearch } from './components/editor/EditorQuickSearch';
import { SaveHistoryPanel } from './components/editor/SaveHistoryPanel';
import { SurgicalLayerEditor } from './components/editor/SurgicalLayerEditor';
import { ScantechModelsFolder } from './components/editor/ScantechModelsFolder';
import { exportPng } from './components/editor/exportPng';
import { Library } from './components/library/Library';
import { useCartaz, buildExpositorDriverPsdFileName } from './hooks/useCartaz';
import { listFiles, removeLibraryEntry, upsertLibraryEntry } from './features/cartazes/storage';
import { STANDARD_LIBRARY_FOLDERS } from './features/cartazes/folders';
import type { Cartaz, Library as LibraryData } from './features/cartazes/types';
import { F7Field } from './components/editor/F7Field';
import { useF7Matches } from './hooks/useF7Matches';
import { formatCentsBr, posterFromDocument } from './features/cartazes/presentation';
import { isNativeDocument, NATIVE_PSD_EXPORT_REASON } from './features/cartazes/nativeArt';
import { boxToggleModelAction, calculateBoxPriceCents, isBoxPriceSuppressedForDocument, normalizeBoxQuantity, productWithEffectiveBoxPrice, resolveEffectiveBoxPriceCents } from './features/cartazes/boxPrice';
import { PriceImport } from './components/importacao/PriceImport';
import { OfferFolders, type BatchEditItem } from './components/ofertas/OfferFolders';
import type { OfferCampaign } from './features/ofertas/types';
import {
  clampPartAdjustment,
  computeGroupAxisScaleAdjustments,
  computeGroupRotationAdjustments,
  computeGroupScaleAdjustments,
  computeHorizontalCenterDx,
  getEditableParts,
  getLockedGroupParts,
  computeExpansionPlanForPrice,
  getPartDisplayLabel,
  getPartKey,
  getPartLayoutTransform,
  getUnionPartBounds,
  hasInvertedPsdPriceParts,
  importedPriceWarning,
  isBoxPriceGroupRole,
  isPriceGroupRole,
  isVirtualBoxLayerId,
  normalizeRotationDeg,
  repairInvertedPsdArtwork,
  scantechValidityFieldValue,
  type ClampedPartAdjustment,
} from './components/editor/importedRenderer';
import { PrintConductor } from './components/condutor/PrintConductor';
import {
  createQueueItemFromCartaz,
  createQueueItemFromPoster,
  findDuplicateInQueue,
  mergeBatchEntriesIntoConductorQueue,
} from './features/condutor/service';
import type { ConductorQueueItem } from './features/condutor/types';
import { createDocument, deserialize, serialize } from './features/cartazes/serialization';
import {
  DEFAULT_PRINT_MARGINS_MM,
  type PaperSize,
  type Orientation,
  type PosterFormatConfig,
  type PrintMarginsMm,
} from './features/formatos/types';
import {
  applyDynamicPrintStyles,
  removeDynamicPrintStyles,
  getFormatDimensionsMm,
  getFormatLabel,
  checkPosterResolution,
  hasCustomPrintMargins,
  loadPrintMarginsMm,
  normalizePrintMarginsMm,
  savePrintMarginsMm,
} from './features/formatos/service';
import { PrintMarginsControls } from './components/common/PrintMarginsControls';
import {
  addPrintHistoryEntries,
  recordProductQueueEntry,
  updatePrintHistoryStatus,
} from './features/history/service';
import type { ProductQueueHistoryEntry } from './features/history/types';
import { PrintHistoryModal } from './components/history/PrintHistoryModal';
import { expandExpositorToA3Posters } from './features/formatos/expositor';
import { priceToCents } from './features/cartazes/validation';
import { isTauri } from '@tauri-apps/api/core';
import { exportDerivedPsdDirect, extractLayerAdjustmentsForExport, extractArtworkPartBounds, extractArtworkPartTransforms, extractArtworkOriginalTexts } from './features/scantech/directExport';
import { computeConversionPlan } from './features/scantech/formatConversion';
import {
  computeExpositorDriverPlan,
  expositorDriverMarginsMm,
  EXPOSITOR_DRIVER_CHECKLIST,
  EXPOSITOR_DRIVER_DEFAULT_PPI,
  EXPOSITOR_DRIVER_MARGIN_CONFIRM_MM,
  EXPOSITOR_DRIVER_PPI_OPTIONS,
} from './features/scantech/expositorDriverPrep';
import { MontagemPreview } from './components/montagem/MontagemPreview';
import {
  exportMontagemPsd,
  buildMontagemFileName,
  type MontagemExportResult,
} from './features/montagem/exportMontagem';
import {
  exportCalibrationSheetPsd,
  buildCalibrationSheetFileName,
} from './features/montagem/calibration';
import type { MountingState, PrintableArea } from './features/montagem/types';
import { fetchTemplateBuffer, isQuickEditNoAutoSaveModel } from './features/psd/templateService';
import { chooseSave, openDocument as storageOpenDocument } from './features/cartazes/storage';
import { openInPhotoshop, selectPsd } from './features/psd/service';
import {
  buildSourceRelinkDialogRequest,
  classifySourceReadFailure,
  sourceRelinkAbortedMessage,
} from './features/psd/sourceRelink';
import { ConfirmModal, type ConfirmDialogRequest } from './components/common/ConfirmModal';
import { PsdConflictModal } from './components/common/PsdConflictModal';
import {
  extractLinkedPsdFileName,
  isOfficialStarterPsdName,
  isSamePsdPath,
  replacePathFileName,
  resolveExactPsdExportFileName,
  type PsdConflictRequest,
  type PsdConflictResolution,
} from './features/psd/exportFileName';
import { ShortcutsModal } from './components/common/ShortcutsModal';
import {
  createDebouncedAsyncSaver,
  INITIAL_ASYNC_SAVE_STATE,
  type AsyncSaveProgress,
  type AsyncSaveState,
  type DebouncedAsyncSaver,
} from './features/cartazes/asyncSave';
import { useMarqueeSelection } from './hooks/useMarqueeSelection';
import {
  getBatchFieldArrowDirection,
  getEditorSaveShortcutAction,
  getSectionShortcutTarget,
  hasActiveModalDialog,
  isOpenReferencePsdShortcut,
  isQuickSearchShortcut,
  resolveBatchFieldTarget,
  resolveNextBatchField,
  type BatchFieldAvailability,
  type BatchQuickFieldKey,
} from './features/cartazes/keyboard';
import {
  clearDocumentSaveVersions,
  deleteSaveVersion,
  listSaveVersions,
  subscribeSaveHistory,
  type SaveHistoryEntry,
} from './features/cartazes/saveHistory';
import { HomeDashboard, type HomeActionId } from './screens/Inicio/HomeDashboard';
import {
  SettingsModal,
  DEFAULT_OPERATIONAL_SECURITY,
  type OperationalSecuritySettings,
} from './screens/Configuracoes/SettingsModal';
import { IncluirArteFlow } from './screens/IncluirArte/IncluirArteFlow';
import { indexCartazes, type IndexedCartaz } from './features/cartazes/f7';
import {
  assertInclusionStart,
  inclusionDestination,
  planNativeInclusion,
} from './features/cartazes/inclusionFlow';
import type { DbfProduct } from './features/importacao/types';
import packageJson from '../package.json';

export { useMarqueeSelection };

const EditLinkedPsd = lazy(() =>
  import('./components/ofertas/EditLinkedPsd').then(module => ({ default: module.EditLinkedPsd }))
);

function getDemoLibrary(): LibraryData {
  const root = 'C:\\Skalee\\Cartazes';
  const now = Date.now();
  const doc1 = createDocument();
  doc1.product = { name: 'REPOLHO', complement: 'VERDE', priceCents: 289, unit: 'KG', productCode: '001245' };
  doc1.layout = { ...doc1.layout, paper: 'A5' };

  const doc2 = createDocument();
  doc2.product = { name: 'CERVEJA CORONA EXTRA', complement: 'LATA 350ML', priceCents: 419, unit: 'UN', productCode: '0025037' };
  doc2.layout = { ...doc2.layout, paper: 'A5' };

  const doc3 = createDocument();
  doc3.product = { name: 'ARROZ RAMPINELLI', complement: 'TIPO 1 5KG', priceCents: 1989, unit: 'PCT', productCode: '0038340' };
  doc3.layout = { ...doc3.layout, paper: 'A4' };

  const doc4 = createDocument();
  doc4.product = { name: 'GUARANÁ ANTARCTICA', complement: 'TRADICIONAL 3L', priceCents: 1119, unit: 'UN', productCode: '0029965' };
  doc4.layout = { ...doc4.layout, paper: 'expositor-a3-2x2' };

  const doc5 = createDocument();
  doc5.product = { name: 'MAÇÃ GALA NACIONAL', complement: 'SELECIONADA', priceCents: 799, unit: 'KG', productCode: null };
  doc5.layout = { ...doc5.layout, paper: 'A5' };

  const doc6 = createDocument();
  doc6.product = { name: 'TOMATE ITALIANO', complement: 'MÉDIO', priceCents: 649, unit: 'KG', productCode: '0018450' };
  doc6.layout = { ...doc6.layout, paper: 'A5' };

  const doc7 = createDocument();
  doc7.product = { name: 'FEIJÃO CARIOCA', complement: 'TIPO 1 1KG', priceCents: 689, unit: 'PCT', productCode: '0015020' };
  doc7.layout = { ...doc7.layout, paper: 'A6' };

  const doc8 = createDocument();
  doc8.product = { name: 'AÇÚCAR REFINADO', complement: 'PACOTE 1KG', priceCents: 399, unit: 'PCT', productCode: null };
  doc8.layout = { ...doc8.layout, paper: 'A6' };

  const doc9 = createDocument();
  doc9.product = { name: 'PICANHA BOVINA', complement: 'RESFRIADA PEÇA', priceCents: 5990, unit: 'KG', productCode: '0041200' };
  doc9.layout = { ...doc9.layout, paper: 'A3' };

  const doc10 = createDocument();
  doc10.product = { name: 'IOGURTE NATURAL', complement: 'INTEGRAL 170G', priceCents: 199, unit: 'UN', productCode: '0051120', validityText: '30/11' };
  doc10.layout = { ...doc10.layout, paper: 'A5' };

  const doc11 = createDocument();
  doc11.product = { name: 'CAFÉ TORRADO MOÍDO', complement: 'EXTRA FORTE 500G', priceCents: 1499, unit: 'PCT', productCode: '0044388' };
  doc11.layout = { ...doc11.layout, paper: 'A4' };

  return {
    root,
    entries: [
      ...STANDARD_LIBRARY_FOLDERS.map(preset => ({
        name: preset.name,
        path: `${root}\\${preset.name}`,
        folder: true,
      })),
      { name: 'feijao carioca 1kg.skcartaz', path: `${root}\\Pequenos (A6)\\feijao carioca 1kg.skcartaz`, folder: false, modifiedAt: now - 1800000, content: serialize(doc7) },
      { name: 'acucar refinado 1kg.skcartaz', path: `${root}\\Pequenos (A6)\\acucar refinado 1kg.skcartaz`, folder: false, modifiedAt: now - 2500000, content: serialize(doc8) },
      { name: 'repolho verde kg.skcartaz', path: `${root}\\FLV Médio (A5)\\repolho verde kg.skcartaz`, folder: false, modifiedAt: now - 3600000, content: serialize(doc1) },
      { name: 'maca gala nacional kg.skcartaz', path: `${root}\\FLV Médio (A5)\\maca gala nacional kg.skcartaz`, folder: false, modifiedAt: now - 7200000, content: serialize(doc5) },
      { name: 'tomate italiano kg.skcartaz', path: `${root}\\FLV Médio (A5)\\tomate italiano kg.skcartaz`, folder: false, modifiedAt: now - 10800000, content: serialize(doc6) },
      { name: 'cerveja corona extra lata 350ml.psd', path: `${root}\\Cartaz Médio (A5)\\cerveja corona extra lata 350ml.psd`, folder: false, modifiedAt: now - 14400000, content: serialize(doc2) },
      { name: 'arroz rampinelli 5kg.skcartaz', path: `${root}\\Cartaz A4\\arroz rampinelli 5kg.skcartaz`, folder: false, modifiedAt: now - 21600000, content: serialize(doc3) },
      { name: 'picanha bovina resfriada kg.skcartaz', path: `${root}\\Cartaz A3 Açougue\\picanha bovina resfriada kg.skcartaz`, folder: false, modifiedAt: now - 16000000, content: serialize(doc9) },
      { name: 'guarana antarctica 3l.psd', path: `${root}\\Externos Gerais\\guarana antarctica 3l.psd`, folder: false, modifiedAt: now - 18000000, content: serialize(doc4) },
      { name: 'iogurte natural 170g vencimento.skcartaz', path: `${root}\\Vencimentos\\iogurte natural 170g vencimento.skcartaz`, folder: false, modifiedAt: now - 5400000, content: serialize(doc10) },
      { name: 'cafe torrado moido 500g destaque.skcartaz', path: `${root}\\Destaques\\cafe torrado moido 500g destaque.skcartaz`, folder: false, modifiedAt: now - 4200000, content: serialize(doc11) },
    ]
  };
}

function getDemoCampaigns(demoLib: LibraryData): OfferCampaign[] {
  const now = new Date().toISOString();
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const byName = (needle: string) => demoLib.entries.find(e => !e.folder && e.name.includes(needle));
  const parseId = (content?: string) => {
    try {
      return content ? (JSON.parse(content).id as string) : crypto.randomUUID();
    } catch {
      return crypto.randomUUID();
    }
  };

  const eRepolho = byName('repolho');
  const eCorona = byName('corona');
  const eArroz = byName('arroz');
  const eGuarana = byName('guarana');
  const eTomate = byName('tomate');
  const eFeijao = byName('feijao');

  return [
    {
      schemaVersion: 1,
      id: 'demo-campaign-semana',
      name: 'Ofertas da Semana',
      campaignDate: tomorrow,
      archived: false,
      sourceExcel: null,
      createdAt: now,
      updatedAt: now,
      items: [
        {
          id: 'demo-item-1',
          rowNumber: 2,
          f7: '001245',
          description: 'REPOLHO VERDE KG',
          scheduledPriceCents: 249,
          conflicting: false,
          issues: [],
          posters: eRepolho ? [{ cartazId: parseId(eRepolho.content), cartazPath: eRepolho.path, selected: true, copies: 2, status: 'preparado', printedAt: null }] : [],
        },
        {
          id: 'demo-item-2',
          rowNumber: 3,
          f7: '0025037',
          description: 'CERVEJA CORONA EXTRA LATA 350ML',
          scheduledPriceCents: 399,
          conflicting: false,
          issues: [],
          posters: eCorona ? [{ cartazId: parseId(eCorona.content), cartazPath: eCorona.path, selected: true, copies: 4, status: 'preparado', printedAt: null }] : [],
        },
        {
          id: 'demo-item-3',
          rowNumber: 4,
          f7: '0038340',
          description: 'ARROZ RAMPINELLI TIPO 1 5KG',
          scheduledPriceCents: 1899,
          conflicting: false,
          issues: [],
          posters: eArroz ? [{ cartazId: parseId(eArroz.content), cartazPath: eArroz.path, selected: true, copies: 2, status: 'pendente', printedAt: null }] : [],
        },
        {
          id: 'demo-item-4',
          rowNumber: 5,
          f7: '0029965',
          description: 'GUARANÁ ANTARCTICA TRADICIONAL 3L',
          scheduledPriceCents: 1049,
          conflicting: false,
          issues: [],
          posters: eGuarana ? [{ cartazId: parseId(eGuarana.content), cartazPath: eGuarana.path, selected: true, copies: 3, status: 'preparado', printedAt: null }] : [],
        },
        {
          id: 'demo-item-5',
          rowNumber: 6,
          f7: '0018450',
          description: 'TOMATE ITALIANO MÉDIO KG',
          scheduledPriceCents: 599,
          conflicting: false,
          issues: [],
          posters: eTomate ? [{ cartazId: parseId(eTomate.content), cartazPath: eTomate.path, selected: true, copies: 1, status: 'pendente', printedAt: null }] : [],
        },
        {
          id: 'demo-item-6',
          rowNumber: 7,
          f7: '0015020',
          description: 'FEIJÃO CARIOCA TIPO 1 1KG',
          scheduledPriceCents: 649,
          conflicting: false,
          issues: [],
          posters: eFeijao ? [{ cartazId: parseId(eFeijao.content), cartazPath: eFeijao.path, selected: false, copies: 1, status: 'impresso', printedAt: now }] : [],
        },
      ],
    },
  ];
}

export default function App() {
  const [confirmState, setConfirmState] = useState<{
    request: ConfirmDialogRequest;
    resolve: (value: boolean) => void;
  } | null>(null);
  const confirmAction = useCallback((request: ConfirmDialogRequest) => {
    return new Promise<boolean>(resolve => {
      setConfirmState(prev => {
        if (prev) prev.resolve(false);
        return { request, resolve };
      });
    });
  }, []);
  const resolveConfirm = useCallback((accepted: boolean) => {
    setConfirmState(prev => {
      if (prev) prev.resolve(accepted);
      return null;
    });
  }, []);

  const [psdConflictState, setPsdConflictState] = useState<{
    request: PsdConflictRequest;
    resolve: (value: PsdConflictResolution) => void;
  } | null>(null);
  const requestPsdConflict = useCallback((request: PsdConflictRequest) => {
    return new Promise<PsdConflictResolution>(resolve => {
      setPsdConflictState(prev => {
        if (prev) prev.resolve({ action: 'cancel' });
        return { request, resolve };
      });
    });
  }, []);
  const resolvePsdConflictModal = useCallback((resolution: PsdConflictResolution) => {
    setPsdConflictState(prev => {
      if (prev) prev.resolve(resolution);
      return null;
    });
  }, []);

  const editor = useCartaz({ confirmAction, resolvePsdConflict: requestPsdConflict });
  const editorGuard = { path: editor.path, dirty: editor.dirty };
  const guardRef = useRef(editorGuard);
  guardRef.current = editorGuard;

  // Registra automaticamente na Fila de Produtos do Histórico sempre que qualquer cartaz for aberto, editado ou salvo
  const lastQueuedDocKeyRef = useRef<string | null>(null);
  const productQueueTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (editor.revision === 0) return;
    const docKey = `${editor.document.id}::${editor.path || ''}`;
    const isNewDocOrPath = lastQueuedDocKeyRef.current !== docKey;
    const action = isNewDocOrPath ? 'opened' : !editor.dirty && editor.path ? 'saved' : 'edited';

    if (productQueueTimerRef.current) {
      clearTimeout(productQueueTimerRef.current);
      productQueueTimerRef.current = null;
    }

    const commitEntry = () => {
      lastQueuedDocKeyRef.current = docKey;
      try {
        recordProductQueueEntry({
          document: editor.document,
          activePath: editor.path,
          action,
        });
      } catch {
        // Histórico nunca bloqueia o editor
      }
    };

    if (action === 'opened' || action === 'saved') {
      commitEntry();
    } else {
      productQueueTimerRef.current = setTimeout(commitEntry, 500);
    }

    return () => {
      if (productQueueTimerRef.current) {
        clearTimeout(productQueueTimerRef.current);
        productQueueTimerRef.current = null;
      }
    };
  }, [editor.revision, editor.document, editor.path, editor.dirty]);
  const queryParams = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
  const isDemoMode = queryParams?.get('demo') === '1' || !isTauri();
  const [section, setSection] = useState(() => queryParams?.get('tab') || (typeof window !== 'undefined' ? 'home' : 'editor'));
  const [data, setData] = useState<LibraryData | null>(() => (isDemoMode ? getDemoLibrary() : null));
  // Índice da biblioteca para a tela do módulo Incluir Arte (Etapa 3 do
  // módulo): o mesmo `indexCartazes` que a Biblioteca monta a partir do
  // mesmo snapshot `data`.
  const libraryIndexed = useMemo(() => (data ? indexCartazes(data.entries) : []), [data]);
  const dataRef = useRef(data);
  dataRef.current = data;
  const [demoCampaigns] = useState<OfferCampaign[]>(() => (isDemoMode && data ? getDemoCampaigns(data) : []));
  const f7Matches = useF7Matches(editor.document.product.productCode, editor.path, data?.entries);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  // Etapa 4 do Incluir Arte (2026-12-31): inclusão pendente — a arte nova
  // está aberta no Editor como "Nova arte" (em memória, sem arquivo) e só
  // é gravada no destino planejado pelo "Salvar na Biblioteca" da faixa.
  const [pendingInclusion, setPendingInclusion] = useState<{
    destination: string;
    f7: string;
    productName: string;
  } | null>(null);
  const [inclusionBusy, setInclusionBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const [conductorQueue, setConductorQueue] = useState<ConductorQueueItem[]>([]);
  const conductorQueueRef = useRef(conductorQueue);
  conductorQueueRef.current = conductorQueue;
  const [batchPrintPosters, setBatchPrintPosters] = useState<Poster[] | null>(null);
  const [batchPrintFormat, setBatchPrintFormat] = useState<PosterFormatConfig | null>(null);
  const [showFormatMenu, setShowFormatMenu] = useState(() => (typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('formatMenu') === '1' : false));
  const formatMenuRef = useRef<HTMLDivElement>(null);
  const [showHistoryModal, setShowHistoryModal] = useState(false);
  const [showShortcutsModal, setShowShortcutsModal] = useState(false);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [psdImportTrigger, setPsdImportTrigger] = useState(0);
  const [operationalSecurity, setOperationalSecurity] = useState<OperationalSecuritySettings>(() => {
    if (typeof window !== 'undefined') {
      try {
        const raw = localStorage.getItem('skalee_operational_security');
        if (raw) {
          const parsed = JSON.parse(raw) as Partial<OperationalSecuritySettings>;
          return {
            visibility: {
              ...DEFAULT_OPERATIONAL_SECURITY.visibility,
              ...(parsed.visibility || {}),
            },
            restriction: {
              ...DEFAULT_OPERATIONAL_SECURITY.restriction,
              ...(parsed.restriction || {}),
            },
          };
        }
      } catch {
        // ignore invalid stored security preferences
      }
    }
    return DEFAULT_OPERATIONAL_SECURITY;
  });
  const [showCustomModal, setShowCustomModal] = useState(false);
  const [showConvertModal, setShowConvertModal] = useState(false);
  const [convertPaper, setConvertPaper] = useState<PaperSize>('A5');
  const [convertOrientation, setConvertOrientation] = useState<Orientation>('portrait');
  // Preparação do Expositor 2×2 (driver Epson) — 2026-12-15, D1–D8:
  // modal próprio com o PPI-alvo (padrão 450), as confirmações extras
  // (margens > 5 mm — D5; custo do 600 PPI) e o painel de sucesso com o
  // desfecho da preparação de impressão e o checklist do driver.
  const [showExpositorModal, setShowExpositorModal] = useState(false);
  const [expositorPpi, setExpositorPpi] = useState<number>(EXPOSITOR_DRIVER_DEFAULT_PPI);
  const [expositorConfirmMargins, setExpositorConfirmMargins] = useState(false);
  const [expositorConfirmCost, setExpositorConfirmCost] = useState(false);
  const [expositorResult, setExpositorResult] = useState<{
    outputPath: string;
    canvasLabel: string;
    targetPpi: number;
    effectiveDriverPpi: number;
    printNote: string;
    showChecklist: boolean;
  } | null>(null);
  const openExpositorModal = () => {
    setExpositorResult(null);
    setExpositorConfirmMargins(false);
    setExpositorConfirmCost(false);
    setShowExpositorModal(true);
  };
  // Piloto de montagem em folha A4 (2026-12-12): apenas abre/fecha a
  // prévia do módulo isolado features/montagem — nenhum fluxo existente
  // (impressão, Condutor, conversão, salvamento) participa dele.
  const [showMontagem, setShowMontagem] = useState(false);
  const [showCanvasGrid, setShowCanvasGrid] = useState(false);
  const [lockPriceGroup, setLockPriceGroup] = useState(false);
  const [canvasMarqueeMode, setCanvasMarqueeMode] = useState(false);
  const [selectedPartKeys, setSelectedPartKeys] = useState<string[]>([]);
  const selectedPartKey = selectedPartKeys[0] ?? null;
  const setSelectedPartKey = useCallback((key: string | null) => {
    setSelectedPartKeys(key ? [key] : []);
  }, []);
  const [batchEditSession, setBatchEditSession] = useState<{ items: BatchEditItem[]; index: number } | null>(null);
  const [linkedArtworkEdit, setLinkedArtworkEdit] = useState<{ path: string | null; document: Cartaz } | null>(null);
  const [boxPriceDraft, setBoxPriceDraft] = useState<string | null>(null);
  const [librarySelectedPaths, setLibrarySelectedPaths] = useState<Set<string>>(new Set());
  const [offerSelectedItemIds, setOfferSelectedItemIds] = useState<Set<string>>(new Set());
  const mainContentRef = useRef<HTMLDivElement | null>(null);
  const quickSearchInputRef = useRef<HTMLInputElement | null>(null);
  const batchNameInputRef = useRef<HTMLInputElement | null>(null);
  const batchComplementInputRef = useRef<HTMLInputElement | null>(null);
  const batchPriceInputRef = useRef<HTMLInputElement | null>(null);
  const lastBatchFieldRef = useRef<BatchQuickFieldKey>('name');
  const prevBatchLockStateRef = useRef<{
    active: boolean;
    index: number;
    docId: string;
    busy: boolean;
    modalOpen: boolean;
  }>({
    active: false,
    index: -1,
    docId: '',
    busy: false,
    modalOpen: false,
  });
  const [autoSaveEnabled, setAutoSaveEnabled] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      const savedPref = localStorage.getItem('skalee_autosave_enabled');
      if (savedPref !== null) return savedPref === 'true';
    }
    return true;
  });
  const [asyncSaveState, setAsyncSaveState] = useState<AsyncSaveState>(INITIAL_ASYNC_SAVE_STATE);
  const asyncSaverRef = useRef<DebouncedAsyncSaver | null>(null);
  const saveRequestRef = useRef<{
    as: boolean;
    skipOverwriteConfirm: boolean;
    saveProjectOnly: boolean;
    suppressFormatConversion?: boolean;
  }>({
    as: false,
    skipOverwriteConfirm: false,
    saveProjectOnly: false,
  });
  const [confirmationModal, setConfirmationModal] = useState<{
    entryIds: string[];
    productName: string;
    formatLabel: string;
    copies: number;
  } | null>(null);
  // Etapa 2 da interface: painéis laterais do editor (Camadas/Texto/Histórico)
  // — um por vez (D3), todos começam recolhidos. O painel Histórico é o
  // SaveHistoryPanel de sempre: showSaveHistoryPanel/setShowSaveHistoryPanel
  // seguem existindo como acesso derivado ao estado da gaveta, para que
  // nenhum chamador atual mude (botão Versões, Alt+H, guardas de atalho).
  const [activeSidePanel, setActiveSidePanel] = useState<'layers' | 'text' | 'history' | null>(null);
  const showSaveHistoryPanel = activeSidePanel === 'history';
  const setShowSaveHistoryPanel = useCallback(
    (value: boolean | ((prev: boolean) => boolean)) => {
      setActiveSidePanel(prev => {
        const prevOpen = prev === 'history';
        const nextOpen = typeof value === 'function' ? value(prevOpen) : value;
        if (nextOpen) return 'history';
        return prev === 'history' ? null : prev;
      });
    },
    []
  );
  const toggleSidePanel = useCallback((panel: 'layers' | 'text' | 'history') => {
    setActiveSidePanel(prev => (prev === panel ? null : panel));
  }, []);
  const sideDrawerRef = useRef<HTMLDivElement | null>(null);
  const sideRailButtonRefs = useRef<
    Partial<Record<'layers' | 'text' | 'history', HTMLButtonElement | null>>
  >({});
  const prevSidePanelRef = useRef<'layers' | 'text' | 'history' | null>(null);
  const layerRowRefs = useRef<Record<string, HTMLDivElement | null>>({});
  // Etapa 3 da interface: "Encaixar inteiro" por padrão na prévia + zoom
  // manual da PRÉVIA. É só escala de exibição: não altera as dimensões do
  // documento, a escala de impressão nem o PSD. A área útil do canvas é
  // medida por ResizeObserver; trocar de cartaz volta ao Encaixar inteiro.
  const previewObserverRef = useRef<ResizeObserver | null>(null);
  const [previewAvail, setPreviewAvail] = useState<{ w: number; h: number } | null>(null);
  const [previewFitMode, setPreviewFitMode] = useState(true);
  const [previewZoom, setPreviewZoom] = useState(1);

  useEffect(() => {
    setPreviewFitMode(true);
    setPreviewZoom(1);
  }, [editor.document.id]);

  // Callback ref: observa a área do canvas assim que ela monta (e a cada
  // remontagem), sem depender da ordem dos efeitos — a medição alimenta o
  // Encaixar inteiro e reage a qualquer mudança de tamanho da área.
  const canvasWrapCallbackRef = useCallback((el: HTMLDivElement | null) => {
    previewObserverRef.current?.disconnect();
    previewObserverRef.current = null;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      const cs = window.getComputedStyle(el);
      const w =
        rect.width -
        parseFloat(cs.paddingLeft) -
        parseFloat(cs.paddingRight) -
        parseFloat(cs.borderLeftWidth) -
        parseFloat(cs.borderRightWidth);
      const h =
        rect.height -
        parseFloat(cs.paddingTop) -
        parseFloat(cs.paddingBottom) -
        parseFloat(cs.borderTopWidth) -
        parseFloat(cs.borderBottomWidth);
      setPreviewAvail(prev =>
        prev && Math.abs(prev.w - w) < 1 && Math.abs(prev.h - h) < 1 ? prev : { w, h }
      );
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    previewObserverRef.current = ro;
  }, []);

  const applyPreviewZoom = useCallback((factor: number) => {
    setPreviewFitMode(false);
    setPreviewZoom(z => Math.min(4, Math.max(0.25, Number((z * factor).toFixed(3)))));
  }, []);

  const fitPreviewEntirely = useCallback(() => {
    setPreviewFitMode(true);
    setPreviewZoom(1);
  }, []);
  const [saveVersions, setSaveVersions] = useState<SaveHistoryEntry[]>([]);
  const [loadingSaveVersions, setLoadingSaveVersions] = useState(false);

  const workspaceMarqueeEnabled =
    (section === 'library' || section === 'offers') &&
    !busy &&
    !confirmState &&
    !psdConflictState &&
    !showCustomModal &&
    !showHistoryModal &&
    !showShortcutsModal &&
    !showSettingsModal &&
    !linkedArtworkEdit &&
    !confirmationModal;

  const activeWorkspaceSelection =
    section === 'library' ? librarySelectedPaths : offerSelectedItemIds;

  const handleWorkspaceSelectionChange = useCallback(
    (next: Set<string>) => {
      if (section === 'library') {
        setLibrarySelectedPaths(next);
      } else if (section === 'offers') {
        setOfferSelectedItemIds(next);
      }
    },
    [section]
  );

  const {
    marqueeRect: workspaceMarqueeRect,
    isDragging: isWorkspaceMarqueeDragging,
    handleMouseDown: handleWorkspaceMarqueeMouseDown,
  } = useMarqueeSelection({
    containerRef: mainContentRef,
    selectedIds: activeWorkspaceSelection,
    onSelectionChange: handleWorkspaceSelectionChange,
    enabled: workspaceMarqueeEnabled,
  });
  const [customWInput, setCustomWInput] = useState('148');
  const [customHInput, setCustomHInput] = useState('210');
  const [customOrientInput, setCustomOrientInput] = useState<Orientation>('portrait');
  const [printerSheetA4, setPrinterSheetA4] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('skalee_printer_sheet_a4');
      if (saved !== null) return saved === 'true';
    }
    return true; // Padrão: folha física A4 com arte centralizada no topo
  });
  const [printMarginsMm, setPrintMarginsMm] = useState<PrintMarginsMm>(() => loadPrintMarginsMm());

  const handleUpdateOperationalSecurity = useCallback((next: OperationalSecuritySettings) => {
    setOperationalSecurity(next);
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem('skalee_operational_security', JSON.stringify(next));
      } catch {
        // ignore storage errors
      }
    }
  }, []);

  const handleToggleAutoSave = useCallback((enabled: boolean) => {
    setAutoSaveEnabled(enabled);
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem('skalee_autosave_enabled', String(enabled));
      } catch {
        // ignore storage errors
      }
    }
  }, []);

  const handlePrintMarginChange = useCallback(
    (side: keyof PrintMarginsMm, value: number) => {
      if (operationalSecurity.restriction.lockPrintSettings) return;
      setPrintMarginsMm(prev => {
        const next = normalizePrintMarginsMm({ ...prev, [side]: value });
        savePrintMarginsMm(next);
        return next;
      });
    },
    [operationalSecurity.restriction.lockPrintSettings]
  );

  const handleResetPrintMargins = useCallback(() => {
    if (operationalSecurity.restriction.lockPrintSettings) return;
    const reset = { ...DEFAULT_PRINT_MARGINS_MM };
    savePrintMarginsMm(reset);
    setPrintMarginsMm(reset);
  }, [operationalSecurity.restriction.lockPrintSettings]);

  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('skalee_theme');
      if (saved === 'dark' || saved === 'light') return saved;
      if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
        return 'dark';
      }
    }
    return 'dark'; // Padrão: Modo Escuro idêntico ao Controle de Validade
  });

  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      return localStorage.getItem('skalee_sidebar_collapsed') === 'true';
    }
    return false;
  });

  const toggleSidebar = () => {
    setSidebarCollapsed(prev => {
      const next = !prev;
      if (typeof window !== 'undefined') {
        localStorage.setItem('skalee_sidebar_collapsed', String(next));
      }
      return next;
    });
  };

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-theme', theme);
      try {
        localStorage.setItem('skalee_theme', theme);
      } catch {}
    }
  }, [theme]);

  useEffect(() => {
    setSelectedPartKey(null);
  }, [editor.document.id, editor.path]);

  useEffect(() => {
    asyncSaverRef.current?.reset();
  }, [editor.document.id]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (showSettingsModal) setShowSettingsModal(false);
      else if (showShortcutsModal) setShowShortcutsModal(false);
      else if (showFormatMenu) setShowFormatMenu(false);
      else if (showCustomModal) setShowCustomModal(false);
      else if (confirmationModal) setConfirmationModal(null);
      else if (section === 'incluir-arte') setSection('home');
      else if (activeSidePanel) setActiveSidePanel(null);
      else if (canvasMarqueeMode) setCanvasMarqueeMode(false);
      else if (selectedPartKeys.length > 0) setSelectedPartKeys([]);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showSettingsModal, showShortcutsModal, showFormatMenu, showCustomModal, confirmationModal, section, activeSidePanel, canvasMarqueeMode, selectedPartKeys.length]);

  // Etapa 2: foco são das gavetas laterais — ao abrir, o foco entra na
  // gaveta; ao fechar, se o foco se perder com a desmontagem do conteúdo,
  // ele volta ao botão da barra de ícones daquele painel.
  useEffect(() => {
    const prev = prevSidePanelRef.current;
    prevSidePanelRef.current = activeSidePanel;
    if (activeSidePanel) {
      sideDrawerRef.current?.focus();
    } else if (prev) {
      const active = document.activeElement;
      const focusLost =
        !active ||
        active === document.body ||
        (sideDrawerRef.current != null && sideDrawerRef.current.contains(active));
      if (focusLost) {
        sideRailButtonRefs.current[prev]?.focus();
      }
    }
  }, [activeSidePanel]);

  // Painel Camadas aberto: a linha da camada selecionada na arte rola para
  // dentro da vista da lista (sincronia prévia → painel também visual).
  useEffect(() => {
    if (activeSidePanel !== 'layers' || !selectedPartKey) return;
    layerRowRefs.current[selectedPartKey]?.scrollIntoView({ block: 'nearest' });
  }, [activeSidePanel, selectedPartKey]);

  const activeFormat: PosterFormatConfig = {
    paper: editor.document.layout.paper || 'A5',
    orientation: editor.document.layout.orientation || 'portrait',
    customWidthMm: editor.document.layout.customWidthMm,
    customHeightMm: editor.document.layout.customHeightMm,
    printerSheetA4,
    printMarginsMm,
  };
  const activeFormatRef = useRef<PosterFormatConfig>(activeFormat);
  activeFormatRef.current = activeFormat;
  const batchPrintFormatRef = useRef<PosterFormatConfig | null>(batchPrintFormat);
  batchPrintFormatRef.current = batchPrintFormat;
  const activePrintCleanupRef = useRef<(() => void) | null>(null);

  // Mantém a folha de estilo de impressão sempre sincronizada com o formato ativo do Editor
  // (protege inclusive atalho nativo Ctrl+P / menu do navegador no WebView2).
  useEffect(() => {
    if (batchPrintFormat) return;
    applyDynamicPrintStyles(activeFormat);
  }, [
    batchPrintFormat,
    activeFormat.paper,
    activeFormat.orientation,
    activeFormat.customWidthMm,
    activeFormat.customHeightMm,
    activeFormat.printerSheetA4,
    printMarginsMm.top,
    printMarginsMm.bottom,
    printMarginsMm.left,
    printMarginsMm.right,
  ]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onBeforePrint = () => {
      applyDynamicPrintStyles(batchPrintFormatRef.current || activeFormatRef.current);
    };
    window.addEventListener('beforeprint', onBeforePrint);
    return () => {
      window.removeEventListener('beforeprint', onBeforePrint);
      activePrintCleanupRef.current?.();
      removeDynamicPrintStyles();
    };
  }, []);

  const handleSelectFormat = (paper: PaperSize, orientation: Orientation = 'portrait', customW?: number, customH?: number) => {
    editor.changeLayout({
      paper,
      orientation,
      customWidthMm: customW,
      customHeightMm: customH,
    });
    setShowFormatMenu(false);
  };

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (formatMenuRef.current && !formatMenuRef.current.contains(e.target as Node)) {
        setShowFormatMenu(false);
      }
    };
    if (showFormatMenu) {
      document.addEventListener('mousedown', handleClickOutside);
      return () => document.removeEventListener('mousedown', handleClickOutside);
    }
  }, [showFormatMenu]);
  const [isSurgicalOpen, setIsSurgicalOpen] = useState(false);
  const editorQueueItems = conductorQueue.filter(item => item.sourceType === 'editor');
  const poster: Poster = posterFromDocument(editor.document, editor.price);
  // Etapa 3: caixa de exibição da página na prévia. A proporção é a do
  // formato (ou a do painel do Expositor, como no PosterView); o encaixe
  // usa a maior escala que cabe na área medida, sem recorte nem distorção,
  // e o zoom manual multiplica essa escala (a área rola para navegar).
  const previewFitSize = (() => {
    if (!previewAvail || previewAvail.w <= 0 || previewAvail.h <= 0) return null;
    const dims = getFormatDimensionsMm(activeFormat);
    const wMm = poster.expositorPanel ? 297 : dims.width;
    const hMm = poster.expositorPanel ? 420 : dims.height;
    const ratio = wMm / hMm;
    let w = Math.min(previewAvail.w, previewAvail.h * ratio);
    let h = w / ratio;
    if (!previewFitMode) {
      w *= previewZoom;
      h *= previewZoom;
    }
    return { w: Math.max(1, Math.floor(w)), h: Math.max(1, Math.floor(h)) };
  })();
  // Plano de expansão das superfícies numéricas e de teclado do editor
  // (correção 2026-12-11, Ponto 1): o mesmo cálculo da prévia e da
  // interação no canvas (computeExpansionPlanForPrice), para os pivôs
  // de escala/alinhamento lerem a união EXPANDIDA das partes. Sem
  // contexto de medição aqui (os painéis numéricos não têm canvas); com
  // fator 1 as uniões são idênticas às de antes da correção.
  const editorExpansionPlan = poster.artwork
    ? computeExpansionPlanForPrice(poster.artwork, poster.price, {
        hasBoxPrice: poster.hasBoxPrice,
        boxPrice: poster.boxPrice,
        boxQuantity: poster.boxQuantity,
        boxUnitLabel: poster.boxUnitLabel,
        boxPackageType: poster.boxPackageType,
        boxPackageLabel: poster.boxPackageLabel,
        forcePriceExpansion: poster.priceExpansion,
      })
    : null;
  const safeEditorUnitCents = (() => {
    try {
      return priceToCents(editor.price);
    } catch {
      return editor.document.product.priceCents;
    }
  })();
  const editorBoxQty = normalizeBoxQuantity(editor.document.product.boxQuantity);
  const editorEffectiveBoxCents =
    resolveEffectiveBoxPriceCents(editor.document.product, safeEditorUnitCents) ??
    calculateBoxPriceCents(safeEditorUnitCents, editorBoxQty);
  const editorBoxPriceDisplay =
    boxPriceDraft !== null
      ? boxPriceDraft
      : formatCentsBr(editorEffectiveBoxCents);
  const imported = editor.document.layout.template === 'imported-psd';
  const editableParts = poster.artwork ? getEditableParts(poster.artwork, poster) : [];
  const selectedParts = selectedPartKeys.length > 0
    ? editableParts.filter(part => selectedPartKeys.includes(getPartKey(part)))
    : [];
  const selectedPart = selectedParts[0] ?? null;
  // Parte de texto do modelo (título/categoria/complemento/embalagem) —
  // é nela que vive o controle de traçado (strokeSizeOverride).
  const selectedTemplatePart =
    selectedPart && poster.artwork?.templateParts?.some(p => getPartKey(p) === selectedPartKey)
      ? selectedPart
      : null;
  const selectedPartAdj = selectedPart ? clampPartAdjustment(selectedPart.adjustments) : null;
  const lockedGroupParts =
    selectedPart && lockPriceGroup ? getLockedGroupParts(editableParts, selectedPart.role) : [];
  const activeTransformParts =
    selectedParts.length > 1
      ? selectedParts
      : lockedGroupParts.length > 1
        ? lockedGroupParts
        : selectedPart
          ? [selectedPart]
          : [];
  const inlinePartTextInputRef = useRef<HTMLInputElement | null>(null);
  const hasAnyPartAdjustment = editableParts.some(part => {
    if (part.hidden || part.customColor || part.customText !== undefined) return true;
    if (!part.adjustments) return false;
    const adj = clampPartAdjustment(part.adjustments);
    return (
      adj.dx !== 0 ||
      adj.dy !== 0 ||
      adj.scale !== 1 ||
      (adj.scaleX ?? 1) !== 1 ||
      (adj.scaleY ?? 1) !== 1 ||
      (adj.rotation ?? 0) !== 0
    );
  });

  const isTextEditablePart = (part: (typeof editableParts)[number] | null): boolean => {
    if (!part) return false;
    return (
      part.role === 'category' ||
      part.role === 'title' ||
      part.role === 'complement' ||
      part.role === 'packaging' ||
      part.role === 'validity' ||
      part.role === 'boxLabel' ||
      part.role === 'boxQuantity' ||
      part.role === 'whole' ||
      part.role === 'fraction' ||
      part.role === 'boxWhole' ||
      part.role === 'boxFraction' ||
      part.role === 'extraText'
    );
  };

  const getSelectedPartInlineText = (part: (typeof editableParts)[number]): string => {
    switch (part.role) {
      case 'category':
        return editor.document.product.category ?? '';
      case 'title':
        return editor.document.product.name ?? '';
      case 'complement':
        return editor.document.product.complement ?? '';
      case 'packaging':
        return editor.document.product.unit ?? '';
      case 'validity':
        return editor.document.product.validityText ?? '';
      case 'boxLabel':
        return (
          editor.document.product.boxPackageLabel ??
          (editor.document.product.boxPackageType === 'fardo' ? 'FARDO COM' : 'CAIXA COM')
        );
      case 'boxQuantity':
        return `${editor.document.product.boxQuantity ?? 12} ${(editor.document.product.boxUnitLabel ?? 'UND.').toUpperCase()}`.trim();
      case 'whole':
        return (editor.price.split(',')[0] ?? '').trim();
      case 'fraction':
        return (editor.price.split(',')[1] ?? '00').trim();
      case 'boxWhole':
        return (editorBoxPriceDisplay.split(',')[0] ?? '').trim();
      case 'boxFraction':
        return (editorBoxPriceDisplay.split(',')[1] ?? '00').trim();
      case 'extraText':
        return part.customText ?? part.originalText ?? '';
      default:
        return '';
    }
  };

  const handleSelectedPartInlineTextChange = (part: (typeof editableParts)[number], rawValue: string) => {
    const key = getPartKey(part);
    switch (part.role) {
      case 'category':
        editor.change('category', rawValue);
        return;
      case 'title':
        editor.change('name', rawValue);
        return;
      case 'complement':
        editor.change('complement', rawValue);
        return;
      case 'packaging':
        editor.change('unit', rawValue);
        return;
      case 'validity':
        editor.change('validityText', rawValue);
        return;
      case 'boxLabel':
        editor.change('boxPackageLabel', rawValue);
        return;
      case 'boxQuantity': {
        const trimmed = rawValue.trim();
        const match = trimmed.match(/^(\d+)\s*(.*)$/);
        if (match) {
          const qty = Math.max(1, parseInt(match[1], 10));
          editor.change('boxQuantity', qty);
          if (match[2].trim()) {
            editor.change('boxUnitLabel', match[2].trim().toUpperCase());
          }
        } else if (trimmed) {
          editor.change('boxUnitLabel', trimmed.toUpperCase());
        }
        return;
      }
      case 'whole': {
        const digits = rawValue.replace(/\D/g, '').slice(0, 6);
        const curFrac = (editor.price.split(',')[1] ?? '00').replace(/\D/g, '').padEnd(2, '0').slice(0, 2);
        editor.change('price', `${digits || '0'},${curFrac}`);
        return;
      }
      case 'fraction': {
        const digits = rawValue.replace(/\D/g, '').slice(0, 2);
        const curWhole = (editor.price.split(',')[0] ?? '0').replace(/\D/g, '') || '0';
        editor.change('price', `${curWhole},${digits.padEnd(2, '0')}`);
        return;
      }
      case 'boxWhole': {
        const digits = rawValue.replace(/\D/g, '').slice(0, 6) || '0';
        const curFrac = (editorBoxPriceDisplay.split(',')[1] ?? '00').replace(/\D/g, '').padEnd(2, '0').slice(0, 2);
        const nextStr = `${digits},${curFrac}`;
        setBoxPriceDraft(nextStr);
        try {
          editor.change('boxPriceCents', priceToCents(nextStr));
        } catch {
          // keep draft while editing
        }
        return;
      }
      case 'boxFraction': {
        const digits = rawValue.replace(/\D/g, '').slice(0, 2);
        const curWhole = (editorBoxPriceDisplay.split(',')[0] ?? '0').replace(/\D/g, '') || '0';
        const nextStr = `${curWhole},${digits.padEnd(2, '0')}`;
        setBoxPriceDraft(nextStr);
        try {
          editor.change('boxPriceCents', priceToCents(nextStr));
        } catch {
          // keep draft while editing
        }
        return;
      }
      case 'extraText':
        editor.updatePartProperty(key, { customText: rawValue });
        return;
      default:
        return;
    }
  };

  const normalizeColorForPicker = (hex?: string | null): string => {
    const clean = (hex || '#000000').trim();
    if (/^#[0-9a-f]{6}$/i.test(clean)) return clean;
    if (/^#[0-9a-f]{3}$/i.test(clean)) {
      return `#${clean[1]}${clean[1]}${clean[2]}${clean[2]}${clean[3]}${clean[3]}`;
    }
    return '#000000';
  };
  const hasTextRole = (role: 'category' | 'title' | 'complement' | 'packaging') =>
    Boolean(poster.artwork?.templateParts?.some(part => part.role === role));
  const batchNameAvailable = !(imported && !hasTextRole('title'));
  const batchComplementAvailable = !(imported && !hasTextRole('complement'));
  const hasBatchBlockingModal = Boolean(
    confirmState ||
      psdConflictState ||
      showShortcutsModal ||
      showCustomModal ||
      showHistoryModal ||
      showSaveHistoryPanel ||
      linkedArtworkEdit ||
      confirmationModal
  );

  const getFocusedBatchField = useCallback((el: EventTarget | null): BatchQuickFieldKey | null => {
    if (!el) return null;
    if (el === batchNameInputRef.current) return 'name';
    if (el === batchComplementInputRef.current) return 'complement';
    if (el === batchPriceInputRef.current) return 'price';
    return null;
  }, []);

  const focusBatchField = useCallback(
    (preferred?: BatchQuickFieldKey | null) => {
      const availability: BatchFieldAvailability = {
        name: batchNameAvailable,
        complement: batchComplementAvailable,
        price: true,
      };
      const targetKey = resolveBatchFieldTarget(availability, preferred ?? lastBatchFieldRef.current);
      if (!targetKey) return;
      const targetInput =
        targetKey === 'name'
          ? batchNameInputRef.current
          : targetKey === 'complement'
            ? batchComplementInputRef.current
            : batchPriceInputRef.current;
      if (!targetInput || targetInput.disabled) return;
      lastBatchFieldRef.current = targetKey;
      targetInput.focus();
      targetInput.select();
    },
    [batchNameAvailable, batchComplementAvailable]
  );

  useEffect(() => {
    const isActive = Boolean(batchEditSession) && section === 'editor' && !isSurgicalOpen;
    const currentIndex = batchEditSession?.index ?? -1;
    const currentDocId = editor.document.id;
    const prev = prevBatchLockStateRef.current;

    const shouldRestoreFocus =
      isActive &&
      !busy &&
      !hasBatchBlockingModal &&
      (!prev.active ||
        prev.index !== currentIndex ||
        prev.docId !== currentDocId ||
        (prev.busy && !busy) ||
        (prev.modalOpen && !hasBatchBlockingModal));

    prevBatchLockStateRef.current = {
      active: isActive,
      index: currentIndex,
      docId: currentDocId,
      busy,
      modalOpen: hasBatchBlockingModal,
    };

    if (!shouldRestoreFocus || typeof window === 'undefined') return;
    const rafId = window.requestAnimationFrame(() => {
      focusBatchField(lastBatchFieldRef.current);
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [
    batchEditSession,
    section,
    isSurgicalOpen,
    editor.document.id,
    busy,
    hasBatchBlockingModal,
    focusBatchField,
  ]);

  const invertedLayers = poster.artwork ? hasInvertedPsdPriceParts(poster.artwork) : false;
  const priceWarning = poster.artwork ? (invertedLayers ? 'As camadas de Reais e Centavos estão invertidas nesta arte PSD. Clique em "Corrigir inversão Reais/Centavos" abaixo antes de salvar ou imprimir.' : importedPriceWarning(poster.artwork, poster.price)) : '';
  const resolutionCheck = poster.artwork?.canvas?.width && poster.artwork?.canvas?.height
    ? checkPosterResolution(activeFormat, poster.artwork.canvas.width, poster.artwork.canvas.height)
    : null;
  const refresh = async () => {
    try {
      setData(await listFiles());
    } catch (e) {
      if (isDemoMode) {
        setData(getDemoLibrary());
      } else {
        throw e;
      }
    }
    f7Matches.refresh();
  };
  useEffect(() => {
    let active = true;
    listFiles()
      .then(value => {
        if (active) setData(value);
      })
      .catch(ex => {
        if (active) {
          if (isDemoMode) {
            setData(getDemoLibrary());
          } else {
            setError(String(ex));
          }
        }
      });
    return () => {
      active = false;
    };
  }, []);
  const renderedPostersCountRef = useRef(0);
  const printReadyResolveRef = useRef<(() => void) | null>(null);

  const handlePosterRendered = useCallback(() => {
    renderedPostersCountRef.current++;
    if (
      batchPrintPosters &&
      renderedPostersCountRef.current >= batchPrintPosters.length &&
      printReadyResolveRef.current
    ) {
      const resolve = printReadyResolveRef.current;
      printReadyResolveRef.current = null;
      resolve();
    }
  }, [batchPrintPosters]);

  const handlePrintBatch = async (
    posters: Poster[] | null,
    options?: {
      onReadyToPrint?: () => void;
      onDialogClosed?: () => void;
      keepMountedUntilConfirmed?: boolean;
      formatConfig?: PosterFormatConfig;
    }
  ) => {
    if (!posters || posters.length === 0) {
      activePrintCleanupRef.current?.();
      activePrintCleanupRef.current = null;
      setBatchPrintPosters(null);
      setBatchPrintFormat(null);
      applyDynamicPrintStyles(activeFormatRef.current);
      return;
    }

    activePrintCleanupRef.current?.();
    activePrintCleanupRef.current = null;

    const effectiveFormat: PosterFormatConfig = options?.formatConfig
      ? {
          ...options.formatConfig,
          printerSheetA4:
            options.formatConfig.printerSheetA4 ?? activeFormatRef.current.printerSheetA4,
          printMarginsMm:
            options.formatConfig.printMarginsMm ?? activeFormatRef.current.printMarginsMm,
        }
      : activeFormatRef.current;
    batchPrintFormatRef.current = effectiveFormat;
    setBatchPrintFormat(effectiveFormat);
    applyDynamicPrintStyles(effectiveFormat);

    renderedPostersCountRef.current = 0;
    setBatchPrintPosters(posters);

    // Aguarda todos os canvas e fontes renderizarem sem tempo fixo arbitrário
    await new Promise<void>(resolve => {
      let done = false;
      const finish = () => {
        if (!done) {
          done = true;
          if (typeof window !== 'undefined' && 'requestAnimationFrame' in window) {
            requestAnimationFrame(() => {
              requestAnimationFrame(() => resolve());
            });
          } else {
            setTimeout(resolve, 30);
          }
        }
      };

      if (renderedPostersCountRef.current >= posters.length) {
        finish();
        return;
      }

      printReadyResolveRef.current = finish;
      setTimeout(finish, 8000);
    });

    if (typeof document !== 'undefined' && 'fonts' in document) {
      try {
        await document.fonts.ready;
      } catch {}
    }

    if (options?.onReadyToPrint) {
      options.onReadyToPrint();
    }

    // No WebView2 (Windows), window.print() pode retornar antes de o diálogo de prévia terminar o layout.
    // Mantemos o estilo dinâmico e o DOM de impressão ativos até o evento afterprint disparar.
    let cleanedUp = false;
    let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
    const performCleanup = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      if (fallbackTimer) {
        clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('afterprint', performCleanup);
      }
      if (activePrintCleanupRef.current === performCleanup) {
        activePrintCleanupRef.current = null;
      }
      if (!options?.keepMountedUntilConfirmed) {
        setBatchPrintPosters(null);
        setBatchPrintFormat(null);
        batchPrintFormatRef.current = null;
        applyDynamicPrintStyles(activeFormatRef.current);
      }
    };

    activePrintCleanupRef.current = performCleanup;
    if (typeof window !== 'undefined') {
      window.addEventListener('afterprint', performCleanup, { once: true });
    }

    window.print();

    if (options?.onDialogClosed) {
      options.onDialogClosed();
    }

    if (!cleanedUp && !options?.keepMountedUntilConfirmed) {
      fallbackTimer = setTimeout(performCleanup, 120000);
    }
  };
  const run = (action: () => Promise<void>) => {
    if (locked.current) return;
    locked.current = true; setBusy(true); setError(''); setMessage('');
    action().catch(ex => setError(String(ex))).finally(() => { locked.current = false; setBusy(false); });
  };
  const performSaveInternal = async (opts: {
    as?: boolean;
    skipOverwriteConfirm?: boolean;
    isAutoSave?: boolean;
    exportPsdOnly?: boolean;
    saveProjectOnly?: boolean;
    suppressFormatConversion?: boolean;
    onProgress?: (progress: AsyncSaveProgress) => void;
  }) => {
    const saved = await editor.save(Boolean(opts.as), {
      skipOverwriteConfirm: opts.skipOverwriteConfirm,
      isAutoSave: opts.isAutoSave,
      exportPsdOnly: opts.exportPsdOnly,
      saveProjectOnly: opts.saveProjectOnly,
      suppressFormatConversion: opts.suppressFormatConversion,
      libraryRoot: dataRef.current?.root ?? null,
      onProgress: opts.onProgress,
    });
    if (saved) {
      if (saved.aborted) {
        // Gatilho de conversão pelo salvamento: o usuário cancelou a
        // substituição da cópia convertida — o salvamento inteiro foi
        // cancelado sem gravar nada, e a mensagem explica isso.
        setMessage(saved.notice ?? 'Salvamento cancelado: nenhum arquivo foi gravado.');
        return false;
      }
      if (!opts.isAutoSave) {
        setMessage(
          saved.notice ??
            (saved.autoSavedFolderName
              ? `Cartaz salvo na pasta "${saved.autoSavedFolderName}".`
              : opts.saveProjectOnly
              ? 'Projeto salvo no computador (.skcartaz).'
              : 'Cartaz salvo no computador.')
        );
      }
      // Incremental in-memory update avoids re-scanning 3,000+ files from disk on every save.
      if (saved.path) setData(prev => upsertLibraryEntry(prev, saved.path as string, saved.document));
      // Se havia uma inclusão pendente e o documento foi salvo por outro
      // caminho (Salvar/Salvar Como/Salvar projeto), a arte está gravada:
      // a faixa de inclusão se encerra junto.
      if (pendingInclusion) setPendingInclusion(null);
      return true;
    }
    return false;
  };
  const performSaveRef = useRef(performSaveInternal);
  performSaveRef.current = performSaveInternal;

  // --- Etapa 4 do Incluir Arte: criar, salvar na Biblioteca, cancelar ---
  // Criar: valida a partida (F7 livre), lê a referência do disco, planeja
  // a arte nativa pelo mecanismo único e abre o documento no Editor sem
  // caminho — NADA é gravado. Erros sobem para a tela do fluxo exibir.
  const handleCreateInclusion = async (selection: {
    product: DbfProduct;
    reference: IndexedCartaz;
    unit: string;
  }): Promise<void> => {
    assertInclusionStart(selection.product, libraryIndexed, selection.unit);
    const root = dataRef.current?.root ?? null;
    if (!root) throw new Error('A biblioteca ainda não foi carregada.');
    const referenceDoc = await storageOpenDocument(selection.reference.path);
    const destination = inclusionDestination(root, selection.product.description, libraryIndexed);
    const plan = planNativeInclusion(referenceDoc, selection.product, destination, selection.unit);
    const opened = await editor.openSnapshot(plan.document, null);
    if (!opened) return; // descarte do documento atual recusado: fica no fluxo
    setPendingInclusion({
      destination,
      f7: selection.product.f7 ?? '',
      productName: plan.document.product.name,
    });
    setSection('editor');
  };

  // Salvar na Biblioteca: grava no destino planejado (sem sobrescrever) e
  // adota o caminho no Editor. Se falhar, a inclusão segue pendente para
  // tentar de novo ou cancelar — nenhum arquivo parcial fica para trás.
  const savePendingInclusion = async (): Promise<void> => {
    if (!pendingInclusion || inclusionBusy) return;
    setInclusionBusy(true);
    setError('');
    try {
      const savedDoc = await editor.saveAsNewFile(pendingInclusion.destination);
      setData(prev => upsertLibraryEntry(prev, pendingInclusion.destination, savedDoc));
      setMessage(
        `Arte criada na Biblioteca: "${savedDoc.product.name}" (F7 ${pendingInclusion.f7}) — arte nativa, sem PSD.`
      );
      setPendingInclusion(null);
    } catch (ex) {
      setError(ex instanceof Error ? ex.message : String(ex));
    } finally {
      setInclusionBusy(false);
    }
  };

  // Cancelar a inclusão: descarta o documento em memória (com a confirmação
  // de descarte do próprio app) e volta ao Início. Nada foi gravado.
  const cancelPendingInclusion = async (): Promise<void> => {
    if (!pendingInclusion || inclusionBusy) return;
    if (await editor.newDocument()) {
      setPendingInclusion(null);
      setSection('home');
      setMessage('Inclusão cancelada: nada foi gravado.');
    }
  };

  useEffect(() => {
    const saver = createDebouncedAsyncSaver({
      debounceMs: 900,
      performSave: ({ reason, onProgress }) => {
        const isAutoSave = reason === 'auto';
        const req = saveRequestRef.current;
        return performSaveRef.current({
          as: isAutoSave ? false : req.as,
          skipOverwriteConfirm: isAutoSave ? true : req.skipOverwriteConfirm,
          isAutoSave,
          saveProjectOnly: isAutoSave ? false : req.saveProjectOnly,
          suppressFormatConversion: isAutoSave ? false : req.suppressFormatConversion,
          onProgress,
        });
      },
      onStateChange: next => {
        setAsyncSaveState(next);
      },
    });
    asyncSaverRef.current = saver;
    return () => {
      saver.dispose();
      asyncSaverRef.current = null;
    };
  }, []);

  // Debounced auto-save for already-saved documents so edits persist smoothly without freezing the editor.
  // Nos modos de uso rápido (Destaque e Vencimento), o auto-save fica pausado para evitar sobrescrita
  // acidental enquanto o operador troca produto/preço/data rapidamente para imprimir em sequência.
  const isQuickEditMode = isQuickEditNoAutoSaveModel(editor.posterModel);
  useEffect(() => {
    const saver = asyncSaverRef.current;
    if (!saver) return;
    if (isQuickEditMode) {
      saver.cancel();
      return;
    }
    if (!autoSaveEnabled || !editor.dirty || !editor.path || Boolean(priceWarning)) {
      if (!editor.dirty) saver.cancel();
      return;
    }
    if (!editor.document.product.name.trim()) return;
    try {
      priceToCents(editor.price);
    } catch {
      return;
    }
    saver.schedule();
  }, [
    isQuickEditMode,
    autoSaveEnabled,
    editor.revision,
    editor.dirty,
    editor.path,
    editor.price,
    editor.document.product.name,
    priceWarning,
  ]);

  const refreshSaveVersions = useCallback(async (docId: string, docPath: string | null) => {
    setLoadingSaveVersions(true);
    try {
      const items = await listSaveVersions(docId, docPath);
      setSaveVersions(items);
    } catch {
      setSaveVersions([]);
    } finally {
      setLoadingSaveVersions(false);
    }
  }, []);

  useEffect(() => {
    const docId = editor.document.id;
    const docPath = editor.path;
    void refreshSaveVersions(docId, docPath);
    return subscribeSaveHistory(() => {
      void refreshSaveVersions(docId, docPath);
    });
  }, [editor.document.id, editor.path, refreshSaveVersions]);

  const handleRestoreSaveVersion = useCallback(
    async (entry: SaveHistoryEntry) => {
      asyncSaverRef.current?.cancel();
      await editor.restoreVersion(entry.document);
      setSelectedPartKeys([]);
      setBoxPriceDraft(null);
      const timeLabel = new Date(entry.savedAt).toLocaleTimeString('pt-BR', {
        hour: '2-digit',
        minute: '2-digit',
      });
      setMessage(
        `Versão de ${timeLabel} restaurada no editor. O estado anterior foi guardado automaticamente no histórico.`
      );
    },
    [editor]
  );

  const handleDeleteSaveVersion = useCallback(async (entryId: string) => {
    await deleteSaveVersion(entryId);
  }, []);

  const handleClearSaveHistory = useCallback(async () => {
    await clearDocumentSaveVersions(editor.document.id, editor.path);
    setMessage('Histórico de salvamento deste cartaz limpo.');
  }, [editor.document.id, editor.path]);

  const newDocument = async () => {
    asyncSaverRef.current?.reset();
    if (await editor.newDocument()) setSection('editor');
  };
  const open = async (path?: string) => {
    asyncSaverRef.current?.reset();
    const result = await editor.open(path);
    if (result) {
      setSection('editor');
      setMessage(result.sourceRepairNote ? `Cartaz aberto. ${result.sourceRepairNote}` : 'Cartaz aberto.');
    }
  };
  const openOfferPoster = async (path: string, scheduledPriceCents?: number, preloadedDoc?: Cartaz | null) => {
    asyncSaverRef.current?.reset();
    const result = await editor.open(path, true, preloadedDoc);
    if (!result) return;
    if (typeof scheduledPriceCents === 'number' && scheduledPriceCents > 0) {
      editor.change('price', formatCentsBr(scheduledPriceCents));
    }
    setSection('editor');
    const repairNote = result.sourceRepairNote ? ` ${result.sourceRepairNote}` : '';
    if (result.preparationError) {
      setError(`Cartaz aberto, mas não foi possível preparar os textos automaticamente: ${result.preparationError} Use "Preparar textos do PSD para edição" para revisar ou selecionar o PSD original.${repairNote}`);
    } else if (result.prepared) {
      setMessage(`Textos preparados automaticamente. Confira os campos e a prévia; use Salvar Como para preservar o original.${repairNote}`);
    } else {
      setMessage(`Cartaz aberto.${repairNote}`);
    }
  };

  // Non-blocking manual save: uses the async save pipeline so the editor stays responsive while writing
  const save = async (
    as = false,
    skipOverwriteConfirm = false,
    saveOpts?: { suppressFormatConversion?: boolean }
  ) => {
    setError('');
    const saver = asyncSaverRef.current;
    if (!saver) {
      try {
        return await performSaveInternal({
          as,
          skipOverwriteConfirm,
          isAutoSave: false,
          suppressFormatConversion: saveOpts?.suppressFormatConversion,
        });
      } catch (ex) {
        setError(String(ex));
        return false;
      }
    }
    saveRequestRef.current = {
      as,
      skipOverwriteConfirm,
      saveProjectOnly: false,
      suppressFormatConversion: saveOpts?.suppressFormatConversion,
    };
    try {
      const ok = await saver.flush('manual');
      const finalState = saver.getState();
      if (!ok && finalState.phase === 'error' && finalState.error) {
        setError(finalState.error);
      }
      return ok;
    } finally {
      saveRequestRef.current = { as: false, skipOverwriteConfirm: false, saveProjectOnly: false };
    }
  };

  // Comando explícito "Salvar projeto": grava SOMENTE o documento .skcartaz,
  // sem gerar/atualizar o PSD. É o único caminho que cria o arquivo do projeto.
  const saveProject = async () => {
    setError('');
    const saver = asyncSaverRef.current;
    if (!saver) {
      try {
        return await performSaveInternal({ as: false, skipOverwriteConfirm: false, isAutoSave: false, saveProjectOnly: true });
      } catch (ex) {
        setError(String(ex));
        return false;
      }
    }
    saveRequestRef.current = { as: false, skipOverwriteConfirm: false, saveProjectOnly: true };
    try {
      const ok = await saver.flush('manual');
      const finalState = saver.getState();
      if (!ok && finalState.phase === 'error' && finalState.error) {
        setError(finalState.error);
      }
      return ok;
    } finally {
      saveRequestRef.current = { as: false, skipOverwriteConfirm: false, saveProjectOnly: false };
    }
  };

  const startBatchEdit = async (items: BatchEditItem[]) => {
    if (items.length === 0) return;
    setBatchEditSession({ items, index: 0 });
    await openOfferPoster(items[0].path, items[0].scheduledPriceCents);
    setMessage(`Edição em lote iniciada (1 de ${items.length}): ${items[0].description}`);
  };

  const navigateBatchEdit = async (nextIndex: number, saveCurrentFirst: boolean) => {
    if (!batchEditSession) return;
    if (saveCurrentFirst && editor.dirty) {
      // A edição em lote está FORA do escopo do gatilho de conversão pelo
      // salvamento (desenho aprovado em 2026-12-12): o salvamento do lote
      // mantém exatamente o comportamento atual.
      const ok = await save(false, true, { suppressFormatConversion: true });
      if (!ok) return;
    }
    if (nextIndex < 0) return;
    if (nextIndex >= batchEditSession.items.length) {
      setBatchEditSession(null);
      setMessage('Edição em lote concluída! Todos os produtos selecionados foram revisados.');
      return;
    }
    const target = batchEditSession.items[nextIndex];
    setBatchEditSession({ ...batchEditSession, index: nextIndex });
    await openOfferPoster(target.path, target.scheduledPriceCents);
    setMessage(`Lote ${nextIndex + 1} de ${batchEditSession.items.length}: ${target.description}`);
  };

  const validPoster = () => { const d = editor.current(); if (!d.product.name.trim()) throw new Error('Informe o nome do produto.'); return posterFromDocument(d); };

  const printActivePoster = async () => {
    const p = validPoster();
    const isExpositor = activeFormat.paper === 'expositor-a3-2x2';

    const entries = addPrintHistoryEntries([{
      productName: p.name,
      f7: editor.document.product.productCode ? String(editor.document.product.productCode) : undefined,
      formatLabel: getFormatLabel(activeFormat),
      paper: activeFormat.paper,
      orientation: activeFormat.orientation,
      copies: isExpositor ? 4 : 1,
      status: 'requested',
    }]);
    const entryIds = entries.map(e => e.id);

    if (isExpositor) {
      const expositorPosters = expandExpositorToA3Posters(p);
      await handlePrintBatch(expositorPosters, {
        formatConfig: { paper: 'A3', orientation: 'portrait' },
        onReadyToPrint: () => {
          updatePrintHistoryStatus(entryIds, 'sent');
        },
        onDialogClosed: () => {
          setConfirmationModal({
            entryIds,
            productName: p.name,
            formatLabel: 'Expositor A3 2×2 (4 folhas A3)',
            copies: 4,
          });
        },
      });
    } else {
      await handlePrintBatch([p], {
        formatConfig: activeFormat,
        onReadyToPrint: () => {
          updatePrintHistoryStatus(entryIds, 'sent');
        },
        onDialogClosed: () => {
          setConfirmationModal({
            entryIds,
            productName: p.name,
            formatLabel: getFormatLabel(activeFormat),
            copies: 1,
          });
        },
      });
    }
  };

  const openingReferencePsdRef = useRef(false);
  const openReferencePsdInEditor = useCallback(async () => {
    if (openingReferencePsdRef.current) return;
    openingReferencePsdRef.current = true;
    try {
      if (await editor.openReferencePsd()) {
        setBatchEditSession(null);
        setSelectedPartKey(null);
        setSection('editor');
        setMessage('PSD de referência aberto no editor. Edite os campos ou camadas e salve ou exporte.');
      }
    } finally {
      openingReferencePsdRef.current = false;
    }
  }, [editor]);

  // Global & Editor operator keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        confirmState ||
        psdConflictState ||
        showCustomModal ||
        showHistoryModal ||
        showSettingsModal ||
        showSaveHistoryPanel ||
        Boolean(linkedArtworkEdit) ||
        Boolean(confirmationModal)
      ) {
        return;
      }

      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      const isTextField = tag === 'input' || tag === 'textarea' || tag === 'select' || Boolean(target?.isContentEditable);

      if (!isTextField && e.key === '?') {
        e.preventDefault();
        setShowShortcutsModal(prev => !prev);
        return;
      }

      if (showShortcutsModal) return;

      // Nunca capturar F5 na Tela Inicial
      if (section === 'home' && e.key === 'F5') {
        return;
      }

      const sectionShortcut = getSectionShortcutTarget(e);
      if (sectionShortcut && !isSurgicalOpen && !hasActiveModalDialog()) {
        e.preventDefault();
        if (!busy) {
          setShowFormatMenu(false);
          setSection(sectionShortcut.section);
          if (sectionShortcut.needsLibraryRefresh && !data) {
            run(refresh);
          }
        }
        return;
      }

      if (!isSurgicalOpen && !hasActiveModalDialog() && isOpenReferencePsdShortcut(e, section)) {
        e.preventDefault();
        run(openReferencePsdInEditor);
        return;
      }

      if (section === 'editor' && !isSurgicalOpen) {
        if (batchEditSession) {
          const focusedBatchField = getFocusedBatchField(target);
          const batchAvailability: BatchFieldAvailability = {
            name: batchNameAvailable,
            complement: batchComplementAvailable,
            price: true,
          };
          const batchArrowDir = getBatchFieldArrowDirection(e, {
            isBatchActive: true,
            isEditorSection: true,
            isSurgicalOpen,
            hasModalOpen: hasBatchBlockingModal,
            focusedField: focusedBatchField,
            hasCanvasSelection: selectedPartKeys.length > 0,
            isOtherTextFieldFocused: isTextField && !focusedBatchField,
          });
          if (batchArrowDir) {
            e.preventDefault();
            const nextField = resolveNextBatchField(
              focusedBatchField,
              batchArrowDir,
              batchAvailability,
              lastBatchFieldRef.current
            );
            if (nextField) {
              focusBatchField(nextField);
            }
            return;
          }
          if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey && focusedBatchField) {
            e.preventDefault();
            const nextField = resolveNextBatchField(
              focusedBatchField,
              e.shiftKey ? 'prev' : 'next',
              batchAvailability,
              lastBatchFieldRef.current
            );
            if (nextField) {
              focusBatchField(nextField);
            }
            return;
          }
        }
        if (isQuickSearchShortcut(e)) {
          e.preventDefault();
          quickSearchInputRef.current?.focus();
          quickSearchInputRef.current?.select();
          return;
        }
        if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.key.toLowerCase() === 'h') {
          e.preventDefault();
          setShowSaveHistoryPanel(prev => !prev);
          return;
        }
        const saveShortcutAction = getEditorSaveShortcutAction(e, section);
        if (saveShortcutAction) {
          e.preventDefault();
          void save(saveShortcutAction === 'save-as', false);
          return;
        }
        if (
          (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'p') ||
          ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'p')
        ) {
          e.preventDefault();
          if (!priceWarning) {
            run(printActivePoster);
          }
          return;
        }
        if (batchEditSession && e.altKey && e.key === 'ArrowRight') {
          e.preventDefault();
          run(() => navigateBatchEdit(batchEditSession.index + 1, true));
          return;
        }
        if (batchEditSession && e.altKey && e.key === 'ArrowLeft') {
          e.preventDefault();
          run(() => navigateBatchEdit(batchEditSession.index - 1, false));
          return;
        }

        if (!isTextField && imported) {
          if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'a' && editableParts.length > 0) {
            e.preventDefault();
            setSelectedPartKeys(editableParts.filter(p => !p.hidden).map(getPartKey));
            return;
          }
          if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === 'g') {
            e.preventDefault();
            setShowCanvasGrid(prev => !prev);
            return;
          }
          if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === 'm') {
            e.preventDefault();
            setCanvasMarqueeMode(prev => !prev);
            return;
          }
          if (selectedPartKey && selectedPart && selectedPartAdj) {
            const applySelectedOrGroupAdjustment = (nextDx: number, nextDy: number, nextScale: number) => {
              const targetParts = activeTransformParts;
              if (targetParts.length > 1) {
                const deltaDx = nextDx - selectedPartAdj.dx;
                const deltaDy = nextDy - selectedPartAdj.dy;
                const scaleRatio = selectedPartAdj.scale > 0 ? nextScale / selectedPartAdj.scale : 1;
                if (scaleRatio !== 1) {
                  const initialMap: Record<string, ClampedPartAdjustment> = {};
                  for (const p of targetParts) {
                    initialMap[getPartKey(p)] = clampPartAdjustment(p.adjustments);
                  }
                  const union = getUnionPartBounds(targetParts, poster.artwork, poster.hasBoxPrice, editorExpansionPlan);
                  const pivotX = union ? (union.left + union.right) / 2 : 0;
                  const pivotY = union ? (union.top + union.bottom) / 2 : 0;
                  editor.updateMultiplePartAdjustments(
                    computeGroupScaleAdjustments(
                      targetParts,
                      initialMap,
                      pivotX,
                      pivotY,
                      scaleRatio,
                      poster.artwork,
                      poster.hasBoxPrice
                    )
                  );
                } else {
                  const batch: Record<string, ClampedPartAdjustment> = {};
                  for (const p of targetParts) {
                    const cur = clampPartAdjustment(p.adjustments);
                    batch[getPartKey(p)] = clampPartAdjustment({
                      ...cur,
                      dx: cur.dx + deltaDx,
                      dy: cur.dy + deltaDy,
                    });
                  }
                  editor.updateMultiplePartAdjustments(batch);
                }
              } else {
                editor.updatePartAdjustment(selectedPartKey, {
                  ...selectedPartAdj,
                  dx: nextDx,
                  dy: nextDy,
                  scale: nextScale,
                });
              }
            };
            const step = e.shiftKey ? 10 : 2;
            if (e.key === 'ArrowUp') {
              e.preventDefault();
              applySelectedOrGroupAdjustment(selectedPartAdj.dx, selectedPartAdj.dy - step, selectedPartAdj.scale);
              return;
            }
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              applySelectedOrGroupAdjustment(selectedPartAdj.dx, selectedPartAdj.dy + step, selectedPartAdj.scale);
              return;
            }
            if (e.key === 'ArrowLeft') {
              e.preventDefault();
              applySelectedOrGroupAdjustment(selectedPartAdj.dx - step, selectedPartAdj.dy, selectedPartAdj.scale);
              return;
            }
            if (e.key === 'ArrowRight') {
              e.preventDefault();
              applySelectedOrGroupAdjustment(selectedPartAdj.dx + step, selectedPartAdj.dy, selectedPartAdj.scale);
              return;
            }
            if (e.key === '+' || e.key === '=') {
              e.preventDefault();
              applySelectedOrGroupAdjustment(
                selectedPartAdj.dx,
                selectedPartAdj.dy,
                Number(Math.min(2.5, selectedPartAdj.scale + 0.05).toFixed(2))
              );
              return;
            }
            if (e.key === '-' || e.key === '_') {
              e.preventDefault();
              applySelectedOrGroupAdjustment(
                selectedPartAdj.dx,
                selectedPartAdj.dy,
                Number(Math.max(0.4, selectedPartAdj.scale - 0.05).toFixed(2))
              );
              return;
            }
            if (e.key === 'Delete') {
              e.preventDefault();
              if (activeTransformParts.length > 1) {
                const batch: Record<string, null> = {};
                for (const p of activeTransformParts) {
                  batch[getPartKey(p)] = null;
                }
                editor.updateMultiplePartAdjustments(batch);
              } else {
                editor.resetPartAdjustments(selectedPartKey);
              }
              return;
            }
          }
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    section,
    isSurgicalOpen,
    imported,
    lockPriceGroup,
    editableParts,
    activeTransformParts,
    selectedPart,
    selectedPartKey,
    selectedPartKeys.length,
    selectedPartAdj,
    batchEditSession,
    batchNameAvailable,
    batchComplementAvailable,
    hasBatchBlockingModal,
    getFocusedBatchField,
    focusBatchField,
    priceWarning,
    confirmState,
    psdConflictState,
    showShortcutsModal,
    showSettingsModal,
    showCustomModal,
    showHistoryModal,
    showSaveHistoryPanel,
    linkedArtworkEdit,
    confirmationModal,
    editor,
    activeFormat,
    openReferencePsdInEditor,
    busy,
    data,
  ]);

  const handleExportOrOpenPsd = async (openPhotoshop = false, opts?: { compatibleV1?: boolean }) => {
    // Cópia compatível v1 (correção 2026-12-11, Ponto 3): mesma
    // exportação, mas o bloco de metadados sai na versão 1 (sem o
    // registro de expansão) para as builds 128/129 abrirem o arquivo COM
    // restauração de geometria. É sempre um ARQUIVO SEPARADO: o comando
    // nunca sobrescreve o PSD v2 original nem o PSD-fonte da loja.
    const compatibleV1 = opts?.compatibleV1 === true;
    const p = validPoster();
    const d = editor.current();
    // Arte nativa (Etapa 2 do Incluir Arte, 2026-12-29): a exportação de
    // PSD de artes nativas não é implementada nesta etapa — bloqueio
    // explícito com motivo, antes de qualquer diálogo de destino. O
    // exportador das artes vinculadas não é tocado.
    if (isNativeDocument(d)) {
      setMessage(NATIVE_PSD_EXPORT_REASON);
      return;
    }
    const artwork = d.layout.template === 'imported-psd' ? d.layout.artwork : undefined;
    const originalStorePsdPath =
      artwork?.source?.sourcePath && !isOfficialStarterPsdName(artwork.source.sourcePath)
        ? artwork.source.sourcePath
        : null;
    const linkedPsdName = extractLinkedPsdFileName({
      sourceFileName: artwork?.source?.fileName,
      sourcePath: artwork?.source?.sourcePath,
    });
    const baseSuggestedName = resolveExactPsdExportFileName({
      sourceFileName: artwork?.source?.fileName,
      sourcePath: artwork?.source?.sourcePath,
      fallbackDescription: p.name,
    });
    const suggestedName = compatibleV1
      ? baseSuggestedName.replace(/\.psd$/i, '') + ' (compatível v1).psd'
      : baseSuggestedName;

    let chosenPath: string | null = null;
    let downloadName = suggestedName;
    let allowSamePath = false;

    if (editor.path && !openPhotoshop && !compatibleV1) {
      chosenPath = replacePathFileName(editor.path, suggestedName);
    }

    if (isTauri() && !chosenPath) {
      chosenPath = await chooseSave(suggestedName);
      if (!chosenPath) return;
      if (!chosenPath.toLowerCase().endsWith('.psd')) {
        chosenPath = chosenPath.replace(/\.[^.]+$/, '') + '.psd';
      }
    }

    // Cópia compatível: NUNCA sobrescreve o PSD v2 aberto nem o
    // PSD-fonte da loja — se o destino escolhido for um deles, o comando
    // aborta (o operador escolhe outro nome/pasta).
    if (compatibleV1 && chosenPath) {
      const hitsCurrentPsd =
        editor.path && editor.path.toLowerCase().endsWith('.psd') && isSamePsdPath(chosenPath, editor.path);
      const hitsSourcePsd = originalStorePsdPath && isSamePsdPath(chosenPath, originalStorePsdPath);
      if (hitsCurrentPsd || hitsSourcePsd) {
        setMessage(
          'Cópia compatível cancelada: o destino é o próprio PSD original, que nunca é sobrescrito por este comando. Escolha outro nome ou pasta.'
        );
        return;
      }
    }

    // Se o destino apontar para o mesmo arquivo PSD original da loja, pergunta ao operador se deseja substituir ou trocar o nome
    if (!compatibleV1 && chosenPath && originalStorePsdPath && isSamePsdPath(chosenPath, originalStorePsdPath)) {
      const resolution = await requestPsdConflict({
        currentFileName: chosenPath.split(/[\\/]/).pop() || suggestedName,
        destinationPath: chosenPath,
        isSameAsSource: true,
      });
      if (resolution.action === 'cancel') return;
      if (resolution.action === 'replace') {
        allowSamePath = true;
      } else if (resolution.action === 'rename') {
        chosenPath = replacePathFileName(chosenPath, resolution.newFileName);
        downloadName = resolution.newFileName;
        allowSamePath = false;
      }
    } else if (
      !compatibleV1 &&
      !isTauri() &&
      linkedPsdName &&
      downloadName.toLowerCase() === linkedPsdName.toLowerCase()
    ) {
      const resolution = await requestPsdConflict({
        currentFileName: downloadName,
        destinationPath: originalStorePsdPath || downloadName,
        isSameAsSource: true,
      });
      if (resolution.action === 'cancel') return;
      if (resolution.action === 'replace') {
        allowSamePath = true;
      } else if (resolution.action === 'rename') {
        downloadName = resolution.newFileName;
        allowSamePath = false;
      }
    }

    const wholeVal = formatCentsBr(d.product.priceCents).split(',')[0];
    const fractionVal = formatCentsBr(d.product.priceCents).split(',')[1];
    // Regra de formato (2026-12-17): no A6 a faixa de caixa não sai nem no
    // PSD exportado; os dados de caixa do documento são preservados.
    const boxProduct = productWithEffectiveBoxPrice(d.product, d.layout.paper);
    const effectiveBoxCents = resolveEffectiveBoxPriceCents(boxProduct);
    const boxWholeVal = effectiveBoxCents !== undefined
      ? formatCentsBr(effectiveBoxCents).split(',')[0]
      : undefined;
    const boxFractionVal = effectiveBoxCents !== undefined
      ? formatCentsBr(effectiveBoxCents).split(',')[1]
      : undefined;

    let sourcePath = d.layout.template === 'imported-psd' ? d.layout.artwork.source.sourcePath : undefined;
    let sourceBuffer: ArrayBuffer | undefined;
    const isCaixaMode = Boolean(boxProduct.hasBoxPrice);
    const hasExistingCaixaLayers = d.layout.template === 'imported-psd' &&
      d.layout.artwork.layers.some(l => /caixa\s*com/i.test(l.name || l.text || ''));
    const hasExistingVencimentoLayers = d.layout.template === 'imported-psd' && (
      d.layout.artwork.priceParts.some(p => p.role === 'validity') ||
      d.layout.artwork.layers.some(l => l.visible && /vencimento|pr[oó]ximo\s+ao\s+vencimento|n[aã]o\s+efetuamos\s+a\s+troca/i.test(l.text ?? l.name))
    );

    // Scantech com caixa (integração 2026-12-22): a fonte continua sendo
    // a arte Scantech — a faixa é INJETADA nela pelo exportDerivedPsdDirect
    // (geometria G2), nunca trocada pelo template de caixa. Destaque idem.
    if (isCaixaMode && !hasExistingCaixaLayers && editor.posterModel !== 'destaque' && editor.posterModel !== 'scantech') {
      sourceBuffer = await fetchTemplateBuffer('caixa');
      sourcePath = undefined;
    } else if (editor.posterModel === 'vencimento' && !hasExistingVencimentoLayers) {
      sourceBuffer = await fetchTemplateBuffer('vencimento');
      sourcePath = undefined;
    } else if (!sourcePath || sourcePath.startsWith('/templates/')) {
      sourceBuffer = await fetchTemplateBuffer(editor.posterModel);
      sourcePath = undefined;
    }

    const wholePart = artwork?.priceParts?.find(part => part.role === 'whole');
    const fractionPart = artwork?.priceParts?.find(part => part.role === 'fraction');
    const catPart = artwork?.templateParts?.find(part => part.role === 'category');
    const titlePart = artwork?.templateParts?.find(part => part.role === 'title');
    const compPart = artwork?.templateParts?.find(part => part.role === 'complement');
    const packPart = artwork?.templateParts?.find(part => part.role === 'packaging');
    const valPart = artwork?.priceParts?.find(part => part.role === 'validity');

    const expResult = await exportDerivedPsdDirect({
      sourcePsdPath: sourcePath || undefined,
      sourcePsdBuffer: sourceBuffer,
      outputPsdPath: chosenPath || downloadName,
      allowSamePath,
      category: d.product.category,
      title: d.product.name,
      complement: d.product.complement,
      packaging: d.product.unit,
      whole: wholeVal,
      fraction: fractionVal,
      validityText: d.product.validityText,
      hasBoxPrice: Boolean(boxProduct.hasBoxPrice),
      boxQuantity: Number(d.product.boxQuantity) || 12,
      boxUnitLabel: d.product.boxUnitLabel || 'UND.',
      boxWhole: boxWholeVal,
      boxFraction: boxFractionVal,
      boxPackageType: d.product.boxPackageType,
      boxPackageLabel: d.product.boxPackageLabel,
      unitBadgeMode: d.product.unitBadgeMode,
      productImage: d.product.productImage,
      posterModel: editor.posterModel,
      forcePriceExpansion: Boolean(d.product.priceExpansion),
      ...(compatibleV1 ? { metadataVersion: 1 as const } : {}),
      layerAdjustments: extractLayerAdjustmentsForExport(
        artwork,
        isBoxPriceSuppressedForDocument(d.product, d.layout.paper)
      ),
      artworkBounds: extractArtworkPartBounds(artwork),
      artworkTransforms: extractArtworkPartTransforms(artwork),
      artworkOriginalTexts: extractArtworkOriginalTexts(artwork),
      roles: {
        wholeLayerId: wholePart?.layerId,
        fractionLayerId: fractionPart?.layerId,
        decimalLayerId: artwork?.priceParts?.find(part => part.role === 'decimal')?.layerId,
        fractionRuleLayerId: artwork?.priceParts?.find(part => part.role === 'fractionRule')?.layerId,
        categoryLayerId: catPart?.layerId,
        titleLayerId: titlePart?.layerId,
        complementLayerId: compPart?.layerId,
        packagingLayerId: packPart?.layerId,
        validityLayerId: valPart?.layerId,
        boxDividerLayerId: artwork?.boxParts?.find(part => part.role === 'boxDivider' && !isVirtualBoxLayerId(part.layerId))?.layerId,
        boxLabelLayerId: artwork?.boxParts?.find(part => part.role === 'boxLabel' && !isVirtualBoxLayerId(part.layerId))?.layerId,
        boxQtyLayerId: artwork?.boxParts?.find(part => part.role === 'boxQuantity' && !isVirtualBoxLayerId(part.layerId))?.layerId,
        boxWholeLayerId: artwork?.boxParts?.find(part => part.role === 'boxWhole' && !isVirtualBoxLayerId(part.layerId))?.layerId,
        boxFractionLayerId: artwork?.boxParts?.find(part => part.role === 'boxFraction' && !isVirtualBoxLayerId(part.layerId))?.layerId,
        boxFractionRuleLayerId: artwork?.boxParts?.find(part => part.role === 'boxFractionRule' && !isVirtualBoxLayerId(part.layerId))?.layerId,
        boxDecimalLayerId: artwork?.boxParts?.find(part => part.role === 'boxDecimal' && !isVirtualBoxLayerId(part.layerId))?.layerId,
      },
    });

    if (expResult.ok) {
      const finalPsdPath = chosenPath || downloadName;
      if (!isTauri() && expResult.bytes) {
        const blob = new Blob([expResult.bytes], { type: 'image/vnd.adobe.photoshop' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = downloadName;
        a.click();
        URL.revokeObjectURL(url);
      }
      if (compatibleV1) {
        setMessage(
          `Cópia compatível (v1) exportada: ${finalPsdPath} — abre com restauração nas builds 128/129; o PSD original não foi alterado.`
        );
      } else if (openPhotoshop && isTauri()) {
        try {
          await openInPhotoshop(finalPsdPath);
          setMessage(`PSD gerado e aberto no Photoshop: ${finalPsdPath}`);
        } catch (e) {
          setMessage(`PSD gerado: ${finalPsdPath} (não foi possível abrir no Photoshop automaticamente).`);
        }
      } else {
        setMessage(`PSD editável exportado com sucesso: ${finalPsdPath}`);
      }
    } else {
      throw new Error(expResult.error || 'Falha ao exportar PSD editável.');
    }
  };

  // Conversão de formato (2026-12-12, plano D1–D7): ação explícita que
  // gera uma CÓPIA do PSD no formato-alvo e a abre no editor. Diferente
  // da troca de formato do menu (que só muda o rótulo do papel), esta é
  // a única ação que reescala a arte de verdade. O original nunca muda.
  const handleConvertFormat = async (target: PosterFormatConfig) => {
    const res = await editor.convertFormat(target);
    setShowConvertModal(false);
    if (res.status === 'noop') {
      setMessage('A arte já está neste formato; nenhum arquivo foi gerado.');
    } else if (res.status === 'cancelled') {
      setMessage('Conversão cancelada: a cópia existente foi preservada.');
    } else {
      const pp = res.printPrep;
      let printNote = '';
      if (pp && pp.mode === 'realSize' && pp.positionWritten) {
        printNote = ` Impressão preparada em tamanho real: escala gravada em 100%, sem ajuste à mídia, no topo e centrada na horizontal (Esquerda ≈ ${((pp.leftMm ?? 0) / 10).toFixed(2).replace('.', ',')} cm numa folha de ${(pp.mediaWidthMm ?? 0).toFixed(0)} mm). A conferência final (abrir no CS6 a 100%, sem corte) é na homologação.`;
      } else if (pp && pp.mode === 'realSize' && pp.positionFallback) {
        printNote = ` ${pp.manualSteps ?? ''}`;
      }
      const warningsNote =
        pp && pp.warnings.length > 0 ? ` Atenção: ${pp.warnings.join(' ')}` : '';
      setMessage(
        `Cópia convertida gerada e aberta: ${res.outputPath} — canvas ${res.plan.targetCanvas.width}×${res.plan.targetCanvas.height}px, fator uniforme ${res.plan.factor.toFixed(4)}. O PSD original não foi alterado.${printNote}${warningsNote}`
      );
    }
  };

  // Preparação do Expositor 2×2 pelo driver Epson (2026-12-15, D1–D8):
  // gera a cópia A3 exata no PPI escolhido, com as edições atuais, e
  // MANTÉM o documento original aberto (exportação terminal). O sucesso
  // fica no próprio modal, com o desfecho da impressão gravada e o
  // checklist do que continua sendo conferência no CS6/driver.
  const handlePrepareExpositorDriver = async () => {
    const res = await editor.prepareExpositorDriverCopy(expositorPpi);
    if (res.status === 'noop') {
      setShowExpositorModal(false);
      setMessage('A arte já é uma cópia preparada para o Expositor 2×2 neste PPI; nenhum arquivo foi gerado.');
      return;
    }
    if (res.status === 'cancelled') {
      setShowExpositorModal(false);
      setMessage('Preparação do Expositor cancelada: a cópia existente foi preservada.');
      return;
    }
    const pp = res.printPrep;
    let printNote: string;
    let showChecklist = false;
    if (pp && pp.positionWritten) {
      printNote = `Impressão gravada em tamanho real: escala 100%, sem ajuste à mídia, Topo = 0 e Esquerda ≈ ${((pp.leftMm ?? 0) / 10).toFixed(2).replace('.', ',')} cm na folha A3 gravada.`;
    } else {
      showChecklist = true;
      printNote = pp?.manualSteps
        ? pp.manualSteps
        : 'A posição de impressão não foi gravada (os blocos de impressão estão ausentes no arquivo de origem) — confira no CS6 pelo checklist.';
    }
    if (pp?.paperSizeWritten) {
      printNote += ' O tamanho do papel (A3) também foi gravado no arquivo.';
    } else if (pp?.paperSizeManualStep) {
      printNote += ` ${pp.paperSizeManualStep}`;
      showChecklist = true;
    }
    const warningsNote = pp && pp.warnings.length > 0 ? ` Atenção: ${pp.warnings.join(' ')}` : '';
    setExpositorResult({
      outputPath: res.outputPath,
      canvasLabel: `${res.plan.targetCanvas.width}×${res.plan.targetCanvas.height}px`,
      targetPpi: res.plan.targetPpi,
      effectiveDriverPpi: res.plan.effectiveDriverPpi,
      printNote: `${printNote}${warningsNote}`,
      showChecklist,
    });
    setMessage(
      `Cópia do Expositor 2×2 gerada: ${res.outputPath} — A3 exato ${res.plan.targetCanvas.width}×${res.plan.targetCanvas.height}px a ${res.plan.targetPpi} PPI (${res.plan.effectiveDriverPpi} DPI efetivos no expositor montado). O documento original continua aberto e não foi alterado.`
    );
  };

  // Piloto "A6 no topo da folha A4" (2026-12-12, plano aprovado):
  // exporta a montagem do módulo isolado features/montagem como um PSD
  // A4 NOVO (<nome>-montagem-a4.psd), via diálogo de salvar. O PSD
  // original nunca é alterado; a geometria vem inteira do
  // MountingState exibido na prévia (identidade prévia × exportação).
  const handleExportMontagem = async (
    montageState: MountingState,
    area: PrintableArea
  ): Promise<MontagemExportResult> => {
    const d = editor.current();
    const artwork = d.layout.template === 'imported-psd' ? d.layout.artwork : undefined;
    const sourcePath = artwork?.source?.sourcePath ?? null;
    if (!artwork || !sourcePath) {
      return {
        ok: false,
        error: 'A montagem precisa do PSD-fonte do cartaz importado (cartazes clássicos ficam fora do piloto).',
        outputPsdPath: '',
        printableAreaValidated: area.validated,
      };
    }
    const suggestedName = buildMontagemFileName(artwork.source.fileName);
    let chosenPath: string | null = null;
    if (isTauri()) {
      chosenPath = await chooseSave(suggestedName);
      if (!chosenPath) {
        return {
          ok: false,
          error: 'Exportação da montagem cancelada.',
          outputPsdPath: '',
          printableAreaValidated: area.validated,
        };
      }
      if (!chosenPath.toLowerCase().endsWith('.psd')) {
        chosenPath = chosenPath.replace(/\.[^.]+$/, '') + '.psd';
      }
      if (isSamePsdPath(chosenPath, sourcePath)) {
        return {
          ok: false,
          error:
            'Exportação cancelada: o destino é o próprio PSD original, que a montagem nunca sobrescreve. Escolha outro nome ou pasta.',
          outputPsdPath: chosenPath,
          printableAreaValidated: area.validated,
        };
      }
    } else {
      chosenPath = replacePathFileName(editor.path ?? sourcePath, suggestedName);
      if (isSamePsdPath(chosenPath, sourcePath)) {
        chosenPath = replacePathFileName(
          chosenPath,
          suggestedName.replace(/\.psd$/i, ' (2).psd')
        );
      }
    }
    let res = await exportMontagemPsd({
      sourcePsdPath: sourcePath,
      outputPsdPath: chosenPath,
      state: montageState,
      printableArea: area,
    });
    if (!res.ok && classifySourceReadFailure(res.error)) {
      // Recuperação de leitura (correção 2026-12-14): a fonte registrada
      // não pôde ser lida (movida/renomeada ou sem autorização). Informa
      // o caminho, oferece a localização pelo diálogo nativo, reconecta o
      // documento e repete a exportação UMA vez. Cancelar aborta sem
      // gravar nada.
      const aborted: MontagemExportResult = {
        ok: false,
        error: sourceRelinkAbortedMessage('Exportação da montagem'),
        outputPsdPath: chosenPath,
        printableAreaValidated: area.validated,
      };
      const confirmed = await confirmAction(buildSourceRelinkDialogRequest(sourcePath));
      if (!confirmed) return aborted;
      const picked = await selectPsd();
      if (!picked) return aborted;
      editor.relinkSourcePath(picked.path, picked.name);
      res = await exportMontagemPsd({
        sourcePsdPath: picked.path,
        outputPsdPath: chosenPath,
        state: montageState,
        printableArea: area,
      });
    }
    if (res.ok) {
      if (!isTauri() && res.bytes) {
        const blob = new Blob([res.bytes], { type: 'image/vnd.adobe.photoshop' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = suggestedName;
        a.click();
        URL.revokeObjectURL(url);
      }
      setMessage(
        `Montagem em folha A4 exportada: ${res.outputPsdPath} — imprima a 100%, sem "Ajustar à mídia". O PSD original não foi alterado.` +
          (res.areaWarning ? ` Atenção: exportação de teste — ${res.areaWarning}.` : '')
      );
    }
    return res;
  };

  // Folha de calibração do piloto de montagem: PSD novo com réguas e
  // referências internas mensuráveis, para o operador medir as margens
  // reais da impressora com a régua e salvá-las na prévia de montagem.
  const handleExportCalibrationSheet = async (): Promise<{ ok: boolean; message: string }> => {
    const d = editor.current();
    const artwork = d.layout.template === 'imported-psd' ? d.layout.artwork : undefined;
    const ppi = artwork?.canvas.resolutionPpi ?? 300;
    const sourcePath = artwork?.source?.sourcePath ?? undefined;
    const fileName = buildCalibrationSheetFileName();
    let outputPath: string | null = null;
    if (isTauri()) {
      outputPath = await chooseSave(fileName);
      if (!outputPath) return { ok: false, message: 'Exportação da folha de calibração cancelada.' };
      if (!outputPath.toLowerCase().endsWith('.psd')) {
        outputPath = outputPath.replace(/\.[^.]+$/, '') + '.psd';
      }
      if (sourcePath && isSamePsdPath(outputPath, sourcePath)) {
        return {
          ok: false,
          message: 'Exportação cancelada: o destino é o próprio PSD original, que nunca é sobrescrito.',
        };
      }
    } else {
      outputPath = replacePathFileName(editor.path ?? sourcePath ?? fileName, fileName);
    }
    const res = await exportCalibrationSheetPsd({
      sourcePsdPath: sourcePath,
      outputPsdPath: outputPath,
      ppi,
    });
    if (!res.ok) {
      return { ok: false, message: res.error ?? 'Falha ao exportar a folha de calibração.' };
    }
    if (!isTauri() && res.bytes) {
      const blob = new Blob([res.bytes], { type: 'image/vnd.adobe.photoshop' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.click();
      URL.revokeObjectURL(url);
    }
    let message =
      `Folha de calibração exportada: ${res.outputPsdPath}. Imprima a 100%, sem "Ajustar à mídia", ` +
      'meça com a régua onde a tinta começa em cada lado (ou a distância da moldura interna à borda) e salve as margens na prévia de montagem.';
    if (res.printPrep?.positionFallback && res.printPrep.manualSteps) {
      message += ` ${res.printPrep.manualSteps}`;
    }
    setMessage(message);
    return { ok: true, message };
  };

  const handleRestoreConvertedFormat = async () => {
    const res = await editor.restoreConvertedFormat();
    if (res.status === 'cancelled') {
      setMessage('Restauração cancelada: o arquivo restaurado existente foi preservado.');
    } else {
      setMessage(
        `Formato original restaurado em: ${res.outputPath} — geometria e textos voltaram do registro de conversão; o original e a cópia convertida não foram alterados.`
      );
    }
  };

  const handleOpenProductQueueItem = async (entry: ProductQueueHistoryEntry) => {
    setShowHistoryModal(false);
    setShowSaveHistoryPanel(false);
    await run(async () => {
      let opened = false;
      if (entry.sourcePath) {
        const demoMatch = !isTauri()
          ? data?.entries.find(e => !e.folder && e.path === entry.sourcePath && e.content)
          : undefined;
        try {
          const preloaded = demoMatch?.content ? deserialize(demoMatch.content) : null;
          if (isTauri() || preloaded) {
            const res = await editor.open(entry.sourcePath, false, preloaded);
            opened = Boolean(res);
          }
        } catch {
          opened = false;
        }
      }
      if (!opened && entry.snapshotJson) {
        const snap = deserialize(entry.snapshotJson);
        opened = await editor.openSnapshot(snap, entry.sourcePath ?? null);
      }
      if (opened) {
        setBatchEditSession(null);
        setSelectedPartKey(null);
        setSection('editor');
        setMessage(`Cartaz "${entry.productName}" reaberto a partir da Fila de Produtos.`);
      } else {
        setError(`Não foi possível reabrir "${entry.productName}". O arquivo original pode ter sido movido.`);
      }
    });
  };

  const handleAddProductQueueItemToConductor = (entry: ProductQueueHistoryEntry) => {
    let targetDoc: Cartaz | null = null;
    if (entry.snapshotJson) {
      try {
        targetDoc = deserialize(entry.snapshotJson);
      } catch {
        targetDoc = null;
      }
    }
    if (!targetDoc && entry.sourcePath) {
      const matched = data?.entries.find(e => !e.folder && e.path === entry.sourcePath && e.content);
      if (matched?.content) {
        try {
          targetDoc = deserialize(matched.content);
        } catch {
          targetDoc = null;
        }
      }
    }
    if (!targetDoc) {
      setError(`Não foi possível enviar "${entry.productName}" ao Condutor (dados indisponíveis).`);
      return;
    }
    const targetPath = entry.sourcePath || `fila://${entry.id}`;
    setConductorQueue(prev => {
      if (findDuplicateInQueue(prev, targetPath)) return prev;
      return [...prev, createQueueItemFromCartaz(targetDoc!, targetPath, entry.sourcePath ? 'library' : 'editor')];
    });
    setMessage(`Cartaz "${entry.productName}" enviado ao Condutor de Impressão.`);
  };
  const isHomeOrReview = section === 'home' || section === 'incluir-arte';
  const handleHomeAction = (action: HomeActionId) => {
    if (busy) return;
    setShowFormatMenu(false);
    if (action === 'importar-psd') {
      setSection('library');
      if (!data) run(refresh);
      setPsdImportTrigger(t => t + 1);
      return;
    }
    if (action === 'library' || action === 'offers' || action === 'conductor') {
      setSection(action);
      if (!data) run(refresh);
      return;
    }
    // A tela do Incluir Arte usa o índice da biblioteca (grade de
    // referências): garante o snapshot carregado ao entrar, como nas
    // demais seções que leem a biblioteca.
    if (action === 'incluir-arte' && !data) run(refresh);
    setSection(action);
  };

  return <div className="app">
    <header className="sk-header">
      <button
        type="button"
        className="brand sk-brand-home-btn"
        onClick={() => {
          setShowFormatMenu(false);
          setSection('home');
        }}
        title="Voltar à Tela Inicial do Skalee Cartaz"
      >
        <img className="brand-logo" src="/logo.png" alt="Logo oficial Skalee" />
        <div>
          <strong>Skalee Cartaz</strong>
          <small>Automação de Cartazes Promocionais</small>
        </div>
      </button>

      <div className="sk-header-tools">
        {!isHomeOrReview && (
          <>
            {/* Seletor Visual de Formatos de Cartaz */}
            <div className="sk-format-selector-wrap" ref={formatMenuRef}>
              <button
                type="button"
                className="sk-format-btn"
                onClick={() => setShowFormatMenu(prev => !prev)}
                aria-expanded={showFormatMenu}
                aria-haspopup="listbox"
                title="Formato atual do papel para os cartazes"
              >
                <span>Formato: <strong className="sk-tabular">{getFormatLabel(activeFormat)}</strong></span>
                {printerSheetA4 && (activeFormat.paper === 'A5' || activeFormat.paper === 'A6') && (
                  <span
                    className="sk-format-sheet-tag"
                    title="Folha física da impressora travada em A4 com arte centralizada no topo"
                  >
                    · Folha A4 Topo
                  </span>
                )}
                <span className="sk-format-caret" aria-hidden="true">▾</span>
              </button>

              {showFormatMenu && (
                <div className="sk-format-dropdown" role="listbox" aria-label="Formatos oficiais do Skalee Cartaz">
                  <div className="sk-format-dropdown-heading">Formatos Oficiais</div>

                  <button
                    type="button"
                    className={`sk-format-option ${activeFormat.paper === 'A6' ? 'active' : ''}`}
                    onClick={() => handleSelectFormat('A6', 'portrait')}
                    role="option"
                    aria-selected={activeFormat.paper === 'A6'}
                  >
                    <span className="sk-tabular">A6 Vertical (105 × 148 mm)</span>
                    {activeFormat.paper === 'A6' && <span className="sk-format-active-label">Ativo</span>}
                  </button>

                  <button
                    type="button"
                    className={`sk-format-option ${activeFormat.paper === 'A5' ? 'active' : ''}`}
                    onClick={() => handleSelectFormat('A5', 'portrait')}
                    role="option"
                    aria-selected={activeFormat.paper === 'A5'}
                  >
                    <span className="sk-tabular">A5 Vertical (148 × 210 mm)</span>
                    {activeFormat.paper === 'A5' && <span className="sk-format-active-label">Ativo</span>}
                  </button>

                  <button
                    type="button"
                    className={`sk-format-option ${activeFormat.paper === 'A4' ? 'active' : ''}`}
                    onClick={() => handleSelectFormat('A4', 'portrait')}
                    role="option"
                    aria-selected={activeFormat.paper === 'A4'}
                  >
                    <span className="sk-tabular">A4 Vertical (210 × 297 mm)</span>
                    {activeFormat.paper === 'A4' && <span className="sk-format-active-label">Ativo</span>}
                  </button>

                  <button
                    type="button"
                    className={`sk-format-option ${activeFormat.paper === 'A3' ? 'active' : ''}`}
                    onClick={() => handleSelectFormat('A3', 'portrait')}
                    role="option"
                    aria-selected={activeFormat.paper === 'A3'}
                  >
                    <span className="sk-tabular">A3 Vertical (297 × 420 mm)</span>
                    {activeFormat.paper === 'A3' && <span className="sk-format-active-label">Ativo</span>}
                  </button>

                  <button
                    type="button"
                    className={`sk-format-option ${activeFormat.paper === 'expositor-a3-2x2' ? 'active' : ''}`}
                    onClick={() => handleSelectFormat('expositor-a3-2x2', 'portrait')}
                    role="option"
                    aria-selected={activeFormat.paper === 'expositor-a3-2x2'}
                    title="Uma arte distribuída em 4 folhas A3 verticais (2 colunas × 2 linhas)"
                  >
                    <div>
                      <div className="sk-tabular">Expositor A3 2×2 (594 × 840 mm)</div>
                      <div className="sk-format-option-sub">4 folhas A3 em 2 colunas × 2 linhas</div>
                    </div>
                    {activeFormat.paper === 'expositor-a3-2x2' && <span className="sk-format-active-label">Ativo</span>}
                  </button>

                  {imported && (
                    <button
                      type="button"
                      className="sk-format-option"
                      onClick={() => {
                        setShowFormatMenu(false);
                        setShowConvertModal(true);
                      }}
                      title="A troca acima muda só o rótulo do papel (prévia e folha). Para gerar o PSD neste tamanho, com a arte reescalada, use a conversão de formato."
                    >
                      <div>
                        <div>Converter formato do PSD…</div>
                        <div className="sk-format-option-sub">Gera uma cópia com a arte reescalada para o novo tamanho</div>
                      </div>
                    </button>
                  )}

                  {imported && (
                    <button
                      type="button"
                      className="sk-format-option"
                      onClick={() => {
                        setShowFormatMenu(false);
                        openExpositorModal();
                      }}
                      title="Gera uma cópia A3 exata (297 × 420 mm) em alta resolução para abrir no Photoshop e imprimir na Epson com o modo 2x2 Pôster do driver, que monta o expositor de 594 × 840 mm."
                    >
                      <div>
                        <div>Preparar cópia para Expositor 2×2 (driver Epson)…</div>
                        <div className="sk-format-option-sub">Cópia A3 exata a 300/450/600 PPI para o 2x2 Pôster do driver</div>
                      </div>
                    </button>
                  )}

                  <div className="sk-format-dropdown-heading" style={{ marginTop: 8 }}>Segurança da Impressora</div>
                  <label className={`sk-format-sheet-card ${printerSheetA4 ? 'is-checked' : ''}`}>
                    <input
                      type="checkbox"
                      checked={printerSheetA4}
                      disabled={operationalSecurity.restriction.lockPrintSettings}
                      onChange={e => {
                        if (operationalSecurity.restriction.lockPrintSettings) return;
                        const val = e.target.checked;
                        setPrinterSheetA4(val);
                        if (typeof window !== 'undefined') {
                          localStorage.setItem('skalee_printer_sheet_a4', String(val));
                        }
                      }}
                    />
                    <div className="sk-format-sheet-copy">
                      <strong>Folha física sempre A4 (Topo Central)</strong>
                      <span>Trava a saída física em A4. Cartazes A5 e A6 saem no topo central sem desconfigurar a impressora.</span>
                    </div>
                  </label>

                  {operationalSecurity.visibility.showAdvancedPrintMargins && (
                    <PrintMarginsControls
                      margins={printMarginsMm}
                      onChange={handlePrintMarginChange}
                      onReset={handleResetPrintMargins}
                      compact
                    />
                  )}

                  <div className="sk-format-dropdown-heading" style={{ marginTop: 6 }}>Opção Adicional</div>

                  <button
                    type="button"
                    className={`sk-format-option ${activeFormat.paper === 'custom' ? 'active' : ''}`}
                    onClick={() => {
                      setShowFormatMenu(false);
                      setShowCustomModal(true);
                    }}
                    role="option"
                    aria-selected={activeFormat.paper === 'custom'}
                  >
                    <span>Personalizado (largura × altura mm)…</span>
                    {activeFormat.paper === 'custom' && <span className="sk-format-active-label">Ativo</span>}
                  </button>
                </div>
              )}
            </div>

            {/* Botão de Atalhos do Operador */}
            <button
              type="button"
              className="editor-btn subtle"
              onClick={() => setShowShortcutsModal(true)}
              title="Ver atalhos rápidos de teclado (?)"
            >
              Atalhos (?)
            </button>

            {/* Botão de Histórico de Impressão */}
            <button
              type="button"
              className="editor-btn subtle"
              onClick={() => setShowHistoryModal(true)}
              title="Consultar histórico local e persistente de impressões"
            >
              Histórico
            </button>
          </>
        )}

        {/* Alternador de Modo Escuro / Claro */}
        <button
          type="button"
          className="sk-theme-btn"
          onClick={() => setTheme(prev => (prev === 'dark' ? 'light' : 'dark'))}
          title={theme === 'dark' ? 'Alternar para Modo Claro' : 'Alternar para Modo Escuro'}
          aria-label={theme === 'dark' ? 'Alternar para Modo Claro' : 'Alternar para Modo Escuro'}
        >
          <span>{theme === 'dark' ? 'Modo Claro' : 'Modo Escuro'}</span>
        </button>

        {/* Botão de Configurações (Engrenagem) */}
        <button
          type="button"
          className="sk-gear-btn"
          onClick={() => setShowSettingsModal(true)}
          title="Abrir Configurações"
          aria-label="Abrir Configurações"
        >
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
          </svg>
        </button>
      </div>
    </header>

    {section === 'home' ? (
      <HomeDashboard
        appVersion={packageJson.version}
        showShortcutsOnTiles={operationalSecurity.visibility.showShortcutsOnTiles}
        showPriceImportShortcut={operationalSecurity.visibility.showPriceImportShortcut}
        conductorCount={conductorQueue.length}
        onSelectAction={handleHomeAction}
      />
    ) : section === 'incluir-arte' ? (
      <IncluirArteFlow
        indexed={libraryIndexed}
        libraryReady={data !== null}
        onBackHome={() => setSection('home')}
        onCreateArt={handleCreateInclusion}
      />
    ) : (
    <div
      className={`sk-body-layout ${sidebarCollapsed ? 'sidebar-collapsed' : 'sidebar-expanded'}`}
      data-sidebar-collapsed={sidebarCollapsed ? 'true' : 'false'}
    >
      {/* Barra de Navegação Lateral Fixa (position: fixed, height: 100vh, z-index elevado) */}
      <aside
        className={`sk-sidebar ${sidebarCollapsed ? 'collapsed' : 'expanded'}`}
        aria-label="Menu Lateral"
        aria-expanded={!sidebarCollapsed}
      >
        <div className="sk-sidebar-header">
          <span className="sk-sidebar-title" aria-hidden={sidebarCollapsed}>NAVEGAÇÃO</span>
          <button
            type="button"
            className="sk-sidebar-toggle"
            onClick={toggleSidebar}
            title={sidebarCollapsed ? 'Expandir menu lateral' : 'Recolher menu lateral'}
            aria-label={sidebarCollapsed ? 'Expandir menu lateral' : 'Recolher menu lateral'}
            aria-expanded={!sidebarCollapsed}
          >
            <svg viewBox="0 0 20 20" fill="currentColor" width="16" height="16">
              <path fillRule="evenodd" d="M3 5a1 1 0 011-1h12a1 1 0 110 2H4a1 1 0 01-1-1zM3 10a1 1 0 011-1h12a1 1 0 110 2H4a1 1 0 01-1-1zM3 15a1 1 0 011-1h6a1 1 0 110 2H4a1 1 0 01-1-1z" clipRule="evenodd" />
            </svg>
          </button>
        </div>

        <nav className="sk-sidebar-nav" aria-label="Navegação lateral">
          <button
            type="button"
            className="sk-sidebar-item"
            disabled={busy}
            onClick={() => setSection('home')}
            title="Voltar à Tela Inicial"
          >
            <div className="sk-sidebar-icon">
              <svg viewBox="0 0 20 20" fill="currentColor" width="18" height="18">
                <path d="M10.707 2.293a1 1 0 00-1.414 0l-7 7a1 1 0 001.414 1.414L4 10.414V17a1 1 0 001 1h2a1 1 0 001-1v-2a1 1 0 011-1h2a1 1 0 011 1v2a1 1 0 001 1h2a1 1 0 001-1v-6.586l.293.293a1 1 0 001.414-1.414l-7-7z" />
              </svg>
            </div>
            <span className="sk-sidebar-label">Início</span>
          </button>

          <button
            type="button"
            className={`sk-sidebar-item ${section === 'editor' ? 'active' : ''}`}
            disabled={busy}
            onClick={() => setSection('editor')}
            title="Editor de Cartazes (F1)"
            aria-keyshortcuts="F1"
          >
            <div className="sk-sidebar-icon">
              <svg viewBox="0 0 20 20" fill="currentColor" width="18" height="18">
                <path d="M13.586 3.586a2 2 0 112.828 2.828l-.793.793-2.828-2.828.793-.793zM11.379 5.793L3 14.172V17h2.828l8.38-8.379-2.83-2.828z" />
              </svg>
            </div>
            <span className="sk-sidebar-label">Editor de Cartazes</span>
            <kbd className="sk-sidebar-kbd">F1</kbd>
          </button>

          <button
            type="button"
            className={`sk-sidebar-item ${section === 'library' ? 'active' : ''}`}
            disabled={busy}
            onClick={() => { setSection('library'); if (!data) run(refresh); }}
            title="Meus Cartazes (F2)"
            aria-keyshortcuts="F2"
          >
            <div className="sk-sidebar-icon">
              <svg viewBox="0 0 20 20" fill="currentColor" width="18" height="18">
                <path d="M2 6a2 2 0 012-2h5l2 2h5a2 2 0 012 2v6a2 2 0 01-2 2H4a2 2 0 01-2-2V6z" />
              </svg>
            </div>
            <span className="sk-sidebar-label">Meus Cartazes</span>
            <kbd className="sk-sidebar-kbd">F2</kbd>
          </button>

          <button
            type="button"
            className={`sk-sidebar-item ${section === 'import' ? 'active' : ''}`}
            disabled={busy}
            onClick={() => setSection('import')}
            title="Importação de Preços (F3)"
            aria-keyshortcuts="F3"
          >
            <div className="sk-sidebar-icon">
              <svg viewBox="0 0 20 20" fill="currentColor" width="18" height="18">
                <path fillRule="evenodd" d="M3 17a1 1 0 011-1h12a1 1 0 110 2H4a1 1 0 01-1-1zm3.293-7.707a1 1 0 011.414 0L9 10.586V3a1 1 0 112 0v7.586l1.293-1.293a1 1 0 111.414 1.414l-3 3a1 1 0 01-1.414 0l-3-3a1 1 0 010-1.414z" clipRule="evenodd" />
              </svg>
            </div>
            <span className="sk-sidebar-label">Importação de Preços</span>
            <kbd className="sk-sidebar-kbd">F3</kbd>
          </button>

          <button
            type="button"
            className={`sk-sidebar-item ${section === 'offers' ? 'active' : ''}`}
            disabled={busy}
            onClick={() => { setSection('offers'); if (!data) run(refresh); }}
            title="Pastas de Ofertas (F4)"
            aria-keyshortcuts="F4"
          >
            <div className="sk-sidebar-icon">
              <svg viewBox="0 0 20 20" fill="currentColor" width="18" height="18">
                <path fillRule="evenodd" d="M17.707 9.293a1 1 0 010 1.414l-7 7a1 1 0 01-1.414 0l-7-7A.997.997 0 012 10V5a3 3 0 013-3h5c.266 0 .52.105.707.293l7 7zM5 6a1 1 0 100-2 1 1 0 000 2z" clipRule="evenodd" />
              </svg>
            </div>
            <span className="sk-sidebar-label">Pastas de Ofertas</span>
            <kbd className="sk-sidebar-kbd">F4</kbd>
          </button>

          <button
            type="button"
            className={`sk-sidebar-item ${section === 'conductor' ? 'active' : ''}`}
            disabled={busy}
            onClick={() => { setSection('conductor'); if (!data) run(refresh); }}
            title="Condutor de Impressão (F6)"
            aria-keyshortcuts="F6"
          >
            <div className="sk-sidebar-icon">
              <svg viewBox="0 0 20 20" fill="currentColor" width="18" height="18">
                <path fillRule="evenodd" d="M5 4v3H4a2 2 0 00-2 2v3a2 2 0 002 2h1v2a2 2 0 002 2h6a2 2 0 002-2v-2h1a2 2 0 002-2V9a2 2 0 00-2-2h-1V4a2 2 0 00-2-2H7a2 2 0 00-2 2zm8 0H7v3h6V4zm0 8H7v4h6v-4z" clipRule="evenodd" />
              </svg>
            </div>
            <span className="sk-sidebar-label">Condutor de Impressão</span>
            {conductorQueue.length > 0 && (
              <span className="sk-sidebar-badge">{conductorQueue.length}</span>
            )}
            <kbd className="sk-sidebar-kbd">F6</kbd>
          </button>
        </nav>
      </aside>

      <div
        ref={mainContentRef}
        className={`sk-main-content sk-marquee-surface ${isWorkspaceMarqueeDragging ? 'is-marquee-dragging' : ''}`}
        role="main"
        onMouseDown={handleWorkspaceMarqueeMouseDown}
      >
        <div className="notifications" aria-live="polite">
          {busy && <p role="status">Aguarde…</p>}
          {message && <p className="success" role="status">{message}</p>}
          {error && <p className="error-text" role="alert">{error}</p>}
        </div>

        <fieldset className="workspace" disabled={busy} aria-busy={busy}>
    {section === 'editor' ? (
      <div className="editor-workspace-wrap">
        {batchEditSession && (
          <div className="sk-batch-bar" role="region" aria-label="Navegação da edição em lote">
            <div className="sk-batch-bar-info">
              <span className="sk-batch-counter sk-tabular">
                Lote {batchEditSession.index + 1} / {batchEditSession.items.length}
              </span>
              <strong>{batchEditSession.items[batchEditSession.index]?.description}</strong>
              {batchEditSession.items[batchEditSession.index]?.f7 && (
                <span className="sk-batch-f7 sk-tabular">
                  F7 {batchEditSession.items[batchEditSession.index].f7}
                </span>
              )}
              <span
                className="sk-batch-kbd-badge"
                title="Durante a edição em lote, use ↑ e ↓ para alternar entre Nome, Complemento e Preço com foco travado nos campos"
              >
                ↑↓ Campos · Foco travado
              </span>
            </div>
            <div className="sk-batch-bar-actions">
              <button
                type="button"
                className="editor-btn subtle"
                disabled={batchEditSession.index === 0}
                onMouseDown={e => e.preventDefault()}
                onClick={() => run(() => navigateBatchEdit(batchEditSession.index - 1, false))}
                title="Voltar ao produto anterior (Alt+←)"
              >
                ← Anterior
              </button>
              <button
                type="button"
                className="editor-btn subtle"
                onMouseDown={e => e.preventDefault()}
                onClick={() => run(() => navigateBatchEdit(batchEditSession.index + 1, false))}
                title="Ir para o próximo sem salvar alterações"
              >
                Pular
              </button>
              <button
                type="button"
                className="editor-btn primary"
                onMouseDown={e => e.preventDefault()}
                onClick={() => run(() => navigateBatchEdit(batchEditSession.index + 1, true))}
                title="Salvar este cartaz e abrir o próximo (Alt+→)"
              >
                {batchEditSession.index + 1 < batchEditSession.items.length
                  ? 'Salvar e Próximo (Alt+→)'
                  : 'Salvar e Concluir'}
              </button>
              <button
                type="button"
                className="editor-btn subtle"
                onClick={() => setBatchEditSession(null)}
                title="Sair do modo de edição em sequência"
              >
                Encerrar
              </button>
            </div>
          </div>
        )}

        {pendingInclusion && (
          <div className="sk-inclusion-banner" role="status">
            <span className="sk-inclusion-banner-text">
              <strong>Nova arte</strong> — F7 {pendingInclusion.f7} · {pendingInclusion.productName}
              <span className="sk-inclusion-banner-file">
                {' '}
                · será salva como {pendingInclusion.destination.split(/[\\/]/).pop()} na Biblioteca
                (arte nativa, sem PSD) — ainda não foi gravada
              </span>
            </span>
            <span className="sk-inclusion-banner-actions">
              <button
                type="button"
                className="editor-btn subtle"
                onClick={() => void cancelPendingInclusion()}
                disabled={inclusionBusy}
              >
                Cancelar inclusão
              </button>
              <button
                type="button"
                className="editor-btn primary"
                onClick={() => void savePendingInclusion()}
                disabled={inclusionBusy}
              >
                {inclusionBusy ? 'Salvando…' : 'Salvar na Biblioteca'}
              </button>
            </span>
          </div>
        )}

        {/* Barra de Ações do Documento (Ciclo de vida enxuto + salvamento assíncrono não bloqueante) */}
        <div className="editor-document-bar">
          <div className="editor-toolbar">
            <button type="button" className="editor-btn subtle" onClick={() => run(async () => { await editor.newOfficial('oferta'); })}>
              + Oferta
            </button>
            <button type="button" className="editor-btn subtle sk-btn-tint-green" onClick={() => run(async () => { await editor.newOfficial('caixa'); })}>
              + Caixa
            </button>
            <button type="button" className="editor-btn subtle sk-btn-tint-amber" onClick={() => run(async () => { await editor.newOfficial('vencimento'); })}>
              + Vencimento
            </button>
            <button
              type="button"
              className="editor-btn subtle sk-btn-tint-gold"
              onClick={() => run(async () => { await editor.newOfficial('destaque'); })}
              title="Criar cartaz em Modo Destaque (papel amarelo liso, fundo branco para economizar tinta e sem auto-save)"
            >
              + Destaque
            </button>
            <button type="button" className="editor-btn subtle" onClick={() => run(async () => { await editor.newOfficial('scantech'); })}>
              + Scantech
            </button>
            <button
              type="button"
              className="editor-btn subtle"
              onClick={() => run(openReferencePsdInEditor)}
              title="Abrir pasta/arquivo PSD de referência para editar (Ctrl+O)"
            >
              Novo de PSD
            </button>
            <span className="sk-toolbar-divider" aria-hidden="true" />
            <button type="button" className="editor-btn subtle" onClick={() => run(() => open())}>
              Abrir
            </button>
            <button
              type="button"
              className="editor-btn primary sk-has-shortcut-tip"
              onClick={() => { void save(false, false); }}
              title="Salvar o cartaz como PSD, sem travar o editor (Ctrl+S). Não cria nem atualiza o .skcartaz."
              data-shortcut-tip="Atalho: Ctrl+S"
            >
              {asyncSaveState.phase === 'saving' ? 'Salvando…' : 'Salvar'}
            </button>
            <button
              type="button"
              className="editor-btn subtle sk-has-shortcut-tip"
              onClick={() => { void save(true, false); }}
              title="Salvar uma cópia do PSD com outro nome (Ctrl+Shift+S)"
              data-shortcut-tip="Atalho: Ctrl+Shift+S"
            >
              Salvar Como
            </button>
            <button
              type="button"
              className="editor-btn subtle"
              onClick={() => { void saveProject(); }}
              title="Salvar somente o documento do projeto (.skcartaz), sem gerar nem atualizar o PSD"
            >
              Salvar projeto
            </button>
            <button
              type="button"
              className="editor-btn subtle"
              onClick={() => run(async () => {
                if (await editor.duplicate()) {
                  setMessage('Cópia criada no editor. Salve com outro nome.');
                }
              })}
            >
              Duplicar
            </button>
            <button
              type="button"
              className={`editor-btn subtle sk-save-history-trigger sk-has-shortcut-tip ${
                showSaveHistoryPanel ? 'is-active' : ''
              }`}
              onClick={() => setShowSaveHistoryPanel(prev => !prev)}
              aria-expanded={showSaveHistoryPanel}
              aria-haspopup="dialog"
              title="Abrir histórico de salvamento deste cartaz para restaurar versões anteriores (Alt+H)"
              data-shortcut-tip="Atalho: Alt+H"
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                <path d="M3 3v5h5" />
                <path d="M12 7v5l4 2" />
              </svg>
              <span>Versões</span>
              {saveVersions.length > 0 && (
                <span className="sk-save-history-trigger-badge sk-tabular">
                  {saveVersions.length}
                </span>
              )}
            </button>
          </div>

          <EditorQuickSearch
            libraryData={data}
            activePath={editor.path}
            onOpenCartaz={targetPath => run(() => open(targetPath))}
            onEnsureLibrary={() => run(refresh)}
            inputRef={quickSearchInputRef}
          />

          <div className="sk-save-status-cluster">
            {isQuickEditMode ? (
              <span
                className="sk-quick-mode-pill"
                title="Nos modos Destaque e Vencimento o auto-save fica pausado para edição e impressão rápida. Clique em Salvar (Ctrl+S) ou Salvar Como para gravar."
              >
                Modo rápido · Salva só ao clicar
              </span>
            ) : (
              <label
                className="sk-autosave-toggle"
                title="Guarda uma cópia de recuperação interna das alterações após uma breve pausa na edição (somente para cartazes já salvos). Não grava arquivos na pasta: o PSD só é gravado ao Salvar e o .skcartaz ao Salvar projeto. A cópia interna fica no histórico (botão Versões)."
              >
                <input
                  type="checkbox"
                  checked={autoSaveEnabled}
                  onChange={e => {
                    const checked = e.target.checked;
                    setAutoSaveEnabled(checked);
                    if (!checked) asyncSaverRef.current?.cancel();
                    if (typeof window !== 'undefined') {
                      try {
                        localStorage.setItem('skalee_autosave_enabled', String(checked));
                      } catch {}
                    }
                  }}
                />
                <span>Auto-salvar</span>
              </label>
            )}

            <div
              className={`sk-doc-status ${
                asyncSaveState.phase === 'saving'
                  ? 'is-saving'
                  : asyncSaveState.phase === 'scheduled'
                  ? 'is-scheduled'
                  : asyncSaveState.phase === 'error'
                  ? 'is-error'
                  : editor.dirty
                  ? 'is-dirty'
                  : 'is-saved'
              }`}
              role="status"
              aria-live="polite"
              title={
                asyncSaveState.phase === 'error'
                  ? asyncSaveState.error ?? 'Erro ao salvar'
                  : asyncSaveState.phase === 'saving' || asyncSaveState.phase === 'scheduled'
                  ? asyncSaveState.stage
                  : editor.path ?? 'Cartaz novo — ainda não salvo'
              }
            >
              {asyncSaveState.phase === 'saving' ? (
                <>
                  <span className="sk-save-spinner" aria-hidden="true" />
                  <span className="sk-tabular">
                    {asyncSaveState.stage || 'Salvando…'} {asyncSaveState.percent}%
                  </span>
                </>
              ) : asyncSaveState.phase === 'scheduled' ? (
                <span>Salvando em instantes…</span>
              ) : asyncSaveState.phase === 'error' ? (
                <>
                  <span>Falha ao salvar</span>
                  <button
                    type="button"
                    className="sk-save-retry-btn"
                    onClick={() => { void save(false, true); }}
                  >
                    Tentar novamente
                  </button>
                </>
              ) : editor.dirty ? (
                <span>Alterações não salvas</span>
              ) : (
                <span className="sk-tabular">
                  {asyncSaveState.lastSavedAt
                    ? `Salvo às ${new Date(asyncSaveState.lastSavedAt).toLocaleTimeString('pt-BR', {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}`
                    : 'Salvo no computador'}
                </span>
              )}
              <span aria-hidden="true">·</span>
              <span className="sk-doc-filename">{editor.path ? editor.path.split(/[\\/]/).pop() : 'Novo cartaz'}</span>
            </div>
          </div>

          {(asyncSaveState.phase === 'saving' || asyncSaveState.phase === 'scheduled') && (
            <div
              className={`sk-doc-progress-track ${asyncSaveState.phase === 'scheduled' ? 'is-scheduled' : ''}`}
              role="progressbar"
              aria-label={asyncSaveState.stage || 'Progresso do salvamento'}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={asyncSaveState.percent}
            >
              <div
                className="sk-doc-progress-fill"
                style={{ width: `${Math.max(8, asyncSaveState.percent)}%` }}
              />
            </div>
          )}
        </div>

        {/* Layout Principal: Propriedades + Prévia Proporcional OU Editor Cirúrgico */}
        {isSurgicalOpen ? (
          <SurgicalLayerEditor
            document={editor.document}
            price={editor.price}
            activeFormat={activeFormat}
            onChangeField={editor.change}
            onUpdatePartAdjustment={editor.updatePartAdjustment}
            onUpdateMultiplePartAdjustments={editor.updateMultiplePartAdjustments}
            onResetPartAdjustments={editor.resetPartAdjustments}
            onExportPsd={handleExportOrOpenPsd}
            onSwitchModel={editor.switchModel}
            onClose={() => setIsSurgicalOpen(false)}
            isBusy={busy}
          />
        ) : (
          <div className="editor-layout">
          {/* Coluna 1: Painel de Propriedades Organizado */}
          <section className="editor-panel editor-panel-form" aria-label="Propriedades da oferta">
            <div className="sk-editor-panel-head">
              <h2>Editar Oferta</h2>
              <p>Preencha os campos abaixo para atualizar instantaneamente o cartaz.</p>
            </div>

            {/* SELETOR DE MODELO DE LAYOUT */}
            <div className="sk-model-switcher">
              <div className="sk-model-switcher-head">
                <span className="sk-model-switcher-title">Modelo de Layout</span>
                <span className={`sk-model-active-text is-${editor.posterModel}`}>
                  {editor.posterModel === 'vencimento'
                    ? 'Vencimento'
                    : editor.posterModel === 'caixa'
                    ? 'Caixa Fechada'
                    : editor.posterModel === 'destaque'
                    ? 'Destaque'
                    : editor.posterModel === 'scantech'
                    ? 'Scantech'
                    : 'Oferta Normal'}
                </span>
              </div>
              <div className="sk-model-grid">
                <button
                  type="button"
                  className={`sk-model-btn ${editor.posterModel === 'oferta' ? 'active is-oferta' : ''}`}
                  onClick={() => run(async () => {
                    if (editor.posterModel !== 'oferta') {
                      await editor.switchModel('oferta');
                      setMessage('Modelo alterado para Oferta Normal.');
                    }
                  })}
                >
                  Oferta
                </button>
                <button
                  type="button"
                  className={`sk-model-btn ${editor.posterModel === 'caixa' ? 'active is-caixa' : ''}`}
                  onClick={() => run(async () => {
                    if (editor.posterModel !== 'caixa') {
                      await editor.switchModel('caixa');
                      setMessage('Modelo alterado para Caixa Fechada / Atacado.');
                    }
                  })}
                >
                  Caixa
                </button>
                <button
                  type="button"
                  className={`sk-model-btn ${editor.posterModel === 'vencimento' ? 'active is-vencimento' : ''}`}
                  onClick={() => run(async () => {
                    if (editor.posterModel !== 'vencimento') {
                      await editor.switchModel('vencimento');
                      setMessage('Modelo alterado para Próximo ao Vencimento.');
                    }
                  })}
                >
                  Vencimento
                </button>
                <button
                  type="button"
                  className={`sk-model-btn ${editor.posterModel === 'destaque' ? 'active is-destaque' : ''}`}
                  onClick={() => run(async () => {
                    if (editor.posterModel !== 'destaque') {
                      await editor.switchModel('destaque');
                      setMessage('Modo Destaque ativado (textos no topo, preço ampliado, fundo branco e sem auto-save).');
                    }
                  })}
                >
                  Destaque
                </button>
                <button
                  type="button"
                  className={`sk-model-btn ${editor.posterModel === 'scantech' ? 'active is-scantech' : ''}`}
                  onClick={() => run(async () => {
                    if (editor.posterModel !== 'scantech') {
                      await editor.switchModel('scantech');
                      setMessage('Modelo alterado para Scantech.');
                    }
                  })}
                >
                  Scantech
                </button>
              </div>
            </div>

            {/* Pasta de modelos do Scantech (Frente 1, 2026-12-22): artes
                PSD reais da loja, listadas da pasta configurada; abrir uma
                já nasce como documento Scantech. */}
            <ScantechModelsFolder
              onMessage={setMessage}
              onOpenModel={async entry => {
                try {
                  await editor.openScantechModelPsd(entry.path);
                  setMessage(`Modelo Scantech aberto: ${entry.name}`);
                } catch (ex) {
                  setError(String(ex));
                }
              }}
            />

            {imported && !poster.artwork?.isReferenceTemplate && (
              <div className="sk-warn-banner">
                Arte PSD legada: os textos ainda não estão preparados para edição.
              </div>
            )}

            {poster.artwork?.isReferenceTemplate && (
              <div className="sk-info-banner">
                Modelo PSD ativo: somente os campos de texto mapeados são editáveis.
              </div>
            )}

            {imported && (
              <button
                type="button"
                className="editor-btn subtle sk-full-width-btn"
                style={{ marginBottom: 10 }}
                onClick={() => run(async () => setLinkedArtworkEdit({ path: editor.path, document: editor.current() }))}
              >
                Preparar textos do PSD para edição
              </button>
            )}

            <button
              type="button"
              className="editor-btn sk-btn-surgical"
              title="Abre o painel de padronização de arte e edição cirúrgica de camadas PSD"
              onClick={() => setIsSurgicalOpen(true)}
            >
              Editor de Camadas Cirúrgicas (PSD)
            </button>

            {/* SEÇÃO 1: Identificação do Produto */}
            <div className="editor-section">
              <div className="editor-section-header">
                <span>1. Identificação do Produto</span>
              </div>

              {hasTextRole('category') && (
                <div className="editor-field">
                  <label>Categoria</label>
                  <input
                    className="editor-input"
                    value={editor.document.product.category || poster.category || ''}
                    maxLength={100}
                    onChange={e => editor.change('category', e.target.value.toUpperCase())}
                  />
                </div>
              )}

              <div className="editor-field">
                <label>Nome Principal</label>
                <input
                  ref={batchNameInputRef}
                  data-batch-field="name"
                  className={`editor-input sk-input-strong${batchEditSession ? ' sk-batch-locked-input' : ''}`}
                  disabled={imported && !hasTextRole('title')}
                  value={poster.name}
                  maxLength={100}
                  onFocus={() => {
                    lastBatchFieldRef.current = 'name';
                  }}
                  onChange={e => editor.change('name', e.target.value.toUpperCase())}
                />
              </div>

              <div className="editor-field">
                <label>Complemento / Detalhe</label>
                <input
                  ref={batchComplementInputRef}
                  data-batch-field="complement"
                  className={`editor-input${batchEditSession ? ' sk-batch-locked-input' : ''}`}
                  disabled={imported && !hasTextRole('complement')}
                  value={poster.detail}
                  maxLength={100}
                  onFocus={() => {
                    lastBatchFieldRef.current = 'complement';
                  }}
                  onChange={e => editor.change('complement', e.target.value.toUpperCase())}
                />
              </div>
            </div>

            {/* SEÇÃO 2: Preço & Embalagem */}
            <div className="editor-section">
              <div className="editor-section-header">
                <span>2. Preço & Embalagem</span>
              </div>

              <div className="sk-two-col-grid">
                <div className="editor-field">
                  <label>Preço (R$)</label>
                  <input
                    ref={batchPriceInputRef}
                    data-batch-field="price"
                    className={`editor-input price-input sk-tabular${batchEditSession ? ' sk-batch-locked-input' : ''}`}
                    inputMode="decimal"
                    value={poster.price}
                    onFocus={() => {
                      lastBatchFieldRef.current = 'price';
                    }}
                    onChange={e => editor.change('price', e.target.value)}
                  />
                </div>

                <div className="editor-field">
                  <label>Unidade / Embalagem</label>
                  {hasTextRole('packaging') ? (
                    <input
                      className="editor-input"
                      value={poster.unit}
                      maxLength={12}
                      onChange={e => editor.change('unit', e.target.value.toUpperCase())}
                    />
                  ) : (
                    <select
                      className="editor-select"
                      disabled={imported}
                      value={poster.unit}
                      onChange={e => editor.change('unit', e.target.value)}
                    >
                      {Array.from(new Set(['KG', 'UN', 'PCT', 'CX', 'LT', poster.unit])).map(unit => (
                        <option key={unit} value={unit}>
                          {unit}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              </div>

              {editor.posterModel !== 'vencimento' && (
                <div className="editor-field">
                  <label>Expansão do preço</label>
                  <button
                    type="button"
                    className={`editor-btn subtle${editor.document.product.priceExpansion ? ' is-active' : ''}`}
                    aria-pressed={Boolean(editor.document.product.priceExpansion)}
                    onClick={() =>
                      editor.change('priceExpansion', !editor.document.product.priceExpansion)
                    }
                    title="Expandir preços: amplia o conjunto do preço (e o da caixa) na horizontal para ocupar a largura livre da arte, sem mudar a altura. A expansão já atua automaticamente ao editar o preço; este botão a força mesmo sem editar. Um ajuste manual em qualquer parte do conjunto desliga a expansão daquele conjunto."
                  >
                    {editor.document.product.priceExpansion
                      ? 'Expandir preços: ligado'
                      : 'Expandir preços'}
                  </button>
                </div>
              )}

              {editor.posterModel === 'vencimento' ? (
                <div className="sk-validity-section">
                  <div className="sk-two-col-grid sk-validity-grid">
                    <div className="editor-field">
                      <label htmlFor="sk-validity-date">Data de Vencimento</label>
                      <input
                        id="sk-validity-date"
                        className="editor-input sk-validity-input sk-tabular"
                        value={editor.document.product.validityText || poster.validityText || ''}
                        placeholder="Ex: 02/12 ou 28/10"
                        onChange={e => editor.change('validityText', e.target.value)}
                      />
                    </div>
                    <div className="editor-field">
                      <label>Rodapé Oficial</label>
                      <div className="sk-validity-status-row" aria-live="polite">
                        <span>Aplicado automaticamente</span>
                      </div>
                    </div>
                  </div>
                  <dl className="sk-validity-list">
                    <div className="sk-validity-list-row">
                      <dt>Aviso</dt>
                      <dd>Item próximo ao vencimento</dd>
                    </div>
                    <div className="sk-validity-list-row">
                      <dt>Condição</dt>
                      <dd>Não efetuamos a troca</dd>
                    </div>
                  </dl>
                </div>
              ) : editor.posterModel === 'scantech' ? (
                <div className="editor-field sk-validity-fallback">
                  <label htmlFor="sk-offer-validity">Validade da Oferta</label>
                  <input
                    id="sk-offer-validity"
                    className="editor-input sk-validity-text sk-tabular"
                    value={scantechValidityFieldValue(
                      editor.document.product.validityText || poster.validityText || ''
                    )}
                    placeholder="Ex: 02/12"
                    title="Digite só a data: na arte do Scantech sai a linha completa “OFERTA VÁLIDA ATÉ” com essa data. Deixe vazio para o cartaz sair sem linha de validade."
                    onChange={e => editor.change('validityText', e.target.value)}
                  />
                </div>
              ) : (poster.artwork?.priceParts.some(part => part.role === 'validity') || editor.document.product.validityText) && (
                <div className="editor-field sk-validity-fallback">
                  <label htmlFor="sk-offer-validity">Validade da Oferta</label>
                  <input
                    id="sk-offer-validity"
                    className="editor-input sk-validity-text sk-tabular"
                    value={editor.document.product.validityText || poster.validityText || ''}
                    placeholder="Ex: 08/11/2026 ou OFERTA VÁLIDA ATÉ 25/10"
                    onChange={e => editor.change('validityText', e.target.value)}
                  />
                </div>
              )}

              {/* MÓDULO OPCIONAL: Caixa Fechada / Atacado (Preço Duplo) — indisponível no modo Vencimento */}
              {editor.posterModel !== 'vencimento' && (
              <div className={`sk-box-module ${editor.document.product.hasBoxPrice ? 'is-active' : ''}`}>
                <label className="sk-box-toggle">
                  <input
                    type="checkbox"
                    checked={Boolean(editor.document.product.hasBoxPrice)}
                    onChange={async e => {
                      const checked = e.target.checked;
                      editor.change('hasBoxPrice', checked);
                      setBoxPriceDraft(null);
                      // Decisão de troca de modelo centralizada em
                      // boxToggleModelAction: Caixa/Destaque/Scantech
                      // comportam a faixa no próprio layout (sem troca);
                      // Oferta vai para o modelo Caixa ao ligar e o
                      // modelo Caixa volta para Oferta ao desligar.
                      const action = boxToggleModelAction(editor.posterModel, checked);
                      if (action === 'switch-to-caixa') {
                        await editor.switchModel('caixa');
                        setMessage('Layout ajustado automaticamente para Caixa Fechada.');
                      } else if (action === 'switch-to-oferta') {
                        await editor.switchModel('oferta');
                        setMessage('Layout retornado para Oferta Normal.');
                      } else if (editor.posterModel === 'destaque') {
                        setMessage(
                          checked
                            ? 'Caixa Fechada ativada dentro do Modo Destaque.'
                            : 'Caixa Fechada desativada no Modo Destaque.'
                        );
                      } else if (editor.posterModel === 'scantech') {
                        setMessage(
                          checked
                            ? 'Caixa Fechada ativada dentro do modelo Scantech.'
                            : 'Caixa Fechada desativada no modelo Scantech.'
                        );
                      }
                    }}
                  />
                  <span>Ativar Caixa Fechada (Atacado / Combo)</span>
                </label>

                {editor.document.layout.paper === 'A6' && Boolean(editor.document.product.hasBoxPrice) && (
                  <p className="sk-box-note">
                    No formato A6 a faixa de caixa não sai na prévia, na impressão nem no PSD — só a partir do A5. Os dados da caixa ficam salvos neste cartaz.
                  </p>
                )}

                {Boolean(editor.document.product.hasBoxPrice) && (
                  <div className="sk-box-grid">
                    <div>
                      <label className="sk-mini-label">Qtd. Caixa</label>
                      <input
                        type="number"
                        className="editor-input sk-input-compact sk-tabular"
                        min={1}
                        value={editorBoxQty}
                        onChange={e => {
                          const qty = Math.max(1, parseInt(e.target.value, 10) || 1);
                          setBoxPriceDraft(null);
                          editor.change('boxQuantity', qty);
                        }}
                      />
                    </div>
                    <div>
                      <label className="sk-mini-label">Rótulo</label>
                      <input
                        className="editor-input sk-input-compact"
                        value={editor.document.product.boxUnitLabel || 'UND.'}
                        onChange={e => editor.change('boxUnitLabel', e.target.value.toUpperCase())}
                      />
                    </div>
                    <div>
                      <label className="sk-mini-label">Preço Total (R$)</label>
                      <input
                        className="editor-input price-input sk-input-compact sk-tabular"
                        inputMode="decimal"
                        value={editorBoxPriceDisplay}
                        onChange={e => {
                          const raw = e.target.value;
                          setBoxPriceDraft(raw);
                          try {
                            editor.change('boxPriceCents', priceToCents(raw));
                          } catch {
                            // Permite digitação parcial sem erro (ex: "32,")
                          }
                        }}
                        onBlur={() => setBoxPriceDraft(null)}
                      />
                    </div>
                    <div>
                      <button
                        type="button"
                        className="editor-btn subtle sk-btn-calc"
                        title="Recalcular = Preço unitário × Quantidade"
                        onClick={() => {
                          setBoxPriceDraft(null);
                          editor.recalculateBoxPrice();
                        }}
                      >
                        Calcular
                      </button>
                    </div>
                  </div>
                )}
              </div>
              )}

              {priceWarning && (
                <p className="error-text sk-inline-alert" role="alert">
                  {priceWarning}
                </p>
              )}

              {invertedLayers && (
                <button
                  type="button"
                  className="editor-btn subtle sk-full-width-btn"
                  style={{ marginTop: 10 }}
                  onClick={() => editor.fixInvertedPsdLayers()}
                >
                  Corrigir inversão Reais/Centavos (restaurar preço original)
                </button>
              )}
            </div>

            {/* SEÇÃO 3: Dados Comerciais & Código F7 */}
            <div className="editor-section">
              <div className="editor-section-header">
                <span>3. Dados Comerciais</span>
              </div>

              <F7Field
                value={editor.document.product.productCode}
                onChange={value => editor.change('productCode', value)}
                matches={f7Matches.matches}
                checking={f7Matches.checking}
                error={f7Matches.error}
                onRefresh={f7Matches.refresh}
              />
            </div>

            {/* SEÇÃO 4: Ações de Impressão e Saída */}
            <div className="editor-section">
              <div className="editor-section-header">
                <span>4. Ações de Saída</span>
              </div>

              {resolutionCheck?.isInsufficient && (
                <div className="sk-warn-banner">
                  <strong>Aviso de Resolução:</strong> {resolutionCheck.warning}
                </div>
              )}

              <div className="sk-editor-print-card" aria-label="Configuração rápida de impressão">
                <div className="sk-editor-print-row">
                  <label className="sk-editor-print-select-wrap">
                    <span>Formato</span>
                    <select
                      className="editor-select sk-editor-print-select"
                      value={activeFormat.paper}
                      onChange={e => {
                        const nextPaper = e.target.value as PaperSize;
                        if (nextPaper === 'custom') {
                          setShowCustomModal(true);
                          return;
                        }
                        const nextOrient: Orientation =
                          nextPaper === 'expositor-a3-2x2' ? 'portrait' : activeFormat.orientation;
                        handleSelectFormat(nextPaper, nextOrient);
                      }}
                    >
                      <option value="A6">A6 (105 × 148 mm)</option>
                      <option value="A5">A5 (148 × 210 mm)</option>
                      <option value="A4">A4 (210 × 297 mm)</option>
                      <option value="A3">A3 (297 × 420 mm)</option>
                      <option value="expositor-a3-2x2">Expositor 2×2 (4× A3)</option>
                      <option value="custom">Personalizado…</option>
                    </select>
                  </label>
                  <button
                    type="button"
                    className="editor-btn subtle sk-editor-orient-btn"
                    disabled={activeFormat.paper === 'expositor-a3-2x2'}
                    title={
                      activeFormat.paper === 'expositor-a3-2x2'
                        ? 'Expositor 2×2 usa orientação vertical fixa'
                        : 'Alternar orientação entre Vertical e Horizontal'
                    }
                    onClick={() => {
                      const nextOrient: Orientation =
                        activeFormat.orientation === 'portrait' ? 'landscape' : 'portrait';
                      handleSelectFormat(
                        activeFormat.paper,
                        nextOrient,
                        activeFormat.customWidthMm,
                        activeFormat.customHeightMm
                      );
                    }}
                  >
                    {activeFormat.orientation === 'portrait' ? '↕ Vertical' : '↔ Horizontal'}
                  </button>
                </div>

                {activeFormat.paper !== 'A3' && activeFormat.paper !== 'expositor-a3-2x2' && (
                  <label className="sk-editor-print-toggle">
                    <input
                      type="checkbox"
                      checked={printerSheetA4}
                      onChange={e => {
                        const val = e.target.checked;
                        setPrinterSheetA4(val);
                        if (typeof window !== 'undefined') {
                          localStorage.setItem('skalee_printer_sheet_a4', String(val));
                        }
                      }}
                    />
                    <span>Folha física A4 (arte centralizada no topo)</span>
                  </label>
                )}

                <PrintMarginsControls
                  margins={printMarginsMm}
                  onChange={handlePrintMarginChange}
                  onReset={handleResetPrintMargins}
                />

                <div className="sk-editor-print-meta sk-tabular">
                  {activeFormat.paper === 'expositor-a3-2x2'
                    ? 'Saída: 4 folhas A3 (297 × 420 mm) em grade 2×2'
                    : printerSheetA4 &&
                        activeFormat.paper !== 'A3' &&
                        getFormatDimensionsMm(activeFormat).width <= 210 &&
                        getFormatDimensionsMm(activeFormat).height <= 297
                      ? `Arte ${getFormatDimensionsMm(activeFormat).width} × ${getFormatDimensionsMm(activeFormat).height} mm · Folha A4 (210 × 297 mm) topo central`
                      : `Folha nativa: ${getFormatDimensionsMm(activeFormat).width} × ${getFormatDimensionsMm(activeFormat).height} mm (centralizada)`}
                  {hasCustomPrintMargins(printMarginsMm) &&
                    ` · Margens: Sup ${printMarginsMm.top} · Inf ${printMarginsMm.bottom} · Esq ${printMarginsMm.left} · Dir ${printMarginsMm.right} mm`}
                </div>
              </div>

              <div className="sk-two-col-grid">
                <button
                  type="button"
                  className="editor-btn primary sk-action-primary"
                  disabled={Boolean(priceWarning)}
                  title="Imprimir cartaz atual (Ctrl+P ou Alt+P)"
                  onClick={() => run(printActivePoster)}
                >
                  Imprimir {activeFormat.paper === 'expositor-a3-2x2' ? 'Expositor 2×2' : activeFormat.paper}
                </button>

                <button
                  type="button"
                  className="editor-btn secondary sk-action-secondary"
                  disabled={Boolean(priceWarning)}
                  onClick={() => run(async () => exportPng(validPoster(), activeFormat))}
                >
                  Exportar PNG 300 DPI
                </button>
              </div>

              <div className={isTauri() ? 'sk-two-col-grid sk-mt-10' : 'sk-mt-10'}>
                <button
                  type="button"
                  className="editor-btn subtle sk-btn-psd"
                  disabled={Boolean(priceWarning)}
                  onClick={() => run(() => handleExportOrOpenPsd(false))}
                >
                  Exportar PSD (.psd)
                </button>
                {isTauri() && (
                  <button
                    type="button"
                    className="editor-btn subtle sk-btn-photoshop"
                    disabled={Boolean(priceWarning)}
                    title="Gera o arquivo PSD e abre diretamente no Photoshop para você conferir as camadas e o visual"
                    onClick={() => run(() => handleExportOrOpenPsd(true))}
                  >
                    Abrir no Photoshop
                  </button>
                )}
              </div>

              <button
                type="button"
                className="editor-btn subtle sk-full-width-btn sk-mt-10"
                disabled={Boolean(priceWarning)}
                title="Gera uma CÓPIA do PSD com metadados na versão 1 (sem o registro de expansão), para abrir COM restauração de geometria nas builds 128/129. O PSD original nunca é alterado por este comando."
                onClick={() => run(() => handleExportOrOpenPsd(false, { compatibleV1: true }))}
              >
                Exportar cópia compatível (v1)
              </button>

              {imported && (
                <button
                  type="button"
                  className="editor-btn subtle sk-mt-10"
                  disabled={Boolean(priceWarning)}
                  title="Gera uma CÓPIA do PSD já nascida no formato escolhido (a arte é reescalada de verdade, com fator uniforme e margens centradas) e abre a cópia no editor. O PSD original nunca é alterado. Diferente da troca de formato no menu, que só muda o rótulo do papel."
                  onClick={() => setShowConvertModal(true)}
                >
                  Converter formato…
                </button>
              )}

              {imported && (
                <button
                  type="button"
                  className="editor-btn subtle sk-mt-10"
                  disabled={Boolean(priceWarning)}
                  title="Gera uma CÓPIA em A3 exato (297 × 420 mm) no PPI escolhido (300/450/600), com as edições atuais, pronta para abrir no Photoshop CS6 e imprimir na Epson pelo modo 2x2 Pôster do driver (expositor de 594 × 840 mm). O documento atual continua aberto e o PSD original nunca é alterado."
                  onClick={openExpositorModal}
                >
                  Preparar cópia para Expositor 2×2 (driver Epson)…
                </button>
              )}

              {imported && (
                <button
                  type="button"
                  className="editor-btn subtle sk-mt-10"
                  disabled={Boolean(priceWarning)}
                  title="Piloto: posiciona a arte numa folha A4 (preset 'A6 no topo da folha A4', com seletor A6/A5) numa prévia interativa e exporta a montagem como um PSD A4 separado, pronto para imprimir a 100%. O PSD original nunca é alterado."
                  onClick={() => setShowMontagem(true)}
                >
                  Montar em folha A4…
                </button>
              )}

              {imported && poster.artwork?.conversion && (
                <button
                  type="button"
                  className="editor-btn subtle sk-mt-10"
                  disabled={Boolean(priceWarning)}
                  title="Este cartaz é uma cópia convertida. Restaura o formato original a partir do registro de conversão gravado no arquivo (geometria e textos exatos), gerando um arquivo novo — o original e esta cópia não são alterados."
                  onClick={() => run(handleRestoreConvertedFormat)}
                >
                  Restaurar formato original ({poster.artwork.conversion.fromPaper})
                </button>
              )}

              <button
                type="button"
                className="editor-btn outline-blue sk-full-width-btn sk-mt-10"
                onClick={() => run(async () => {
                  const p = validPoster();
                  const item = createQueueItemFromPoster(p);
                  item.paperFormat = activeFormat.paper;
                  item.orientation = activeFormat.orientation;
                  item.customWidthMm = activeFormat.customWidthMm;
                  item.customHeightMm = activeFormat.customHeightMm;
                  setConductorQueue(items => [...items, item]);
                  setMessage(`"${p.name}" adicionado ao Condutor de Impressão (${conductorQueue.length + 1} na fila).`);
                })}
              >
                + Adicionar ao Condutor ({conductorQueue.length})
              </button>

              {/* Fila Rápida derivada da fonte única conductorQueue (remoção segura por ID) */}
              {editorQueueItems.length > 0 && (
                <div className="editor-queue-box">
                  <h3>Cartazes do Editor no Condutor ({editorQueueItems.length})</h3>
                  {editorQueueItems.map(item => (
                    <div key={item.id} className="editor-queue-item">
                      <span className="sk-queue-item-label">
                        <strong>{item.name}</strong> {item.detail} · <span className="sk-tabular">R$ {item.price}</span>
                      </span>
                      <button
                        type="button"
                        className="editor-queue-remove"
                        aria-label={'Remover ' + item.name}
                        title="Remover cartaz da fila do Condutor"
                        onClick={() => {
                          setConductorQueue(items => items.filter(q => q.id !== item.id));
                        }}
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                  <div className="sk-queue-footnote">
                    Sincronizado em tempo real com a aba Condutor de Impressão.
                  </div>
                </div>
              )}

              <p className="sk-print-tip">
                Impressão: papel {getFormatLabel(activeFormat)}, escala 100%, margens nenhuma e desative cabeçalhos/rodapés.
              </p>
            </div>
          </section>

          {/* Coluna 2: Hero Preview Proporcional Real */}
          <section className="editor-panel editor-panel-preview" aria-label="Prévia visual do cartaz">
            <div className="editor-preview-heading">
              <div>
                <h2>Pré-visualização do Cartaz</h2>
                <p className="sk-tabular">
                  {getFormatLabel(activeFormat)} · {getFormatDimensionsMm(activeFormat).width} × {getFormatDimensionsMm(activeFormat).height} mm · 300 DPI
                </p>
              </div>
              <span className="sk-preview-meta">
                {imported ? 'Arte PSD Editável' : 'Modelo Clássico'}
              </span>
              <div className="sk-preview-zoom" role="group" aria-label="Zoom da prévia">
                <button
                  type="button"
                  className={`editor-btn subtle sk-canvas-tool-btn ${previewFitMode ? 'is-active' : ''}`}
                  onClick={fitPreviewEntirely}
                  aria-pressed={previewFitMode}
                  title="Mostrar a página inteira na prévia, na maior escala que couber, sem recortar nem distorcer (só visual — não muda o documento nem a impressão)"
                >
                  Encaixar inteiro
                </button>
                <button
                  type="button"
                  className="editor-btn subtle sk-canvas-tool-btn"
                  onClick={() => applyPreviewZoom(1 / 1.25)}
                  disabled={!previewFitMode && previewZoom <= 0.25}
                  aria-label="Reduzir o zoom da prévia"
                  title="Reduzir o zoom da prévia"
                >
                  −
                </button>
                <span className="sk-preview-zoom-value sk-tabular" aria-label="Zoom atual da prévia">
                  {previewFitMode ? '100%' : `${Math.round(previewZoom * 100)}%`}
                </span>
                <button
                  type="button"
                  className="editor-btn subtle sk-canvas-tool-btn"
                  onClick={() => applyPreviewZoom(1.25)}
                  disabled={!previewFitMode && previewZoom >= 4}
                  aria-label="Ampliar o zoom da prévia"
                  title="Ampliar o zoom da prévia (a área da prévia rola para navegar)"
                >
                  +
                </button>
              </div>
            </div>

            {/* Etapa 3: palco da prévia — canvas à esquerda (flexível) e a
                barra de ajustes da camada na LATERAL (order visual via CSS),
                liberando a altura que os controles ocupavam acima da arte. */}
            <div className="editor-preview-stage">
            {imported && editableParts.length > 0 && (
              <div className="sk-canvas-toolbar" role="toolbar" aria-label="Ajuste direto de camadas na arte">
                <div className="sk-canvas-toolbar-left">
                  <button
                    type="button"
                    className={`editor-btn subtle sk-canvas-tool-btn ${canvasMarqueeMode ? 'is-active' : ''}`}
                    onClick={() => setCanvasMarqueeMode(prev => !prev)}
                    aria-pressed={canvasMarqueeMode}
                    title="Clicar e arrastar em qualquer área da arte para selecionar várias camadas (atalho M)"
                  >
                    Selecionar (M)
                  </button>

                  <button
                    type="button"
                    className={`editor-btn subtle sk-canvas-tool-btn ${showCanvasGrid ? 'is-active' : ''}`}
                    onClick={() => setShowCanvasGrid(prev => !prev)}
                    aria-pressed={showCanvasGrid}
                    title="Mostrar ou ocultar grade de alinhamento na prévia (G)"
                  >
                    Grade (G)
                  </button>

                  <button
                    type="button"
                    className={`editor-btn subtle sk-canvas-tool-btn ${lockPriceGroup ? 'is-active' : ''}`}
                    onClick={() => setLockPriceGroup(prev => !prev)}
                    aria-pressed={lockPriceGroup}
                    title="Mover, redimensionar e rotacionar em bloco o preço unitário (Reais, Centavos, Vírgula, Traço e Unidade) ou o preço da caixa"
                  >
                    Preço junto
                  </button>

                  {selectedParts.length > 1 ? (
                    <div className="sk-canvas-multi-pill" title="Várias camadas selecionadas — arraste ou redimensione pelos cantos/rolagem">
                      <span>{selectedParts.length} camadas selecionadas</span>
                      <button
                        type="button"
                        className="sk-canvas-multi-clear"
                        onClick={() => setSelectedPartKeys([])}
                        aria-label="Limpar seleção de camadas"
                        title="Limpar seleção (Esc)"
                      >
                        ×
                      </button>
                    </div>
                  ) : (
                    <label className="sk-canvas-layer-picker">
                      <span className="sr-only">Camada selecionada</span>
                      <select
                        className="editor-select sk-canvas-select"
                        value={selectedPartKey ?? ''}
                        onChange={e => setSelectedPartKey(e.target.value || null)}
                        title="Clique direto na arte, arraste uma caixa de seleção ou escolha uma camada"
                      >
                        <option value="">Clique ou arraste na arte…</option>
                        {editableParts.map(part => {
                          const key = getPartKey(part);
                          return (
                            <option key={key} value={key}>
                              {getPartDisplayLabel(part)}
                              {part.hidden ? ' (oculto)' : ''}
                            </option>
                          );
                        })}
                      </select>
                    </label>
                  )}
                </div>

                {selectedPartKey && selectedPart && selectedPartAdj ? (
                  <div className="sk-nudge-group">
                    <label className="sk-nudge-field" title="Deslocamento horizontal (setas ← / →)">
                      <span>X</span>
                      <input
                        type="number"
                        className="editor-input sk-nudge-input sk-tabular"
                        value={selectedPartAdj.dx}
                        onChange={e => {
                          const nextDx = Number(e.target.value) || 0;
                          if (activeTransformParts.length > 1) {
                            const delta = nextDx - selectedPartAdj.dx;
                            const batch: Record<string, ClampedPartAdjustment> = {};
                            for (const p of activeTransformParts) {
                              const cur = clampPartAdjustment(p.adjustments);
                              batch[getPartKey(p)] = clampPartAdjustment({ ...cur, dx: cur.dx + delta });
                            }
                            editor.updateMultiplePartAdjustments(batch);
                          } else {
                            editor.updatePartAdjustment(selectedPartKey, {
                              ...selectedPartAdj,
                              dx: nextDx,
                            });
                          }
                        }}
                      />
                    </label>
                    <label className="sk-nudge-field" title="Deslocamento vertical (setas ↑ / ↓)">
                      <span>Y</span>
                      <input
                        type="number"
                        className="editor-input sk-nudge-input sk-tabular"
                        value={selectedPartAdj.dy}
                        onChange={e => {
                          const nextDy = Number(e.target.value) || 0;
                          if (activeTransformParts.length > 1) {
                            const delta = nextDy - selectedPartAdj.dy;
                            const batch: Record<string, ClampedPartAdjustment> = {};
                            for (const p of activeTransformParts) {
                              const cur = clampPartAdjustment(p.adjustments);
                              batch[getPartKey(p)] = clampPartAdjustment({ ...cur, dy: cur.dy + delta });
                            }
                            editor.updateMultiplePartAdjustments(batch);
                          } else {
                            editor.updatePartAdjustment(selectedPartKey, {
                              ...selectedPartAdj,
                              dy: nextDy,
                            });
                          }
                        }}
                      />
                    </label>
                    <label className="sk-nudge-field" title="Tamanho proporcional da(s) camada(s) (cantos, rolagem do mouse ou + / -)">
                      <span>Tam</span>
                      <input
                        type="number"
                        min={40}
                        max={250}
                        step={5}
                        className="editor-input sk-nudge-input sk-nudge-scale sk-tabular"
                        value={Math.round(selectedPartAdj.scale * 100)}
                        onChange={e => {
                          const pct = Math.max(40, Math.min(250, Number(e.target.value) || 100));
                          const nextScale = Number((pct / 100).toFixed(2));
                          if (activeTransformParts.length > 1) {
                            const ratio = selectedPartAdj.scale > 0 ? nextScale / selectedPartAdj.scale : 1;
                            const initialMap: Record<string, ClampedPartAdjustment> = {};
                            for (const p of activeTransformParts) {
                              initialMap[getPartKey(p)] = clampPartAdjustment(p.adjustments);
                            }
                            const union = getUnionPartBounds(activeTransformParts, poster.artwork, poster.hasBoxPrice, editorExpansionPlan);
                            const pivotX = union ? (union.left + union.right) / 2 : 0;
                            const pivotY = union ? (union.top + union.bottom) / 2 : 0;
                            editor.updateMultiplePartAdjustments(
                              computeGroupScaleAdjustments(
                                activeTransformParts,
                                initialMap,
                                pivotX,
                                pivotY,
                                ratio,
                                poster.artwork,
                                poster.hasBoxPrice
                              )
                            );
                          } else {
                            editor.updatePartAdjustment(selectedPartKey, {
                              ...selectedPartAdj,
                              scale: nextScale,
                            });
                          }
                        }}
                      />
                      <span className="sk-nudge-unit">%</span>
                    </label>
                    <label className="sk-nudge-field" title="Largura independente (achatar/esticar na horizontal — alças laterais ou Shift + arrastar)">
                      <span>L</span>
                      <input
                        type="number"
                        min={30}
                        max={250}
                        step={5}
                        className="editor-input sk-nudge-input sk-nudge-scale sk-tabular"
                        value={Math.round((selectedPartAdj.scaleX ?? 1) * 100)}
                        onChange={e => {
                          const pct = Math.max(30, Math.min(250, Number(e.target.value) || 100));
                          const nextScaleX = Number((pct / 100).toFixed(2));
                          if (activeTransformParts.length > 1) {
                            const curX = selectedPartAdj.scaleX ?? 1;
                            const ratioX = curX > 0 ? nextScaleX / curX : 1;
                            const initialMap: Record<string, ClampedPartAdjustment> = {};
                            for (const p of activeTransformParts) {
                              initialMap[getPartKey(p)] = clampPartAdjustment(p.adjustments);
                            }
                            const union = getUnionPartBounds(activeTransformParts, poster.artwork, poster.hasBoxPrice, editorExpansionPlan);
                            const pivotX = union ? (union.left + union.right) / 2 : 0;
                            const pivotY = union ? (union.top + union.bottom) / 2 : 0;
                            editor.updateMultiplePartAdjustments(
                              computeGroupAxisScaleAdjustments(
                                activeTransformParts,
                                initialMap,
                                pivotX,
                                pivotY,
                                ratioX,
                                1,
                                poster.artwork,
                                poster.hasBoxPrice
                              )
                            );
                          } else {
                            editor.updatePartAdjustment(selectedPartKey, {
                              ...selectedPartAdj,
                              scaleX: nextScaleX,
                            });
                          }
                        }}
                      />
                      <span className="sk-nudge-unit">%</span>
                    </label>
                    <label className="sk-nudge-field" title="Altura independente (achatar/esticar na vertical — alças topo/base ou Shift + arrastar)">
                      <span>A</span>
                      <input
                        type="number"
                        min={30}
                        max={250}
                        step={5}
                        className="editor-input sk-nudge-input sk-nudge-scale sk-tabular"
                        value={Math.round((selectedPartAdj.scaleY ?? 1) * 100)}
                        onChange={e => {
                          const pct = Math.max(30, Math.min(250, Number(e.target.value) || 100));
                          const nextScaleY = Number((pct / 100).toFixed(2));
                          if (activeTransformParts.length > 1) {
                            const curY = selectedPartAdj.scaleY ?? 1;
                            const ratioY = curY > 0 ? nextScaleY / curY : 1;
                            const initialMap: Record<string, ClampedPartAdjustment> = {};
                            for (const p of activeTransformParts) {
                              initialMap[getPartKey(p)] = clampPartAdjustment(p.adjustments);
                            }
                            const union = getUnionPartBounds(activeTransformParts, poster.artwork, poster.hasBoxPrice, editorExpansionPlan);
                            const pivotX = union ? (union.left + union.right) / 2 : 0;
                            const pivotY = union ? (union.top + union.bottom) / 2 : 0;
                            editor.updateMultiplePartAdjustments(
                              computeGroupAxisScaleAdjustments(
                                activeTransformParts,
                                initialMap,
                                pivotX,
                                pivotY,
                                1,
                                ratioY,
                                poster.artwork,
                                poster.hasBoxPrice
                              )
                            );
                          } else {
                            editor.updatePartAdjustment(selectedPartKey, {
                              ...selectedPartAdj,
                              scaleY: nextScaleY,
                            });
                          }
                        }}
                      />
                      <span className="sk-nudge-unit">%</span>
                    </label>
                    <label className="sk-nudge-field" title="Rotação em graus (-180° a 180° — arraste a alça circular na seleção; segure Shift para passos de 15°)">
                      <span>Rot</span>
                      <input
                        type="number"
                        min={-180}
                        max={180}
                        step={1}
                        className="editor-input sk-nudge-input sk-nudge-scale sk-tabular"
                        value={Math.round(selectedPartAdj.rotation ?? 0)}
                        onChange={e => {
                          const raw = Number(e.target.value);
                          const nextRot = normalizeRotationDeg(Number.isFinite(raw) ? raw : 0);
                          if (activeTransformParts.length > 1) {
                            const delta = nextRot - (selectedPartAdj.rotation ?? 0);
                            const initialMap: Record<string, ClampedPartAdjustment> = {};
                            for (const p of activeTransformParts) {
                              initialMap[getPartKey(p)] = clampPartAdjustment(p.adjustments);
                            }
                            const union = getUnionPartBounds(activeTransformParts, poster.artwork, poster.hasBoxPrice, editorExpansionPlan);
                            const pivotX = union ? (union.left + union.right) / 2 : 0;
                            const pivotY = union ? (union.top + union.bottom) / 2 : 0;
                            editor.updateMultiplePartAdjustments(
                              computeGroupRotationAdjustments(
                                activeTransformParts,
                                initialMap,
                                pivotX,
                                pivotY,
                                delta,
                                poster.artwork,
                                poster.hasBoxPrice
                              )
                            );
                          } else {
                            editor.updatePartAdjustment(selectedPartKey, {
                              ...selectedPartAdj,
                              rotation: nextRot,
                            });
                          }
                        }}
                      />
                      <span className="sk-nudge-unit">°</span>
                    </label>
                    <button
                      type="button"
                      className="editor-btn subtle sk-canvas-tool-btn"
                      onClick={() => {
                        if (!poster.artwork) return;
                        if (activeTransformParts.length > 1) {
                          const union = getUnionPartBounds(activeTransformParts, poster.artwork, poster.hasBoxPrice, editorExpansionPlan);
                          if (!union) return;
                          const groupCenter = (union.left + union.right) / 2;
                          const delta = poster.artwork.canvas.width / 2 - groupCenter;
                          const batch: Record<string, ClampedPartAdjustment> = {};
                          for (const p of activeTransformParts) {
                            const cur = clampPartAdjustment(p.adjustments);
                            const lt = getPartLayoutTransform(p, poster.artwork, poster.hasBoxPrice);
                            const s = lt && lt.scale > 0 ? lt.scale : 1;
                            batch[getPartKey(p)] = clampPartAdjustment({ ...cur, dx: cur.dx + Math.round(delta / s) });
                          }
                          editor.updateMultiplePartAdjustments(batch);
                        } else {
                          const centeredDx = computeHorizontalCenterDx(selectedPart, poster.artwork);
                          editor.updatePartAdjustment(selectedPartKey, {
                            ...selectedPartAdj,
                            dx: centeredDx,
                          });
                        }
                      }}
                      title="Centralizar horizontalmente na arte"
                    >
                      Centralizar
                    </button>
                    <button
                      type="button"
                      className="editor-btn subtle sk-canvas-tool-btn"
                      onClick={() => {
                        if (activeTransformParts.length > 1) {
                          const batch: Record<string, null> = {};
                          for (const p of activeTransformParts) {
                            batch[getPartKey(p)] = null;
                          }
                          editor.updateMultiplePartAdjustments(batch);
                        } else {
                          editor.resetPartAdjustments(selectedPartKey);
                        }
                      }}
                      title="Restaurar posição e tamanho originais das camadas selecionadas (Delete)"
                    >
                      Resetar
                    </button>

                    {selectedParts.length === 1 && (
                      <div className="sk-nudge-edit-row" aria-label="Edição direta do elemento selecionado">
                        {isTextEditablePart(selectedPart) && (
                          <label className="sk-nudge-field sk-nudge-text-field" title="Editar texto deste elemento diretamente no cartaz (ou duplo clique na arte)">
                            <span>Texto</span>
                            <input
                              ref={inlinePartTextInputRef}
                              type="text"
                              className="editor-input sk-nudge-text-input"
                              value={getSelectedPartInlineText(selectedPart)}
                              onChange={e => handleSelectedPartInlineTextChange(selectedPart, e.target.value)}
                              placeholder="Digite o texto do elemento…"
                            />
                          </label>
                        )}
                        {selectedPart.role !== 'extraGraphic' && (
                          <label className="sk-nudge-field" title="Alterar cor deste elemento">
                            <span>Cor</span>
                            <input
                              type="color"
                              className="sk-nudge-color-input"
                              value={normalizeColorForPicker(selectedPart.customColor || selectedPart.color)}
                              onChange={e =>
                                editor.updatePartProperty(selectedPartKey, { customColor: e.target.value })
                              }
                            />
                            {selectedPart.customColor && (
                              <button
                                type="button"
                                className="editor-btn subtle sk-canvas-tool-btn"
                                onClick={() => editor.updatePartProperty(selectedPartKey, { customColor: null })}
                                title="Restaurar cor original do elemento"
                              >
                                ↺
                              </button>
                            )}
                          </label>
                        )}

                        {selectedTemplatePart?.stroke && (() => {
                          const originalStrokeSize = selectedTemplatePart.stroke.size;
                          const strokeOverride = selectedTemplatePart.strokeSizeOverride;
                          const effectiveStrokeSize = strokeOverride ?? originalStrokeSize;
                          const fmtPx = (n: number) => String(Math.round(n * 10) / 10).replace('.', ',');
                          const strokePreset =
                            strokeOverride === undefined
                              ? 'original'
                              : strokeOverride === 0
                                ? 'none'
                                : strokeOverride === originalStrokeSize / 2
                                  ? 'half'
                                  : 'custom';
                          return (
                            <label
                              className="sk-nudge-field"
                              title="Traçado (contorno) deste texto: o original do PSD fica guardado e pode ser restaurado"
                            >
                              <span>Traçado</span>
                              <select
                                className="editor-select"
                                value={strokePreset}
                                onChange={e => {
                                  const v = e.target.value;
                                  if (v === 'original') {
                                    editor.updatePartProperty(selectedPartKey, { strokeSizeOverride: null });
                                  } else if (v === 'none') {
                                    editor.updatePartProperty(selectedPartKey, { strokeSizeOverride: 0 });
                                  } else if (v === 'half') {
                                    editor.updatePartProperty(selectedPartKey, {
                                      strokeSizeOverride: originalStrokeSize / 2,
                                    });
                                  }
                                }}
                              >
                                <option value="original">Original ({fmtPx(originalStrokeSize)} px)</option>
                                <option value="half">Metade ({fmtPx(originalStrokeSize / 2)} px)</option>
                                <option value="none">Sem traçado</option>
                                {strokePreset === 'custom' && (
                                  <option value="custom">{fmtPx(effectiveStrokeSize)} px (personalizado)</option>
                                )}
                              </select>
                              <input
                                type="number"
                                className="editor-input sk-tabular"
                                style={{ width: 62 }}
                                min={0}
                                max={20}
                                step={0.5}
                                value={effectiveStrokeSize}
                                onChange={e => {
                                  const v = Number(String(e.target.value).replace(',', '.'));
                                  if (Number.isFinite(v) && v >= 0 && v <= 20) {
                                    editor.updatePartProperty(selectedPartKey, { strokeSizeOverride: v });
                                  }
                                }}
                                title="Tamanho do traçado em pixels (0 = sem traçado)"
                              />
                              {strokeOverride !== undefined && (
                                <button
                                  type="button"
                                  className="editor-btn subtle"
                                  onClick={() =>
                                    editor.updatePartProperty(selectedPartKey, { strokeSizeOverride: null })
                                  }
                                  title="Restaurar traçado original do PSD"
                                >
                                  ↺
                                </button>
                              )}
                            </label>
                          );
                        })()}
                        <button
                          type="button"
                          className={`editor-btn subtle sk-canvas-tool-btn ${selectedPart.hidden ? 'is-active' : ''}`}
                          onClick={() =>
                            editor.updatePartProperty(selectedPartKey, { hidden: !selectedPart.hidden })
                          }
                          title={selectedPart.hidden ? 'Mostrar este elemento novamente na arte' : 'Ocultar este elemento na arte e no PSD'}
                        >
                          {selectedPart.hidden ? 'Mostrar' : 'Ocultar'}
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="sk-canvas-hint">
                    <span>Clique ou arraste qualquer elemento para mover/girar · Duplo clique para editar texto · Alças ajustam L/A</span>
                    {hasAnyPartAdjustment && (
                      <button
                        type="button"
                        className="editor-btn subtle sk-canvas-tool-btn"
                        onClick={() => editor.resetPartAdjustments()}
                        title="Restaurar posição, tamanho, cor e visibilidade de todas as camadas ajustadas"
                      >
                        Resetar tudo
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            <div className="editor-canvas-wrap" ref={canvasWrapCallbackRef}>
              <div
                className="editor-poster-fitbox"
                style={
                  previewFitSize
                    ? { width: previewFitSize.w, height: previewFitSize.h }
                    : undefined
                }
              >
              <PosterView
                poster={poster}
                formatConfig={activeFormat}
                showGrid={showCanvasGrid}
                selectedPartKey={selectedPartKey}
                selectedPartKeys={selectedPartKeys}
                lockPriceGroup={lockPriceGroup}
                marqueeMode={canvasMarqueeMode}
                onSelectParts={imported ? setSelectedPartKeys : undefined}
                onDoubleClickPart={
                  imported
                    ? partKey => {
                        setSelectedPartKeys([partKey]);
                        if (typeof window !== 'undefined') {
                          window.requestAnimationFrame(() => {
                            inlinePartTextInputRef.current?.focus();
                            inlinePartTextInputRef.current?.select();
                          });
                        }
                      }
                    : undefined
                }
                onMarqueeComplete={() => setCanvasMarqueeMode(false)}
                onUpdatePartAdjustment={imported ? editor.updatePartAdjustment : undefined}
                onUpdateMultiplePartAdjustments={imported ? editor.updateMultiplePartAdjustments : undefined}
              />
              </div>
            </div>
            </div>

            {/* Etapa 3: a faixa duplicada de Salvar/Salvar Como abaixo da arte foi
                removida — as duas ações vivem só na barra do documento, com os
                mesmos atalhos (Ctrl+S / Ctrl+Shift+S). */}
          </section>

          {/* Etapa 2: barra fina de ícones à direita (Camadas/Texto/Histórico).
              Um painel por vez (D3); todos começam recolhidos. A gaveta é
              sobreposta à prévia — abrir/fechar nunca redimensiona a arte. */}
          <nav className="editor-side-rail" aria-label="Painéis laterais do editor">
            <button
              type="button"
              className={`editor-side-rail-btn ${activeSidePanel === 'layers' ? 'is-active' : ''}`}
              ref={el => {
                sideRailButtonRefs.current.layers = el;
              }}
              onClick={() => toggleSidePanel('layers')}
              aria-pressed={activeSidePanel === 'layers'}
              aria-expanded={activeSidePanel === 'layers'}
              aria-controls="editor-side-drawer"
              title="Camadas — listar, selecionar e mostrar/ocultar as camadas da arte"
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 3 3 8l9 5 9-5-9-5Z" />
                <path d="M3 13l9 5 9-5" />
              </svg>
              <span className="editor-side-rail-label">Camadas</span>
            </button>
            <button
              type="button"
              className={`editor-side-rail-btn ${activeSidePanel === 'text' ? 'is-active' : ''}`}
              ref={el => {
                sideRailButtonRefs.current.text = el;
              }}
              onClick={() => toggleSidePanel('text')}
              aria-pressed={activeSidePanel === 'text'}
              aria-expanded={activeSidePanel === 'text'}
              aria-controls="editor-side-drawer"
              title="Texto — editar o texto, a cor e os ajustes da camada selecionada"
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M5 6V4h14v2" />
                <path d="M12 4v16" />
                <path d="M9 20h6" />
              </svg>
              <span className="editor-side-rail-label">Texto</span>
            </button>
            <button
              type="button"
              className={`editor-side-rail-btn ${activeSidePanel === 'history' ? 'is-active' : ''}`}
              ref={el => {
                sideRailButtonRefs.current.history = el;
              }}
              onClick={() => toggleSidePanel('history')}
              aria-pressed={activeSidePanel === 'history'}
              aria-expanded={activeSidePanel === 'history'}
              aria-controls="editor-side-drawer"
              title="Histórico — versões salvas deste cartaz (mesma gaveta do botão Versões e do Alt+H)"
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                <path d="M3 3v5h5" />
                <path d="M12 7v5l4 2" />
              </svg>
              <span className="editor-side-rail-label">Histórico</span>
            </button>
          </nav>

          <div
            id="editor-side-drawer"
            ref={sideDrawerRef}
            tabIndex={-1}
            className={`editor-side-drawer ${activeSidePanel ? 'is-open' : ''}`}
            role="region"
            aria-label={
              activeSidePanel === 'layers'
                ? 'Painel de camadas'
                : activeSidePanel === 'text'
                  ? 'Painel de texto'
                  : activeSidePanel === 'history'
                    ? 'Painel de histórico'
                    : 'Painéis laterais do editor'
            }
          >
            {activeSidePanel === 'layers' && (
              <div className="editor-side-panel editor-layers-panel">
                <header className="editor-side-panel-head">
                  <h3>Camadas</h3>
                  {editableParts.length > 0 && (
                    <span className="editor-side-panel-count sk-tabular">{editableParts.length}</span>
                  )}
                  <button
                    type="button"
                    className="editor-side-panel-close"
                    onClick={() => setActiveSidePanel(null)}
                    aria-label="Fechar painel de camadas"
                    title="Fechar (Esc)"
                  >
                    ✕
                  </button>
                </header>
                {imported && editableParts.length > 0 ? (
                  <>
                    <p className="editor-side-panel-hint">
                      Clique seleciona a camada na arte (Ctrl+clique soma à seleção). O olho
                      mostra/oculta a camada na prévia e no PSD.
                      {lockPriceGroup
                        ? ' Com "Preço junto" ativo, as camadas do preço e da caixa se movem em bloco, como na arte.'
                        : ''}
                    </p>
                    <ul className="editor-layers-list" role="listbox" aria-multiselectable="true" aria-label="Camadas da arte">
                      {editableParts.map(part => {
                        const key = getPartKey(part);
                        const isSelected = selectedPartKeys.includes(key);
                        const groupLabel = isPriceGroupRole(part.role)
                          ? 'Preço'
                          : isBoxPriceGroupRole(part.role)
                            ? 'Caixa'
                            : null;
                        return (
                          <li key={key}>
                            <div
                              ref={el => {
                                layerRowRefs.current[key] = el;
                              }}
                              className={`editor-layer-row ${isSelected ? 'is-selected' : ''} ${
                                part.hidden ? 'is-hidden-part' : ''
                              }`}
                            >
                              <button
                                type="button"
                                className="editor-layer-eye"
                                onClick={() =>
                                  editor.updatePartProperty(key, { hidden: !part.hidden })
                                }
                                aria-pressed={!part.hidden}
                                aria-label={
                                  part.hidden
                                    ? `Mostrar camada ${getPartDisplayLabel(part)}`
                                    : `Ocultar camada ${getPartDisplayLabel(part)}`
                                }
                                title={
                                  part.hidden
                                    ? 'Mostrar esta camada na arte'
                                    : 'Ocultar esta camada na arte e no PSD'
                                }
                              >
                                {part.hidden ? (
                                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                    <path d="M3 3l18 18" />
                                    <path d="M10.6 5.1A9.8 9.8 0 0 1 12 5c6.5 0 10 7 10 7a17.4 17.4 0 0 1-3.2 3.9" />
                                    <path d="M6.6 6.9A16.7 16.7 0 0 0 2 12s3.5 7 10 7c1.5 0 2.9-.4 4.1-1" />
                                    <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
                                  </svg>
                                ) : (
                                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                    <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
                                    <circle cx="12" cy="12" r="3" />
                                  </svg>
                                )}
                              </button>
                              <button
                                type="button"
                                className="editor-layer-name"
                                role="option"
                                aria-selected={isSelected}
                                onClick={e => {
                                  if (e.ctrlKey || e.metaKey) {
                                    setSelectedPartKeys(prev =>
                                      prev.includes(key)
                                        ? prev.filter(k => k !== key)
                                        : [...prev, key]
                                    );
                                  } else {
                                    setSelectedPartKeys([key]);
                                  }
                                }}
                                title={getPartDisplayLabel(part)}
                              >
                                <span className="editor-layer-label">{getPartDisplayLabel(part)}</span>
                                {groupLabel && (
                                  <span
                                    className="editor-layer-group"
                                    title="Camada do conjunto travado — com 'Preço junto' ativo ela se move junto com o conjunto, como já acontece na arte"
                                  >
                                    {groupLabel}
                                  </span>
                                )}
                              </button>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </>
                ) : (
                  <p className="editor-side-panel-empty">
                    As camadas editáveis aparecem em cartazes importados de PSD. Este cartaz usa o
                    modelo clássico — os textos dele são editados no formulário à esquerda.
                  </p>
                )}
              </div>
            )}

            {activeSidePanel === 'text' && (
              <div className="editor-side-panel editor-text-panel">
                <header className="editor-side-panel-head">
                  <h3>Texto</h3>
                  <button
                    type="button"
                    className="editor-side-panel-close"
                    onClick={() => setActiveSidePanel(null)}
                    aria-label="Fechar painel de texto"
                    title="Fechar (Esc)"
                  >
                    ✕
                  </button>
                </header>
                {selectedParts.length === 1 && selectedPart && selectedPartAdj && selectedPartKey ? (
                  <div className="editor-text-body">
                    <p className="editor-text-part-name" title={getPartDisplayLabel(selectedPart)}>
                      {getPartDisplayLabel(selectedPart)}
                    </p>
                    {isTextEditablePart(selectedPart) && (
                      <label className="editor-text-field">
                        <span>Texto</span>
                        <input
                          type="text"
                          className="editor-input"
                          value={getSelectedPartInlineText(selectedPart)}
                          onChange={e =>
                            handleSelectedPartInlineTextChange(selectedPart, e.target.value)
                          }
                          placeholder="Digite o texto do elemento…"
                        />
                      </label>
                    )}
                    {selectedPart.role !== 'extraGraphic' && (
                      <div className="editor-text-field">
                        <span>Cor</span>
                        <div className="editor-text-color-row">
                          <input
                            type="color"
                            className="sk-nudge-color-input"
                            value={normalizeColorForPicker(selectedPart.customColor || selectedPart.color)}
                            onChange={e =>
                              editor.updatePartProperty(selectedPartKey, {
                                customColor: e.target.value,
                              })
                            }
                            aria-label="Cor do elemento selecionado"
                          />
                          {selectedPart.customColor && (
                            <button
                              type="button"
                              className="editor-btn subtle"
                              onClick={() =>
                                editor.updatePartProperty(selectedPartKey, { customColor: null })
                              }
                              title="Restaurar cor original do elemento"
                            >
                              ↺ Restaurar cor
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                    <div className="editor-text-field">
                      <span>Visibilidade</span>
                      <button
                        type="button"
                        className={`editor-btn subtle ${selectedPart.hidden ? 'is-active' : ''}`}
                        onClick={() =>
                          editor.updatePartProperty(selectedPartKey, {
                            hidden: !selectedPart.hidden,
                          })
                        }
                        title={
                          selectedPart.hidden
                            ? 'Mostrar este elemento novamente na arte'
                            : 'Ocultar este elemento na arte e no PSD'
                        }
                      >
                        {selectedPart.hidden ? 'Mostrar na arte' : 'Ocultar da arte'}
                      </button>
                    </div>
                    <fieldset className="editor-text-adjust">
                      <legend>Ajustes da camada</legend>
                      <div className="editor-text-adjust-grid">
                        <label className="editor-text-field" title="Deslocamento horizontal">
                          <span>X</span>
                          <input
                            type="number"
                            className="editor-input sk-tabular"
                            value={selectedPartAdj.dx}
                            onChange={e =>
                              editor.updatePartAdjustment(selectedPartKey, {
                                ...selectedPartAdj,
                                dx: Number(e.target.value) || 0,
                              })
                            }
                          />
                        </label>
                        <label className="editor-text-field" title="Deslocamento vertical">
                          <span>Y</span>
                          <input
                            type="number"
                            className="editor-input sk-tabular"
                            value={selectedPartAdj.dy}
                            onChange={e =>
                              editor.updatePartAdjustment(selectedPartKey, {
                                ...selectedPartAdj,
                                dy: Number(e.target.value) || 0,
                              })
                            }
                          />
                        </label>
                        <label className="editor-text-field" title="Tamanho proporcional da camada">
                          <span>Tam %</span>
                          <input
                            type="number"
                            min={40}
                            max={250}
                            step={5}
                            className="editor-input sk-tabular"
                            value={Math.round(selectedPartAdj.scale * 100)}
                            onChange={e => {
                              const pct = Math.max(40, Math.min(250, Number(e.target.value) || 100));
                              editor.updatePartAdjustment(selectedPartKey, {
                                ...selectedPartAdj,
                                scale: Number((pct / 100).toFixed(2)),
                              });
                            }}
                          />
                        </label>
                        <label className="editor-text-field" title="Largura independente (achatar/esticar na horizontal)">
                          <span>Larg %</span>
                          <input
                            type="number"
                            min={30}
                            max={250}
                            step={5}
                            className="editor-input sk-tabular"
                            value={Math.round((selectedPartAdj.scaleX ?? 1) * 100)}
                            onChange={e => {
                              const pct = Math.max(30, Math.min(250, Number(e.target.value) || 100));
                              editor.updatePartAdjustment(selectedPartKey, {
                                ...selectedPartAdj,
                                scaleX: Number((pct / 100).toFixed(2)),
                              });
                            }}
                          />
                        </label>
                        <label className="editor-text-field" title="Altura independente (achatar/esticar na vertical)">
                          <span>Alt %</span>
                          <input
                            type="number"
                            min={30}
                            max={250}
                            step={5}
                            className="editor-input sk-tabular"
                            value={Math.round((selectedPartAdj.scaleY ?? 1) * 100)}
                            onChange={e => {
                              const pct = Math.max(30, Math.min(250, Number(e.target.value) || 100));
                              editor.updatePartAdjustment(selectedPartKey, {
                                ...selectedPartAdj,
                                scaleY: Number((pct / 100).toFixed(2)),
                              });
                            }}
                          />
                        </label>
                        <label className="editor-text-field" title="Rotação em graus (-180° a 180°)">
                          <span>Rot °</span>
                          <input
                            type="number"
                            min={-180}
                            max={180}
                            step={1}
                            className="editor-input sk-tabular"
                            value={Math.round(selectedPartAdj.rotation ?? 0)}
                            onChange={e => {
                              const raw = Number(e.target.value);
                              editor.updatePartAdjustment(selectedPartKey, {
                                ...selectedPartAdj,
                                rotation: normalizeRotationDeg(Number.isFinite(raw) ? raw : 0),
                              });
                            }}
                          />
                        </label>
                      </div>
                      <div className="editor-text-adjust-actions">
                        <button
                          type="button"
                          className="editor-btn subtle"
                          onClick={() => {
                            if (!poster.artwork) return;
                            const centeredDx = computeHorizontalCenterDx(selectedPart, poster.artwork);
                            editor.updatePartAdjustment(selectedPartKey, {
                              ...selectedPartAdj,
                              dx: centeredDx,
                            });
                          }}
                          title="Centralizar horizontalmente na arte"
                        >
                          Centralizar
                        </button>
                        <button
                          type="button"
                          className="editor-btn subtle"
                          onClick={() => editor.resetPartAdjustments(selectedPartKey)}
                          title="Restaurar posição e tamanho originais desta camada"
                        >
                          Resetar
                        </button>
                      </div>
                    </fieldset>
                  </div>
                ) : selectedParts.length > 1 ? (
                  <div className="editor-text-body">
                    <p className="editor-side-panel-empty">
                      {selectedParts.length} camadas selecionadas. Os ajustes em conjunto ficam na
                      barra acima da arte; aqui dá para resetar o conjunto inteiro.
                    </p>
                    <button
                      type="button"
                      className="editor-btn subtle"
                      onClick={() => {
                        const batch: Record<string, null> = {};
                        for (const p of activeTransformParts) {
                          batch[getPartKey(p)] = null;
                        }
                        editor.updateMultiplePartAdjustments(batch);
                      }}
                      title="Restaurar posição e tamanho originais das camadas selecionadas"
                    >
                      Resetar ajustes do conjunto
                    </button>
                  </div>
                ) : (
                  <div className="editor-text-body">
                    <p className="editor-side-panel-empty">
                      Selecione uma camada na arte ou no painel Camadas para editar aqui o texto, a
                      cor e os ajustes dela — os mesmos controles da barra acima da arte.
                    </p>
                    <button
                      type="button"
                      className="editor-btn subtle"
                      onClick={() => setActiveSidePanel('layers')}
                    >
                      Abrir Camadas
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* D2: a gaveta Histórico é o SaveHistoryPanel de sempre, embutido —
                botão Versões, Alt+H e o ícone Histórico abrem esta mesma gaveta. */}
            <SaveHistoryPanel
              isOpen={showSaveHistoryPanel}
              onClose={() => setShowSaveHistoryPanel(false)}
              versions={saveVersions}
              loading={loadingSaveVersions}
              currentDocument={editor.document}
              activePath={editor.path}
              dirty={editor.dirty}
              isSaving={asyncSaveState.phase === 'saving'}
              onRestoreVersion={handleRestoreSaveVersion}
              onDeleteVersion={handleDeleteSaveVersion}
              onClearHistory={handleClearSaveHistory}
              onSaveCurrentNow={async () => {
                await save(false, false);
              }}
              onOpenQueueItem={handleOpenProductQueueItem}
              onAddQueueItemToConductor={handleAddProductQueueItemToConductor}
              presentation="embedded"
            />
          </div>
        </div>
        )}
      </div>
    ) : section === 'library' ? (
      <div className="library-container">
        {data ? (
          <Library
            data={data}
            open={open}
            newDocument={newDocument}
            run={run}
            refresh={refresh}
            relocated={editor.relocate}
            removed={removedPath => {
              editor.removed(removedPath);
              setData(prev => removeLibraryEntry(prev, removedPath));
              setLibrarySelectedPaths(prev => {
                if (!prev.has(removedPath)) return prev;
                const next = new Set(prev);
                next.delete(removedPath);
                return next;
              });
            }}
            isActive={section === 'library'}
            requestConfirmation={confirmAction}
            selectedPaths={librarySelectedPaths}
            onSelectedPathsChange={setLibrarySelectedPaths}
            onNotify={setMessage}
            openPsdImportTrigger={psdImportTrigger}
            onAddToConductor={(cartaz, cartazPath) => {
              const existing = findDuplicateInQueue(conductorQueue, cartazPath);
              if (existing) {
                setMessage(`"${cartaz.product.name}" já está na fila do Condutor de Impressão.`);
              } else {
                const item = createQueueItemFromCartaz(cartaz, cartazPath, 'library');
                setConductorQueue(q => [...q, item]);
                setMessage(`"${cartaz.product.name}" adicionado ao Condutor de Impressão (${conductorQueue.length + 1} na fila).`);
              }
            }}
          />
        ) : (
          <section className="panel">
            <h2>Meus Cartazes</h2>
            <p>Abra o aplicativo desktop para usar a biblioteca local.</p>
            <button onClick={() => run(refresh)}>Tentar novamente</button>
          </section>
        )}
      </div>
    ) : null}
    <div hidden={section !== 'import'} className="library-container"><PriceImport run={run} editorGuard={editorGuard} getEditorGuard={() => guardRef.current} onFilesChanged={async paths => { await refresh(); await editor.refreshSaved(paths); }}/></div>
    <div hidden={section !== 'offers'} className="library-container">
      <OfferFolders
        libraryData={data}
        run={run}
        onPrintBatch={handlePrintBatch}
        onEditPoster={openOfferPoster}
        onRefreshLibrary={refresh}
        isActive={section === 'offers'}
        requestConfirmation={confirmAction}
        requestPsdConflict={requestPsdConflict}
        selectedItemIds={offerSelectedItemIds}
        onSelectedItemIdsChange={setOfferSelectedItemIds}
        onStartBatchEdit={startBatchEdit}
        initialCampaigns={demoCampaigns}
        onAddToConductor={(cartaz, cartazPath) => {
          setConductorQueue(prev => {
            if (findDuplicateInQueue(prev, cartazPath)) return prev;
            const item = createQueueItemFromCartaz(cartaz, cartazPath, 'library');
            return [...prev, item];
          });
          setMessage(`Cartaz "${cartaz.product.name}" enviado ao Condutor de Impressão.`);
        }}
        onAddBatchToConductor={(entries, formatConfig) => {
          const { nextQueue, addedCount, updatedCount } = mergeBatchEntriesIntoConductorQueue(
            conductorQueueRef.current,
            entries,
            formatConfig
          );
          const formatSuffix = formatConfig ? ` · Formato: ${getFormatLabel(formatConfig)}` : '';
          if (addedCount > 0 || updatedCount > 0) {
            conductorQueueRef.current = nextQueue;
            setConductorQueue(nextQueue);
            if (addedCount > 0 && updatedCount > 0) {
              setMessage(
                `${addedCount} cartaz(es) adicionado(s) e ${updatedCount} atualizado(s) no Condutor de Impressão${formatSuffix}.`
              );
            } else if (addedCount > 0) {
              setMessage(
                `${addedCount} cartaz(es) adicionado(s) à Fila de Impressão (Condutor)${formatSuffix}.`
              );
            } else {
              setMessage(
                `${updatedCount} cartaz(es) já na fila tiveram formato/cópias atualizados no Condutor${formatSuffix}.`
              );
            }
          } else {
            setMessage('Todos os cartazes selecionados já estão na Fila de Impressão com esta configuração.');
          }
          return addedCount + updatedCount;
        }}
        onOpenConductor={() => setSection('conductor')}
      />
    </div>
    <div hidden={section !== 'conductor'} className="library-container">
      <PrintConductor
        queue={conductorQueue}
        setQueue={setConductorQueue}
        libraryData={data}
        run={run}
        onPrintBatch={handlePrintBatch}
        printMarginsMm={printMarginsMm}
        onChangePrintMargin={handlePrintMarginChange}
        onResetPrintMargins={handleResetPrintMargins}
      />
    </div>
    </fieldset>
    {workspaceMarqueeRect && (
      <div
        className="sk-marquee-box"
        role="presentation"
        aria-hidden="true"
        data-testid="workspace-marquee-box"
        style={{
          left: workspaceMarqueeRect.left,
          top: workspaceMarqueeRect.top,
          width: workspaceMarqueeRect.width,
          height: workspaceMarqueeRect.height,
        }}
      />
    )}
    </div>
    </div>
    )}

    {linkedArtworkEdit && (
      <Suspense fallback={<div className="modal-backdrop" role="status">Carregando ferramentas para editar o PSD…</div>}>
        <EditLinkedPsd
          document={linkedArtworkEdit.document}
          close={() => setLinkedArtworkEdit(null)}
          save={async document => {
            editor.stageDocument(document, linkedArtworkEdit.path);
            setLinkedArtworkEdit(null);
            setMessage('Textos preparados. Edite os campos mapeados e use Salvar Como para preservar o original.');
          }}
        />
      </Suspense>
    )}

    {/* Modal de Conversão de Formato (2026-12-12): prévia numérica antes
        de qualquer escrita — canvas atual medido, canvas-alvo, fator
        uniforme e margens resultantes (plano A6→A5, seção 3.1). */}
    {showConvertModal && imported && poster.artwork && (() => {
      const art = poster.artwork;
      const targetConfig: PosterFormatConfig = {
        paper: convertPaper,
        orientation: convertOrientation,
      };
      const plan = computeConversionPlan(art.canvas, targetConfig, art.canvas.resolutionPpi);
      const pxToMm = (px: number) => (px / Math.max(1, art.canvas.resolutionPpi)) * 25.4;
      const fmtMm = (px: number) => pxToMm(px).toFixed(2).replace('.', ',');
      const marginX = (plan.targetCanvas.width - plan.scaledWidth) / 2;
      const marginY = (plan.targetCanvas.height - plan.scaledHeight) / 2;
      return (
        <div
          className="modal-backdrop"
          onMouseDown={e => {
            if (e.target === e.currentTarget) setShowConvertModal(false);
          }}
        >
          <div className="panel modal sk-lib-modal" role="dialog" aria-modal="true" aria-label="Converter formato do PSD">
            <h2>Converter formato do PSD</h2>
            <p>
              Gera uma <strong>cópia nova</strong> do PSD com a arte reescalada para o formato
              escolhido (fator uniforme, sem distorcer nem cortar; a sobra vira margem centrada)
              e abre a cópia no editor. <strong>O arquivo original nunca é alterado.</strong>
              {' '}A cópia já nasce pronta para imprimir no Photoshop no tamanho do novo
              formato: escala gravada em 100%, sem "ajustar à mídia", no topo da área
              imprimível e centrada na horizontal.
            </p>

            <div className="sk-two-col-grid">
              {(['A6', 'A5', 'A4', 'A3'] as PaperSize[]).map(paper => (
                <button
                  key={paper}
                  type="button"
                  className={`editor-btn ${convertPaper === paper ? 'primary' : 'secondary'}`}
                  onClick={() => setConvertPaper(paper)}
                >
                  {paper} ({paper === 'A6' ? '105 × 148' : paper === 'A5' ? '148 × 210' : paper === 'A4' ? '210 × 297' : '297 × 420'} mm)
                </button>
              ))}
            </div>
            <div className="sk-two-col-grid sk-mt-10">
              <button
                type="button"
                className={`editor-btn ${convertOrientation === 'portrait' ? 'primary' : 'secondary'}`}
                onClick={() => setConvertOrientation('portrait')}
              >
                Vertical
              </button>
              <button
                type="button"
                className={`editor-btn ${convertOrientation === 'landscape' ? 'primary' : 'secondary'}`}
                onClick={() => setConvertOrientation('landscape')}
              >
                Horizontal
              </button>
            </div>

            <div className="sk-mt-10" style={{ lineHeight: 1.7 }}>
              <div>
                Canvas atual: <strong className="sk-tabular">{art.canvas.width} × {art.canvas.height} px</strong>
                {' '}({fmtMm(art.canvas.width)} × {fmtMm(art.canvas.height)} mm a {art.canvas.resolutionPpi} dpi)
              </div>
              <div>
                Canvas-alvo: <strong className="sk-tabular">{plan.targetCanvas.width} × {plan.targetCanvas.height} px</strong>
              </div>
              <div>
                Fator uniforme: <strong className="sk-tabular">{plan.factor.toFixed(4)}</strong>
                {' · '}Arte resultante: <strong className="sk-tabular">{plan.scaledWidth} × {plan.scaledHeight} px</strong>
                {' '}({fmtMm(plan.scaledWidth)} × {fmtMm(plan.scaledHeight)} mm)
              </div>
              <div>
                Margens: <strong className="sk-tabular">{marginX} px</strong> de cada lado
                ({fmtMm(marginX)} mm) · <strong className="sk-tabular">{marginY} px</strong> em cima/embaixo
                ({fmtMm(marginY)} mm), brancas
              </div>
            </div>

            {plan.isNoop ? (
              <p className="sk-mt-10">A arte já está neste formato; nenhum arquivo será gerado.</p>
            ) : (
              <div className="sk-two-col-grid sk-mt-10">
                <button
                  type="button"
                  className="editor-btn primary"
                  onClick={() => run(() => handleConvertFormat(targetConfig))}
                >
                  Gerar cópia convertida
                </button>
                <button
                  type="button"
                  className="editor-btn secondary"
                  onClick={() => setShowConvertModal(false)}
                >
                  Cancelar
                </button>
              </div>
            )}
          </div>
        </div>
      );
    })()}

    {showExpositorModal && imported && poster.artwork && (() => {
      const art = poster.artwork;
      const plan = computeExpositorDriverPlan(art.canvas, art.canvas.resolutionPpi, expositorPpi);
      const margins = expositorDriverMarginsMm(plan);
      const needsMarginConfirm =
        Math.max(margins.horizontalMm, margins.verticalMm) > EXPOSITOR_DRIVER_MARGIN_CONFIRM_MM;
      const needsCostConfirm = expositorPpi === 600;
      const canGenerate =
        (!needsMarginConfirm || expositorConfirmMargins) &&
        (!needsCostConfirm || expositorConfirmCost);
      const pxToMmAt = (px: number, ppi: number) => (px / Math.max(1, ppi)) * 25.4;
      const fmt = (value: number) => value.toFixed(2).replace('.', ',');
      const copyName = buildExpositorDriverPsdFileName(art.source.fileName, expositorPpi);
      return (
        <div
          className="modal-backdrop"
          onMouseDown={e => {
            if (e.target === e.currentTarget) setShowExpositorModal(false);
          }}
        >
          <div className="panel modal sk-lib-modal" role="dialog" aria-modal="true" aria-label="Preparar PSD para o Expositor 2×2 — driver Epson">
            <h2>Preparar PSD para o Expositor 2×2 — driver Epson</h2>
            {expositorResult ? (
              <>
                <p>
                  Cópia gerada: <strong>{expositorResult.outputPath}</strong>
                </p>
                <div className="sk-mt-10" style={{ lineHeight: 1.7 }}>
                  <div>
                    Canvas: <strong className="sk-tabular">{expositorResult.canvasLabel}</strong> — A3 exato
                    (29,7 × 42,0 cm) a <strong className="sk-tabular">{expositorResult.targetPpi} PPI</strong>,
                    ou seja, <strong className="sk-tabular">{expositorResult.effectiveDriverPpi} DPI efetivos</strong>{' '}
                    no expositor montado pelo driver.
                  </div>
                  <div>{expositorResult.printNote}</div>
                  <div>
                    O documento atual continua aberto e editável; para qualquer nova edição,
                    gere a cópia de novo a partir dele.
                  </div>
                </div>
                {expositorResult.showChecklist && (
                  <div className="sk-mt-10" style={{ lineHeight: 1.7 }}>
                    <strong>Checklist no CS6/driver (o app não grava o modo 2x2):</strong>
                    <ul style={{ margin: '6px 0 0 18px', padding: 0 }}>
                      {EXPOSITOR_DRIVER_CHECKLIST.map(item => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                  </div>
                )}
                <div className="sk-two-col-grid sk-mt-10">
                  {isTauri() && (
                    <button
                      type="button"
                      className="editor-btn primary"
                      onClick={() =>
                        run(async () => {
                          try {
                            await openInPhotoshop(expositorResult.outputPath);
                            setMessage(`Cópia do Expositor aberta no Photoshop: ${expositorResult.outputPath}`);
                          } catch {
                            setMessage(`Não foi possível abrir o Photoshop automaticamente. Abra o arquivo manualmente: ${expositorResult.outputPath}`);
                          }
                        })
                      }
                    >
                      Abrir no Photoshop
                    </button>
                  )}
                  <button
                    type="button"
                    className="editor-btn secondary"
                    onClick={() => setShowExpositorModal(false)}
                  >
                    Fechar
                  </button>
                </div>
              </>
            ) : (
              <>
                <p>
                  Gera um PSD novo, de <strong>uma única página A3</strong>, para abrir no Photoshop CS6
                  e imprimir na EPSON L14150 com o modo <strong>“2x2 Pôster”</strong> do driver. O app
                  não divide o cartaz em quatro folhas nesta ação; o fatiamento continua sendo feito
                  pelo driver. <strong>O arquivo original não é alterado</strong> e o documento atual
                  continua aberto — a cópia já sai com as edições atuais aplicadas.
                </p>

                <div className="sk-mt-10" style={{ fontWeight: 600 }}>Resolução da cópia (PPI)</div>
                <div className="sk-two-col-grid sk-mt-10" style={{ gridTemplateColumns: '1fr 1fr 1fr' }}>
                  {EXPOSITOR_DRIVER_PPI_OPTIONS.map(ppiOption => (
                    <button
                      key={ppiOption}
                      type="button"
                      className={`editor-btn ${expositorPpi === ppiOption ? 'primary' : 'secondary'}`}
                      onClick={() => {
                        setExpositorPpi(ppiOption);
                        setExpositorConfirmCost(false);
                      }}
                    >
                      {ppiOption} PPI ({ppiOption / 2} DPI no expositor)
                    </button>
                  ))}
                </div>

                <div className="sk-mt-10" style={{ lineHeight: 1.7 }}>
                  <div>
                    Fonte: <strong className="sk-tabular">{art.canvas.width} × {art.canvas.height} px</strong>
                    {' '}({fmt(pxToMmAt(art.canvas.width, art.canvas.resolutionPpi))} × {fmt(pxToMmAt(art.canvas.height, art.canvas.resolutionPpi))} mm
                    a {art.canvas.resolutionPpi} PPI)
                  </div>
                  <div>
                    Alvo: <strong className="sk-tabular">{plan.targetCanvas.width} × {plan.targetCanvas.height} px</strong>
                    {' '}(297 × 420 mm a {plan.targetPpi} PPI) · Fator uniforme:{' '}
                    <strong className="sk-tabular">{plan.factor.toFixed(4)}</strong>
                  </div>
                  <div>
                    Arte resultante: <strong className="sk-tabular">{plan.scaledWidth} × {plan.scaledHeight} px</strong>
                    {' '}({fmt(pxToMmAt(plan.scaledWidth, plan.targetPpi))} × {fmt(pxToMmAt(plan.scaledHeight, plan.targetPpi))} mm)
                    {' · '}Margens brancas: <strong className="sk-tabular">{fmt(margins.horizontalMm)} mm</strong> de cada lado
                    {' · '}<strong className="sk-tabular">{fmt(margins.verticalMm)} mm</strong> em cima/embaixo — sem corte e sem distorção
                  </div>
                  <div>
                    Arquivo gerado: <strong>{copyName}</strong>
                  </div>
                  <div>
                    Textos e preços são redesenhados na resolução nova (nitidez real); fotos e fundos
                    raster são apenas reamostrados, sem detalhe novo. A preparação de impressão
                    (100%, sem ajuste à mídia) é gravada somente quando a folha gravada no arquivo é
                    A3 vertical; senão, o resultado traz o checklist manual.
                  </div>
                </div>

                {needsMarginConfirm && (
                  <label className="sk-mt-10" style={{ display: 'flex', gap: 8, alignItems: 'flex-start', lineHeight: 1.5 }}>
                    <input
                      type="checkbox"
                      checked={expositorConfirmMargins}
                      onChange={e => setExpositorConfirmMargins(e.target.checked)}
                    />
                    <span>
                      Entendo que esta arte não preenche o A3: as margens brancas passam de{' '}
                      {EXPOSITOR_DRIVER_MARGIN_CONFIRM_MM} mm e serão mantidas centradas (nada será
                      cortado, esticado ou preenchido).
                    </span>
                  </label>
                )}
                {needsCostConfirm && (
                  <label className="sk-mt-10" style={{ display: 'flex', gap: 8, alignItems: 'flex-start', lineHeight: 1.5 }}>
                    <input
                      type="checkbox"
                      checked={expositorConfirmCost}
                      onChange={e => setExpositorConfirmCost(e.target.checked)}
                    />
                    <span>
                      Entendo que 600 PPI gera um arquivo bem maior e mais demorado (artes com foto
                      podem passar de 100 MB) — é a opção de máxima resolução.
                    </span>
                  </label>
                )}

                <div className="sk-two-col-grid sk-mt-10">
                  <button
                    type="button"
                    className="editor-btn primary"
                    disabled={!canGenerate}
                    onClick={() => run(handlePrepareExpositorDriver)}
                  >
                    Gerar cópia do Expositor
                  </button>
                  <button
                    type="button"
                    className="editor-btn secondary"
                    onClick={() => setShowExpositorModal(false)}
                  >
                    Cancelar
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      );
    })()}

    {/* Modal do piloto de montagem em folha A4 (2026-12-12): prévia
        interativa + exportação da montagem em PSD separado. Módulo
        isolado (features/montagem); não toca no DOM de impressão
        (.print-only/.print-page), em window.print(), no Condutor, na
        conversão nem nos fluxos de salvamento. */}
    {showMontagem && imported && poster.artwork && (
      <div
        className="modal-backdrop"
        onMouseDown={e => {
          if (e.target === e.currentTarget) setShowMontagem(false);
        }}
      >
        <MontagemPreview
          artLabel={poster.artwork.source.fileName}
          artNaturalPx={{
            width: poster.artwork.canvas.width,
            height: poster.artwork.canvas.height,
          }}
          ppi={poster.artwork.canvas.resolutionPpi}
          artImageUrl={poster.artwork.originalPreview}
          onExport={handleExportMontagem}
          onExportCalibrationSheet={handleExportCalibrationSheet}
          onClose={() => setShowMontagem(false)}
        />
      </div>
    )}

    {/* Modal de Formato Personalizado */}
    {showCustomModal && (
      <div
        className="modal-backdrop"
        onMouseDown={e => {
          if (e.target === e.currentTarget) setShowCustomModal(false);
        }}
      >
        <form
          className="panel modal sk-lib-modal sk-confirm-modal"
          role="dialog"
          aria-modal="true"
          aria-label="Configurar Formato Personalizado"
          onSubmit={e => {
            e.preventDefault();
            const w = Math.max(50, Math.min(2000, Number(customWInput) || 148));
            const h = Math.max(50, Math.min(2000, Number(customHInput) || 210));
            handleSelectFormat('custom', customOrientInput, w, h);
            setShowCustomModal(false);
          }}
        >
          <h2 className="sk-confirm-title">Formato de Papel Personalizado</h2>
          <p className="sk-confirm-description">
            Configure as dimensões físicas da folha em milímetros (mm).
          </p>

          <div className="sk-two-col-grid">
            <label className="sk-modal-field-label">
              Largura (mm)
              <input
                type="number"
                min={50}
                max={2000}
                required
                className="editor-input sk-tabular"
                style={{ marginTop: 6 }}
                value={customWInput}
                onChange={e => setCustomWInput(e.target.value)}
              />
            </label>

            <label className="sk-modal-field-label">
              Altura (mm)
              <input
                type="number"
                min={50}
                max={2000}
                required
                className="editor-input sk-tabular"
                style={{ marginTop: 6 }}
                value={customHInput}
                onChange={e => setCustomHInput(e.target.value)}
              />
            </label>
          </div>

          <div style={{ marginTop: 14 }}>
            <span className="sk-modal-field-label" style={{ marginBottom: 6 }}>
              Orientação
            </span>
            <div className="sk-radio-row">
              <label className="sk-radio-option">
                <input
                  type="radio"
                  name="custom-orient"
                  checked={customOrientInput === 'portrait'}
                  onChange={() => setCustomOrientInput('portrait')}
                />
                Vertical (Retrato)
              </label>
              <label className="sk-radio-option">
                <input
                  type="radio"
                  name="custom-orient"
                  checked={customOrientInput === 'landscape'}
                  onChange={() => setCustomOrientInput('landscape')}
                />
                Horizontal (Paisagem)
              </label>
            </div>
          </div>

          <div className="toolbar sk-modal-actions">
            <button type="button" className="editor-btn subtle" onClick={() => setShowCustomModal(false)}>
              Cancelar
            </button>
            <button type="submit" className="editor-btn primary">
              Aplicar Formato
            </button>
          </div>
        </form>
      </div>
    )}

    {/* Modal de Confirmação Manual de Impressão */}
    {confirmationModal && (
      <div
        className="modal-backdrop"
        onMouseDown={e => {
          if (e.target === e.currentTarget) setConfirmationModal(null);
        }}
      >
        <div
          className="panel modal sk-lib-modal sk-confirm-modal"
          role="dialog"
          aria-modal="true"
          aria-label="Confirmar Impressão Física"
        >
          <h2 className="sk-confirm-title sk-confirm-title--primary">
            Confirmar Saída na Impressora
          </h2>
          <p className="sk-confirm-description">
            A impressão de <strong>"{confirmationModal.productName}"</strong> ({confirmationModal.formatLabel}) saiu corretamente na impressora física?
          </p>
          <div className="sk-modal-note">
            A confirmação manual do operador garante que apenas cartazes efetivamente impressos contem como confirmados no histórico.
          </div>
          <div className="toolbar sk-modal-actions">
            <button
              type="button"
              className="editor-btn subtle"
              onClick={() => setConfirmationModal(null)}
              title="Registrar apenas como 'Enviada' sem confirmar saída física"
            >
              Não Confirmar / Falha
            </button>
            <button
              type="button"
              className="editor-btn primary"
              onClick={() => {
                updatePrintHistoryStatus(confirmationModal.entryIds, 'confirmed');
                setConfirmationModal(null);
                setMessage(`Impressão de "${confirmationModal.productName}" confirmada pelo operador.`);
              }}
              title="Confirmar que o papel saiu corretamente da impressora"
            >
              Confirmar Impressão
            </button>
          </div>
        </div>
      </div>
    )}

    {/* Modal Reutilizável de Confirmação (Descarte / Backup ao Sobrescrever) */}
    <ConfirmModal
      request={confirmState?.request ?? null}
      onConfirm={() => resolveConfirm(true)}
      onCancel={() => resolveConfirm(false)}
    />

    {/* Modal de Conflito ao Exportar/Salvar PSD com o mesmo nome */}
    <PsdConflictModal
      request={psdConflictState?.request ?? null}
      onResolve={resolvePsdConflictModal}
    />

    {/* O painel de Histórico de Salvamento vive agora na gaveta lateral do
        editor (Etapa 2/D2) — ver o SaveHistoryPanel embutido no editor-layout. */}

    {/* Modal de Histórico (Fila de Produtos + Impressões) */}
    <PrintHistoryModal
      isOpen={showHistoryModal}
      onClose={() => setShowHistoryModal(false)}
      onOpenQueueItem={handleOpenProductQueueItem}
      onAddQueueItemToConductor={handleAddProductQueueItemToConductor}
    />

    {/* Modal de Atalhos de Teclado do Operador */}
    <ShortcutsModal isOpen={showShortcutsModal} onClose={() => setShowShortcutsModal(false)} />

    {/* Modal de Configurações */}
    <SettingsModal
      open={showSettingsModal}
      theme={theme}
      printerSheetA4={printerSheetA4}
      printMarginsMm={printMarginsMm}
      autoSaveEnabled={autoSaveEnabled}
      security={operationalSecurity}
      onClose={() => setShowSettingsModal(false)}
      onChangeTheme={setTheme}
      onChangeMargin={handlePrintMarginChange}
      onChangeAutoSave={handleToggleAutoSave}
      onChangeSecurity={handleUpdateOperationalSecurity}
    />

    <div className="print-only">
      {batchPrintPosters && batchPrintPosters.length > 0 ? (
        batchPrintPosters.map((p, i) => (
          <div className="print-page" key={i}>
            <PosterView
              poster={p}
              isPrint={true}
              formatConfig={p.formatConfig || batchPrintFormat || activeFormat}
              onRendered={handlePosterRendered}
            />
          </div>
        ))
      ) : (
        <div className="print-page">
          <PosterView
            poster={poster}
            isPrint={true}
            formatConfig={batchPrintFormat || activeFormat}
          />
        </div>
      )}
    </div>
  </div>;
}
