import type { Cartaz, ImportedArtwork, PosterTemplateModel } from './types';
import { formatCentsBr } from './presentation';
import { getPosterModel } from '../psd/templateService';

export type SaveHistoryReason = 'manual' | 'autosave' | 'save-as' | 'pre-restore' | 'opened';

export interface SaveHistorySummary {
  name: string;
  complement: string;
  category: string;
  priceCents: number;
  unit: string;
  f7?: string;
  paper: string;
  orientation: string;
  posterModel: PosterTemplateModel;
  isPsd: boolean;
  hasBoxPrice: boolean;
  boxPriceCents?: number;
  validityText?: string;
}

export interface SaveHistoryEntry {
  id: string;
  docId: string;
  filePath: string | null;
  normalizedPath: string | null;
  savedAt: string;
  reason: SaveHistoryReason;
  signature: string;
  summary: SaveHistorySummary;
  previewDataUrl?: string | null;
  document: Cartaz;
}

interface StoredArtworkAssetRefs {
  staticBackgroundAssetId?: string;
  originalPreviewAssetId?: string;
}

interface StoredSaveHistoryRecord {
  id: string;
  docId: string;
  filePath: string | null;
  normalizedPath: string | null;
  savedAt: string;
  reason: SaveHistoryReason;
  signature: string;
  summary: SaveHistorySummary;
  assetRefs?: StoredArtworkAssetRefs;
  document: Cartaz;
}

interface StoredAssetRecord {
  id: string;
  data: string;
}

const DB_NAME = 'skalee_save_history_v1';
const DB_VERSION = 1;
const STORE_ENTRIES = 'entries';
const STORE_ASSETS = 'assets';
const MAX_VERSIONS_PER_DOCUMENT = 25;
const ASSET_OFFLOAD_MIN_LENGTH = 4096;

// In-memory fallback (used in Node/SSR unit tests and environments without IndexedDB)
const memoryEntries = new Map<string, StoredSaveHistoryRecord>();
const memoryAssets = new Map<string, string>();

// Subscribers notified whenever history changes
const listeners = new Set<() => void>();

export function subscribeSaveHistory(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function notifySaveHistoryChanged(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Ignore subscriber errors
    }
  }
}

export function normalizeHistoryPath(path: string | null | undefined): string | null {
  if (!path || typeof path !== 'string') return null;
  const cleaned = path
    .trim()
    .replace(/^\\\\\?\\/, '')
    .replace(/\\/g, '/')
    .toLowerCase();
  return cleaned.length > 0 ? cleaned : null;
}

