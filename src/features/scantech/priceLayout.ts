/**
 * priceLayout.ts — fórmulas ÚNICAS de layout de preço, partilhadas pela
 * pré-visualização do editor (importedRenderer) e pela exportação PSD
 * (directExport).
 *
 * Motivo: o editor e a exportação calculavam o tamanho do preço com fórmulas
 * diferentes (pisos de compressão 0,35 vs 0,48, trava de fonte só na prévia,
 * ajuste de largura da caixa só na prévia, fonte da caixa injetada fixa na
 * prévia vs template oficial na exportação). Resultado: o que o editor
 * mostrava não era o que o Photoshop abria — ao aumentar o tamanho no
 * editor, o PSD saía gigante/cortado (8,95) e o preço da caixa invadia o
 * "CAIXA COM 12 UND." (107,40).
 *
 * Regra deste módulo: qualquer fator de escala/compressão aplicado num lado
 * deve ser aplicado (ou espelhado) no outro, usando estas funções. Módulo
 * puro — sem canvas, DOM ou imports de renderer/export para não criar ciclo.
 */

/** Piso único de compressão horizontal do inteiro unitário (prévia e exportação). */
export const MIN_SAFE_HORIZONTAL_SCALE = 0.35;

/** Piso único de compressão horizontal do inteiro da caixa (prévia e exportação). */
export const BOX_WHOLE_MIN_HORIZONTAL_SCALE = 0.45;

/** Piso único da trava vertical de segurança (fator mínimo de encolhimento). */
export const SAFE_PRICE_MIN_FACTOR = 0.55;

/** Canvas do template oficial de caixa (modelo_de_caixa.psd). */
export const BOX_TEMPLATE_CANVAS = { width: 886, height: 1240 };

/**
 * Escala vertical (sy) da camada "46" do template oficial de caixa:
 * transform [3.0076, 0.0229, 0.6221, 4.1506] -> hypot(0.6221, 4.1506).
 * A fonte exportada da caixa injetada é 50 * sy * uniformTextScale.
 */
export const BOX_WHOLE_TEMPLATE_SY = Math.hypot(0.6221204405603605, 4.150557518643443);

/** Largura em unidades de fonte por dígito (métrica Zullia aproximada). */
export function estimateZulliaWidth(text: string, fontSize = 50): number {
  let units = 0;
  for (const ch of text) {
    if (ch === '1') units += 0.36;
    else if (ch === '0') units += 0.58;
    else if (ch === '2' || ch === '3' || ch === '5') units += 0.54;
    else if (ch === '4' || ch === '6' || ch === '9') units += 0.56;
    else if (ch === '7') units += 0.48;
    else if (ch === '8') units += 0.55;
    else units += 0.54;
  }
  return units * fontSize;
}

/**
 * Compressão horizontal única do inteiro (unitário e caixa seguem a mesma
 * regra; só o piso muda). Nunca amplia: retorna 1 quando cabe.
 */
export function computeHorizontalScale(
  unscaledPxWidth: number,
  availableWidth: number,
  minScale: number = MIN_SAFE_HORIZONTAL_SCALE
): number {
  if (!(unscaledPxWidth > availableWidth)) return 1;
  return Math.max(minScale, availableWidth / unscaledPxWidth);
}

/**
 * Fit de largura do inteiro — composição ÚNICA para prévia, exportação
 * individual e exportação em lote, INCLUINDO a ordem das operações com a
 * trava de segurança do obstáculo superior:
 *
 *   1º a trava reduz o preço (fator `safeFactor`);
 *   2º o fit de largura é calculado sobre o texto JÁ REDUZIDO.
 *
 * É a ordem da prévia (que mede o texto com a fonte já encolhida pela
 * trava). As exportações faziam o contrário — fit na fonte cheia e redução
 * depois — e o resultado divergia sempre que os dois ajustes disparavam
 * juntos (preço de 3+ dígitos com obstáculo, ex.: 999,99): a prévia
 * terminava com a largura = largura disponível, a exportação com
 * largura disponível × fator (~21% menor), e o deltaU de recentralização
 * também divergia por ser medido em fontes diferentes.
 *
 * Contrato: `origLocal`/`measuredLocal` são as larguras medidas na fonte
 * CHEIA (sem a trava). A função as reduz por `safeFactor` por dentro —
 * exatamente o que a prévia obtém medindo com a fonte reduzida, pois a
 * medição de texto é linear no tamanho da fonte. O `deltaU` retornado está
 * em unidades locais da fonte REDUZIDA, pronto para
 * `targetTx = e + deltaU * a` com o `a` do transform original, igual à
 * prévia. Quem chama a partir da prévia (que já mede com a fonte reduzida)
 * deve passar as medições reduzidas e NÃO informar `safeFactor`.
 */
