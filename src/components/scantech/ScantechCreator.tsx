import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { PosterView, type Poster } from '../editor/PosterView';
import { computeWholePriceAdjustment, hasInvertedPsdPriceParts, repairInvertedPsdArtwork } from '../editor/importedRenderer';
import { formatCentsBr } from '../../features/cartazes/presentation';
import { indexCartazes } from '../../features/cartazes/f7';
import { saveDocument } from '../../features/cartazes/storage';
import type { Cartaz, ImportedArtwork, ImportedLayerInfo, Library as LibraryData } from '../../features/cartazes/types';
import {
  applyValidityDateToLayerText,
  columnLetter,
  detectHeaderRowIndex,
  extractCampaignItemsFromSheet,
  formatIsoDateShortBr,
  parseExcelDateToIso,
  parseExcelPriceToCents,
  parseXlsx,
  suggestColumnMapping,
  type ColumnMapping,
  type ExcelWorkbook,
} from '../../features/ofertas/excel';
import { compareAlphabeticalPtBr, selectExcel } from '../../features/ofertas/service';
import type { PsdImportOfferContext } from '../../features/ofertas/types';
import { analyzePsd, buildArtwork, type PsdRoleMap } from '../../features/psd/importer';
import { readPsdByPath, selectPsd } from '../../features/psd/service';
import {
  isSamePsdPath,
  replacePathFileName,
  type PsdConflictRequest,
  type PsdConflictResolution,
} from '../../features/psd/exportFileName';
import {
  applyExcelToScantechCampaign,
  buildCartazFromScantechView,
  buildOutputPsdPath,
  buildOutputSkcartazPath,
  buildPrintableScantechPosters,
  buildScantechItemViews,
  chooseScantechExportFolder,
  chooseScantechPsdFolder,
  createScantechCampaign,
  detectPhotoshop,
  duplicateScantechCampaign,
  exportScantechPsds,
  extractLayerAdjustmentsFromArtwork,
  extractArtworkPartBounds,
  extractArtworkPartTransforms,
  extractArtworkOriginalTexts,
  linkCartazAndPsdToScantechItem,
  listScantechCampaigns,
  saveScantechCampaign,
  scanScantechPsdFolder,
  updateScantechCampaignSettings,
  updateScantechItemFields,
} from '../../features/scantech/service';
import {
  applyStandardToArtwork,
  computeScantechStandard,
} from '../../features/scantech/applyStandard';
import type {
  PhotoshopStatus,
  ScannedPsdEntry,
  ScantechCampaign,
  ScantechExportBatchResult,
  ScantechExportJob,
  ScantechItemStatus,
  ScantechItemView,
} from '../../features/scantech/types';

const PsdImport = lazy(() =>
  import('../library/PsdImport').then(module => ({ default: module.PsdImport }))
);

type Props = {
  libraryData: LibraryData | null;
  run: (action: () => Promise<void>) => void;
  onRefreshLibrary?: () => Promise<void>;
  onPrintBatch: (posters: Poster[]) => void;
  requestPsdConflict?: (request: PsdConflictRequest) => Promise<PsdConflictResolution>;
};

const money = (cents: number | null) =>
  cents === null || cents <= 0 ? '—' : `R$ ${formatCentsBr(cents)}`;

const nextWeekIso = () => {
  const d = new Date();
  d.setDate(d.getDate() + 5);
  return d.toISOString().slice(0, 10);
};

