/**
 * Piloto "A6 no topo da folha A4" — persistência da configuração de
 * montagem (plano §3.6): preset GLOBAL, por instalação (decisão D2),
 * em `localStorage`, no mesmo padrão das margens da impressora
 * (`loadPrintMarginsMm`/`savePrintMarginsMm`): chave própria, JSON
 * normalizado e degradação tolerante — JSON malformado ou campos
 * inválidos voltam ao padrão sem erro.
 *
 * O preset guarda: o formato da arte selecionado (evolução §11), a
 * preferência de snap (D7), a lista de registros de calibração (cada
 * um com sua chave, §3.4) e, opcionalmente, a última montagem manual
 * como ponto de partida (só é reaplicada à mesma arte, por pixels
 * naturais idênticos — ver MontagemPreview).
 */

import type { ArtFormat, CalibrationKey, CalibrationRecord, ScaleMode } from './types';
import { calibrationKeysEqual, normalizeCalibrationKey, normalizeCalibrationRecord } from './calibration';

export const MONTAGEM_PRESET_STORAGE_KEY = 'skalee_montagem_preset_a6_topo_a4';

export interface MontagemLastState {
  artFormat: ArtFormat;
  scaleMode: ScaleMode;
  artNaturalPx: { width: number; height: number };
  leftMm: number;
  topMm: number;
  artWidthMm: number;
}

export interface MontagemPreset {
  version: 1;
  artFormat: ArtFormat;
  snapEnabled: boolean;
  calibrations: CalibrationRecord[];
  lastState: MontagemLastState | null;
}

export const DEFAULT_MONTAGEM_PRESET: MontagemPreset = {
  version: 1,
  artFormat: 'A6',
  snapEnabled: true,
  calibrations: [],
  lastState: null,
};

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): StorageLike | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function finiteOr(value: unknown, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeLastState(raw: unknown): MontagemLastState | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<MontagemLastState>;
  const px = r.artNaturalPx;
  if (!px || !(Number(px.width) > 0) || !(Number(px.height) > 0)) return null;
  if (!(finiteOr(r.artWidthMm, 0) > 0)) return null;
  return {
    artFormat: r.artFormat === 'A5' ? 'A5' : 'A6',
    scaleMode:
      r.scaleMode === 'fit-box' || r.scaleMode === 'physical' ? r.scaleMode : 'manual',
    artNaturalPx: { width: Number(px.width), height: Number(px.height) },
    leftMm: finiteOr(r.leftMm, 0),
    topMm: finiteOr(r.topMm, 0),
    artWidthMm: finiteOr(r.artWidthMm, 0),
  };
}

/** Normaliza qualquer valor lido para um preset seguro (degradação
 * tolerante: o que não valida, volta ao padrão — nunca lança). */
export function normalizeMontagemPreset(raw: unknown): MontagemPreset {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_MONTAGEM_PRESET };
  const r = raw as Partial<MontagemPreset>;
  const calibrations: CalibrationRecord[] = [];
  if (Array.isArray(r.calibrations)) {
    for (const item of r.calibrations) {
      const record = normalizeCalibrationRecord(item);
      if (record) calibrations.push(record);
    }
  }
  return {
    version: 1,
    artFormat: r.artFormat === 'A5' ? 'A5' : 'A6',
    snapEnabled: typeof r.snapEnabled === 'boolean' ? r.snapEnabled : true,
    calibrations,
    lastState: normalizeLastState(r.lastState),
  };
}

export function loadMontagemPreset(storage?: StorageLike | null): MontagemPreset {
  const store = storage ?? defaultStorage();
  if (!store) return { ...DEFAULT_MONTAGEM_PRESET };
  try {
    const raw = store.getItem(MONTAGEM_PRESET_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_MONTAGEM_PRESET };
    return normalizeMontagemPreset(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_MONTAGEM_PRESET };
  }
}

export function saveMontagemPreset(preset: MontagemPreset, storage?: StorageLike | null): void {
  const store = storage ?? defaultStorage();
  if (!store) return;
  try {
    store.setItem(MONTAGEM_PRESET_STORAGE_KEY, JSON.stringify(normalizeMontagemPreset(preset)));
  } catch {}
}

/** Insere ou substitui (mesma chave) um registro de calibração. */
export function upsertCalibration(
  preset: MontagemPreset,
  record: CalibrationRecord
): MontagemPreset {
  const key = normalizeCalibrationKey(record.key);
  const calibrations = preset.calibrations.filter(
    existing => !calibrationKeysEqual(existing.key, key)
  );
  calibrations.push({ ...record, key });
  return { ...preset, calibrations };
}

/**
 * Busca o registro cuja chave bate EXATAMENTE com a situação atual.
 * Chave diferente (impressora, papel, orientação ou configurações) ⇒
 * null: a calibração NÃO é reutilizada nem interpolada (§3.4).
 */
export function findCalibrationForKey(
  preset: MontagemPreset,
  key: CalibrationKey
): CalibrationRecord | null {
  const wanted = normalizeCalibrationKey(key);
  return preset.calibrations.find(record => calibrationKeysEqual(record.key, wanted)) ?? null;
}
