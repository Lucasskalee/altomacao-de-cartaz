/**
 * Piloto "A6 no topo da folha A4" — calibração da área imprimível
 * (plano §3.4, §5.2; critério adicional 2).
 *
 * A área imprimível NÃO é presumida: ela nasce de uma folha de
 * calibração impressa a 100% sem fit e medida com régua. As margens
 * medidas viram um `CalibrationRecord` associado à chave (impressora +
 * papel da folha + orientação + configurações relevantes); chave que
 * não bate ⇒ a calibração não é reutilizada.
 *
 * Cuidado adicional do Lucas (2026-12-12): a folha de calibração tem
 * REFERÊNCIAS INTERNAS MENSURÁVEIS — uma moldura a 10 mm das bordas,
 * cruzes internas numa grade de 50 mm e a cruz do centro — para
 * continuar mensurável MESMO se as marcas das bordas forem cortadas
 * pela área imprimível do dispositivo: mede-se a distância real da
 * moldura interna à borda da folha e compara-se com os 10 mm nominais.
 */

import { readPsd, writePsd, type Psd } from 'ag-psd';
import {
  defaultDirectExportIo,
  preparePsdForWriting,
  type ScantechDirectExportIo,
} from '../scantech/directExport';
import {
  applyRealSizePrintSettings,
  type PrintPrepReport,
} from '../scantech/formatConversion';
import { MONTAGE_SHEET_MM, type CalibrationKey, type CalibrationRecord } from './types';
import { mmToPx } from './geometry';
import type { MontagemCanvasFactory } from './exportMontagem';

// ---------------------------------------------------------------------------
// Chave de calibração
// ---------------------------------------------------------------------------

/** Fingerprint das configurações relevantes do piloto: a medição só
 * vale para impressão a 100%, sem ajustar à mídia. */
export const DEFAULT_SETTINGS_FINGERPRINT = 'escala 100%, sem ajustar à mídia';

export function normalizeCalibrationKey(key: CalibrationKey): CalibrationKey {
  return {
    printerLabel: String(key.printerLabel ?? '').trim(),
    paperFormat: String(key.paperFormat ?? 'A4').trim().toUpperCase() || 'A4',
    orientation: key.orientation === 'landscape' ? 'landscape' : 'portrait',
    settingsFingerprint:
      String(key.settingsFingerprint ?? '').trim() || DEFAULT_SETTINGS_FINGERPRINT,
  };
}

export function buildCalibrationKey(input: {
  printerLabel: string;
  paperFormat?: string;
  orientation?: 'portrait' | 'landscape';
  settingsFingerprint?: string;
}): CalibrationKey {
  return normalizeCalibrationKey({
    printerLabel: input.printerLabel,
    paperFormat: input.paperFormat ?? 'A4',
    orientation: input.orientation ?? 'portrait',
    settingsFingerprint: input.settingsFingerprint ?? DEFAULT_SETTINGS_FINGERPRINT,
  });
}

/** Igualdade de chave: rótulo da impressora e fingerprint sem distinção
 * de caixa; papel e orientação exatos (já normalizados). */
export function calibrationKeysEqual(a: CalibrationKey, b: CalibrationKey): boolean {
  const na = normalizeCalibrationKey(a);
  const nb = normalizeCalibrationKey(b);
  return (
    na.printerLabel.toLowerCase() === nb.printerLabel.toLowerCase() &&
    na.paperFormat === nb.paperFormat &&
    na.orientation === nb.orientation &&
    na.settingsFingerprint.toLowerCase() === nb.settingsFingerprint.toLowerCase()
  );
}

// ---------------------------------------------------------------------------
// Registro a partir das medidas
// ---------------------------------------------------------------------------

function clampMarginMm(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(Math.min(100, n) * 10) / 10;
}

/**
 * Cria o registro a partir das margens MEDIDAS com a régua (distância
 * da borda da folha até onde a tinta realmente começa, por lado).
 * Lança erro com mensagem clara quando a medição é impossível
 * (impressora sem rótulo ou margens que fecham a folha).
 */
