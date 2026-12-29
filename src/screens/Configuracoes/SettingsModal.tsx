import type { PrintMarginsMm } from '../../features/formatos/types';

export interface OperationalSecuritySettings {
  visibility: {
    showAdvancedPrintMargins: boolean;
    showShortcutsOnTiles: boolean;
    showPriceImportShortcut: boolean;
  };
  restriction: {
    lockPrintSettings: boolean;
  };
}

export const DEFAULT_OPERATIONAL_SECURITY: OperationalSecuritySettings = {
  visibility: {
    showAdvancedPrintMargins: true,
    showShortcutsOnTiles: true,
    showPriceImportShortcut: true,
  },
  restriction: {
    lockPrintSettings: false,
  },
};

interface SettingsModalProps {
  open: boolean;
  theme: 'light' | 'dark';
  printerSheetA4: boolean;
  printMarginsMm: PrintMarginsMm;
  autoSaveEnabled: boolean;
  security: OperationalSecuritySettings;
  onClose: () => void;
  onChangeTheme: (next: 'light' | 'dark') => void;
  onChangeMargin: (edge: keyof PrintMarginsMm, value: number) => void;
  onChangeAutoSave: (enabled: boolean) => void;
  onChangeSecurity: (next: OperationalSecuritySettings) => void;
}

