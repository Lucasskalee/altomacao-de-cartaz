import { useEffect, useMemo, useRef, useState } from 'react';
import type { Library as LibraryData } from '../../features/cartazes/types';
import { getF7, indexCartazes, type IndexedCartaz } from '../../features/cartazes/f7';
import { formatCentsBr } from '../../features/cartazes/presentation';
import { PosterThumbnail } from '../library/PosterThumbnail';

function normalizeSearchText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function extractRelativeFolderLabel(fullPath: string, root?: string | null): string {
  const normPath = fullPath.replace(/\//g, '\\');
  const normRoot = (root || '').replace(/\//g, '\\').replace(/\\+$/, '');
  let rel = normPath;
  if (normRoot && normPath.toLowerCase().startsWith((normRoot + '\\').toLowerCase())) {
    rel = normPath.slice(normRoot.length + 1);
  }
  const lastSep = rel.lastIndexOf('\\');
  if (lastSep <= 0) return 'Principal';
  return rel.slice(0, lastSep);
}

export type QuickSearchResult = {
  items: IndexedCartaz[];
  totalMatches: number;
};

/**
 * Busca rápida instantânea na biblioteca local por código F7, nome, complemento,
 * categoria, gramagem/unidade ou nome do arquivo, com ordenação por relevância.
 */
export function searchLibraryCartazes(
  indexed: IndexedCartaz[],
  query: string,
  limit = 12
): QuickSearchResult {
  const rawTrimmed = query.trim();
  if (!rawTrimmed) {
    return {
      items: indexed.slice(0, limit),
      totalMatches: indexed.length,
    };
  }

  const normalizedQuery = normalizeSearchText(rawTrimmed);
  const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) {
    return {
      items: indexed.slice(0, limit),
      totalMatches: indexed.length,
    };
  }

  const scored: Array<{ item: IndexedCartaz; score: number }> = [];

  for (const item of indexed) {
    const product = item.document.product;
    const f7 = getF7(product.productCode) ?? '';
    const normName = normalizeSearchText(product.name || '');
    const normComp = normalizeSearchText(product.complement || '');
    const normCat = normalizeSearchText(product.category || '');
    const normUnit = normalizeSearchText(product.unit || '');
    const normFile = normalizeSearchText(item.fileName || '');

    const haystack = `${f7} ${normName} ${normComp} ${normCat} ${normUnit} ${normFile}`;

    let allMatch = true;
    for (const token of tokens) {
      if (!haystack.includes(token)) {
        allMatch = false;
        break;
      }
    }
    if (!allMatch) continue;

    let score = 50;
    if (f7 && f7 === rawTrimmed) {
      score = 0;
    } else if (f7 && f7.startsWith(rawTrimmed)) {
      score = 10;
    } else if (normName === normalizedQuery) {
      score = 15;
    } else if (normName.startsWith(normalizedQuery)) {
      score = 20;
    } else if (normName.includes(normalizedQuery)) {
      score = 30;
    } else if (`${normName} ${normComp}`.includes(normalizedQuery)) {
      score = 35;
    }

    scored.push({ item, score });
  }

  scored.sort(
    (a, b) =>
      a.score - b.score ||
      (a.item.document.product.name || '').localeCompare(
        b.item.document.product.name || '',
        'pt-BR',
        { sensitivity: 'base' }
      )
  );

  return {
    items: scored.slice(0, limit).map(s => s.item),
    totalMatches: scored.length,
  };
}

export function EditorQuickSearch({
  libraryData,
  activePath,
  onOpenCartaz,
  onEnsureLibrary,
  inputRef: externalInputRef,
}: {
  libraryData: LibraryData | null;
  activePath: string | null;
  onOpenCartaz: (path: string) => void | Promise<void>;
  onEnsureLibrary?: () => void | Promise<void>;
  inputRef?: React.RefObject<HTMLInputElement | null>;
}) {
  const [query, setQuery] = useState('');
  const [isOpen, setIsOpen] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const [loadingLibrary, setLoadingLibrary] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const internalInputRef = useRef<HTMLInputElement | null>(null);
  const inputRef = externalInputRef ?? internalInputRef;

  const indexed = useMemo(
    () => (libraryData?.entries ? indexCartazes(libraryData.entries) : []),
    [libraryData?.entries]
  );

  const { items: results, totalMatches } = useMemo(
    () => searchLibraryCartazes(indexed, query, query.trim() ? 12 : 8),
    [indexed, query]
  );

  useEffect(() => {
    setHighlightedIndex(0);
  }, [query, results.length]);

  useEffect(() => {
    if (!isOpen) return;
    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isOpen]);

  const handleFocus = () => {
    setIsOpen(true);
    if (!libraryData && onEnsureLibrary && !loadingLibrary) {
      setLoadingLibrary(true);
      Promise.resolve(onEnsureLibrary()).finally(() => {
        setLoadingLibrary(false);
      });
    }
  };

  const handleSelectItem = (item: IndexedCartaz) => {
    setIsOpen(false);
    setQuery('');
    inputRef.current?.blur();
    void onOpenCartaz(item.path);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (query) {
        setQuery('');
      } else {
        setIsOpen(false);
        inputRef.current?.blur();
      }
      return;
    }

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!isOpen) {
        setIsOpen(true);
        return;
      }
      if (results.length > 0) {
        setHighlightedIndex(prev => (prev + 1) % results.length);
      }
      return;
    }

    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (results.length > 0) {
        setHighlightedIndex(prev => (prev - 1 + results.length) % results.length);
      }
      return;
    }

    if (event.key === 'Enter') {
      if (isOpen && results.length > 0) {
        event.preventDefault();
        const target = results[highlightedIndex] ?? results[0];
        if (target) handleSelectItem(target);
      }
    }
  };

  const normalizedActive = activePath ? activePath.replace(/\//g, '\\').toLowerCase() : '';

  return (
    <div className="sk-editor-quick-search" ref={containerRef}>
      <div className={`sk-quick-search-box ${isOpen ? 'is-focused' : ''}`}>
        <svg
          className="sk-quick-search-icon"
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="11" cy="11" r="8" />
          <line x1="21" y1="21" x2="16.65" y2="16.65" />
        </svg>
        <input
          ref={inputRef}
          type="text"
          className="sk-quick-search-input"
          value={query}
          onChange={e => {
            setQuery(e.target.value);
            if (!isOpen) setIsOpen(true);
          }}
          onFocus={handleFocus}
          onKeyDown={handleKeyDown}
          placeholder="Buscar cartaz na biblioteca (nome ou F7)…"
          aria-label="Busca rápida de produtos na biblioteca"
          aria-expanded={isOpen}
          aria-autocomplete="list"
          role="combobox"
          autoComplete="off"
          spellCheck={false}
        />
        {query ? (
          <button
            type="button"
            className="sk-quick-search-clear"
            onClick={() => {
              setQuery('');
              inputRef.current?.focus();
            }}
            aria-label="Limpar busca rápida"
            title="Limpar busca (Esc)"
          >
            ✕
          </button>
        ) : (
          <kbd className="sk-quick-search-kbd" aria-hidden="true">Ctrl+K</kbd>
        )}
      </div>

      {isOpen && (
        <div className="sk-quick-search-dropdown" role="listbox" aria-label="Resultados da busca na biblioteca">
          <div className="sk-quick-search-dropdown-head">
            <span>
              {query.trim()
                ? totalMatches === 0
                  ? 'Nenhum resultado'
                  : `${totalMatches} cartaz${totalMatches === 1 ? '' : 'es'} encontrado${totalMatches === 1 ? '' : 's'}`
                : `Biblioteca local · ${indexed.length} cartaz${indexed.length === 1 ? '' : 'es'}`}
            </span>
            <span className="sk-quick-search-hint">↑↓ navegar · Enter abrir</span>
          </div>

          {loadingLibrary && indexed.length === 0 ? (
            <div className="sk-quick-search-empty">Carregando cartazes da biblioteca…</div>
          ) : results.length === 0 ? (
            <div className="sk-quick-search-empty">
              {query.trim()
                ? `Nenhum cartaz encontrado para "${query.trim()}".`
                : 'Nenhum cartaz salvo na biblioteca ainda.'}
            </div>
          ) : (
            <div className="sk-quick-search-list">
              {results.map((item, idx) => {
                const product = item.document.product;
                const f7 = getF7(product.productCode);
                const folderLabel = extractRelativeFolderLabel(item.path, libraryData?.root);
                const isCurrent =
                  normalizedActive.length > 0 &&
                  item.path.replace(/\//g, '\\').toLowerCase() === normalizedActive;
                const isHighlighted = idx === highlightedIndex;

                return (
                  <button
                    key={item.path}
                    type="button"
                    role="option"
                    aria-selected={isHighlighted}
                    className={`sk-quick-search-item ${isHighlighted ? 'is-highlighted' : ''} ${isCurrent ? 'is-current' : ''}`}
                    onMouseEnter={() => setHighlightedIndex(idx)}
                    onMouseDown={e => {
                      e.preventDefault();
                      handleSelectItem(item);
                    }}
                  >
                    <div className="sk-quick-search-thumb">
                      <PosterThumbnail document={item.document} maxWidth={72} className="sk-quick-search-thumb-img" />
                    </div>
                    <div className="sk-quick-search-info">
                      <div className="sk-quick-search-title-row">
                        <span className="sk-quick-search-name">{product.name || item.fileName}</span>
                        {product.complement && (
                          <span className="sk-quick-search-comp">{product.complement}</span>
                        )}
                      </div>
                      <div className="sk-quick-search-meta-row">
                        {f7 && <span className="sk-quick-search-f7">F7: {f7}</span>}
                        <span className="sk-quick-search-folder">{folderLabel}</span>
                        {isCurrent && <span className="sk-quick-search-open-badge">Aberto</span>}
                      </div>
                    </div>
                    <div className="sk-quick-search-price sk-tabular">
                      <strong>R$ {formatCentsBr(product.priceCents)}</strong>
                      <span>{product.unit || 'UN'}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {totalMatches > results.length && (
            <div className="sk-quick-search-footer">
              Mostrando {results.length} de {totalMatches} cartazes — refine por nome ou código F7
            </div>
          )}
        </div>
      )}
    </div>
  );
}
