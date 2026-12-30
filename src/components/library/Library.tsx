import { lazy, Suspense, useCallback, useMemo, useRef, useState, useEffect } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import type { Cartaz, Entry, Library as LibraryData } from '../../features/cartazes/types';
import { duplicateLibraryEntry } from '../../features/cartazes/duplicateArt';
import { includeArtFromReference } from '../../features/cartazes/includeArt';
import { isNativeDocument } from '../../features/cartazes/nativeArt';
import * as storage from '../../features/cartazes/storage';
import { PosterView } from '../editor/PosterView';
import { PosterThumbnail } from './PosterThumbnail';
import type { IncludeArtSubmit } from './IncludeArt';
import { findCartazesByF7, getF7, indexCartazes, matchesCartazSearch, withoutF7 } from '../../features/cartazes/f7';
import {
  ARQUIVO_CORROMPIDO_LABEL,
  DOCUMENTO_INVALIDO_LABEL,
  PSD_SEM_COMPANION_HINT,
  PSD_SEM_COMPANION_LABEL,
  PSD_SEM_COMPANION_THUMB_LABEL,
  classifyLibraryEntry,
} from '../../features/cartazes/libraryEntryState';
import { posterFromDocument } from '../../features/cartazes/presentation';
import { getLatestPrintMap } from '../../features/history/service';
import type { PaperSize } from '../../features/formatos/types';
import type { ConfirmDialogRequest } from '../common/ConfirmModal';
import { useMarqueeSelection } from '../../hooks/useMarqueeSelection';
import {
  buildBatchDeleteConfirmation,
  hasActiveModalDialog,
  isTextEditingElement,
} from '../../features/cartazes/keyboard';
import {
  doesCartazMatchLibraryFolder,
  findStandardFolderPreset,
  getMissingStandardFolders,
  isTopLevelStandardFolder,
  sortLibraryFolders,
} from '../../features/cartazes/folders';

const PsdImport = lazy(() => import('./PsdImport').then(module => ({ default: module.PsdImport })));
const IncludeArt = lazy(() => import('./IncludeArt').then(module => ({ default: module.IncludeArt })));

type Props = {
  data: LibraryData;
  open: (path: string) => Promise<void>;
  newDocument: () => Promise<void>;
  run: (action: () => Promise<void>) => void;
  refresh: () => Promise<void>;
  relocated: (old: string, next: string) => void;
  removed: (path: string) => void;
  onAddToConductor?: (cartaz: Cartaz, path: string) => void;
  isActive?: boolean;
  requestConfirmation?: (request: ConfirmDialogRequest) => Promise<boolean>;
  selectedPaths?: Set<string>;
  onSelectedPathsChange?: (next: Set<string>) => void;
  onNotify?: (message: string) => void;
  openPsdImportTrigger?: number;
};

