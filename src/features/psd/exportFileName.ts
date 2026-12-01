export type PsdConflictRequest = {
  currentFileName: string;
  destinationPath: string;
  isSameAsSource: boolean;
  allowApplyAll?: boolean;
};

export type PsdConflictResolution =
  | { action: 'replace'; applyAll?: boolean }
  | { action: 'rename'; newFileName: string }
  | { action: 'cancel'; applyAll?: boolean };

const OFFICIAL_STARTER_PSD_NAMES = new Set([
  'modelo_oferta.psd',
  'modelo_caixa.psd',
  'modelo_vencimento.psd',
  'modelo_fardo.psd',
  'modelo_oferta',
  'modelo_caixa',
  'modelo_vencimento',
  'modelo_fardo',
]);

function extractBaseFileName(fileNameOrPath?: string | null): string {
  if (!fileNameOrPath) return '';
  const cleaned = fileNameOrPath.trim().replace(/[\\/]+$/, '');
  if (!cleaned) return '';
  return cleaned.split(/[\\/]/).pop()?.trim() || '';
}

function isSkCartazFileName(fileNameOrPath?: string | null): boolean {
  const base = extractBaseFileName(fileNameOrPath).toLowerCase();
  return base.endsWith('.skcartaz');
}

function isExplicitPsdFileName(fileNameOrPath?: string | null): boolean {
  const base = extractBaseFileName(fileNameOrPath).toLowerCase();
  return base.endsWith('.psd');
}

/**
 * Retorna true quando o arquivo/caminho corresponde a um dos modelos oficiais em branco
 * embutidos no aplicativo (modelo_oferta.psd, modelo_caixa.psd, modelo_vencimento.psd).
 */
export function isOfficialStarterPsdName(fileNameOrPath?: string | null): boolean {
  if (!fileNameOrPath || !fileNameOrPath.trim()) return false;
  const normalized = fileNameOrPath.trim().replace(/\\/g, '/').toLowerCase();
  if (normalized.startsWith('/templates/') || normalized.startsWith('templates/')) return true;
  const base = extractBaseFileName(normalized).toLowerCase();
  return OFFICIAL_STARTER_PSD_NAMES.has(base);
}

/**
 * Sanitiza um nome de arquivo PSD removendo apenas caracteres estritamente proibidos
 * pelo sistema operacional (< > : " / \ | ? *), preservando caixa alta/baixa, espaços,
 * acentos, números e pontuação do nome original. Garante a extensão `.psd`.
 */