export function computeWholeWidthFit(args: {
  origLocal: number;
  measuredLocal: number;
  scaleX: number;
  availableWidth: number;
  safeFactor?: number;
  minScale?: number;
}): { hScale: number; deltaU: number } {
  const f =
    typeof args.safeFactor === 'number' && args.safeFactor > 0 && args.safeFactor < 1
      ? args.safeFactor
      : 1;
  const measuredLocal = args.measuredLocal * f;
  const origLocal = args.origLocal * f;
  const unscaledPxWidth = measuredLocal * args.scaleX;
  const hScale = computeHorizontalScale(unscaledPxWidth, args.availableWidth, args.minScale);
  const deltaU = (origLocal - measuredLocal * hScale) / 2;
  return { hScale, deltaU };
}

/**
 * Ajuste de largura do inteiro da caixa — espelho exato do ramo `boxWhole`
 * da prévia. Retorna o hScale e o deslocamento em unidades locais (deltaU)
 * para recentralizar o texto entre a quantidade e os centavos.
 * (A trava de segurança não se aplica à caixa; só o piso do fit muda.)
 */
export function computeBoxWholeFit(args: {
  measuredLocal: number;
  origLocal: number;
  scaleX: number;
  availBoxW: number;
}): { hScale: number; deltaU: number } {
  return computeWholeWidthFit({
    origLocal: args.origLocal,
    measuredLocal: args.measuredLocal,
    scaleX: args.scaleX,
    availableWidth: args.availBoxW,
    minScale: BOX_WHOLE_MIN_HORIZONTAL_SCALE,
  });
}

/**
 * Compressão horizontal da caixa injetada (template oficial): 3 dígitos
 * usam 0,76 e 4+ dígitos 0,66, aplicados UMA única vez na matriz transform
 * (nunca duplicar em style.horizontalScale).
 */
export function boxWholeHorizontalCompression(digitCount: number): number {
  if (digitCount >= 4) return 0.66;
  if (digitCount === 3) return 0.76;
  return 1;
}

/**
 * Fonte (px) do inteiro da caixa injetada — mesma fórmula dos dois lados:
 * 50 (fontSize do template) * sy do template * escala uniforme do canvas.
 * Antes a prévia usava `canvasH * 0,145` fixo, ~17% menor que a exportação.
 */
export function computeInjectedBoxWholeFontPx(canvasW: number, canvasH: number): number {
  const uniformTextScale = Math.min(
    canvasW / BOX_TEMPLATE_CANVAS.width,
    canvasH / BOX_TEMPLATE_CANVAS.height
  );
  return Math.round(50 * BOX_WHOLE_TEMPLATE_SY * uniformTextScale);
}

/**
 * Calibração das partes SINTETIZADAS da faixa virtual (correção
 * 2026-12-11): sx/sy das matrizes transform das camadas de texto do
 * template oficial da caixa (modelo_caixa.psd, canvas 886×1240,
 * fontSize 50). A faixa virtual antiga usava tamanhos fixos por canvas
 * e escala isotrópica, o que deixava a vírgula ~60% menor que o modelo,
 * o rótulo "CAIXA COM" esticado (+63%) colidindo com o preço e a
 * quantidade achatada. As razões sx/sy abaixo restauram as proporções
 * do modelo; inteiro e fração NÃO mudam (já estavam corretos).
 */
export const BOX_LABEL_TEMPLATE_SX = 0.7639;
export const BOX_LABEL_TEMPLATE_SY = 1.5249;
export const BOX_QUANTITY_TEMPLATE_SX = 1.3995;
export const BOX_QUANTITY_TEMPLATE_SY = 1.9043;
export const BOX_DECIMAL_TEMPLATE_SX = 3.6356;
export const BOX_DECIMAL_TEMPLATE_SY = 3.4505;

/** Compressão horizontal (sx/sy) de cada parte, como no template. */
export const BOX_LABEL_TEMPLATE_HSCALE = BOX_LABEL_TEMPLATE_SX / BOX_LABEL_TEMPLATE_SY;
export const BOX_QUANTITY_TEMPLATE_HSCALE = BOX_QUANTITY_TEMPLATE_SX / BOX_QUANTITY_TEMPLATE_SY;
export const BOX_DECIMAL_TEMPLATE_HSCALE = BOX_DECIMAL_TEMPLATE_SX / BOX_DECIMAL_TEMPLATE_SY;

/**
 * Deslocamento da linha de base de cada parte a partir da linha
 * divisória, como fração da altura do canvas (medido no template:
 * baseline − topo do divisor). Rótulo e quantidade divergiam dos
 * valores fixos antigos (0,058/0,125); a vírgula já coincidia.
 */
export const BOX_LABEL_BASELINE_OFFSET = 0.06587;
export const BOX_QUANTITY_BASELINE_OFFSET = 0.1338;
export const BOX_DECIMAL_BASELINE_OFFSET = 0.13073;

/**
 * Centro horizontal da vírgula da caixa em relação à borda esquerda da
 * régua da fração, como fração da largura do canvas (medido no
 * template: âncora da vírgula − borda esquerda das knots da régua).
 * A vírgula é posicionada pelo CENTRO, como no template.
 */
export const BOX_DECIMAL_CENTER_FROM_RULE_LEFT = 0.02566;

