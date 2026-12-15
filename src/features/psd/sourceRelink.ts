import type { ConfirmDialogRequest } from '../../components/common/ConfirmModal';

/**
 * Recuperação de leitura do PSD-fonte (correção aprovada pelo Lucas,
 * 2026-12-14 — homologação da run #133): os fluxos do editor relêem o
 * PSD-fonte pelo caminho registrado no documento (io.readSourcePsd). Se o
 * arquivo foi movido/renomeado, a leitura falha com "arquivo não
 * encontrado" (os error 2); se o arquivo está fora da biblioteca e nunca
 * foi escolhido no diálogo nativo, falha com a autorização da camada de
 * armazenamento. Este módulo concentra as peças puras dessa recuperação:
 *
 * 1. classificar a falha de leitura (somente "não encontrado" e "sem
 *    autorização" são recuperáveis localizando o arquivo);
 * 2. montar o diálogo que INFORMA qual caminho falhou e oferece a
 *    localização pelo diálogo nativo;
 * 3. procurar o candidato de reparo na abertura pela biblioteca (mesma
 *    pasta de onde o documento foi aberto, mesmo nome de arquivo,
 *    candidato ÚNICO — nunca adivinhar entre vários).
 *
 * A orquestração (diálogo → seletor nativo → reconexão → repetição da
 * operação) vive nos chamadores (useCartaz e a montagem no App), porque
 * cada fluxo tem sua própria forma de resultado.
 */

export type SourceReadFailureKind = 'not-found' | 'unauthorized';

/** Normalização de caminho para comparação (mesma regra do restante do app). */
export function normalizeRelinkPathKey(path: string): string {
  return path.replace(/\\/g, '/').toLowerCase();
}

export function relinkPathFileName(path: string): string {
  const normalized = path.replace(/\\/g, '/');
  const idx = normalized.lastIndexOf('/');
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

export function relinkPathParentFolder(path: string): string {
  const normalized = path.replace(/\\/g, '/');
  const idx = normalized.lastIndexOf('/');
  return idx >= 0 ? normalized.slice(0, idx) : '';
}

/**
 * Prefixos das mensagens que os motores produzem quando a LEITURA da
 * fonte falha (a causa interna vem concatenada). A classificação exige um
 * desses prefixos — um erro qualquer com "os error 2" (ex.: numa
 * gravação) NÃO é tratado como falha de leitura da fonte.
 */
const SOURCE_READ_WRAPPERS = [
  'Falha ao ler o PSD-fonte:',
  'Falha ao ler o PSD de referência:',
  'Não foi possível ler o PSD original:',
  'Não foi possível ler o PSD:',
] as const;

const UNAUTHORIZED_MARKERS = [
  'autorizar o acesso',
  'Selecione o PSD pelo diálogo nativo',
] as const;

const NOT_FOUND_MARKERS = [
  'os error 2',
  'não pode encontrar o arquivo',
  'cannot find the file',
  'no such file',
  'enoent',
  'não encontrado',
] as const;

/**
 * Classifica um erro como falha RECUPERÁVEL de leitura do PSD-fonte:
 * - 'unauthorized': a camada de armazenamento exige a escolha do arquivo
 *   no diálogo nativo (que é exatamente o que a localização faz);
 * - 'not-found': o arquivo não existe mais no caminho registrado.
 * Qualquer outro erro (PSD corrompido, trava de mesmo caminho, regra de
 * negócio) retorna null e mantém o comportamento atual.
 */
export function classifySourceReadFailure(error: unknown): SourceReadFailureKind | null {
  const message = error instanceof Error ? error.message : String(error ?? '');
  if (!message) return null;
  const isReadFailure =
    SOURCE_READ_WRAPPERS.some(wrapper => message.includes(wrapper)) ||
    UNAUTHORIZED_MARKERS.some(marker => message.includes(marker));
  if (!isReadFailure) return null;
  const lower = message.toLowerCase();
  if (UNAUTHORIZED_MARKERS.some(marker => lower.includes(marker.toLowerCase()))) {
    return 'unauthorized';
  }
  if (NOT_FOUND_MARKERS.some(marker => lower.includes(marker))) {
    return 'not-found';
  }
  return null;
}

/**
 * Diálogo exibido ANTES do seletor nativo: informa o arquivo e o caminho
 * que falharam (item (a) do desenho) e oferece a localização (item (b)).
 */
export function buildSourceRelinkDialogRequest(failedPath: string): ConfirmDialogRequest {
  const fileName = relinkPathFileName(failedPath) || 'PSD-fonte';
  return {
    title: 'Não foi possível ler o PSD-fonte',
    description:
      `O arquivo "${fileName}" não foi encontrado ou não pôde ser acessado no caminho registrado:\n${failedPath}\n\n` +
      'Ele pode ter sido movido ou renomeado. Localize o PSD-fonte para reconectar o cartaz e continuar a operação — o arquivo localizado não será alterado.',
    note: 'Cancelar interrompe a operação sem gravar nada.',
    confirmLabel: 'Localizar PSD-fonte…',
    cancelLabel: 'Cancelar',
    tone: 'warning',
  };
}

/** Mensagem de abortamento limpo quando o usuário cancela a localização. */
export function sourceRelinkAbortedMessage(operationLabel: string): string {
  return `${operationLabel} cancelada: o PSD-fonte não foi localizado. Nenhum arquivo foi gravado.`;
}

/**
 * Reparo na abertura (item 2 do desenho): o caminho registrado não
 * resolve mais; procura-se candidato SOMENTE na pasta de onde o documento
 * foi aberto e SOMENTE com o mesmo nome de arquivo do caminho registrado.
 * Exatamente UM candidato → retorna o caminho dele. Zero ou mais de um →
 * null (nunca adivinhar). O próprio caminho registrado nunca é candidato.
 */
export function findSourceRepairCandidate(input: {
  sourcePath: string;
  openedFromPath: string;
  folderEntryPaths: readonly string[];
}): string | null {
  const sourceName = relinkPathFileName(input.sourcePath).toLowerCase();
  if (!sourceName) return null;
  const openedFolder = normalizeRelinkPathKey(relinkPathParentFolder(input.openedFromPath));
  if (!openedFolder) return null;
  const sourceKey = normalizeRelinkPathKey(input.sourcePath);
  const seen = new Set<string>();
  const candidates: string[] = [];
  for (const entryPath of input.folderEntryPaths) {
    if (!entryPath) continue;
    if (normalizeRelinkPathKey(relinkPathParentFolder(entryPath)) !== openedFolder) continue;
    if (relinkPathFileName(entryPath).toLowerCase() !== sourceName) continue;
    // O próprio caminho registrado nunca é candidato (comparação
    // normalizada: no Windows, caixa diferente é o mesmo arquivo).
    if (normalizeRelinkPathKey(entryPath) === sourceKey) continue;
    // Candidatos distintos são caminhos distintos COMO LISTADOS: duas
    // grafias diferentes para o mesmo nome na mesma pasta (ex.: caixa
    // diferente vinda da varredura) contam como ambiguidade — o desenho
    // manda não adivinhar. A mesma grafia repetida conta uma vez só.
    const listedKey = entryPath.trim();
    if (seen.has(listedKey)) continue;
    seen.add(listedKey);
    candidates.push(entryPath);
  }
  return candidates.length === 1 ? candidates[0] : null;
}

/** Nota registrada na mensagem de abertura quando o reparo acontece. */
export function buildSourceRepairNote(repairedPath: string): string {
  return `O PSD-fonte foi reconectado automaticamente para "${repairedPath}", porque o caminho registrado apontava para um arquivo que não existe mais.`;
}