export function Library({
  data,
  open,
  newDocument,
  run,
  refresh,
  relocated,
  removed,
  onAddToConductor,
  isActive = true,
  requestConfirmation,
  selectedPaths: controlledSelectedPaths,
  onSelectedPathsChange,
  onNotify,
  openPsdImportTrigger = 0,
}: Props) {
  const [folder, setFolder] = useState(() => {
    if (typeof window !== 'undefined') {
      const f = new URLSearchParams(window.location.search).get('folder');
      if (f) {
        const found = data.entries.find(e => e.folder && (e.name === f || e.path.endsWith(f)));
        if (found) return found.path;
      }
    }
    return data.root;
  });

  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    if (typeof window !== 'undefined') {
      return new URLSearchParams(window.location.search).get('sidebar') === 'collapsed';
    }
    return false;
  });
  const [showAdvancedFilters, setShowAdvancedFilters] = useState(() => {
    if (typeof window !== 'undefined') {
      return new URLSearchParams(window.location.search).get('filters') === '1';
    }
    return false;
  });

  const [query, setQuery] = useState('');
  const [f7Query, setF7Query] = useState('');
  const [descQuery, setDescQuery] = useState('');
  const [paperFormat, setPaperFormat] = useState<'all' | 'A6' | 'A5' | 'A4' | 'A3' | 'expositor-a3-2x2' | 'custom'>('all');
  const [createdDateFilter, setCreatedDateFilter] = useState<'all' | 'today' | '7days' | '30days'>('all');
  const [printedDateFilter, setPrintedDateFilter] = useState<'all' | 'today' | '7days' | 'never' | 'printed'>('all');
  const [onlyWithoutF7, setOnlyWithoutF7] = useState(false);
  const [fileFormat, setFileFormat] = useState<'all' | 'skcartaz' | 'psd'>('all');
  const [sort, setSort] = useState<'date' | 'date_asc' | 'name' | 'name_desc'>('name');
  const [internalSelectedPaths, setInternalSelectedPaths] = useState<Set<string>>(new Set());
  const isSelectionControlled =
    controlledSelectedPaths !== undefined && onSelectedPathsChange !== undefined;
  const selectedPaths = isSelectionControlled ? controlledSelectedPaths : internalSelectedPaths;
  const selectedPathsRef = useRef(selectedPaths);
  selectedPathsRef.current = selectedPaths;
  const setSelectedPaths = useCallback(
    (updater: Set<string> | ((prev: Set<string>) => Set<string>)) => {
      if (isSelectionControlled) {
        const next = typeof updater === 'function' ? updater(selectedPathsRef.current) : updater;
        onSelectedPathsChange(next);
      } else {
        setInternalSelectedPaths(updater);
      }
    },
    [isSelectionControlled, onSelectedPathsChange]
  );

  const libItemsRef = useRef<HTMLDivElement | null>(null);
  const {
    marqueeRect: libMarqueeRect,
    isDragging: isLibMarqueeDragging,
    handleMouseDown: handleLibMarqueeMouseDown,
  } = useMarqueeSelection({
    containerRef: libItemsRef,
    selectedIds: selectedPaths,
    onSelectionChange: next => setSelectedPaths(next),
    enabled: isActive && !isSelectionControlled,
  });
  const [view, setView] = useState<'grid' | 'list'>(() => {
    if (typeof window !== 'undefined') {
      const v = new URLSearchParams(window.location.search).get('view');
      if (v === 'list' || v === 'grid') return v;
    }
    return 'grid';
  });
  const PAGE_SIZE = 48;
  const [visibleLimit, setVisibleLimit] = useState(PAGE_SIZE);

  const [newName, setNewName] = useState('');
  const [editing, setEditing] = useState<Entry | null>(null);
  const [renameName, setRenameName] = useState('');
  const [deleting, setDeleting] = useState<{ entry: Entry; isFolder: boolean } | null>(null);
  const [importingPsd, setImportingPsd] = useState(false);
  const [includingArt, setIncludingArt] = useState<{ referencePath: string | null } | null>(null);
  const [activeDropdown, setActiveDropdown] = useState<string | null>(null);
  const lastPsdTriggerRef = useRef(0);

  useEffect(() => {
    if (openPsdImportTrigger > lastPsdTriggerRef.current) {
      lastPsdTriggerRef.current = openPsdImportTrigger;
      setImportingPsd(true);
    }
  }, [openPsdImportTrigger]);

  // Fechar dropdowns/seleção com Escape e suportar tecla Delete para exclusão permanente em lote
  const handleBatchDeleteRef = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    if (!isActive) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (activeDropdown) {
          setActiveDropdown(null);
        } else if (!editing && !deleting && !importingPsd && !hasActiveModalDialog() && selectedPaths.size > 0) {
          setSelectedPaths(new Set());
        }
        return;
      }
      if (editing || deleting || importingPsd || hasActiveModalDialog()) {
        return;
      }
      if (isTextEditingElement(e.target)) {
        return;
      }
      if (e.key === 'Delete' && selectedPaths.size > 0) {
        e.preventDefault();
        run(() => handleBatchDeleteRef.current());
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isActive, selectedPaths, activeDropdown, editing, deleting, importingPsd, run, setSelectedPaths]);

  const printDateMap = useMemo(() => getLatestPrintMap(), [data.entries]);

  const indexed = useMemo(() => indexCartazes(data.entries), [data.entries]);
  const byPath = useMemo(() => new Map(indexed.map(item => [item.path, item])), [indexed]);
  const uncodedPaths = useMemo(() => new Set(withoutF7(indexed).map(item => item.path)), [indexed]);

  const activeFiltersCount = useMemo(() => {
    let count = 0;
    if (f7Query.trim()) count++;
    if (descQuery.trim()) count++;
    if (paperFormat !== 'all') count++;
    if (createdDateFilter !== 'all') count++;
    if (printedDateFilter !== 'all') count++;
    if (onlyWithoutF7) count++;
    if (fileFormat !== 'all') count++;
    if (sort !== 'name') count++;
    return count;
  }, [f7Query, descQuery, paperFormat, createdDateFilter, printedDateFilter, onlyWithoutF7, fileFormat, sort]);

  const hasActiveLibraryFilters = Boolean(
    query.trim() || activeFiltersCount > 0
  );

  const globalSearch = Boolean(
    query.trim() ||
      f7Query.trim() ||
      descQuery.trim() ||
      paperFormat !== 'all' ||
      createdDateFilter !== 'all' ||
      printedDateFilter !== 'all' ||
      onlyWithoutF7 ||
      fileFormat !== 'all'
  );

  const folders = useMemo(
    () => sortLibraryFolders(data.entries, data.root),
    [data.entries, data.root]
  );

  const missingStandardFolders = useMemo(
    () => getMissingStandardFolders(data.entries, data.root),
    [data.entries, data.root]
  );

  const handleCreateStandardFolders = async () => {
    if (missingStandardFolders.length === 0) return;
    let created = 0;
    for (const preset of missingStandardFolders) {
      try {
        await storage.createFolder(data.root, preset.name);
        created += 1;
      } catch {
        // Ignora se a pasta já existir no disco
      }
    }
    await refresh();
    if (created > 0) {
      onNotify?.(
        `${created} pasta${created === 1 ? '' : 's'} padrão por tamanho criada${created === 1 ? '' : 's'} em Meus Cartazes.`
      );
    }
  };

  // Contagem combinada: pasta física + filtro inteligente automático dos cartazes soltos na Principal
  const folderCounts = useMemo(() => {
    const counts = new Map<string, number>();
    const topStandardFolders = folders.filter(f => isTopLevelStandardFolder(f, data.root));
    const normRoot = storage.normalizeLibraryPath(data.root).replace(/\\+$/, '');
    for (const e of data.entries) {
      if (e.folder) continue;
      const parent = storage.parent(e.path);
      counts.set(parent, (counts.get(parent) ?? 0) + 1);
      if (storage.normalizeLibraryPath(parent).replace(/\\+$/, '') === normRoot && topStandardFolders.length > 0) {
        const doc = byPath.get(e.path)?.document;
        if (doc) {
          for (const stdFolder of topStandardFolders) {
            if (doesCartazMatchLibraryFolder(stdFolder, e.path, doc, data.root)) {
              counts.set(stdFolder.path, (counts.get(stdFolder.path) ?? 0) + 1);
            }
          }
        }
      }
    }
    return counts;
  }, [data.entries, data.root, folders, byPath]);

  const totalCartazesCount = useMemo(
    () => data.entries.filter(e => !e.folder).length,
    [data.entries]
  );

  const active = folder === data.root || folders.some(e => e.path === folder) ? folder : data.root;
  const activeFolderEntry = useMemo(
    () => (active === data.root ? null : folders.find(e => e.path === active) ?? null),
    [active, data.root, folders]
  );

  const rows = useMemo(() => {
    const now = Date.now();
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const todayMs = startOfToday.getTime();

    const f7Clean = f7Query.trim().toLowerCase();
    const descClean = descQuery.trim().toLowerCase();
    const queryClean = query.trim().toLowerCase();

    return data.entries
      .filter(e => {
        if (e.folder) return false;
        if (globalSearch) return true;
        if (!activeFolderEntry) return storage.parent(e.path) === active;
        const doc = byPath.get(e.path)?.document;
        return doesCartazMatchLibraryFolder(activeFolderEntry, e.path, doc, data.root);
      })
      .filter(e => {
        const item = byPath.get(e.path);
        const doc = item?.document;

        // 1. Somente sem F7
        if (onlyWithoutF7 && !uncodedPaths.has(e.path)) return false;

        // 2. Pesquisa específica por código F7
        if (f7Clean) {
          const code = doc?.product.productCode ? String(doc.product.productCode).toLowerCase() : '';
          if (!code.includes(f7Clean)) return false;
        }

        // 3. Pesquisa específica por descrição / produto
        if (descClean) {
          const pName = (doc?.product.name || e.name).toLowerCase();
          const pComp = (doc?.product.complement || '').toLowerCase();
          if (!pName.includes(descClean) && !pComp.includes(descClean)) return false;
        }

        // 4. Filtro por formato de papel (A5, A4, A3, custom)
        if (paperFormat !== 'all') {
          const pPaper = doc?.layout?.paper || 'A5';
          if (pPaper !== paperFormat) return false;
        }

        // 5. Filtro por data de cadastro/modificação
        if (createdDateFilter !== 'all') {
          const mod = e.modifiedAt || (doc?.metadata?.createdAt ? Date.parse(doc.metadata.createdAt) : 0);
          if (createdDateFilter === 'today' && mod < todayMs) return false;
          if (createdDateFilter === '7days' && mod < now - 7 * 24 * 60 * 60 * 1000) return false;
          if (createdDateFilter === '30days' && mod < now - 30 * 24 * 60 * 60 * 1000) return false;
        }

        // 6. Filtro por data de impressão
        if (printedDateFilter !== 'all') {
          const pName = doc?.product.name?.trim().toLowerCase() || '';
          const lastPrint = printDateMap.get(e.path) ?? (pName ? printDateMap.get(`name:${pName}`) : undefined);
          if (printedDateFilter === 'never' && lastPrint) return false;
          if (printedDateFilter === 'printed' && !lastPrint) return false;
          if (printedDateFilter === 'today' && (!lastPrint || lastPrint < todayMs)) return false;
          if (printedDateFilter === '7days' && (!lastPrint || lastPrint < now - 7 * 24 * 60 * 60 * 1000)) return false;
        }

        // 7. Filtro por formato de arquivo (.psd / .skcartaz)
        if (fileFormat === 'psd') {
          const isPsd = e.name.toLowerCase().endsWith('.psd') || doc?.layout.template === 'imported-psd';
          if (!isPsd) return false;
        } else if (fileFormat === 'skcartaz') {
          const isPsd = e.name.toLowerCase().endsWith('.psd') || doc?.layout.template === 'imported-psd';
          if (isPsd) return false;
        }

        // 8. Busca geral (texto livre, F7, código de barras, descrição, arquivo)
        if (!queryClean) return true;
        if (item && matchesCartazSearch(item, queryClean)) {
          return true;
        }
        const fileNameMatch = e.name.toLowerCase().includes(queryClean);
        const prodNameMatch = doc?.product.name ? doc.product.name.toLowerCase().includes(queryClean) : false;
        const prodCompMatch = doc?.product.complement ? doc.product.complement.toLowerCase().includes(queryClean) : false;
        const f7Match = doc?.product.productCode ? String(doc.product.productCode).toLowerCase().includes(queryClean) : false;
        const barcodeMatch = (doc?.product as any)?.barcode ? String((doc?.product as any).barcode).toLowerCase().includes(queryClean) : false;

        return fileNameMatch || prodNameMatch || prodCompMatch || f7Match || barcodeMatch;
      })
      .sort((a, b) => {
        if (sort === 'date') {
          return (b.modifiedAt ?? 0) - (a.modifiedAt ?? 0);
        }
        if (sort === 'date_asc') {
          return (a.modifiedAt ?? 0) - (b.modifiedAt ?? 0);
        }
        if (sort === 'name_desc') {
          return label(b).localeCompare(label(a), 'pt-BR');
        }
        return label(a).localeCompare(label(b), 'pt-BR');
      });
  }, [
    data.entries,
    data.root,
    globalSearch,
    active,
    activeFolderEntry,
    onlyWithoutF7,
    uncodedPaths,
    f7Query,
    descQuery,
    paperFormat,
    createdDateFilter,
    printedDateFilter,
    printDateMap,
    fileFormat,
    query,
    byPath,
    sort,
  ]);

  useEffect(() => {
    setVisibleLimit(PAGE_SIZE);
  }, [active, query, f7Query, descQuery, paperFormat, createdDateFilter, printedDateFilter, onlyWithoutF7, fileFormat, sort, view]);

  const visibleRows = useMemo(() => rows.slice(0, visibleLimit), [rows, visibleLimit]);
  const remainingRowsCount = Math.max(0, rows.length - visibleRows.length);

  const handleClearFilters = () => {
    setQuery('');
    setF7Query('');
    setDescQuery('');
    setPaperFormat('all');
    setCreatedDateFilter('all');
    setPrintedDateFilter('all');
    setOnlyWithoutF7(false);
    setFileFormat('all');
    setSort('name');
  };

  const handleToggleSelectAll = () => {
    if (selectedPaths.size === rows.length && rows.length > 0) {
      setSelectedPaths(new Set());
    } else {
      setSelectedPaths(new Set(rows.map(r => r.path)));
    }
  };

  const handleToggleSelectPath = (path: string) => {
    setSelectedPaths(prev => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const handleBatchAddToConductor = () => {
    if (!onAddToConductor || selectedPaths.size === 0) return;
    for (const p of selectedPaths) {
      const item = byPath.get(p);
      if (item?.document) {
        onAddToConductor(item.document, p);
      }
    }
    setSelectedPaths(new Set());
  };

  const entryByPath = useMemo(() => new Map(data.entries.map(e => [e.path, e])), [data.entries]);

  const handleBatchDelete = async () => {
    if (selectedPaths.size === 0) return;
    const targets = Array.from(selectedPaths);
    const confirmRequest = buildBatchDeleteConfirmation(targets, p => {
      const indexedItem = byPath.get(p);
      if (indexedItem?.document.product.name) return indexedItem.document.product.name;
      return entryByPath.get(p)?.name ?? p.split(/[\\/]/).pop() ?? p;
    });

    const confirmed = requestConfirmation ? await requestConfirmation(confirmRequest) : true;
    if (!confirmed) return;

    const desktop = isTauri();
    let deletedCount = 0;
    const failedPaths: string[] = [];
    const errors: string[] = [];

    for (const p of targets) {
      if (!desktop) {
        removed(p);
        deletedCount++;
        continue;
      }
      try {
        const ok = await storage.remove(p);
        if (ok) {
          removed(p);
          deletedCount++;
        } else {
          failedPaths.push(p);
        }
      } catch (err) {
        failedPaths.push(p);
        errors.push(`${p.split(/[\\/]/).pop() || p}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    setSelectedPaths(new Set(failedPaths));
    if (deletedCount > 0) {
      onNotify?.(
        deletedCount === 1
          ? '1 cartaz excluído permanentemente da biblioteca.'
          : `${deletedCount} cartazes excluídos permanentemente da biblioteca.`
      );
    }
    if (errors.length > 0) {
      await refresh();
      throw new Error(`Não foi possível excluir ${errors.length} arquivo(s): ${errors[0]}`);
    }
  };
  handleBatchDeleteRef.current = handleBatchDelete;

  function label(e: Entry) {
    return byPath.get(e.path)?.document.product.name ?? e.name;
  }

  const renameEntry = async () => {
    if (!editing) return;
    const next = await storage.rename(editing.path, renameName);
    relocated(editing.path, next);
    setEditing(null);
    await refresh();
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    const target = deleting.entry;
    setDeleting(null);
    if (!isTauri()) {
      removed(target.path);
      onNotify?.(`"${target.name}" excluído da biblioteca.`);
      return;
    }
    if (await storage.remove(target.path)) {
      removed(target.path);
      onNotify?.(`"${target.name}" excluído permanentemente.`);
      if (target.folder) {
        await refresh();
      }
    }
  };

  const handleDuplicate = async (e: Entry) => {
    // Etapa 2 (2026-12-24): a cópia nasce INDEPENDENTE — documento com ID
    // novo e, para artes de PSD importado, uma cópia da fonte que é só
    // dela (antes o documento duplicado apontava para o PSD da origem e as
    // duas artes dividiam um arquivo mutável). Ver duplicateArt.ts.
    const result = await duplicateLibraryEntry(e, {
      openDocument: storage.openDocument,
      chooseSave: storage.chooseSave,
      fileExists: storage.fileExists,
      copyFile: storage.copyFile,
      saveDocument: (p, d) => storage.saveDocument(p, d),
    });
    if (result) {
      await refresh();
    }
  };

  const handleIncludeArt = async (input: IncludeArtSubmit) => {
    // Etapa 3 (2026-12-24): cadastra um F7 novo herdando o LAYOUT da
    // referência, com os dados comerciais do produto de destino e uma
    // fonte própria (includeArt.ts). Erros (conflito de F7, destino
    // existente, validações) voltam para o diálogo, que fica aberto.
    const entry = data.entries.find(e => e.path === input.referencePath);
    if (!entry) throw new Error('A arte de referência não está mais na biblioteca.');
    const result = await includeArtFromReference(
      entry,
      {
        targetProduct: input.targetProduct,
        paper: input.paper,
        destinationSkPath: input.destinationSkPath,
        artKind: input.artKind,
      },
      {
        openDocument: storage.openDocument,
        findByF7: f7 => findCartazesByF7(f7, indexed),
        fileExists: storage.fileExists,
        copyFile: storage.copyFile,
        saveDocument: (p, d) => storage.saveDocument(p, d),
        removeFile: storage.remove,
      }
    );
    setIncludingArt(null);
    await refresh();
    onNotify?.(
      `Arte incluída: "${result.document.product.name}" (F7 ${getF7(result.document.product.productCode) ?? ''})${isNativeDocument(result.document) ? ' — arte nativa, sem PSD' : ''}.`
    );
    await open(result.destination);
  };

  const handleMove = async (e: Entry) => {
    const dest = await storage.chooseFolder();
    if (dest) {
      const next = await storage.move(e.path, dest);
      relocated(e.path, next);
      await refresh();
    }
  };

  const activeFolderName = active === data.root ? 'Pasta Principal' : active.split(/[\\/]/).pop() || active;

  return (
    <section
      className="library panel sk-library-container"
      aria-label="Biblioteca de Cartazes"
      style={selectedPaths.size > 0 ? { paddingBottom: 96 } : undefined}
    >
      {/* 1. Header Compacto e Moderno da Biblioteca */}
      <div className="library-heading sk-lib-header">
        <div className="sk-lib-header-info">
          <div className="sk-lib-header-title-row">
            <h2>Meus Cartazes</h2>
            <span className="sk-lib-offline-badge" title="Operação 100% offline">Offline</span>
          </div>
          <div className="sk-lib-root-pill" title={data.root}>
            <span className="sk-lib-root-icon">📁</span>
            <span className="sk-lib-root-text">{data.root}</span>
            <span className="sk-lib-root-badge">{totalCartazesCount} cartazes</span>
          </div>
        </div>

        <div className="toolbar sk-lib-top-actions">
          <button
            type="button"
            className="editor-btn subtle"
            onClick={() => setIncludingArt({ referencePath: null })}
            title="Cadastrar um produto novo (F7) a partir do layout de uma arte existente"
          >
            + Incluir Arte
          </button>
          <button
            type="button"
            className="editor-btn subtle"
            onClick={() => setImportingPsd(true)}
            title="Importar arquivo PSD do Photoshop"
          >
            🎨 Importar PSD
          </button>
          <button
            type="button"
            className="editor-btn primary"
            onClick={() => run(newDocument)}
            title="Criar novo cartaz promocional no editor"
          >
            + Novo Cartaz
          </button>
        </div>
      </div>

      <p className="library-path sr-only">{data.root}</p>

      {/* 2. Layout Principal: Lateral (Pastas) + Conteúdo (Cartazes) */}
      <div className={`library-layout sk-lib-layout ${sidebarCollapsed ? 'sidebar-collapsed' : ''}`}>
        {/* Painel Lateral: Pastas Recolhível */}
        <aside
          className={`sk-lib-sidebar ${sidebarCollapsed ? 'collapsed' : ''}`}
          aria-label="Pastas da biblioteca"
        >
          <div className="sk-lib-sidebar-title">
            {!sidebarCollapsed ? (
              <>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span>Pastas</span>
                  <span className="sk-lib-sidebar-count">{folders.length + 1}</span>
                </div>
                <button
                  type="button"
                  className="sk-lib-sidebar-toggle-btn"
                  onClick={() => setSidebarCollapsed(true)}
                  title="Recolher barra de pastas para ganhar espaço"
                  aria-label="Recolher barra lateral"
                >
                  ◀
                </button>
              </>
            ) : (
              <button
                type="button"
                className="sk-lib-sidebar-toggle-btn-expanded"
                onClick={() => setSidebarCollapsed(false)}
                title={`Pastas (${folders.length + 1}) - Clique para expandir`}
                aria-label="Expandir barra lateral de pastas"
              >
                <span>📁</span>
                <span className="sk-lib-sidebar-expand-count">{folders.length + 1}</span>
                <span>▶</span>
              </button>
            )}
          </div>

          {!sidebarCollapsed ? (
            <>
              <div className="sk-lib-folders-list">
                {/* Pasta Raiz / Principal */}
                <button
                  type="button"
                  className={active === data.root ? 'folder selected sk-lib-folder-btn' : 'folder sk-lib-folder-btn'}
                  onClick={() => setFolder(data.root)}
                  title="Exibir todos os cartazes na pasta raiz"
                >
                  <span className="sk-lib-folder-icon">▣</span>
                  <span className="sk-lib-folder-name">Principal</span>
                  <span className="sk-lib-folder-badge">{folderCounts.get(data.root) ?? 0}</span>
                </button>

                {/* Subpastas com hierarquia */}
                {folders.map(e => {
                  const depth = Math.min(4, Math.max(0, e.path.slice(data.root.length).split(/[\\/]/).length - 2));
                  const count = folderCounts.get(e.path) ?? 0;
                  const isSelected = active === e.path;

                  const preset = findStandardFolderPreset(e.name);

                  return (
                    <div key={e.path} className="sk-lib-folder-item" style={{ paddingLeft: depth * 10 }}>
                      <button
                        type="button"
                        className={isSelected ? 'folder selected sk-lib-folder-btn' : 'folder sk-lib-folder-btn'}
                        onClick={() => setFolder(e.path)}
                        title={preset ? `${preset.description} (${e.path})` : e.path}
                      >
                        <span className="sk-lib-folder-icon">📁</span>
                        <span className="sk-lib-folder-name">{e.name}</span>
                        <span className="sk-lib-folder-badge">{count}</span>
                      </button>

                      {/* Ações da pasta ativa selecionada */}
                      {isSelected && (
                        <div className="folder-actions sk-lib-folder-actions">
                          <button
                            type="button"
                            className="editor-btn subtle"
                            style={{ fontSize: 11, padding: '3px 6px' }}
                            onClick={() => {
                              setEditing(e);
                              setRenameName(e.name);
                            }}
                          >
                            Renomear
                          </button>
                          <button
                            type="button"
                            className="editor-btn subtle danger"
                            style={{ fontSize: 11, padding: '3px 6px' }}
                            onClick={() => setDeleting({ entry: e, isFolder: true })}
                          >
                            Excluir
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Criação de Nova Pasta */}
              <form
                className="sk-lib-new-folder-form"
                onSubmit={e => {
                  e.preventDefault();
                  if (!newName.trim()) return;
                  run(async () => {
                    await storage.createFolder(active, newName.trim());
                    setNewName('');
                    await refresh();
                  });
                }}
              >
                <div className="sk-lib-new-folder-row">
                  <input
                    aria-label="Nome da nova pasta"
                    placeholder={`+ Nova pasta em ${activeFolderName}...`}
                    value={newName}
                    onChange={e => setNewName(e.target.value)}
                    required
                    maxLength={100}
                  />
                  <button type="submit" className="editor-btn subtle" title="Criar subpasta">
                    +
                  </button>
                </div>
              </form>

              {missingStandardFolders.length > 0 && (
                <button
                  type="button"
                  className="editor-btn subtle sk-lib-preset-folders-btn"
                  onClick={() => run(handleCreateStandardFolders)}
                  title={`Criar automaticamente: ${missingStandardFolders.map(f => f.name).join(', ')}`}
                >
                  + Criar pastas por tamanho ({missingStandardFolders.length})
                </button>
              )}
            </>
          ) : (
            <div className="sk-lib-sidebar-compact-icons">
              <button
                type="button"
                className={`sk-lib-folder-icon-compact ${active === data.root ? 'active' : ''}`}
                onClick={() => setFolder(data.root)}
                title={`Principal (${folderCounts.get(data.root) ?? 0})`}
              >
                ▣
              </button>
              {folders.map(e => (
                <button
                  key={e.path}
                  type="button"
                  className={`sk-lib-folder-icon-compact ${active === e.path ? 'active' : ''}`}
                  onClick={() => setFolder(e.path)}
                  title={`${e.name} (${folderCounts.get(e.path) ?? 0})`}
                >
                  📁
                </button>
              ))}
            </div>
          )}
        </aside>

        {/* Conteúdo Principal da Biblioteca */}
        <div className="sk-lib-main">
          {/* Barra de Filtros Unificada e Inteligente */}
          <div className="library-toolbar sk-lib-toolbar">
            {/* Campo de Busca Global */}
            <div className="sk-lib-search-box">
              <span className="sk-lib-search-icon" aria-hidden="true">🔍</span>
              <input
                aria-label="Pesquisar por nome ou F7 em todas as pastas"
                placeholder="Pesquisar por nome ou F7, produto ou descrição…"
                value={query}
                onChange={e => setQuery(e.target.value)}
              />
              {query && (
                <button
                  type="button"
                  className="sk-lib-search-clear"
                  onClick={() => setQuery('')}
                  title="Limpar pesquisa"
                  aria-label="Limpar campo de pesquisa"
                >
                  ✕
                </button>
              )}
            </div>

            {/* Botão de Toggle do Painel de Filtros Avançados */}
            <button
              type="button"
              className={`sk-lib-filter-pill-btn ${showAdvancedFilters || activeFiltersCount > 0 ? 'active' : ''}`}
              onClick={() => setShowAdvancedFilters(prev => !prev)}
              aria-expanded={showAdvancedFilters}
              aria-controls="sk-lib-filters-panel"
            >
              <span style={{ fontSize: 13 }}>⚙</span>
              <span>Filtros</span>
              {activeFiltersCount > 0 && (
                <span className="sk-lib-active-filter-badge">{activeFiltersCount}</span>
              )}
              <span style={{ fontSize: 9 }}>{showAdvancedFilters ? '▲' : '▼'}</span>
            </button>

            {/* Ordenação Rápida */}
            <select
              aria-label="Ordenar resultados"
              value={sort}
              onChange={e => setSort(e.target.value as any)}
              className="sk-lib-select"
            >
              <option value="date">Mais recentes</option>
              <option value="date_asc">Mais antigos</option>
              <option value="name">Nome (A-Z)</option>
              <option value="name_desc">Nome (Z-A)</option>
            </select>

            {/* Alternância Grade / Lista */}
            <div className="sk-view-mode-toggle" role="group" aria-label="Modo de visualização">
              <button
                type="button"
                className={`sk-view-toggle-btn ${view === 'grid' ? 'active' : ''}`}
                onClick={() => setView('grid')}
                title="Visualização em Grade de Cartazes"
                aria-pressed={view === 'grid'}
              >
                ☷ Grade
              </button>
              <button
                type="button"
                className={`sk-view-toggle-btn ${view === 'list' ? 'active' : ''}`}
                onClick={() => setView('list')}
                title="Visualização em Lista Detalhada"
                aria-pressed={view === 'list'}
              >
                ☰ Lista
              </button>
            </div>

            <button
              type="button"
              className="editor-btn subtle sk-lib-refresh-btn"
              onClick={() => run(refresh)}
              title="Recarregar biblioteca do disco"
              aria-label="Recarregar biblioteca"
            >
              ↻
            </button>
          </div>

          {/* Painel de Filtros Avançados Expansível */}
          {showAdvancedFilters && (
            <div id="sk-lib-filters-panel" className="sk-lib-advanced-filters-panel">
              {/* Filtro F7 */}
              <div className="sk-lib-filter-group">
                <label htmlFor="filter-f7-input">Código F7:</label>
                <input
                  id="filter-f7-input"
                  type="text"
                  placeholder="Ex: 25037"
                  value={f7Query}
                  onChange={e => setF7Query(e.target.value)}
                  className="sk-lib-filter-input"
                  style={{ width: 100 }}
                />
              </div>

              {/* Filtro Descrição */}
              <div className="sk-lib-filter-group">
                <label htmlFor="filter-desc-input">Produto/Detalhe:</label>
                <input
                  id="filter-desc-input"
                  type="text"
                  placeholder="Ex: Arroz ou 5kg"
                  value={descQuery}
                  onChange={e => setDescQuery(e.target.value)}
                  className="sk-lib-filter-input"
                  style={{ width: 140 }}
                />
              </div>

              {/* Filtro Formato de Papel */}
              <div className="sk-lib-filter-group">
                <label htmlFor="filter-paper-select">Papel:</label>
                <select
                  id="filter-paper-select"
                  value={paperFormat}
                  onChange={e => setPaperFormat(e.target.value as any)}
                  className="sk-lib-filter-select"
                >
                  <option value="all">Todos os papéis</option>
                  <option value="A6">A6 (105 × 148 mm)</option>
                  <option value="A5">A5 (148 × 210 mm)</option>
                  <option value="A4">A4 (210 × 297 mm)</option>
                  <option value="A3">A3 (297 × 420 mm)</option>
                  <option value="expositor-a3-2x2">Expositor A3 2×2</option>
                  <option value="custom">Personalizado</option>
                </select>
              </div>

              {/* Filtro Tipo de Arquivo */}
              <div className="sk-lib-filter-group">
                <label htmlFor="filter-type-select">Tipo:</label>
                <select
                  id="filter-type-select"
                  value={fileFormat}
                  onChange={e => setFileFormat(e.target.value as any)}
                  className="sk-lib-filter-select"
                >
                  <option value="all">Todos os tipos</option>
                  <option value="skcartaz">Somente .skcartaz</option>
                  <option value="psd">Somente PSD</option>
                </select>
              </div>

              {/* Filtro Cadastro */}
              <div className="sk-lib-filter-group">
                <label htmlFor="filter-created-select">Cadastro:</label>
                <select
                  id="filter-created-select"
                  value={createdDateFilter}
                  onChange={e => setCreatedDateFilter(e.target.value as any)}
                  className="sk-lib-filter-select"
                >
                  <option value="all">Qualquer data</option>
                  <option value="today">Cadastrado hoje</option>
                  <option value="7days">Últimos 7 dias</option>
                  <option value="30days">Últimos 30 dias</option>
                </select>
              </div>

              {/* Filtro Impressão */}
              <div className="sk-lib-filter-group">
                <label htmlFor="filter-printed-select">Impressão:</label>
                <select
                  id="filter-printed-select"
                  value={printedDateFilter}
                  onChange={e => setPrintedDateFilter(e.target.value as any)}
                  className="sk-lib-filter-select"
                >
                  <option value="all">Todos status</option>
                  <option value="never">Nunca impresso</option>
                  <option value="printed">Já impresso</option>
                  <option value="today">Impresso hoje</option>
                  <option value="7days">Últimos 7 dias</option>
                </select>
              </div>
            </div>
          )}

          {/* Chips Removíveis para Filtros Ativos */}
          {hasActiveLibraryFilters && (
            <div className="sk-lib-active-chips-bar" aria-label="Filtros ativos">
              <span className="sk-lib-chips-title">Filtros ativos:</span>

              {query.trim() && (
                <button
                  type="button"
                  className="sk-lib-chip"
                  onClick={() => setQuery('')}
                  title="Remover busca"
                >
                  <span>Busca: "{query.trim()}"</span>
                  <span className="sk-lib-chip-x">✕</span>
                </button>
              )}

              {f7Query.trim() && (
                <button
                  type="button"
                  className="sk-lib-chip"
                  onClick={() => setF7Query('')}
                  title="Remover filtro F7"
                >
                  <span>F7: "{f7Query.trim()}"</span>
                  <span className="sk-lib-chip-x">✕</span>
                </button>
              )}

              {descQuery.trim() && (
                <button
                  type="button"
                  className="sk-lib-chip"
                  onClick={() => setDescQuery('')}
                  title="Remover filtro de produto"
                >
                  <span>Produto: "{descQuery.trim()}"</span>
                  <span className="sk-lib-chip-x">✕</span>
                </button>
              )}

              {paperFormat !== 'all' && (
                <button
                  type="button"
                  className="sk-lib-chip"
                  onClick={() => setPaperFormat('all')}
                  title="Remover filtro de papel"
                >
                  <span>Papel: {paperFormat}</span>
                  <span className="sk-lib-chip-x">✕</span>
                </button>
              )}

              {fileFormat !== 'all' && (
                <button
                  type="button"
                  className="sk-lib-chip"
                  onClick={() => setFileFormat('all')}
                  title="Remover filtro de tipo"
                >
                  <span>Tipo: {fileFormat === 'psd' ? 'Somente PSD' : 'Somente .skcartaz'}</span>
                  <span className="sk-lib-chip-x">✕</span>
                </button>
              )}

              {createdDateFilter !== 'all' && (
                <button
                  type="button"
                  className="sk-lib-chip"
                  onClick={() => setCreatedDateFilter('all')}
                  title="Remover filtro de cadastro"
                >
                  <span>Cadastro: {createdDateFilter === 'today' ? 'Hoje' : createdDateFilter}</span>
                  <span className="sk-lib-chip-x">✕</span>
                </button>
              )}

              {printedDateFilter !== 'all' && (
                <button
                  type="button"
                  className="sk-lib-chip"
                  onClick={() => setPrintedDateFilter('all')}
                  title="Remover filtro de impressão"
                >
                  <span>Impressão: {printedDateFilter}</span>
                  <span className="sk-lib-chip-x">✕</span>
                </button>
              )}

              {onlyWithoutF7 && (
                <button
                  type="button"
                  className="sk-lib-chip"
                  onClick={() => setOnlyWithoutF7(false)}
                  title="Remover filtro sem F7"
                >
                  <span>Somente sem F7</span>
                  <span className="sk-lib-chip-x">✕</span>
                </button>
              )}

              <button
                type="button"
                className="sk-lib-chip-clear-all"
                onClick={handleClearFilters}
                title="Limpar todos os filtros ativos"
              >
                Limpar todos
              </button>
            </div>
          )}

          {/* Barra de Status e Seleção Rápida */}
          <div className="sk-lib-meta-bar">
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <label className="f7-filter sk-lib-checkbox-label">
                <input
                  type="checkbox"
                  checked={onlyWithoutF7}
                  onChange={e => setOnlyWithoutF7(e.target.checked)}
                />
                <span>Somente cartazes sem F7 (todas as pastas)</span>
              </label>

              {rows.length > 0 && (
                <button
                  type="button"
                  className="editor-btn subtle"
                  style={{ fontSize: 11.5, padding: '2px 8px' }}
                  onClick={handleToggleSelectAll}
                >
                  {selectedPaths.size === rows.length ? 'Desmarcar todos' : `Selecionar todos (${rows.length})`}
                </button>
              )}
            </div>

            <div className="sk-lib-status-info">
              <p className="library-path" style={{ margin: 0 }}>
                {globalSearch ? (
                  <span><strong>Pesquisa:</strong> {rows.length} encontrado(s)</span>
                ) : (
                  <span><strong>{activeFolderName}</strong> · {rows.length} cartaz(es)</span>
                )}
              </p>
            </div>
          </div>

          {/* Estado Vazio */}
          {rows.length === 0 && (
            <div className="empty sk-lib-empty-state">
              <div className="sk-lib-empty-icon">🏷️</div>
              <h3>Nenhum cartaz encontrado</h3>
              <p>
                {globalSearch
                  ? 'Nenhum cartaz corresponde aos critérios de pesquisa ou filtros aplicados.'
                  : `A pasta "${activeFolderName}" está vazia no momento.`}
              </p>
              <div className="sk-lib-empty-actions">
                <button
                  type="button"
                  className="editor-btn primary"
                  onClick={() => run(newDocument)}
                >
                  + Criar Novo Cartaz
                </button>
                <button
                  type="button"
                  className="editor-btn subtle"
                  onClick={() => setImportingPsd(true)}
                >
                  Importar Arte PSD
                </button>
                {hasActiveLibraryFilters && (
                  <button
                    type="button"
                    className="editor-btn subtle"
                    onClick={handleClearFilters}
                  >
                    Limpar Filtros
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Modo Grade de Cartazes com Seleção Isolada + Arraste estilo Windows */}
          {rows.length > 0 && view === 'grid' && (
            <div
              ref={libItemsRef}
              className={`cards grid sk-lib-grid-cards sk-marquee-surface ${isLibMarqueeDragging ? 'is-marquee-dragging' : ''}`}
              onMouseDown={handleLibMarqueeMouseDown}
            >
              {visibleRows.map(e => {
                const d = byPath.get(e.path)?.document;
                // Estados honestos (Etapa 1, 2026-12-24): PSD sem documento
                // companheiro NÃO é erro — tem estado próprio; erro de
                // verdade é o do scan ou o documento que não valida.
                const entryState = classifyLibraryEntry(e, Boolean(d));
                const error =
                  entryState.kind === 'erro'
                    ? entryState.message
                    : entryState.kind === 'documento-invalido'
                    ? DOCUMENTO_INVALIDO_LABEL
                    : undefined;
                const semCompanion = entryState.kind === 'psd-sem-companion';
                const f7 = getF7(d?.product.productCode);
                const isPsd = d?.layout.template === 'imported-psd' || e.name.toLowerCase().endsWith('.psd');
                const paper = d?.layout.paper || 'A5';
                const priceFormatted = d
                  ? (d.product.priceCents / 100).toFixed(2).replace('.', ',')
                  : null;
                const isSelected = selectedPaths.has(e.path);
                const isMenuOpen = activeDropdown === e.path;

                return (
                  <article
                    data-marquee-id={e.path}
                    className={`cartaz-card sk-lib-card ${isSelected ? 'selected' : ''}`}
                    key={e.path}
                  >
                    {/* Topbar Dedicada do Card: Checkbox isolado e Badges */}
                    <div className="sk-lib-card-topbar">
                      <label
                        className="sk-lib-card-checkbox-label"
                        title={`Selecionar ${d?.product.name ?? e.name}`}
                        onClick={ev => ev.stopPropagation()}
                      >
                        <input
                          type="checkbox"
                          aria-label={`Selecionar ${d?.product.name ?? e.name}`}
                          checked={isSelected}
                          onChange={() => handleToggleSelectPath(e.path)}
                        />
                      </label>

                      <div className="sk-lib-card-top-badges">
                        <span className={`sk-lib-type-pill ${isPsd ? 'psd' : 'skcartaz'}`}>
                          {isPsd ? 'PSD' : 'SK'}
                        </span>
                        <span className="sk-lib-paper-pill" title={`Formato de impressão ${paper}`}>
                          {paper}
                        </span>
                        {d && (
                          <span className={f7 ? 'sk-lib-f7-pill active' : 'sk-lib-f7-pill missing'}>
                            {f7 ? `F7: ${f7}` : 'Sem F7'}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Miniatura A5 Proporcional — Clique exclusivo para abrir */}
                    {d ? (
                      <button
                        type="button"
                        className="thumbnail sk-lib-card-thumb"
                        aria-label={'Abrir ' + d.product.name}
                        onClick={() => run(() => open(e.path))}
                        title="Clique para abrir no editor de cartaz"
                      >
                        <PosterThumbnail
                          document={d}
                          className="sk-lib-thumb-img"
                          maxWidth={300}
                        />
                      </button>
                    ) : (
                      <div
                        className={`sk-lib-card-thumb-error ${semCompanion ? 'is-neutral' : ''}`}
                        title={semCompanion ? PSD_SEM_COMPANION_HINT : undefined}
                      >
                        <span>{semCompanion ? PSD_SEM_COMPANION_THUMB_LABEL : ARQUIVO_CORROMPIDO_LABEL}</span>
                      </div>
                    )}

                    {/* Detalhes do Cartaz */}
                    <div className="card-info sk-lib-card-body">
                      {/* Título e Complemento */}
                      <strong className="sk-lib-card-title" title={d?.product.name ?? e.name}>
                        {d?.product.name ?? e.name}
                      </strong>
                      <div className="sk-lib-card-complement">
                        {d?.product.complement || '\u00a0'}
                      </div>

                      {/* Preço em Destaque com Formatação Tabular */}
                      {d && (
                        <div className="sk-lib-card-price-row">
                          <span className="sk-lib-card-price-symbol">R$</span>
                          <span className="sk-lib-card-price-val">{priceFormatted}</span>
                          <span className="sk-lib-card-price-unit">/ {d.product.unit || 'UN'}</span>
                        </div>
                      )}

                      {/* Metadados: Data e Nome do Arquivo */}
                      <div className="sk-lib-card-meta">
                        <small>{e.modifiedAt ? new Date(e.modifiedAt).toLocaleDateString('pt-BR') : ''}</small>
                        <small title={e.path} className="sk-lib-filename">{e.name}</small>
                      </div>

                      {semCompanion && (
                        <p className="sk-lib-status-text" title={PSD_SEM_COMPANION_HINT}>
                          {PSD_SEM_COMPANION_LABEL}
                        </p>
                      )}

                      {error && <p className="error-text sk-lib-error-text">{error}</p>}

                      {/* Barra de Ações Rápidas */}
                      <div className="sk-lib-card-actions">
                        <button
                          type="button"
                          className="editor-btn primary"
                          style={{ flex: 1, justifyContent: 'center' }}
                          onClick={() => run(() => open(e.path))}
                          title="Abrir no Editor"
                        >
                          Abrir
                        </button>

                        {d && onAddToConductor && (
                          <button
                            type="button"
                            className="editor-btn outline-blue"
                            title="Adicionar à fila do Condutor de Impressão"
                            onClick={() => onAddToConductor(d, e.path)}
                          >
                            + Condutor
                          </button>
                        )}

                        {/* Menu de Ações Acessível por Teclado */}
                        <div className="sk-lib-dropdown-actions">
                          <button
                            type="button"
                            className="editor-btn subtle sk-lib-dropdown-trigger"
                            aria-haspopup="true"
                            aria-expanded={isMenuOpen}
                            aria-label={`Mais opções para ${d?.product.name ?? e.name}`}
                            onClick={() => setActiveDropdown(isMenuOpen ? null : e.path)}
                          >
                            •••
                          </button>

                          {isMenuOpen && (
                            <div
                              className="file-actions sk-lib-dropdown-menu"
                              role="menu"
                              aria-label="Opções do cartaz"
                            >
                              <button
                                type="button"
                                className="editor-btn subtle"
                                role="menuitem"
                                onClick={() => {
                                  setActiveDropdown(null);
                                  setEditing(e);
                                  setRenameName(e.name);
                                }}
                              >
                                Renomear
                              </button>
                              <button
                                type="button"
                                className="editor-btn subtle"
                                role="menuitem"
                                onClick={() => {
                                  setActiveDropdown(null);
                                  run(() => handleMove(e));
                                }}
                              >
                                Mover para…
                              </button>
                              {d && (
                                <button
                                  type="button"
                                  className="editor-btn subtle"
                                  role="menuitem"
                                  onClick={() => {
                                    setActiveDropdown(null);
                                    run(() => handleDuplicate(e));
                                  }}
                                >
                                  Duplicar…
                                </button>
                              )}
                              {d && (
                                <button
                                  type="button"
                                  className="editor-btn subtle"
                                  role="menuitem"
                                  onClick={() => {
                                    setActiveDropdown(null);
                                    setIncludingArt({ referencePath: e.path });
                                  }}
                                >
                                  Incluir Arte…
                                </button>
                              )}
                              <button
                                type="button"
                                className="editor-btn subtle danger"
                                role="menuitem"
                                onClick={() => {
                                  setActiveDropdown(null);
                                  setDeleting({ entry: e, isFolder: false });
                                }}
                              >
                                Excluir
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}

          {/* Modo Lista Detalhada */}
          {rows.length > 0 && view === 'list' && (
            <div
              ref={libItemsRef}
              className={`sk-lib-table-wrap sk-marquee-surface ${isLibMarqueeDragging ? 'is-marquee-dragging' : ''}`}
              onMouseDown={handleLibMarqueeMouseDown}
            >
              <table className="sk-lib-table" aria-label="Lista de cartazes">
                <thead>
                  <tr>
                    <th style={{ width: 36, textAlign: 'center' }}>
                      <input
                        type="checkbox"
                        aria-label="Selecionar todos os cartazes exibidos"
                        checked={rows.length > 0 && selectedPaths.size === rows.length}
                        onChange={handleToggleSelectAll}
                        style={{ cursor: 'pointer' }}
                      />
                    </th>
                    <th style={{ width: 68 }}>Prévia</th>
                    <th>Produto & Detalhe</th>
                    <th style={{ width: 110 }}>Código F7</th>
                    <th style={{ width: 130 }}>Preço / Unidade</th>
                    <th style={{ width: 100 }}>Formato</th>
                    <th style={{ width: 130 }}>Modificado</th>
                    <th style={{ width: 220, textAlign: 'right' }}>Ações Rápidas</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleRows.map(e => {
                    const d = byPath.get(e.path)?.document;
                    // Estados honestos (Etapa 1, 2026-12-24): idem à grade.
                    const entryState = classifyLibraryEntry(e, Boolean(d));
                    const error =
                      entryState.kind === 'erro'
                        ? entryState.message
                        : entryState.kind === 'documento-invalido'
                        ? DOCUMENTO_INVALIDO_LABEL
                        : undefined;
                    const semCompanion = entryState.kind === 'psd-sem-companion';
                    const f7 = getF7(d?.product.productCode);
                    const isPsd = d?.layout.template === 'imported-psd' || e.name.toLowerCase().endsWith('.psd');
                    const paper = d?.layout.paper || 'A5';
                    const priceFormatted = d
                      ? (d.product.priceCents / 100).toFixed(2).replace('.', ',')
                      : '-';
                    const isSelected = selectedPaths.has(e.path);
                    const isMenuOpen = activeDropdown === e.path;

                    return (
                      <tr
                        key={e.path}
                        data-marquee-id={e.path}
                        className={`sk-lib-table-row ${isSelected ? 'selected' : ''}`}
                      >
                        {/* Checkbox de Linha */}
                        <td style={{ textAlign: 'center' }}>
                          <input
                            type="checkbox"
                            aria-label={`Selecionar ${label(e)}`}
                            checked={isSelected}
                            onChange={() => handleToggleSelectPath(e.path)}
                            style={{ cursor: 'pointer' }}
                          />
                        </td>

                        {/* Miniatura Proporcional */}
                        <td>
                          {d ? (
                            <button
                              type="button"
                              className="sk-lib-table-thumb-btn"
                              aria-label={'Abrir ' + d.product.name}
                              onClick={() => run(() => open(e.path))}
                              title="Clique para abrir"
                            >
                              {d.layout.template === 'imported-psd' ? (
                                <PosterThumbnail
                                  document={d}
                                  className="sk-lib-thumb-img"
                                  maxWidth={140}
                                />
                              ) : (
                                <div className="sk-lib-table-thumb-inner">
                                  <PosterView poster={posterFromDocument(d)} />
                                </div>
                              )}
                            </button>
                          ) : (
                            <div
                              className={`sk-lib-table-thumb-empty ${semCompanion ? 'is-neutral' : ''}`}
                              title={semCompanion ? PSD_SEM_COMPANION_HINT : undefined}
                            >
                              {semCompanion ? '!' : '✕'}
                            </div>
                          )}
                        </td>

                        {/* Nome do Produto & Complemento */}
                        <td>
                          <div className="sk-lib-table-product-name" title={d?.product.name ?? e.name}>
                            {d?.product.name ?? e.name}
                          </div>
                          {d?.product.complement && (
                            <div className="sk-lib-table-product-detail">{d.product.complement}</div>
                          )}
                          <small className="sk-lib-table-file-name" title={e.path}>{e.name}</small>
                          {semCompanion && (
                            <div className="sk-lib-status-text" style={{ fontSize: 11 }} title={PSD_SEM_COMPANION_HINT}>
                              {PSD_SEM_COMPANION_LABEL}
                            </div>
                          )}
                          {error && <div className="error-text" style={{ fontSize: 11 }}>{error}</div>}
                        </td>

                        {/* Código F7 */}
                        <td>
                          {d ? (
                            <span className={f7 ? 'f7-code sk-lib-f7-pill active' : 'f7-missing sk-lib-f7-pill missing'}>
                              {f7 ? `F7: ${f7}` : 'Sem F7'}
                            </span>
                          ) : (
                            '-'
                          )}
                        </td>

                        {/* Preço / Unidade */}
                        <td>
                          {d ? (
                            <div className="sk-lib-table-price-val">
                              <strong>R$ {priceFormatted}</strong>
                              <small> / {d.product.unit || 'UN'}</small>
                            </div>
                          ) : (
                            '-'
                          )}
                        </td>

                        {/* Tipo e Formato */}
                        <td>
                          <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                            <span className={`sk-lib-type-pill ${isPsd ? 'psd' : 'skcartaz'}`}>
                              {isPsd ? 'PSD' : 'SK'}
                            </span>
                            <span className="sk-lib-paper-pill">
                              {paper}
                            </span>
                          </div>
                        </td>

                        {/* Data de Modificação */}
                        <td style={{ fontSize: 12, color: '#64748b' }}>
                          {e.modifiedAt ? new Date(e.modifiedAt).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '-'}
                        </td>

                        {/* Botões de Ação */}
                        <td style={{ textAlign: 'right' }}>
                          <div className="sk-lib-table-actions">
                            <button
                              type="button"
                              className="editor-btn primary"
                              style={{ padding: '6px 10px', fontSize: 11.5 }}
                              onClick={() => run(() => open(e.path))}
                              title="Abrir no editor"
                            >
                              Abrir
                            </button>
                            {d && onAddToConductor && (
                              <button
                                type="button"
                                className="editor-btn outline-blue"
                                style={{ padding: '6px 8px', fontSize: 11.5 }}
                                title="Adicionar à fila do Condutor de Impressão"
                                onClick={() => onAddToConductor(d, e.path)}
                              >
                                + Condutor
                              </button>
                            )}

                            <div className="sk-lib-dropdown-actions">
                              <button
                                type="button"
                                className="editor-btn subtle sk-lib-dropdown-trigger"
                                style={{ padding: '6px 8px', fontSize: 11.5 }}
                                aria-haspopup="true"
                                aria-expanded={isMenuOpen}
                                aria-label={`Mais opções para ${d?.product.name ?? e.name}`}
                                onClick={() => setActiveDropdown(isMenuOpen ? null : e.path)}
                              >
                                •••
                              </button>

                              {isMenuOpen && (
                                <div
                                  className="file-actions sk-lib-dropdown-menu"
                                  role="menu"
                                  aria-label="Opções do cartaz"
                                >
                                  <button
                                    type="button"
                                    className="editor-btn subtle"
                                    role="menuitem"
                                    onClick={() => {
                                      setActiveDropdown(null);
                                      setEditing(e);
                                      setRenameName(e.name);
                                    }}
                                  >
                                    Renomear
                                  </button>
                                  <button
                                    type="button"
                                    className="editor-btn subtle"
                                    role="menuitem"
                                    onClick={() => {
                                      setActiveDropdown(null);
                                      run(() => handleMove(e));
                                    }}
                                  >
                                    Mover para…
                                  </button>
                                  {d && (
                                    <button
                                      type="button"
                                      className="editor-btn subtle"
                                      role="menuitem"
                                      onClick={() => {
                                        setActiveDropdown(null);
                                        run(() => handleDuplicate(e));
                                      }}
                                    >
                                      Duplicar…
                                    </button>
                                  )}
                                  {d && (
                                    <button
                                      type="button"
                                      className="editor-btn subtle"
                                      role="menuitem"
                                      onClick={() => {
                                        setActiveDropdown(null);
                                        setIncludingArt({ referencePath: e.path });
                                      }}
                                    >
                                      Incluir Arte…
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    className="editor-btn subtle danger"
                                    role="menuitem"
                                    onClick={() => {
                                      setActiveDropdown(null);
                                      setDeleting({ entry: e, isFolder: false });
                                    }}
                                  >
                                    Excluir
                                  </button>
                                </div>
                              )}
                            </div>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {remainingRowsCount > 0 && (
            <div className="sk-lib-pagination-bar" data-no-marquee="true">
              <span className="sk-lib-pagination-info sk-tabular">
                Exibindo <strong>{visibleRows.length}</strong> de <strong>{rows.length}</strong> cartazes
              </span>
              <div className="sk-lib-pagination-actions">
                <button
                  type="button"
                  className="editor-btn primary"
                  onClick={() => setVisibleLimit(prev => prev + PAGE_SIZE)}
                >
                  Carregar mais (+{Math.min(PAGE_SIZE, remainingRowsCount)})
                </button>
                {remainingRowsCount > PAGE_SIZE && (
                  <button
                    type="button"
                    className="editor-btn subtle"
                    onClick={() => setVisibleLimit(rows.length)}
                  >
                    Mostrar todos ({rows.length})
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* 3. Dock Inferior Flutuante de Ações em Lote */}
      {selectedPaths.size > 0 && (
        <aside
          className="sk-lib-batch-dock"
          role="region"
          aria-label="Ações para cartazes selecionados"
        >
          <div className="sk-lib-batch-dock-info">
            <span className="sk-lib-batch-dock-badge">✓</span>
            <strong>{selectedPaths.size} cartaz(es) selecionado(s)</strong>
            <button
              type="button"
              className="sk-lib-dock-btn-subtle"
              onClick={() => setSelectedPaths(new Set())}
              aria-label="Desmarcar todos os cartazes selecionados"
            >
              Desmarcar todos
            </button>
          </div>

          <div className="sk-lib-batch-dock-actions">
            {onAddToConductor && (
              <button
                type="button"
                className="editor-btn primary sk-lib-dock-btn-primary"
                onClick={handleBatchAddToConductor}
              >
                + Adicionar ao Condutor ({selectedPaths.size})
              </button>
            )}
            <button
              type="button"
              className="editor-btn subtle danger sk-lib-dock-btn-danger"
              onClick={() => run(() => handleBatchDelete())}
              title="Excluir permanentemente os cartazes selecionados do disco e da biblioteca (Delete)"
            >
              Excluir (Del)
            </button>
          </div>
        </aside>
      )}

      {libMarqueeRect && (
        <div
          className="sk-marquee-box"
          aria-hidden="true"
          style={{
            left: libMarqueeRect.left,
            top: libMarqueeRect.top,
            width: libMarqueeRect.width,
            height: libMarqueeRect.height,
          }}
        />
      )}

      {/* Modal de Renomear */}
      {editing && (
        <div className="modal-backdrop">
          <form
            className="panel modal sk-lib-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Renomear"
            onSubmit={e => {
              e.preventDefault();
              run(renameEntry);
            }}
          >
            <h2>Renomear {editing.folder ? 'pasta' : 'cartaz'}</h2>
            <p style={{ margin: '4px 0 16px', fontSize: 12.5, color: '#64748b' }}>
              Digite o novo nome para o item no disco.
            </p>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155' }}>
              Novo nome
              <input
                autoFocus
                required
                className="editor-input"
                style={{ marginTop: 6 }}
                value={renameName}
                onChange={e => setRenameName(e.target.value)}
              />
            </label>
            <div className="toolbar" style={{ marginTop: 20, justifyContent: 'flex-end' }}>
              <button type="button" className="editor-btn subtle" onClick={() => setEditing(null)}>
                Cancelar
              </button>
              <button type="submit" className="editor-btn primary">
                Salvar Nome
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal de Confirmação de Exclusão */}
      {deleting && (
        <div className="modal-backdrop">
          <div
            className="panel modal sk-lib-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Confirmar exclusão"
          >
            <h2 style={{ color: '#dc2626' }}>
              Excluir {deleting.isFolder ? 'Pasta' : 'Cartaz'} Definitivamente?
            </h2>
            <p style={{ margin: '10px 0 16px', fontSize: 13, lineHeight: 1.5, color: '#334155' }}>
              Tem certeza de que deseja excluir permanentemente{' '}
              <strong>"{deleting.entry.name}"</strong>?
              <br />
              <span style={{ fontSize: 12, color: '#64748b' }}>
                Esta ação removerá o arquivo diretamente do seu computador e não poderá ser desfeita.
              </span>
            </p>
            <div className="toolbar" style={{ marginTop: 20, justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="editor-btn subtle"
                onClick={() => setDeleting(null)}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="editor-btn subtle danger"
                style={{ background: '#dc2626', color: '#ffffff', borderColor: '#b91c1c' }}
                onClick={() => run(confirmDelete)}
              >
                Excluir Definitivamente
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal de Incluir Arte (Etapa 3) */}
      {includingArt && (
        <Suspense
          fallback={
            <div className="modal-backdrop">
              <section className="panel modal" role="status">
                Carregando Incluir Arte…
              </section>
            </div>
          }
        >
          <IncludeArt
            indexed={indexed}
            initialReferencePath={includingArt.referencePath}
            folderPath={active}
            submit={handleIncludeArt}
            close={() => setIncludingArt(null)}
          />
        </Suspense>
      )}

      {/* Modal de Importação PSD */}
      {importingPsd && (
        <Suspense
          fallback={
            <div className="modal-backdrop">
              <section className="panel modal" role="status">
                Carregando importador PSD…
              </section>
            </div>
          }
        >
          <PsdImport
            close={() => setImportingPsd(false)}
            saved={async path => {
              await refresh();
              await open(path);
            }}
          />
        </Suspense>
      )}
    </section>
  );
}
