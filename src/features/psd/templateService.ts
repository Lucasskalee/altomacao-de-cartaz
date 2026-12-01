import type { Cartaz, ImportedArtwork, PosterTemplateModel } from '../cartazes/types';
import { analyzePsd, buildArtwork } from './importer';

const artworkCache = new Map<PosterTemplateModel, ImportedArtwork>();

export function getTemplateFileName(model: PosterTemplateModel): string {
  switch (model) {
    case 'vencimento':
      return 'modelo_vencimento.psd';
    case 'caixa':
      return 'modelo_caixa.psd';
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
  return {
    schemaVersion: 1,
    id: crypto.randomUUID(),
    product: {
      name: initial?.name || (model === 'vencimento' ? 'BALANCE' : model === 'caixa' ? 'CERVEJA AMSTEL' : 'PRODUTO'),
      complement: initial?.complement || (model === 'vencimento' ? 'SABORES' : model === 'caixa' ? 'LAGER LATA 269ML' : 'SABORES'),
      category: initial?.category || (model === 'vencimento' ? 'RAÇÃO' : model === 'caixa' ? 'BEBIDAS' : model === 'destaque' ? 'DESTAQUE' : 'MERCEARIA'),
      unit: initial?.unit || (model === 'vencimento' ? '900G' : 'UN'),
      priceCents: initial?.priceCents ?? (model === 'caixa' ? 269 : 1197),
      productCode: initial?.productCode ?? null,
      validityText: initial?.validityText || (model === 'vencimento' ? '02/12' : ''),
      posterModel: model,
      hasBoxPrice,
      boxQuantity: hasBoxPrice ? ((initial as any)?.boxQuantity ?? 12) : (initial as any)?.boxQuantity,
      boxUnitLabel: ((initial as any)?.boxUnitLabel as string) || 'UND.',
      boxPriceCents: hasBoxPrice ? ((initial as any)?.boxPriceCents ?? 3228) : (initial as any)?.boxPriceCents,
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
  const adjByRole = new Map<string, ImportedArtwork['priceParts'][number]['adjustments']>();
  for (const part of [...source.priceParts, ...(source.templateParts ?? [])]) {
    if (part.adjustments) {
      adjByRole.set(part.role, { ...part.adjustments });
    }
  }
  if (adjByRole.size === 0) return target;
  return {
    ...target,
    priceParts: target.priceParts.map(part =>
      adjByRole.has(part.role) ? { ...part, adjustments: adjByRole.get(part.role) } : part
    ),
    templateParts: target.templateParts?.map(part =>
      adjByRole.has(part.role) ? { ...part, adjustments: adjByRole.get(part.role) } : part
    ),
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

  // No Modo Destaque, o operador pode combinar livremente preço unitário OU ativar Caixa Fechada
  const hasBoxPrice =
    targetModel === 'caixa'
      ? true
      : targetModel === 'destaque'
      ? Boolean(currentProd.hasBoxPrice)
      : false;
  const boxQuantity = currentProd.boxQuantity ?? 12;
  const boxUnitLabel = currentProd.boxUnitLabel ?? 'UND.';
  const boxPriceCents = currentProd.boxPriceCents ?? (currentDoc.product.priceCents * boxQuantity);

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
