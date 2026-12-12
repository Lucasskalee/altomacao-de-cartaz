/**
 * Piloto "A6 no topo da folha A4" — prévia interativa da montagem
 * (plano §3.3/§10.1/§11). Componente NOVO e isolado: desenha a folha
 * A4, a área imprimível (quando validada), a caixa do formato
 * selecionado e a arte; permite arrastar, redimensionar pelo canto
 * (âncora no canto superior esquerdo, D3), snap de 1 mm (D7), seletor
 * de formato da arte A6/A5 (§11), campos numéricos em mm e a gestão da
 * calibração medida. TODA a geometria vem de `features/montagem` — o
 * mesmo `MountingState` que a exportação consome.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  boxForArtFormat,
  type ArtFormat,
  type MountingState,
  type PrintableArea,
  type ScaleMode,
} from '../../features/montagem/types';
import {
  acceptSmallerSize,
  applyArtFormat,
  applyScaleMode,
  computeOverflow,
  createMountingState,
  describeScale,
  detectConflict,
  dragArt,
  hasOverflow,
  moveArtTo,
  naturalSizeMm,
  presetAnchor,
  printableAreaFromCalibration,
  resizeArtByCorner,
  unvalidatedPrintableArea,
} from '../../features/montagem/geometry';
import {
  loadMontagemPreset,
  saveMontagemPreset,
  upsertCalibration,
  findCalibrationForKey,
  type MontagemPreset,
} from '../../features/montagem/persistence';
import {
  buildCalibrationKey,
  createCalibrationRecord,
  DEFAULT_SETTINGS_FINGERPRINT,
} from '../../features/montagem/calibration';
import type { MontagemExportResult } from '../../features/montagem/exportMontagem';

export interface MontagemPreviewProps {
  artLabel: string;
  artNaturalPx: { width: number; height: number };
  ppi: number;
  artImageUrl: string;
  onExport: (state: MountingState, area: PrintableArea) => Promise<MontagemExportResult>;
  onExportCalibrationSheet: () => Promise<{ ok: boolean; message: string }>;
  onClose: () => void;
}

const fmt = (v: number, digits = 1) => v.toFixed(digits).replace('.', ',');
const SCALE_MODE_LABELS: Record<ScaleMode, string> = {
  'fit-box': 'Encaixar no formato',
  physical: 'Tamanho físico original',
  manual: 'Manual',
};

export function MontagemPreview(props: MontagemPreviewProps) {
  const { artNaturalPx, ppi } = props;
  const [preset, setPreset] = useState<MontagemPreset>(() => loadMontagemPreset());
  const [snapEnabled, setSnapEnabled] = useState(preset.snapEnabled);
  const [printerLabel, setPrinterLabel] = useState('');
  const [fingerprint, setFingerprint] = useState(DEFAULT_SETTINGS_FINGERPRINT);
  const [marginInputs, setMarginInputs] = useState({ top: '', right: '', bottom: '', left: '' });
  const [calibrationMessage, setCalibrationMessage] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportResult, setExportResult] = useState<MontagemExportResult | null>(null);
  const [savedNote, setSavedNote] = useState<string | null>(null);

  const currentKey = useMemo(
    () =>
      buildCalibrationKey({
        printerLabel,
        paperFormat: 'A4',
        orientation: 'portrait',
        settingsFingerprint: fingerprint,
      }),
    [printerLabel, fingerprint]
  );
  const matchedRecord = useMemo(
    () => (printerLabel.trim() ? findCalibrationForKey(preset, currentKey) : null),
    [preset, currentKey, printerLabel]
  );
  const area = useMemo<PrintableArea>(
    () => (matchedRecord ? printableAreaFromCalibration(matchedRecord) : unvalidatedPrintableArea()),
    [matchedRecord]
  );

  const [state, setState] = useState<MountingState>(() => {
    const initialArea = unvalidatedPrintableArea();
    const created = createMountingState({
      artNaturalPx,
      ppi,
      artFormat: preset.artFormat,
      area: initialArea,
    });
    // Última montagem manual salva: só volta para a MESMA arte
    // (pixels naturais idênticos) — nunca para outra por engano.
    const last = preset.lastState;
    if (
      last &&
      last.artNaturalPx.width === artNaturalPx.width &&
      last.artNaturalPx.height === artNaturalPx.height
    ) {
      const nat = naturalSizeMm(created);
      const ratio = nat.heightMm / nat.widthMm;
      return {
        ...created,
        artFormat: last.artFormat,
        box: boxForArtFormat(last.artFormat),
        scaleMode: 'manual',
        leftMm: last.leftMm,
        topMm: last.topMm,
        art: { widthMm: last.artWidthMm, heightMm: last.artWidthMm * ratio },
      };
    }
    return created;
  });

  // Quando a calibração que bate muda (operador informou a impressora
  // ou salvou uma medição), a âncora do preset passa a ser relativa à
  // área medida — só reposiciona quem ainda NÃO ajustou à mão.
  const matchedIdRef = useRef<string | null>(null);
  useEffect(() => {
    const id = matchedRecord ? matchedRecord.validatedAt : null;
    if (matchedIdRef.current === id) return;
    matchedIdRef.current = id;
    setState(s => {
      if (s.scaleMode === 'manual') return s;
      const anchor = presetAnchor(s.art, area);
      return { ...s, leftMm: anchor.leftMm, topMm: anchor.topMm };
    });
  }, [matchedRecord, area]);

  const persist = (patch: Partial<MontagemPreset>) => {
    setPreset(prev => {
      const next = { ...prev, ...patch };
      saveMontagemPreset(next);
      return next;
    });
  };

  const scale = describeScale(state);
  const conflict = detectConflict(state, area);
  const overflow = computeOverflow(state, area);
  const nat = naturalSizeMm(state);

  // --- interações -----------------------------------------------------

  const sheetRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{
    kind: 'move' | 'resize';
    startX: number;
    startY: number;
    startState: MountingState;
  } | null>(null);

  const beginDrag = (kind: 'move' | 'resize') => (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    dragRef.current = { kind, startX: e.clientX, startY: e.clientY, startState: state };
  };
  const onDragMove = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    const sheet = sheetRef.current;
    if (!drag || !sheet) return;
    const rect = sheet.getBoundingClientRect();
    if (rect.width <= 0) return;
    const dxMm = ((e.clientX - drag.startX) / rect.width) * state.sheet.widthMm;
    const dyMm = ((e.clientY - drag.startY) / rect.height) * state.sheet.heightMm;
    if (drag.kind === 'move') {
      setState(dragArt(drag.startState, dxMm, dyMm, { snapEnabled, area }));
    } else {
      setState(
        resizeArtByCorner(drag.startState, drag.startState.art.widthMm + dxMm, {
          snapEnabled,
          area,
        })
      );
    }
  };
  const endDrag = () => {
    dragRef.current = null;
  };

  const selectArtFormat = (format: ArtFormat) => {
    setState(s => applyArtFormat(s, format, area));
    persist({ artFormat: format });
    setExportResult(null);
  };
  const selectScaleMode = (mode: ScaleMode) => {
    setState(s => applyScaleMode(s, mode, area));
    setExportResult(null);
  };

  const parseField = (value: string): number | null => {
    const n = Number(value.replace(',', '.'));
    return Number.isFinite(n) ? n : null;
  };

  // --- exportação -------------------------------------------------------

  const runExport = async () => {
    setExporting(true);
    try {
      const result = await props.onExport(state, area);
      setExportResult(result);
    } finally {
      setExporting(false);
    }
  };

  const saveConfiguration = () => {
    persist({
      artFormat: state.artFormat,
      snapEnabled,
      lastState:
        state.scaleMode === 'manual'
          ? {
              artFormat: state.artFormat,
              scaleMode: 'manual',
              artNaturalPx: { ...state.artNaturalPx },
              leftMm: state.leftMm,
              topMm: state.topMm,
              artWidthMm: state.art.widthMm,
            }
          : preset.lastState,
    });
    setSavedNote('Configuração de montagem salva (vale para os próximos cartazes nesta instalação).');
  };

  const saveCalibration = () => {
    try {
      const record = createCalibrationRecord({
        key: currentKey,
        marginsMm: {
          top: parseField(marginInputs.top) ?? 0,
          right: parseField(marginInputs.right) ?? 0,
          bottom: parseField(marginInputs.bottom) ?? 0,
          left: parseField(marginInputs.left) ?? 0,
        },
      });
      persist({ calibrations: upsertCalibration(preset, record).calibrations });
      setCalibrationMessage(
        `Calibração salva para "${record.key.printerLabel}" (A4, retrato): a área imprimível passa a ser a medida.`
      );
    } catch (err) {
      setCalibrationMessage(err instanceof Error ? err.message : String(err));
    }
  };

  const exportCalibrationSheet = async () => {
    const res = await props.onExportCalibrationSheet();
    setCalibrationMessage(res.message);
  };

  // --- geometria da prévia (percentuais da folha) -----------------------

  const pctX = (mm: number) => `${(mm / state.sheet.widthMm) * 100}%`;
  const pctY = (mm: number) => `${(mm / state.sheet.heightMm) * 100}%`;
  const boxLeft = area.leftMm + (area.widthMm - state.box.widthMm) / 2;

  const overflowStrips: Array<{ left: string; top: string; width: string; height: string }> = [];
  if (hasOverflow(overflow)) {
    const artL = state.leftMm, artT = state.topMm;
    const artR = artL + state.art.widthMm, artB = artT + state.art.heightMm;
    const areaR = area.leftMm + area.widthMm, areaB = area.topMm + area.heightMm;
    if (overflow.left > 0) overflowStrips.push({ left: pctX(artL), top: pctY(artT), width: pctX(overflow.left), height: pctY(state.art.heightMm) });
    if (overflow.right > 0) overflowStrips.push({ left: pctX(areaR), top: pctY(artT), width: pctX(overflow.right), height: pctY(state.art.heightMm) });
    if (overflow.top > 0) overflowStrips.push({ left: pctX(artL), top: pctY(artT), width: pctX(state.art.widthMm), height: pctY(overflow.top) });
    if (overflow.bottom > 0) overflowStrips.push({ left: pctX(artL), top: pctY(areaB), width: pctX(state.art.widthMm), height: pctY(overflow.bottom) });
  }

  return (
    <div
      className="panel modal sk-lib-modal"
      role="dialog"
      aria-modal="true"
      aria-label="Montar em folha A4"
      style={{ maxWidth: 900, width: '94vw', maxHeight: '94vh', overflowY: 'auto' }}
    >
      <h2>Montar em folha A4 — {props.artLabel}</h2>
      <p>
        Posicione a arte na folha A4 e exporte a montagem como um <strong>PSD novo</strong>{' '}
        (<em>{props.artLabel.replace(/\.psd$/i, '')}-montagem-a4.psd</em>), pronto para imprimir a
        100% sem “Ajustar à mídia”. O PSD original nunca é alterado.
      </p>

      <div style={{ display: 'flex', gap: 20, flexWrap: 'wrap', alignItems: 'flex-start' }}>
        {/* Prévia da folha */}
        <div style={{ flex: '0 1 340px', minWidth: 260 }}>
          <div
            ref={sheetRef}
            style={{
              position: 'relative',
              width: '100%',
              aspectRatio: '210 / 297',
              background: '#ffffff',
              border: '1px solid #8a8a8a',
              boxShadow: '0 2px 10px rgba(0,0,0,0.25)',
              margin: '0 auto',
            }}
          >
            {/* Caixa do formato selecionado (referência do encaixe) */}
            <div
              style={{
                position: 'absolute',
                left: pctX(boxLeft),
                top: pctY(area.topMm),
                width: pctX(state.box.widthMm),
                height: pctY(state.box.heightMm),
                border: '1px dashed #b0b0b0',
                pointerEvents: 'none',
              }}
            />
            {/* Área imprimível */}
            <div
              style={{
                position: 'absolute',
                left: pctX(area.leftMm),
                top: pctY(area.topMm),
                width: pctX(area.widthMm),
                height: pctY(area.heightMm),
                border: area.validated ? '1px dashed #2e7d32' : '1px dashed #c9a227',
                pointerEvents: 'none',
              }}
            />
            {/* Arte */}
            <div
              onPointerDown={beginDrag('move')}
              onPointerMove={onDragMove}
              onPointerUp={endDrag}
              style={{
                position: 'absolute',
                left: pctX(state.leftMm),
                top: pctY(state.topMm),
                width: pctX(state.art.widthMm),
                height: pctY(state.art.heightMm),
                outline: '2px solid #2563eb',
                cursor: 'move',
                userSelect: 'none',
                touchAction: 'none',
              }}
            >
              <img
                src={props.artImageUrl}
                alt="Arte do cartaz"
                draggable={false}
                style={{ width: '100%', height: '100%', display: 'block', pointerEvents: 'none' }}
              />
              <div
                onPointerDown={beginDrag('resize')}
                onPointerMove={onDragMove}
                onPointerUp={endDrag}
                title="Redimensionar (proporcional, canto superior esquerdo fixo)"
                style={{
                  position: 'absolute',
                  right: -7,
                  bottom: -7,
                  width: 14,
                  height: 14,
                  background: '#2563eb',
                  border: '2px solid #ffffff',
                  borderRadius: 3,
                  cursor: 'nwse-resize',
                  touchAction: 'none',
                }}
              />
            </div>
            {/* Transbordo para fora da área imprimível */}
            {overflowStrips.map((strip, i) => (
              <div
                key={i}
                style={{
                  position: 'absolute',
                  ...strip,
                  background: 'rgba(220, 38, 38, 0.35)',
                  pointerEvents: 'none',
                }}
              />
            ))}
          </div>
          <p style={{ textAlign: 'center', marginTop: 8 }}>
            Folha A4 (210 × 297 mm) · arte natural {fmt(nat.widthMm)} × {fmt(nat.heightMm)} mm
          </p>
        </div>

        {/* Controles */}
        <div style={{ flex: '1 1 380px', minWidth: 300 }}>
          <fieldset>
            <legend>Formato da arte</legend>
            {(['A6', 'A5'] as ArtFormat[]).map(f => (
              <button
                key={f}
                type="button"
                className="editor-btn subtle"
                aria-pressed={state.artFormat === f}
                style={state.artFormat === f ? { outline: '2px solid #2563eb' } : undefined}
                onClick={() => selectArtFormat(f)}
              >
                {f} ({f === 'A6' ? '105 × 148' : '148 × 210'} mm)
              </button>
            ))}
          </fieldset>

          <fieldset>
            <legend>Modo de escala</legend>
            {(Object.keys(SCALE_MODE_LABELS) as ScaleMode[]).map(mode => (
              <button
                key={mode}
                type="button"
                className="editor-btn subtle"
                aria-pressed={state.scaleMode === mode}
                style={state.scaleMode === mode ? { outline: '2px solid #2563eb' } : undefined}
                onClick={() => selectScaleMode(mode)}
              >
                {SCALE_MODE_LABELS[mode]}
              </button>
            ))}
            <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center', marginLeft: 10 }}>
              <input
                type="checkbox"
                checked={snapEnabled}
                onChange={e => {
                  setSnapEnabled(e.target.checked);
                  persist({ snapEnabled: e.target.checked });
                }}
              />
              Encaixe (snap) de 1 mm
            </label>
          </fieldset>

          <fieldset>
            <legend>Posição e tamanho (mm)</legend>
            <label>
              Esquerda{' '}
              <input
                type="number"
                step={0.1}
                value={Number(state.leftMm.toFixed(1))}
                onChange={e => {
                  const v = parseField(e.target.value);
                  if (v !== null) setState(moveArtTo(state, v, state.topMm, { snapEnabled: false, area }));
                }}
              />
            </label>{' '}
            <label>
              Topo{' '}
              <input
                type="number"
                step={0.1}
                value={Number(state.topMm.toFixed(1))}
                onChange={e => {
                  const v = parseField(e.target.value);
                  if (v !== null) setState(moveArtTo(state, state.leftMm, v, { snapEnabled: false, area }));
                }}
              />
            </label>{' '}
            <label>
              Largura{' '}
              <input
                type="number"
                step={0.1}
                value={Number(state.art.widthMm.toFixed(1))}
                onChange={e => {
                  const v = parseField(e.target.value);
                  if (v !== null && v > 0)
                    setState(
                      resizeArtByCorner(state, v, { snapEnabled: false, area })
                    );
                }}
              />
            </label>{' '}
            <span>Altura {fmt(state.art.heightMm)} mm (proporcional)</span>
          </fieldset>

          <div aria-live="polite">
            <p>
              <strong>Tamanho real ocupado:</strong> {fmt(state.art.widthMm)} × {fmt(state.art.heightMm)} mm ·{' '}
              <strong>Escala:</strong> {fmt(scale.percent)}% · <strong>PPI efetivo:</strong>{' '}
              {Math.round(scale.effectivePpi)}
            </p>
            {scale.upscaled && (
              <p role="alert">
                ⚠ Ampliação além da resolução nativa — PPI efetivo ≈ {Math.round(scale.effectivePpi)}.
                Confira preços e textos pequenos antes de imprimir.
              </p>
            )}
            {area.validated ? (
              <p>
                Área imprimível <strong>validada</strong> por calibração (
                {matchedRecord?.key.printerLabel},{' '}
                {new Date(matchedRecord!.validatedAt).toLocaleDateString('pt-BR')}): margens{' '}
                {fmt(matchedRecord!.marginsMm.top, 1)}/
                {fmt(matchedRecord!.marginsMm.right, 1)}/
                {fmt(matchedRecord!.marginsMm.bottom, 1)}/
                {fmt(matchedRecord!.marginsMm.left, 1)} mm (sup./dir./inf./esq.).
              </p>
            ) : (
              <p role="alert">
                ⚠ <strong>Área imprimível não validada</strong> — a exportação é de teste, sem
                garantia de que a impressão sairá sem corte. Imprima a folha de calibração e salve
                as margens medidas para validar.
              </p>
            )}
            {hasOverflow(overflow) && (
              <p role="alert">
                ⚠ Parte da arte está fora da área imprimível: esquerda {fmt(overflow.left)} mm, topo{' '}
                {fmt(overflow.top)} mm, direita {fmt(overflow.right)} mm, base {fmt(overflow.bottom)}{' '}
                mm. Nada é compensado automaticamente.
              </p>
            )}
            {conflict && (
              <div>
                <p role="alert">
                  <strong>Conflito:</strong> com a área validada, a exportação fica bloqueada até
                  reposicionar a arte ou aceitar um tamanho proporcional menor.
                </p>
                <button
                  type="button"
                  className="editor-btn subtle"
                  onClick={() => setState(acceptSmallerSize(state, area))}
                >
                  Aceitar tamanho proporcional menor
                </button>
              </div>
            )}
          </div>

          <fieldset>
            <legend>Calibração da área imprimível</legend>
            <label>
              Impressora{' '}
              <input
                type="text"
                placeholder="Ex.: EPSON L14150"
                value={printerLabel}
                onChange={e => setPrinterLabel(e.target.value)}
              />
            </label>{' '}
            <label>
              Configurações{' '}
              <input
                type="text"
                value={fingerprint}
                onChange={e => setFingerprint(e.target.value)}
              />
            </label>
            <div>
              Margens medidas com a régua (mm):{' '}
              {(['top', 'right', 'bottom', 'left'] as const).map(side => (
                <label key={side}>
                  {side === 'top' ? 'Sup.' : side === 'right' ? 'Dir.' : side === 'bottom' ? 'Inf.' : 'Esq.'}{' '}
                  <input
                    type="number"
                    step={0.1}
                    min={0}
                    value={marginInputs[side]}
                    onChange={e => setMarginInputs(m => ({ ...m, [side]: e.target.value }))}
                    style={{ width: 64 }}
                  />{' '}
                </label>
              ))}
            </div>
            <button type="button" className="editor-btn subtle" onClick={saveCalibration}>
              Salvar calibração
            </button>{' '}
            <button type="button" className="editor-btn subtle" onClick={exportCalibrationSheet}>
              Exportar folha de calibração
            </button>
            <p>
              A folha de calibração traz réguas nas bordas <strong>e referências internas</strong>{' '}
              (moldura a 10 mm da borda e cruzes a cada 50 mm): mesmo que a impressora corte as
              marcas das bordas, a moldura interna continua mensurável com a régua.
            </p>
            {calibrationMessage && <p aria-live="polite">{calibrationMessage}</p>}
          </fieldset>

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 12 }}>
            <button
              type="button"
              className="editor-btn outline-blue"
              disabled={exporting || Boolean(conflict)}
              onClick={runExport}
            >
              {exporting ? 'Exportando…' : 'Exportar montagem PSD'}
            </button>
            <button type="button" className="editor-btn subtle" onClick={saveConfiguration}>
              Salvar configuração
            </button>
            <button type="button" className="editor-btn subtle" onClick={props.onClose}>
              Fechar
            </button>
          </div>
          {savedNote && <p aria-live="polite">{savedNote}</p>}
          {exportResult && (
            <div aria-live="polite" style={{ marginTop: 10 }}>
              {exportResult.ok ? (
                <>
                  <p>
                    ✅ Montagem exportada: <strong>{exportResult.outputPsdPath}</strong> — camada{' '}
                    {exportResult.layerPx?.width}×{exportResult.layerPx?.height} px em{' '}
                    {exportResult.layerPx?.left},{exportResult.layerPx?.top} px, folha{' '}
                    {exportResult.canvasPx?.width}×{exportResult.canvasPx?.height} px. Imprima a
                    100%, sem “Ajustar à mídia”.
                  </p>
                  {exportResult.areaWarning && (
                    <p role="alert">⚠ Exportação de teste: {exportResult.areaWarning}.</p>
                  )}
                  {exportResult.upscaleWarning && <p role="alert">⚠ {exportResult.upscaleWarning}</p>}
                  {exportResult.printPrep?.positionFallback && exportResult.printPrep.manualSteps && (
                    <p role="alert">⚠ {exportResult.printPrep.manualSteps}</p>
                  )}
                </>
              ) : (
                <p role="alert">❌ {exportResult.error}</p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