export function ScantechCreator({
  libraryData,
  run,
  onRefreshLibrary,
  onPrintBatch,
  requestPsdConflict,
}: Props) {
  const [campaigns, setCampaigns] = useState<ScantechCampaign[]>([]);
  const [loadErrors, setLoadErrors] = useState<string[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);

  const [photoshop, setPhotoshop] = useState<PhotoshopStatus | null>(null);
  const [scannedPsds, setScannedPsds] = useState<ScannedPsdEntry[]>([]);
  const [extraArtworks, setExtraArtworks] = useState<Map<string, ImportedArtwork>>(new Map());

  // Nova pasta Scantech
  const [newFolderName, setNewFolderName] = useState('');
  const [newGlobalStart, setNewGlobalStart] = useState('');
  const [newGlobalEnd, setNewGlobalEnd] = useState(nextWeekIso);

  // Importação Excel
  const [workbook, setWorkbook] = useState<ExcelWorkbook | null>(null);
  const [sheetIdx, setSheetIdx] = useState(0);
  const [headerRow, setHeaderRow] = useState(0);
  const [mapping, setMapping] = useState<ColumnMapping>({
    f7Col: 0,
    descriptionCol: 1,
    priceCol: 2,
    startDateCol: null,
    endDateCol: null,
  });

  // Importação / Mapeamento PSD
  const [psdOfferContext, setPsdOfferContext] = useState<PsdImportOfferContext | null>(null);
  const [mappingModalView, setMappingModalView] = useState<ScantechItemView | null>(null);
  const [manualLayers, setManualLayers] = useState<ImportedLayerInfo[]>([]);
  const [manualRoles, setManualRoles] = useState<PsdRoleMap>({});

  // Filtros e seleção na tabela
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'todos' | 'encontrados' | 'sem-psd' | 'inconsistentes' | 'exportados'>('todos');
  const [previewItemId, setPreviewItemId] = useState<string | null>(null);
  const [copiesByItemId, setCopiesByItemId] = useState<Record<string, number>>({});

  // Edição inline de preço e data individual
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [editPriceInput, setEditPriceInput] = useState('');
  const [editEndDateInput, setEditEndDateInput] = useState('');
  const [editCustomValidity, setEditCustomValidity] = useState('');

  // Relatório e formato de exportação
  const [exportReport, setExportReport] = useState<ScantechExportBatchResult | null>(null);
  const [exportFormat, setExportFormat] = useState<'both' | 'psd' | 'skcartaz'>('both');

  const libraryIndex = useMemo(() => indexCartazes(libraryData?.entries ?? []), [libraryData]);

  useEffect(() => {
    let mounted = true;
    detectPhotoshop()
      .then(status => {
        if (mounted) setPhotoshop(status);
      })
      .catch(err => {
        if (mounted) setLoadErrors(prev => [...prev, String(err)]);
      });
    listScantechCampaigns()
      .then(res => {
        if (!mounted) return;
        setCampaigns(res.campaigns);
        setLoadErrors(res.errors);
        if (res.campaigns.length > 0) {
          const first = res.campaigns.find(c => !c.archived) ?? res.campaigns[0];
          setActiveId(first.id);
        }
      })
      .catch(err => {
        if (mounted) setLoadErrors([String(err)]);
      });
    return () => {
      mounted = false;
    };
  }, []);

  const activeCampaign = useMemo(
    () => campaigns.find(c => c.id === activeId) ?? null,
    [campaigns, activeId]
  );

  // Carrega PSDs da pasta de referência quando ativa
  useEffect(() => {
    if (!activeCampaign?.psdSourceFolder) {
      setScannedPsds([]);
      return;
    }
    let mounted = true;
    scanScantechPsdFolder(activeCampaign.psdSourceFolder)
      .then(entries => {
        if (mounted) setScannedPsds(entries);
      })
      .catch(() => {
        if (mounted) setScannedPsds([]);
      });
    return () => {
      mounted = false;
    };
  }, [activeCampaign?.psdSourceFolder]);

  const persistUpdate = async (updated: ScantechCampaign) => {
    const saved = await saveScantechCampaign(updated);
    setCampaigns(prev => {
      const idx = prev.findIndex(c => c.id === saved.id);
      if (idx === -1) return [saved, ...prev];
      const next = [...prev];
      next[idx] = saved;
      return next;
    });
    return saved;
  };

  const handleCreateCampaign = async () => {
    const created = createScantechCampaign(
      newFolderName || 'Ofertas Scantech',
      newGlobalEnd,
      newGlobalStart || null
    );
    const saved = await persistUpdate(created);
    setActiveId(saved.id);
    setNewFolderName('');
  };

  const handleDuplicateCampaign = async () => {
    if (!activeCampaign) return;
    const copy = duplicateScantechCampaign(activeCampaign);
    const saved = await persistUpdate(copy);
    setActiveId(saved.id);
  };

  const handleChoosePsdSourceFolder = async () => {
    if (!activeCampaign) return;
    const folder = await chooseScantechPsdFolder();
    if (!folder) return;
    const entries = await scanScantechPsdFolder(folder);
    setScannedPsds(entries);
    const updated = updateScantechCampaignSettings(activeCampaign, { psdSourceFolder: folder });
    await persistUpdate(updated);
  };

  const handleChooseExportFolder = async () => {
    if (!activeCampaign) return;
    const folder = await chooseScantechExportFolder();
    if (!folder) return;
    const updated = updateScantechCampaignSettings(activeCampaign, { exportFolder: folder });
    await persistUpdate(updated);
  };

  const handleOpenExcel = async () => {
    const selected = await selectExcel();
    if (!selected) return;
    const wb = parseXlsx(selected.buffer, selected.name);
    setWorkbook(wb);
    setSheetIdx(0);
    const initialSheet = wb.sheets[0];
    const autoHeader = initialSheet ? detectHeaderRowIndex(initialSheet.rows) : 0;
    setHeaderRow(autoHeader);
    const headers = initialSheet?.rows[autoHeader] ?? [];
    setMapping(suggestColumnMapping(headers));
  };

  const activeSheet = workbook?.sheets[sheetIdx] ?? null;

  const extractionPreview = useMemo(() => {
    if (!activeSheet) return null;
    return extractCampaignItemsFromSheet(activeSheet, headerRow, mapping);
  }, [activeSheet, headerRow, mapping]);

  const handleConfirmExcelImport = async () => {
    if (!activeCampaign || !workbook || !activeSheet || !extractionPreview) return;
    const updated = applyExcelToScantechCampaign(
      activeCampaign,
      extractionPreview,
      libraryIndex,
      scannedPsds,
      {
        fileName: workbook.fileName,
        sheetName: activeSheet.name,
        headerRowIndex: headerRow,
        mapping,
      }
    );
    await persistUpdate(updated);
    setWorkbook(null);
  };

  const itemViews = useMemo(() => {
    if (!activeCampaign) return [];
    return buildScantechItemViews(activeCampaign, libraryIndex, extraArtworks)
      .map(v =>
        // Piloto Scantech: com o padrão aplicado, TODOS os consumidores
        // (prévia, fila, job, .skcartaz) leem a arte derivada — conjunto
        // do padrão mesclado por baixo dos ajustes manuais das partes.
        v.item.appliedStandard && v.artwork
          ? { ...v, artwork: applyStandardToArtwork(v.artwork, v.item.appliedStandard) }
          : v
      )
      .sort(
        (a, b) =>
          compareAlphabeticalPtBr(a.item.description, b.item.description) ||
          compareAlphabeticalPtBr(a.item.f7, b.item.f7)
      );
  }, [activeCampaign, libraryIndex, extraArtworks]);

  const filteredViews = useMemo(() => {
    const q = searchQuery.trim().toLocaleLowerCase('pt-BR');
    return itemViews.filter(v => {
      if (q && !`${v.item.f7} ${v.item.description}`.toLocaleLowerCase('pt-BR').includes(q)) {
        return false;
      }
      if (statusFilter === 'encontrados') return v.canExport || v.item.status === 'exportado';
      if (statusFilter === 'sem-psd') return v.item.status === 'sem-psd' || !v.item.sourcePsdPath;
      if (statusFilter === 'inconsistentes') {
        return v.item.status === 'inconsistente' || v.item.status === 'erro-exportacao' || v.blockingReasons.length > 0;
      }
      if (statusFilter === 'exportados') return v.item.status === 'exportado';
      return true;
    });
  }, [itemViews, searchQuery, statusFilter]);

  const selectedView = useMemo(() => {
    if (previewItemId) {
      const found = itemViews.find(v => v.item.id === previewItemId);
      if (found) return found;
    }
    return itemViews.find(v => v.artwork) ?? itemViews[0] ?? null;
  }, [itemViews, previewItemId]);

  const counts = useMemo(() => {
    const total = itemViews.length;
    const ready = itemViews.filter(v => v.canExport).length;
    const missingPsd = itemViews.filter(v => !v.item.sourcePsdPath || !v.item.wholeLayerId || !v.item.fractionLayerId).length;
    const inconsistent = itemViews.filter(v => v.item.issues.length > 0 || v.hasInvertedLayers || v.item.status === 'erro-exportacao').length;
    const exported = itemViews.filter(v => v.item.status === 'exportado').length;
    return { total, ready, missingPsd, inconsistent, exported };
  }, [itemViews]);

  const printableViews = useMemo(
    () => itemViews.filter(view => view.canExport && Boolean(view.artwork)),
    [itemViews]
  );

  const setCopies = (itemId: string, value: string) => {
    const copies = Math.max(1, Math.min(999, Number.parseInt(value, 10) || 1));
    setCopiesByItemId(previous => ({ ...previous, [itemId]: copies }));
  };

  const ensureArtworkLoaded = async (view: ScantechItemView): Promise<ImportedArtwork | null> => {
    if (view.artwork) return view.artwork;
    if (!view.item.sourcePsdPath) return null;
    try {
      const psdData = await readPsdByPath(view.item.sourcePsdPath);
      const analysis = await analyzePsd(psdData.buffer, psdData.name, psdData.path);
      const roles: PsdRoleMap = {
        whole: view.item.wholeLayerId ?? analysis.suggested.whole ?? undefined,
        fraction: view.item.fractionLayerId ?? analysis.suggested.fraction ?? undefined,
        decimal: view.item.decimalLayerId ?? analysis.suggested.decimal ?? undefined,
        fractionRule: view.item.fractionRuleLayerId ?? analysis.suggested.fractionRule ?? undefined,
        validity: view.item.validityLayerId ?? analysis.suggested.validity ?? undefined,
      };
      if (roles.whole && roles.fraction) {
        let built = buildArtwork(analysis, roles, analysis.templateSuggested);
        if (hasInvertedPsdPriceParts(built)) {
          built = repairInvertedPsdArtwork(built).artwork;
        }
        setExtraArtworks(prev => {
          const next = new Map(prev);
          next.set(view.item.id, built);
          return next;
        });
        return built;
      }
    } catch (err) {
      console.warn(`Não foi possível carregar arte para ${view.item.f7}:`, err);
    }
    return null;
  };

  useEffect(() => {
    if (selectedView && !selectedView.artwork && selectedView.item.sourcePsdPath) {
      void ensureArtworkLoaded(selectedView);
    }
  }, [selectedView?.item.id, selectedView?.item.sourcePsdPath, selectedView?.artwork]);

  const handlePrintSingle = async (view: ScantechItemView) => {
    if (view.realErrors.length > 0) {
      throw new Error(`Impressão bloqueada (F7 ${view.item.f7 || '—'}): ${view.realErrors.join('; ')}`);
    }
    if (view.widthWarning && !view.isVisuallyApproved) {
      throw new Error(
        `Alerta de largura no produto F7 ${view.item.f7 || '—'}: o preço programado ultrapassa os limites originais. Confira a prévia visual e clique em "Aprovar composição visual" antes de imprimir.`
      );
    }
    let artwork = view.artwork;
    if (!artwork) {
      artwork = await ensureArtworkLoaded(view);
    }
    if (!artwork) {
      throw new Error(
        `Não foi possível carregar o arquivo .psd vinculado a este cartaz para impressão.`
      );
    }
    const viewWithArtwork: ScantechItemView = { ...view, artwork };
    const { posters, blockedViews } = buildPrintableScantechPosters([viewWithArtwork], copiesByItemId);
    if (blockedViews.length > 0 || posters.length === 0) {
      throw new Error(`Não foi possível gerar a impressão para o produto selecionado.`);
    }
    onPrintBatch(posters);
  };

  const handlePrintSelected = async () => {
    const selected = itemViews.filter(view => view.item.selected);
    if (selected.length === 0) {
      throw new Error('Nenhum cartaz selecionado. Marque ao menos um produto na tabela para imprimir.');
    }

    const withRealErrors = selected.filter(v => v.realErrors.length > 0);
    if (withRealErrors.length > 0) {
      const summary = withRealErrors
        .slice(0, 3)
        .map(b => `F7 ${b.item.f7 || '—'}: ${b.realErrors.join(', ')}`)
        .join('; ');
      const more = withRealErrors.length > 3 ? ` e mais ${withRealErrors.length - 3} item(ns)` : '';
      throw new Error(
        `Existem ${withRealErrors.length} produto(s) com erros de dados impedindo a impressão (${summary}${more}). Corrija ou desmarque esses itens para prosseguir.`
      );
    }

    const withUnapprovedWidth = selected.filter(v => Boolean(v.widthWarning) && !v.isVisuallyApproved);
    if (withUnapprovedWidth.length > 0) {
      const summary = withUnapprovedWidth
        .slice(0, 3)
        .map(b => `F7 ${b.item.f7 || '—'}`)
        .join(', ');
      const more = withUnapprovedWidth.length > 3 ? ` e mais ${withUnapprovedWidth.length - 3} produto(s)` : '';
      throw new Error(
        `Os produtos (${summary}${more}) possuem alerta de largura e necessitam de conferência da prévia e aprovação da composição visual antes de imprimir em lote.`
      );
    }

    // Carrega artworks sob demanda para qualquer item que ainda não tenha
    const loadedViews = await Promise.all(
      selected.map(async v => {
        if (v.artwork) return v;
        const art = await ensureArtworkLoaded(v);
        return { ...v, artwork: art };
      })
    );

    const missingArt = loadedViews.filter(v => !v.artwork);
    if (missingArt.length > 0) {
      throw new Error(
        `Não foi possível carregar a arte PSD de ${missingArt.length} produto(s). Verifique se os arquivos .psd originais existem no computador.`
      );
    }

    const { posters, blockedViews } = buildPrintableScantechPosters(loadedViews, copiesByItemId);
    if (posters.length === 0 || blockedViews.length > 0) {
      throw new Error('Nenhum cartaz pronto para impressão na seleção.');
    }
    onPrintBatch(posters);
  };

  const handleSelectDirectPsdForItem = async (view: ScantechItemView) => {
    if (!activeCampaign) return;
    const selected = await selectPsd();
    if (!selected) return;
    const analysis = await analyzePsd(selected.buffer, selected.name, selected.path);
    const roles = analysis.suggested;
    let builtArtwork: ImportedArtwork | null = null;
    if (roles.whole && roles.fraction) {
      try {
        builtArtwork = buildArtwork(analysis, roles, analysis.templateSuggested);
      } catch {
        builtArtwork = null;
      }
    }
    if (builtArtwork) {
      setExtraArtworks(prev => {
        const next = new Map(prev);
        next.set(view.item.id, builtArtwork!);
        return next;
      });
    }
    const updated = updateScantechItemFields(activeCampaign, view.item.id, {
      sourcePsdPath: selected.path,
      sourcePsdName: selected.name,
      wholeLayerId: roles.whole ?? null,
      fractionLayerId: roles.fraction ?? null,
      decimalLayerId: roles.decimal ?? null,
      fractionRuleLayerId: roles.fractionRule ?? null,
      validityLayerId: roles.validity ?? null,
      originalValidityText: analysis.metadata.validityText || null,
    });
    await persistUpdate(updated);
    setPreviewItemId(view.item.id);
  };

  const handleAssignScannedPsd = async (view: ScantechItemView, psdPath: string) => {
    if (!activeCampaign) return;
    const psdData = await readPsdByPath(psdPath);
    const analysis = await analyzePsd(psdData.buffer, psdData.name, psdData.path);
    const roles = analysis.suggested;
    let builtArtwork: ImportedArtwork | null = null;
    if (roles.whole && roles.fraction) {
      try {
        builtArtwork = buildArtwork(analysis, roles, analysis.templateSuggested);
      } catch {
        builtArtwork = null;
      }
    }
    if (builtArtwork) {
      setExtraArtworks(prev => {
        const next = new Map(prev);
        next.set(view.item.id, builtArtwork!);
        return next;
      });
    }
    const updated = updateScantechItemFields(activeCampaign, view.item.id, {
      sourcePsdPath: psdData.path,
      sourcePsdName: psdData.name,
      wholeLayerId: roles.whole ?? null,
      fractionLayerId: roles.fraction ?? null,
      decimalLayerId: roles.decimal ?? null,
      fractionRuleLayerId: roles.fractionRule ?? null,
      validityLayerId: roles.validity ?? null,
      originalValidityText: analysis.metadata.validityText || null,
    });
    await persistUpdate(updated);
    setPreviewItemId(view.item.id);
  };

  const handleOpenManualMapping = async (view: ScantechItemView) => {
    let layers = view.artwork?.layers ?? [];
    if (layers.length === 0 && view.item.sourcePsdPath) {
      const psdData = await readPsdByPath(view.item.sourcePsdPath);
      const analysis = await analyzePsd(psdData.buffer, psdData.name, psdData.path);
      layers = analysis.layers;
    }
    setManualLayers(layers);
    setManualRoles({
      whole: view.item.wholeLayerId ?? undefined,
      fraction: view.item.fractionLayerId ?? undefined,
      decimal: view.item.decimalLayerId ?? undefined,
      fractionRule: view.item.fractionRuleLayerId ?? undefined,
      validity: view.item.validityLayerId ?? undefined,
    });
    setMappingModalView(view);
  };

  const handleSaveManualMapping = async () => {
    if (!activeCampaign || !mappingModalView) return;
    const valLayer = manualLayers.find(l => l.id === manualRoles.validity);
    const updated = updateScantechItemFields(activeCampaign, mappingModalView.item.id, {
      wholeLayerId: manualRoles.whole ?? null,
      fractionLayerId: manualRoles.fraction ?? null,
      decimalLayerId: manualRoles.decimal ?? null,
      fractionRuleLayerId: manualRoles.fractionRule ?? null,
      validityLayerId: manualRoles.validity ?? null,
      originalValidityText: valLayer?.text ?? mappingModalView.item.originalValidityText,
    });
    await persistUpdate(updated);
    setMappingModalView(null);
  };

  const handleInvertReaisCentavos = async (view: ScantechItemView) => {
    if (!activeCampaign) return;
    if (view.item.cartazPath) {
      const libEntry = libraryIndex.find(
        e => e.path.toLowerCase() === view.item.cartazPath?.toLowerCase()
      );
      if (libEntry && libEntry.document.layout.template === 'imported-psd') {
        const { artwork, correctedPriceCents } = repairInvertedPsdArtwork(
          libEntry.document.layout.artwork
        );
        const fixedDoc: Cartaz = {
          ...libEntry.document,
          product: {
            ...libEntry.document.product,
            priceCents: correctedPriceCents ?? libEntry.document.product.priceCents,
          },
          layout: {
            ...libEntry.document.layout,
            artwork,
          },
          metadata: {
            ...libEntry.document.metadata,
            updatedAt: new Date().toISOString(),
          },
        };
        await saveDocument(libEntry.path, fixedDoc, true);
        if (onRefreshLibrary) await onRefreshLibrary();
      }
    }
    const updated = updateScantechItemFields(activeCampaign, view.item.id, {
      wholeLayerId: view.item.fractionLayerId,
      fractionLayerId: view.item.wholeLayerId,
    });
    await persistUpdate(updated);
  };

  const handlePsdImportedFromModal = async (path: string, savedDocument: Cartaz) => {
    if (!activeCampaign || !psdOfferContext) return;
    const sourcePsdPath =
      savedDocument.layout.template === 'imported-psd'
        ? savedDocument.layout.artwork.source.sourcePath ?? null
        : null;
    const updated = linkCartazAndPsdToScantechItem(
      activeCampaign,
      psdOfferContext.offerItemId,
      path,
      savedDocument,
      sourcePsdPath
    );
    await persistUpdate(updated);
    if (onRefreshLibrary) await onRefreshLibrary();
    setPreviewItemId(psdOfferContext.offerItemId);
  };

  const handleStartEditRow = (view: ScantechItemView) => {
    setEditingItemId(view.item.id);
    setEditPriceInput(formatCentsBr(view.item.priceCents));
    setEditEndDateInput(view.item.endDateIso ?? '');
    setEditCustomValidity(view.item.customValidityText ?? '');
  };

  const handleSaveRowEdits = async (itemId: string) => {
    if (!activeCampaign) return;
    const priceCents = parseExcelPriceToCents(editPriceInput);
    const endDateIso = editEndDateInput.trim() ? parseExcelDateToIso(editEndDateInput.trim()) : null;
    const updated = updateScantechItemFields(activeCampaign, itemId, {
      priceCents,
      endDateIso,
      customValidityText: editCustomValidity.trim() || null,
    });
    await persistUpdate(updated);
    setEditingItemId(null);
  };

  const runDirectExport = async (targetViews: ScantechItemView[]) => {
    if (!activeCampaign) return;
    let exportFolder = activeCampaign.exportFolder;
    if (!exportFolder) {
      exportFolder = await chooseScantechExportFolder();
      if (!exportFolder) return;
    }

    const blocked = targetViews.filter(v => !v.canExport);
    if (blocked.length > 0 && blocked.length === targetViews.length) {
      const sampleReason = blocked[0].blockingReasons.join('; ');
      throw new Error(
        `Exportação bloqueada: todos os itens selecionados possuem inconsistências (Ex.: F7 ${blocked[0].item.f7}: ${sampleReason}).`
      );
    }

    const readyViews = targetViews.filter(v => v.canExport);
    const shouldExportPsd = exportFormat === 'both' || exportFormat === 'psd';
    const shouldExportSkcartaz = exportFormat === 'both' || exportFormat === 'skcartaz';

    const rawJobs: ScantechExportJob[] = shouldExportPsd
      ? readyViews.map(v => {
          const adjustment = v.artwork ? computeWholePriceAdjustment(v.artwork, v.wholeValue) : null;
          return {
            itemId: v.item.id,
            f7: v.item.f7,
            description: v.item.description,
            sourcePsdPath: v.item.sourcePsdPath!,
            outputPsdPath: buildOutputPsdPath(exportFolder!, v.item),
            wholeLayerId: v.item.wholeLayerId!,
            fractionLayerId: v.item.fractionLayerId!,
            decimalLayerId: v.item.decimalLayerId,
            fractionRuleLayerId: v.item.fractionRuleLayerId,
            validityLayerId: v.item.validityLayerId,
            wholeValue: v.wholeValue,
            fractionValue: v.fractionValue,
            validityText: v.resolvedValidityText,
            rotateDeltaDeg: adjustment?.rotateDeltaDeg ?? 0,
            skewDeltaDeg: adjustment?.skewDeltaDeg ?? 0,
            safeLeftLimit: adjustment?.safeLeftLimit ?? 42,
            safeRightLimit: adjustment?.safeRightLimit ?? 0,
            horizontalScale: adjustment?.horizontalScale ?? 1,
            normalizedTransform: adjustment?.normalized ? adjustment.normalizedTransform : null,
            // Ajustes manuais do editor (rotação/escala/posição por camada):
            // mesma extração da exportação individual — sem isto o lote
            // exportava o PSD sem as transformações que o usuário fez.
            layerAdjustments: v.artwork ? extractLayerAdjustmentsFromArtwork(v.artwork) : undefined,
            // Geometria ORIGINAL do artwork (L-01, 2026-12-10): a trava de
            // segurança e a base do fit do lote usam a mesma referência da
            // exportação individual, não os bounds assados do PSD-fonte.
            artworkBounds: v.artwork ? extractArtworkPartBounds(v.artwork) : undefined,
            artworkTransforms: v.artwork ? extractArtworkPartTransforms(v.artwork) : undefined,
            artworkOriginalTexts: v.artwork ? extractArtworkOriginalTexts(v.artwork) : undefined,
            titleLayerId: v.artwork?.templateParts?.find(part => part.role === 'title')?.layerId ?? null,
            complementLayerId: v.artwork?.templateParts?.find(part => part.role === 'complement')?.layerId ?? null,
            allowSamePath: false,
            // Piloto Scantech: marcador + sombra do conjunto aplicado ao
            // item (os ajustes já viajam mesclados em layerAdjustments,
            // extraídos da arte derivada — ver itemViews).
            standardProfile: v.item.appliedStandard ? 'scantech-v1' : null,
            standardShadow: v.item.appliedStandard?.shadow ?? null,
            boxLayerIds: {
              whole: v.artwork?.boxParts?.find(part => part.role === 'boxWhole')?.layerId ?? null,
              fraction: v.artwork?.boxParts?.find(part => part.role === 'boxFraction')?.layerId ?? null,
              decimal: v.artwork?.boxParts?.find(part => part.role === 'boxDecimal')?.layerId ?? null,
              fractionRule: v.artwork?.boxParts?.find(part => part.role === 'boxFractionRule')?.layerId ?? null,
            },
          };
        })
      : [];

    const jobs: ScantechExportJob[] = [];
    if (shouldExportPsd && rawJobs.length > 0) {
      const usedDestPaths = new Set<string>();
      let applyAllReplace = false;
      for (const candidateJob of rawJobs) {
        let nextJob = { ...candidateJob };
        const sameAsSource = isSamePsdPath(nextJob.outputPsdPath, nextJob.sourcePsdPath);
        const duplicateDest = usedDestPaths.has(nextJob.outputPsdPath.toLowerCase());
        if (sameAsSource || duplicateDest) {
          if (applyAllReplace) {
            nextJob.allowSamePath = sameAsSource;
          } else if (requestPsdConflict) {
            const targetFileName = nextJob.outputPsdPath.split(/[\\/]/).pop() || 'cartaz.psd';
            const res = await requestPsdConflict({
              currentFileName: targetFileName,
              destinationPath: nextJob.outputPsdPath,
              isSameAsSource: sameAsSource,
              allowApplyAll: rawJobs.length > 1,
            });
            if (res.action === 'cancel') {
              continue;
            }
            if (res.action === 'replace') {
              nextJob.allowSamePath = sameAsSource;
              if (res.applyAll) applyAllReplace = true;
            } else if (res.action === 'rename') {
              nextJob.outputPsdPath = replacePathFileName(nextJob.outputPsdPath, res.newFileName);
              nextJob.allowSamePath = isSamePsdPath(nextJob.outputPsdPath, nextJob.sourcePsdPath);
            }
          }
        }
        usedDestPaths.add(nextJob.outputPsdPath.toLowerCase());
        jobs.push(nextJob);
      }
    }

    let batchResult: ScantechExportBatchResult;
    if (shouldExportPsd && jobs.length > 0) {
      batchResult = await exportScantechPsds(jobs);
    } else {
      batchResult = {
        photoshopVersion: null,
        results: readyViews.map(v => ({
          itemId: v.item.id,
          f7: v.item.f7,
          ok: true,
          outputPsdPath: buildOutputPsdPath(exportFolder!, v.item),
          error: null,
          warnings: [],
          wholeApplied: v.wholeValue,
          fractionApplied: v.fractionValue,
          validityApplied: v.resolvedValidityText,
          horizontalScaleApplied: 1,
          normalizedTransform: false,
          fileSize: null,
        })),
      };
    }

    // Exportação em formato nativo .skcartaz
    const skcartazErrors = new Map<string, string>();
    const skcartazPaths = new Map<string, string>();
    if (shouldExportSkcartaz) {
      for (const view of readyViews) {
        try {
          const cartazDoc = buildCartazFromScantechView(view);
          const outSkPath = buildOutputSkcartazPath(exportFolder!, view.item);
          await saveDocument(outSkPath, cartazDoc, true);
          skcartazPaths.set(view.item.id, outSkPath);
        } catch (err) {
          skcartazErrors.set(view.item.id, String(err));
        }
      }
      if (onRefreshLibrary) {
        await onRefreshLibrary();
      }
    }

    setExportReport(batchResult);

    const resultById = new Map(batchResult.results.map(r => [r.itemId, r]));
    const now = new Date().toISOString();
    const updatedCampaign: ScantechCampaign = {
      ...activeCampaign,
      exportFolder,
      updatedAt: now,
      items: activeCampaign.items.map(item => {
        const res = resultById.get(item.id);
        const skPath = skcartazPaths.get(item.id);
        const skErr = skcartazErrors.get(item.id);
        const psdOk = !shouldExportPsd || (res && res.ok);
        const skOk = !shouldExportSkcartaz || !skErr;

        if (psdOk && skOk) {
          return {
            ...item,
            status: 'exportado' as ScantechItemStatus,
            exportedPsdPath: shouldExportPsd && res?.outputPsdPath ? res.outputPsdPath : item.exportedPsdPath,
            cartazPath: skPath || item.cartazPath,
            exportedAt: now,
            exportError: null,
          };
        }
        return {
          ...item,
          status: 'erro-exportacao' as ScantechItemStatus,
          exportError: (shouldExportPsd && res && !res.ok ? res.error : null) || skErr || 'Erro ao exportar.',
        };
      }),
    };
    await persistUpdate(updatedCampaign);
  };

  const visibleCampaigns = useMemo(
    () =>
      campaigns
        .filter(c => (showArchived ? true : !c.archived))
        .sort((a, b) => compareAlphabeticalPtBr(a.name, b.name) || b.globalEndDate.localeCompare(a.globalEndDate)),
    [campaigns, showArchived]
  );

  return (
    <div className="offers-module scantech-module">
      {/* Banner de Motor de Exportação PSD */}
      <div
        className="import-warning"
        style={{
          marginBottom: 14,
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 12,
        }}
        role="status"
      >
        <div>
          <strong>Exportação PSD:</strong> Modo Direto (ag-psd nativo, geração sem executar o Photoshop).
          {photoshop?.available && (
            <span style={{ marginLeft: 8, opacity: 0.9 }}>
              · {photoshop.productName} detectado (disponível para conferência manual opcional).
            </span>
          )}
        </div>
        {photoshop?.available ? (
          <span style={{ fontSize: '0.85rem', color: '#2e7d32' }}>✓ Photoshop CS6 pronto para conferência</span>
        ) : (
          <span style={{ fontSize: '0.85rem' }}>Geração 100% autônoma ativa</span>
        )}
      </div>

      {loadErrors.map((err, idx) => (
        <p key={idx} className="error-text" role="alert">
          {err}
        </p>
      ))}

      <div className="offers-layout">
        {/* Coluna Esquerda: Pastas de Ofertas Scantech */}
        <aside className="panel offers-sidebar">
          <h2>Pastas Scantech</h2>
          <p>Campanhas para atualização de preço, validade, impressão direta e exportação PSD editável.</p>

          <div className="offers-create-box">
            <label>
              Nome da campanha Scantech
              <input
                maxLength={80}
                placeholder="Ex.: Oferta Scantech Fim de Semana"
                value={newFolderName}
                onChange={e => setNewFolderName(e.target.value)}
              />
            </label>
            <label>
              Validade global (ATÉ)
              <input
                type="date"
                value={newGlobalEnd}
                onChange={e => setNewGlobalEnd(e.target.value)}
              />
            </label>
            <label>
              Data inicial global (opcional)
              <input
                type="date"
                value={newGlobalStart}
                onChange={e => setNewGlobalStart(e.target.value)}
              />
            </label>
            <button onClick={() => run(handleCreateCampaign)}>+ Criar pasta Scantech</button>
          </div>

          <div className="offers-filter-bar">
            <label className="checkbox-inline">
              <input
                type="checkbox"
                checked={showArchived}
                onChange={e => setShowArchived(e.target.checked)}
              />
              Mostrar arquivadas
            </label>
          </div>

          <div className="offers-folder-list" role="list">
            {visibleCampaigns.length === 0 ? (
              <p className="empty">Nenhuma pasta Scantech criada ainda.</p>
            ) : (
              visibleCampaigns.map(c => (
                <button
                  key={c.id}
                  type="button"
                  className={`offers-folder-card ${c.id === activeId ? 'active' : ''}`}
                  onClick={() => setActiveId(c.id)}
                >
                  <div>
                    <strong>{c.name}</strong>
                    <small>
                      Validade até {formatIsoDateShortBr(c.globalEndDate)} · {c.items.length} itens
                    </small>
                  </div>
                  {c.archived && <span className="badge">Arquivada</span>}
                </button>
              ))
            )}
          </div>
        </aside>

        {/* Área Principal da Campanha Scantech */}
        <section className="panel offers-main">
          {!activeCampaign ? (
            <div className="empty-state">
              <h2>Criar Cartaz Scantech</h2>
              <p>
                Crie ou selecione uma pasta Scantech à esquerda para importar planilhas Excel, localizar artes PSD e exportar novos arquivos .psd editáveis pelo Photoshop.
              </p>
            </div>
          ) : (
            <>
              <div className="offers-header">
                <div>
                  <h2>{activeCampaign.name}</h2>
                  <p>
                    Validade global:{' '}
                    <strong>
                      OFERTA VÁLIDA ATÉ {formatIsoDateShortBr(activeCampaign.globalEndDate)}
                    </strong>{' '}
                    ({activeCampaign.globalEndDate})
                    {activeCampaign.sourceExcel && (
                      <span>
                        {' '}
                        · Planilha: <code>{activeCampaign.sourceExcel.fileName}</code> (
                        {activeCampaign.sourceExcel.sheetName})
                      </span>
                    )}
                  </p>
                </div>
                <div className="toolbar">
                  <button onClick={() => run(handleOpenExcel)}>Importar Excel (.xlsx, .xls)</button>
                  <button className="subtle" onClick={() => run(handleChoosePsdSourceFolder)}>
                    Pasta PSDs ({scannedPsds.length})
                  </button>
                  <button className="subtle" onClick={() => run(handleChooseExportFolder)}>
                    Pasta de Saída
                  </button>
                  <button className="subtle" onClick={() => run(handleDuplicateCampaign)}>
                    Duplicar
                  </button>
                </div>
              </div>

              {/* Barra de Configuração Global de Validade e Pastas */}
              <div
                className="import-warning"
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
                  gap: 12,
                  alignItems: 'end',
                  marginBottom: 14,
                }}
              >
                <label style={{ margin: 0 }}>
                  Validade global da campanha (ATÉ)
                  <input
                    type="date"
                    value={activeCampaign.globalEndDate}
                    onChange={e => {
                      const val = e.target.value;
                      if (/^\d{4}-\d{2}-\d{2}$/.test(val)) {
                        run(async () => {
                          await persistUpdate(
                            updateScantechCampaignSettings(activeCampaign, { globalEndDate: val })
                          );
                        });
                      }
                    }}
                  />
                </label>
                <div>
                  <small style={{ display: 'block', fontWeight: 600 }}>Pasta de PSDs de origem:</small>
                  <code style={{ fontSize: 11, wordBreak: 'break-all' }}>
                    {activeCampaign.psdSourceFolder ? activeCampaign.psdSourceFolder.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/i, '') : 'Biblioteca local (.skcartaz) / Seleção manual'}
                  </code>
                </div>
                <div>
                  <small style={{ display: 'block', fontWeight: 600 }}>Pasta de exportação PSD:</small>
                  <code style={{ fontSize: 11, wordBreak: 'break-all' }}>
                    {activeCampaign.exportFolder ? activeCampaign.exportFolder.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/i, '') : 'Solicitar ao exportar'}
                  </code>
                </div>
              </div>

              {/* Resumo de Indicadores */}
              <div className="offers-stats">
                <div className="stat-card">
                  <span>Total na planilha</span>
                  <strong>{counts.total}</strong>
                </div>
                <div className="stat-card">
                  <span>Prontos p/ exportar</span>
                  <strong className="success">{counts.ready}</strong>
                </div>
                <div className="stat-card">
                  <span>Sem PSD / Camadas</span>
                  <strong className={counts.missingPsd > 0 ? 'error-text' : ''}>{counts.missingPsd}</strong>
                </div>
                <div className="stat-card">
                  <span>Com inconsistências</span>
                  <strong className={counts.inconsistent > 0 ? 'error-text' : ''}>
                    {counts.inconsistent}
                  </strong>
                </div>
                <div className="stat-card">
                  <span>PSDs exportados</span>
                  <strong>{counts.exported}</strong>
                </div>
              </div>

              {/* Barra de Filtros e Exportação em Lote */}
              <div
                className="offers-controls-row"
                style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', margin: '12px 0' }}
              >
                <input
                  type="search"
                  placeholder="Buscar por código F7 ou descrição…"
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  style={{ flex: '1 1 220px' }}
                />
                <select
                  value={statusFilter}
                  onChange={e => setStatusFilter(e.target.value as typeof statusFilter)}
                >
                  <option value="todos">Todos os produtos ({counts.total})</option>
                  <option value="encontrados">Encontrados / Prontos ({counts.ready})</option>
                  <option value="sem-psd">Não encontrados / Sem PSD ({counts.missingPsd})</option>
                  <option value="inconsistentes">Com inconsistências ({counts.inconsistent})</option>
                  <option value="exportados">Exportados ({counts.exported})</option>
                </select>
                <button
                  type="button"
                  className="subtle"
                  onClick={() =>
                    run(async () => {
                      const next = activeCampaign.items.reduce((campaign, item) => {
                        return updateScantechItemFields(campaign, item.id, { selected: true });
                      }, activeCampaign);
                      await persistUpdate(next);
                    })
                  }
                >
                  Selecionar todos
                </button>
                <button
                  type="button"
                  className="subtle"
                  disabled={counts.ready === 0}
                  onClick={() =>
                    run(async () => {
                      const next = activeCampaign.items.reduce((campaign, item) => {
                        const view = itemViews.find(candidate => candidate.item.id === item.id);
                        if (!view?.canExport) return campaign;
                        return updateScantechItemFields(campaign, item.id, { selected: true });
                      }, activeCampaign);
                      await persistUpdate(next);
                    })
                  }
                >
                  Selecionar prontos
                </button>
                <button
                  type="button"
                  className="subtle"
                  disabled={itemViews.every(view => !view.item.selected)}
                  onClick={() =>
                    run(async () => {
                      const next = activeCampaign.items.reduce(
                        (campaign, item) => updateScantechItemFields(campaign, item.id, { selected: false }),
                        activeCampaign
                      );
                      await persistUpdate(next);
                    })
                  }
                >
                  Desmarcar todos
                </button>
                <button
                  type="button"
                  disabled={itemViews.filter(view => view.item.selected).length === 0}
                  onClick={() => run(async () => handlePrintSelected())}
                >
                  Imprimir selecionados ({itemViews.filter(view => view.item.selected).length})
                </button>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13, margin: '0 4px' }}>
                  <span>Formato:</span>
                  <select
                    value={exportFormat}
                    onChange={e => setExportFormat(e.target.value as 'both' | 'psd' | 'skcartaz')}
                    style={{ padding: '6px 10px', fontSize: 12, borderRadius: 4 }}
                  >
                    <option value="both">Ambos (.psd + .skcartaz)</option>
                    <option value="psd">Somente PSD (.psd)</option>
                    <option value="skcartaz">Somente Cartaz (.skcartaz)</option>
                  </select>
                </label>
                <button
                  disabled={counts.ready === 0}
                  onClick={() =>
                    run(async () => {
                      const selectedReady = itemViews.filter(v => v.item.selected && v.canExport);
                      const targets = selectedReady.length > 0 ? selectedReady : itemViews.filter(v => v.canExport);
                      await runDirectExport(targets);
                    })
                  }
                >
                  {exportFormat === 'both'
                    ? `Exportar PSDs e Cartazes em Lote (${itemViews.filter(v => v.item.selected && v.canExport).length || counts.ready})`
                    : exportFormat === 'skcartaz'
                    ? `Exportar .skcartaz em Lote (${itemViews.filter(v => v.item.selected && v.canExport).length || counts.ready})`
                    : `Exportar PSDs em Lote (${itemViews.filter(v => v.item.selected && v.canExport).length || counts.ready})`}
                </button>
              </div>

              {/* Relatório de Exportação em Lote */}
              {exportReport && (
                <div className="import-warning" role="region" aria-label="Relatório de exportação">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <strong>
                      Relatório de Exportação ({exportFormat === 'both' ? 'PSD + .skcartaz' : exportFormat === 'skcartaz' ? '.skcartaz' : 'PSD'}):{' '}
                      {exportReport.results.filter(r => r.ok).length} concluído(s),{' '}
                      {exportReport.results.filter(r => !r.ok).length} falha(s)
                    </strong>
                    <button type="button" className="subtle" onClick={() => setExportReport(null)}>
                      Fechar relatório
                    </button>
                  </div>
                  <ul style={{ margin: '8px 0 0', paddingLeft: 18, fontSize: 12 }}>
                    {exportReport.results.map(r => (
                      <li key={r.itemId} className={r.ok ? 'success' : 'error-text'}>
                        <strong>F7 {r.f7 || '—'}:</strong>{' '}
                        {r.ok ? (
                          <span>
                            PSD editável validado (8BPS + TySh) salvo em <code>{r.outputPsdPath}</code> · Reais:{' '}
                            <code>{r.wholeApplied}</code>, Centavos: <code>{r.fractionApplied}</code>
                            {r.validityApplied ? `, Validade: “${r.validityApplied}”` : ''}
                          </span>
                        ) : (
                          <span>Bloqueado / Erro: {r.error}</span>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Área Dividida: Tabela de Produtos + Prévia Visual A5 */}
              <div className="offers-workspace">
                <div className="offers-table-wrap">
                  {filteredViews.length === 0 ? (
                    <p className="empty">
                      Nenhum produto listado neste filtro. Importe uma planilha Excel (.xlsx, .xls) para começar.
                    </p>
                  ) : (
                    <table className="offers-table">
                      <thead>
                        <tr>
                          <th>Sel.</th>
                          <th>F7</th>
                          <th>Produto / Arte PSD</th>
                          <th>Preço (DE / POR)</th>
                          <th>Texto de Validade</th>
                          <th>Status / Ações</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredViews.map(v => {
                          const isEditing = editingItemId === v.item.id;
                          const isSelectedPreview = selectedView?.item.id === v.item.id;
                          return (
                            <tr
                              key={v.item.id}
                              className={isSelectedPreview ? 'selected-row' : ''}
                              onClick={() => setPreviewItemId(v.item.id)}
                            >
                              <td onClick={e => e.stopPropagation()}>
                                <input
                                  type="checkbox"
                                  checked={v.item.selected}
                                  disabled={!v.canExport}
                                  onChange={e =>
                                    run(async () => {
                                      await persistUpdate(
                                        updateScantechItemFields(activeCampaign, v.item.id, {
                                          selected: e.target.checked,
                                        })
                                      );
                                    })
                                  }
                                />
                              </td>
                              <td>
                                <code>{v.item.f7 || 'SEM F7'}</code>
                              </td>
                              <td>
                                <strong>{v.item.description}</strong>
                                <div style={{ fontSize: 11, opacity: 0.85, marginTop: 2 }}>
                                  {v.item.sourcePsdName ? (
                                    <span>
                                      PSD: <code>{v.item.sourcePsdName}</code>
                                    </span>
                                  ) : (
                                    <span className="error-text">Sem arquivo .psd associado</span>
                                  )}
                                </div>
                                {v.widthWarning && !v.isVisuallyApproved && (
                                  <div className="import-warning" style={{ fontSize: 11, marginTop: 4 }}>
                                    <span>⚠ {v.widthWarning}</span>
                                    <button
                                      type="button"
                                      className="subtle"
                                      style={{ display: 'inline-block', marginLeft: 6, padding: '2px 6px', fontSize: 10 }}
                                      onClick={() =>
                                        run(async () => {
                                          await persistUpdate(
                                            updateScantechItemFields(activeCampaign, v.item.id, {
                                              visualApproval: {
                                                f7: v.item.f7,
                                                priceCents: v.item.priceCents,
                                                validityText: v.resolvedValidityText,
                                                sourcePsdSha256: v.artwork?.source.sha256 ?? null,
                                                approvedAt: new Date().toISOString(),
                                              },
                                              selected: true,
                                            })
                                          );
                                        })
                                      }
                                    >
                                      ✓ Aprovar composição visual
                                    </button>
                                  </div>
                                )}
                                {v.isVisuallyApproved && (
                                  <div className="success" style={{ fontSize: 11, marginTop: 4 }}>
                                    ✓ Composição visual aprovada manualmente para impressão
                                    <button
                                      type="button"
                                      className="subtle"
                                      style={{ display: 'inline-block', marginLeft: 6, padding: '2px 6px', fontSize: 10 }}
                                      onClick={() =>
                                        run(async () => {
                                          await persistUpdate(
                                            updateScantechItemFields(activeCampaign, v.item.id, {
                                              visualApproval: null,
                                            })
                                          );
                                        })
                                      }
                                    >
                                      Revogar
                                    </button>
                                  </div>
                                )}
                                {v.item.appliedStandard ? (
                                  <div className="success" style={{ fontSize: 11, marginTop: 4 }}>
                                    ✓ Padrão Scantech v1 aplicado
                                    <button
                                      type="button"
                                      className="subtle"
                                      style={{ display: 'inline-block', marginLeft: 6, padding: '2px 6px', fontSize: 10 }}
                                      onClick={() =>
                                        run(async () => {
                                          await persistUpdate(
                                            updateScantechItemFields(activeCampaign, v.item.id, {
                                              appliedStandard: null,
                                            })
                                          );
                                        })
                                      }
                                    >
                                      Reverter padrão
                                    </button>
                                    {v.item.appliedStandard.warnings.map((warning, i) => (
                                      <div key={i} style={{ opacity: 0.9 }}>
                                        ⚠ {warning}
                                      </div>
                                    ))}
                                  </div>
                                ) : (
                                  v.artwork && (
                                    <div style={{ fontSize: 11, marginTop: 4 }}>
                                      <button
                                        type="button"
                                        className="subtle"
                                        style={{ display: 'inline-block', padding: '2px 6px', fontSize: 10 }}
                                        onClick={() =>
                                          run(async () => {
                                            const computation = computeScantechStandard({
                                              item: v.item,
                                              artwork: v.artwork!,
                                              resolvedValidityText: v.resolvedValidityText,
                                              validityConfirmed:
                                                Boolean(v.effectiveEndDate) ||
                                                Boolean(v.item.customValidityText?.trim()),
                                            });
                                            if (!computation.standard) {
                                              throw new Error(
                                                computation.error ??
                                                  'O padrão Scantech v1 não pôde ser calculado para este item.'
                                              );
                                            }
                                            await persistUpdate(
                                              updateScantechItemFields(activeCampaign, v.item.id, {
                                                appliedStandard: computation.standard,
                                              })
                                            );
                                          })
                                        }
                                      >
                                        Aplicar padrão Scantech v1
                                      </button>
                                    </div>
                                  )
                                )}
                                {v.realErrors.length > 0 && (
                                  <div className="error-text" style={{ fontSize: 11, marginTop: 4 }} role="alert">
                                    {v.realErrors.map((reason, i) => (
                                      <div key={i}>✕ {reason}</div>
                                    ))}
                                  </div>
                                )}
                                {v.item.exportedPsdPath && (
                                  <div className="success" style={{ fontSize: 11, marginTop: 4 }}>
                                    ✓ Exportado: <code>{v.item.exportedPsdPath}</code>
                                  </div>
                                )}
                                {v.item.exportError && (
                                  <div className="error-text" style={{ fontSize: 11, marginTop: 4 }}>
                                    ✕ Erro: {v.item.exportError}
                                  </div>
                                )}
                              </td>
                              <td onClick={e => e.stopPropagation()}>
                                {isEditing ? (
                                  <input
                                    inputMode="decimal"
                                    value={editPriceInput}
                                    onChange={e => setEditPriceInput(e.target.value)}
                                    style={{ width: 90 }}
                                  />
                                ) : (
                                  <div>
                                    <strong>{money(v.item.priceCents)}</strong>
                                    {v.item.previousPriceCents && (
                                      <small style={{ display: 'block', fontSize: 11, opacity: 0.8 }}>
                                        DE: <del>{money(v.item.previousPriceCents)}</del>
                                      </small>
                                    )}
                                    <small style={{ display: 'block', fontSize: 11 }}>
                                      Reais: <code>{v.wholeValue}</code> | Cent: <code>{v.fractionValue}</code>
                                    </small>
                                  </div>
                                )}
                              </td>
                              <td onClick={e => e.stopPropagation()}>
                                {isEditing ? (
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                    <input
                                      type="date"
                                      value={editEndDateInput}
                                      onChange={e => setEditEndDateInput(e.target.value)}
                                      title="Data final individual (opcional)"
                                    />
                                    <input
                                      placeholder="Texto customizado (opcional)"
                                      value={editCustomValidity}
                                      onChange={e => setEditCustomValidity(e.target.value.toUpperCase())}
                                    />
                                  </div>
                                ) : (
                                  <div>
                                    <code>{v.resolvedValidityText}</code>
                                    <small style={{ display: 'block', fontSize: 11 }}>
                                      {v.item.endDateIso
                                        ? `Validade individual: ${formatIsoDateShortBr(v.item.endDateIso)}`
                                        : `Validade global: ${formatIsoDateShortBr(v.effectiveEndDate)}`}
                                    </small>
                                  </div>
                                )}
                              </td>
                              <td onClick={e => e.stopPropagation()}>
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                                  {isEditing ? (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => run(() => handleSaveRowEdits(v.item.id))}
                                      >
                                        Salvar
                                      </button>
                                      <button
                                        type="button"
                                        className="subtle"
                                        onClick={() => setEditingItemId(null)}
                                      >
                                        Cancelar
                                      </button>
                                    </>
                                  ) : (
                                    <>
                                      <button
                                        type="button"
                                        className="subtle"
                                        onClick={() => handleStartEditRow(v)}
                                      >
                                        Revisar
                                      </button>
                                      <button
                                        type="button"
                                        className="subtle"
                                        onClick={() => run(() => handleSelectDirectPsdForItem(v))}
                                      >
                                        Vincular .PSD
                                      </button>
                                      {scannedPsds.length > 0 && (
                                        <select
                                          className="subtle"
                                          style={{ maxWidth: 190, fontSize: 11, padding: '3px 6px', background: '#f8fafc', borderColor: '#cbd5e1' }}
                                          value=""
                                          aria-label={`Ligar PSD da pasta para ${v.item.description}`}
                                          onChange={e => {
                                            if (e.target.value) {
                                              run(() => handleAssignScannedPsd(v, e.target.value));
                                            }
                                          }}
                                        >
                                          <option value="">⚡ Ligar PSD da pasta...</option>
                                          {scannedPsds.map(p => (
                                            <option key={p.path} value={p.path}>
                                              {p.name}
                                            </option>
                                          ))}
                                        </select>
                                      )}
                                      {v.item.f7 && (
                                        <button
                                          type="button"
                                          className="subtle"
                                          onClick={() =>
                                            setPsdOfferContext({
                                              folderId: activeCampaign.id,
                                              offerItemId: v.item.id,
                                              productCode: v.item.f7,
                                              description: v.item.description,
                                              futurePriceCents: v.item.priceCents || 100,
                                            })
                                          }
                                        >
                                          Importar p/ Biblioteca
                                        </button>
                                      )}
                                      {(v.artwork || v.item.sourcePsdPath) && (
                                        <button
                                          type="button"
                                          className="subtle"
                                          onClick={() => run(() => handleOpenManualMapping(v))}
                                        >
                                          Camadas
                                        </button>
                                      )}
                                      {v.hasInvertedLayers && (
                                        <button
                                          type="button"
                                          onClick={() => run(() => handleInvertReaisCentavos(v))}
                                        >
                                          Corrigir Inversão Reais/Centavos
                                        </button>
                                      )}
                                      {v.widthWarning && !v.isVisuallyApproved && (
                                        <button
                                          type="button"
                                          className="subtle"
                                          onClick={() =>
                                            run(async () => {
                                              await persistUpdate(
                                                updateScantechItemFields(activeCampaign, v.item.id, {
                                                  visualApproval: {
                                                    f7: v.item.f7,
                                                    priceCents: v.item.priceCents,
                                                    validityText: v.resolvedValidityText,
                                                    sourcePsdSha256: v.artwork?.source.sha256 ?? null,
                                                    approvedAt: new Date().toISOString(),
                                                  },
                                                  selected: true,
                                                })
                                              );
                                            })
                                          }
                                        >
                                          Aprovar Visual
                                        </button>
                                      )}
                                      <label className="scantech-copies-control">
                                        Cópias
                                        <input
                                          type="number"
                                          min={1}
                                          max={999}
                                          value={copiesByItemId[v.item.id] ?? 1}
                                          onChange={event => setCopies(v.item.id, event.target.value)}
                                          aria-label={`Quantidade de cópias do F7 ${v.item.f7 || v.item.description}`}
                                        />
                                      </label>
                                      <button
                                        type="button"
                                        disabled={v.realErrors.length > 0 || (Boolean(v.widthWarning) && !v.isVisuallyApproved)}
                                        title={
                                          v.realErrors.length > 0
                                            ? v.realErrors.join('; ')
                                            : v.widthWarning && !v.isVisuallyApproved
                                            ? 'Alerta de largura: aprove a composição visual antes de imprimir'
                                            : 'Imprimir cartaz diretamente em formato A5'
                                        }
                                        onClick={() => run(async () => handlePrintSingle(v))}
                                      >
                                        Imprimir cartaz
                                      </button>
                                      <button
                                        type="button"
                                        disabled={!v.canExport}
                                        onClick={() => run(() => runDirectExport([v]))}
                                      >
                                        {exportFormat === 'both' ? 'Exportar PSD + .skcartaz' : exportFormat === 'skcartaz' ? 'Exportar .skcartaz' : 'Exportar PSD'}
                                      </button>
                                    </>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  )}
                </div>

                {/* Painel de Prévia antes da Impressão / Exportação */}
                <div className="offers-preview-pane">
                  <h3>Prévia do Cartaz (A5 · 148 × 210 mm)</h3>
                  {selectedView ? (
                    <>
                      <p style={{ fontSize: 12, margin: '4px 0 8px' }}>
                        <strong>{selectedView.item.description}</strong> (F7{' '}
                        <code>{selectedView.item.f7 || '—'}</code>)<br />
                        Preço: <strong>{money(selectedView.item.priceCents)}</strong> · Validade:{' '}
                        <code>{selectedView.resolvedValidityText}</code>
                      </p>
                      {selectedView.artwork ? (
                        <>
                          <div className="paper-wrap">
                            <PosterView
                              poster={{
                                name: selectedView.item.description.slice(0, 32),
                                detail: '',
                                unit: 'UN',
                                price: formatCentsBr(selectedView.item.priceCents),
                                artwork: selectedView.artwork,
                                validityText: selectedView.resolvedValidityText,
                              }}
                            />
                          </div>
                          <div style={{ marginTop: 12, display: 'flex', gap: 8, alignItems: 'center' }}>
                            <label className="scantech-copies-control">
                              Cópias:
                              <input
                                type="number"
                                min={1}
                                max={999}
                                value={copiesByItemId[selectedView.item.id] ?? 1}
                                onChange={event => setCopies(selectedView.item.id, event.target.value)}
                              />
                            </label>
                            <button
                              type="button"
                              style={{ flex: 1 }}
                              disabled={
                                selectedView.realErrors.length > 0 ||
                                (Boolean(selectedView.widthWarning) && !selectedView.isVisuallyApproved)
                              }
                              title={
                                selectedView.realErrors.length > 0
                                  ? selectedView.realErrors.join('; ')
                                  : selectedView.widthWarning && !selectedView.isVisuallyApproved
                                  ? 'Alerta de largura: aprove a composição visual antes de imprimir'
                                  : 'Imprimir este cartaz em formato A5'
                              }
                              onClick={() => run(async () => handlePrintSingle(selectedView))}
                            >
                              Imprimir este cartaz (A5)
                            </button>
                          </div>
                        </>
                      ) : (
                        <p className="empty">
                          {selectedView.item.sourcePsdPath
                            ? 'Carregando arte PSD vinculada para renderização no formato A5…'
                            : 'Vincule ou importe a arte PSD deste produto para visualizar a prévia e imprimir.'}
                        </p>
                      )}
                    </>
                  ) : (
                    <p className="empty">Selecione um produto na tabela para ver a prévia.</p>
                  )}
                </div>
              </div>
            </>
          )}
        </section>
      </div>

      {/* Modal de Importação Excel com Mapeamento de F7, Descrição, Preço, Data Inicial e Data Final */}
      {workbook && activeSheet && (
        <div className="modal-backdrop">
          <section className="panel modal-panel" role="dialog" aria-modal="true">
            <div className="psd-title">
              <div>
                <h2>Importar Planilha Excel Scantech — {workbook.fileName}</h2>
                <p>Mapeie F7, descrição, preço e opcionalmente data inicial e data final da oferta.</p>
              </div>
              <button className="subtle" onClick={() => setWorkbook(null)}>
                Fechar
              </button>
            </div>

            <div className="psd-fields" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10 }}>
              <label>
                Aba da planilha
                <select
                  value={sheetIdx}
                  onChange={e => {
                    const idx = Number(e.target.value);
                    setSheetIdx(idx);
                    const targetSheet = workbook.sheets[idx];
                    const autoHeader = targetSheet ? detectHeaderRowIndex(targetSheet.rows) : 0;
                    setHeaderRow(autoHeader);
                    const headers = targetSheet?.rows[autoHeader] ?? [];
                    setMapping(suggestColumnMapping(headers));
                  }}
                >
                  {workbook.sheets.map((s, i) => (
                    <option key={s.name} value={i}>
                      {s.name} ({s.rows.length} linhas)
                    </option>
                  ))}
                </select>
              </label>

              <label>
                Linha de cabeçalho
                <select
                  value={headerRow}
                  onChange={e => {
                    const r = Number(e.target.value);
                    setHeaderRow(r);
                    setMapping(suggestColumnMapping(activeSheet.rows[r] ?? []));
                  }}
                >
                  {activeSheet.rows.slice(0, 15).map((r, i) => (
                    <option key={i} value={i}>
                      Linha {i + 1}: {r.filter(Boolean).slice(0, 3).join(' | ') || '(vazia)'}
                    </option>
                  ))}
                </select>
              </label>

              {(['f7Col', 'descriptionCol', 'priceCol'] as const).map(colKey => (
                <label key={colKey}>
                  {colKey === 'f7Col'
                    ? 'Coluna F7 (Código)'
                    : colKey === 'descriptionCol'
                      ? 'Coluna Descrição (SCANTECH)'
                      : 'Coluna Preço Programado (POR)'}
                  <select
                    value={mapping[colKey]}
                    onChange={e => setMapping(prev => ({ ...prev, [colKey]: Number(e.target.value) }))}
                  >
                    {(activeSheet.rows[headerRow] ?? []).map((h, i) => (
                      <option key={i} value={i}>
                        Coluna {columnLetter(i)} — {h || '(sem título)'}
                      </option>
                    ))}
                  </select>
                </label>
              ))}

              <label>
                Coluna Preço Anterior DE (opcional)
                <select
                  value={mapping.previousPriceCol ?? -1}
                  onChange={e => {
                    const v = Number(e.target.value);
                    setMapping(prev => ({ ...prev, previousPriceCol: v >= 0 ? v : null }));
                  }}
                >
                  <option value={-1}>Não mapear (sem preço DE)</option>
                  {(activeSheet.rows[headerRow] ?? []).map((h, i) => (
                    <option key={i} value={i}>
                      Coluna {columnLetter(i)} — {h || '(sem título)'}
                    </option>
                  ))}
                </select>
              </label>

              <label>
                Coluna Data Inicial (opcional)
                <select
                  value={mapping.startDateCol ?? -1}
                  onChange={e => {
                    const v = Number(e.target.value);
                    setMapping(prev => ({ ...prev, startDateCol: v >= 0 ? v : null }));
                  }}
                >
                  <option value={-1}>Não usar (usar global)</option>
                  {(activeSheet.rows[headerRow] ?? []).map((h, i) => (
                    <option key={i} value={i}>
                      Coluna {columnLetter(i)} — {h || '(sem título)'}
                    </option>
                  ))}
                </select>
              </label>

              <label>
                Coluna Data Final / Validade (opcional)
                <select
                  value={mapping.endDateCol ?? -1}
                  onChange={e => {
                    const v = Number(e.target.value);
                    setMapping(prev => ({ ...prev, endDateCol: v >= 0 ? v : null }));
                  }}
                >
                  <option value={-1}>Não usar (usar validade global)</option>
                  {(activeSheet.rows[headerRow] ?? []).map((h, i) => (
                    <option key={i} value={i}>
                      Coluna {columnLetter(i)} — {h || '(sem título)'}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {extractionPreview && (
              <div style={{ marginTop: 12 }}>
                <p>
                  <strong>Prévia da validação:</strong> {extractionPreview.validCount} válido(s) ·{' '}
                  {extractionPreview.invalidCount} com alertas/inconsistências
                </p>
                <div style={{ maxHeight: 240, overflow: 'auto' }}>
                  <table className="offers-table">
                    <thead>
                      <tr>
                        <th>Linha</th>
                        <th>F7</th>
                        <th>Descrição</th>
                        <th>Preço</th>
                        <th>Validade</th>
                        <th>Validação</th>
                      </tr>
                    </thead>
                    <tbody>
                      {extractionPreview.items.slice(0, 50).map(item => (
                        <tr key={item.rowNumber}>
                          <td>{item.rowNumber}</td>
                          <td>
                            <code>{item.f7 ?? item.f7Raw}</code>
                          </td>
                          <td>{item.description}</td>
                          <td>{item.priceCents !== null ? money(item.priceCents) : item.priceRaw}</td>
                          <td>
                            {item.endDateIso
                              ? formatIsoDateShortBr(item.endDateIso)
                              : activeCampaign
                                ? `${formatIsoDateShortBr(activeCampaign.globalEndDate)} (global)`
                                : '—'}
                          </td>
                          <td>
                            {item.issues.length === 0 ? (
                              <span className="success">OK</span>
                            ) : (
                              <span className="error-text">{item.issues.join(', ')}</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            <div className="toolbar" style={{ marginTop: 14 }}>
              <button onClick={() => run(handleConfirmExcelImport)}>
                Confirmar importação para pasta Scantech
              </button>
              <button className="subtle" onClick={() => setWorkbook(null)}>
                Cancelar
              </button>
            </div>
          </section>
        </div>
      )}

      {/* Modal de Mapeamento Manual das Camadas PSD (Reais, Centavos e Validade) */}
      {mappingModalView && (
        <div className="modal-backdrop">
          <section className="panel modal-panel" role="dialog" aria-modal="true">
            <div className="psd-title">
              <div>
                <h2>Mapeamento de Camadas PSD — {mappingModalView.item.description}</h2>
                <p>Revise ou ajuste manualmente as camadas de Reais, Centavos e Validade da oferta.</p>
              </div>
              <button className="subtle" onClick={() => setMappingModalView(null)}>
                Fechar
              </button>
            </div>

            <div className="psd-role-grid" style={{ marginTop: 12 }}>
              {(
                [
                  ['whole', 'Reais (parte inteira — esquerda)'],
                  ['fraction', 'Centavos (2 dígitos — direita)'],
                  ['validity', 'Validade da oferta (Ex.: OFERTA VÁLIDA ATÉ 25/10)'],
                  ['decimal', 'Vírgula (opcional)'],
                  ['fractionRule', 'Linha dos centavos (opcional)'],
                ] as const
              ).map(([roleKey, label]) => (
                <label key={roleKey}>
                  {label}
                  <select
                    value={manualRoles[roleKey] ?? ''}
                    onChange={e =>
                      setManualRoles(prev => ({
                        ...prev,
                        [roleKey]: e.target.value || undefined,
                      }))
                    }
                  >
                    <option value="">Não mapeada</option>
                    {manualLayers
                      .filter(l => l.visible && l.type !== 'group' && l.type !== 'empty')
                      .map(layer => (
                        <option key={layer.id} value={layer.id}>
                          [{layer.id}] {layer.name}
                          {layer.text ? ` — “${layer.text}”` : ''} (left={layer.bounds.left})
                        </option>
                      ))}
                  </select>
                </label>
              ))}
            </div>

            <div className="toolbar" style={{ marginTop: 16 }}>
              <button onClick={() => run(handleSaveManualMapping)}>Salvar mapeamento de camadas</button>
              <button className="subtle" onClick={() => setMappingModalView(null)}>
                Cancelar
              </button>
            </div>
          </section>
        </div>
      )}

      {/* Reutilização do Modal PsdImport existente */}
      {psdOfferContext && (
        <Suspense fallback={<div className="modal-backdrop"><section className="panel">Carregando importador PSD…</section></div>}>
          <PsdImport
            offerContext={psdOfferContext}
            close={() => setPsdOfferContext(null)}
            saved={handlePsdImportedFromModal}
          />
        </Suspense>
      )}
    </div>
  );
}

