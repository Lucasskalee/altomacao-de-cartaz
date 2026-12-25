/**
 * Contrato de responsabilidades das ações sobre uma arte (Etapa 2,
 * 2026-12-24, plano "Incluir Arte").
 *
 * Antes desta etapa, cada ação (Salvar, Salvar Como, Duplicar, Converter,
 * Exportar, Imprimir) tinha o seu efeito sobre a IDENTIDADE da arte e sobre
 * os ARQUIVOS da biblioteca espalhado pela implementação — foi assim que o
 * "salvar não persiste" (#147) e o "PSD novo órfão" (Etapa 1) nasceram:
 * ninguém tinha escrito, num lugar só, o que cada ação pode e não pode
 * fazer. Este módulo é esse lugar: um contrato puro e testável.
 *
 * As regras que o contrato registra (e os testes da Etapa 2 fixam):
 *
 * - SALVAR atualiza a MESMA arte: mesmo ID persistente, mesmo F7, mesma
 *   identidade na biblioteca. Nunca cria cópia nem troca a identidade em
 *   silêncio. (A conversão de formato ACIONADA pelo salvamento não é
 *   exceção: ela é o item "converter-formato" acontecendo dentro do
 *   salvamento, com confirmação e aviso próprios — desenho de 2026-12-12.)
 * - SALVAR COMO, DUPLICAR e CONVERTER FORMATO criam cópias INDEPENDENTES:
 *   ID persistente novo, identidade própria na biblioteca e nenhuma
 *   referência mutável compartilhada com a origem — a cópia evolui sem
 *   afetar a origem e vice-versa. Para artes de PSD importado, isso inclui
 *   a FONTE: a cópia aponta para o seu próprio PSD (o Salvar Como exporta
 *   um PSD novo e reaponta a fonte; a Duplicar da biblioteca materializa
 *   uma cópia da fonte — ver duplicateArt.ts; a conversão gera um PSD
 *   novo que é a fonte da cópia).
 * - EXPORTAR (PSD/PNG) e IMPRIMIR são SAÍDAS: não gravam nem alteram
 *   arquivos da biblioteca, não criam companion, não mudam identidade,
 *   timestamps ou estado da arte. O único arquivo que uma exportação toca
 *   é o destino que o usuário escolheu para ela.
 * - INCLUIR ARTE é o cadastro de um F7 NOVO a partir de uma arte de
 *   referência: herda a ESTRUTURA da referência (layout, camadas,
 *   transformações, direção de arte) e nasce independente dela (ID novo e,
 *   para PSD importado, uma cópia gerenciada da fonte), com os dados
 *   comerciais SEMPRE do produto de destino. A costura nasceu na Etapa 2;
 *   a ação na biblioteca é a Etapa 3 (includeArt.ts + diálogo na Library).
 *
 * Este módulo é puro (sem React/Tauri) para que o contrato seja testável
 * de forma permanente, como saveFlow.ts faz com os planos de gravação.
 */
import type { Cartaz } from './types';

export type ArtActionKind =
  | 'salvar'
  | 'salvar-como'
  | 'duplicar'
  | 'converter-formato'
  | 'exportar'
  | 'imprimir'
  | 'incluir-arte';

/** Efeito da ação sobre o ID persistente da arte. */
export type ArtIdentityEffect = 'preserva' | 'nova';

/** Efeito da ação sobre os arquivos/identidades da biblioteca. */
export type ArtDiskEffect =
  /** Atualiza os artefatos da própria arte (Salvar). */
  | 'atualiza-a-mesma-arte'
  /** Nasce uma arte nova e independente, com arquivos próprios. */
  | 'cria-copia-independente'
  /** Nenhum arquivo da biblioteca é criado ou alterado (saídas). */
  | 'nenhum'
  /** Nasce o cadastro de um produto (F7) que ainda não tinha esta arte. */
  | 'cria-cadastro-novo';

export type ArtActionContract = {
  kind: ArtActionKind;
  identity: ArtIdentityEffect;
  disk: ArtDiskEffect;
  /** A ação existe para o usuário hoje? */
  implemented: boolean;
};

export const ART_ACTION_CONTRACT: Readonly<Record<ArtActionKind, ArtActionContract>> = Object.freeze({
  salvar: { kind: 'salvar', identity: 'preserva', disk: 'atualiza-a-mesma-arte', implemented: true },
  'salvar-como': { kind: 'salvar-como', identity: 'nova', disk: 'cria-copia-independente', implemented: true },
  duplicar: { kind: 'duplicar', identity: 'nova', disk: 'cria-copia-independente', implemented: true },
  'converter-formato': { kind: 'converter-formato', identity: 'nova', disk: 'cria-copia-independente', implemented: true },
  exportar: { kind: 'exportar', identity: 'preserva', disk: 'nenhum', implemented: true },
  imprimir: { kind: 'imprimir', identity: 'preserva', disk: 'nenhum', implemented: true },
  // Etapa 3 (2026-12-24): a ação na biblioteca — escolher o produto de
  // destino (catálogo DBF, somente leitura), a referência e o formato;
  // substituir os dados comerciais; gravar a arte nova independente
  // (includeArt.ts). F7 de destino que já tem arte BLOQUEIA o cadastro
  // nesta etapa; a versão adicional com UX de conflito é a Etapa 4.
  'incluir-arte': { kind: 'incluir-arte', identity: 'nova', disk: 'cria-cadastro-novo', implemented: true },
});

/**
 * O pedido da ação "Incluir Arte" (costura da Etapa 2, ação da Etapa 3 —
 * ver includeArt.ts): a arte de REFERÊNCIA (de onde vêm layout, camadas,
 * transformações e direção de arte) e os dados do PRODUTO de destino (o
 * F7 novo, vindo do catálogo DBF). Os dados comerciais da referência
 * NUNCA são copiados em silêncio: a implementação substitui cada campo
 * comercial pelos do destino, deixa ausências para preenchimento — e
 * grava a arte nova como cópia independente (contrato acima), sem tocar
 * na referência.
 */
export type IncluirArteRequest = {
  /** Documento da arte de referência (somente leitura para o cadastro). */
  reference: Cartaz;
  /** Dados do produto de destino (nome, F7, preço…), nunca os da referência. */
  targetProduct: Cartaz['product'];
};