function injectedBoxFontPx(templateSy: number, canvasW: number, canvasH: number): number {
  const uniformTextScale = Math.min(
    canvasW / BOX_TEMPLATE_CANVAS.width,
    canvasH / BOX_TEMPLATE_CANVAS.height
  );
  return Math.round(50 * templateSy * uniformTextScale);
}

/** Fonte (px) do rótulo "CAIXA COM" da faixa virtual injetada. */
export function computeInjectedBoxLabelFontPx(canvasW: number, canvasH: number): number {
  return injectedBoxFontPx(BOX_LABEL_TEMPLATE_SY, canvasW, canvasH);
}

/** Fonte (px) da quantidade ("12 UND.") da faixa virtual injetada. */
export function computeInjectedBoxQuantityFontPx(canvasW: number, canvasH: number): number {
  return injectedBoxFontPx(BOX_QUANTITY_TEMPLATE_SY, canvasW, canvasH);
}

/** Fonte (px) da vírgula da caixa da faixa virtual injetada. */
export function computeInjectedBoxDecimalFontPx(canvasW: number, canvasH: number): number {
  return injectedBoxFontPx(BOX_DECIMAL_TEMPLATE_SY, canvasW, canvasH);
}

/**
 * Trava vertical de segurança: encolhe uniformemente quando o bloco de
 * preço começa antes do obstáculo superior (título/complemento) terminar.
 * Núcleo puro de `computeSafePriceFontSize` — a prévia aplica o fator no
 * fontSize e a exportação o aplica na matriz transform (o tamanho efetivo
 * no Photoshop é fontSize × transform; aplicar nos dois seria escala²).
 */
export function computeSafePriceFactor(args: {
  boundsTop: number;
  boundsBottom: number;
  obstacleBottom: number;
}): number {
  const { boundsTop, boundsBottom, obstacleBottom } = args;
  if (!(obstacleBottom > 0 && boundsTop < obstacleBottom + 16)) return 1;
  const availableH = Math.max(60, boundsBottom - (obstacleBottom + 16));
  const currentH = Math.max(1, boundsBottom - boundsTop);
  if (!(availableH < currentH)) return 1;
  return Math.max(SAFE_PRICE_MIN_FACTOR, availableH / currentH);
}

/**
 * Obstáculo superior do bloco de preço — UMA única varredura para prévia
 * (computeSafePriceFontSize) e exportação (applySafePriceFactorIfAny).
 * Considera TODAS as camadas visíveis que terminam na janela logo acima do
 * preço (ex.: a barrinha/underline sob o título dos PSDs de loja), ignorando
 * fundos de página inteira. Antes a exportação só olhava título/complemento:
 * num PSD com uma camada-obstáculo colada no preço, a prévia encolhia o
 * preço (fator até 0,55) e o PSD exportado saía sem encolher — o caso
 * Amstel 2,79, em que o bloco do preço saía ~26% maior no Photoshop.
 * Título/complemento entram à parte, com a condição própria deles
 * (top < priceBlockTop - 10), igual nos dois lados.
 */
export function computeUpperObstacleBottom(
  layers: Array<{ top: number; bottom: number; visible: boolean }>,
  priceBlockTop: number,
  canvasH: number
): number {
  let maxBottom = 0;
  for (const l of layers) {
    if (!l.visible) continue;
    const layerH = Math.max(0, l.bottom - l.top);
    if (layerH >= canvasH * 0.45) continue; // ignora fundos / molduras de página inteira
    // Só considera obstáculo superior camadas que realmente começam acima da faixa de preço
    if (l.bottom > 80 && l.top < priceBlockTop - 10 && l.bottom <= priceBlockTop + 60) {
      if (l.bottom > maxBottom) maxBottom = l.bottom;
    }
  }
  return maxBottom;
}

/** Obstáculo lateral do inteiro unitário (centavos, vírgula ou traço). */
export interface WholePriceObstacle {
  text: string;
  fontSize: number;
  transform?: [number, number, number, number, number, number] | null;
  /** bounds.left do PSD — só usado quando não há transform. */
  boundsLeft: number;
}

/**
 * Esquerda real de um obstáculo a partir da matriz transform
 * (tx − metade da largura do texto). Nunca usa o bounds.left inflado pelo
 * padding do bitmap legado — foi isso que esmagava o dígito único no teste 18.
 */
export function obstacleRealLeft(o: WholePriceObstacle): number {
  if (o.transform && o.transform.length === 6) {
    const sx = Math.hypot(o.transform[0], o.transform[1]);
    const halfW = (estimateZulliaWidth(o.text, o.fontSize) * sx) / 2;
    const realLeft = o.transform[4] - halfW;
    if (Number.isFinite(realLeft)) return realLeft;
  }
  return o.boundsLeft;
}

/**
 * Limites horizontais do inteiro unitário — UMA única fórmula para prévia
 * (computeWholePriceAdjustment) e exportação (computeAdjustedWholeTransform).
 * Antes cada lado calculava a largura disponível à sua maneira: a prévia
 * usava o bounds.left inflado dos centavos e a exportação usava o maior
 * entre 34% do canvas e o vão — o mesmo preço podia ser comprimido num
 * lado e passar solto no outro.
 */
