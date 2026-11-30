import { useEffect, useRef, useState } from 'react';
import type { Cartaz } from '../../features/cartazes/types';
import { posterFromDocument } from '../../features/cartazes/presentation';
import { drawImported } from '../editor/importedRenderer';
import { PosterView, type Poster } from '../editor/PosterView';

const MAX_CACHE_ENTRIES = 400;
const MAX_CONCURRENT_RENDERS = 4;

const thumbnailCache = new Map<string, string>();
const inFlightRenders = new Map<string, Promise<string | null>>();

let activeRenderCount = 0;
const renderWaitQueue: Array<() => void> = [];

function acquireRenderSlot(): Promise<void> {
  if (activeRenderCount < MAX_CONCURRENT_RENDERS) {
    activeRenderCount++;
    return Promise.resolve();
  }
  return new Promise(resolve => {
    renderWaitQueue.push(() => {
      activeRenderCount++;
      resolve();
    });
  });
}

function releaseRenderSlot(): void {
  activeRenderCount = Math.max(0, activeRenderCount - 1);
  const next = renderWaitQueue.shift();
  if (next) next();
}

function setCachedThumbnail(key: string, dataUrl: string): void {
  if (thumbnailCache.has(key)) {
    thumbnailCache.delete(key);
  }
  thumbnailCache.set(key, dataUrl);
  if (thumbnailCache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = thumbnailCache.keys().next().value;
    if (oldestKey !== undefined) {
      thumbnailCache.delete(oldestKey);
    }
  }
}

export function clearPosterThumbnailCache(): void {
  thumbnailCache.clear();
  inFlightRenders.clear();
}

/**
 * Gera uma chave determinística baseada em todos os campos visuais editáveis do cartaz,
 * garantindo que qualquer alteração de nome, complemento, categoria, preço, validade,
 * caixa fechada, modelo (Oferta/Caixa/Vencimento/Destaque) ou ajuste de camada gere uma
 * nova miniatura atualizada (nunca reutilizando o originalPreview antigo do modelo base).
 */
export function buildPosterThumbnailCacheKey(poster: Poster, maxWidth: number): string {
  const art = poster.artwork;
  const adjustmentsSig = art
    ? [...(art.priceParts ?? []), ...(art.templateParts ?? [])]
        .filter(p => p.adjustments)
        .map(p => `${p.layerId}:${p.role}:${JSON.stringify(p.adjustments)}`)
        .join('|')
    : '';
  const imgSig = poster.productImage?.dataUrl
    ? `${poster.productImage.dataUrl.length}:${poster.productImage.dataUrl.slice(-24)}:${JSON.stringify(poster.productImage.bounds ?? null)}`
    : '';
  return [
    maxWidth,
    art?.source?.sha256 ?? '',
    art?.posterModel ?? poster.posterModel ?? '',
    poster.name,
    poster.detail,
    poster.category ?? '',
    poster.price,
    poster.unit,
    poster.validityText ?? '',
    poster.hasBoxPrice ? '1' : '0',
    poster.boxQuantity ?? '',
    poster.boxUnitLabel ?? '',
    poster.boxPrice ?? '',
    poster.boxPackageType ?? '',
    poster.boxPackageLabel ?? '',
    poster.unitBadgeMode ?? '',
    imgSig,
    adjustmentsSig,
  ].join('\x1f');
}

/**
 * Renderiza o cartaz PSD com todos os campos dinâmicos atuais em um canvas offscreen
 * e retorna um data URL PNG atualizado. Seguro para chamar em ambientes sem DOM (retorna null).
 */
export async function renderPosterPreviewDataUrl(
  poster: Poster,
  maxWidth = 300
): Promise<string | null> {
  const artwork = poster.artwork;
  if (!artwork) return null;
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return null;
  }

  const cacheKey = buildPosterThumbnailCacheKey(poster, maxWidth);
  const cached = thumbnailCache.get(cacheKey);
  if (cached) {
    setCachedThumbnail(cacheKey, cached);
    return cached;
  }

  const existing = inFlightRenders.get(cacheKey);
  if (existing) return existing;

  const task = (async (): Promise<string | null> => {
    await acquireRenderSlot();
    try {
      const canvas = document.createElement('canvas');
      const artW = Math.max(1, artwork.canvas?.width || 886);
      const artH = Math.max(1, artwork.canvas?.height || 1260);
      const width = Math.max(80, Math.min(maxWidth, artW));
      const height = Math.max(80, Math.round(width * (artH / artW)));

      await drawImported(
        canvas,
        artwork,
        poster.price,
        width,
        height,
        poster.validityText,
        {
          category: poster.category,
          name: poster.name,
          complement: poster.detail,
          unit: poster.unit,
          hasBoxPrice: poster.hasBoxPrice,
          boxQuantity: poster.boxQuantity,
          boxUnitLabel: poster.boxUnitLabel,
          boxPrice: poster.boxPrice,
          boxPackageType: poster.boxPackageType,
          boxPackageLabel: poster.boxPackageLabel,
          unitBadgeMode: poster.unitBadgeMode,
          productImage: poster.productImage,
        }
      );

      const dataUrl = canvas.toDataURL('image/png');
      canvas.width = 0;
      canvas.height = 0;

      if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image/png;base64,')) {
        setCachedThumbnail(cacheKey, dataUrl);
        return dataUrl;
      }
      return null;
    } catch {
      return null;
    } finally {
      releaseRenderSlot();
      inFlightRenders.delete(cacheKey);
    }
  })();

  inFlightRenders.set(cacheKey, task);
  return task;
}

