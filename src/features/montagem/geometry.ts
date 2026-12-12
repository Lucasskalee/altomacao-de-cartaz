/**
 * Piloto "A6 no topo da folha A4" — geometria pura da montagem.
 * Planejamento: PLANO-A6-TOPO-A4.md §3.2/§3.3/§3.4, §5.1, §11.
 *
 * Todas as funções são puras e operam sobre o `MountingState` único
 * (mm). A prévia e a exportação consomem ESTAS funções — não existe um
 * segundo cálculo de posição/escala em nenhum dos dois lados.
 *
 * Regras centrais:
 * - a alternância A6↔A5 e a troca de modo recalculam SEMPRE a partir
 *   do tamanho natural da arte (nunca do tamanho ocupado atual):
 *   A6→A5→A6 devolve exatamente o estado anterior, sem deriva;
 * - ajustes manuais são preservados até uma seleção EXPLÍCITA de
 *   formato ou de modo — abrir a prévia, exportar ou recarregar o
 *   preset não recalculam nada;
 * - nenhuma compensação silenciosa: conflito com a área imprimível
 *   validada é sinalizado/bloqueia (D4), nunca encolhe nem corta.
 */

import {
  boxForArtFormat,
  MONTAGE_SHEET_MM,
  type ArtFormat,
  type CalibrationRecord,
  type MountingState,
  type OverflowMm,
  type PrintableArea,
  type ScaleMode,
} from './types';

export const MM_PER_INCH = 25.4;

/** Tolerância de ponto flutuante para "encostou" na área (mm). */
const EPS_MM = 1e-9;

// ---------------------------------------------------------------------------
// Medidas derivadas
// ---------------------------------------------------------------------------

/** Tamanho natural da arte em mm: px ÷ ppi × 25,4 (a fórmula do app). */
export function naturalSizeMm(state: MountingState): { widthMm: number; heightMm: number } {
  const ppi = state.ppi > 0 ? state.ppi : 72;
  return {
    widthMm: (state.artNaturalPx.width / ppi) * MM_PER_INCH,
    heightMm: (state.artNaturalPx.height / ppi) * MM_PER_INCH,
  };
}

/** Fator de escala resultante: tamanho ocupado ÷ tamanho natural. */
export function scaleFactor(state: MountingState): number {
  const nat = naturalSizeMm(state);
  return nat.widthMm > 0 ? state.art.widthMm / nat.widthMm : 1;
}

/** PPI efetivo da arte na montagem: cai quando a montagem amplia (s > 1). */
export function effectivePpi(state: MountingState): number {
  const s = scaleFactor(state);
  return s > 0 ? state.ppi / s : state.ppi;
}

export interface ScaleDescription {
  scale: number;
  percent: number;
  effectivePpi: number;
  /** s > 1: a arte foi ampliada além da resolução nativa (critério 1). */
  upscaled: boolean;
}

export function describeScale(state: MountingState): ScaleDescription {
  const scale = scaleFactor(state);
  return {
    scale,
    percent: scale * 100,
    effectivePpi: effectivePpi(state),
    upscaled: scale > 1 + 1e-12,
  };
}

// ---------------------------------------------------------------------------
// Área imprimível
// ---------------------------------------------------------------------------

/** Sem calibração aplicável: a área é a folha inteira, NÃO validada (D6). */
export function unvalidatedPrintableArea(
  sheet: { widthMm: number; heightMm: number } = MONTAGE_SHEET_MM
): PrintableArea {
  return { leftMm: 0, topMm: 0, widthMm: sheet.widthMm, heightMm: sheet.heightMm, validated: false };
}

/** Área a partir de um registro de calibração cuja chave bate (§3.4). */
export function printableAreaFromCalibration(
  record: CalibrationRecord,
  sheet: { widthMm: number; heightMm: number } = MONTAGE_SHEET_MM
): PrintableArea {
  const m = record.marginsMm;
  return {
    leftMm: m.left,
    topMm: m.top,
    widthMm: sheet.widthMm - m.left - m.right,
    heightMm: sheet.heightMm - m.top - m.bottom,
    validated: true,
  };
}