export function computeWholePriceLimits(args: {
  wholeLeft: number;
  wholeRight: number;
  obstacles: WholePriceObstacle[];
}): { safeLeftLimit: number; safeRightLimit: number; availableWidth: number } {
  const obstacleLefts = args.obstacles
    .map(obstacleRealLeft)
    .filter(left => left > args.wholeLeft + 40);
  const minObstacleLeft = obstacleLefts.length > 0 ? Math.min(...obstacleLefts) : null;
  const safeRightLimit =
    minObstacleLeft !== null
      ? Math.min(minObstacleLeft - 18, Math.max(args.wholeRight, minObstacleLeft - 24))
      : Math.max(args.wholeRight, 555);
  const safeLeftLimit = Math.min(42, Math.max(16, Math.round(args.wholeLeft * 0.5)));
  const availableWidth = Math.max(120, safeRightLimit - safeLeftLimit);
  return { safeLeftLimit, safeRightLimit, availableWidth };
}

// ---------------------------------------------------------------------------
// Geometria de GRUPO do preço nos modos caixa e destaque (correção 2026-12-09).
//
// A prévia (importedRenderer) sempre calculou o layout do grupo a partir dos
// bounds do ARTWORK (a geometria salva no .skcartaz), enquanto a exportação
// recalculava a partir dos bounds PÓS-RENDER do PSD — que mudam a cada
// salvamento, porque o app reaponta a fonte para o PSD já exportado. O
// resultado era um espelho quebrado e não idempotente: no caixa, a base do
// preço saía +61px no PSD e a faixa 87px mais estreita; no destaque, o
// inteiro saía 430–810px acima da prévia. Estas duas funções são a ÚNICA
// fórmula dos dois modos: recebem bounds do artwork e devolvem o layout do
// grupo (centro, escala). Prévia e exportação as consomem sem divergir.
// ---------------------------------------------------------------------------

/** Layout de grupo do preço: mapear cada camada por (centroX, origCenterY) → (centroX, effectiveCenterY) com `scale`. */
export interface GroupPriceLayout {
  centerX: number;
  origCenterY: number;
  effectiveCenterY: number;
  scale: number;
  /** Linha divisória da faixa da caixa (0,821 × altura), usada como teto no caixa. */
  boxDividerY: number;
}

/**
 * Modo caixa: o grupo do preço (inteiro + fração, com vírgula, régua e
 * embalagem mapeados em volta do mesmo pivô) é reduzido para 0,64 e
 * recentrado em 63% da altura, sem invadir o obstáculo superior (título/
 * complemento) nem a faixa da caixa. Fórmula idêntica à que a prévia usa em
 * `getCaixaAdaptedPriceTransform` — os bounds de entrada são os do artwork.
 */
export function computeCaixaGroupLayout(args: {
  canvasW: number;
  canvasH: number;
  /** Topo do vão inteiro+fração nos bounds do artwork. */
  priceTop: number;
  /** Base do vão inteiro+fração nos bounds do artwork. */
  priceBottom: number;
  /** Maior `bounds.bottom` entre título e complemento (bounds do artwork); 0 quando ausentes. */
  obstacleBottom: number;
}): GroupPriceLayout {
  const centerX = args.canvasW / 2;
  const origCenterY = (args.priceTop + args.priceBottom) / 2;
  const boxDividerY = Math.round(args.canvasH * 0.821);
  const targetCenterY = args.canvasH * 0.63;
  const scale = 0.64;
  const scaledHalfH = ((args.priceBottom - args.priceTop) * scale) / 2;
  const safeMinCenterY =
    args.obstacleBottom > 0 ? args.obstacleBottom + scaledHalfH + 15 : args.canvasH * 0.58;
  const maxAllowedCenterY = boxDividerY - scaledHalfH - 12;
  const effectiveCenterY = Math.min(maxAllowedCenterY, Math.max(targetCenterY, safeMinCenterY));
  return { centerX, origCenterY, effectiveCenterY, scale, boxDividerY };
}

/** Razão da divisória da faixa de caixa nos modelos comuns (0,821 × altura). */
export const BOX_DIVIDER_RATIO = 0.821;

/**
 * Divisória da faixa de caixa conforme o modelo: no Scantech vale a
 * geometria G2 (abaixo); nos demais modelos, a razão oficial de sempre.
 * Única fonte da posição da divisória para prévia e exportação.
 */
export function boxDividerYForPosterModel(
  posterModel: string | null | undefined,
  canvasH: number
): number {
  return posterModel === 'scantech'
    ? Math.round(canvasH * SCANTECH_BOX_DIVIDER_RATIO)
    : Math.round(canvasH * BOX_DIVIDER_RATIO);
}

