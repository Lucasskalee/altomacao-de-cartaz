import {
  PrintHistoryEntry,
  PrintHistoryFilter,
  PrintOperationStatus,
  ProductQueueAction,
  ProductQueueHistoryEntry,
} from './types';
import type { Cartaz } from '../cartazes/types';
import { serialize } from '../cartazes/serialization';
import { getPosterModel } from '../psd/templateService';

const STORAGE_KEY = 'skalee_cartaz_print_history_v1';
const MAX_HISTORY_ENTRIES = 500;

const PRODUCT_QUEUE_STORAGE_KEY = 'skalee_cartaz_product_queue_v1';
const MAX_PRODUCT_QUEUE_ENTRIES = 200;
const MAX_SNAPSHOT_JSON_CHARS = 350_000;

let memoryHistoryFallback: PrintHistoryEntry[] = [];
let memoryProductQueueFallback: ProductQueueHistoryEntry[] = [];
const productQueueListeners = new Set<() => void>();

function notifyProductQueueListeners(): void {
  for (const listener of productQueueListeners) {
    try {
      listener();
    } catch {
      // ignora erro isolado de ouvinte
    }
  }
}

export function subscribeProductQueue(listener: () => void): () => void {
  productQueueListeners.add(listener);
  return () => {
    productQueueListeners.delete(listener);
  };
}

function formatDatePtBr(timestamp: number): string {
  try {
    const d = new Date(timestamp);
    const day = String(d.getDate()).padStart(2, '0');
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const year = d.getFullYear();
    const hours = String(d.getHours()).padStart(2, '0');
    const minutes = String(d.getMinutes()).padStart(2, '0');
    return `${day}/${month}/${year} ${hours}:${minutes}`;
  } catch {
    return new Date(timestamp).toLocaleString('pt-BR');
  }
}

export function getPrintHistory(): PrintHistoryEntry[] {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') {
    return [...memoryHistoryFallback];
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed;
  } catch {
    return [...memoryHistoryFallback];
  }
}

export function savePrintHistory(entries: PrintHistoryEntry[]): void {
  const bounded = entries.slice(0, MAX_HISTORY_ENTRIES);
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') {
    memoryHistoryFallback = bounded;
    return;
  }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(bounded));
  } catch {
    memoryHistoryFallback = bounded;
  }
}

export function addPrintHistoryEntries(
  items: Array<Omit<PrintHistoryEntry, 'id' | 'timestamp' | 'formattedDate'> & { timestamp?: number }>
): PrintHistoryEntry[] {
  const now = Date.now();
  const current = getPrintHistory();

  const newEntries: PrintHistoryEntry[] = items.map(it => {
    const ts = it.timestamp ?? now;
    return {
      ...it,
      id: `print_${ts}_${Math.random().toString(36).slice(2, 9)}`,
      timestamp: ts,
      formattedDate: formatDatePtBr(ts),
    };
  });

  const updated = [...newEntries, ...current];
  savePrintHistory(updated);
  return newEntries;
}

export function updatePrintHistoryStatus(
  ids: string[],
  status: PrintOperationStatus
): void {
  const current = getPrintHistory();
  const idSet = new Set(ids);
  let changed = false;

  const updated = current.map(item => {
    if (idSet.has(item.id)) {
      changed = true;
      return { ...item, status };
    }
    return item;
  });

  if (changed) {
    savePrintHistory(updated);
  }
}

export function clearPrintHistory(): void {
  if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {}
  }
  memoryHistoryFallback = [];
}

/**
 * Retorna um mapa com o timestamp da última impressão por caminho de arquivo ou nome de produto.
 */
