import type { Cartaz, ImportedArtwork, PosterTemplateModel } from '../cartazes/types';
import { calculateBoxPriceCents, normalizeBoxQuantity, resolveEffectiveBoxPriceCents } from '../cartazes/boxPrice';
import { isVirtualBoxLayerId } from '../../components/editor/importedRenderer';
import { analyzePsd, buildArtwork } from './importer';

const artworkCache = new Map<PosterTemplateModel, ImportedArtwork>();

export function getTemplateFileName(model: PosterTemplateModel): string {
  switch (model) {
    case 'vencimento':
      return 'modelo_vencimento.psd';
    case 'caixa':
      return 'modelo_caixa.psd';
    case 'scantech':
      return 'modelo_scantech.psd';
    default:
      return 'modelo_oferta.psd';
  }
}

export async function fetchTemplateBuffer(model: PosterTemplateModel): Promise<ArrayBuffer> {
  const fileName = getTemplateFileName(model);
  if (typeof window !== 'undefined' && typeof window.fetch === 'function') {
    const res = await window.fetch(`/templates/${fileName}`);
    if (!res.ok) throw new Error(`Falha ao carregar modelo oficial ${fileName}: ${res.statusText}`);
    return await res.arrayBuffer();
  }
  const proc = (globalThis as any).process;
  if (proc?.versions?.node) {
    const dynamicImport = new Function('m', 'return import(m)');
    const fs = await dynamicImport('node:fs/promises');
    const path = await dynamicImport('node:path');
    const fullPath = path.resolve(proc.cwd(), 'public/templates', fileName);
    const buf = await fs.readFile(fullPath);
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  }
  throw new Error('Ambiente não suportado para carregar modelos.');
}

export async function getOfficialArtwork(model: PosterTemplateModel): Promise<ImportedArtwork> {
  const cached = artworkCache.get(model);
  if (cached) return structuredClone(cached);
  const buffer = await fetchTemplateBuffer(model);
  const fileName = getTemplateFileName(model);
  const analysis = await analyzePsd(buffer, fileName, `/templates/${fileName}`);
  const artwork = buildArtwork(analysis, analysis.suggested, analysis.templateSuggested);
  artwork.posterModel = model;
  artworkCache.set(model, artwork);
  return structuredClone(artwork);
}

export function clearTemplateCache(): void {
  artworkCache.clear();
}

/**
 * Modelos de uso rápido/frequente (Destaque e Vencimento) desativam o auto-save
 * automático para permitir editar e imprimir vários produtos em sequência sem
 * sobrescrever arquivos salvos acidentalmente. O salvamento manual (Salvar /
 * Salvar Como) continua funcionando normalmente.
 */
export function isQuickEditNoAutoSaveModel(model: PosterTemplateModel): boolean {
  return model === 'destaque' || model === 'vencimento';
}

