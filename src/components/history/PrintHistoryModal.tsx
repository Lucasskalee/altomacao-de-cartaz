import { useEffect, useMemo, useState } from 'react';
import {
  clearPrintHistory,
  clearProductQueueHistory,
  filterPrintHistory,
  filterProductQueueHistory,
  getPrintHistory,
  getProductQueueHistory,
  removeProductQueueEntry,
  updatePrintHistoryStatus,
} from '../../features/history/service';
import {
  HistoryPeriodFilter,
  PrintHistoryEntry,
  ProductQueueHistoryEntry,
} from '../../features/history/types';
import { formatCentsBr } from '../../features/cartazes/presentation';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  onOpenQueueItem?: (entry: ProductQueueHistoryEntry) => void | Promise<void>;
  onAddQueueItemToConductor?: (entry: ProductQueueHistoryEntry) => void;
}

type HistoryTab = 'products' | 'prints';

const ACTION_BADGE_LABELS: Record<ProductQueueHistoryEntry['action'], string> = {
  opened: 'Aberto',
  edited: 'Editado',
  saved: 'Salvo',
};

const MODEL_LABELS: Record<string, string> = {
  oferta: 'Oferta',
  caixa: 'Caixa / Fardo',
  vencimento: 'Vencimento',
  destaque: 'Destaque',
};

