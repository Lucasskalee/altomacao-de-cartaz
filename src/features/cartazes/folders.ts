import type { Entry } from './types';
import type { PaperSize } from '../formatos/types';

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

export function findStandardFolderPreset(folderName: string): LibraryFolderPreset | undefined {
  return PRESET_BY_KEY.get(normalizeFolderNameKey(folderName));
}

export function getStandardFolderOrder(folderName: string): number {
  return findStandardFolderPreset(folderName)?.order ?? Number.POSITIVE_INFINITY;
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
 * Ordena as pastas da biblioteca mantendo as pastas padrão por tamanho/finalidade
 * na sequência operacional (Pequenos -> FLV Médio -> Cartaz Médio -> A4 -> A3 Açougue
 * -> Externos Gerais -> Vencimentos -> Destaques), seguidas por pastas personalizadas em ordem A–Z,
 * preservando subpastas agrupadas imediatamente abaixo da respectiva pasta pai.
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