// ---------------------------------------------------------------------------
// Encaixe e âncora do preset
// ---------------------------------------------------------------------------

/** Encaixe proporcional (contain) da arte natural numa caixa, sem
 * cortar nem esticar: um dos lados toca a caixa, o outro fica menor. */
export function fitIntoBox(
  naturalMm: { widthMm: number; heightMm: number },
  box: { widthMm: number; heightMm: number }
): { widthMm: number; heightMm: number; scale: number } {
  const scale = Math.min(box.widthMm / naturalMm.widthMm, box.heightMm / naturalMm.heightMm);
  return {
    widthMm: naturalMm.widthMm * scale,
    heightMm: naturalMm.heightMm * scale,
    scale,
  };
}

/** Âncora do preset: centrada na horizontal da área, no topo da área. */
export function presetAnchor(
  artMm: { widthMm: number; heightMm: number },
  area: PrintableArea
): { leftMm: number; topMm: number } {
  return {
    leftMm: area.leftMm + (area.widthMm - artMm.widthMm) / 2,
    topMm: area.topMm,
  };
}

function withSizeAndAnchor(
  state: MountingState,
  sizeMm: { widthMm: number; heightMm: number },
  area: PrintableArea,
  scaleMode: ScaleMode
): MountingState {
  const anchor = presetAnchor(sizeMm, area);
  return {
    ...state,
    art: { ...sizeMm },
    leftMm: anchor.leftMm,
    topMm: anchor.topMm,
    scaleMode,
  };
}

// ---------------------------------------------------------------------------
// Criação e seleções explícitas (formato / modo)
// ---------------------------------------------------------------------------

export interface CreateMountingStateInput {
  artNaturalPx: { width: number; height: number };
  ppi: number;
  artFormat?: ArtFormat;
  area?: PrintableArea;
}

/** Estado inicial do preset: modo fit-box na caixa do formato, âncora
 * topo/centro da área imprimível (ou da folha, enquanto não validada). */
export function createMountingState(input: CreateMountingStateInput): MountingState {
  const artFormat = input.artFormat ?? 'A6';
  const area = input.area ?? unvalidatedPrintableArea();
  const base: MountingState = {
    sheet: { ...MONTAGE_SHEET_MM },
    artFormat,
    box: boxForArtFormat(artFormat),
    artNaturalPx: { ...input.artNaturalPx },
    ppi: input.ppi > 0 ? input.ppi : 72,
    art: { widthMm: 0, heightMm: 0 },
    scaleMode: 'fit-box',
    leftMm: 0,
    topMm: 0,
  };
  const fit = fitIntoBox(naturalSizeMm(base), base.box);
  return withSizeAndAnchor(base, fit, area, 'fit-box');
}

/**
 * Seleção EXPLÍCITA de modo de escala: recalcula o tamanho ocupado a
 * partir do tamanho natural e reaplica a âncora do preset (§3.2).
 * Selecionar 'manual' apenas congela a geometria atual sob o rótulo
 * manual — não há fórmula a recalcular.
 */
export function applyScaleMode(
  state: MountingState,
  mode: ScaleMode,
  area: PrintableArea
): MountingState {
  if (mode === 'manual') return { ...state, scaleMode: 'manual' };
  if (mode === 'physical') {
    return withSizeAndAnchor(state, naturalSizeMm(state), area, 'physical');
  }
  const fit = fitIntoBox(naturalSizeMm(state), state.box);
  return withSizeAndAnchor(state, fit, area, 'fit-box');
}