export async function createOfficialDocument(
  model: PosterTemplateModel,
  initial?: Partial<Cartaz['product']> & { category?: string }
): Promise<Cartaz> {
  const artwork = await getOfficialArtwork(model);
  const now = new Date().toISOString();
  const hasBoxPrice = model === 'caixa' ? true : Boolean((initial as any)?.hasBoxPrice);
  const priceCents = initial?.priceCents ?? (model === 'caixa' ? 269 : 1197);
  const boxQuantity = hasBoxPrice ? normalizeBoxQuantity((initial as any)?.boxQuantity) : (initial as any)?.boxQuantity;
  const boxPriceCents = hasBoxPrice
    ? ((initial as any)?.boxPriceCents ?? calculateBoxPriceCents(priceCents, boxQuantity))
    : (initial as any)?.boxPriceCents;
  return {
    schemaVersion: 1,
    id: crypto.randomUUID(),
    product: {
      name: initial?.name || (model === 'vencimento' ? 'BALANCE' : model === 'caixa' ? 'CERVEJA AMSTEL' : 'PRODUTO'),
      complement: initial?.complement || (model === 'vencimento' ? 'SABORES' : model === 'caixa' ? 'LAGER LATA 269ML' : 'SABORES'),
      category: initial?.category || (model === 'vencimento' ? 'RAÇÃO' : model === 'caixa' ? 'BEBIDAS' : model === 'destaque' ? 'DESTAQUE' : 'MERCEARIA'),
      unit: initial?.unit || (model === 'vencimento' ? '900G' : 'UN'),
      priceCents,
      productCode: initial?.productCode ?? null,
      validityText: initial?.validityText || (model === 'vencimento' ? '02/12' : ''),
      posterModel: model,
      hasBoxPrice,
      boxQuantity,
      boxUnitLabel: ((initial as any)?.boxUnitLabel as string) || 'UND.',
      boxPriceCents,
      ...(hasBoxPrice && (initial as any)?.boxPriceManual === undefined && (initial as any)?.boxPriceCents === undefined
        ? { boxPriceManual: false }
        : (initial as any)?.boxPriceManual !== undefined
          ? { boxPriceManual: Boolean((initial as any).boxPriceManual) }
          : {}),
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

export function isOfficialTemplateArtwork(artwork?: ImportedArtwork | null): boolean {
  if (!artwork) return false;
  const srcPath = (artwork.source?.sourcePath || '').replace(/\\/g, '/').toLowerCase();
  const fileName = (artwork.source?.fileName || '').toLowerCase();
  return (
    srcPath.startsWith('/templates/') ||
    fileName === 'modelo_oferta.psd' ||
    fileName === 'modelo_caixa.psd' ||
    fileName === 'modelo_vencimento.psd' ||
    fileName === 'modelo_scantech.psd' ||
    fileName === 'modelo_fardo.psd'
  );
}

function preserveRoleAdjustments(
  source: ImportedArtwork | undefined,
  target: ImportedArtwork
): ImportedArtwork {
  if (!source) return target;
  if (
    source.canvas.width !== target.canvas.width ||
    source.canvas.height !== target.canvas.height
  ) {
    return target;
  }
  type SavedOverride = {
    adjustments?: ImportedArtwork['priceParts'][number]['adjustments'];
    customColor?: string;
    hidden?: boolean;
  };
  const overrideByRole = new Map<string, SavedOverride>();
  for (const part of [
    ...source.priceParts,
    ...(source.templateParts ?? []),
    ...(source.boxParts ?? []),
  ]) {
    if (part.adjustments || part.customColor || part.hidden) {
      overrideByRole.set(part.role, {
        ...(part.adjustments ? { adjustments: { ...part.adjustments } } : {}),
        ...(part.customColor ? { customColor: part.customColor } : {}),
        ...(part.hidden ? { hidden: true } : {}),
      });
    }
  }

  const extraByLayerId = new Map<string, ImportedArtwork['priceParts'][number]>();
  for (const part of source.extraParts ?? []) {
    if (part.adjustments || part.customColor || part.hidden || part.customText !== undefined) {
      extraByLayerId.set(part.layerId, part);
    }
  }

  if (overrideByRole.size === 0 && extraByLayerId.size === 0) return target;

  const applyRoleOverride = (part: ImportedArtwork['priceParts'][number]) => {
    const saved = overrideByRole.get(part.role);
    if (!saved) return part;
    return {
      ...part,
      ...(saved.adjustments ? { adjustments: saved.adjustments } : {}),
      ...(saved.customColor ? { customColor: saved.customColor } : {}),
      ...(saved.hidden ? { hidden: true } : {}),
    };
  };

  let nextBoxParts = target.boxParts?.map(applyRoleOverride);
  if ((!nextBoxParts || nextBoxParts.length === 0) && source.boxParts?.length) {
    const carriedVirtual = source.boxParts
      .filter(part => (part.adjustments || part.customColor || part.hidden) && isVirtualBoxLayerId(part.layerId))
      .map(part => ({
        ...part,
        ...(part.adjustments ? { adjustments: { ...part.adjustments } } : {}),
      }));
    if (carriedVirtual.length > 0) {
      nextBoxParts = carriedVirtual;
    }
  }

  const nextExtraParts = target.extraParts?.map(part => {
    const saved = extraByLayerId.get(part.layerId);
    if (!saved) return part;
    return {
      ...part,
      ...(saved.adjustments ? { adjustments: { ...saved.adjustments } } : {}),
      ...(saved.customColor ? { customColor: saved.customColor } : {}),
      ...(saved.hidden ? { hidden: true } : {}),
      ...(saved.customText !== undefined ? { customText: saved.customText } : {}),
    };
  });

  return {
    ...target,
    priceParts: target.priceParts.map(applyRoleOverride),
    templateParts: target.templateParts?.map(applyRoleOverride),
    ...(nextBoxParts ? { boxParts: nextBoxParts } : {}),
    ...(nextExtraParts ? { extraParts: nextExtraParts } : {}),
  };
}

export async function switchPosterModel(
  currentDoc: Cartaz,
  targetModel: PosterTemplateModel
): Promise<Cartaz> {
  const currentArtwork = currentDoc.layout.template === 'imported-psd' ? currentDoc.layout.artwork : undefined;
  const isCustomUserPsd =
    currentDoc.layout.template === 'imported-psd' &&
    !isOfficialTemplateArtwork(currentArtwork);

  let artwork: ImportedArtwork;
  if (isCustomUserPsd && currentArtwork) {
    // Preserva integralmente a arte PSD customizada do usuário (traços divisórios,
    // fontes, enquadramento e ajustes manuais) ao alternar entre Oferta, Caixa,
    // Vencimento e Destaque. Rodapés de Caixa e Vencimento são renderizados dinamicamente
    // no canvas quando o PSD customizado não possui essas camadas nativas.
    artwork = { ...currentArtwork, posterModel: targetModel };
  } else if (targetModel === 'caixa' || targetModel === 'destaque') {
    // Usa o modelo base de Oferta com posterModel='caixa' ou 'destaque' para renderização
    // ao vivo editável no canvas (e faixa de Caixa/Fardo quando ativada).
    const baseOffer = await getOfficialArtwork('oferta');
    artwork = preserveRoleAdjustments(currentArtwork, { ...baseOffer, posterModel: targetModel });
  } else {
    const targetOfficial = await getOfficialArtwork(targetModel);
    artwork = preserveRoleAdjustments(currentArtwork, targetOfficial);
  }

  const currentProd = currentDoc.product;
  const currentModel = getPosterModel(currentDoc);
  let validityText = currentProd.validityText ?? '';
  if (targetModel === 'vencimento') {
    validityText = validityText || '02/12';
  } else if (currentModel === 'vencimento') {
    validityText = '';
  }

  // No Modo Destaque, o operador pode combinar livremente preço unitário OU ativar Caixa Fechada.
  // No Scantech, desde 2026-12-22 (integração caixa × Scantech, geometria
  // G2), os dados de caixa também são PRESERVADOS ao entrar no modelo —
  // antes a troca forçava hasBoxPrice=false ("caixa fora da v1").
  const hasBoxPrice =
    targetModel === 'caixa'
      ? true
      : targetModel === 'destaque' || targetModel === 'scantech'
      ? Boolean(currentProd.hasBoxPrice)
      : false;
  const boxQuantity = normalizeBoxQuantity(currentProd.boxQuantity);
  const boxUnitLabel = currentProd.boxUnitLabel ?? 'UND.';
  const boxPriceCents =
    resolveEffectiveBoxPriceCents({ ...currentDoc.product, hasBoxPrice: true, boxQuantity }) ??
    calculateBoxPriceCents(currentDoc.product.priceCents, boxQuantity);

  return {
    ...currentDoc,
    product: {
      ...currentDoc.product,
      name: currentDoc.product.name,
      complement: currentDoc.product.complement,
      category: currentProd.category || '',
      unit: currentDoc.product.unit || 'UN',
      priceCents: currentDoc.product.priceCents,
      productCode: currentDoc.product.productCode ?? null,
      validityText,
      posterModel: targetModel,
      hasBoxPrice,
      boxQuantity,
      boxUnitLabel,
      boxPriceCents,
    },
    layout: {
      ...currentDoc.layout,
      template: 'imported-psd',
      artwork,
    },
    metadata: {
      ...currentDoc.metadata,
      updatedAt: new Date().toISOString(),
    },
  };
}

export function getPosterModel(doc: Cartaz): PosterTemplateModel {
  if (doc.layout.template === 'imported-psd') {
    if (doc.layout.artwork.posterModel) return doc.layout.artwork.posterModel;
    const hasVencimento = doc.layout.artwork.layers.some(l =>
      l.visible && /vencimento|pr[oó]ximo\s+ao\s+vencimento|n[aã]o\s+efetuamos\s+a\s+troca/i.test(l.text ?? l.name)
    );
    if (hasVencimento) return 'vencimento';
    const hasCaixa = Boolean((doc.product as any).hasBoxPrice) || doc.layout.artwork.layers.some(l =>
      l.visible && /caixa\s+com|fardo\s+com/i.test(l.text ?? l.name)
    );
    if (hasCaixa) return 'caixa';
    return 'oferta';
  }
  const explicitModel = (doc.product as any).posterModel as PosterTemplateModel | undefined;
  if (explicitModel === 'destaque') return 'destaque';
  if (explicitModel === 'vencimento') return 'vencimento';
  if ((doc.product as any).hasBoxPrice) return 'caixa';
  return 'oferta';
}