// ---------------------------------------------------------------------------
// Scantech com caixa — geometria G2 "empilhar" (decisão do Lucas pelos
// mockups, 2026-12-22; proposta em scantech-pasta-e-caixa-2026-12-22/).
//
// No canvas Scantech (1178×1770) a faixa de caixa na geometria comum
// (divisória a 0,821H = 1453) ocuparia y≈1453–1770 — exatamente o rodapé
// onde vivem a validade nativa (1599–1695) e a linha dinâmica
// (1682–1754). No G2 a faixa SOBE inteira e a validade fica intacta no
// pé: divisória em 1330 (= 1330/1770 da altura), faixa terminando em
// ≈1617, e o grupo do preço usa o layout de caixa com compressão extra
// de 0,90 (escala 0,64 × 0,90 = 0,576), com o centro travado pela
// divisória G2 usando a meia-altura do grupo SEM a compressão extra —
// é essa a geometria dos mockups aprovados (Amstel: tinta do preço
// 866–1299, folga de ~31px até a divisória).
//
// Compressão adaptativa (achado do caso Achocolatado, aprovado junto):
// se mesmo assim a base do preço (tinta estimada = base dos bounds +
// folga da sombra) ficar a menos de ~20px da divisória, a escala do
// grupo encolhe um pouco mais — em torno do mesmo centro — até abrir a
// folga-alvo. A regra é função só da geometria do preço (topo/base do
// vão), nunca de um produto específico.
//
// TUDO aqui é chaveado por posterModel === 'scantech' em quem chama:
// nenhum valor das fórmulas compartilhadas (caixa/destaque/oferta)
// muda — computeCaixaGroupLayout segue intacta.
// ---------------------------------------------------------------------------

/** Divisória G2 do Scantech: 1330 no canvas de 1770 de altura. */
export const SCANTECH_BOX_DIVIDER_RATIO = 1330 / 1770;

/** Compressão extra do grupo do preço sobre o layout de caixa (mockup G2). */
export const SCANTECH_BOX_EXTRA_SCALE = 0.9;

/** Folga branca mínima entre a base do preço e a divisória G2 (~20px em 1770). */
export const SCANTECH_BOX_MIN_WHITE_GAP_RATIO = 20 / 1770;

/** Piso da compressão adaptativa: abaixo disto o preço viraria ilegível. */
export const SCANTECH_BOX_ADAPTIVE_MIN_SCALE = 0.35;

/**
 * Layout de grupo do preço no Scantech COM caixa (G2): mesma estrutura
 * de computeCaixaGroupLayout (centro-alvo 0,63H, trava do obstáculo
 * superior, trava da divisória), mas com a divisória G2, a trava do
 * centro calculada com a escala do layout de caixa (0,64) e a escala
 * final comprimida por SCANTECH_BOX_EXTRA_SCALE + compressão
 * adaptativa pela folga até a divisória. `boxDividerY` retornado é a
 * divisória G2.
 */
export function computeScantechCaixaGroupLayout(args: {
  canvasW: number;
  canvasH: number;
  /** Topo do vão inteiro+fração nos bounds do artwork. */
  priceTop: number;
  /** Base do vão inteiro+fração nos bounds do artwork. */
  priceBottom: number;
  /** Maior `bounds.bottom` entre título e complemento (bounds do artwork); 0 quando ausentes. */
  obstacleBottom: number;
  /**
   * Quanto a tinta do preço (sombra) ultrapassa a base dos bounds, em
   * unidades do artwork. Padrão medido nas artes reais (Skol ≈18,
   * Achocolatado ≈13): ~1,1% da altura do canvas.
   */
  inkBottomAllowance?: number;
}): GroupPriceLayout {
  const centerX = args.canvasW / 2;
  const origCenterY = (args.priceTop + args.priceBottom) / 2;
  const boxDividerY = Math.round(args.canvasH * SCANTECH_BOX_DIVIDER_RATIO);
  const targetCenterY = args.canvasH * 0.63;
  const baseScale = 0.64;
  // Travas do centro com a meia-altura do layout de caixa (0,64), como
  // no mockup aprovado: a compressão extra (0,90) encolhe o grupo EM
  // TORNO desse centro, abrindo folga dos dois lados.
  const baseHalfH = ((args.priceBottom - args.priceTop) * baseScale) / 2;
  const safeMinCenterY =
    args.obstacleBottom > 0 ? args.obstacleBottom + baseHalfH + 15 : args.canvasH * 0.58;
  const maxAllowedCenterY = boxDividerY - baseHalfH - 12;
  const effectiveCenterY = Math.min(maxAllowedCenterY, Math.max(targetCenterY, safeMinCenterY));

  let scale = baseScale * SCANTECH_BOX_EXTRA_SCALE;
  // Compressão adaptativa: a base da TINTA do preço (bounds + sombra)
  // precisa ficar a pelo menos ~20px (na escala do canvas) da
  // divisória; se não ficar, encolhe o grupo em torno do centro até
  // abrir a folga — com piso de legibilidade.
  const inkAllowance =
    args.inkBottomAllowance ?? Math.max(8, Math.round(args.canvasH * 0.011));
  const inkBottomArt = args.priceBottom + inkAllowance;
  const minGap = Math.max(10, Math.round(args.canvasH * SCANTECH_BOX_MIN_WHITE_GAP_RATIO));
  if (inkBottomArt > origCenterY) {
    const mappedInkBottom = effectiveCenterY + (inkBottomArt - origCenterY) * scale;
    if (mappedInkBottom > boxDividerY - minGap) {
      const maxScale = (boxDividerY - minGap - effectiveCenterY) / (inkBottomArt - origCenterY);
      if (maxScale > 0) {
        scale = Math.min(scale, Math.max(SCANTECH_BOX_ADAPTIVE_MIN_SCALE, maxScale));
      }
    }
  }
  return { centerX, origCenterY, effectiveCenterY, scale, boxDividerY };
}