export function createCalibrationRecord(input: {
  key: CalibrationKey;
  marginsMm: { top: number; right: number; bottom: number; left: number };
  measuredAt?: Date;
  sheet?: { widthMm: number; heightMm: number };
}): CalibrationRecord {
  const key = normalizeCalibrationKey(input.key);
  if (!key.printerLabel) {
    throw new Error('Informe o rótulo da impressora para salvar a calibração.');
  }
  const sheet = input.sheet ?? MONTAGE_SHEET_MM;
  const marginsMm = {
    top: clampMarginMm(input.marginsMm.top),
    right: clampMarginMm(input.marginsMm.right),
    bottom: clampMarginMm(input.marginsMm.bottom),
    left: clampMarginMm(input.marginsMm.left),
  };
  if (marginsMm.left + marginsMm.right >= sheet.widthMm) {
    throw new Error('As margens esquerda + direita medidas fecham a largura da folha; confira a medição.');
  }
  if (marginsMm.top + marginsMm.bottom >= sheet.heightMm) {
    throw new Error('As margens superior + inferior medidas fecham a altura da folha; confira a medição.');
  }
  return {
    key,
    marginsMm,
    validatedAt: (input.measuredAt ?? new Date()).toISOString(),
    source: 'calibracao-medida',
  };
}

