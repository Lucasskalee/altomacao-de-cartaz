import { useEffect, useMemo, useState } from 'react';
import type { Cartaz } from '../../features/cartazes/types';
import { formatCentsBr } from '../../features/cartazes/presentation';
import {
  computeDocumentVersionSignature,
  diffSaveVersionSummary,
  getPosterModelShortLabel,
  getSaveReasonLabel,
  type SaveHistoryEntry,
} from '../../features/cartazes/saveHistory';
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
}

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
}: SaveHistoryPanelProps) {
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  useEffect(() => {
    if (!isOpen) {
      setConfirmClear(false);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isOpen, onClose]);

  const currentSignature = useMemo(
    () => computeDocumentVersionSignature(currentDocument),
    [currentDocument]
  );

  const currentModel = getPosterModel(currentDocument);
  const documentLabel = activePath ? activePath.split(/[\\/]/).pop() || activePath : 'Cartaz ainda não salvo';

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
      <aside className="sk-save-history-drawer">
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
              <span className="sk-save-history-count sk-tabular">{versions.length}</span>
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
              {confirmClear ? (
                <>
                  <button
                    type="button"
                    className="editor-btn subtle"
                    onClick={() => setConfirmClear(false)}
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    className="editor-btn sk-save-history-clear-confirm"
                    onClick={() => {
                      setConfirmClear(false);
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
                  onClick={() => setConfirmClear(true)}
                >
                  Limpar histórico deste cartaz
                </button>
              )}
            </div>
          )}
        </footer>
      </aside>
    </div>
  );
}
