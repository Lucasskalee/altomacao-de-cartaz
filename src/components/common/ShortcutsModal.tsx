import { useEffect } from 'react';

type ShortcutGroup = {
  title: string;
  items: { keys: string[]; description: string }[];
};

const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    title: 'Navegação (Menu Lateral)',
    items: [
      { keys: ['F1'], description: 'Abrir Editor de Cartazes' },
      { keys: ['F2'], description: 'Abrir Meus Cartazes' },
      { keys: ['F3'], description: 'Abrir Importação de Preços' },
      { keys: ['F4'], description: 'Abrir Pastas de Ofertas' },
      { keys: ['F5'], description: 'Abrir Criar Cartaz Scantech' },
      { keys: ['F6'], description: 'Abrir Condutor de Impressão' },
    ],
  },
  {
    title: 'Editor de Cartazes',
    items: [
      { keys: ['Ctrl', 'K'], description: 'Buscar produto rapidamente na biblioteca pelo nome ou código F7' },
      { keys: ['Ctrl', 'O'], description: 'Abrir pasta/arquivo PSD de referência para editar' },
      { keys: ['Ctrl', 'P'], description: 'Imprimir o cartaz atual no Editor com o formato selecionado (ou Alt+P)' },
      { keys: ['Ctrl', 'S'], description: 'Salvar alterações no cartaz atual' },
      { keys: ['Ctrl', 'Shift', 'S'], description: 'Salvar Como (criar nova cópia com outro nome)' },
      { keys: ['Alt', 'H'], description: 'Abrir ou fechar o histórico de salvamento deste cartaz' },
      { keys: ['G'], description: 'Ativar ou ocultar a grade de alinhamento na prévia' },
      { keys: ['Alt', '→'], description: 'Salvar e ir para o próximo item na edição em lote' },
      { keys: ['Alt', '←'], description: 'Voltar ao item anterior na edição em lote' },
      { keys: ['↑', '↓'], description: 'Na edição em lote, alternar entre Nome, Complemento e Preço com foco travado e texto selecionado' },
    ],
  },
  {
    title: 'Ajuste Fino no Canvas (Números e Textos)',
    items: [
      { keys: ['Clique / Arrastar'], description: 'Clicar em uma camada ou arrastar uma caixa na arte para selecionar várias camadas juntas' },
      { keys: ['Shift', 'Arrastar (camada ativa)'], description: 'Achatar ou esticar só a Largura (L) ou Altura (A) da(s) camada(s) selecionada(s), ou arrastar pelas 4 alças laterais' },
      { keys: ['Shift', 'Clique'], description: 'Adicionar ou remover camadas da seleção múltipla' },
      { keys: ['M'], description: 'Ativar ferramenta de caixa de seleção em qualquer área da arte' },
      { keys: ['Cantos / Rolagem'], description: 'Arrastar qualquer canto da seleção (Shift libera proporção) ou rolar o mouse para redimensionar em grupo' },
      { keys: ['Alça Circular (↻)'], description: 'Arrastar a alça circular da seleção para rotacionar a(s) camada(s) (Shift trava de 15° em 15°)' },
      { keys: ['↑', '↓', '←', '→'], description: 'Mover camada(s) selecionada(s) em 2 px (Shift = 10 px)' },
      { keys: ['+', '-'], description: 'Aumentar ou diminuir escala da(s) camada(s) selecionada(s) (±5%)' },
      { keys: ['Delete'], description: 'Restaurar posição e escala original da(s) camada(s) selecionada(s)' },
    ],
  },
  {
    title: 'Pastas de Oferta & Biblioteca',
    items: [
      { keys: ['Ctrl', 'O'], description: 'Abrir PSD de referência direto no Editor (em Meus Cartazes)' },
      { keys: ['Arrastar'], description: 'Desenhar caixa azul para selecionar múltiplos cartazes (Ctrl/Shift soma)' },
      { keys: ['Shift', 'Clique'], description: 'Selecionar intervalo contínuo de produtos na Pasta de Ofertas' },
      { keys: ['Alt', 'P'], description: 'Imprimir os produtos selecionados na Pasta de Ofertas' },
      { keys: ['Delete'], description: 'Excluir permanentemente cartazes selecionados na Biblioteca ou remover da Pasta de Ofertas (com confirmação)' },
      { keys: ['↑', '↓'], description: 'Navegar pelos cartazes e atualizar a prévia lateral' },
    ],
  },
  {
    title: 'Geral',
    items: [
      { keys: ['?'], description: 'Abrir ou fechar este guia de atalhos de teclado' },
      { keys: ['Esc'], description: 'Fechar modais ou desmarcar camada ativa no canvas' },
    ],
  },
];

export function ShortcutsModal({
  isOpen,
  onClose,
}: {
  isOpen: boolean;
  onClose: () => void;
}) {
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

  if (!isOpen) return null;

  return (
    <div
      className="modal-backdrop"
      onMouseDown={event => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="panel modal sk-lib-modal sk-shortcuts-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Atalhos de teclado do operador"
      >
        <div className="sk-shortcuts-header">
          <div>
            <h2 className="sk-confirm-title">Atalhos de Teclado</h2>
            <p className="sk-confirm-description" style={{ marginBottom: 0 }}>
              Comandos rápidos para agilizar o dia a dia de edição e impressão.
            </p>
          </div>
          <button
            type="button"
            className="editor-btn subtle"
            onClick={onClose}
            aria-label="Fechar guia de atalhos"
          >
            Fechar
          </button>
        </div>

        <div className="sk-shortcuts-grid">
          {SHORTCUT_GROUPS.map(group => (
            <section key={group.title} className="sk-shortcut-group">
              <h3>{group.title}</h3>
              <dl className="sk-shortcut-list">
                {group.items.map((item, index) => (
                  <div key={index} className="sk-shortcut-row">
                    <dt className="sk-shortcut-keys">
                      {item.keys.map((keyLabel, kIdx) => (
                        <span key={kIdx} className="sk-shortcut-key-wrap">
                          {kIdx > 0 && <span className="sk-shortcut-plus">+</span>}
                          <kbd className="sk-kbd">{keyLabel}</kbd>
                        </span>
                      ))}
                    </dt>
                    <dd className="sk-shortcut-desc">{item.description}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