/** Normaliza um registro lido da persistência (null = inválido, some). */
export function normalizeCalibrationRecord(raw: unknown): CalibrationRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<CalibrationRecord>;
  if (!r.key || typeof r.key !== 'object' || !r.marginsMm) return null;
  try {
    return createCalibrationRecord({
      key: r.key as CalibrationKey,
      marginsMm: r.marginsMm,
      measuredAt: r.validatedAt ? new Date(r.validatedAt) : new Date(),
    });
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Folha de calibração (montagem com réguas e referências internas)
// ---------------------------------------------------------------------------

/** Moldura interna: distância nominal da moldura à borda da folha. */
export const CALIBRATION_FRAME_INSET_MM = 10;

function defaultCanvasFactory(width: number, height: number): any {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    throw new Error('Canvas indisponível neste ambiente para gerar a folha de calibração.');
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

/**
 * Desenha as marcas da folha de calibração num canvas transparente do
 * tamanho da folha: réguas nas bordas (marcas a cada 10 mm, maiores a
 * cada 50 mm), a moldura interna a 10 mm, cruzes internas na grade de
 * 50 mm e a cruz do centro da folha.
 */
export function drawCalibrationMarks(
  ctx: any,
  sheetPx: { width: number; height: number },
  ppi: number
): void {
  const px = (mm: number) => (mm / 25.4) * ppi;
  ctx.fillStyle = '#000000';
  const fill = (xMm: number, yMm: number, wMm: number, hMm: number) =>
    ctx.fillRect(px(xMm), px(yMm), Math.max(1, px(wMm)), Math.max(1, px(hMm)));

  const sheetW = MONTAGE_SHEET_MM.widthMm;
  const sheetH = MONTAGE_SHEET_MM.heightMm;
  const tick = 0.35;

  // Réguas das bordas: marcas a cada 10 mm encostadas em cada borda.
  for (let mm = 0; mm <= sheetW; mm += 10) {
    const len = mm % 50 === 0 ? 8 : 4;
    fill(mm - tick / 2, 0, tick, len); // borda superior
    fill(mm - tick / 2, sheetH - len, tick, len); // borda inferior
  }
  for (let mm = 0; mm <= sheetH; mm += 10) {
    const len = mm % 50 === 0 ? 8 : 4;
    fill(0, mm - tick / 2, len, tick); // borda esquerda
    fill(sheetW - len, mm - tick / 2, len, tick); // borda direita
  }

  // Moldura interna a 10 mm das bordas — a referência que sobrevive ao
  // corte das marcas de borda: a distância real dela à borda da folha,
  // medida com a régua, revela a margem física daquele lado.
  const inset = CALIBRATION_FRAME_INSET_MM;
  const frame = 0.5;
  fill(inset, inset, sheetW - 2 * inset, frame);
  fill(inset, sheetH - inset - frame, sheetW - 2 * inset, frame);
  fill(inset, inset, frame, sheetH - 2 * inset);
  fill(sheetW - inset - frame, inset, frame, sheetH - 2 * inset);

  // Cruzes internas na grade de 50 mm (braços de 8 mm).
  const cross = (cxMm: number, cyMm: number, armMm = 4) => {
    fill(cxMm - armMm, cyMm - tick / 2, armMm * 2, tick);
    fill(cxMm - tick / 2, cyMm - armMm, tick, armMm * 2);
  };
  for (let x = 60; x < sheetW - inset; x += 50) {
    for (let y = 60; y < sheetH - inset; y += 50) {
      cross(x, y);
    }
  }
  // Cruz do centro da folha.
  cross(sheetW / 2, sheetH / 2, 6);

  // Rótulos (quando o canvas suporta texto): a medida nominal da
  // moldura, para o operador conferir sem consultar o plano.
  if (typeof ctx.fillText === 'function') {
    ctx.font = `${Math.max(10, Math.round(px(4)))}px sans-serif`;
    ctx.fillText('MOLDURA A 10 mm DA BORDA', px(inset + 3), px(inset + 7));
    ctx.fillText('CRUZES A CADA 50 mm', px(inset + 3), px(sheetH - inset - 4));
  }
}

export interface CalibrationSheetResult {
  psd: Psd;
  printPrep: PrintPrepReport;
  canvasPx: { width: number; height: number };
}

/**
 * Monta o PSD da folha de calibração: folha A4 branca, UMA camada com
 * as marcas e as configurações de impressão em tamanho real (100%,
 * sem fit, origem no canto da folha) pelo mecanismo da conversão —
 * com DevMode da fonte quando ele existe; sem ele, a escala vai a
 * 100% onde é viva e o relatório expõe o ajuste manual (§3.5).
 */
export function buildCalibrationSheetPsd(input: {
  ppi: number;
  createCanvas?: MontagemCanvasFactory;
  sourceImageResources?: Psd['imageResources'] | null;
}): CalibrationSheetResult {
  const ppi = input.ppi > 0 ? input.ppi : 300;
  const createCanvas = input.createCanvas ?? defaultCanvasFactory;
  const canvasPx = {
    width: mmToPx(MONTAGE_SHEET_MM.widthMm, ppi),
    height: mmToPx(MONTAGE_SHEET_MM.heightMm, ppi),
  };

  const marksCanvas = createCanvas(canvasPx.width, canvasPx.height);
  const marksCtx = marksCanvas.getContext('2d');
  if (!marksCtx) throw new Error('Canvas indisponível para desenhar a folha de calibração.');
  drawCalibrationMarks(marksCtx, canvasPx, ppi);

  const sheetCanvas = createCanvas(canvasPx.width, canvasPx.height);
  const sheetCtx = sheetCanvas.getContext('2d');
  if (!sheetCtx) throw new Error('Canvas indisponível para compor a folha de calibração.');
  sheetCtx.fillStyle = '#FFFFFF';
  sheetCtx.fillRect(0, 0, canvasPx.width, canvasPx.height);
  sheetCtx.drawImage(marksCanvas, 0, 0);

  const srcIr = input.sourceImageResources ?? undefined;
  const imageResources: Psd['imageResources'] = srcIr
    ? {
        ...srcIr,
        printScale: srcIr.printScale ? { ...srcIr.printScale } : undefined,
        printStyle: srcIr.printStyle
          ? (JSON.parse(JSON.stringify(srcIr.printStyle)) as typeof srcIr.printStyle)
          : undefined,
        windowsDevMode: srcIr.windowsDevMode ? srcIr.windowsDevMode.slice() : undefined,
      }
    : {
        // Sem fonte: semeia o bloco de escala EXPLÍCITO para o
        // mecanismo de tamanho real fixar 100% onde a escala é viva,
        // sem inventar posição (a origem 0,0 já é a da folha).
        printScale: { style: 'user defined', x: 0, y: 0, scale: 1 } as NonNullable<
          Psd['imageResources']
        >['printScale'],
      };
  if (!imageResources.resolutionInfo) {
    imageResources.resolutionInfo = {
      horizontalResolution: ppi,
      horizontalResolutionUnit: 'PPI',
      widthUnit: 'Inches',
      verticalResolution: ppi,
      verticalResolutionUnit: 'PPI',
      heightUnit: 'Inches',
    } as NonNullable<Psd['imageResources']>['resolutionInfo'];
  }

  const psd = {
    width: canvasPx.width,
    height: canvasPx.height,
    colorMode: 3,
    bitsPerChannel: 8,
    imageResources,
    children: [
      {
        name: 'Folha de calibração — réguas e referências internas',
        left: 0,
        top: 0,
        right: canvasPx.width,
        bottom: canvasPx.height,
        canvas: marksCanvas,
      },
    ],
    canvas: sheetCanvas,
  } as unknown as Psd;

  const printPrep = applyRealSizePrintSettings(psd, {
    imageWidthMm: MONTAGE_SHEET_MM.widthMm,
    ppi,
  });
  return { psd, printPrep, canvasPx };
}

function normalizePathKey(path: string): string {
  return path.replace(/\\/g, '/').toLowerCase();
}

export interface CalibrationSheetExportResult {
  ok: boolean;
  error?: string;
  outputPsdPath: string;
  bytes?: Uint8Array;
  printPrep?: PrintPrepReport;
  canvasPx?: { width: number; height: number };
}

/** Exporta a folha de calibração como PSD novo (nunca sobre a fonte). */
export async function exportCalibrationSheetPsd(
  request: {
    sourcePsdPath?: string;
    sourcePsdBuffer?: ArrayBuffer;
    outputPsdPath: string;
    ppi: number;
    createCanvas?: MontagemCanvasFactory;
  },
  io: ScantechDirectExportIo = defaultDirectExportIo
): Promise<CalibrationSheetExportResult> {
  const fail = (error: string): CalibrationSheetExportResult => ({
    ok: false,
    error,
    outputPsdPath: request.outputPsdPath,
  });
  if (
    request.sourcePsdPath &&
    normalizePathKey(request.sourcePsdPath) === normalizePathKey(request.outputPsdPath)
  ) {
    return fail('Bloqueado por segurança: a folha de calibração nunca sobrescreve o PSD-fonte.');
  }

  let sourceImageResources: Psd['imageResources'] | null = null;
  try {
    const buffer = request.sourcePsdBuffer
      ? request.sourcePsdBuffer
      : request.sourcePsdPath
        ? await io.readSourcePsd(request.sourcePsdPath)
        : null;
    if (buffer) {
      const sourcePsd = readPsd(buffer, { throwForMissingFeatures: false });
      sourceImageResources = sourcePsd.imageResources ?? null;
    }
  } catch {
    sourceImageResources = null; // sem fonte legível: folha nasce sem DevMode (fallback declarado)
  }

  let built: CalibrationSheetResult;
  try {
    built = buildCalibrationSheetPsd({
      ppi: request.ppi,
      createCanvas: request.createCanvas,
      sourceImageResources,
    });
  } catch (e) {
    return fail(`Falha ao gerar a folha de calibração: ${e instanceof Error ? e.message : String(e)}`);
  }

  let outBytes: ArrayBuffer;
  try {
    preparePsdForWriting(built.psd);
    outBytes = writePsd(built.psd);
  } catch (e) {
    return fail(`Falha ao serializar a folha de calibração: ${e instanceof Error ? e.message : String(e)}`);
  }
  try {
    await io.writeOutputPsd(
      request.outputPsdPath,
      request.sourcePsdPath || '',
      new Uint8Array(outBytes),
      false
    );
  } catch (e) {
    return fail(`Falha ao gravar a folha de calibração: ${e instanceof Error ? e.message : String(e)}`);
  }
  return {
    ok: true,
    outputPsdPath: request.outputPsdPath,
    bytes: new Uint8Array(outBytes),
    printPrep: built.printPrep,
    canvasPx: built.canvasPx,
  };
}

/** Nome sugerido da folha de calibração, ao lado do cartaz. */
export function buildCalibrationSheetFileName(): string {
  return 'folha-calibracao-montagem-a4.psd';
}
