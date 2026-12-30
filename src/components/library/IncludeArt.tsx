import { useEffect, useMemo, useRef, useState } from 'react';
import type { CartazProduct, PaperFormat } from '../../features/cartazes/types';
import {
  findCartazesByF7,
  getF7,
  matchesCartazSearch,
  type IndexedCartaz,
} from '../../features/cartazes/f7';
import { fileName, priceToCents } from '../../features/cartazes/validation';
import { targetProductFromDbf, type IncludeArtKind } from '../../features/cartazes/includeArt';
import { parseInWorker, selectDbf } from '../../features/importacao/service';
import { searchDbfProducts } from '../../features/importacao/search';
import type { DbfData } from '../../features/importacao/types';

/**
 * Diálogo "Incluir Arte" (Etapa 3, 2026-12-24) — no mesmo padrão visual
 * dos demais modais da biblioteca (modal-backdrop + sk-lib-modal).
 *
 * Fluxo: 1) produto de destino — buscar no catálogo DBF (somente leitura,
 * pelos serviços homologados de importação) ou digitar; 2) arte de
 * referência da biblioteca; 3) formato (o da referência, por padrão) e
 * nome do arquivo novo. Quem grava é a orquestração de
 * `includeArt.ts` (via `submit` da Library): este componente só coleta e
 * confere os dados — cancelar aqui não copia nem grava nada.
 */

export type IncludeArtSubmit = {
  referencePath: string;
  targetProduct: CartazProduct;
  paper?: PaperFormat;
  destinationSkPath: string;
  /** Tipo da arte nova (Etapa 2, 2026-12-29): 'linked' padrão; 'native' = só .skcartaz. */
  artKind: IncludeArtKind;
};

type Props = {
  indexed: IndexedCartaz[];
  initialReferencePath?: string | null;
  folderPath: string;
  submit: (input: IncludeArtSubmit) => Promise<void>;
  close: () => void;
};

const PAPER_LABELS: Record<PaperFormat, string> = {
  A6: 'A6',
  A5: 'A5',
  A4: 'A4',
  A3: 'A3',
  'expositor-a3-2x2': 'Expositor A3 2×2',
  custom: 'Personalizado',
};
const PAPER_OPTIONS: PaperFormat[] = ['A6', 'A5', 'A4', 'A3', 'expositor-a3-2x2'];

const moneyText = (cents: number | null) =>
  cents === null ? '' : (cents / 100).toFixed(2).replace('.', ',');

