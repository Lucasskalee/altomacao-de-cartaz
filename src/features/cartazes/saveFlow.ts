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
 * - Etapa 1 (2026-12-24, plano "Incluir Arte"): quando o fluxo de PSD CRIA um
 *   arquivo PSD novo gerenciado pelo app (cópia de conversão de formato,
 *   Salvar Como para destino que não existia, primeiro salvamento roteado),
 *   o companion desse destino NASCE junto, com o mesmo documento exportado.
 *   Sem ele, o PSD novo é órfão: o scan da biblioteca só enxerga documento
 *   de PSD pelo companion e o cartão virava "inválido" após o reinício.
 *   A fronteira é a existência do arquivo: PSD que JÁ existia no disco
 *   continua sem ganhar companion ao salvar (decisão de 2026-12-11 intacta
 *   onde ela nasceu). Exportações (Exportar PSD/PNG, cópia do Expositor)
 *   são fluxos de saída fora deste plano e nunca criam companion.
 * - O documento .skcartaz como artefato (criação/substituição deliberada) só é
 *   gravado pelo comando explícito "Salvar projeto".
 * - O auto-salvar NÃO grava arquivo algum na pasta do usuário: ele registra
 *   apenas um snapshot interno de recuperação (histórico de versões do app).
 *
 * Este módulo é puro (sem React/Tauri) para que a regra seja testável de forma
 * permanente: quem decide O QUE cada fluxo grava é `planSaveWrites`.
 */
import { NATIVE_SAVE_PSD_REASON } from './nativeArt';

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
   * Arte NATIVA (Etapa 2 do Incluir Arte, 2026-12-29): presente quando o
   * fluxo pedido geraria um PSD e o documento é nativo — o PSD é
   * BLOQUEADO e o motivo (pronto para exibir) é este. O salvamento em si
   * NÃO é bloqueado: ele segue como fluxo de projeto (só o .skcartaz),
   * que é o único artefato que uma arte nativa tem.
   */
  psdBlockedReason?: string;
  /**
   * Atualiza o .skcartaz companheiro do destino SOMENTE se ele já existir
   * (correção 2026-12-23). Nunca cria um companion novo.
   */
  syncExistingCompanion: boolean;
  /**
   * Cria o .skcartaz companheiro quando o salvamento gera um arquivo PSD
   * NOVO gerenciado pelo app (Etapa 1, 2026-12-24): o destino não existia
   * no disco antes deste salvamento (cópia de conversão, Salvar Como para
   * nome novo, primeiro salvamento roteado). Quem decide se o destino é
   * novo é o fluxo em tempo de execução (existência do arquivo); este
   * plano só autoriza a criação. PSD preexistente nunca ganha companion
   * por aqui — para ele vale `syncExistingCompanion` e nada mais.
   */
  createCompanionForNewPsd: boolean;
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
 *
 * `isNative` (Etapa 2 do Incluir Arte, 2026-12-29): documento NATIVO
 * (marcador em nativeArt.ts) usa SEMPRE o fluxo de projeto — o único
 * artefato dele é o .skcartaz. Se o fluxo pedido é o de PSD, o plano
 * bloqueia a geração do PSD e carrega o motivo em `psdBlockedReason`
 * para a interface exibir; o comportamento das artes vinculadas (e dos
 * documentos clássicos) não muda em nada.
 */
export function planSaveWrites(kind: SaveFlowKind, hasDerivedPsd: boolean, isNative = false): SaveWritePlan {
  if (isNative && kind === 'psd') {
    return {
      kind,
      writePsd: false,
      writeSkcartaz: true,
      syncExistingCompanion: false,
      createCompanionForNewPsd: false,
      internalRecoverySnapshot: true,
      psdBlockedReason: NATIVE_SAVE_PSD_REASON,
    };
  }
  switch (kind) {
    case 'autosave':
      return { kind, writePsd: false, writeSkcartaz: false, syncExistingCompanion: false, createCompanionForNewPsd: false, internalRecoverySnapshot: true };
    case 'project':
      return { kind, writePsd: false, writeSkcartaz: true, syncExistingCompanion: false, createCompanionForNewPsd: false, internalRecoverySnapshot: true };
    case 'psd':
    default:
      return {
        kind: 'psd',
        writePsd: hasDerivedPsd,
        writeSkcartaz: !hasDerivedPsd,
        // Só o par PSD/.skcartaz tem companion: documentos clássicos gravam o
        // próprio .skcartaz como artefato (writeSkcartaz) e não têm o que sincronizar.
        syncExistingCompanion: hasDerivedPsd,
        // Etapa 1: só o fluxo de PSD sobre documento derivado pode fazer um
        // PSD novo nascer com companion; clássicos não têm par.
        createCompanionForNewPsd: hasDerivedPsd,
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