export function getLatestPrintMap(): Map<string, number> {
  const history = getPrintHistory();
  const map = new Map<string, number>();

  for (const entry of history) {
    if (entry.sourcePath && !map.has(entry.sourcePath)) {
      map.set(entry.sourcePath, entry.timestamp);
    }
    const nameKey = `name:${entry.productName.trim().toLowerCase()}`;
    if (!map.has(nameKey)) {
      map.set(nameKey, entry.timestamp);
    }
    if (entry.f7) {
      const f7Key = `f7:${entry.f7.trim()}`;
      if (!map.has(f7Key)) {
        map.set(f7Key, entry.timestamp);
      }
    }
  }

  return map;
}

/**
 * Filtra as entradas do histórico por período, formato e descrição/código F7.
 */
export function filterPrintHistory(
  entries: PrintHistoryEntry[],
  filters: PrintHistoryFilter
): PrintHistoryEntry[] {
  const now = Date.now();
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const todayMs = startOfToday.getTime();

  return entries.filter(item => {
    // 1. Filtro por período
    if (filters.period === 'today') {
      if (item.timestamp < todayMs) return false;
    } else if (filters.period === '7days') {
      const sevenDaysAgo = now - 7 * 24 * 60 * 60 * 1000;
      if (item.timestamp < sevenDaysAgo) return false;
    } else if (filters.period === '30days') {
      const thirtyDaysAgo = now - 30 * 24 * 60 * 60 * 1000;
      if (item.timestamp < thirtyDaysAgo) return false;
    } else if (filters.period === 'custom') {
      if (filters.startDate) {
        const start = new Date(filters.startDate).getTime();
        if (!isNaN(start) && item.timestamp < start) return false;
      }
      if (filters.endDate) {
        const end = new Date(filters.endDate);
        end.setHours(23, 59, 59, 999);
        const endMs = end.getTime();
        if (!isNaN(endMs) && item.timestamp > endMs) return false;
      }
    }

    // 2. Filtro por formato
    if (filters.format && filters.format !== 'all') {
      if (item.paper !== filters.format) return false;
    }

    // 3. Filtro por nome do produto ou código F7 (sem diferenciar acentos, com suporte a múltiplos termos e zeros à esquerda)
    if (filters.query && filters.query.trim()) {
      return matchesHistorySearch(
        {
          productName: item.productName,
          f7: item.f7,
          sourcePath: item.sourcePath,
        },
        filters.query
      );
    }

    return true;
  });
}