/**
 * Seleção EXPLÍCITA de formato da arte (§11): a caixa passa a ser a do
 * novo formato e o tamanho é recalculado a partir do tamanho natural —
 * fit-box encaixa na nova caixa; physical mantém o natural; manual é
 * substituído pelo encaixe na nova caixa (a seleção explícita é o
 * único gesto que descarta um ajuste manual, §3.2) e o estado volta a
 * ser o do preset ('fit-box'). Âncora topo/centro reaplicada.
 */
export function applyArtFormat(
  state: MountingState,
  format: ArtFormat,
  area: PrintableArea
): MountingState {
  const box = boxForArtFormat(format);
  const next: MountingState = { ...state, artFormat: format, box };
  if (state.scaleMode === 'physical') {
    return withSizeAndAnchor(next, naturalSizeMm(next), area, 'physical');
  }
  const fit = fitIntoBox(naturalSizeMm(next), box);
  return withSizeAndAnchor(next, fit, area, 'fit-box');
}

// ---------------------------------------------------------------------------
// Interações da prévia (arrastar / redimensionar) — viram modo manual
// ---------------------------------------------------------------------------

export interface SnapOptions {
  snapEnabled: boolean;
  /** Área de referência dos alvos de snap (centro horizontal e topo). */
  area: PrintableArea;
}

/** Snap de 1 mm (D7): encaixa a ≤ 1 mm do centro horizontal e do topo
 * da área imprimível; fora dessa faixa, não encaixa. */
export function snapPosition(
  state: MountingState,
  leftMm: number,
  topMm: number,
  area: PrintableArea
): { leftMm: number; topMm: number } {
  const centerLeft = area.leftMm + (area.widthMm - state.art.widthMm) / 2;
  return {
    leftMm: Math.abs(leftMm - centerLeft) <= 1 ? centerLeft : leftMm,
    topMm: Math.abs(topMm - area.topMm) <= 1 ? area.topMm : topMm,
  };
}

function clampToSheet(
  state: MountingState,
  leftMm: number,
  topMm: number
): { leftMm: number; topMm: number } {
  const maxLeft = state.sheet.widthMm - state.art.widthMm;
  const maxTop = state.sheet.heightMm - state.art.heightMm;
  const clampAxis = (v: number, max: number) =>
    max >= 0 ? Math.min(Math.max(v, 0), max) : Math.min(Math.max(v, max), 0);
  return { leftMm: clampAxis(leftMm, maxLeft), topMm: clampAxis(topMm, maxTop) };
}

/** Arrastar: move em mm, com clamp rígido na folha e snap opcional.
 * O resultado é um ajuste manual (modo 'manual'). */
export function dragArt(
  state: MountingState,
  deltaLeftMm: number,
  deltaTopMm: number,
  snap: SnapOptions
): MountingState {
  let pos = clampToSheet(state, state.leftMm + deltaLeftMm, state.topMm + deltaTopMm);
  if (snap.snapEnabled) {
    pos = snapPosition(state, pos.leftMm, pos.topMm, snap.area);
    pos = clampToSheet(state, pos.leftMm, pos.topMm);
  }
  return { ...state, ...pos, scaleMode: 'manual' };
}

/** Mover para valores numéricos exatos (campos em mm da prévia). */
export function moveArtTo(
  state: MountingState,
  leftMm: number,
  topMm: number,
  snap: SnapOptions
): MountingState {
  let pos = clampToSheet(state, leftMm, topMm);
  if (snap.snapEnabled) {
    pos = snapPosition(state, pos.leftMm, pos.topMm, snap.area);
    pos = clampToSheet(state, pos.leftMm, pos.topMm);
  }
  return { ...state, ...pos, scaleMode: 'manual' };
}

/**
 * Redimensionar pelo canto inferior-direito (D3): o canto superior
 * esquerdo fica fixo e a altura deriva SEMPRE da proporção natural —
 * é impossível esticar. Clamp: a arte não sai da folha. Com snap, a
 * largura encaixa a ≤ 1 mm da largura da caixa ou da área imprimível.
 */
