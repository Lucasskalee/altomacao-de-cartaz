import { useCallback, useEffect, useRef, useState } from 'react';

export type HomeActionId =
  | 'editor'
  | 'library'
  | 'incluir-arte'
  | 'importar-psd'
  | 'offers'
  | 'conductor'
  | 'import';

interface HomeDashboardProps {
  appVersion: string;
  showShortcutsOnTiles: boolean;
  showPriceImportShortcut: boolean;
  conductorCount: number;
  onSelectAction: (action: HomeActionId) => void;
}

interface HomeCardSpec {
  id: Exclude<HomeActionId, 'import'>;
  label: string;
  description: string;
  shortcut?: 'F1' | 'F2' | 'F4' | 'F6';
  tooltip: string;
  accent: 'blue' | 'violet' | 'green' | 'cyan' | 'orange' | 'magenta';
  inReview?: boolean;
}

const HOME_CARDS: HomeCardSpec[] = [
  {
    id: 'editor',
    label: 'Editor',
    description: 'Cria e ajusta cartazes de oferta com prévia imediata.',
    shortcut: 'F1',
    tooltip: 'Cria e ajusta cartazes de oferta com prévia imediata para impressão.',
    accent: 'blue',
  },
  {
    id: 'library',
    label: 'Biblioteca',
    description: 'Organiza e busca cartazes salvos por setor ou código F7.',
    shortcut: 'F2',
    tooltip: 'Abre, organiza e pesquisa os cartazes salvos por setor ou código F7.',
    accent: 'violet',
  },
  {
    id: 'incluir-arte',
    label: 'Incluir Arte',
    description: 'Cria uma nova arte de cartaz a partir de uma referência.',
    tooltip: 'Identifica o produto no catálogo DBF e escolhe a arte de referência para criar uma nova arte nativa.',
    accent: 'green',
  },
  {
    id: 'importar-psd',
    label: 'Importar PSD',
    description: 'Importa artes Photoshop (.psd) editáveis para a Biblioteca.',
    tooltip: 'Importa um arquivo PSD do Photoshop com camadas editáveis para a Biblioteca.',
    accent: 'cyan',
  },
  {
    id: 'offers',
    label: 'Ofertas',
    description: 'Organiza campanhas por data e vincula planilhas aos cartazes.',
    shortcut: 'F4',
    tooltip: 'Organiza campanhas por data e vincula planilhas de ofertas aos cartazes.',
    accent: 'orange',
  },
  {
    id: 'conductor',
    label: 'Condutor',
    description: 'Monta a fila de impressão em lote para saída na gôndola.',
    shortcut: 'F6',
    tooltip: 'Monta a fila de impressão em lote e envia os cartazes prontos para a impressora.',
    accent: 'magenta',
  },
];

const TOOLTIP_DELAY_MS = 3000;

function CardIcon({ id }: { id: HomeCardSpec['id'] }) {
  switch (id) {
    case 'editor':
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" width="20" height="20" aria-hidden="true">
          <path d="M12 20h9" />
          <path d="M16.5 3.5a2.121 2.121 0 113 3L7 19l-4 1 1-4L16.5 3.5z" />
        </svg>
      );
    case 'library':
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" width="20" height="20" aria-hidden="true">
          <path d="M22 19a2 2 0 01-2 2H4a2 2 0 01-2-2V5a2 2 0 012-2h5l2 3h9a2 2 0 012 2z" />
        </svg>
      );
    case 'incluir-arte':
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" width="20" height="20" aria-hidden="true">
          <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" />
          <polyline points="14 2 14 8 20 8" />
          <line x1="12" y1="18" x2="12" y2="12" />
          <line x1="9" y1="15" x2="15" y2="15" />
        </svg>
      );
    case 'importar-psd':
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" width="20" height="20" aria-hidden="true">
          <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" />
          <polyline points="14 2 14 8 20 8" />
          <polyline points="12 18 12 12" />
          <polyline points="9 15 12 12 15 15" />
        </svg>
      );
    case 'offers':
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" width="20" height="20" aria-hidden="true">
          <path d="M20.59 13.41l-7.17 7.17a2 2 0 01-2.83 0L2 12V2h10l8.59 8.59a2 2 0 010 2.82z" />
          <line x1="7" y1="7" x2="7.01" y2="7" />
        </svg>
      );
    case 'conductor':
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" width="20" height="20" aria-hidden="true">
          <polyline points="6 9 6 2 18 2 18 9" />
          <path d="M6 18H4a2 2 0 01-2-2v-5a2 2 0 012-2h16a2 2 0 012 2v5a2 2 0 01-2 2h-2" />
          <rect x="6" y="14" width="12" height="8" />
        </svg>
      );
  }
}

