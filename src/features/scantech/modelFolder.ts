/**
 * modelFolder.ts — Pasta de modelos do Scantech no EDITOR (Frente 1 da
 * integração de 2026-12-22; proposta em
 * ~/workspace/scantech-pasta-e-caixa-2026-12-22/PROPOSTA.md).
 *
 * Uma pasta em disco configurável guarda as artes PSD reais do Scantech
 * (gôndola da loja). O app varre a pasta e lista as artes na área do
 * modelo Scantech do editor; clicar numa arte abre um documento novo
 * com aquela arte e posterModel='scantech' — a arte é preservada
 * integralmente (mesma semântica do ramo personalizado do
 * switchPosterModel: PSD importado "vira Scantech" sem ganhar as
 * camadas do template; a linha de validade dinâmica cobre PSDs sem
 * camada de validade).
 *
 * A varredura REUSA o padrão do Criador F5 (chooseScantechPsdFolder /
 * scanScantechPsdFolder de features/scantech/service) — mas a pasta é
 * OUTRA configuração, só do editor: o F5 continua com a pasta dele
 * (psdSourceFolder das campanhas), sem unificar.
 *
 * O template oficial modelo_scantech.psd continua sendo o modelo
 * Scantech padrão; esta pasta é uma biblioteca adicional e separada.
 */
import type { Cartaz } from '../cartazes/types';
import { buildArtwork, type PsdAnalysis } from '../psd/importer';
import { hasNativeBoxParts } from '../../components/editor/importedRenderer';
import { calculateBoxPriceCents } from '../cartazes/boxPrice';
import { priceToCents } from '../cartazes/validation';
import { chooseScantechPsdFolder, scanScantechPsdFolder } from './service';
import type { ScannedPsdEntry } from './types';

/** Chave de persistência da pasta de modelos Scantech do editor. */
export const SCANTECH_MODELS_FOLDER_STORAGE_KEY = 'skalee_scantech_models_folder';

export function loadScantechModelsFolderPath(): string | null {
  try {
    const value = globalThis.localStorage?.getItem(SCANTECH_MODELS_FOLDER_STORAGE_KEY);
    return value && value.trim() ? value : null;
  } catch {
    return null;
  }
}

export function saveScantechModelsFolderPath(path: string | null): void {
  try {
    if (path && path.trim()) {
      globalThis.localStorage?.setItem(SCANTECH_MODELS_FOLDER_STORAGE_KEY, path);
    } else {
      globalThis.localStorage?.removeItem(SCANTECH_MODELS_FOLDER_STORAGE_KEY);
    }
  } catch {
    // Sem storage disponível (testes): a configuração simplesmente não persiste.
  }
}

/**
 * Abre o seletor de pasta (mesmo diálogo do F5), persiste a escolha como
 * pasta de modelos do editor e devolve o caminho (null = cancelado).
 */
export async function chooseAndSaveScantechModelsFolder(): Promise<string | null> {
  const folder = await chooseScantechPsdFolder();
  if (folder) saveScantechModelsFolderPath(folder);
  return folder;
}

/** Só PSDs, em ordem alfabética pelo nome do arquivo. */
export function filterScantechModelEntries(entries: ScannedPsdEntry[]): ScannedPsdEntry[] {
  return entries
    .filter(entry => /\.psd$/i.test(entry.name))
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}

/**
 * Varre a pasta de modelos e devolve as artes listáveis. O scanner é
 * injetável para testes; em produção é o scanScantechPsdFolder do F5
 * (comando Tauri `scan_scantech_psd_folder`).
 */
export async function scanScantechModelsFolder(
  folderPath: string,
  scanFn: (folderPath: string) => Promise<ScannedPsdEntry[]> = scanScantechPsdFolder
): Promise<ScannedPsdEntry[]> {
  if (!folderPath) return [];
  const entries = await scanFn(folderPath);
  return filterScantechModelEntries(entries);
}

/**
 * Campos de caixa extraídos de uma arte com faixa NATIVA (espelho de
 * extractNativeBoxFieldsFromArtwork em hooks/useCartaz — mesma regra:
 * quantidade/rótulo/preço lidos das camadas da faixa; manual só quando o
 * total difere do automático).
 */
