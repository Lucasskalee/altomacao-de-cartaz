/**
 * Regras de artefatos dos fluxos de salvamento do editor (decisão do Lucas, 2026-12-11,
 * com a correção de 2026-12-23):
 *
 * - "Salvar" / "Salvar Como" / "Exportar PSD" gravam o arquivo PSD como artefato.
 *   Nenhum .skcartaz irmão é CRIADO por esses fluxos (decisão de 2026-12-11 intacta).
 * - Correção 2026-12-23 (bug "salvar não persiste", Opção 1 do Lucas): se um
 *   .skcartaz companheiro do destino JÁ EXISTE, o fluxo de PSD o ATUALIZA com o
 *   documento atual logo após a exportação confirmada (com backup .bak.skcartaz).
 *   A reabertura lê o companion primeiro; um companion congelado vencia o PSD
 *   fresco e as edições "sumiam" ao fechar/reabrir. Companion inexistente
 *   continua inexistente: atualizar ≠ criar.
 * - O documento .skcartaz como artefato (criação/substituição deliberada) só é
 *   gravado pelo comando explícito "Salvar projeto".
 * - O auto-salvar NÃO grava arquivo algum na pasta do usuário: ele registra
 *   apenas um snapshot interno de recuperação (histórico de versões do app).
 *
 * Este módulo é puro (sem React/Tauri) para que a regra seja testável de forma
 * permanente: quem decide O QUE cada fluxo grava é `planSaveWrites`.
 */

export type SaveFlowKind = 'psd' | 'project' | 'autosave';

export type SaveFlowOptionsLike = {
  isAutoSave?: boolean;
  exportPsdOnly?: boolean;
  saveProjectOnly?: boolean;
};

/**
 * Resolve o fluxo a partir das opções de `useCartaz.save`.
 * "Salvar projeto" é um comando deliberado e tem precedência; o auto-salvar
 * nunca grava arquivos; todo o restante é o fluxo de PSD (o antigo
 * `exportPsdOnly` virou o comportamento padrão de Salvar/Salvar Como).
 */
export function resolveSaveFlowKind(opts?: SaveFlowOptionsLike | null): SaveFlowKind {
  if (opts?.saveProjectOnly) return 'project';
  if (opts?.isAutoSave) return 'autosave';
  return 'psd';
}

export type SaveWritePlan = {
  kind: SaveFlowKind;
  /** Exporta o PSD derivado para o disco. */
  writePsd: boolean;
  /** Grava o documento .skcartaz no disco (como artefato do fluxo). */
  writeSkcartaz: boolean;
  /**
   * Atualiza o .skcartaz companheiro do destino SOMENTE se ele já existir
   * (correção 2026-12-23). Nunca cria um companion novo.
   */
  syncExistingCompanion: boolean;
  /** Registra o snapshot interno de recuperação (histórico), sem tocar em arquivos. */
  internalRecoverySnapshot: boolean;
};

/**
 * Plano de gravação de cada fluxo.
 *
 * `hasDerivedPsd` indica que o documento tem derivação de PSD (modelo
 * `imported-psd`). Documentos clássicos (sem PSD vinculado) não têm par
 * PSD/.skcartaz: o .skcartaz é a única forma de arquivo deles, então o fluxo
 * "psd" continua gravando o documento — a regra do par vale para os cartazes
 * derivados de PSD, que são os que geravam o arquivo irmão indesejado.
 */
export function planSaveWrites(kind: SaveFlowKind, hasDerivedPsd: boolean): SaveWritePlan {
  switch (kind) {
    case 'autosave':
      return { kind, writePsd: false, writeSkcartaz: false, syncExistingCompanion: false, internalRecoverySnapshot: true };
    case 'project':
      return { kind, writePsd: false, writeSkcartaz: true, syncExistingCompanion: false, internalRecoverySnapshot: true };
    case 'psd':
    default:
      return {
        kind: 'psd',
        writePsd: hasDerivedPsd,
        writeSkcartaz: !hasDerivedPsd,
        // Só o par PSD/.skcartaz tem companion: documentos clássicos gravam o
        // próprio .skcartaz como artefato (writeSkcartaz) e não têm o que sincronizar.
        syncExistingCompanion: hasDerivedPsd,
        internalRecoverySnapshot: true,
      };
  }
}

/** Deriva os caminhos companheiros (PSD × .skcartaz) a partir de qualquer um deles. */
export function deriveCompanionPaths(selected: string): { psdPath: string; skPath: string } {
  if (/\.psd$/i.test(selected)) {
    return { psdPath: selected, skPath: selected.replace(/\.psd$/i, '.skcartaz') };
  }
  if (/\.skcartaz$/i.test(selected)) {
    return { psdPath: selected.replace(/\.skcartaz$/i, '.psd'), skPath: selected };
  }
  return { psdPath: `${selected}.psd`, skPath: `${selected}.skcartaz` };
}

/** Força a extensão de um caminho escolhido em diálogo (ex.: destino do PSD). */
export function forcePathExtension(selected: string, extension: 'psd' | 'skcartaz'): string {
  const companion = deriveCompanionPaths(selected);
  return extension === 'psd' ? companion.psdPath : companion.skPath;
}

export type PsdExportOutcome = { ok: boolean; error?: string };

/**
 * Converte o resultado da exportação de PSD em erro visível.
 * A exportação direta devolve `{ ok: false, error }` em vez de lançar (inclusive
 * a trava de segurança de mesmo caminho); o fluxo de salvamento NÃO pode tratar
 * isso como sucesso silencioso — quem chamou precisa ver a falha.
 */
export function assertPsdExportOk(result: PsdExportOutcome): void {
  if (!result.ok) {
    throw new Error(result.error || 'Falha ao exportar o arquivo PSD.');
  }
}