export function HomeDashboard({
  appVersion,
  showShortcutsOnTiles,
  showPriceImportShortcut,
  conductorCount,
  onSelectAction,
}: HomeDashboardProps) {
  const [visibleTooltipId, setVisibleTooltipId] = useState<string | null>(null);
  const timerRef = useRef<number | null>(null);
  const hoveredIdRef = useRef<string | null>(null);
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);

  const clearTooltip = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    hoveredIdRef.current = null;
    lastPointerRef.current = null;
    setVisibleTooltipId(null);
  }, []);

  const scheduleTooltip = useCallback((id: string) => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    hoveredIdRef.current = id;
    setVisibleTooltipId(null);
    timerRef.current = window.setTimeout(() => {
      if (hoveredIdRef.current === id) {
        setVisibleTooltipId(id);
      }
      timerRef.current = null;
    }, TOOLTIP_DELAY_MS);
  }, []);

  const handleMouseEnter = (id: string, x: number, y: number) => {
    lastPointerRef.current = { x, y };
    scheduleTooltip(id);
  };

  const handleMouseMove = (id: string, x: number, y: number) => {
    if (visibleTooltipId === id) return;
    const prev = lastPointerRef.current;
    if (!prev || Math.hypot(x - prev.x, y - prev.y) >= 3) {
      lastPointerRef.current = { x, y };
      scheduleTooltip(id);
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        clearTooltip();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, [clearTooltip]);

  return (
    <div className="sk-home-shell">
      <div className="sk-home-main">
        <section className="sk-home-container" aria-label="Painel principal de módulos">
          <div className="sk-home-grid">
            {HOME_CARDS.map((card, idx) => {
              const isTopRow = idx < 3;
              const tooltipVisible = visibleTooltipId === card.id;
              return (
                <div key={card.id} className="sk-home-tile-wrap">
                  <button
                    type="button"
                    className="sk-home-card"
                    data-accent={card.accent}
                    onClick={() => {
                      clearTooltip();
                      onSelectAction(card.id);
                    }}
                    onMouseEnter={e => handleMouseEnter(card.id, e.clientX, e.clientY)}
                    onMouseMove={e => handleMouseMove(card.id, e.clientX, e.clientY)}
                    onMouseLeave={clearTooltip}
                    aria-describedby={tooltipVisible ? `sk-home-tip-${card.id}` : undefined}
                  >
                    <div className="sk-home-card-top">
                      <div className="sk-home-icon-box">
                        <CardIcon id={card.id} />
                      </div>

                      {showShortcutsOnTiles && card.shortcut && (
                        <span className="sk-home-kbd">{card.shortcut}</span>
                      )}

                      {card.inReview && (
                        <span className="sk-home-review-tag">Em revisão</span>
                      )}
                    </div>

                    <div>
                      <div className="sk-home-card-title">
                        {card.label}
                        {card.id === 'conductor' && conductorCount > 0 ? ` (${conductorCount})` : ''}
                      </div>
                      <p className="sk-home-card-desc">{card.description}</p>
                    </div>
                  </button>

                  {tooltipVisible && (
                    <div
                      id={`sk-home-tip-${card.id}`}
                      role="tooltip"
                      className={`sk-home-tooltip ${isTopRow ? 'top' : 'bottom'}`}
                    >
                      {card.tooltip}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {showPriceImportShortcut && (
            <div className="sk-home-f3-wrap">
              <button
                type="button"
                className="sk-home-f3-bar"
                onClick={() => {
                  clearTooltip();
                  onSelectAction('import');
                }}
                onMouseEnter={e => handleMouseEnter('import', e.clientX, e.clientY)}
                onMouseMove={e => handleMouseMove('import', e.clientX, e.clientY)}
                onMouseLeave={clearTooltip}
                aria-describedby={
                  visibleTooltipId === 'import' ? 'sk-home-tip-import' : undefined
                }
              >
                <div className="sk-home-f3-left">
                  <div className="sk-home-f3-icon" aria-hidden="true">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" width="16" height="16">
                      <rect x="3" y="3" width="18" height="18" rx="2" />
                      <line x1="3" y1="9" x2="21" y2="9" />
                      <line x1="3" y1="15" x2="21" y2="15" />
                      <line x1="9" y1="9" x2="9" y2="21" />
                    </svg>
                  </div>
                  <div className="sk-home-f3-copy">
                    <span className="sk-home-f3-title">Importação de Preços</span>
                    <span className="sk-home-f3-sep" aria-hidden="true">·</span>
                    <span className="sk-home-f3-sub">
                      Atualização por tabela ou DBF (não importa arquivos PSD)
                    </span>
                  </div>
                </div>

                <div className="sk-home-f3-right">
                  <span className="sk-home-kbd">F3</span>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" width="14" height="14" aria-hidden="true">
                    <line x1="5" y1="12" x2="19" y2="12" />
                    <polyline points="12 5 19 12 12 19" />
                  </svg>
                </div>
              </button>

              {visibleTooltipId === 'import' && (
                <div
                  id="sk-home-tip-import"
                  role="tooltip"
                  className="sk-home-tooltip bottom"
                >
                  Atualiza preços dos cartazes existentes a partir da tabela ou DBF da loja. Não importa arquivos PSD.
                </div>
              )}
            </div>
          )}
        </section>
      </div>

      <footer className="sk-home-footer">
        <span>Operação local</span>
        <span className="sk-home-kbd">Skalee Cartaz · v{appVersion}</span>
      </footer>
    </div>
  );
}
