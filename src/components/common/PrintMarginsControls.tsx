import type { PrintMarginsMm } from '../../features/formatos/types';
import {
  hasCustomPrintMargins,
  PRINT_MARGIN_MAX_MM,
  PRINT_MARGIN_MIN_MM,
} from '../../features/formatos/service';

export type PrintMarginsControlsProps = {
  margins: PrintMarginsMm;
  onChange: (side: keyof PrintMarginsMm, value: number) => void;
  onReset: () => void;
  compact?: boolean;
};

const MARGIN_FIELDS: ReadonlyArray<{
  side: keyof PrintMarginsMm;
  label: string;
  ariaLabel: string;
}> = [
  { side: 'top', label: 'Superior', ariaLabel: 'Margem superior da impressora em milímetros' },
  { side: 'bottom', label: 'Inferior', ariaLabel: 'Margem inferior da impressora em milímetros' },
  { side: 'left', label: 'Esquerda', ariaLabel: 'Margem esquerda da impressora em milímetros' },
  { side: 'right', label: 'Direita', ariaLabel: 'Margem direita da impressora em milímetros' },
];

export function PrintMarginsControls({
  margins,
  onChange,
  onReset,
  compact = false,
}: PrintMarginsControlsProps) {
  const active = hasCustomPrintMargins(margins);

  return (
    <div
      className={`sk-print-margins-box ${compact ? 'is-compact' : ''}`}
      role="group"
      aria-label="Margens manuais da impressora em milímetros"
    >
      <div className="sk-print-margins-header">
        <span className="sk-print-margins-title">Margens da Impressora (mm)</span>
        {active && (
          <button
            type="button"
            className="sk-print-margins-reset"
            onClick={onReset}
            title="Zerar todas as margens da impressora para 0 mm"
          >
            Zerar
          </button>
        )}
      </div>

      <div className="sk-print-margins-grid">
        {MARGIN_FIELDS.map(field => (
          <label key={field.side} className="sk-print-margin-field">
            <span className="sk-print-margin-label">{field.label}</span>
            <div className="sk-print-margin-input-wrap">
              <input
                type="number"
                inputMode="decimal"
                className="editor-input sk-print-margin-input sk-tabular"
                min={PRINT_MARGIN_MIN_MM}
                max={PRINT_MARGIN_MAX_MM}
                step={0.5}
                value={margins[field.side]}
                aria-label={field.ariaLabel}
                onChange={e => {
                  const parsed = Number(e.target.value.replace(',', '.'));
                  onChange(field.side, Number.isFinite(parsed) ? parsed : 0);
                }}
              />
              <span className="sk-print-margin-unit" aria-hidden="true">mm</span>
            </div>
          </label>
        ))}
      </div>
    </div>
  );
}
