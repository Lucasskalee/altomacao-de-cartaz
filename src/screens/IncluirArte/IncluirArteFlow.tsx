import { useEffect, useMemo, useRef, useState } from 'react';
import type { PaperFormat } from '../../features/cartazes/types';
import {
  findCartazesByF7,
  getF7,
  matchesCartazSearch,
  type IndexedCartaz,
} from '../../features/cartazes/f7';
import { isNativeDocument } from '../../features/cartazes/nativeArt';
import { targetProductFromDbf } from '../../features/cartazes/includeArt';
import { parseInWorker, selectDbf } from '../../features/importacao/service';
import { searchDbfProducts } from '../../features/importacao/search';
import type { DbfData, DbfProduct } from '../../features/importacao/types';
import { PosterThumbnail } from '../../components/library/PosterThumbnail';

/**
 * Tela do módulo INCLUIR ARTE (Etapa 3 do módulo, 2026-12-29) — substitui
 * a tela reservada "Em revisão". É o fluxo iniciado pelo painel
 * principal (Home), cuja finalidade é criar uma arte NATIVA (documento
 * `.skcartaz` independente, Etapa 2). O diálogo Incluir Arte de dentro
 * da Biblioteca segue com o comportamento homologado, intocado.
 *
 * Esta etapa é SÓ SELEÇÃO, em memória:
 * - Etapa A: identificar o produto novo na base DBF (pesquisa por F7 ou
 *   descrição pelo mecanismo único `searchDbfProducts`, o mesmo do
 *   diálogo; catálogo carregado pelos serviços homologados de
 *   importação, somente leitura);
 * - Etapa B: escolher a arte de referência na grade da biblioteca
 *   (índice F7 + `matchesCartazSearch` + `PosterThumbnail`, os mesmos
 *   mecanismos da Biblioteca), aceitando referências vinculadas e
 *   nativas;
 * - Revisão: mostra produto + referência escolhidos e declara que a
 *   criação da arte acontece na Etapa 4.
 *
 * NADA é gravado aqui: este componente não importa a orquestração, o
 * plano nem nenhuma escrita de storage — selecionar, voltar e cancelar
 * não criam, copiam nem modificam arquivos.
 *
 * Etapa 4 (2026-12-31): com a prop `onCreateArt` ligada (é o App quem
 * liga), a Revisão ganha a ação de criar — a tela apenas ENTREGA a
 * seleção (produto + referência) para o App, que planeja a arte nativa,
 * abre o Editor como "Nova arte" e grava somente no "Salvar na
 * Biblioteca" de lá. Sem a prop (prévia/testes), a tela segue só de
 * seleção, declarando que nada foi gravado.
 *
 * Regras de seleção:
 * - produto NUNCA é selecionado automaticamente: nem com um único
 *   resultado, nem com resultados ambíguos — a escolha é sempre um
 *   clique explícito do usuário;
 * - F7 que já tem arte na biblioteca BLOQUEIA o avanço, com o motivo
 *   (mesma semântica de conflito do `includeArt.ts`: nada é
 *   sobrescrito; versão adicional do mesmo F7 é a Etapa 4);
 * - sem catálogo DBF carregado na sessão, a tela mostra o estado vazio
 *   com a ação de carregar — nenhum produto é sugerido ou inventado.
 */

export type IncluirArteStep = 'produto' | 'referencia' | 'revisao';

type DbfSession = { name: string; data: DbfData };

