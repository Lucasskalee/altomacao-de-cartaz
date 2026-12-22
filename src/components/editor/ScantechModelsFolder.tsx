import { useCallback, useEffect, useState } from 'react';
import {
  chooseAndSaveScantechModelsFolder,
  loadScantechModelsFolderPath,
  scanScantechModelsFolder,
} from '../../features/scantech/modelFolder';
import type { ScannedPsdEntry } from '../../features/scantech/types';

type Props = {
  /** Abre a arte escolhida como documento Scantech novo (editor.openScantechModelPsd). */
  onOpenModel: (entry: ScannedPsdEntry) => Promise<void>;
  /** Mensagens de status no canal principal do app (setMessage do App). */
  onMessage?: (message: string) => void;
};

function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/**
 * Pasta de modelos do Scantech no editor (Frente 1, 2026-12-22): a
 * pasta configurada é varrida (mesmo scan do Criador F5) e as artes PSD
 * aparecem listadas; clicar numa arte abre um documento Scantech novo
 * com ela. A pasta é configuração SÓ do editor — o F5 mantém a dele.
 */
export function ScantechModelsFolder({ onOpenModel, onMessage }: Props) {
  const [folder, setFolder] = useState<string | null>(() => loadScantechModelsFolderPath());
  const [entries, setEntries] = useState<ScannedPsdEntry[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const refresh = useCallback(async (path: string | null) => {
    if (!path) {
      setEntries([]);
      return;
    }
    setBusy(true);
    setError('');
    try {
      setEntries(await scanScantechModelsFolder(path));
    } catch (ex) {
      setError(String(ex));
      setEntries([]);
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void refresh(folder);
  }, [folder, refresh]);

  const chooseFolder = async () => {
    setBusy(true);
    setError('');
    try {
      const chosen = await chooseAndSaveScantechModelsFolder();
      if (chosen) {
        setFolder(chosen);
        onMessage?.('Pasta de modelos Scantech atualizada.');
      }
    } catch (ex) {
      setError(String(ex));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="sk-scantech-models">
      <div className="sk-scantech-models-head">
        <span className="sk-scantech-models-title">Modelos Scantech da pasta</span>
        <div className="sk-scantech-models-actions">
          {folder && (
            <button type="button" className="subtle" disabled={busy} onClick={() => void refresh(folder)}>
              Atualizar
            </button>
          )}
          <button type="button" className="subtle" disabled={busy} onClick={() => void chooseFolder()}>
            {folder ? 'Trocar pasta' : 'Escolher pasta'}
          </button>
        </div>
      </div>
      {folder ? (
        <>
          <p className="sk-scantech-models-path" title={folder}>
            {folder}
          </p>
          {entries.length > 0 ? (
            <ul className="sk-scantech-models-list">
              {entries.map(entry => (
                <li key={entry.path}>
                  <button
                    type="button"
                    className="sk-scantech-models-item"
                    disabled={busy}
                    title={`Abrir ${entry.name} como modelo Scantech`}
                    onClick={() => void onOpenModel(entry)}
                  >
                    <span className="sk-scantech-models-name">{entry.name}</span>
                    <span className="sk-scantech-models-size">{formatSize(entry.size)}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="sk-scantech-models-empty">
              {busy
                ? 'Varrendo a pasta…'
                : 'Nenhum PSD encontrado nesta pasta. (A varredura roda no aplicativo desktop.)'}
            </p>
          )}
        </>
      ) : (
        <p className="sk-scantech-models-empty">
          Nenhuma pasta configurada. Escolha a pasta onde ficam as artes PSD do Scantech para abri-las
          aqui com um clique, já como documento Scantech.
        </p>
      )}
      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
