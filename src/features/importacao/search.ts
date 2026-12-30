/**
 * Busca no catálogo DBF (somente leitura) — mecanismo ÚNICO de pesquisa
 * de produtos do Incluir Arte, usado pelo diálogo da Biblioteca
 * (`IncludeArt.tsx`) e pela tela do módulo Incluir Arte da Home
 * (Etapa 3 do módulo, 2026-12-29). Não há segundo mecanismo: quem
 * pesquisa produto do catálogo passa por aqui.
 *
 * A filtragem vivia inline no diálogo da Biblioteca; a extração mantém
 * o comportamento para consulta vazia e para consulta numérica (F7) e
 * corrige o caso degenerado da consulta por texto: o filtro antigo
 * fazia `f7.includes('')` — sempre verdadeiro — quando a consulta não
 * tinha dígitos, devolvendo os primeiros produtos do catálogo em vez
 * dos que casam com a descrição.
 *
 * Regras: só entram produtos COM F7 (é a chave do cadastro); a consulta
 * casa por F7 quando tem dígitos (substring dos dígitos) OU pela
 * descrição (substring, sem caixa). Resultado limitado (padrão 30,
 * como no diálogo).
 */
import type { DbfProduct } from './types';

export function searchDbfProducts(
  products: DbfProduct[],
  query: string,
  limit = 30
): DbfProduct[] {
  const term = query.trim().toLocaleLowerCase('pt-BR');
  const digits = term.replace(/[^0-9]/g, '');
  return products
    .filter(p => p.f7)
    .filter(
      p =>
        !term ||
        (digits.length > 0 && p.f7!.includes(digits)) ||
        p.description.toLocaleLowerCase('pt-BR').includes(term)
    )
    .slice(0, limit);
}