function normalizeHistorySearchText(value?: string | null): string {
  if (!value) return '';
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function stripLeadingZerosDigits(value: string): string {
  const digits = value.replace(/\D/g, '');
  if (!digits) return '';
  return digits.replace(/^0+/, '') || '0';
}

function matchesF7Token(entryF7: string | null | undefined, rawToken: string): 'exact' | 'partial' | null {
  if (!entryF7) return null;
  const cleanEntry = entryF7.trim().toLowerCase();
  const token = rawToken.replace(/^f7[:\-\s]*/i, '').trim().toLowerCase();
  if (!token) return null;

  if (cleanEntry === token) return 'exact';
  const entryNum = stripLeadingZerosDigits(cleanEntry);
  const tokenNum = stripLeadingZerosDigits(token);
  const tokenIsDigitsOnly = /^\d+$/.test(token);

  if (tokenIsDigitsOnly && entryNum && tokenNum) {
    if (entryNum === tokenNum) return 'exact';
    if (cleanEntry.includes(token) || entryNum.includes(tokenNum)) return 'partial';
  }
  if (cleanEntry.includes(token)) return 'partial';
  return null;
}

function scoreHistorySearchMatch(
  fields: {
    productName?: string | null;
    complement?: string | null;
    category?: string | null;
    unit?: string | null;
    f7?: string | null;
    sourcePsdName?: string | null;
    sourcePath?: string | null;
  },
  query?: string
): number {
  const normalizedQuery = normalizeHistorySearchText(query);
  if (!normalizedQuery) return 1;

  // Permite buscas do tipo "f7 6055" ou "f7:6055" tratando o prefixo "f7" como indicador de código
  const cleanedQuery = normalizedQuery.replace(/^f7[:\-\s]+(?=\d)/i, '');
  const tokens = cleanedQuery.split(' ').filter(Boolean);
  if (tokens.length === 0) return 1;

  const normName = normalizeHistorySearchText(fields.productName);
  const normComplement = normalizeHistorySearchText(fields.complement);
  const normCategory = normalizeHistorySearchText(fields.category);
  const normUnit = normalizeHistorySearchText(fields.unit);
  const normF7 = normalizeHistorySearchText(fields.f7);
  const normPsd = normalizeHistorySearchText(fields.sourcePsdName);
  const normPath = normalizeHistorySearchText(fields.sourcePath);

  const primaryHaystack = [normName, normComplement, normCategory, normUnit, normF7]
    .filter(Boolean)
    .join(' ');
  const fullHaystack = [primaryHaystack, normPsd, normPath].filter(Boolean).join(' ');

  let score = 0;
  for (const token of tokens) {
    const f7Match = matchesF7Token(fields.f7, token);
    if (f7Match === 'exact') {
      score += 120;
      continue;
    }
    if (normName.startsWith(token)) {
      score += 80;
      continue;
    }
    if (normName.includes(token)) {
      score += 60;
      continue;
    }
    if (f7Match === 'partial') {
      score += 55;
      continue;
    }
    if (primaryHaystack.includes(token)) {
      score += 40;
      continue;
    }
    if (fullHaystack.includes(token)) {
      score += 20;
      continue;
    }
    return 0;
  }

  if (normName === cleanedQuery) score += 100;
  else if (normName.startsWith(cleanedQuery)) score += 45;

  return score;
}

function matchesHistorySearch(
  fields: Parameters<typeof scoreHistorySearchMatch>[0],
  query?: string
): boolean {
  return scoreHistorySearchMatch(fields, query) > 0;
}

// ============================================================================
// Fila de Produtos Adicionados / Editados (persistida no Histórico)
// ============================================================================

function buildProductQueueKey(document: Cartaz, activePath?: string | null): string {
  if (activePath && activePath.trim()) {
    return `path:${activePath.trim().replace(/\//g, '\\').toLowerCase()}`;
  }
  return `doc:${document.id}`;
}

export function getProductQueueHistory(): ProductQueueHistoryEntry[] {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') {
    return [...memoryProductQueueFallback];
  }
  try {
    const raw = localStorage.getItem(PRODUCT_QUEUE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed as ProductQueueHistoryEntry[];
  } catch {
    return [...memoryProductQueueFallback];
  }
}

export function saveProductQueueHistory(entries: ProductQueueHistoryEntry[]): void {
  const bounded = entries.slice(0, MAX_PRODUCT_QUEUE_ENTRIES);
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') {
    memoryProductQueueFallback = bounded;
    return;
  }
  try {
    localStorage.setItem(PRODUCT_QUEUE_STORAGE_KEY, JSON.stringify(bounded));
  } catch {
    // Fallback em caso de cota excedida: remove snapshots grandes dos itens mais antigos primeiro
    const compact = bounded.map((entry, idx) =>
      idx < 10 ? entry : { ...entry, snapshotJson: undefined }
    );
    try {
      localStorage.setItem(PRODUCT_QUEUE_STORAGE_KEY, JSON.stringify(compact));
    } catch {
      const metadataOnly = bounded.map(entry => ({ ...entry, snapshotJson: undefined }));
      try {
        localStorage.setItem(PRODUCT_QUEUE_STORAGE_KEY, JSON.stringify(metadataOnly));
      } catch {
        memoryProductQueueFallback = bounded;
      }
    }
  }
  notifyProductQueueListeners();
}

/**
 * Registra ou atualiza um cartaz na Fila de Produtos do Histórico sempre que o operador
 * abre, edita ou salva um cartaz. Deduplica por caminho ou ID do documento e move o item
 * atualizado para o topo da fila.
 */
