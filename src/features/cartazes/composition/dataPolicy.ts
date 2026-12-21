/**
 * N4 — Política de dados do motor de composição (núcleo compartilhado).
 *
 * Regra-mãe (desenho consolidado do piloto Scantech, Requisito 1): nenhum
 * campo exibido num cartaz pode ser inventado pelo sistema nem recuperado
 * de resíduo de arquivo. Todo campo tem fonte oficial declarada, fontes
 * proibidas declaradas e comportamento definido para a ausência de dado
 * confirmado: omitir o campo e sinalizar o item — nunca completar, nunca
 * presumir.
 *
 * Este módulo é puro e NÃO conhece nenhuma modalidade: trabalha só com
 * textos, datas ISO e centavos. Quem consome (perfil/fluxo) é responsável
 * por alimentar apenas fontes oficiais e por aplicar a sinalização.
 */

export type ValidityResolutionSource = 'operator' | 'confirmed-date' | 'none';

export type ValidityResolution = {
  /** Texto final da linha de validade; vazio quando não há dado confirmado. */
  text: string;
  /** De onde o texto veio. 'none' significa: nenhuma linha é desenhada. */
  source: ValidityResolutionSource;
  /** Verdadeiro quando o item precisa ser sinalizado (sem dado confirmado). */
  flagged: boolean;
};

export type ValidityResolutionInput = {
  /** Texto customizado explícito do operador (fonte oficial). */
  customText: string | null | undefined;
  /** Data final confirmada (do item ou global da campanha), ISO yyyy-mm-dd. */
  endDateIso: string | null | undefined;
  /** Data inicial confirmada, quando houver (para formas com intervalo). */
  startDateIso?: string | null | undefined;
  /**
   * Forma/modelo da linha (ex.: o texto da camada VISÍVEL do modelo).
   * É só forma: a data que ela carrega nunca é usada como dado — ela é
   * substituída pela data confirmada via `applyDateToForm`.
   */
  formText: string | null | undefined;
};

/** Aplica a data confirmada à forma da linha (função do consumidor). */
export type ApplyDateToForm = (
  formText: string,
  endDateIso: string,
  startDateIso?: string | null
) => string;

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function isConfirmedIsoDate(value: string | null | undefined): value is string {
  return typeof value === 'string' && ISO_DATE_PATTERN.test(value.trim());
}

/**
 * Resolve o texto da linha de validade seguindo a cadeia de fontes oficiais:
 * texto do operador → data confirmada (item/campanha) aplicada à forma →
 * vazio. NÃO existe degrau de texto fixo: sem fonte confirmada, o resultado
 * é vazio e sinalizado (é a remoção do fallback inventado — inconsistência
 * I6 do desenho).
 */
export function resolveValidityText(
  input: ValidityResolutionInput,
  applyDateToForm: ApplyDateToForm
): ValidityResolution {
  const custom = (input.customText ?? '').trim();
  if (custom) {
    return { text: custom, source: 'operator', flagged: false };
  }
  const endDateIso = (input.endDateIso ?? '').trim();
  if (isConfirmedIsoDate(endDateIso)) {
    const startDateIso = (input.startDateIso ?? '').trim();
    return {
      text: applyDateToForm(input.formText ?? '', endDateIso, startDateIso || null),
      source: 'confirmed-date',
      flagged: false,
    };
  }
  return { text: '', source: 'none', flagged: true };
}

export type ConfirmedTextResolution = {
  /** Texto confirmado, exato; vazio quando não há confirmação. */
  text: string;
  /** Verdadeiro quando o campo ficou vazio por falta de confirmação. */
  flagged: boolean;
};

/**
 * Resolve um campo textual de fonte única confirmada (ex.: descrição do
 * produto vinda da planilha/cadastro ou de confirmação explícita do
 * operador). Texto que só existe em camada oculta de PSD, nome de arquivo
 * ou camada de outro produto NUNCA chega a este resolvedor como
 * `confirmed` — quem chama é responsável por essa barreira. Sem
 * confirmação: campo vazio e sinalizado.
 */
export function resolveConfirmedText(confirmed: string | null | undefined): ConfirmedTextResolution {
  const text = (confirmed ?? '').trim();
  if (text) {
    return { text: confirmed as string, flagged: false };
  }
  return { text: '', flagged: true };
}

export type BoxBandArithmetic =
  | { ok: true }
  | {
      ok: false;
      /** Total que a aritmética produziria — SOMENTE diagnóstico da inconsistência. */
      computedTotalCents: number;
      /** Total vindo do dado — é ele que permanece; nunca é substituído. */
      declaredTotalCents: number;
    };

/**
 * Valida a aritmética da faixa de caixa (quantidade × unitário = total)
 * ANTES de desenhar. Divergência vira inconsistência registrada: esta
 * função nunca "corrige" o total nem completa a quantidade — ela apenas
 * declara a divergência para o item ser sinalizado/bloqueado.
 */
export function validateBoxBandArithmetic(input: {
  quantity: number;
  unitPriceCents: number;
  totalCents: number;
}): BoxBandArithmetic {
  const computedTotalCents = Math.round(input.quantity * input.unitPriceCents);
  if (computedTotalCents === input.totalCents) {
    return { ok: true };
  }
  return { ok: false, computedTotalCents, declaredTotalCents: input.totalCents };
}
