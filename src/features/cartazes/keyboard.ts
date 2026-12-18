import type { ConfirmDialogRequest } from '../../components/common/ConfirmModal';

const NON_TEXT_INPUT_TYPES = new Set([
  'checkbox',
  'radio',
  'button',
  'submit',
  'reset',
  'range',
  'color',
  'file',
  'image',
]);

/**
 * Returns true only when the event target is an active text-editing control
 * (text inputs, textarea, select, or contentEditable).
 * Checkboxes and radios return false so pressing Delete right after checking
 * a poster in a list triggers the list Delete shortcut as expected.
 */
export function isTextEditingElement(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as HTMLElement;
  const tag = el.tagName?.toLowerCase();
  if (!tag) return false;
  if (tag === 'textarea' || tag === 'select' || el.isContentEditable) {
    return true;
  }
  if (tag === 'input') {
    const inputType = ((el as HTMLInputElement).type || 'text').toLowerCase();
    return !NON_TEXT_INPUT_TYPES.has(inputType);
  }
  return false;
}

/**
 * Returns true when an interactive modal dialog is currently mounted on screen,
 * preventing background list keyboard shortcuts (like Delete) from firing behind it.
 */
export function hasActiveModalDialog(): boolean {
  if (typeof document === 'undefined') return false;
  return Boolean(document.querySelector('[role="dialog"][aria-modal="true"], .modal-backdrop'));
}

export const OPEN_REFERENCE_PSD_SECTIONS = new Set(['editor', 'library']);

/**
 * Returns true when Ctrl+O (or Cmd+O) is pressed on the Editor ("Editor de Cartazes")
 * or Library ("Meus Cartazes") tabs to open a PSD file as an editable reference.
 */
export function isOpenReferencePsdShortcut(
  event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>,
  section: string
): boolean {
  if (!OPEN_REFERENCE_PSD_SECTIONS.has(section)) return false;
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return false;
  return event.key.toLowerCase() === 'o';
}

export type EditorSaveShortcutAction = 'save' | 'save-as';

/**
 * Returns 'save' for Ctrl+S (or Cmd+S) and 'save-as' for Ctrl+Shift+S (or Cmd+Shift+S)
 * when the user is on the Editor de Cartazes tab.
 */
export function getEditorSaveShortcutAction(
  event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>,
  section: string
): EditorSaveShortcutAction | null {
  if (section !== 'editor') return null;
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return null;
  if (event.key.toLowerCase() !== 's') return null;
  return event.shiftKey ? 'save-as' : 'save';
}

/**
 * Builds a clear, high-trust confirmation dialog request before permanently
 * deleting selected posters from disk / library.
 */
export function buildBatchDeleteConfirmation(
  paths: string[],
  resolveLabel: (path: string) => string
): ConfirmDialogRequest {
  const count = paths.length;
  const labels = paths.map(p => resolveLabel(p).trim() || p.split(/[\\/]/).pop() || p);
  const previewLimit = 4;
  const previewNames = labels
    .slice(0, previewLimit)
    .map(name => `"${name}"`)
    .join(', ');
  const overflow = count > previewLimit ? ` e mais ${count - previewLimit}` : '';

  const title =
    count === 1
      ? 'Excluir 1 cartaz permanentemente?'
      : `Excluir ${count} cartazes permanentemente?`;

  const description =
    count === 1
      ? `Deseja excluir permanentemente o cartaz ${previewNames} do disco e da biblioteca?`
      : `Deseja excluir permanentemente os ${count} cartazes selecionados (${previewNames}${overflow})?`;

  return {
    title,
    description,
    note: 'Esta ação remove os arquivos permanentemente do disco e da biblioteca local e não pode ser desfeita.',
    confirmLabel: count === 1 ? 'Excluir permanentemente' : `Excluir ${count} cartazes`,
    cancelLabel: 'Cancelar',
    tone: 'danger',
  };
}

export type BatchQuickFieldKey = 'name' | 'complement' | 'price';

export const BATCH_QUICK_FIELD_ORDER: readonly BatchQuickFieldKey[] = [
  'name',
  'complement',
  'price',
] as const;

export type BatchFieldAvailability = Record<BatchQuickFieldKey, boolean>;

/**
 * Resolves the best enabled field in the batch-edit focus cycle, preferring `preferredField`
 * when available and falling back in order (`name -> complement -> price`).
 */
export function resolveBatchFieldTarget(
  availability: BatchFieldAvailability,
  preferredField?: BatchQuickFieldKey | null
): BatchQuickFieldKey | null {
  if (preferredField && availability[preferredField]) {
    return preferredField;
  }
  for (const key of BATCH_QUICK_FIELD_ORDER) {
    if (availability[key]) return key;
  }
  return null;
}