/**
 * Modo destaque: o grupo do preço (inteiro, fração, vírgula, régua e
 * embalagem) é escalado para preencher a faixa vertical livre entre os
 * textos do topo (já deslocados) e a base útil da página (ou a faixa da
 * caixa, quando ativa). Fórmula idêntica à que a prévia usa em
 * `getDestaqueLayoutTransform` — piso de escala 0,72, tetos 1,28 (destaque
 * puro) e 1,12 (destaque com caixa), altura útil mínima de 24% do canvas.
 * `availTop`/`availBottom` são calculados por quem chama (a prévia usa os
 * textos deslocados; a exportação usa os bounds do artwork deslocados pelo
 * mesmo `topShiftY`).
 */
export function computeDestaqueGroupLayout(args: {
  canvasW: number;
  canvasH: number;
  priceMinX: number;
  priceMaxX: number;
  priceMinY: number;
  priceMaxY: number;
  availTop: number;
  availBottom: number;
  caixaActive: boolean;
}): GroupPriceLayout {
  const centerX = args.canvasW / 2;
  const origCenterY = (args.priceMinY + args.priceMaxY) / 2;
  const priceSpanW = Math.max(1, args.priceMaxX - args.priceMinX);
  const priceSpanH = Math.max(1, args.priceMaxY - args.priceMinY);
  const availH = Math.max(args.canvasH * 0.24, args.availBottom - args.availTop);
  const maxDistFromCenterX = Math.max(
    Math.abs(args.priceMinX - centerX),
    Math.abs(args.priceMaxX - centerX),
    priceSpanW / 2
  );
  const maxScaleByWidth = (args.canvasW * 0.455) / Math.max(1, maxDistFromCenterX);
  const maxScaleByHeight = (availH * 0.92) / priceSpanH;
  const maxAllowedScale = args.caixaActive ? 1.12 : 1.28;
  const scale = Number(
    Math.max(0.72, Math.min(maxAllowedScale, maxScaleByWidth, maxScaleByHeight)).toFixed(3)
  );
  const scaledHalfH = (priceSpanH * scale) / 2;
  const idealCenterY = (args.availTop + args.availBottom) / 2;
  const effectiveCenterY = Math.min(
    args.availBottom - scaledHalfH,
    Math.max(args.availTop + scaledHalfH, idealCenterY)
  );
  return {
    centerX,
    origCenterY,
    effectiveCenterY,
    scale,
    boxDividerY: Math.round(args.canvasH * 0.821),
  };
}

// ---------------------------------------------------------------------------
// Expansão horizontal dos conjuntos de preço (regra aprovada pelo Lucas em
// 2026-12-11; proposta em expansao-horizontal-precos-2026-12-11/).
//
// Problema: com preço curto/médio, o conjunto (inteiro, fração, vírgula,
// traço, unidade e sombra) fica estreito no meio de uma região larga — a
// arte parece vazia e o preço perde protagonismo. A regra amplia o
// conjunto INTEIRO na horizontal até ocupar a fração-alvo da largura da
// sua região, sem tocar na altura, sem encolher nunca e sem ultrapassar o
// teto de distorção do par inteiro/fração medido nas referências aprovadas.
//
// Funções PURAS, sem medição de texto: as entradas são as caixas das
// partes no artwork (bounds/transforms) e as caixas dos obstáculos — os
// mesmos números na prévia e na exportação, para o fator ser idêntico nos
// dois lados (espelho editor = PSD). Quem chama decide SE a regra atua
// (gatilho: edição de dados ou comando explícito) e QUAIS camadas recebem
// o fator; aqui só se calcula o fator e a geometria expandida.
// ---------------------------------------------------------------------------

/** Versão da regra de expansão gravada nos metadados XMP do PSD (v2). */
export const PRICE_EXPANSION_RULE_VERSION = 1;

/** Parâmetros adotados pelo Lucas (2026-12-11). */
export const PRICE_EXPANSION_OCCUPANCY_TARGET = 0.92;
export const PRICE_EXPANSION_MAX_FACTOR = 1.45;
export const PRICE_EXPANSION_DISTORTION_CEILING = 0.95;

export type PriceExpansionBox = {
  left: number;
  top: number;
  right: number;
  bottom: number;
};

export type PriceExpansionPartInput = {
  role: string;
  /** Caixa final da parte (pós-layout de grupo, pré-ajuste manual). */
  box: PriceExpansionBox;
  /**
   * Distorção corrente sx/sy — informada apenas para o par
   * inteiro/fração (é sobre ele que vale o teto); null nas demais partes.
   */
  distortion: number | null;
  /** Ajuste manual vigente na parte: suprime a expansão do conjunto. */
  hasManualAdjustment: boolean;
  visible: boolean;
};