export function PrintHistoryModal({
  isOpen,
  onClose,
  onOpenQueueItem,
  onAddQueueItemToConductor,
}: Props) {
  const [activeTab, setActiveTab] = useState<HistoryTab>('products');
  const [productQueue, setProductQueue] = useState<ProductQueueHistoryEntry[]>(() =>
    getProductQueueHistory()
  );
  const [productQuery, setProductQuery] = useState('');
  const [confirmClearProducts, setConfirmClearProducts] = useState(false);

  const [history, setHistory] = useState<PrintHistoryEntry[]>(() => getPrintHistory());
  const [period, setPeriod] = useState<HistoryPeriodFilter>('all');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [format, setFormat] = useState('all');
  const [query, setQuery] = useState('');
  const [confirmClearPrints, setConfirmClearPrints] = useState(false);

  const refreshAll = () => {
    setProductQueue(getProductQueueHistory());
    setHistory(getPrintHistory());
  };

  useEffect(() => {
    if (!isOpen) return;
    refreshAll();
    setConfirmClearProducts(false);
    setConfirmClearPrints(false);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  const filteredProducts = useMemo(
    () => filterProductQueueHistory(productQueue, productQuery),
    [productQueue, productQuery]
  );

  const filteredPrints = useMemo(() => {
    return filterPrintHistory(history, {
      period,
      startDate,
      endDate,
      format,
      query,
    });
  }, [history, period, startDate, endDate, format, query]);

  if (!isOpen) return null;

  const handleConfirmClearProducts = () => {
    clearProductQueueHistory();
    setProductQueue([]);
    setConfirmClearProducts(false);
  };

  const handleRemoveProductItem = (id: string) => {
    removeProductQueueEntry(id);
    setProductQueue(getProductQueueHistory());
  };

  const handleConfirmClearPrints = () => {
    clearPrintHistory();
    setHistory([]);
    setConfirmClearPrints(false);
  };

  return (
    <div
      className="modal-backdrop sk-history-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="history-modal-title"
      onClick={e => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal sk-history-modal">
        <div className="sk-history-header">
          <div>
            <h2 id="history-modal-title" className="sk-history-title">
              Histórico e Fila de Produtos
            </h2>
            <p className="sk-history-subtitle">
              Acompanhe os cartazes abertos ou editados recentemente e o registro local de impressões.
            </p>
          </div>
          <button
            type="button"
            className="editor-queue-remove sk-history-close-btn"
            onClick={onClose}
            aria-label="Fechar modal de histórico"
          >
            ✕
          </button>
        </div>

        {/* Abas do Histórico */}
        <div className="sk-history-tabs" role="tablist" aria-label="Seções do histórico">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'products'}
            className={`sk-history-tab ${activeTab === 'products' ? 'is-active' : ''}`}
            onClick={() => {
              setActiveTab('products');
              setConfirmClearPrints(false);
            }}
          >
            <span>Fila de Produtos</span>
            <span className="sk-history-tab-count">{productQueue.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'prints'}
            className={`sk-history-tab ${activeTab === 'prints' ? 'is-active' : ''}`}
            onClick={() => {
              setActiveTab('prints');
              setConfirmClearProducts(false);
            }}
          >
            <span>Impressões</span>
            <span className="sk-history-tab-count">{history.length}</span>
          </button>
        </div>

        {activeTab === 'products' ? (
          <>
            <div className="sk-history-filters sk-history-filters-single">
              <div>
                <label htmlFor="history-product-search" className="sk-history-filter-label">
                  Buscar na fila (produto, F7 ou arquivo PSD):
                </label>
                <input
                  id="history-product-search"
                  type="search"
                  placeholder="Ex: Cerveja, 48113 ou CERVEJA ANTARTICA.psd..."
                  value={productQuery}
                  onChange={e => setProductQuery(e.target.value)}
                  className="editor-input sk-history-input"
                />
              </div>
            </div>

            <div className="sk-history-table-wrap">
              {filteredProducts.length === 0 ? (
                <div className="sk-history-empty">
                  {productQueue.length === 0
                    ? 'Nenhum produto na fila ainda. Abra ou edite qualquer cartaz para registrá-lo automaticamente aqui.'
                    : 'Nenhum produto encontrado na fila para o filtro digitado.'}
                </div>
              ) : (
                <table className="conductor-table sk-history-table">
                  <thead>
                    <tr>
                      <th style={{ width: 138 }}>Data / Horário</th>
                      <th>Produto / PSD</th>
                      <th style={{ width: 118 }}>Preço</th>
                      <th style={{ width: 86 }}>F7</th>
                      <th style={{ width: 105 }}>Formato</th>
                      <th style={{ width: 184, textAlign: 'right' }}>Ações</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredProducts.map(entry => {
                      const canReopen = Boolean(entry.sourcePath || entry.snapshotJson);
                      return (
                        <tr key={entry.id}>
                          <td className="sk-history-date-cell">
                            <div>{entry.formattedDate}</div>
                            <span className={`sk-history-action-tag is-${entry.action}`}>
                              {ACTION_BADGE_LABELS[entry.action]}
                            </span>
                          </td>
                          <td>
                            <div className="conductor-product-name">{entry.productName}</div>
                            {entry.complement && (
                              <div className="conductor-product-detail">{entry.complement}</div>
                            )}
                            {entry.sourcePsdName && (
                              <div
                                className="sk-history-source-name"
                                title={entry.sourcePath || entry.sourcePsdName}
                              >
                                PSD: {entry.sourcePsdName}
                              </div>
                            )}
                          </td>
                          <td>
                            <div className="conductor-price">R$ {formatCentsBr(entry.priceCents)}</div>
                            {entry.hasBoxPrice && typeof entry.boxPriceCents === 'number' && (
                              <div className="sk-history-box-price">
                                Cx {entry.boxQuantity || 12}: R$ {formatCentsBr(entry.boxPriceCents)}
                              </div>
                            )}
                          </td>
                          <td>
                            {entry.f7 ? (
                              <span className="conductor-badge psd">{entry.f7}</span>
                            ) : (
                              <span className="sk-history-muted">—</span>
                            )}
                          </td>
                          <td>
                            <span className="conductor-badge category">
                              {entry.paper}
                            </span>
                            {entry.posterModel && (
                              <div className="sk-history-model-label">
                                {MODEL_LABELS[entry.posterModel] || entry.posterModel}
                              </div>
                            )}
                          </td>
                          <td className="sk-history-actions-cell">
                            <div className="sk-history-row-actions">
                              {onOpenQueueItem && (
                                <button
                                  type="button"
                                  className="editor-btn subtle sk-history-mini-btn"
                                  disabled={!canReopen}
                                  onClick={() => {
                                    void onOpenQueueItem(entry);
                                  }}
                                  title="Abrir este cartaz no editor"
                                >
                                  Abrir
                                </button>
                              )}
                              {onAddQueueItemToConductor && (
                                <button
                                  type="button"
                                  className="editor-btn subtle sk-history-mini-btn"
                                  disabled={!canReopen}
                                  onClick={() => onAddQueueItemToConductor(entry)}
                                  title="Enviar este cartaz para a fila do Condutor de Impressão"
                                >
                                  + Condutor
                                </button>
                              )}
                              <button
                                type="button"
                                className="conductor-action-btn danger"
                                onClick={() => handleRemoveProductItem(entry.id)}
                                title="Remover este item da fila"
                                aria-label={`Remover ${entry.productName} da fila`}
                              >
                                ✕
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>

            <div className="sk-history-footer">
              <div className="sk-history-count">
                Mostrando <strong>{filteredProducts.length}</strong> de{' '}
                <strong>{productQueue.length}</strong> produtos na fila
              </div>
              <div className="sk-history-footer-actions">
                {productQueue.length > 0 &&
                  (confirmClearProducts ? (
                    <div className="sk-history-confirm-inline" role="alert">
                      <span>Limpar toda a fila de produtos?</span>
                      <button
                        type="button"
                        className="editor-btn sk-history-danger-confirm"
                        onClick={handleConfirmClearProducts}
                      >
                        Confirmar limpeza
                      </button>
                      <button
                        type="button"
                        className="editor-btn subtle"
                        onClick={() => setConfirmClearProducts(false)}
                      >
                        Cancelar
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="editor-btn subtle sk-history-clear-btn"
                      onClick={() => setConfirmClearProducts(true)}
                    >
                      Limpar Fila
                    </button>
                  ))}
                <button type="button" className="editor-btn primary" onClick={onClose}>
                  Fechar
                </button>
              </div>
            </div>
          </>
        ) : (
          <>
            {/* Resumo de Status Real */}
            <div className="sk-history-summary">
              <div className="sk-history-summary-card is-confirmed">
                <span>✓ Confirmadas Fisicamente:</span>{' '}
                <strong>{filteredPrints.filter(e => e.status === 'confirmed').length}</strong>
              </div>
              <div className="sk-history-summary-card is-sent">
                <span>↗ Encaminhadas para Impressão:</span>{' '}
                <strong>{filteredPrints.filter(e => e.status === 'sent').length}</strong>
              </div>
              <div className="sk-history-summary-card is-requested">
                <span>⏳ Solicitadas:</span>{' '}
                <strong>{filteredPrints.filter(e => e.status === 'requested').length}</strong>
              </div>
            </div>

            {/* Barra de Filtros do Histórico de Impressão */}
            <div className="sk-history-filters">
              <div>
                <label htmlFor="history-print-search" className="sk-history-filter-label">
                  Buscar produto / F7:
                </label>
                <input
                  id="history-print-search"
                  type="search"
                  placeholder="Ex: Arroz ou 001245..."
                  value={query}
                  onChange={e => setQuery(e.target.value)}
                  className="editor-input sk-history-input"
                />
              </div>

              <div>
                <label htmlFor="history-print-period" className="sk-history-filter-label">
                  Período:
                </label>
                <select
                  id="history-print-period"
                  value={period}
                  onChange={e => setPeriod(e.target.value as HistoryPeriodFilter)}
                  className="editor-select sk-history-input"
                >
                  <option value="all">Todo o período</option>
                  <option value="today">Hoje</option>
                  <option value="7days">Últimos 7 dias</option>
                  <option value="30days">Últimos 30 dias</option>
                  <option value="custom">Personalizado (datas)</option>
                </select>
              </div>

              {period === 'custom' && (
                <>
                  <div>
                    <label htmlFor="history-print-start" className="sk-history-filter-label">
                      De:
                    </label>
                    <input
                      id="history-print-start"
                      type="date"
                      value={startDate}
                      onChange={e => setStartDate(e.target.value)}
                      className="editor-input sk-history-input"
                    />
                  </div>
                  <div>
                    <label htmlFor="history-print-end" className="sk-history-filter-label">
                      Até:
                    </label>
                    <input
                      id="history-print-end"
                      type="date"
                      value={endDate}
                      onChange={e => setEndDate(e.target.value)}
                      className="editor-input sk-history-input"
                    />
                  </div>
                </>
              )}

              <div>
                <label htmlFor="history-print-format" className="sk-history-filter-label">
                  Formato:
                </label>
                <select
                  id="history-print-format"
                  value={format}
                  onChange={e => setFormat(e.target.value)}
                  className="editor-select sk-history-input"
                >
                  <option value="all">Todos os formatos</option>
                  <option value="A6">A6 (105 × 148 mm)</option>
                  <option value="A5">A5 (148 × 210 mm)</option>
                  <option value="A4">A4 (210 × 297 mm)</option>
                  <option value="A3">A3 (297 × 420 mm)</option>
                  <option value="expositor-a3-2x2">Expositor A3 2×2 (594 × 840 mm)</option>
                  <option value="custom">Personalizado</option>
                </select>
              </div>
            </div>

            {/* Tabela de Impressões */}
            <div className="sk-history-table-wrap">
              {filteredPrints.length === 0 ? (
                <div className="sk-history-empty">
                  Nenhum registro de impressão encontrado para os filtros selecionados.
                </div>
              ) : (
                <table className="conductor-table sk-history-table">
                  <thead>
                    <tr>
                      <th style={{ width: 140 }}>Data / Horário</th>
                      <th>Produto</th>
                      <th style={{ width: 90 }}>Código F7</th>
                      <th style={{ width: 110 }}>Formato</th>
                      <th style={{ width: 70, textAlign: 'center' }}>Cópias</th>
                      <th style={{ width: 110, textAlign: 'center' }}>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredPrints.map(entry => (
                      <tr key={entry.id}>
                        <td className="sk-history-date-cell">{entry.formattedDate}</td>
                        <td>
                          <div className="conductor-product-name">{entry.productName}</div>
                          {entry.sourcePath && (
                            <div className="sk-history-source-name" title={entry.sourcePath}>
                              {entry.sourcePath}
                            </div>
                          )}
                        </td>
                        <td>
                          {entry.f7 ? (
                            <span className="conductor-badge psd">{entry.f7}</span>
                          ) : (
                            <span className="sk-history-muted">—</span>
                          )}
                        </td>
                        <td>
                          <span className="conductor-badge category">
                            {entry.formatLabel || entry.paper}
                          </span>
                        </td>
                        <td style={{ textAlign: 'center', fontWeight: 700 }}>{entry.copies}</td>
                        <td style={{ textAlign: 'center' }}>
                          {entry.status === 'confirmed' ? (
                            <span
                              className="conductor-badge skcartaz"
                              title="Impressão confirmada fisicamente pelo operador"
                            >
                              ✓ Confirmada
                            </span>
                          ) : (
                            <div>
                              {entry.status === 'sent' ? (
                                <span
                                  className="conductor-badge psd"
                                  title="Operação encaminhada ao mecanismo de impressão pelo diálogo do sistema"
                                >
                                  ↗ Enviada
                                </span>
                              ) : (
                                <span
                                  className="conductor-badge network"
                                  title="Solicitada e aguardando processamento"
                                >
                                  ⏳ Solicitada
                                </span>
                              )}
                              <button
                                type="button"
                                className="editor-btn subtle sk-history-confirm-print-btn"
                                onClick={() => {
                                  updatePrintHistoryStatus([entry.id], 'confirmed');
                                  setHistory(getPrintHistory());
                                }}
                                title="Confirmar manualmente a saída física desta impressão"
                              >
                                ✓ Confirmar
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            <div className="sk-history-footer">
              <div className="sk-history-count">
                Mostrando <strong>{filteredPrints.length}</strong> de{' '}
                <strong>{history.length}</strong> registros
              </div>
              <div className="sk-history-footer-actions">
                {history.length > 0 &&
                  (confirmClearPrints ? (
                    <div className="sk-history-confirm-inline" role="alert">
                      <span>Limpar todo o histórico de impressões?</span>
                      <button
                        type="button"
                        className="editor-btn sk-history-danger-confirm"
                        onClick={handleConfirmClearPrints}
                      >
                        Confirmar limpeza
                      </button>
                      <button
                        type="button"
                        className="editor-btn subtle"
                        onClick={() => setConfirmClearPrints(false)}
                      >
                        Cancelar
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="editor-btn subtle sk-history-clear-btn"
                      onClick={() => setConfirmClearPrints(true)}
                    >
                      Limpar Histórico
                    </button>
                  ))}
                <button type="button" className="editor-btn primary" onClick={onClose}>
                  Fechar
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