export function IncludeArt({ indexed, initialReferencePath, folderPath, submit, close }: Props) {
  const [referencePath, setReferencePath] = useState<string | null>(initialReferencePath ?? null);
  const [refQuery, setRefQuery] = useState('');

  const [dbf, setDbf] = useState<{ name: string; data: DbfData } | null>(null);
  const [dbfQuery, setDbfQuery] = useState('');
  const [dbfBusy, setDbfBusy] = useState(false);
  const [dbfError, setDbfError] = useState('');
  const dbfController = useRef<AbortController | null>(null);
  useEffect(() => () => dbfController.current?.abort(), []);

  const [f7Text, setF7Text] = useState('');
  const [name, setName] = useState('');
  const [complement, setComplement] = useState('');
  const [priceText, setPriceText] = useState('');
  const [unit, setUnit] = useState('');

  const [paperChoice, setPaperChoice] = useState<PaperFormat | null>(null);
  const [artKind, setArtKind] = useState<IncludeArtKind>('linked');
  const [fileNameField, setFileNameField] = useState('cartaz.skcartaz');
  const [fileNameTouched, setFileNameTouched] = useState(false);

  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const separator = folderPath.includes('\\') ? '\\' : '/';

  const reference = useMemo(
    () => indexed.find(item => item.path === referencePath) ?? null,
    [indexed, referencePath]
  );
  const originPaper = reference?.document.layout.paper;
  const paper = paperChoice ?? originPaper;

  const referenceResults = useMemo(() => {
    const query = refQuery.trim();
    const filtered = query
      ? indexed.filter(item => matchesCartazSearch(item, query))
      : indexed;
    return filtered.slice(0, 40);
  }, [indexed, refQuery]);

  // Mecanismo único de busca no catálogo (importacao/search.ts), o mesmo
  // da tela do módulo Incluir Arte — Etapa 3 do módulo, 2026-12-29.
  const dbfResults = useMemo(
    () => (dbf ? searchDbfProducts(dbf.data.products, dbfQuery) : []),
    [dbf, dbfQuery]
  );

  const f7 = getF7(f7Text.trim());
  const conflicts = useMemo(
    () => (f7 ? findCartazesByF7(f7, indexed) : []),
    [f7, indexed]
  );

  // Sugestão de nome do arquivo a partir do nome do produto — só enquanto
  // o usuário não editar o campo na mão.
  useEffect(() => {
    if (!fileNameTouched) setFileNameField(fileName(name || 'cartaz'));
  }, [name, fileNameTouched]);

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
    } catch (e) {
      setDbfError(e instanceof Error ? e.message : String(e));
    } finally {
      setDbfBusy(false);
    }
  };

  const pickDbfProduct = (f7Value: string) => {
    const product = dbf?.data.products.find(p => p.f7 === f7Value);
    if (!product) return;
    const target = targetProductFromDbf(product);
    setF7Text(target.productCode ?? '');
    setName(target.name);
    setPriceText(moneyText(product.priceCents));
    // Complemento e unidade NÃO vêm do catálogo: ficam para conferência.
  };

  const confirm = async () => {
    setError('');
    if (!reference) return setError('Escolha a arte de referência na biblioteca.');
    if (!f7) return setError('Informe o F7 do produto de destino (somente dígitos).');
    if (!name.trim()) return setError('Informe o nome do produto de destino.');
    if (!unit.trim()) return setError('Informe a unidade do produto de destino (ex.: 400G, KG, UN).');
    if (!fileNameField.trim()) return setError('Informe o nome do arquivo da arte nova.');
    let priceCents = 0;
    if (priceText.trim()) {
      try {
        priceCents = priceToCents(priceText);
      } catch (e) {
        return setError(e instanceof Error ? e.message : String(e));
      }
    }
    const targetProduct: CartazProduct = {
      name: name.trim(),
      complement: complement.trim(),
      priceCents,
      unit: unit.trim(),
      productCode: f7,
    };
    setBusy(true);
    try {
      await submit({
        referencePath: reference.path,
        targetProduct,
        paper: paperChoice ?? undefined,
        destinationSkPath: folderPath + separator + fileNameField.trim(),
        artKind,
      });
      // Sucesso: a Library fecha o diálogo, atualiza e abre a arte nova.
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  const labelStyle = { display: 'block', fontSize: 12, fontWeight: 700, color: '#334155' } as const;
  const hintStyle = { fontSize: 12, color: '#64748b' } as const;

  return (
    <div className="modal-backdrop">
      <form
        className="panel modal sk-lib-modal sk-lib-include-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Incluir Arte"
        onSubmit={e => {
          e.preventDefault();
          void confirm();
        }}
      >
        <h2>Incluir Arte</h2>
        <p style={{ margin: '4px 0 0', fontSize: 12.5, color: '#64748b', lineHeight: 1.5 }}>
          Cadastra um produto novo usando uma arte existente como referência de layout.
          Os dados comerciais são os do produto novo — a referência não é alterada e a
          arte nova nasce independente dela.
        </p>

        {/* 1 · Produto de destino */}
        <h3 className="sk-lib-include-heading">1 · Produto de destino (F7 novo)</h3>
        <div className="toolbar" style={{ gap: 8, alignItems: 'center' }}>
          <button type="button" className="editor-btn subtle" onClick={() => void loadDbf()} disabled={dbfBusy}>
            {dbfBusy ? 'Lendo catálogo…' : '📂 Buscar no catálogo DBF…'}
          </button>
          {dbf && (
            <span style={hintStyle}>
              {dbf.name} — {dbf.data.productsIdentified} produtos (somente leitura)
            </span>
          )}
        </div>
        {dbfError && <p className="sk-lib-include-error">{dbfError}</p>}
        {dbf && (
          <>
            <input
              className="editor-input"
              style={{ marginTop: 8 }}
              placeholder="Buscar no DBF por F7 ou descrição…"
              value={dbfQuery}
              onChange={e => setDbfQuery(e.target.value)}
              aria-label="Buscar no catálogo DBF"
            />
            <div className="sk-lib-include-list" role="listbox" aria-label="Produtos do catálogo DBF">
              {dbfResults.length === 0 && (
                <p style={{ ...hintStyle, margin: 0, padding: '8px 10px' }}>Nenhum produto encontrado.</p>
              )}
              {dbfResults.map(p => (
                <button
                  key={`${p.record}-${p.f7}`}
                  type="button"
                  className="sk-lib-include-item"
                  onClick={() => pickDbfProduct(p.f7!)}
                >
                  <strong>F7 {p.f7}</strong>
                  <span className="sk-lib-include-item-main">{p.description}</span>
                  <span>{p.priceCents === null ? '—' : `R$ ${moneyText(p.priceCents)}`}</span>
                </button>
              ))}
            </div>
          </>
        )}

        <div className="sk-lib-include-grid">
          <label style={labelStyle}>
            F7 *
            <input
              className="editor-input"
              style={{ marginTop: 6 }}
              inputMode="numeric"
              placeholder="Ex.: 30722"
              value={f7Text}
              onChange={e => setF7Text(e.target.value.replace(/[^0-9]/g, ''))}
            />
          </label>
          <label style={labelStyle}>
            Preço (vazio = preencher no editor)
            <input
              className="editor-input"
              style={{ marginTop: 6 }}
              placeholder="Ex.: 9,99"
              value={priceText}
              onChange={e => setPriceText(e.target.value)}
            />
          </label>
          <label style={{ ...labelStyle, gridColumn: '1 / -1' }}>
            Nome do produto *
            <input
              className="editor-input"
              style={{ marginTop: 6 }}
              value={name}
              onChange={e => setName(e.target.value)}
            />
          </label>
          <label style={labelStyle}>
            Complemento (marca, sabor…)
            <input
              className="editor-input"
              style={{ marginTop: 6 }}
              value={complement}
              onChange={e => setComplement(e.target.value)}
            />
          </label>
          <label style={labelStyle}>
            Unidade / gramagem *
            <input
              className="editor-input"
              style={{ marginTop: 6 }}
              placeholder="Ex.: 400G, KG, UN"
              value={unit}
              onChange={e => setUnit(e.target.value)}
            />
          </label>
        </div>
        {conflicts.length > 0 && (
          <p className="sk-lib-include-warn">
            ⚠ O F7 {f7} já tem {conflicts.length} arte(s) na biblioteca (ex.: “
            {conflicts[0].fileName}”). Nesta etapa o cadastro é bloqueado — nada será
            sobrescrito. Versão adicional do mesmo F7 é a Etapa 4 do plano.
          </p>
        )}

        {/* 2 · Referência */}
        <h3 className="sk-lib-include-heading">2 · Arte de referência (layout)</h3>
        <input
          className="editor-input"
          placeholder="Buscar referência por nome, F7 ou arquivo…"
          value={refQuery}
          onChange={e => setRefQuery(e.target.value)}
          aria-label="Buscar arte de referência"
        />
        <div className="sk-lib-include-list" role="listbox" aria-label="Artes da biblioteca">
          {referenceResults.length === 0 && (
            <p style={{ ...hintStyle, margin: 0, padding: '8px 10px' }}>Nenhuma arte encontrada.</p>
          )}
          {referenceResults.map(item => (
            <button
              key={item.path}
              type="button"
              role="option"
              aria-selected={item.path === referencePath}
              className={`sk-lib-include-item${item.path === referencePath ? ' selected' : ''}`}
              onClick={() => {
                setReferencePath(item.path);
                setPaperChoice(null);
              }}
            >
              <strong>{item.document.product.name}</strong>
              <span className="sk-lib-include-item-main">
                {item.fileName} · {PAPER_LABELS[item.document.layout.paper]}
              </span>
              <span>{getF7(item.document.product.productCode) ? `F7 ${getF7(item.document.product.productCode)}` : 'sem F7'}</span>
            </button>
          ))}
        </div>

        {/* 3 · Formato e arquivo */}
        <h3 className="sk-lib-include-heading">3 · Formato e arquivo novo</h3>
        {reference?.document.layout.template === 'imported-psd' ? (
          <fieldset style={{ border: '1px solid #e2e8f0', borderRadius: 8, padding: '10px 12px', margin: '0 0 12px' }}>
            <legend style={{ ...labelStyle, padding: '0 4px' }}>Tipo da arte nova</legend>
            <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 12.5, color: '#334155', marginBottom: 8 }}>
              <input
                type="radio"
                name="include-art-kind"
                checked={artKind === 'linked'}
                onChange={() => setArtKind('linked')}
              />
              <span>
                <strong>Vinculada (PSD + documento)</strong> — copia o PSD da referência: a arte nova
                tem fonte própria e exporta PSD como hoje.
              </span>
            </label>
            <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 12.5, color: '#334155' }}>
              <input
                type="radio"
                name="include-art-kind"
                checked={artKind === 'native'}
                onChange={() => setArtKind('native')}
              />
              <span>
                <strong>Nativa (só documento .skcartaz)</strong> — não cria nem copia PSD: a arte vive
                só do documento, independente da referência. Nesta etapa, arte nativa não exporta PSD.
              </span>
            </label>
          </fieldset>
        ) : reference ? (
          <p style={{ ...hintStyle, margin: '0 0 12px' }}>
            A referência escolhida é uma arte clássica — ela já é um documento independente,
            sem PSD envolvido; o tipo acima só se aplica a artes de PSD importado.
          </p>
        ) : null}
        <div className="sk-lib-include-grid">
          <label style={labelStyle}>
            Formato
            <select
              className="editor-input"
              style={{ marginTop: 6 }}
              value={paper ?? ''}
              disabled={!reference}
              onChange={e => setPaperChoice(e.target.value as PaperFormat)}
              aria-label="Formato da arte nova"
            >
              {PAPER_OPTIONS.map(option => (
                <option key={option} value={option}>
                  {PAPER_LABELS[option]}
                  {option === originPaper ? ' (da referência)' : ''}
                </option>
              ))}
              {originPaper === 'custom' && <option value="custom">Personalizado (da referência)</option>}
            </select>
          </label>
          <label style={labelStyle}>
            Nome do arquivo
            <input
              className="editor-input"
              style={{ marginTop: 6 }}
              value={fileNameField}
              onChange={e => {
                setFileNameField(e.target.value);
                setFileNameTouched(true);
              }}
            />
          </label>
        </div>
        <p style={{ ...hintStyle, margin: '8px 0 0' }}>
          Será criado em: {folderPath}
          {separator}
          {fileNameField.trim() || '…'}
        </p>

        {error && <p className="sk-lib-include-error">{error}</p>}

        <div className="toolbar" style={{ marginTop: 20, justifyContent: 'flex-end' }}>
          <button type="button" className="editor-btn subtle" onClick={close} disabled={busy}>
            Cancelar
          </button>
          <button type="submit" className="editor-btn primary" disabled={busy}>
            {busy ? 'Incluindo…' : 'Incluir Arte'}
          </button>
        </div>
      </form>
    </div>
  );
}
