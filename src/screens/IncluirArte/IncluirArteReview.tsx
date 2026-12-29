interface IncluirArteReviewProps {
  onBackHome: () => void;
}

export function IncluirArteReview({ onBackHome }: IncluirArteReviewProps) {
  return (
    <div className="sk-review-screen">
      <div className="sk-review-card">
        <div className="sk-review-meta">
          <span>Skalee Cartaz</span>
          <span aria-hidden="true">·</span>
          <span className="sk-home-review-tag">Em revisão</span>
        </div>
        <h2>Incluir Arte</h2>
        <p>
          Módulo reservado para criar uma nova arte de cartaz a partir de uma referência visual.
        </p>
        <div className="sk-review-note">
          Este fluxo está em construção/revisão e será habilitado em uma etapa posterior sem afetar a operação atual do Editor e da Biblioteca.
        </div>
        <div className="sk-review-actions">
          <button type="button" className="sk-home-primary-btn" onClick={onBackHome}>
            Voltar ao Início
          </button>
          <span className="sk-home-kbd" style={{ opacity: 0.7 }}>
            Esc para voltar
          </span>
        </div>
      </div>
    </div>
  );
}