export type PriceExpansionObstacle = PriceExpansionBox & { visible: boolean };

export type PriceGroupExpansionLimitedBy =
  | 'none'
  | 'region'
  | 'absolute-cap'
  | 'distortion'
  | 'already-full'
  | 'suppressed'
  | 'empty';

/** Plano de expansão dos dois conjuntos de um cartaz (principal + caixa). */
export type PriceExpansionPlan = {
  main: PriceGroupExpansion;
  box: PriceGroupExpansion;
  /** A regra foi disparada para o conjunto (edição de dados ou comando). */
  mainTriggered: boolean;
  boxTriggered: boolean;
};

export type PriceGroupExpansion = {
  /** Fator horizontal aplicado ao conjunto (sempre >= 1; 1 = sem expansão). */
  factor: number;
  /** Âncora da expansão: centro horizontal do conjunto (simetria). */
  pivotX: number;
  regionLeft: number;
  regionRight: number;
  groupLeft: number;
  groupRight: number;
  /** Ocupação da região antes/depois (largura do conjunto ÷ largura da região). */
  occupancyBefore: number;
  occupancyAfter: number;
  suppressedByAdjustment: boolean;
  limitedBy: PriceGroupExpansionLimitedBy;
};

const EXPANSION_EPSILON = 1.001;

function isValidExpansionBox(box: PriceExpansionBox): boolean {
  return (
    Number.isFinite(box.left) &&
    Number.isFinite(box.top) &&
    Number.isFinite(box.right) &&
    Number.isFinite(box.bottom) &&
    box.right > box.left &&
    box.bottom > box.top
  );
}

function boxesIntersect(a: PriceExpansionBox, b: PriceExpansionBox): boolean {
  return (
    Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0 &&
    Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0
  );
}

/** Expande uma caixa na horizontal em torno do pivô (altura intocada). */
export function expandBoxAroundPivotX(
  box: PriceExpansionBox,
  factor: number,
  pivotX: number
): PriceExpansionBox {
  if (factor === 1) return { ...box };
  return {
    left: pivotX + (box.left - pivotX) * factor,
    top: box.top,
    right: pivotX + (box.right - pivotX) * factor,
    bottom: box.bottom,
  };
}

/**
 * Expande uma matriz TySh [a,b,c,d,e,f] na horizontal em torno do pivô:
 * a e b (componentes horizontais) escalam pelo fator, c e d ficam — a
 * altura não muda — e a translação e é reposicionada em torno do pivô.
 * Como a sombra do Photoshop deriva do canal alfa da camada, o dx da
 * sombra escala junto e o dy permanece (regra da proposta §2.1).
 */
export function expandTransformAroundPivotX(
  transform: readonly number[],
  factor: number,
  pivotX: number
): [number, number, number, number, number, number] {
  const [a, b, c, d, e, f] = transform;
  return [a * factor, b * factor, c, d, pivotX + (e - pivotX) * factor, f];
}

/** Distorção sx/sy de uma matriz TySh; null quando a matriz não é utilizável. */
export function transformDistortion(
  transform: readonly number[] | null | undefined
): number | null {
  if (!transform || transform.length < 4) return null;
  const sx = Math.hypot(transform[0], transform[1]);
  const sy = Math.hypot(transform[2], transform[3]);
  if (!Number.isFinite(sx) || !Number.isFinite(sy) || sy <= 0) return null;
  return sx / sy;
}

/**
 * Calcula a expansão de UM conjunto de preço (principal ou da caixa).
 *
 * Região: margens da página + obstáculos visíveis fora do conjunto que
 * cruzam a faixa vertical do conjunto, com respiro mínimo entre o
 * conjunto expandido e cada obstáculo. Fundos de página inteira não são
 * obstáculos. Fator = min(região, teto absoluto, teto de distorção),
 * sempre >= 1 — a regra NUNCA encolhe. Ao final, uma verificação
 * geométrica reduz o fator em passos de 5% se alguma parte expandida
 * invadir um obstáculo que não a invadia antes.
 */