export async function renderCartazPreviewDataUrl(
  doc: Cartaz,
  maxWidth = 360
): Promise<string | null> {
  if (doc.layout.template !== 'imported-psd') return null;
  return renderPosterPreviewDataUrl(posterFromDocument(doc), maxWidth);
}

/**
 * Miniatura inteligente para Meus Cartazes e Condutor de Impressão:
 * - Para cartazes PSD, renderiza sob demanda (IntersectionObserver + cache LRU) os textos,
 *   preço, validade, caixa fechada e Modo Destaque ATUALIZADOS do documento, evitando exibir
 *   a prévia congelada do modelo PSD original usado como base.
 * - Para cartazes clássicos (sem PSD), delega ao PosterView.
 */
export function PosterThumbnail({
  document: doc,
  poster: posterProp,
  className,
  maxWidth = 300,
  alt,
}: {
  document?: Cartaz;
  poster?: Poster;
  className?: string;
  maxWidth?: number;
  alt?: string;
}) {
  const effectivePoster = posterProp ?? (doc ? posterFromDocument(doc) : null);
  const artwork = effectivePoster?.artwork;
  const cacheKey = effectivePoster && artwork ? buildPosterThumbnailCacheKey(effectivePoster, maxWidth) : '';

  const [renderedSrc, setRenderedSrc] = useState<string | null>(() =>
    cacheKey ? thumbnailCache.get(cacheKey) ?? null : null
  );
  const [isVisible, setIsVisible] = useState<boolean>(
    () => typeof IntersectionObserver === 'undefined'
  );
  const placeholderRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!cacheKey) {
      setRenderedSrc(null);
      return;
    }
    const cached = thumbnailCache.get(cacheKey) ?? null;
    setRenderedSrc(cached);
  }, [cacheKey]);

  useEffect(() => {
    if (isVisible || !artwork || typeof IntersectionObserver === 'undefined') return;
    const node = placeholderRef.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      entries => {
        if (entries.some(entry => entry.isIntersecting)) {
          setIsVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '260px' }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [isVisible, artwork, cacheKey]);

  useEffect(() => {
    if (!effectivePoster || !artwork || !isVisible) return;
    if (thumbnailCache.has(cacheKey)) {
      const hit = thumbnailCache.get(cacheKey) ?? null;
      if (hit !== renderedSrc) setRenderedSrc(hit);
      return;
    }
    let cancelled = false;
    void renderPosterPreviewDataUrl(effectivePoster, maxWidth).then(url => {
      if (cancelled) return;
      if (url) {
        setRenderedSrc(url);
      } else {
        // Fallback seguro caso o canvas falhe
        setRenderedSrc(artwork.originalPreview || artwork.staticBackground || null);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [effectivePoster, artwork, cacheKey, isVisible, maxWidth, renderedSrc]);

  if (!effectivePoster) return null;

  if (!artwork) {
    return <PosterView poster={effectivePoster} />;
  }

  // Em SSR / Node (sem window), mantém fallback para originalPreview/staticBackground
  const displaySrc =
    renderedSrc ??
    (typeof window === 'undefined'
      ? artwork.originalPreview || artwork.staticBackground
      : null);

  if (displaySrc) {
    return (
      <img
        src={displaySrc}
        alt={alt ?? effectivePoster.name}
        className={className}
        decoding="async"
      />
    );
  }

  return (
    <div
      ref={placeholderRef}
      className={className}
      aria-label={alt ?? effectivePoster.name}
      style={{
        aspectRatio: `${artwork.canvas?.width || 148} / ${artwork.canvas?.height || 210}`,
        background: '#ffffff',
      }}
    />
  );
}