export type IncluirArteFlowProps = {
  onBackHome: () => void;
  /** Índice da biblioteca (o mesmo `indexCartazes` que a Biblioteca usa). */
  indexed: IndexedCartaz[];
  /** A biblioteca já foi carregada nesta sessão? */
  libraryReady: boolean;
  /**
   * Etapa 4: ação de criar a arte a partir da seleção da Revisão.
   * Quem recebe (o App) planeja a arte nativa e abre o Editor — esta
   * tela não grava nada. Ausente = modo só-seleção (prévia/testes).
   */
  onCreateArt?: (selection: {
    product: DbfProduct;
    reference: IndexedCartaz;
    unit: string;
  }) => Promise<void>;
  /**
   * Somente prévia/testes: sessão DBF já carregada. No app, quem carrega
   * o catálogo é o botão da própria tela (serviços de importação).
   */
  initialDbf?: DbfSession | null;
  /** Somente prévia/testes: F7 pré-selecionado (a seleção continua sendo estado explícito). */
  initialProductF7?: string | null;
  /** Somente prévia/testes: referência pré-selecionada pelo caminho. */
  initialReferencePath?: string | null;
  /** Somente prévia/testes: etapa inicial do fluxo. */
  initialStep?: IncluirArteStep;
};

export type ProductStepValidation = {
  ok: boolean;
  /** 'none' = nada selecionado; 'conflict' = F7 já tem arte; null = liberado. */
  reason: 'none' | 'conflict' | null;
  conflicts: IndexedCartaz[];
};

/**
 * A Etapa A só avança com um produto explicitamente selecionado e com o
 * F7 livre na biblioteca. Sem seleção — mesmo havendo resultados na
 * lista — o avanço é recusado: nada é escolhido automaticamente.
 */
export function validateProductStep(
  product: DbfProduct | null,
  indexed: IndexedCartaz[]
): ProductStepValidation {
  const f7 = product ? getF7(product.f7 ?? '') : null;
  if (!product || !f7) return { ok: false, reason: 'none', conflicts: [] };
  const conflicts = findCartazesByF7(f7, indexed);
  if (conflicts.length > 0) return { ok: false, reason: 'conflict', conflicts };
  return { ok: true, reason: null, conflicts: [] };
}

/** Grade da Etapa B: a mesma pesquisa da biblioteca (`matchesCartazSearch`). */
export function filterReferenceArts(indexed: IndexedCartaz[], query: string): IndexedCartaz[] {
  const term = query.trim();
  return term ? indexed.filter(item => matchesCartazSearch(item, term)) : [...indexed];
}

/** Tipo da arte para a grade: nativa (marcador) × vinculada — as duas servem de referência. */
export function referenceKind(item: IndexedCartaz): 'nativa' | 'vinculada' {
  return isNativeDocument(item.document) ? 'nativa' : 'vinculada';
}

// Mesmos rótulos de formato do diálogo da Biblioteca (IncludeArt.tsx).
const PAPER_LABELS: Record<PaperFormat, string> = {
  A6: 'A6',
  A5: 'A5',
  A4: 'A4',
  A3: 'A3',
  'expositor-a3-2x2': 'Expositor A3 2×2',
  custom: 'Personalizado',
};

const REFERENCE_GRID_LIMIT = 60;

const moneyText = (cents: number | null) =>
  cents === null ? '—' : `R$ ${(cents / 100).toFixed(2).replace('.', ',')}`;

const STEP_LABELS: Array<{ id: IncluirArteStep; label: string }> = [
  { id: 'produto', label: 'Produto' },
  { id: 'referencia', label: 'Referência' },
  { id: 'revisao', label: 'Revisão' },
];