export function sanitizePsdFileName(rawName?: string | null, fallback = 'cartaz'): string {
  const base = extractBaseFileName(rawName);
  const withoutExt = base.replace(/\.(?:psd|bak\.skcartaz|skcartaz)$/i, '').trim();
  const sanitized = withoutExt.replace(/[<>:"/\\|?*\x00-\x1f]/g, '').replace(/[. ]+$/, '').trim();
  const stem = sanitized || fallback;
  return `${stem}.psd`;
}

/**
 * Extrai estritamente o nome original do arquivo `.psd` vinculado (não-modelo oficial e não `.skcartaz`).
 * Avalia `sourcePath` e `sourceFileName` de forma independente para que um modelo oficial ou nome
 * derivado do SK em um campo nunca invalide o PSD real vinculado no outro campo.
 *
 * Prioridade estrita:
 * 1. Nome literal do arquivo `.psd` vinculado em `sourcePath` (verdade absoluta do arquivo em disco).
 * 2. Nome literal com extensão `.psd` em `sourceFileName` (ex.: modo web sem caminho em disco).
 * 3. Nome válido (não modelo oficial / não `.skcartaz`) em `sourcePath`.
 * 4. Nome válido (não modelo oficial / não `.skcartaz`) em `sourceFileName`.
 */
export function extractLinkedPsdFileName(params: {
  sourceFileName?: string | null;
  sourcePath?: string | null;
}): string | null {
  const rawSourcePath = params.sourcePath?.trim() || '';
  const pathBase = extractBaseFileName(rawSourcePath);
  const pathIsValid =
    Boolean(pathBase) &&
    !isOfficialStarterPsdName(rawSourcePath) &&
    !isOfficialStarterPsdName(pathBase) &&
    !isSkCartazFileName(pathBase);

  const rawSourceName = params.sourceFileName?.trim() || '';
  const nameBase = extractBaseFileName(rawSourceName);
  const nameIsValid =
    Boolean(nameBase) &&
    !isOfficialStarterPsdName(rawSourceName) &&
    !isOfficialStarterPsdName(nameBase) &&
    !isSkCartazFileName(nameBase);

  if (pathIsValid && isExplicitPsdFileName(pathBase)) {
    return sanitizePsdFileName(pathBase);
  }
  if (nameIsValid && isExplicitPsdFileName(nameBase)) {
    return sanitizePsdFileName(nameBase);
  }
  if (pathIsValid) {
    return sanitizePsdFileName(pathBase);
  }
  if (nameIsValid) {
    return sanitizePsdFileName(nameBase);
  }
  return null;
}

/**
 * Retorna true quando há um arquivo PSD real da loja vinculado (não sendo modelo oficial em branco).
 */
export function hasLinkedStorePsd(params: {
  sourceFileName?: string | null;
  sourcePath?: string | null;
}): boolean {
  return extractLinkedPsdFileName(params) !== null;
}

/**
 * Resolve o nome exato do arquivo `.psd` a ser exportado ou sugerido ao salvar:
 * - Prioriza ESTRITAMENTE o nome original do arquivo PSD vinculado (`sourcePath` / `sourceFileName`),
 *   nunca substituindo-o por nomes derivados de descrições internas do `.skcartaz`.
 * - Apenas quando não houver PSD vinculado (modelos oficiais em branco ou cartaz clássico),
 *   utiliza o fallback informado.
 */
export function resolveExactPsdExportFileName(params: {
  sourceFileName?: string | null;
  sourcePath?: string | null;
  fallbackFileName?: string | null;
  fallbackDescription?: string | null;
}): string {
  const linkedPsdName = extractLinkedPsdFileName({
    sourceFileName: params.sourceFileName,
    sourcePath: params.sourcePath,
  });

  if (linkedPsdName) {
    return linkedPsdName;
  }

  if (
    params.fallbackFileName &&
    params.fallbackFileName.trim() &&
    !isOfficialStarterPsdName(params.fallbackFileName)
  ) {
    return sanitizePsdFileName(params.fallbackFileName);
  }

  return sanitizePsdFileName(params.fallbackDescription || 'cartaz');
}

/**
 * Normaliza caminhos Windows/POSIX para comparação segura de igualdade (case-insensitive).
 */
export function normalizePathForCompare(filePath?: string | null): string {
  if (!filePath) return '';
  return filePath
    .trim()
    .replace(/^\\\\\?\\UNC\\/i, '\\\\')
    .replace(/^\\\\\?\\/i, '')
    .replace(/\//g, '\\')
    .replace(/\\{2,}/g, match => (match.length >= 2 ? '\\' : match))
    .toLowerCase();
}

/**
 * Verifica se dois caminhos apontam para o mesmo arquivo PSD.
 */
export function isSamePsdPath(pathA?: string | null, pathB?: string | null): boolean {
  const a = normalizePathForCompare(pathA);
  const b = normalizePathForCompare(pathB);
  return Boolean(a && b && a === b);
}

/**
 * Substitui apenas o nome do arquivo final em um caminho completo, preservando o diretório e o separador.
 */
export function replacePathFileName(fullPath: string, newFileName: string): string {
  const safeName = sanitizePsdFileName(newFileName);
  const lastBackslash = fullPath.lastIndexOf('\\');
  const lastSlash = fullPath.lastIndexOf('/');
  const sepIdx = Math.max(lastBackslash, lastSlash);
  if (sepIdx < 0) return safeName;
  const dir = fullPath.slice(0, sepIdx + 1);
  return `${dir}${safeName}`;
}

/**
 * Gera sugestão rápida de novo nome quando o operador opta por "Trocar nome" em um conflito de PSD.
 */
export function suggestAlternatePsdFileName(currentFileName: string): string {
  const safe = sanitizePsdFileName(currentFileName);
  const stem = safe.replace(/\.psd$/i, '');
  const numbered = stem.match(/^(.*?)(?:\s*\((\d+)\))$/);
  if (numbered) {
    const nextNum = parseInt(numbered[2], 10) + 1;
    return `${numbered[1].trim()} (${nextNum}).psd`;
  }
  return `${stem} (2).psd`;
}