function cloneDocument<T>(value: T): T {
  if (typeof structuredClone === 'function') {
    return structuredClone(value);
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

function fastStringHash(input: string): string {
  let h1 = 0xdeadbeef ^ input.length;
  let h2 = 0x41c6ce57 ^ input.length;
  // Sample large strings cleanly while still including length & head/middle/tail
  const step = input.length > 8192 ? Math.floor(input.length / 2048) : 1;
  for (let i = 0; i < input.length; i += step) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const combined = 4294967296 * (2097151 & h2) + (h1 >>> 0);
  return `a_${input.length.toString(36)}_${combined.toString(36)}`;
}

export function computeDocumentVersionSignature(doc: Cartaz): string {
  const posterModel = getPosterModel(doc);
  const p = doc.product;
  const basePayload: Record<string, unknown> = {
    name: p.name ?? '',
    complement: p.complement ?? '',
    category: p.category ?? '',
    priceCents: p.priceCents ?? 0,
    unit: p.unit ?? '',
    productCode: p.productCode ?? '',
    validityText: p.validityText ?? '',
    hasBoxPrice: Boolean(p.hasBoxPrice),
    boxQuantity: p.boxQuantity ?? null,
    boxUnitLabel: p.boxUnitLabel ?? '',
    boxPriceCents: p.boxPriceCents ?? null,
    boxPackageType: p.boxPackageType ?? '',
    boxPackageLabel: p.boxPackageLabel ?? '',
    unitBadgeMode: p.unitBadgeMode ?? '',
    template: doc.layout.template,
    paper: doc.layout.paper,
    orientation: doc.layout.orientation,
    customWidthMm: doc.layout.customWidthMm ?? null,
    customHeightMm: doc.layout.customHeightMm ?? null,
    posterModel,
  };

  if (doc.layout.template === 'imported-psd') {
    const art = doc.layout.artwork;
    basePayload.psd = {
      sha256: art.source?.sha256 ?? '',
      sourcePath: normalizeHistoryPath(art.source?.sourcePath) ?? '',
      artworkModel: art.posterModel ?? '',
      priceParts: (art.priceParts ?? []).map(part => ({
        role: part.role,
        layerId: part.layerId,
        adj: part.adjustments ?? null,
      })),
      templateParts: (art.templateParts ?? []).map(part => ({
        role: part.role,
        layerId: part.layerId,
        adj: part.adjustments ?? null,
      })),
    };
  }

  return fastStringHash(JSON.stringify(basePayload));
}

export function extractSaveHistorySummary(doc: Cartaz): SaveHistorySummary {
  const p = doc.product;
  return {
    name: p.name?.trim() || 'Sem nome',
    complement: p.complement?.trim() || '',
    category: p.category?.trim() || '',
    priceCents: typeof p.priceCents === 'number' && Number.isFinite(p.priceCents) ? p.priceCents : 0,
    unit: p.unit?.trim() || '',
    f7: p.productCode?.trim() || undefined,
    paper: doc.layout.paper || 'A5',
    orientation: doc.layout.orientation || 'portrait',
    posterModel: getPosterModel(doc),
    isPsd: doc.layout.template === 'imported-psd',
    hasBoxPrice: Boolean(p.hasBoxPrice),
    boxPriceCents: p.hasBoxPrice ? p.boxPriceCents : undefined,
    validityText: p.validityText?.trim() || undefined,
  };
}

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openHistoryDb(): Promise<IDBDatabase | null> {
  if (!hasIndexedDb()) return Promise.resolve(null);
  if (dbPromise) return dbPromise;

  dbPromise = new Promise(resolve => {
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_ENTRIES)) {
          const store = db.createObjectStore(STORE_ENTRIES, { keyPath: 'id' });
          store.createIndex('docId', 'docId', { unique: false });
          store.createIndex('normalizedPath', 'normalizedPath', { unique: false });
          store.createIndex('savedAt', 'savedAt', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_ASSETS)) {
          db.createObjectStore(STORE_ASSETS, { keyPath: 'id' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => {
        dbPromise = null;
        resolve(null);
      };
    } catch {
      dbPromise = null;
      resolve(null);
    }
  });

  return dbPromise;
}

function idbRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

function idbTransactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

async function getAllStoredRecords(): Promise<StoredSaveHistoryRecord[]> {
  const db = await openHistoryDb();
  if (!db) {
    return Array.from(memoryEntries.values()).map(r => cloneDocument(r));
  }
  try {
    const tx = db.transaction(STORE_ENTRIES, 'readonly');
    const records = await idbRequest<StoredSaveHistoryRecord[]>(tx.objectStore(STORE_ENTRIES).getAll());
    return records ?? [];
  } catch {
    return Array.from(memoryEntries.values()).map(r => cloneDocument(r));
  }
}

async function getStoredAsset(id: string): Promise<string | undefined> {
  if (memoryAssets.has(id)) return memoryAssets.get(id);
  const db = await openHistoryDb();
  if (!db) return undefined;
  try {
    const tx = db.transaction(STORE_ASSETS, 'readonly');
    const rec = await idbRequest<StoredAssetRecord | undefined>(tx.objectStore(STORE_ASSETS).get(id));
    if (rec?.data) {
      memoryAssets.set(id, rec.data);
      return rec.data;
    }
  } catch {
    // Fallback to memory cache
  }
  return undefined;
}

async function putRecordAndAssets(
  record: StoredSaveHistoryRecord,
  newAssets: StoredAssetRecord[]
): Promise<void> {
  memoryEntries.set(record.id, cloneDocument(record));
  for (const asset of newAssets) {
    memoryAssets.set(asset.id, asset.data);
  }

  const db = await openHistoryDb();
  if (!db) return;

  try {
    const tx = db.transaction([STORE_ENTRIES, STORE_ASSETS], 'readwrite');
    const assetStore = tx.objectStore(STORE_ASSETS);
    for (const asset of newAssets) {
      assetStore.put(asset);
    }
    tx.objectStore(STORE_ENTRIES).put(record);
    await idbTransactionDone(tx);
  } catch {
    // Already safely persisted in memory fallback
  }
}

async function deleteStoredRecordsByIds(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  for (const id of ids) {
    memoryEntries.delete(id);
  }

  const db = await openHistoryDb();
  if (!db) {
    garbageCollectMemoryAssets();
    return;
  }

  try {
    const tx = db.transaction([STORE_ENTRIES, STORE_ASSETS], 'readwrite');
    const entryStore = tx.objectStore(STORE_ENTRIES);
    for (const id of ids) {
      entryStore.delete(id);
    }
    await idbTransactionDone(tx);
    await garbageCollectUnusedAssets(db);
  } catch {
    garbageCollectMemoryAssets();
  }
}

function collectReferencedAssetIds(records: StoredSaveHistoryRecord[]): Set<string> {
  const used = new Set<string>();
  for (const rec of records) {
    if (rec.assetRefs?.staticBackgroundAssetId) used.add(rec.assetRefs.staticBackgroundAssetId);
    if (rec.assetRefs?.originalPreviewAssetId) used.add(rec.assetRefs.originalPreviewAssetId);
  }
  return used;
}

function garbageCollectMemoryAssets(): void {
  const used = collectReferencedAssetIds(Array.from(memoryEntries.values()));
  for (const key of memoryAssets.keys()) {
    if (!used.has(key)) {
      memoryAssets.delete(key);
    }
  }
}

async function garbageCollectUnusedAssets(db: IDBDatabase): Promise<void> {
  try {
    const readTx = db.transaction([STORE_ENTRIES, STORE_ASSETS], 'readonly');
    const [entries, assetKeys] = await Promise.all([
      idbRequest<StoredSaveHistoryRecord[]>(readTx.objectStore(STORE_ENTRIES).getAll()),
      idbRequest<IDBValidKey[]>(readTx.objectStore(STORE_ASSETS).getAllKeys()),
    ]);
    const used = collectReferencedAssetIds(entries ?? []);
    const staleKeys = (assetKeys ?? [])
      .map(k => String(k))
      .filter(k => !used.has(k));

    for (const key of staleKeys) {
      memoryAssets.delete(key);
    }
    if (staleKeys.length === 0) return;

    const writeTx = db.transaction(STORE_ASSETS, 'readwrite');
    const store = writeTx.objectStore(STORE_ASSETS);
    for (const key of staleKeys) {
      store.delete(key);
    }
    await idbTransactionDone(writeTx);
  } catch {
    // Non-fatal cleanup
  }
}

function dehydrateDocumentForStorage(doc: Cartaz): {
  storedDoc: Cartaz;
  assetRefs?: StoredArtworkAssetRefs;
  newAssets: StoredAssetRecord[];
} {
  const copy = cloneDocument(doc);
  if (copy.layout.template !== 'imported-psd') {
    return { storedDoc: copy, newAssets: [] };
  }

  const artwork: ImportedArtwork = copy.layout.artwork;
  const assetRefs: StoredArtworkAssetRefs = {};
  const newAssets: StoredAssetRecord[] = [];

  if (artwork.staticBackground && artwork.staticBackground.length >= ASSET_OFFLOAD_MIN_LENGTH) {
    const assetId = fastStringHash(artwork.staticBackground);
    assetRefs.staticBackgroundAssetId = assetId;
    newAssets.push({ id: assetId, data: artwork.staticBackground });
    artwork.staticBackground = '';
  }

  if (artwork.originalPreview && artwork.originalPreview.length >= ASSET_OFFLOAD_MIN_LENGTH) {
    const assetId = fastStringHash(artwork.originalPreview);
    assetRefs.originalPreviewAssetId = assetId;
    newAssets.push({ id: assetId, data: artwork.originalPreview });
    artwork.originalPreview = '';
  }

  const hasRefs = Boolean(assetRefs.staticBackgroundAssetId || assetRefs.originalPreviewAssetId);
  return {
    storedDoc: copy,
    assetRefs: hasRefs ? assetRefs : undefined,
    newAssets,
  };
}

async function hydrateStoredRecord(rec: StoredSaveHistoryRecord): Promise<SaveHistoryEntry> {
  const doc = cloneDocument(rec.document);
  let previewDataUrl: string | null = null;

  if (doc.layout.template === 'imported-psd') {
    if (rec.assetRefs?.staticBackgroundAssetId) {
      const bg = await getStoredAsset(rec.assetRefs.staticBackgroundAssetId);
      if (bg) {
        doc.layout.artwork.staticBackground = bg;
      }
    }
    if (rec.assetRefs?.originalPreviewAssetId) {
      const prev = await getStoredAsset(rec.assetRefs.originalPreviewAssetId);
      if (prev) {
        doc.layout.artwork.originalPreview = prev;
      }
    }
    previewDataUrl = doc.layout.artwork.originalPreview || doc.layout.artwork.staticBackground || null;
  }

  return {
    id: rec.id,
    docId: rec.docId,
    filePath: rec.filePath,
    normalizedPath: rec.normalizedPath,
    savedAt: rec.savedAt,
    reason: rec.reason,
    signature: rec.signature,
    summary: rec.summary,
    previewDataUrl,
    document: doc,
  };
}

function matchesDocument(
  rec: Pick<StoredSaveHistoryRecord, 'docId' | 'normalizedPath'>,
  docId: string,
  normPath: string | null
): boolean {
  if (normPath && rec.normalizedPath && rec.normalizedPath === normPath) {
    return true;
  }
  if (docId && rec.docId === docId) {
    // If both have explicit different file paths (e.g. duplicated/relocated), do not cross-match
    if (normPath && rec.normalizedPath && rec.normalizedPath !== normPath) {
      return false;
    }
    return true;
  }
  return false;
}

function createVersionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `ver_${crypto.randomUUID()}`;
  }
  return `ver_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

/**
 * Records a save-history snapshot for the given document.
 * Automatically suppresses consecutive identical snapshots (same content signature)
 * and trims the oldest snapshots above `MAX_VERSIONS_PER_DOCUMENT`.
 */
export async function recordSaveVersion(
  doc: Cartaz,
  filePath: string | null,
  reason: SaveHistoryReason,
  options?: { force?: boolean }
): Promise<SaveHistoryEntry | null> {
  const normPath = normalizeHistoryPath(filePath);
  const signature = computeDocumentVersionSignature(doc);
  const allRecords = await getAllStoredRecords();
  const matching = allRecords
    .filter(r => matchesDocument(r, doc.id, normPath))
    .sort((a, b) => b.savedAt.localeCompare(a.savedAt));

  const latest = matching[0];
  if (!options?.force && latest && latest.signature === signature) {
    // If the document was previously unsaved (normalizedPath === null) and now has a path,
    // upgrade the path link on existing entries for this docId so they stay attached to the file.
    if (normPath && !latest.normalizedPath) {
      const updated = { ...latest, filePath, normalizedPath: normPath };
      await putRecordAndAssets(updated, []);
      notifySaveHistoryChanged();
    }
    return null;
  }

  // Upgrade any earlier unsaved entries of this same docId to carry the new filePath
  if (normPath) {
    const unsavedMatches = matching.filter(r => !r.normalizedPath && r.docId === doc.id);
    for (const oldRec of unsavedMatches) {
      await putRecordAndAssets({ ...oldRec, filePath, normalizedPath: normPath }, []);
    }
  }

  const { storedDoc, assetRefs, newAssets } = dehydrateDocumentForStorage(doc);
  const record: StoredSaveHistoryRecord = {
    id: createVersionId(),
    docId: doc.id,
    filePath: filePath ?? null,
    normalizedPath: normPath,
    savedAt: new Date().toISOString(),
    reason,
    signature,
    summary: extractSaveHistorySummary(doc),
    assetRefs,
    document: storedDoc,
  };

  await putRecordAndAssets(record, newAssets);

  // Prune excess versions for this document (keep newest MAX_VERSIONS_PER_DOCUMENT)
  const totalAfter = [record, ...matching];
  if (totalAfter.length > MAX_VERSIONS_PER_DOCUMENT) {
    const toDelete = totalAfter.slice(MAX_VERSIONS_PER_DOCUMENT).map(r => r.id);
    await deleteStoredRecordsByIds(toDelete);
  }

  notifySaveHistoryChanged();
  return hydrateStoredRecord(record);
}

/**
 * Lists all saved versions for the currently open document (newest first).
 */
export async function listSaveVersions(
  docId: string,
  filePath: string | null
): Promise<SaveHistoryEntry[]> {
  const normPath = normalizeHistoryPath(filePath);
  const allRecords = await getAllStoredRecords();
  const matching = allRecords
    .filter(r => matchesDocument(r, docId, normPath))
    .sort((a, b) => b.savedAt.localeCompare(a.savedAt));

  return Promise.all(matching.map(hydrateStoredRecord));
}

/**
 * Deletes a single save-history entry by ID.
 */
export async function deleteSaveVersion(entryId: string): Promise<void> {
  await deleteStoredRecordsByIds([entryId]);
  notifySaveHistoryChanged();
}

/**
 * Clears all save-history entries for a specific document.
 */
export async function clearDocumentSaveVersions(
  docId: string,
  filePath: string | null
): Promise<void> {
  const normPath = normalizeHistoryPath(filePath);
  const allRecords = await getAllStoredRecords();
  const toDelete = allRecords
    .filter(r => matchesDocument(r, docId, normPath))
    .map(r => r.id);

  if (toDelete.length === 0) return;
  await deleteStoredRecordsByIds(toDelete);
  notifySaveHistoryChanged();
}

/**
 * Human-readable labels for each save trigger reason.
 */
export function getSaveReasonLabel(reason: SaveHistoryReason): string {
  switch (reason) {
    case 'manual':
      return 'Salvo manualmente';
    case 'autosave':
      return 'Auto-save';
    case 'save-as':
      return 'Salvar Como';
    case 'pre-restore':
      return 'Antes de restaurar';
    case 'opened':
      return 'Ao abrir';
    default:
      return 'Versão salva';
  }
}

export function getPosterModelShortLabel(model: PosterTemplateModel): string {
  switch (model) {
    case 'caixa':
      return 'Caixa';
    case 'vencimento':
      return 'Vencimento';
    case 'destaque':
      return 'Destaque';
    case 'scantech':
      return 'Scantech';
    default:
      return 'Oferta';
  }
}

/**
 * Produces concise Portuguese diff badges comparing a saved version against the active Editor document.
 * Returns an empty array when the version is identical to the current document.
 */
export function diffSaveVersionSummary(version: SaveHistoryEntry, currentDoc: Cartaz): string[] {
  const currentSig = computeDocumentVersionSignature(currentDoc);
  if (version.signature === currentSig) {
    return [];
  }

  const diffs: string[] = [];
  const v = version.document.product;
  const c = currentDoc.product;

  if ((v.priceCents ?? 0) !== (c.priceCents ?? 0)) {
    diffs.push(`Preço era R$ ${formatCentsBr(v.priceCents ?? 0)}`);
  }

  if ((v.name ?? '').trim() !== (c.name ?? '').trim()) {
    diffs.push('Nome diferente');
  }

  if ((v.complement ?? '').trim() !== (c.complement ?? '').trim() || (v.category ?? '').trim() !== (c.category ?? '').trim()) {
    diffs.push('Descrição/detalhe');
  }

  if ((v.unit ?? '').trim() !== (c.unit ?? '').trim()) {
    diffs.push(`Embalagem: ${v.unit?.trim() || 'vazia'}`);
  }

  const vModel = getPosterModel(version.document);
  const cModel = getPosterModel(currentDoc);
  if (vModel !== cModel) {
    diffs.push(`Modelo: ${getPosterModelShortLabel(vModel)}`);
  }

  if (version.document.layout.paper !== currentDoc.layout.paper || version.document.layout.orientation !== currentDoc.layout.orientation) {
    diffs.push(`Formato: ${version.document.layout.paper}`);
  }

  if (Boolean(v.hasBoxPrice) !== Boolean(c.hasBoxPrice) || (v.hasBoxPrice && v.boxPriceCents !== c.boxPriceCents)) {
    diffs.push(v.hasBoxPrice ? 'Com Caixa Fechada' : 'Sem Caixa Fechada');
  }

  if ((v.validityText ?? '').trim() !== (c.validityText ?? '').trim()) {
    diffs.push('Validade diferente');
  }

  if ((v.productCode ?? '').trim() !== (c.productCode ?? '').trim()) {
    diffs.push(v.productCode ? `F7: ${v.productCode}` : 'Sem F7');
  }

  if (diffs.length === 0) {
    diffs.push('Ajustes de posição/camadas');
  }

  return diffs;
}

/**
 * Resets in-memory history state (intended for deterministic unit tests).
 */
export function resetSaveHistoryForTests(): void {
  memoryEntries.clear();
  memoryAssets.clear();
  notifySaveHistoryChanged();
}

/**
 * Exposes asset store size for testing deduplication.
 */
export function getInMemoryAssetCountForTests(): number {
  return memoryAssets.size;
}