/**
 * Circularly resolves the next or previous enabled field in `['name', 'complement', 'price']`,
 * automatically skipping fields disabled by the current PSD layout.
 */
export function resolveNextBatchField(
  currentField: BatchQuickFieldKey | null,
  direction: 'next' | 'prev',
  availability: BatchFieldAvailability,
  fallbackField?: BatchQuickFieldKey | null
): BatchQuickFieldKey | null {
  if (!currentField) {
    return resolveBatchFieldTarget(availability, fallbackField);
  }
  const startIndex = BATCH_QUICK_FIELD_ORDER.indexOf(currentField);
  if (startIndex < 0) {
    return resolveBatchFieldTarget(availability, fallbackField);
  }
  const step = direction === 'next' ? 1 : -1;
  const total = BATCH_QUICK_FIELD_ORDER.length;
  for (let offset = 1; offset <= total; offset++) {
    const idx = (startIndex + step * offset + total) % total;
    const candidate = BATCH_QUICK_FIELD_ORDER[idx];
    if (availability[candidate]) {
      return candidate;
    }
  }
  return null;
}

export type BatchFieldArrowContext = {
  isBatchActive: boolean;
  isEditorSection: boolean;
  isSurgicalOpen: boolean;
  hasModalOpen: boolean;
  focusedField: BatchQuickFieldKey | null;
  hasCanvasSelection: boolean;
  isOtherTextFieldFocused: boolean;
};

/**
 * Determines whether an ArrowUp / ArrowDown keypress should cycle focus across
 * `Nome`, `Complemento`, and `Preço` during an active batch-edit session.
 * Left/Right arrows always return null so horizontal text cursor editing stays free.
 */
export function getBatchFieldArrowDirection(
  event: Pick<KeyboardEvent, 'key' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>,
  context: BatchFieldArrowContext
): 'next' | 'prev' | null {
  if (
    !context.isBatchActive ||
    !context.isEditorSection ||
    context.isSurgicalOpen ||
    context.hasModalOpen
  ) {
    return null;
  }
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
    return null;
  }
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
    return null;
  }
  if (context.focusedField) {
    return event.key === 'ArrowDown' ? 'next' : 'prev';
  }
  if (context.isOtherTextFieldFocused || context.hasCanvasSelection) {
    return null;
  }
  return event.key === 'ArrowDown' ? 'next' : 'prev';
}

export type AppSectionId =
  | 'editor'
  | 'library'
  | 'import'
  | 'offers'
  | 'scantech'
  | 'conductor';

export type SectionShortcutKey = 'F1' | 'F2' | 'F3' | 'F4' | 'F5' | 'F6';

export type SectionShortcutConfig = {
  section: AppSectionId;
  key: SectionShortcutKey;
  label: string;
  needsLibraryRefresh?: boolean;
};

export const SECTION_SHORTCUTS: readonly SectionShortcutConfig[] = [
  { section: 'editor', key: 'F1', label: 'Editor de Cartazes' },
  { section: 'library', key: 'F2', label: 'Meus Cartazes', needsLibraryRefresh: true },
  { section: 'import', key: 'F3', label: 'Importação de Preços' },
  { section: 'offers', key: 'F4', label: 'Pastas de Ofertas', needsLibraryRefresh: true },
  { section: 'scantech', key: 'F5', label: 'Criar Cartaz Scantech', needsLibraryRefresh: true },
  { section: 'conductor', key: 'F6', label: 'Condutor de Impressão', needsLibraryRefresh: true },
] as const;

/**
 * Matches unmodified F1–F6 function keys to their corresponding sidebar navigation section.
 * Ignores combinations with Alt/Ctrl/Meta/Shift so OS/browser chords like Alt+F4 or Ctrl+F5 remain untouched.
 */
export function getSectionShortcutTarget(
  event: Pick<KeyboardEvent, 'key' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>
): SectionShortcutConfig | null {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
    return null;
  }
  const normalized = event.key.toUpperCase();
  return SECTION_SHORTCUTS.find(item => item.key === normalized) ?? null;
}

/**
 * Returns true when the unmodified F7 key is pressed to focus the editor's
 * quick product search (replaces the former Ctrl+K binding, at Lucas's
 * request on 2026-12-18). Follows the F1–F6 section-shortcut family: any
 * modifier (Alt/Ctrl/Meta/Shift) disqualifies the event so OS/browser
 * chords remain untouched.
 */
export function isQuickSearchShortcut(
  event: Pick<KeyboardEvent, 'key' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>
): boolean {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
    return false;
  }
  return event.key.toUpperCase() === 'F7';
}