export function recordProductQueueEntry(params: {
  document: Cartaz;
  activePath?: string | null;
  action: ProductQueueAction;
  timestamp?: number;
}): ProductQueueHistoryEntry {
  const { document, activePath, action } = params;
  const ts = params.timestamp ?? Date.now();
  const id = buildProductQueueKey(document, activePath);
  const current = getProductQueueHistory();
  const existing = current.find(
    entry =>
      entry.id === id ||
      (!activePath && entry.documentId === document.id && !entry.sourcePath)
  );

  const sourcePsdName =
    document.layout.template === 'imported-psd'
      ? document.layout.artwork.source.fileName || null
      : null;

  let snapshotJson: string | undefined;
  try {
    const serialized = serialize(document);
    if (serialized.length <= MAX_SNAPSHOT_JSON_CHARS) {
      snapshotJson = serialized;
    } else if (document.layout.template === 'imported-psd') {
      // Versão compacta sem preview duplicado quando o PSD embutido é muito grande
      const slimDoc: Cartaz = {
        ...document,
        layout: {
          ...document.layout,
          artwork: {
            ...document.layout.artwork,
            originalPreview: '',
          },
        },
      };
      const slimSerialized = serialize(slimDoc);
      if (slimSerialized.length <= MAX_SNAPSHOT_JSON_CHARS) {
        snapshotJson = slimSerialized;
      }
    }
  } catch {
    snapshotJson = existing?.snapshotJson;
  }

  const nextEntry: ProductQueueHistoryEntry = {
    id,
    documentId: document.id,
    productName: (document.product.name || 'SEM NOME').trim(),
    complement: document.product.complement?.trim() || undefined,
    category: document.product.category?.trim() || undefined,
    unit: document.product.unit?.trim() || undefined,
    priceCents: document.product.priceCents ?? 0,
    hasBoxPrice: Boolean(document.product.hasBoxPrice),
    boxPriceCents: document.product.hasBoxPrice ? document.product.boxPriceCents : undefined,
    boxQuantity: document.product.hasBoxPrice ? document.product.boxQuantity : undefined,
    f7: document.product.productCode || null,
    sourcePath: activePath || existing?.sourcePath || null,
    sourcePsdName,
    posterModel: getPosterModel(document),
    paper: document.layout.paper || 'A5',
    action,
    updatedAt: ts,
    formattedDate: formatDatePtBr(ts),
    snapshotJson: snapshotJson ?? existing?.snapshotJson,
  };

  const remaining = current.filter(
    entry =>
      entry.id !== id &&
      !(entry.documentId === document.id && (!entry.sourcePath || entry.sourcePath === nextEntry.sourcePath))
  );
  saveProductQueueHistory([nextEntry, ...remaining]);
  return nextEntry;
}

export function removeProductQueueEntry(id: string): ProductQueueHistoryEntry[] {
  const next = getProductQueueHistory().filter(entry => entry.id !== id);
  saveProductQueueHistory(next);
  return next;
}

export function clearProductQueueHistory(): void {
  if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(PRODUCT_QUEUE_STORAGE_KEY);
    } catch {}
  }
  memoryProductQueueFallback = [];
  notifyProductQueueListeners();
}

export function filterProductQueueHistory(
  entries: ProductQueueHistoryEntry[],
  query?: string
): ProductQueueHistoryEntry[] {
  const normalizedQuery = normalizeHistorySearchText(query);
  if (!normalizedQuery) return entries;

  const scored: Array<{ entry: ProductQueueHistoryEntry; score: number; index: number }> = [];
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    const score = scoreHistorySearchMatch(
      {
        productName: entry.productName,
        complement: entry.complement,
        category: entry.category,
        unit: entry.unit,
        f7: entry.f7,
        sourcePsdName: entry.sourcePsdName,
        sourcePath: entry.sourcePath,
      },
      normalizedQuery
    );
    if (score > 0) {
      scored.push({ entry, score, index });
    }
  }

  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.index - b.index));
  return scored.map(item => item.entry);
}