export function resizeArtByCorner(
  state: MountingState,
  newWidthMm: number,
  snap: SnapOptions
): MountingState {
  const nat = naturalSizeMm(state);
  const ratio = nat.heightMm / nat.widthMm;
  let width = newWidthMm;
  if (snap.snapEnabled) {
    for (const target of [state.box.widthMm, snap.area.widthMm]) {
      if (Math.abs(width - target) <= 1) {
        width = target;
        break;
      }
    }
  }
  const maxWidthBySheet = Math.min(
    state.sheet.widthMm - state.leftMm,
    (state.sheet.heightMm - state.topMm) / ratio
  );
  width = Math.min(Math.max(width, 1), Math.max(1, maxWidthBySheet));
  return {
    ...state,
    art: { widthMm: width, heightMm: width * ratio },
    scaleMode: 'manual',
  };
}

/** Definir a largura por campo numérico (a altura deriva da proporção). */
export function resizeArtToWidth(
  state: MountingState,
  widthMm: number,
  snap: SnapOptions
): MountingState {
  return resizeArtByCorner(state, widthMm, snap);
}

// ---------------------------------------------------------------------------
// Conflito / transbordo (proteção contra cortes, critério 3; portão D4)
// ---------------------------------------------------------------------------

/** Quanto da arte está fora da área, por lado (0 quando dentro). */
export function computeOverflow(state: MountingState, area: PrintableArea): OverflowMm {
  return {
    left: Math.max(0, area.leftMm - state.leftMm),
    top: Math.max(0, area.topMm - state.topMm),
    right: Math.max(0, state.leftMm + state.art.widthMm - (area.leftMm + area.widthMm)),
    bottom: Math.max(0, state.topMm + state.art.heightMm - (area.topMm + area.heightMm)),
  };
}

export function hasOverflow(overflow: OverflowMm): boolean {
  return (
    overflow.left > EPS_MM ||
    overflow.top > EPS_MM ||
    overflow.right > EPS_MM ||
    overflow.bottom > EPS_MM
  );
}

/**
 * Conflito (D4): só existe com a área VALIDADA — sem validação, vale a
 * exportação de teste com aviso (D6), sem portão.
 */
export function detectConflict(state: MountingState, area: PrintableArea): OverflowMm | null {
  if (!area.validated) return null;
  const overflow = computeOverflow(state, area);
  return hasOverflow(overflow) ? overflow : null;
}

/**
 * Aceite explícito de um tamanho proporcional menor (D4): encaixa a
 * arte natural DENTRO da área imprimível e reaplica a âncora do
 * preset. É um gesto do operador — nunca um efeito automático.
 */
export function acceptSmallerSize(state: MountingState, area: PrintableArea): MountingState {
  const fit = fitIntoBox(naturalSizeMm(state), {
    widthMm: area.widthMm,
    heightMm: area.heightMm,
  });
  return withSizeAndAnchor(state, fit, area, 'manual');
}

// ---------------------------------------------------------------------------
// Conversão mm → px (ÚNICA — prévia e exportação usam a mesma)
// ---------------------------------------------------------------------------

export interface MountingPixels {
  canvas: { width: number; height: number };
  layer: { left: number; top: number; width: number; height: number };
}

/** px = mm ÷ 25,4 × ppi, com o arredondamento já usado pelo app. */
export function mmToPx(mm: number, ppi: number): number {
  return Math.round((mm / MM_PER_INCH) * ppi);
}

export function mountingToPixels(state: MountingState): MountingPixels {
  return {
    canvas: {
      width: mmToPx(state.sheet.widthMm, state.ppi),
      height: mmToPx(state.sheet.heightMm, state.ppi),
    },
    layer: {
      left: mmToPx(state.leftMm, state.ppi),
      top: mmToPx(state.topMm, state.ppi),
      width: mmToPx(state.art.widthMm, state.ppi),
      height: mmToPx(state.art.heightMm, state.ppi),
    },
  };
}
