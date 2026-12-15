import { useEffect, useMemo, useRef, useState } from 'react';
import type { Cartaz } from '../../features/cartazes/types';
import { formatCentsBr } from '../../features/cartazes/presentation';
import {
  computeDocumentVersionSignature,
  diffSaveVersionSummary,
  getPosterModelShortLabel,
  getSaveReasonLabel,
  type SaveHistoryEntry,
} from '../../features/cartazes/saveHistory';
import {
  clearProductQueueHistory,
  filterProductQueueHistory,
  getProductQueueHistory,
  removeProductQueueEntry,
  subscribeProductQueue,
} from '../../features/history/service';
import type { ProductQueueHistoryEntry } from '../../features/history/types';
import { getPosterModel } from '../../features/psd/templateService';

export interface SaveHistoryPanelProps {
  isOpen: boolean;
  onClose: () => void;
  versions: SaveHistoryEntry[];
  loading?: boolean;
  currentDocument: Cartaz;
  activePath: string | null;
  dirty: boolean;
  isSaving?: boolean;
  onRestoreVersion: (entry: SaveHistoryEntry) => Promise<void> | void;
  onDeleteVersion: (entryId: string) => Promise<void> | void;
  onClearHistory: () => Promise<void> | void;
  onSaveCurrentNow: () => Promise<void> | void;
  onOpenQueueItem?: (entry: ProductQueueHistoryEntry) => Promise<void> | void;
  onAddQueueItemToConductor?: (entry: ProductQueueHistoryEntry) => void;
  initialTab?: 'queue' | 'versions';
  /**
   * 'overlay' (padrão): backdrop em tela cheia, comportamento histórico.
   * 'embedded': sem backdrop — o painel vive dentro da gaveta lateral do
   * editor (Etapa 2 da interface). Conteúdo e ações são os mesmos.
   */
  presentation?: 'overlay' | 'embedded';
}

const QUEUE_ACTION_LABELS: Record<ProductQueueHistoryEntry['action'], string> = {
  opened: 'Aberto',
  edited: 'Editado',
  saved: 'Salvo',
};

function formatVersionTimestamp(iso: string): { primary: string; relative: string } {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return { primary: iso, relative: '' };
  }
  const now = new Date();
  const diffMs = Math.max(0, now.getTime() - date.getTime());
  const diffSec = Math.floor(diffMs / 1000);
  const diffMin = Math.floor(diffSec / 60);
  const diffHours = Math.floor(diffMin / 60);
  const sameDay =
    now.getFullYear() === date.getFullYear() &&
    now.getMonth() === date.getMonth() &&
    now.getDate() === date.getDate();

  const timeStr = date.toLocaleTimeString('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const dateStr = date.toLocaleDateString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
  });

  const primary = sameDay ? `Hoje · ${timeStr}` : `${dateStr} · ${timeStr}`;

  let relative = '';
  if (diffSec < 45) {
    relative = 'agora há pouco';
  } else if (diffMin < 60) {
    relative = `há ${diffMin} min`;
  } else if (diffHours < 24 && sameDay) {
    relative = `há ${diffHours} h`;
  } else {
    const diffDays = Math.max(1, Math.floor(diffHours / 24));
    relative = diffDays === 1 ? 'ontem' : `há ${diffDays} dias`;
  }

  return { primary, relative };
}