export function IncluirArteFlow({
  onBackHome,
  indexed,
  libraryReady,
  onCreateArt,
  initialDbf = null,
  initialProductF7 = null,
  initialReferencePath = null,
  initialStep = 'produto',
}: IncluirArteFlowProps) {
  const [step, setStep] = useState<IncluirArteStep>(initialStep);

  const [dbf, setDbf] = useState<DbfSession | null>(initialDbf);
  const [dbfQuery, setDbfQuery] = useState('');
  const [dbfBusy, setDbfBusy] = useState(false);
  const [dbfError, setDbfError] = useState('');
  const dbfController = useRef<AbortController | null>(null);
  useEffect(() => () => dbfController.current?.abort(), []);

  // A seleção guarda o F7: o produto é sempre relido do catálogo atual.
  const [selectedF7, setSelectedF7] = useState<string | null>(initialProductF7);
  const [refQuery, setRefQuery] = useState('');
  const [referencePath, setReferencePath] = useState<string | null>(initialReferencePath);

  // Etapa 4: estado da ação de criar (a gravação é do App/Editor).
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState('');
  // A unidade não vem do catálogo: é informada na Revisão (sem ela o
  // documento não é válido para gravar — o validador a exige).
  const [unitText, setUnitText] = useState('');

  const selectedProduct = useMemo(
    () => dbf?.data.products.find(p => p.f7 !== null && p.f7 === selectedF7) ?? null,
    [dbf, selectedF7]
  );
  const productValidation = useMemo(
    () => validateProductStep(selectedProduct, indexed),
    [selectedProduct, indexed]
  );
  const dbfResults = useMemo(
    () => (dbf ? searchDbfProducts(dbf.data.products, dbfQuery) : []),
    [dbf, dbfQuery]
  );
  const referenceResults = useMemo(
    () => filterReferenceArts(indexed, refQuery),
    [indexed, refQuery]
  );
  const visibleReferences = referenceResults.slice(0, REFERENCE_GRID_LIMIT);
  const reference = useMemo(
    () => indexed.find(item => item.path === referencePath) ?? null,
    [indexed, referencePath]
  );

  const loadDbf = async () => {
    setDbfError('');
    try {
      const file = await selectDbf();
      if (!file) return;
      dbfController.current?.abort();
      const pending = new AbortController();
      dbfController.current = pending;
      setDbfBusy(true);
      const data = await parseInWorker(file.buffer, 'auto', pending.signal);
      setDbf({ name: file.name, data });
      // Catálogo novo: a seleção anterior não atravessa (o F7 pode nem existir nele).
      setSelectedF7(null);
    } catch (e) {
      setDbfError(e instanceof Error ? e.message : String(e));
    } finally {
      setDbfBusy(false);
    }
  };

  const handleCreate = async () => {
    if (!onCreateArt || !selectedProduct || !reference || createBusy) return;
    setCreateError('');
    setCreateBusy(true);
    try {
      await onCreateArt({ product: selectedProduct, reference, unit: unitText });
      // Sucesso: o App troca para o Editor (esta tela desmonta). Se o
      // App não trocar de tela (ex.: descarte recusado), o busy limpa
      // no finally e a Revisão segue disponível.
    } catch (e) {
      setCreateError(e instanceof Error ? e.message : String(e));
    } finally {
      setCreateBusy(false);
    }
  };

  const stepIndex = STEP_LABELS.findIndex(item => item.id === step);

  return (
    <div className="sk-incluir-shell">
      <div className="sk-incluir-wrap">
        <div className="sk-review-meta">
          <span>Skalee Cartaz</span>
          <span aria-hidden="true">·</span>
          <span>Incluir Arte</span>
          <span aria-hidden="true">·</span>
          <span className="sk-home-review-tag">Arte nativa</span>
        </div>
        <h2 className="sk-incluir-title">Incluir Arte</h2>
        <p className="sk-incluir-sub">
          Cadastre um produto novo usando uma arte existente como referência de layout.
          Por este fluxo, a arte nova nasce <strong>nativa</strong> — um documento{' '}
          <code>.skcartaz</code> independente, sem PSD.{' '}
          {onCreateArt ? (
            <>
              Você identifica o produto e escolhe a referência; ao criar, a arte abre no
              Editor como <strong>Nova arte</strong> e só é gravada quando você salvar na
              Biblioteca.
            </>
          ) : (
            <>
              Nesta etapa você só identifica o produto e escolhe a referência:{' '}
              <strong>nada é gravado</strong>.
            </>
          )}
        </p>

        <ol className="sk-incluir-steps" aria-label="Etapas do Incluir Arte">
          {STEP_LABELS.map((item, index) => (
            <li
              key={item.id}
              className={`sk-incluir-step${index === stepIndex ? ' current' : ''}${index < stepIndex ? ' done' : ''}`}
              aria-current={index === stepIndex ? 'step' : undefined}
            >
              <span className="sk-incluir-step-num">{index + 1}</span>
              {item.label}
            </li>
          ))}
        </ol>

        {step === 'produto' && (
          <section aria-label="Etapa 1 — Identificação do produto">
            {!dbf ? (
              <div className="sk-incluir-empty">
                <h3>Nenhum catálogo DBF carregado nesta sessão</h3>
                <p>
                  A identificação do produto usa a base DBF da loja (somente leitura).
                  Carregue o catálogo para pesquisar por F7 ou descrição — sem ele,
                  nenhum produto é sugerido.
                </p>
                <button
                  type="button"
                  className="sk-incluir-btn sk-incluir-btn-green"
                  onClick={() => void loadDbf()}
                  disabled={dbfBusy}
                >
                  {dbfBusy ? 'Lendo catálogo…' : '📂 Carregar catálogo DBF…'}
                </button>
                {dbfError && <p className="sk-incluir-error">{dbfError}</p>}
              </div>
            ) : (
              <>
                <div className="sk-incluir-dbf-bar">
                  <span>
                    {dbf.name} — {dbf.data.productsIdentified} produtos (somente leitura)
                  </span>
                  <button
                    type="button"
                    className="sk-incluir-link"
                    onClick={() => void loadDbf()}
                    disabled={dbfBusy}
                  >
                    {dbfBusy ? 'Lendo…' : 'Trocar catálogo'}
                  </button>
                </div>
                {dbfError && <p className="sk-incluir-error">{dbfError}</p>}
                <input
                  className="sk-incluir-input"
                  placeholder="Buscar no DBF por F7 ou descrição…"
                  value={dbfQuery}
                  onChange={e => setDbfQuery(e.target.value)}
                  aria-label="Buscar no catálogo DBF"
                />
                <div className="sk-incluir-list" role="listbox" aria-label="Produtos do catálogo DBF">
                  {dbfResults.length === 0 && (
                    <p className="sk-incluir-list-empty">Nenhum produto encontrado para esta busca.</p>
                  )}
                  {dbfResults.map(p => (
                    <button
                      key={`${p.record}-${p.f7}`}
                      type="button"
                      role="option"
                      aria-selected={p.f7 === selectedF7}
                      className={`sk-incluir-item${p.f7 === selectedF7 ? ' selected' : ''}`}
                      onClick={() => setSelectedF7(p.f7)}
                    >
                      <strong>F7 {p.f7}</strong>
                      <span className="sk-incluir-item-main">{p.description}</span>
                      <span>{moneyText(p.priceCents)}</span>
                    </button>
                  ))}
                </div>

                {selectedProduct ? (
                  <div className="sk-incluir-selected">
                    <h4>Produto selecionado</h4>
                    <dl className="sk-incluir-data">
                      <div>
                        <dt>F7</dt>
                        <dd>{selectedProduct.f7}</dd>
                      </div>
                      <div>
                        <dt>Descrição</dt>
                        <dd>{selectedProduct.description}</dd>
                      </div>
                      <div>
                        <dt>Preço no catálogo</dt>
                        <dd>{moneyText(selectedProduct.priceCents)}</dd>
                      </div>
                      {selectedProduct.barcode && (
                        <div>
                          <dt>Código de barras</dt>
                          <dd>{selectedProduct.barcode}</dd>
                        </div>
                      )}
                    </dl>
                    {productValidation.reason === 'conflict' && (
                      <p className="sk-incluir-warn">
                        ⚠ O F7 {selectedProduct.f7} já tem {productValidation.conflicts.length}{' '}
                        arte(s) na biblioteca (ex.: “{productValidation.conflicts[0].fileName}”).
                        O cadastro por este fluxo está bloqueado — nada será sobrescrito.
                        Cadastrar uma versão adicional do mesmo F7 é a Etapa 4 do plano.
                      </p>
                    )}
                  </div>
                ) : (
                  <p className="sk-incluir-hint">
                    Selecione um produto da lista para continuar. Nenhum produto é
                    selecionado automaticamente — com resultados parecidos, a escolha é
                    sempre sua.
                  </p>
                )}
              </>
            )}

            <div className="sk-incluir-actions">
              <button type="button" className="sk-incluir-btn" onClick={onBackHome}>
                Cancelar
              </button>
              <span className="sk-home-kbd" style={{ opacity: 0.7 }}>
                Esc para voltar ao Início
              </span>
              <button
                type="button"
                className="sk-incluir-btn sk-incluir-btn-green"
                disabled={!productValidation.ok}
                onClick={() => setStep('referencia')}
              >
                Continuar
              </button>
            </div>
          </section>
        )}

        {step === 'referencia' && (
          <section aria-label="Etapa 2 — Escolha da referência">
            {selectedProduct && (
              <p className="sk-incluir-context">
                Produto: <strong>F7 {selectedProduct.f7}</strong> — {selectedProduct.description}
              </p>
            )}
            {!libraryReady ? (
              <div className="sk-incluir-empty">
                <h3>A biblioteca ainda está carregando</h3>
                <p>As artes de referência aparecem aqui assim que a biblioteca for carregada.</p>
              </div>
            ) : indexed.length === 0 ? (
              <div className="sk-incluir-empty">
                <h3>Nenhuma arte na biblioteca</h3>
                <p>
                  É preciso ter ao menos uma arte salva na biblioteca para usá-la como
                  referência de layout.
                </p>
              </div>
            ) : (
              <>
                <input
                  className="sk-incluir-input"
                  placeholder="Buscar referência por nome, F7 ou arquivo…"
                  value={refQuery}
                  onChange={e => setRefQuery(e.target.value)}
                  aria-label="Buscar arte de referência"
                />
                <p className="sk-incluir-count">
                  {referenceResults.length} arte(s)
                  {referenceResults.length > REFERENCE_GRID_LIMIT
                    ? ` — mostrando as primeiras ${REFERENCE_GRID_LIMIT}; refine a busca para ver as demais`
                    : ''}
                  {' · '}artes vinculadas e nativas servem de referência
                </p>
                {referenceResults.length === 0 && (
                  <p className="sk-incluir-list-empty">Nenhuma arte encontrada para esta busca.</p>
                )}
                <div className="sk-incluir-grid" role="listbox" aria-label="Artes da biblioteca">
                  {visibleReferences.map(item => {
                    const f7 = getF7(item.document.product.productCode);
                    const kind = referenceKind(item);
                    const selected = item.path === referencePath;
                    return (
                      <button
                        key={item.path}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        className={`sk-incluir-card${selected ? ' selected' : ''}`}
                        onClick={() => setReferencePath(item.path)}
                      >
                        <span className="sk-incluir-thumb">
                          <PosterThumbnail document={item.document} maxWidth={220} className="sk-lib-thumb-img" />
                        </span>
                        <span className="sk-incluir-card-name">{item.document.product.name}</span>
                        <span className="sk-incluir-card-file">{item.fileName}</span>
                        <span className="sk-incluir-card-row">
                          <span>{f7 ? `F7 ${f7}` : 'sem F7'}</span>
                          <span>{PAPER_LABELS[item.document.layout.paper]}</span>
                          <span className={`sk-incluir-badge ${kind}`}>
                            {kind === 'nativa' ? 'Nativa' : 'Vinculada'}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </>
            )}

            <div className="sk-incluir-actions">
              <button type="button" className="sk-incluir-btn" onClick={() => setStep('produto')}>
                Voltar
              </button>
              <button type="button" className="sk-incluir-btn" onClick={onBackHome}>
                Cancelar
              </button>
              <button
                type="button"
                className="sk-incluir-btn sk-incluir-btn-green"
                disabled={!reference}
                onClick={() => setStep('revisao')}
              >
                Continuar
              </button>
            </div>
          </section>
        )}

        {step === 'revisao' && selectedProduct && (
          <section aria-label="Etapa 3 — Revisão">
            <div className="sk-incluir-review-grid">
              <div className="sk-incluir-review-panel">
                <h4>Produto novo</h4>
                <dl className="sk-incluir-data">
                  <div>
                    <dt>F7</dt>
                    <dd>{selectedProduct.f7}</dd>
                  </div>
                  <div>
                    <dt>Nome</dt>
                    <dd>{targetProductFromDbf(selectedProduct).name}</dd>
                  </div>
                  <div>
                    <dt>Preço</dt>
                    <dd>{moneyText(selectedProduct.priceCents)}</dd>
                  </div>
                </dl>
              </div>
              <div className="sk-incluir-review-panel">
                <h4>Arte de referência</h4>
                {reference ? (
                  <>
                    <span className="sk-incluir-thumb sk-incluir-thumb-review">
                      <PosterThumbnail document={reference.document} maxWidth={220} className="sk-lib-thumb-img" />
                    </span>
                    <dl className="sk-incluir-data">
                      <div>
                        <dt>Arte</dt>
                        <dd>{reference.document.product.name}</dd>
                      </div>
                      <div>
                        <dt>Arquivo</dt>
                        <dd>{reference.fileName}</dd>
                      </div>
                      <div>
                        <dt>F7</dt>
                        <dd>{getF7(reference.document.product.productCode) ?? 'sem F7'}</dd>
                      </div>
                      <div>
                        <dt>Formato</dt>
                        <dd>{PAPER_LABELS[reference.document.layout.paper]}</dd>
                      </div>
                      <div>
                        <dt>Tipo</dt>
                        <dd>{referenceKind(reference) === 'nativa' ? 'Nativa' : 'Vinculada'}</dd>
                      </div>
                    </dl>
                  </>
                ) : (
                  <p className="sk-incluir-hint">Nenhuma referência selecionada.</p>
                )}
              </div>
            </div>
            {onCreateArt ? (
              <>
                <div className="sk-incluir-selected">
                  <h4>Unidade / gramagem do produto novo</h4>
                  <p className="sk-incluir-hint">
                    Não vem do catálogo — é o que sai no cartaz (ex.: 170G, KG, UN). Sem a
                    unidade, a arte não pode ser gravada.
                  </p>
                  <input
                    className="sk-incluir-input"
                    placeholder="Ex.: 170G, KG, UN"
                    value={unitText}
                    onChange={e => setUnitText(e.target.value)}
                    aria-label="Unidade ou gramagem do produto novo"
                    maxLength={12}
                  />
                </div>
                <div className="sk-incluir-note">
                  Ao criar, a arte abre no Editor com os dados do produto novo como{' '}
                  <strong>Nova arte (F7 {selectedProduct.f7})</strong>. Nada é gravado até
                  você clicar em <strong>Salvar na Biblioteca</strong> no Editor — e
                  cancelar a inclusão lá não grava nada.
                </div>
                {createError && <p className="sk-incluir-error">{createError}</p>}
                <div className="sk-incluir-actions">
                  <button
                    type="button"
                    className="sk-incluir-btn"
                    onClick={() => setStep('referencia')}
                    disabled={createBusy}
                  >
                    Voltar
                  </button>
                  <button type="button" className="sk-incluir-btn" onClick={onBackHome} disabled={createBusy}>
                    Cancelar
                  </button>
                  <button
                    type="button"
                    className="sk-incluir-btn sk-incluir-btn-green"
                    onClick={() => void handleCreate()}
                    disabled={createBusy || !reference || !unitText.trim()}
                  >
                    {createBusy ? 'Criando…' : 'Criar arte e abrir no Editor'}
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="sk-incluir-note">
                  Revisão concluída — e nada foi gravado. A criação da arte (abrir no Editor
                  com os dados do produto novo e salvar na Biblioteca como arte nativa)
                  acontece na <strong>Etapa 4</strong>. Até lá, esta seleção fica só na
                  memória desta tela.
                </div>
                <div className="sk-incluir-actions">
                  <button type="button" className="sk-incluir-btn" onClick={() => setStep('referencia')}>
                    Voltar
                  </button>
                  <button type="button" className="sk-incluir-btn" onClick={onBackHome}>
                    Cancelar
                  </button>
                  <button type="button" className="sk-incluir-btn sk-incluir-btn-green" onClick={onBackHome}>
                    Concluir e voltar ao Início
                  </button>
                </div>
              </>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