export function SettingsModal({
  open,
  theme,
  printerSheetA4,
  printMarginsMm,
  autoSaveEnabled,
  security,
  onClose,
  onChangeTheme,
  onChangeMargin,
  onChangeAutoSave,
  onChangeSecurity,
}: SettingsModalProps) {
  if (!open) return null;

  const printLocked = security.restriction.lockPrintSettings;

  const setVisibility = (
    key: keyof OperationalSecuritySettings['visibility'],
    checked: boolean
  ) => {
    onChangeSecurity({
      ...security,
      visibility: {
        ...security.visibility,
        [key]: checked,
      },
    });
  };

  const setLockPrint = (locked: boolean) => {
    onChangeSecurity({
      ...security,
      restriction: {
        ...security.restriction,
        lockPrintSettings: locked,
      },
    });
  };

  const marginFields: Array<{ key: keyof PrintMarginsMm; label: string }> = [
    { key: 'top', label: 'Superior (mm)' },
    { key: 'bottom', label: 'Inferior (mm)' },
    { key: 'left', label: 'Esquerda (mm)' },
    { key: 'right', label: 'Direita (mm)' },
  ];

  return (
    <div
      className="sk-settings-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="sk-settings-title"
      onClick={onClose}
    >
      <div className="sk-settings-dialog" onClick={e => e.stopPropagation()}>
        <div className="sk-settings-head">
          <div>
            <h2 id="sk-settings-title">Configurações</h2>
            <p>Preferências locais do posto de operação</p>
          </div>
          <button
            type="button"
            className="sk-settings-close"
            onClick={onClose}
            aria-label="Fechar Configurações"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" width="18" height="18" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        <div className="sk-settings-body">
          {/* Coluna Esquerda: Aparência, Impressão, Salvamento */}
          <div className="sk-settings-col">
            <section aria-labelledby="sk-sec-aparencia">
              <h3 id="sk-sec-aparencia" className="sk-settings-sec-title">
                01. Aparência
              </h3>
              <p className="sk-settings-sec-sub">
                Escolha o tema visual da estação de trabalho.
              </p>
              <div className="sk-settings-segment">
                <button
                  type="button"
                  className={`sk-settings-seg-btn ${theme === 'light' ? 'active' : ''}`}
                  aria-pressed={theme === 'light'}
                  onClick={() => onChangeTheme('light')}
                >
                  Tema Claro
                </button>
                <button
                  type="button"
                  className={`sk-settings-seg-btn ${theme === 'dark' ? 'active' : ''}`}
                  aria-pressed={theme === 'dark'}
                  onClick={() => onChangeTheme('dark')}
                >
                  Tema Escuro
                </button>
              </div>
            </section>

            <hr className="sk-settings-divider" />

            <section aria-labelledby="sk-sec-impressao">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <h3 id="sk-sec-impressao" className="sk-settings-sec-title">
                  02. Impressão
                </h3>
                {printLocked && (
                  <span className="sk-settings-lock-label">
                    Bloqueado por restrição
                  </span>
                )}
              </div>

              <div className="sk-settings-row-2">
                <label className="sk-settings-field">
                  <span>Folha física</span>
                  <select value="A4" disabled={printLocked} onChange={() => {}}>
                    <option value="A4">
                      {printerSheetA4 ? 'A4 (210 × 297 mm)' : 'A4 (padrão)'}
                    </option>
                  </select>
                </label>

                <label className="sk-settings-field">
                  <span>Posição na folha</span>
                  <select value="topo-central" disabled={printLocked} onChange={() => {}}>
                    <option value="topo-central">Topo central</option>
                  </select>
                </label>
              </div>

              {security.visibility.showAdvancedPrintMargins ? (
                <div className="sk-settings-row-2">
                  {marginFields.map(({ key, label }) => (
                    <label key={key} className="sk-settings-field">
                      <span>{label}</span>
                      <input
                        type="number"
                        min={0}
                        max={40}
                        step={0.5}
                        disabled={printLocked}
                        value={printMarginsMm[key]}
                        onChange={e => {
                          if (printLocked) return;
                          const num = Number(e.target.value);
                          onChangeMargin(key, Number.isFinite(num) ? Math.max(0, Math.min(40, num)) : 0);
                        }}
                      />
                    </label>
                  ))}
                </div>
              ) : (
                <p className="sk-settings-sec-sub" style={{ marginTop: 10 }}>
                  Margens ocultadas por Visibilidade (os valores ativos são mantidos).
                </p>
              )}
            </section>

            <hr className="sk-settings-divider" />

            <section aria-labelledby="sk-sec-salvamento">
              <h3 id="sk-sec-salvamento" className="sk-settings-sec-title">
                03. Salvamento
              </h3>
              <div className="sk-settings-switch-row">
                <div>
                  <div style={{ fontSize: 12, fontWeight: 600 }}>Recuperação automática</div>
                  <div className="sk-settings-sec-sub">
                    Salva alterações automaticamente para proteger contra fechamentos inesperados.
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={autoSaveEnabled}
                  className={`sk-settings-switch-btn ${autoSaveEnabled ? 'active' : ''}`}
                  onClick={() => onChangeAutoSave(!autoSaveEnabled)}
                >
                  {autoSaveEnabled ? 'Ligada' : 'Desligada'}
                </button>
              </div>
            </section>
          </div>

          {/* Coluna Direita: Segurança Operacional */}
          <div className="sk-settings-col sk-settings-col-right">
            <div>
              <h3 className="sk-settings-sec-title">04. Segurança operacional</h3>
              <p className="sk-settings-sec-sub">
                Separe o que fica visível na tela do que é efetivamente bloqueado.
              </p>
            </div>

            <div className="sk-settings-warning">
              <strong>Aviso:</strong> ocultar controles não é o mesmo que bloquear. As opções de{' '}
              <em>Visibilidade</em> apenas simplificam a interface; para impedir alterações, ative as opções de{' '}
              <em>Restrição</em>.
            </div>

            <div>
              <h4 className="sk-settings-sec-title" style={{ fontSize: 12, marginBottom: 10 }}>
                Visibilidade (mostrar ou ocultar controles avançados)
              </h4>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <label className="sk-settings-check">
                  <input
                    type="checkbox"
                    checked={security.visibility.showAdvancedPrintMargins}
                    onChange={e => setVisibility('showAdvancedPrintMargins', e.target.checked)}
                  />
                  <span>Mostrar margens detalhadas (mm) na seção Impressão</span>
                </label>
                <label className="sk-settings-check">
                  <input
                    type="checkbox"
                    checked={security.visibility.showShortcutsOnTiles}
                    onChange={e => setVisibility('showShortcutsOnTiles', e.target.checked)}
                  />
                  <span>Mostrar atalhos (F1, F2, F4, F6) nos cartões da tela inicial</span>
                </label>
                <label className="sk-settings-check">
                  <input
                    type="checkbox"
                    checked={security.visibility.showPriceImportShortcut}
                    onChange={e => setVisibility('showPriceImportShortcut', e.target.checked)}
                  />
                  <span>Mostrar barra F3 — Importação de Preços na tela inicial</span>
                </label>
              </div>
            </div>

            <hr className="sk-settings-divider" />

            <div>
              <h4 className="sk-settings-sec-title" style={{ fontSize: 12, marginBottom: 10 }}>
                Restrição (bloquear alterações)
              </h4>
              <label className="sk-settings-check">
                <input
                  type="checkbox"
                  checked={printLocked}
                  onChange={e => setLockPrint(e.target.checked)}
                />
                <span>
                  <strong>Bloquear alteração de configurações de impressão</strong>
                  <span className="sk-settings-sec-sub" style={{ display: 'block', marginTop: 2 }}>
                    Desabilita os campos de folha, posição e margens na seção Impressão.
                  </span>
                </span>
              </label>
            </div>
          </div>
        </div>

        <div className="sk-settings-foot">
          <button type="button" className="sk-home-primary-btn" onClick={onClose}>
            Concluir
          </button>
        </div>
      </div>
    </div>
  );
}
