import type { Cartaz, Entry } from './types';
import type { PaperSize } from '../formatos/types';
import { getPosterModel } from '../psd/templateService';

export interface LibraryFolderPreset {
  name: string;
  description: string;
  paper?: PaperSize;
  order: number;
}

/**
 * Estrutura padrão de pastas de "Meus Cartazes" organizada por tamanho/finalidade
 * operacional do supermercado (substituindo a divisão antiga por setor de produtos).
 */
export const STANDARD_LIBRARY_FOLDERS: readonly LibraryFolderPreset[] = [
  {
    name: 'Pequenos (A6)',
    description: 'Cartazes pequenos de gôndola (A6)',
    paper: 'A6',
    order: 1,
  },
  {
    name: 'FLV Médio (A5)',
    description: 'Cartazes médios de Hortifruti / FLV (A5)',
    paper: 'A5',
    order: 2,
  },
  {
    name: 'Cartaz Médio (A5)',
    description: 'Cartazes médios gerais (A5)',
    paper: 'A5',
    order: 3,
  },
  {
    name: 'Cartaz A4',
    description: 'Cartazes grandes formato A4',
    paper: 'A4',
    order: 4,
  },
  {
    name: 'Cartaz A3 Açougue',
    description: 'Cartazes de açougue e balcão (A3)',
    paper: 'A3',
    order: 5,
  },
  {
    name: 'Externos Gerais',
    description: 'Cartazes externos e expositores 2×2',
    paper: 'expositor-a3-2x2',
    order: 6,
  },
  {
    name: 'Vencimentos',
    description: 'Cartazes de itens próximos ao vencimento',
    paper: 'A5',
    order: 7,
  },
  {
    name: 'Destaques',
    description: 'Cartazes de ofertas em destaque',
    paper: 'A5',
    order: 8,
  },
  {
    name: 'Caixas',
    description: 'Cartazes com preço de caixa fechada / atacado',
    paper: 'A5',
    order: 9,
  },
] as const;

