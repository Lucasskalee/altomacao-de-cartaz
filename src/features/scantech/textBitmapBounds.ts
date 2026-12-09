/**
 * Limites (bounds) do bitmap de uma camada de texto com matriz afim.
 *
 * Função pura, partilhada pela exportação individual e pela exportação em
 * lote — os dois caminhos renderizam bitmaps exclusivamente via
 * `renderTextLayerToBitmap` (directExport.ts), que delega o cálculo da
 * caixa a esta função. Regra da casa: uma fórmula só para todos os caminhos.
 *
 * Substitui a estimativa antiga, cega à direção da matriz: ela usava apenas
 * os módulos (hypot) de (a,b) e (c,d) com ascent/descent fixos em torno da
 * âncora — com uma rotação manual de 180°, o glifo real se estende para o
 * lado oposto ao reservado e 45–50% dos pixels caíam fora do bitmap gravado
 * (diagnóstico 2026-12-08, caso Achocolatado: dígito "8" a 180°, bounds
 * gravados 0,0,568,1253 contra caixa real y 816–1695). Aqui a caixa nasce da
 * geometria transformada de verdade: os 4 cantos do retângulo local do texto
 * (larguras e métricas reais por linha) mapeados pela matriz completa.
 *
 * NADA aqui normaliza ou descarta transformações manuais: rotação, escala
 * desproporcional, shear e deslocamento entram na matriz e a caixa os segue.
 * O único recorte aplicado é o da PÁGINA (limites do documento), por último —
 * conteúdo fora da página é corte intencional; corte de camada, nunca.
 */

export type TextLineMetrics = {
  /**
   * Intervalo local da TINTA da linha em relação ao ponto de alinhamento do
   * fillText: [−actualBoundingBoxLeft, +actualBoundingBoxRight]. Não é a
   * largura de avanço: fontes display como a Zullia têm bearing negativo e a
   * tinta passa do avanço (no "8" a 50px: tinta 33,0 un. × avanço 28,4 un.).
   */
  left: number;
  right: number;
  /** Extensão local acima da baseline (actualBoundingBoxAscent ou estimativa). */
  ascent: number;
  /** Extensão local abaixo da baseline (actualBoundingBoxDescent ou estimativa). */
  descent: number;
};

export type TransformedTextBitmapBoundsInput = {
  /** Matriz TySh [a, b, c, d, tx, ty] já com todos os ajustes compostos. */
  transform: readonly [number, number, number, number, number, number];
  /** Escalas nativas do Photoshop (style.horizontalScale/verticalScale). */
  hScale: number;
  vScale: number;
  /** Métricas locais por linha, na ordem em que são desenhadas. */
  lines: TextLineMetrics[];
  /** Distância local entre baselines consecutivas (leading efetivo). */
  leading: number;
  /** Sombra projetada em pixels de documento (offset já projetado + blur). */
  shadow?: { dx: number; dy: number; blur: number } | null;
  /** Expansão do traço em pixels de documento (0 quando desabilitado/interno). */
  strokeOutset?: number;
  /** Respiro de antialiasing em pixels de documento (default 2). */
  pad?: number;
  /** Quando informados, a caixa final é limitada à página — só no fim. */
  docWidth?: number;
  docHeight?: number;
};

export type PixelBox = { left: number; top: number; right: number; bottom: number };

export function computeTransformedTextBitmapBounds(
  input: TransformedTextBitmapBoundsInput
): PixelBox {
  const [a, b, c, d, tx, ty] = input.transform;
  const ea = a * input.hScale;
  const eb = b * input.hScale;
  const ec = c * input.vScale;
  const ed = d * input.vScale;

  // Retângulo local do texto (espaço pré-matriz, coordenadas do fillText):
  // x é o intervalo de tinta de cada linha em relação ao ponto de
  // alinhamento; y vai da maior subida da primeira linha à maior descida da
  // última (baselines em idx × leading).
  let lx0 = Number.POSITIVE_INFINITY;
  let lx1 = Number.NEGATIVE_INFINITY;
  let ly0 = Number.POSITIVE_INFINITY;
  let ly1 = Number.NEGATIVE_INFINITY;
  input.lines.forEach((line, idx) => {
    const baseline = idx * input.leading;
    if (line.left < lx0) lx0 = line.left;
    if (line.right > lx1) lx1 = line.right;
    const y0 = baseline - line.ascent;
    const y1 = baseline + line.descent;
    if (y0 < ly0) ly0 = y0;
    if (y1 > ly1) ly1 = y1;
  });
  if (!Number.isFinite(lx0) || !Number.isFinite(ly0)) {
    lx0 = 0;
    lx1 = 0;
    ly0 = 0;
    ly1 = 0;
  }

  // AABB dos 4 cantos transformados pela matriz completa (rotação, shear e
  // escalas negativas incluídos — é isso que a estimativa antiga não fazia).
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const [lx, ly] of [
    [lx0, ly0],
    [lx1, ly0],
    [lx0, ly1],
    [lx1, ly1],
  ] as const) {
    const x = ea * lx + ec * ly + tx;
    const y = eb * lx + ed * ly + ty;
    if (x < left) left = x;
    if (x > right) right = x;
    if (y < top) top = y;
    if (y > bottom) bottom = y;
  }

  // Margem de efeitos: a sombra desloca a tinta (e o blur a espalha) e o
  // traço cresce para fora do glifo. Sem esta margem, escalas grandes
  // cortavam os efeitos nas bordas do bitmap.
  const pad = typeof input.pad === 'number' && input.pad >= 0 ? input.pad : 2;
  let marginLeft = pad;
  let marginRight = pad;
  let marginTop = pad;
  let marginBottom = pad;
  if (input.shadow) {
    const { dx, dy, blur } = input.shadow;
    marginLeft += Math.max(0, -dx) + blur;
    marginRight += Math.max(0, dx) + blur;
    marginTop += Math.max(0, -dy) + blur;
    marginBottom += Math.max(0, dy) + blur;
  }
  if (typeof input.strokeOutset === 'number' && input.strokeOutset > 0) {
    marginLeft += input.strokeOutset;
    marginRight += input.strokeOutset;
    marginTop += input.strokeOutset;
    marginBottom += input.strokeOutset;
  }

  // Arredondar sempre para FORA (a caixa só cresce), e só então limitar à
  // página: o que cai fora do documento é o recorte intencional de página.
  let newLeft = Math.floor(left - marginLeft);
  let newTop = Math.floor(top - marginTop);
  let newRight = Math.ceil(right + marginRight);
  let newBottom = Math.ceil(bottom + marginBottom);
  if (typeof input.docWidth === 'number' && input.docWidth > 0) {
    newLeft = Math.max(0, newLeft);
    newRight = Math.min(input.docWidth, newRight);
  }
  if (typeof input.docHeight === 'number' && input.docHeight > 0) {
    newTop = Math.max(0, newTop);
    newBottom = Math.min(input.docHeight, newBottom);
  }
  return {
    left: newLeft,
    top: newTop,
    right: Math.max(newLeft + 1, newRight),
    bottom: Math.max(newTop + 1, newBottom),
  };
}
