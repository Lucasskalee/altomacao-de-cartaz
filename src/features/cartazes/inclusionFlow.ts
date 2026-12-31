/**
 * INCLUIR ARTE — Etapa 4 do módulo (2026-12-31): a CRIAÇÃO da arte nativa
 * a partir da seleção da tela do fluxo (Etapa 3: Produto → Referência →
 * Revisão). Este módulo é a parte PURA da criação — plano, destino e
 * validações de partida; quem abre o Editor, grava e cancela é a fiação
 * do App, reusando as peças existentes:
 *
 * - o plano é o MESMO do Incluir Arte homologado (`planIncludeArt` com
 *   `artKind: 'native'`): clone profundo da referência com ID novo,
 *   marcador de arte nativa, `source.sourcePath` nulo com proveniência
 *   preservada, e os dados comerciais SOMENTE do produto escolhido no
 *   catálogo (`targetProductFromDbf`) — nenhum segundo mecanismo;
 * - o documento planejado abre no Editor como "Nova arte" (em memória,
 *   sem caminho): NADA é gravado até o "Salvar na Biblioteca" do Editor,
 *   que grava no destino calculado aqui com o salvamento que recusa
 *   sobrescrever. Cancelar a inclusão não grava nada — a biblioteca e a
 *   referência ficam intactas;
 * - o destino é a pasta principal da biblioteca, com o nome derivado do
 *   produto (`fileName`, o mesmo slug do diálogo da Biblioteca); se o
 *   nome já existir no índice, ganha sufixo `-2`, `-3`… — nunca
 *   sobrescreve em silêncio, e o nome final é exibido ao usuário na
 *   Revisão e no Editor antes de salvar.
 *
 * A unidade/gramagem NÃO vem do catálogo (o DBF não a traz e nada é
 * derivado da descrição): ela é coletada na Revisão do fluxo, como no
 * diálogo da Biblioteca. Sem ela o documento nem é válido — o
 * validador exige unidade não vazia para serializar/gravar — então a
 * criação a exige, com o campo visível antes de criar.
 */
import type { Cartaz } from './types';
import type { DbfProduct } from '../importacao/types';
import { planIncludeArt, targetProductFromDbf, type IncludeArtPlan } from './includeArt';
import { findCartazesByF7, getF7, type IndexedCartaz } from './f7';
import { fileName } from './validation';

export type { IncludeArtPlan };

/**
 * Valida a partida da criação (a mesma semântica da Etapa A da tela,
 * rechecada no clique de criar porque o índice pode ter mudado):
 * produto com F7 e descrição, F7 livre na biblioteca e a unidade
 * informada na Revisão (sem ela o documento não é serializável).
 */
export function assertInclusionStart(
  product: DbfProduct,
  indexed: IndexedCartaz[],
  unit: string
): void {
  const f7 = getF7(product.f7 ?? '');
  if (!f7) {
    throw new Error('O produto selecionado não tem um F7 válido no catálogo.');
  }
  if (!product.description?.trim()) {
    throw new Error('O produto selecionado não tem descrição no catálogo.');
  }
  if (!unit?.trim()) {
    throw new Error('Informe a unidade/gramagem do produto novo (ex.: 170G, KG, UN).');
  }
  const conflicts = findCartazesByF7(f7, indexed);
  if (conflicts.length > 0) {
    throw new Error(
      `O F7 ${f7} já tem ${conflicts.length} arte(s) na biblioteca (ex.: "${conflicts[0].fileName}"). ` +
        'Nada foi criado.'
    );
  }
}

/**
 * Destino da arte nova: pasta principal da biblioteca + nome derivado do
 * produto, único contra o índice atual (`-2`, `-3`… em caso de colisão
 * de nome — F7 diferente pode gerar o mesmo slug de arquivo).
 */
export function inclusionDestination(
  libraryRoot: string,
  productName: string,
  indexed: IndexedCartaz[]
): string {
  const separator = libraryRoot.includes('\\') ? '\\' : '/';
  const base = fileName(productName).replace(/\.skcartaz$/i, '');
  const taken = new Set(indexed.map(item => item.path.toLowerCase()));
  let candidate = `${libraryRoot}${separator}${base}.skcartaz`;
  for (let n = 2; taken.has(candidate.toLowerCase()); n += 1) {
    candidate = `${libraryRoot}${separator}${base}-${n}.skcartaz`;
  }
  return candidate;
}

/**
 * Plano da arte nativa da Etapa 4: referência + produto do catálogo +
 * unidade informada + destino. Devolve o plano do mecanismo único
 * (documento novo pronto para o Editor + destino); `sourceCopy` é
 * sempre `null` no modo nativo.
 */
export function planNativeInclusion(
  reference: Cartaz,
  product: DbfProduct,
  destinationSkPath: string,
  unit: string
): IncludeArtPlan {
  const target = targetProductFromDbf(product);
  target.unit = unit.trim();
  return planIncludeArt(reference, {
    targetProduct: target,
    destinationSkPath,
    artKind: 'native',
  });
}