export function SaveHistoryPanel({
  isOpen,
  onClose,
  versions,
  loading = false,
  currentDocument,
  activePath,
  dirty,
  isSaving = false,
  onRestoreVersion,
  onDeleteVersion,
  onClearHistory,
  onSaveCurrentNow,
  onOpenQueueItem,
  onAddQueueItemToConductor,
  initialTab,
  presentation = 'overlay',
}: SaveHistoryPanelProps) {
  const defaultTab: 'queue' | 'versions' =
    initialTab ?? (onOpenQueueItem ? 'queue' : 'versions');
  const [activeTab, setActiveTab] = useState<'queue' | 'versions'>(defaultTab);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [confirmClearVersions, setConfirmClearVersions] = useState(false);
  const [confirmClearQueue, setConfirmClearQueue] = useState(false);
  const [queueQuery, setQueueQuery] = useState('');
  const [productQueue, setProductQueue] = useState<ProductQueueHistoryEntry[]>(() =>
    getProductQueueHistory()
  );
  const queueSearchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!isOpen) {
      setConfirmClearVersions(false);
      setConfirmClearQueue(false);
      return;
    }
    setProductQueue(getProductQueueHistory());
    const unsub = subscribeProductQueue(() => {
      setProductQueue(getProductQueueHistory());
    });
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (activeTab === 'queue' && queueQuery.trim()) {
          setQueueQuery('');
          queueSearchInputRef.current?.focus();
          return;
        }
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      unsub();
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [isOpen, onClose, activeTab, queueQuery]);

  const currentSignature = useMemo(
    () => computeDocumentVersionSignature(currentDocument),
    [currentDocument]
  );

  const filteredQueue = useMemo(
    () => filterProductQueueHistory(productQueue, queueQuery),
    [productQueue, queueQuery]
  );

  const currentModel = getPosterModel(currentDocument);
  const documentLabel = activePath ? activePath.split(/[\\/]/).pop() || activePath : 'Cartaz ainda não salvo';
  const normalizedActivePath = activePath ? activePath.trim().replace(/\//g, '\\').toLowerCase() : null;

  if (!isOpen) return null;

  const handleRestore = async (entry: SaveHistoryEntry) => {
    if (restoringId) return;
    setRestoringId(entry.id);
    try {
      await onRestoreVersion(entry);
    } finally {
      setRestoringId(null);
    }
  };

  const handleRemoveQueueItem = (entryId: string) => {
    removeProductQueueEntry(entryId);
    setProductQueue(getProductQueueHistory());
  };

  const handleConfirmClearQueue = () => {
    clearProductQueueHistory();
    setProductQueue([]);
    setConfirmClearQueue(false);
  };

  const drawerContent = (
      <aside
        className={`sk-save-history-drawer${
          presentation === 'embedded' ? ' sk-save-history-embedded' : ''
        }`}
      >
        <header className="sk-save-history-head">
          <div className="sk-save-history-title-wrap">
            <div className="sk-save-history-heading-row">
              <svg
                width="17"
                height="17"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                <path d="M3 3v5h5" />
                <path d="M12 7v5l4 2" />
              </svg>
              <h2 id="sk-save-history-title">Histórico de Salvamento</h2>
              <span className="sk-save-history-count sk-tabular">
                {activeTab === 'queue' ? productQueue.length : versions.length}
              </span>
            </div>
            <p className="sk-save-history-doc-name" title={activePath ?? undefined}>
              {documentLabel}
            </p>
          </div>
          <button
            type="button"
            className="sk-save-history-close"
            onClick={onClose}
            aria-label="Fechar histórico de salvamento"
            title="Fechar (Esc)"
          >
            ✕
          </button>
        </header>

        {/* Abas do Painel: Fila de Produtos + Versões deste Cartaz */}
        <div className="sk-save-history-tabs" role="tablist" aria-label="Modo do histórico">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'queue'}
            className={`sk-save-history-tab ${activeTab === 'queue' ? 'is-active' : ''}`}
            onClick={() => {
              setActiveTab('queue');
              setConfirmClearVersions(false);
            }}
          >
            <span>Fila de Produtos</span>
            <span className="sk-save-history-tab-badge sk-tabular">{productQueue.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'versions'}
            className={`sk-save-history-tab ${activeTab === 'versions' ? 'is-active' : ''}`}
            onClick={() => {
              setActiveTab('versions');
              setConfirmClearQueue(false);
            }}
          >
            <span>Versões</span>
            <span className="sk-save-history-tab-badge sk-tabular">{versions.length}</span>
          </button>
        </div>

        {/* Estado atual no editor */}
        <section className="sk-save-history-current" aria-label="Versão atual no editor">
          <div className="sk-save-history-current-top">
            <span className="sk-save-history-current-label">No editor agora</span>
            <span className={`sk-save-history-state-tag ${dirty ? 'is-dirty' : 'is-clean'}`}>
              {dirty ? 'Não salvo' : 'Sincronizado'}
            </span>
          </div>
          <div className="sk-save-history-current-body">
            <div className="sk-save-history-current-title">
              <strong>{currentDocument.product.name || 'Sem nome'}</strong>
              {currentDocument.product.complement && (
                <span> · {currentDocument.product.complement}</span>
              )}
            </div>
            <div className="sk-save-history-current-meta sk-tabular">
              <span className="sk-save-history-price-chip">
                R$ {formatCentsBr(currentDocument.product.priceCents ?? 0)}
                {currentDocument.product.unit ? ` / ${currentDocument.product.unit}` : ''}
              </span>
              <span className="sk-save-history-meta-tag">
                {getPosterModelShortLabel(currentModel)}
              </span>
              <span className="sk-save-history-meta-tag">
                {currentDocument.layout.paper}
              </span>
            </div>
          </div>
          {dirty && (
            <button
              type="button"
              className="editor-btn primary sk-save-history-save-now"
              disabled={isSaving}
              onClick={() => { void onSaveCurrentNow(); }}
            >
              {isSaving ? 'Salvando versão…' : 'Salvar versão atual agora (Ctrl+S)'}
            </button>
          )}
        </section>

        {activeTab === 'queue' ? (
          <>
            <div className="sk-save-history-search-wrap">
              <div className="sk-history-search-box">
                <svg
                  className="sk-history-search-icon"
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx="11" cy="11" r="8" />
                  <path d="m21 21-4.3-4.3" />
                </svg>
                <input
                  ref={queueSearchInputRef}
                  type="search"
                  className="editor-input sk-save-history-search-input sk-history-search-input"
                  placeholder="Pesquisar por produto ou código F7..."
                  value={queueQuery}
                  onChange={e => setQueueQuery(e.target.value)}
                  aria-label="Pesquisar na fila de produtos por nome ou código F7"
                  autoComplete="off"
                  spellCheck={false}
                />
                {queueQuery.trim() && (
                  <span className="sk-history-search-meta sk-tabular" aria-live="polite">
                    {filteredQueue.length}
                  </span>
                )}
                {queueQuery && (
                  <button
                    type="button"
                    className="sk-history-search-clear"
                    onClick={() => {
                      setQueueQuery('');
                      queueSearchInputRef.current?.focus();
                    }}
                    aria-label="Limpar pesquisa da fila de produtos"
                    title="Limpar pesquisa (Esc)"
                  >
                    ✕
                  </button>
                )}
              </div>
            </div>

            <div className="sk-save-history-body">
              {filteredQueue.length === 0 ? (
                <div className="sk-save-history-empty">
                  <p className="sk-save-history-empty-title">
                    {productQueue.length === 0
                      ? 'Nenhum produto na fila ainda'
                      : 'Nenhum produto encontrado na fila'}
                  </p>
                  <p className="sk-save-history-empty-desc">
                    {productQueue.length === 0
                      ? 'Sempre que você abrir, criar ou editar qualquer cartaz, ele entra automaticamente nesta fila para acesso rápido.'
                      : `Nenhum cartaz encontrado para "${queueQuery.trim()}".`}
                  </p>
                  {productQueue.length > 0 && queueQuery.trim() && (
                    <button
                      type="button"
                      className="editor-btn subtle sk-history-empty-reset"
                      onClick={() => {
                        setQueueQuery('');
                        queueSearchInputRef.current?.focus();
                      }}
                    >
                      Limpar pesquisa
                    </button>
                  )}
                </div>
              ) : (
                <ul className="sk-save-history-list" aria-label="Fila de produtos abertos e editados">
                  {filteredQueue.map(entry => {
                    const entryNormPath = entry.sourcePath
                      ? entry.sourcePath.trim().replace(/\//g, '\\').toLowerCase()
                      : null;
                    const isCurrentDoc = Boolean(
                      (normalizedActivePath && entryNormPath && normalizedActivePath === entryNormPath) ||
                        (!normalizedActivePath && !entryNormPath && entry.documentId === currentDocument.id)
                    );
                    const canReopen = Boolean(entry.sourcePath || entry.snapshotJson);

                    return (
                      <li
                        key={entry.id}
                        className={`sk-save-history-item ${isCurrentDoc ? 'is-current' : ''}`}
                      >
                        <div className="sk-save-history-item-head">
                          <div className="sk-save-history-item-time">
                            <strong className="sk-tabular">{entry.formattedDate}</strong>
                          </div>
                          <div className="sk-save-history-item-badges">
                            <span className={`sk-save-history-reason is-${entry.action === 'saved' ? 'manual' : entry.action === 'edited' ? 'save-as' : 'opened'}`}>
                              {QUEUE_ACTION_LABELS[entry.action]}
                            </span>
                            <button
                              type="button"
                              className="sk-save-history-remove"
                              onClick={() => handleRemoveQueueItem(entry.id)}
                              aria-label={`Remover ${entry.productName} da fila`}
                              title="Remover este produto da fila"
                            >
                              ✕
                            </button>
                          </div>
                        </div>

                        <div className="sk-save-history-item-info">
                          <div className="sk-save-history-product-name" title={entry.productName}>
                            {entry.productName}
                          </div>
                          {(entry.category || entry.complement) && (
                            <div className="sk-save-history-product-sub">
                              {[entry.category, entry.complement].filter(Boolean).join(' · ')}
                            </div>
                          )}
                          {entry.sourcePsdName && (
                            <div
                              className="sk-save-history-psd-name"
                              title={entry.sourcePath || entry.sourcePsdName}
                            >
                              PSD: {entry.sourcePsdName}
                            </div>
                          )}
                          <div className="sk-save-history-metrics sk-tabular">
                            <span className="sk-save-history-price">
                              R$ {formatCentsBr(entry.priceCents)}
                              {entry.unit ? ` / ${entry.unit}` : ''}
                            </span>
                            {entry.hasBoxPrice && typeof entry.boxPriceCents === 'number' && (
                              <span className="sk-save-history-meta-tag">
                                Cx {entry.boxQuantity || 12}: R$ {formatCentsBr(entry.boxPriceCents)}
                              </span>
                            )}
                            <span className="sk-save-history-meta-tag">
                              {getPosterModelShortLabel(entry.posterModel as any)}
                            </span>
                            <span className="sk-save-history-meta-tag">{entry.paper}</span>
                            {entry.f7 && (
                              <span className="sk-save-history-meta-tag">F7 {entry.f7}</span>
                            )}
                          </div>
                          {isCurrentDoc && (
                            <div className="sk-save-history-match-note">
                              ✓ Aberto agora no editor
                            </div>
                          )}
                        </div>

                        <div className="sk-save-history-item-actions sk-save-history-queue-actions">
                          {onOpenQueueItem && (
                            <button
                              type="button"
                              className={`editor-btn ${isCurrentDoc ? 'subtle' : 'primary'} sk-save-history-restore-btn`}
                              disabled={!canReopen || isCurrentDoc}
                              onClick={() => {
                                void onOpenQueueItem(entry);
                              }}
                            >
                              {isCurrentDoc ? 'Já está no editor' : 'Abrir no editor'}
                            </button>
                          )}
                          {onAddQueueItemToConductor && (
                            <button
                              type="button"
                              className="editor-btn subtle sk-save-history-conductor-btn"
                              disabled={!canReopen}
                              onClick={() => onAddQueueItemToConductor(entry)}
                              title="Adicionar à fila do Condutor de Impressão"
                            >
                              + Condutor
                            </button>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            <footer className="sk-save-history-foot">
              <p className="sk-save-history-foot-note">
                Todos os cartazes abertos ou editados ficam nesta fila até você limpar a lista.
              </p>
              {productQueue.length > 0 && (
                <div className="sk-save-history-clear-wrap">
                  {confirmClearQueue ? (
                    <>
                      <button
                        type="button"
                        className="editor-btn subtle"
                        onClick={() => setConfirmClearQueue(false)}
                      >
                        Cancelar
                      </button>
                      <button
                        type="button"
                        className="editor-btn sk-save-history-clear-confirm"
                        onClick={handleConfirmClearQueue}
                      >
                        Confirmar limpeza
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="editor-btn subtle sk-save-history-clear-btn"
                      onClick={() => setConfirmClearQueue(true)}
                    >
                      Limpar Fila ({productQueue.length})
                    </button>
                  )}
                </div>
              )}
            </footer>
          </>
        ) : (
          <>
            {/* Linha do tempo de versões */}
            <div className="sk-save-history-body">
              {loading ? (
                <div className="sk-save-history-empty">
                  Carregando versões salvas…
                </div>
              ) : versions.length === 0 ? (
                <div className="sk-save-history-empty">
                  <p className="sk-save-history-empty-title">Nenhuma versão registrada para este cartaz</p>
                  <p className="sk-save-history-empty-desc">
                    Cada vez que você clicar em <strong>Salvar (Ctrl+S)</strong>, usar <strong>Salvar Como</strong> ou o <strong>Auto-save</strong> gravar alterações, uma versão recuperável aparecerá aqui.
                  </p>
                </div>
              ) : (
                <ul className="sk-save-history-list" aria-label="Versões salvas deste documento">
                  {versions.map((entry, idx) => {
                    const isSameAsCurrent = entry.signature === currentSignature;
                    const diffs = isSameAsCurrent ? [] : diffSaveVersionSummary(entry, currentDocument);
                    const { primary, relative } = formatVersionTimestamp(entry.savedAt);
                    const versionNumber = versions.length - idx;
                    const isRestoring = restoringId === entry.id;

                    return (
                      <li
                        key={entry.id}
                        className={`sk-save-history-item ${isSameAsCurrent ? 'is-current' : ''}`}
                      >
                        <div className="sk-save-history-item-head">
                          <div className="sk-save-history-item-time">
                            <span className="sk-save-history-ver-num sk-tabular">v{versionNumber}</span>
                            <strong className="sk-tabular">{primary}</strong>
                            {relative && <span className="sk-save-history-rel">({relative})</span>}
                          </div>
                          <div className="sk-save-history-item-badges">
                            <span className={`sk-save-history-reason is-${entry.reason}`}>
                              {getSaveReasonLabel(entry.reason)}
                            </span>
                            <button
                              type="button"
                              className="sk-save-history-remove"
                              onClick={() => { void onDeleteVersion(entry.id); }}
                              aria-label={`Remover versão v${versionNumber} do histórico`}
                              title="Remover esta versão do histórico"
                            >
                              ✕
                            </button>
                          </div>
                        </div>

                        <div className="sk-save-history-item-content">
                          {entry.previewDataUrl ? (
                            <div className="sk-save-history-thumb" aria-hidden="true">
                              <img src={entry.previewDataUrl} alt="" />
                            </div>
                          ) : (
                            <div className={`sk-save-history-thumb is-fallback is-${entry.summary.posterModel}`} aria-hidden="true">
                              <span className="sk-save-history-thumb-model">
                                {getPosterModelShortLabel(entry.summary.posterModel)}
                              </span>
                              <strong className="sk-tabular">
                                {formatCentsBr(entry.summary.priceCents)}
                              </strong>
                            </div>
                          )}

                          <div className="sk-save-history-item-info">
                            <div className="sk-save-history-product-name" title={entry.summary.name}>
                              {entry.summary.name}
                            </div>
                            {(entry.summary.complement || entry.summary.category) && (
                              <div className="sk-save-history-product-sub">
                                {[entry.summary.category, entry.summary.complement].filter(Boolean).join(' · ')}
                              </div>
                            )}
                            <div className="sk-save-history-metrics sk-tabular">
                              <span className="sk-save-history-price">
                                R$ {formatCentsBr(entry.summary.priceCents)}
                                {entry.summary.unit ? ` / ${entry.summary.unit}` : ''}
                              </span>
                              {entry.summary.hasBoxPrice && typeof entry.summary.boxPriceCents === 'number' && (
                                <span className="sk-save-history-meta-tag">
                                  Cx: R$ {formatCentsBr(entry.summary.boxPriceCents)}
                                </span>
                              )}
                              <span className="sk-save-history-meta-tag">
                                {getPosterModelShortLabel(entry.summary.posterModel)}
                              </span>
                              <span className="sk-save-history-meta-tag">
                                {entry.summary.paper}
                              </span>
                              {entry.summary.f7 && (
                                <span className="sk-save-history-meta-tag">F7 {entry.summary.f7}</span>
                              )}
                            </div>

                            {isSameAsCurrent ? (
                              <div className="sk-save-history-match-note">
                                ✓ Igual ao estado aberto no editor
                              </div>
                            ) : (
                              diffs.length > 0 && (
                                <div className="sk-save-history-diffs" aria-label="Diferenças em relação ao editor atual">
                                  {diffs.slice(0, 4).map(diff => (
                                    <span key={diff} className="sk-save-history-diff-chip">
                                      {diff}
                                    </span>
                                  ))}
                                </div>
                              )
                            )}
                          </div>
                        </div>

                        <div className="sk-save-history-item-actions">
                          <button
                            type="button"
                            className={`editor-btn ${isSameAsCurrent ? 'subtle' : 'primary'} sk-save-history-restore-btn`}
                            disabled={isSameAsCurrent || Boolean(restoringId)}
                            onClick={() => { void handleRestore(entry); }}
                          >
                            {isRestoring
                              ? 'Restaurando…'
                              : isSameAsCurrent
                              ? 'Já está no editor'
                              : 'Restaurar esta versão'}
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            <footer className="sk-save-history-foot">
              <p className="sk-save-history-foot-note">
                Ao restaurar, o estado atual do editor é guardado automaticamente como ponto de segurança.
              </p>
              {versions.length > 0 && (
                <div className="sk-save-history-clear-wrap">
                  {confirmClearVersions ? (
                    <>
                      <button
                        type="button"
                        className="editor-btn subtle"
                        onClick={() => setConfirmClearVersions(false)}
                      >
                        Cancelar
                      </button>
                      <button
                        type="button"
                        className="editor-btn sk-save-history-clear-confirm"
                        onClick={() => {
                          setConfirmClearVersions(false);
                          void onClearHistory();
                        }}
                      >
                        Confirmar limpeza
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="editor-btn subtle sk-save-history-clear-btn"
                      onClick={() => setConfirmClearVersions(true)}
                    >
                      Limpar histórico deste cartaz
                    </button>
                  )}
                </div>
              )}
            </footer>
          </>
        )}
      </aside>
  );

  if (presentation === 'embedded') {
    return (
      <div
        className="sk-save-history-embedded-wrap"
        role="dialog"
        aria-labelledby="sk-save-history-title"
      >
        {drawerContent}
      </div>
    );
  }

  return (
    <div
      className="sk-save-history-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="sk-save-history-title"
      onMouseDown={e => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {drawerContent}
    </div>
  );
}