export function computePriceGroupExpansion(args: {
  canvasW: number;
  parts: PriceExpansionPartInput[];
  obstacles: PriceExpansionObstacle[];
  occupancyTarget?: number;
  maxFactor?: number;
  distortionCeiling?: number;
  /** Margem lateral da página como fração da largura (padrão 4%). */
  pageMarginRatio?: number;
  /** Respiro mínimo entre o conjunto expandido e um obstáculo, em px. */
  breathPx?: number;
}): PriceGroupExpansion {
  const occupancyTarget = args.occupancyTarget ?? PRICE_EXPANSION_OCCUPANCY_TARGET;
  const maxFactor = args.maxFactor ?? PRICE_EXPANSION_MAX_FACTOR;
  const distortionCeiling = args.distortionCeiling ?? PRICE_EXPANSION_DISTORTION_CEILING;
  const pageMargin = Math.round(args.canvasW * (args.pageMarginRatio ?? 0.04));
  const breath = args.breathPx ?? Math.max(16, Math.round(args.canvasW * 0.02));

  const parts = args.parts.filter(part => part.visible && isValidExpansionBox(part.box));
  if (parts.length === 0) {
    return {
      factor: 1,
      pivotX: args.canvasW / 2,
      regionLeft: pageMargin,
      regionRight: args.canvasW - pageMargin,
      groupLeft: 0,
      groupRight: 0,
      occupancyBefore: 0,
      occupancyAfter: 0,
      suppressedByAdjustment: false,
      limitedBy: 'empty',
    };
  }

  const groupLeft = Math.min(...parts.map(part => part.box.left));
  const groupRight = Math.max(...parts.map(part => part.box.right));
  const groupTop = Math.min(...parts.map(part => part.box.top));
  const groupBottom = Math.max(...parts.map(part => part.box.bottom));
  const pivotX = (groupLeft + groupRight) / 2;
  const groupWidth = Math.max(1, groupRight - groupLeft);

  // Obstáculos úteis: visíveis, com caixa válida, fora da faixa de fundo
  // de página (camada que cobre a página inteira não limita a região).
  const obstacles = args.obstacles.filter(obstacle => {
    if (!obstacle.visible || !isValidExpansionBox(obstacle)) return false;
    const w = obstacle.right - obstacle.left;
    const h = obstacle.bottom - obstacle.top;
    if (w >= args.canvasW * 0.9 && h >= args.canvasW * 0.45) return false;
    return true;
  });

  let regionLeft = pageMargin;
  let regionRight = args.canvasW - pageMargin;
  for (const obstacle of obstacles) {
    const overlapsBand = obstacle.bottom > groupTop && obstacle.top < groupBottom;
    if (!overlapsBand) continue;
    if (obstacle.right <= groupLeft) {
      regionLeft = Math.max(regionLeft, obstacle.right + breath);
    } else if (obstacle.left >= groupRight) {
      regionRight = Math.min(regionRight, obstacle.left - breath);
    }
  }
  if (regionRight - regionLeft < groupWidth) {
    // Região degenerada (obstáculos colados no conjunto): sem expansão.
    regionLeft = Math.min(regionLeft, groupLeft);
    regionRight = Math.max(regionRight, groupRight);
  }
  const regionWidth = Math.max(1, regionRight - regionLeft);
  const occupancyBefore = groupWidth / regionWidth;

  const base: PriceGroupExpansion = {
    factor: 1,
    pivotX,
    regionLeft,
    regionRight,
    groupLeft,
    groupRight,
    occupancyBefore,
    occupancyAfter: occupancyBefore,
    suppressedByAdjustment: false,
    limitedBy: 'none',
  };

  // Ajuste manual em qualquer parte suprime o conjunto inteiro: o
  // operador já dimensionou/posicionou aquela arte à mão e a expansão
  // automática nunca sobrescreve um ajuste manual (proposta §2.6).
  if (parts.some(part => part.hasManualAdjustment)) {
    return { ...base, suppressedByAdjustment: true, limitedBy: 'suppressed' };
  }

  const targetWidth = regionWidth * occupancyTarget;
  if (groupWidth >= targetWidth) {
    return { ...base, limitedBy: 'already-full' };
  }

  const byRegion = targetWidth / groupWidth;
  const pairDistortions = parts
    .map(part => part.distortion)
    .filter((value): value is number => typeof value === 'number' && value > 0);
  const pairDistortion = pairDistortions.length > 0 ? Math.max(...pairDistortions) : null;
  const byDistortion = pairDistortion ? distortionCeiling / pairDistortion : Number.POSITIVE_INFINITY;

  let factor = Math.min(byRegion, maxFactor, byDistortion);
  let limitedBy: PriceGroupExpansionLimitedBy = 'region';
  if (factor === maxFactor && maxFactor <= byRegion && maxFactor <= byDistortion) {
    limitedBy = 'absolute-cap';
  } else if (factor === byDistortion && byDistortion <= byRegion) {
    limitedBy = 'distortion';
  }
  if (factor < EXPANSION_EPSILON) {
    return { ...base, limitedBy: pairDistortion && byDistortion < EXPANSION_EPSILON ? 'distortion' : 'already-full' };
  }

  // Verificação geométrica final (proposta §3.5): nenhuma parte expandida
  // pode invadir um obstáculo que não invadia antes da expansão. Reduz em
  // passos de 5% até caber; se chegar a 1, o conjunto fica como está.
  const groupBox: PriceExpansionBox = { left: groupLeft, top: groupTop, right: groupRight, bottom: groupBottom };
  const blockers = obstacles.filter(obstacle => !boxesIntersect(groupBox, obstacle));
  let guard = 0;
  while (factor > EXPANSION_EPSILON && guard < 24) {
    const collides = parts.some(part =>
      blockers.some(obstacle => boxesIntersect(expandBoxAroundPivotX(part.box, factor, pivotX), obstacle))
    );
    if (!collides) break;
    factor *= 0.95;
    guard += 1;
  }
  if (factor < EXPANSION_EPSILON) {
    return { ...base, limitedBy };
  }

  return {
    ...base,
    factor,
    occupancyAfter: (groupWidth * factor) / regionWidth,
    limitedBy,
  };
}
