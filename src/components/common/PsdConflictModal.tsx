import { useEffect, useRef, useState } from 'react';
import {
  sanitizePsdFileName,
  suggestAlternatePsdFileName,
  type PsdConflictRequest,
  type PsdConflictResolution,
} from '../../features/psd/exportFileName';

export interface PsdConflictModalProps {
  request: PsdConflictRequest | null;
  onResolve: (resolution: PsdConflictResolution) => void;
}

export function PsdConflictModal({ request, onResolve }: PsdConflictModalProps) {
  const [mode, setMode] = useState<'choose' | 'rename'>('choose');
  const [nameDraft, setNameDraft] = useState('');
  const [applyAll, setApplyAll] = useState(false);
  const [validationError, setValidationError] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!request) return;
    setMode('choose');
    setNameDraft(suggestAlternatePsdFileName(request.currentFileName));
    setApplyAll(false);
    setValidationError('');
  }, [request]);

  useEffect(() => {
    if (!request || mode !== 'rename') return;
    const id = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(id);
  }, [request, mode]);

  useEffect(() => {
    if (!request) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onResolve({ action: 'cancel' });
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [request, onResolve]);

  if (!request) return null;

  const normalizedDraft = sanitizePsdFileName(nameDraft, '');
  const isSameName =
    normalizedDraft.toLowerCase() === sanitizePsdFileName(request.currentFileName).toLowerCase();

  const handleConfirmRename = () => {
    const trimmed = nameDraft.trim().replace(/\.psd$/i, '').trim();
    if (!trimmed) {
      setValidationError('Informe um nome válido para o novo arquivo PSD.');
      return;
    }
    const finalName = sanitizePsdFileName(trimmed);
    if (finalName.toLowerCase() === sanitizePsdFileName(request.currentFileName).toLowerCase()) {
      setValidationError('O novo nome é igual ao arquivo atual. Digite outro nome ou escolha "Substituir".');
      return;
    }
    onResolve({ action: 'rename', newFileName: finalName });
  };

  return (
    <div
      className="modal-backdrop"
      style={{ zIndex: 130 }}
      onMouseDown={e => {
        if (e.target === e.currentTarget) {
          onResolve({ action: 'cancel' });
        }
      }}
    >
      <div
        className="panel modal sk-lib-modal sk-confirm-modal sk-psd-conflict-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="sk-psd-conflict-title"
      >
        <h2 id="sk-psd-conflict-title" className="sk-confirm-title sk-confirm-title--warning">
          {request.isSameAsSource
            ? 'Mesmo arquivo PSD de origem'
            : 'Arquivo PSD já existe no destino'}
        </h2>

        <p className="sk-confirm-description">
          O arquivo <strong>{request.currentFileName}</strong>{' '}
          {request.isSameAsSource
            ? 'é o mesmo arquivo PSD original aberto neste cartaz.'
            : 'já existe na pasta selecionada.'}{' '}
          Escolha se deseja substituir o arquivo existente ou salvar com outro nome.
        </p>

        <div className="sk-modal-note sk-psd-conflict-path" title={request.destinationPath}>
          <span>Destino:</span> <code>{request.destinationPath}</code>
        </div>

        {mode === 'rename' ? (
          <div className="sk-psd-conflict-rename-box">
            <label htmlFor="sk-psd-rename-input" className="sk-psd-conflict-label">
              Novo nome do arquivo PSD:
            </label>
            <input
              ref={inputRef}
              id="sk-psd-rename-input"
              type="text"
              className="editor-input"
              value={nameDraft}
              onChange={e => {
                setNameDraft(e.target.value);
                setValidationError('');
              }}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleConfirmRename();
                }
              }}
              placeholder="Ex.: CERVEJA ANTARCTICA 269ML (2).psd"
            />
            <div className="sk-psd-conflict-preview">
              Será salvo como: <strong>{nameDraft.trim() ? normalizedDraft : '—'}</strong>
            </div>
            {validationError && (
              <div className="sk-psd-conflict-error" role="alert">
                {validationError}
              </div>
            )}
          </div>
        ) : (
          request.allowApplyAll && (
            <label className="sk-psd-conflict-apply-all">
              <input
                type="checkbox"
                checked={applyAll}
                onChange={e => setApplyAll(e.target.checked)}
              />
              <span>Aplicar a mesma decisão para os próximos conflitos deste lote</span>
            </label>
          )
        )}

        <div className="toolbar sk-modal-actions sk-psd-conflict-actions">
          <button
            type="button"
            className="editor-btn subtle"
            onClick={() => onResolve({ action: 'cancel', applyAll })}
          >
            Cancelar
          </button>

          {mode === 'rename' ? (
            <>
              <button
                type="button"
                className="editor-btn subtle"
                onClick={() => {
                  setMode('choose');
                  setValidationError('');
                }}
              >
                Voltar
              </button>
              <button
                type="button"
                className="editor-btn primary"
                disabled={!nameDraft.trim() || isSameName}
                onClick={handleConfirmRename}
              >
                Salvar com novo nome
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="editor-btn subtle"
                onClick={() => setMode('rename')}
              >
                Trocar nome
              </button>
              <button
                type="button"
                className="editor-btn primary sk-confirm-btn--warning"
                onClick={() => onResolve({ action: 'replace', applyAll })}
              >
                Substituir arquivo
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