function extractNativeBoxFields(artwork: ReturnType<typeof buildArtwork>, unitPriceCents?: number): Partial<Cartaz['product']> {
  if (!hasNativeBoxParts(artwork) || !artwork.boxParts?.length) return {};
  const labelText = artwork.boxParts.find(p => p.role === 'boxLabel')?.originalText?.trim() ?? '';
  const qtyText = artwork.boxParts.find(p => p.role === 'boxQuantity')?.originalText?.trim() ?? '';
  const wholeText = artwork.boxParts.find(p => p.role === 'boxWhole')?.originalText?.trim() ?? '';
  const fracText = artwork.boxParts.find(p => p.role === 'boxFraction')?.originalText?.trim() ?? '';

  const qtyMatch = qtyText.match(/^(\d+)\s*(.*)$/);
  const boxQuantity = qtyMatch ? Math.max(1, parseInt(qtyMatch[1], 10)) : 12;
  const boxUnitLabel = (qtyMatch?.[2] || 'UND.').trim().toUpperCase() || 'UND.';
  let boxPriceCents: number | undefined;
  if (wholeText) {
    try {
      boxPriceCents = priceToCents(`${wholeText},${(fracText || '00').padStart(2, '0').slice(0, 2)}`);
    } catch {
      boxPriceCents = undefined;
    }
  }
  const isFardo = /fardo/i.test(labelText);
  const autoMatches =
    unitPriceCents !== undefined &&
    boxPriceCents !== undefined &&
    boxPriceCents === calculateBoxPriceCents(unitPriceCents, boxQuantity);
  return {
    hasBoxPrice: true,
    boxQuantity,
    boxUnitLabel,
    ...(boxPriceCents !== undefined ? { boxPriceCents } : {}),
    ...(autoMatches || boxPriceCents === undefined ? { boxPriceManual: false } : {}),
    boxPackageType: isFardo ? 'fardo' : 'caixa',
    ...(labelText ? { boxPackageLabel: labelText.toUpperCase() } : {}),
  };
}

/**
 * Constrói o documento Scantech a partir da análise de um PSD da pasta
 * de modelos: arte preservada integralmente, posterModel='scantech'
 * forçado na arte e no produto, campos do produto vindos dos textos da
 * arte (mesma extração do openReferencePsd do editor). O documento nasce
 * SEM caminho (path null): salvar é decisão posterior do operador.
 */
export function buildScantechModelDocument(analysis: PsdAnalysis): Cartaz {
  const built = buildArtwork(analysis, analysis.suggested, analysis.templateSuggested);
  const artwork = { ...built, posterModel: 'scantech' as const };
  const catText = artwork.templateParts?.find(p => p.role === 'category')?.originalText ?? '';
  const titleText = artwork.templateParts?.find(p => p.role === 'title')?.originalText ?? analysis.metadata.name;
  const compText = artwork.templateParts?.find(p => p.role === 'complement')?.originalText ?? analysis.metadata.complement;
  const packText = artwork.templateParts?.find(p => p.role === 'packaging')?.originalText ?? analysis.metadata.unit;
  const valText = artwork.priceParts?.find(p => p.role === 'validity')?.originalText ?? analysis.metadata.validityText ?? '';
  const initialPriceCents = analysis.metadata.price ? priceToCents(analysis.metadata.price) : 289;
  const boxFields = extractNativeBoxFields(artwork, initialPriceCents);
  const now = new Date().toISOString();
  return {
    schemaVersion: 1,
    id: crypto.randomUUID(),
    product: {
      name: titleText.toUpperCase(),
      complement: compText.toUpperCase(),
      unit: packText.toUpperCase() || 'UN',
      priceCents: initialPriceCents,
      productCode: null,
      category: catText.toUpperCase(),
      validityText: valText,
      posterModel: 'scantech',
      ...boxFields,
    },
    layout: {
      template: 'imported-psd',
      paper: 'A5',
      orientation: 'portrait',
      artwork,
    },
    metadata: {
      createdAt: now,
      updatedAt: now,
    },
  };
}