export function normalizeFolderNameKey(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

const PRESET_BY_KEY = new Map<string, LibraryFolderPreset>(
  STANDARD_LIBRARY_FOLDERS.map(preset => [normalizeFolderNameKey(preset.name), preset])
);

const SPECIAL_MODEL_FOLDER_KEYS = new Set([
  normalizeFolderNameKey('Vencimentos'),
  normalizeFolderNameKey('Destaques'),
  normalizeFolderNameKey('Caixas'),
]);

const EXPLICIT_FLV_RE = /\b(?:flv|hortifruti|horti\s*fruti)\b/i;

const NON_FLV_PROCESSED_RE =
  /\b(?:extrato|molho|polpa|ketchup|catchup|passata|conserva|seleta|vinagre|azeite|oleo|caldo|tempero|pate|geleia|compota|suco|nectar|refresco|refrigerante|bebida|iogurte|leite|vitamina|achocolatado|sorvete|picole|balas?|chiclete|biscoito|bolacha|bolo|torta|farinha|amido|fuba|flocao|pure|sopa|sabonete|shampoo|condicionador|desodorante|detergente|amaciante|desinfetante|perfume|essencia|aromatizante|palito|palha|frita|pre[\s-]?frita|chips|ondulada|dadinho|carinha|sorriso|noisette|rustica|congelad[ao]s?|desidratad[ao]s?|enlatad[ao]s?|instantane[ao]s?|defumad[ao]s?|salgadinho|snack|sache|pote|lata|vidro|garrafa|pet|tetra|caixinha|bacon|queijo|requeijao|maionese|mostarda|shoyu|bem\s+brasil|mccain|ruffles|lays|pringles|elma\s+chips|doritos|cheetos|yoki|oderich|predilecta|elefante|heinz|fugini|quero|pomarola|bonare|knorr|maggi|sazon|newbraz)\b|\b(?:doce|pasta|creme)\s+de\b|\bem\s+(?:po|calda)\b/i;

const NON_FLV_LIQUID_UNIT_RE = /^\s*(?:\d+(?:[.,]\d+)?\s*)?(?:ml|l|lt|litro|litros)\s*$/i;

const FLV_CATEGORY_OR_PRODUCT_RE =
  /\b(?:legumes?|verduras?|frutas?|abacate|abobora|abobrinha|alface|alho|ameixa|banana|batata|berinjela|beterraba|brocolis|caqui|cebola|cebolinha|cenoura|cheiro\s+verde|chuchu|coco\s+verde|coentro|couve|espinafre|goiaba|inhame|jilo|kiwi|laranja|limao|maca|mamao|mandioca|mandioquinha|manga|maracuja|melancia|melao|mexerica|milho\s+verde|morango|pepino|pera|pessego|pimentao|ponkan|quiabo|repolho|rucula|salsa|tangerina|tomate|uva|vagem|agriao|abacaxi)\b/i;

export function findStandardFolderPreset(folderName: string): LibraryFolderPreset | undefined {
  return PRESET_BY_KEY.get(normalizeFolderNameKey(folderName));
}

export function getStandardFolderOrder(folderName: string): number {
  return findStandardFolderPreset(folderName)?.order ?? Number.POSITIVE_INFINITY;
}

export function isSpecialModelFolderName(folderName: string): boolean {
  return SPECIAL_MODEL_FOLDER_KEYS.has(normalizeFolderNameKey(folderName));
}

function normalizePathForMatch(p: string): string {
  return p.trim().replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
}

function getParentDirectoryPath(filePath: string): string {
  const idx = Math.max(filePath.lastIndexOf('\\'), filePath.lastIndexOf('/'));
  return idx >= 0 ? filePath.slice(0, idx) : '';
}

function isFlvCartaz(doc: Cartaz): boolean {
  const haystack = [doc.product.category ?? '', doc.product.name ?? '', doc.product.complement ?? '']
    .join(' ')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  if (EXPLICIT_FLV_RE.test(haystack)) return true;
  if (NON_FLV_PROCESSED_RE.test(haystack)) return false;
  if (NON_FLV_LIQUID_UNIT_RE.test(doc.product.unit ?? '')) return false;
  return FLV_CATEGORY_OR_PRODUCT_RE.test(haystack);
}

/**
 * Determina automaticamente a pasta padrão de destino na biblioteca para um cartaz:
 * - Modelos especiais têm prioridade: Vencimento -> Vencimentos, Destaque -> Destaques,
 *   Caixa / Caixa Fechada -> Caixas.
 * - Ofertas normais são organizadas pelo formato de papel (e FLV para A5 de hortifruti).
 */
export function resolveAutoSaveFolderName(doc: Cartaz): string {
  const model = getPosterModel(doc);
  if (model === 'vencimento') return 'Vencimentos';
  if (model === 'destaque') return 'Destaques';
  if (model === 'caixa' || Boolean(doc.product.hasBoxPrice)) return 'Caixas';

  const paper = doc.layout.paper;
  if (paper === 'A6') return 'Pequenos (A6)';
  if (paper === 'A4') return 'Cartaz A4';
  if (paper === 'A3') return 'Cartaz A3 Açougue';
  if (paper === 'expositor-a3-2x2' || paper === 'custom') return 'Externos Gerais';
  return isFlvCartaz(doc) ? 'FLV Médio (A5)' : 'Cartaz Médio (A5)';
}

export type AutoSaveTargetResolution = {
  folderName: string;
  folderPath: string;
  targetSkPath: string;
  targetPsdPath: string;
  shouldRouteToFolder: boolean;
};

/**
 * Resolve o destino automático ao apertar Salvar (Ctrl+S):
 * - Cartaz novo (sem activePath): salva direto na pasta correspondente (Vencimentos, Destaques,
 *   Caixas ou pasta do tamanho), sem exigir escolher pasta manualmente.
 * - Cartaz aberto de outra pasta (ex.: Oferta na Principal) convertido em Vencimento, Destaque
 *   ou Caixa: salva automaticamente na pasta especial correspondente SEM sobrescrever a Oferta original.
 * - Cartaz já salvo dentro da pasta certa (ou Oferta editada onde já está): atualiza o próprio arquivo.
 */
export function resolveAutoSaveTargetPath(params: {
  doc: Cartaz;
  activePath: string | null;
  libraryRoot: string | null;
  suggestedFileName: string;
}): AutoSaveTargetResolution | null {
  const { doc, activePath, libraryRoot, suggestedFileName } = params;
  if (!libraryRoot || !libraryRoot.trim()) return null;

  const sep = libraryRoot.includes('\\') || !libraryRoot.includes('/') ? '\\' : '/';
  const cleanRoot = libraryRoot.trim().replace(/[\\/]+$/, '');
  const folderName = resolveAutoSaveFolderName(doc);
  const folderPath = `${cleanRoot}${sep}${folderName}`;
  const cleanBase = suggestedFileName.trim().replace(/\.(?:psd|skcartaz)$/i, '') || 'cartaz';
  const targetSkPath = `${folderPath}${sep}${cleanBase}.skcartaz`;
  const targetPsdPath = `${folderPath}${sep}${cleanBase}.psd`;

  if (!activePath) {
    return {
      folderName,
      folderPath,
      targetSkPath,
      targetPsdPath,
      shouldRouteToFolder: true,
    };
  }

  if (isSpecialModelFolderName(folderName)) {
    const normActiveParent = normalizePathForMatch(getParentDirectoryPath(activePath));
    const normTargetFolder = normalizePathForMatch(folderPath);
    const alreadyInTargetFolder =
      normActiveParent === normTargetFolder || normActiveParent.startsWith(`${normTargetFolder}\\`);
    if (!alreadyInTargetFolder) {
      return {
        folderName,
        folderPath,
        targetSkPath,
        targetPsdPath,
        shouldRouteToFolder: true,
      };
    }
  }

  return {
    folderName,
    folderPath,
    targetSkPath: activePath.toLowerCase().endsWith('.psd')
      ? activePath.replace(/\.psd$/i, '.skcartaz')
      : activePath,
    targetPsdPath: activePath.toLowerCase().endsWith('.psd')
      ? activePath
      : activePath.replace(/\.skcartaz$/i, '.psd'),
    shouldRouteToFolder: false,
  };
}

function getRelativePathSegments(entryPath: string, root: string): string[] {
  const normPath = entryPath.replace(/\\/g, '/').replace(/\/+$/, '');
  const normRoot = root.replace(/\\/g, '/').replace(/\/+$/, '');
  const rel =
    normRoot && normPath.toLowerCase().startsWith(normRoot.toLowerCase() + '/')
      ? normPath.slice(normRoot.length + 1)
      : normPath;
  return rel.split('/').filter(Boolean);
}

/**
 * Indica se uma pasta da biblioteca é uma das pastas padrão de primeiro nível (direto na raiz).
 */
export function isTopLevelStandardFolder(folderEntry: Entry, root: string): boolean {
  if (!folderEntry.folder) return false;
  const segs = getRelativePathSegments(folderEntry.path, root);
  return segs.length === 1 && Boolean(findStandardFolderPreset(segs[0]));
}

/**
 * Filtro inteligente combinado para Meus Cartazes:
 * - Qualquer arquivo fisicamente dentro da pasta sempre aparece nela.
 * - Para pastas padrão de primeiro nível (Pequenos A6, FLV Médio, Cartaz Médio, A4, A3,
 *   Externos, Vencimentos, Destaques e Caixas), também inclui automaticamente os cartazes
 *   salvos soltos na pasta Principal (raiz) que correspondem àquele formato/modelo,
 *   organizando a biblioteca atual sem precisar mover arquivos no disco.
 */
export function doesCartazMatchLibraryFolder(
  folderEntry: Entry,
  entryPath: string,
  doc: Cartaz | undefined,
  root: string
): boolean {
  const normEntryParent = normalizePathForMatch(getParentDirectoryPath(entryPath));
  const normFolderPath = normalizePathForMatch(folderEntry.path);
  if (normEntryParent === normFolderPath) return true;

  if (!doc || !isTopLevelStandardFolder(folderEntry, root)) return false;

  const normRoot = normalizePathForMatch(root);
  if (normEntryParent !== normRoot) return false;

  const expectedFolder = resolveAutoSaveFolderName(doc);
  return normalizeFolderNameKey(expectedFolder) === normalizeFolderNameKey(folderEntry.name);
}

/**
 * Ordena as pastas da biblioteca mantendo as pastas padrão por tamanho/finalidade
 * na sequência operacional (Pequenos -> FLV Médio -> Cartaz Médio -> A4 -> A3 Açougue
 * -> Externos Gerais -> Vencimentos -> Destaques -> Caixas), seguidas por pastas personalizadas
 * em ordem A–Z, preservando subpastas agrupadas imediatamente abaixo da respectiva pasta pai.
 */
export function sortLibraryFolders(entries: Entry[], root: string): Entry[] {
  return entries
    .filter(entry => entry.folder)
    .sort((a, b) => {
      const segsA = getRelativePathSegments(a.path, root);
      const segsB = getRelativePathSegments(b.path, root);
      const topA = segsA[0] ?? a.name;
      const topB = segsB[0] ?? b.name;
      const rankA = getStandardFolderOrder(topA);
      const rankB = getStandardFolderOrder(topB);
      if (rankA !== rankB) return rankA - rankB;
      return a.path.localeCompare(b.path, 'pt-BR', { sensitivity: 'base', numeric: true });
    });
}

/**
 * Retorna quais pastas padrão por tamanho/finalidade ainda não existem diretamente na raiz da biblioteca.
 */
export function getMissingStandardFolders(entries: Entry[], root: string): LibraryFolderPreset[] {
  const existingTopLevel = new Set<string>();
  for (const entry of entries) {
    if (!entry.folder) continue;
    const segs = getRelativePathSegments(entry.path, root);
    if (segs.length === 1) {
      existingTopLevel.add(normalizeFolderNameKey(segs[0]));
    }
  }
  return STANDARD_LIBRARY_FOLDERS.filter(
    preset => !existingTopLevel.has(normalizeFolderNameKey(preset.name))
  );
}
