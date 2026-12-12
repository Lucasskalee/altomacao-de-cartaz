/**
 * Piloto "A6 no topo da folha A4" (2026-12-12) — tipos do módulo de
 * montagem. Planejamento aprovado: ~/workspace/plano-a6-topo-a4-2026-12-12/
 * PLANO-A6-TOPO-A4.md (§3.2, §3.4, §10.2, §11).
 *
 * Módulo NOVO e isolado: nada aqui altera a conversão A6→A5, o Condutor,
 * o Salvar PSD/Salvar projeto ou os PSDs originais. A montagem é um
 * caminho paralelo e opcional: um preset que posiciona a arte numa folha
 * A4 e exporta essa composição como um PSD A4 separado.
 */

import { STANDARD_PAPER_DIMENSIONS_MM } from '../formatos/types';

/** Formato da arte selecionável na montagem (evolução §11). */
export type ArtFormat = 'A6' | 'A5';

/**
 * Modo de escala (critério adicional 4 do plano):
 * - 'fit-box'  — encaixar proporcionalmente na caixa do formato
 *   selecionado (A6 ou A5);
 * - 'physical' — manter o tamanho físico original da arte (s = 1);
 * - 'manual'   — tamanho/posição escolhidos pelo operador (arrastar,
 *   redimensionar pelo canto ou aceitar um tamanho proposto).
 */
export type ScaleMode = 'fit-box' | 'physical' | 'manual';

/** Folha do piloto: A4 retrato, fixa (§11.1). */
export const MONTAGE_SHEET_MM = { widthMm: 210, heightMm: 297 } as const;

/** Caixa de encaixe derivada do formato da arte (nunca digitada). */
export function boxForArtFormat(format: ArtFormat): { widthMm: number; heightMm: number } {
  const dim = STANDARD_PAPER_DIMENSIONS_MM[format];
  return { widthMm: dim.width, heightMm: dim.height };
}

/**
 * Estado ÚNICO da montagem, em milímetros relativos ao canto superior
 * esquerdo da folha. É ele — e só ele — que a prévia desenha e que a
 * exportação converte para pixels (§3.2): prévia e PSD nunca divergem.
 * Os valores em mm guardam precisão total (sem arredondamento); o
 * arredondamento é só de exibição e da conversão final mm→px.
 */
export interface MountingState {
  sheet: { widthMm: number; heightMm: number };
  /** Formato da arte selecionado no seletor (§11). */
  artFormat: ArtFormat;
  /** Caixa do formato selecionado — derivada de `artFormat`. */
  box: { widthMm: number; heightMm: number };
  /** Tamanho natural da arte, em pixels do documento-fonte. */
  artNaturalPx: { width: number; height: number };
  /** DPI do documento-fonte (a folha da montagem nasce neste PPI). */
  ppi: number;
  /** Tamanho REAL ocupado pela arte na folha (mm). */
  art: { widthMm: number; heightMm: number };
  scaleMode: ScaleMode;
  leftMm: number;
  topMm: number;
}

/**
 * Área imprimível em uso. Enquanto não há calibração cuja chave bata,
 * `validated` é false e a área é a folha inteira — e a interface diz
 * isso (aviso "área imprimível não validada", decisão D6). Nenhuma
 * margem é presumida (§3.4).
 */
export interface PrintableArea {
  leftMm: number;
  topMm: number;
  widthMm: number;
  heightMm: number;
  validated: boolean;
}

/**
 * Chave de calibração (critério adicional 2): as margens medidas só
 * valem para a impressora, o formato de papel da FOLHA, a orientação e
 * as configurações relevantes em que foram medidas. O formato da ARTE
 * (A6/A5) NÃO entra na chave — trocar a arte não invalida calibração.
 */
export interface CalibrationKey {
  printerLabel: string;
  paperFormat: string;
  orientation: 'portrait' | 'landscape';
  settingsFingerprint: string;
}

/** Registro de área imprimível medida (folha de calibração + régua). */
export interface CalibrationRecord {
  key: CalibrationKey;
  marginsMm: { top: number; right: number; bottom: number; left: number };
  /** Data/hora da medição (ISO). */
  validatedAt: string;
  source: 'calibracao-medida';
}

/** Transbordo da arte para fora de uma área, por lado (mm, ≥ 0). */
export interface OverflowMm {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
