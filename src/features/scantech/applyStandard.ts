/**
 * Piloto Scantech (profundidade B) — Etapa 3: aplicação do padrão.
 *
 * Consome o núcleo puro de composição (src/features/cartazes/composition/)
 * através do perfil Scantech v1 e produz, para um item do Creator, o
 * CONJUNTO VERSIONADO de ajustes do padrão. O conjunto vive no ITEM
 * (ScantechItem.appliedStandard), nunca dentro da arte: aplicar = calcular
 * e guardar o conjunto; reverter = apagá-lo. A arte original e os ajustes
 * manuais do usuário não são tocados — na montagem do job/prévia, o
 * conjunto entra POR BAIXO dos ajustes manuais (campo a campo, o manual
 * vence), via applyStandardToArtwork.
 *
 * Regras que este módulo NÃO pode violar (decisões fechadas do Lucas,
 * 2026-12-18):
 * - nenhum dado comercial é inventado nem lido de camada oculta: a
 *   descrição exibida é a camada VISÍVEL da própria arte; a validade só
 *   entra com data confirmada (planilha) ou texto do operador — a política
 *   é a do N4 (dataPolicy), já aplicada na view (resolvedValidityText);
 * - a sombra é o vetor FIXADO do perfil (preto 100%; dx 0,027H, dy 0,029H,
 *   blur 0,005H), calculado sobre a altura do inteiro principal;
 * - divergência aritmética da faixa de caixa é AVISO (N6), nunca correção.
 *
 * Medição de tinta (N2): o núcleo recebe áreas; aqui elas são a ÁREA DOS
 * BOUNDS das partes (proxy documentado do piloto — a medição por pixel
 * fica para a homologação visual do Lucas).
 */

import type {
  ImportedArtwork,
  ImportedPricePart,
  PartAdjustment,
} from '../cartazes/types';
import { SCANTECH_PROFILE_V1 } from '../cartazes/composition/profile';
import { composePriceGroup } from '../cartazes/composition/priceGroup';
import { resolveHierarchyScale } from '../cartazes/composition/hierarchy';
import { organizeBlocks, type OrganizerBlock } from '../cartazes/composition/organizer';
import { verifyComposition, type VerifyPlacement } from '../cartazes/composition/verification';
import { validateBoxBandArithmetic } from '../cartazes/composition/dataPolicy';
import type { PsdLayerAdjustmentSpec } from './directExport';
import type { ScantechItem } from './types';

export const SCANTECH_STANDARD_PROFILE_ID = 'scantech-v1' as const;

export type ScantechAppliedStandard = {
  profileId: typeof SCANTECH_STANDARD_PROFILE_ID;
  appliedAt: string;
  /** Ajustes do padrão por layerId (entram por baixo dos manuais). */
  adjustments: Record<string, PsdLayerAdjustmentSpec>;
  /** Vetor de sombra fixado, em px, calculado do H do inteiro principal. */
  shadow: { dx: number; dy: number; blur: number };
  hierarchy: { ratioBefore: number; factor: number; action: 'preserve' | 'scale-brand' };
  /** Degraus da cascata N3 que atuaram sobre a pilha do cabeçalho. */
  organizerSteps: string[];
  /** Avisos objetivos (N6 + organizador). Erros bloqueiam a aplicação. */
  warnings: string[];
};

export type ScantechStandardComputation = {
  standard: ScantechAppliedStandard | null;
  error: string | null;
  warnings: string[];
};

type Bounds = { left: number; top: number; right: number; bottom: number };

const bw = (b: Bounds) => b.right - b.left;
const bh = (b: Bounds) => b.bottom - b.top;
const bcx = (b: Bounds) => (b.left + b.right) / 2;
const bcy = (b: Bounds) => (b.top + b.bottom) / 2;
const round3 = (n: number) => Number(n.toFixed(3));
const round1 = (n: number) => Number(n.toFixed(1));

function findPart(
  parts: ImportedPricePart[] | undefined,
  role: string
): ImportedPricePart | null {
  return parts?.find(p => p.role === role && bw(p.bounds) > 0 && bh(p.bounds) > 0) ?? null;
}

/**
 * Spec que leva a parte dos bounds atuais aos bounds-alvo, na semântica do
 * applyPartAdjustmentToPsdLayer: escala em torno do CENTRO dos bounds
 * originais + translação dx/dy. Devolve null quando o alvo é a identidade.
 */
function specToBounds(
  part: ImportedPricePart,
  target: Bounds
): PsdLayerAdjustmentSpec | null {
  const cur = part.bounds;
  const scaleX = round3(bw(target) / bw(cur));
  const scaleY = round3(bh(target) / bh(cur));
  const dx = Math.round(bcx(target) - bcx(cur));
  const dy = Math.round(bcy(target) - bcy(cur));
  if (dx === 0 && dy === 0 && Math.abs(scaleX - 1) < 0.001 && Math.abs(scaleY - 1) < 0.001) {
    return null;
  }
  return {
    layerId: part.layerId,
    dx,
    dy,
    scale: 1,
    ...(Math.abs(scaleX - 1) >= 0.001 ? { scaleX } : {}),
    ...(Math.abs(scaleY - 1) >= 0.001 ? { scaleY } : {}),
    origBounds: { ...cur },
    origTransform:
      Array.isArray(part.transform) && part.transform.length === 6
        ? ([...part.transform] as [number, number, number, number, number, number])
        : undefined,
  };
}

function withSizeAnchored(
  cur: Bounds,
  opts: { width?: number; height?: number; left?: number; top?: number; cx?: number; bottom?: number }
): Bounds {
  const width = opts.width ?? bw(cur);
  const height = opts.height ?? bh(cur);
  let left = cur.left;
  let top = cur.top;
  if (opts.left !== undefined) left = opts.left;
  else if (opts.cx !== undefined) left = opts.cx - width / 2;
  if (opts.top !== undefined) top = opts.top;
  else if (opts.bottom !== undefined) top = opts.bottom - height;
  return { left, top, right: left + width, bottom: top + height };
}

/**
 * Calcula o conjunto do padrão para um item. Não aplica nada: quem chama
 * decide guardar (aplicar) ou descartar. Erro = aplicação bloqueada
 * (ex.: campo não confirmado seria exibido — disciplina T-D).
 */
export function computeScantechStandard(input: {
  item: ScantechItem;
  artwork: ImportedArtwork;
  resolvedValidityText: string;
  validityConfirmed: boolean;
}): ScantechStandardComputation {
  const { item, artwork, resolvedValidityText, validityConfirmed } = input;
  const profile = SCANTECH_PROFILE_V1;
  const warnings: string[] = [];

  const whole = findPart(artwork.priceParts, 'whole');
  if (!whole) {
    return {
      standard: null,
      error: 'Arte sem camada de inteiro do preço mapeada — o padrão Scantech v1 não se aplica.',
      warnings,
    };
  }
  const H = bh(whole.bounds);
  const fraction = findPart(artwork.priceParts, 'fraction');
  const decimal = findPart(artwork.priceParts, 'decimal');
  const fractionRule = findPart(artwork.priceParts, 'fractionRule');
  const category = findPart(artwork.templateParts, 'category');
  const title = findPart(artwork.templateParts, 'title');
  const complement = findPart(artwork.templateParts, 'complement');
  const packaging = findPart(artwork.templateParts, 'packaging');
  const boxWhole = findPart(artwork.boxParts, 'boxWhole');
  const boxFraction = findPart(artwork.boxParts, 'boxFraction');
  const boxDecimal = findPart(artwork.boxParts, 'boxDecimal');
  const boxFractionRule = findPart(artwork.boxParts, 'boxFractionRule');

  // Alvos por layerId (bounds finais pretendidos); começa como identidade.
  const targets = new Map<string, Bounds>();
  const targetOf = (part: ImportedPricePart) =>
    targets.get(part.layerId) ?? { ...part.bounds };

  // — N1: grupo de preço RG01 (razões + sombra saem do núcleo) —
  const wholeText = (whole.originalText ?? '').replace(/\D/g, '');
  const fractionText = (fraction?.originalText ?? '99').replace(/\D/g, '');
  const group = composePriceGroup({
    wholeHeight: H,
    wholeDigitCount: Math.max(1, wholeText.length),
    fractionDigitCount: Math.max(1, fractionText.length || 2),
    unitKind: packaging?.originalText ?? '',
    hasSeal: false,
  });

  let fractionTarget: Bounds | null = null;
  if (fraction) {
    const s = group.fraction.height / bh(fraction.bounds);
    fractionTarget = withSizeAnchored(fraction.bounds, {
      height: group.fraction.height,
      width: bw(fraction.bounds) * s,
      top: whole.bounds.top,
      left: fraction.bounds.left,
    });
    targets.set(fraction.layerId, fractionTarget);
  }
  if (fractionRule && fraction && fractionTarget) {
    const targetWidth = group.rule.widthRatio * bw(fractionTarget);
    targets.set(
      fractionRule.layerId,
      withSizeAnchored(fractionRule.bounds, {
        width: targetWidth,
        cx: bcx(fractionTarget),
        top: fractionTarget.bottom + (fractionRule.bounds.top - fraction.bounds.bottom),
      })
    );
  }
  if (decimal) {
    const s = group.comma.height / bh(decimal.bounds);
    targets.set(
      decimal.layerId,
      withSizeAnchored(decimal.bounds, {
        height: group.comma.height,
        width: bw(decimal.bounds) * s,
        left: decimal.bounds.left,
        ...(packaging
          ? { top: packaging.bounds.top }
          : { bottom: decimal.bounds.bottom }),
      })
    );
  }

  // — Faixa de caixa: mesmo RG01 sobre o inteiro da faixa; a sombra do
  // total reutiliza o vetor do unitário (comparativos aprovados). —
  let boxFractionTarget: Bounds | null = null;
  if (boxWhole && boxFraction) {
    const boxH = bh(boxWhole.bounds);
    const s = (profile.priceGroup.fractionHeightRatio * boxH) / bh(boxFraction.bounds);
    boxFractionTarget = withSizeAnchored(boxFraction.bounds, {
      height: profile.priceGroup.fractionHeightRatio * boxH,
      width: bw(boxFraction.bounds) * s,
      top: boxWhole.bounds.top,
      left: boxFraction.bounds.left,
    });
    targets.set(boxFraction.layerId, boxFractionTarget);
  }
  if (boxWhole && boxDecimal) {
    const boxH = bh(boxWhole.bounds);
    const s = (profile.priceGroup.commaHeightRatio * boxH) / bh(boxDecimal.bounds);
    targets.set(
      boxDecimal.layerId,
      withSizeAnchored(boxDecimal.bounds, {
        height: profile.priceGroup.commaHeightRatio * boxH,
        width: bw(boxDecimal.bounds) * s,
        left: boxDecimal.bounds.left,
        bottom: boxDecimal.bounds.bottom,
      })
    );
  }
  if (boxFractionRule && boxFraction && boxFractionTarget) {
    targets.set(
      boxFractionRule.layerId,
      withSizeAnchored(boxFractionRule.bounds, {
        width: profile.priceGroup.ruleWidthRatio * bw(boxFractionTarget),
        cx: bcx(boxFractionTarget),
        top: boxFractionTarget.bottom + (boxFractionRule.bounds.top - boxFraction.bounds.bottom),
      })
    );
  }

  // — N2: hierarquia tipo × marca (área dos bounds como proxy de tinta) —
  let hierarchy = { ratioBefore: 0, factor: 1, action: 'preserve' as 'preserve' | 'scale-brand' };
  if (category && title) {
    const typeArea = bw(category.bounds) * bh(category.bounds);
    const brandArea = bw(title.bounds) * bh(title.bounds);
    const res = resolveHierarchyScale({
      typeInkArea: typeArea,
      brandInkArea: brandArea,
      target: profile.hierarchy.target,
      band: profile.hierarchy.band,
    });
    hierarchy = {
      ratioBefore: Number((typeArea / brandArea).toFixed(3)),
      factor: round3(res.factor),
      action: res.action,
    };
    if (res.action === 'scale-brand') {
      const cur = title.bounds;
      targets.set(title.layerId, {
        left: bcx(cur) - (bw(cur) * res.factor) / 2,
        top: bcy(cur) - (bh(cur) * res.factor) / 2,
        right: bcx(cur) + (bw(cur) * res.factor) / 2,
        bottom: bcy(cur) + (bh(cur) * res.factor) / 2,
      });
      warnings.push(
        `Hierarquia: marca escalada ×${round3(res.factor)} (razão tipo÷marca ${hierarchy.ratioBefore} → alvo ${profile.hierarchy.target}).`
      );
    }
  }

  // — N3: cascata do organizador sobre a pilha do cabeçalho (detecção de
  // estouro/violacões; a geometria aplicada é a ancorada de N1/N2 — o
  // organizador NÃO reempilha artes já compostas, regra "preservar o que
  // está bom"). —
  const headerBlocks: OrganizerBlock[] = [];
  if (category) headerBlocks.push({ id: category.layerId, role: 'type', width: bw(category.bounds), height: bh(category.bounds) });
  if (title) {
    const t = targetOf(title);
    headerBlocks.push({ id: title.layerId, role: 'brand', width: bw(t), height: bh(t) });
  }
  if (complement) {
    headerBlocks.push({
      id: complement.layerId,
      role: 'description',
      width: bw(complement.bounds),
      height: bh(complement.bounds),
      condensable: { minDistortion: profile.descriptionMinDistortion },
      breakable: true,
    });
  }
  let organizerSteps: string[] = [];
  if (headerBlocks.length > 0) {
    const organized = organizeBlocks(
      headerBlocks,
      { width: artwork.canvas.width, height: whole.bounds.top, minGap: 24, gap: 48 },
      { floors: profile.floors }
    );
    organizerSteps = organized.stepsApplied;
    for (const v of organized.violations) {
      warnings.push(`Organização: ${v.detail} (${v.blockId}).`);
    }
  }

  // — Specs a partir dos alvos —
  const adjustments: Record<string, PsdLayerAdjustmentSpec> = {};
  const allParts = [
    ...(artwork.priceParts ?? []),
    ...(artwork.templateParts ?? []),
    ...(artwork.boxParts ?? []),
  ];
  for (const part of allParts) {
    const target = targets.get(part.layerId);
    if (!target) continue;
    const spec = specToBounds(part, target);
    if (spec) adjustments[part.layerId] = spec;
  }

  // — N6: verificação sobre os bounds-alvo + política de dados —
  const floorRoleOf = (part: ImportedPricePart): string | undefined =>
    part.role === 'category'
      ? 'type'
      : part.role === 'title'
        ? 'brand'
        : part.role === 'complement'
          ? 'description'
          : part.role === 'whole'
            ? 'whole'
            : undefined;
  const placements: VerifyPlacement[] = allParts.map(part => {
    const t = targetOf(part);
    return {
      id: part.layerId,
      role: floorRoleOf(part),
      x: t.left,
      y: t.top,
      width: bw(t),
      height: bh(t),
    };
  });
  // Aritmética da faixa: quantidade e total vêm dos TEXTOS VISÍVEIS das
  // partes da faixa na arte; o unitário é o preço do item. Divergência é
  // aviso do N6 — nunca correção (Budweiser: 06 × 6,65 = 39,90 confere;
  // o "12" de arquivo/camada oculta nem entra aqui).
  const boxQuantityPart = findPart(artwork.boxParts, 'boxQuantity');
  const boxQuantity = boxQuantityPart
    ? Number.parseInt((boxQuantityPart.originalText ?? '').replace(/\D/g, ''), 10)
    : NaN;
  const boxTotalCents =
    boxWhole && boxFraction
      ? Number.parseInt((boxWhole.originalText ?? '').replace(/\D/g, ''), 10) * 100 +
        Number.parseInt((boxFraction.originalText ?? '').replace(/\D/g, ''), 10)
      : NaN;
  const boxBand =
    boxWhole && Number.isFinite(boxQuantity) && Number.isFinite(boxTotalCents)
      ? validateBoxBandArithmetic({
          quantity: boxQuantity,
          unitPriceCents: item.priceCents,
          totalCents: boxTotalCents,
        })
      : undefined;
  const issues = verifyComposition({
    placements,
    area: { width: artwork.canvas.width, height: artwork.canvas.height },
    floors: profile.floors,
    dataFlags: {
      fields: [
        {
          field: 'validade',
          displayed: resolvedValidityText.trim() !== '',
          confirmed: validityConfirmed,
        },
        {
          // A descrição exibida é a camada VISÍVEL da própria arte
          // (complement) — nunca camada oculta nem texto inventado.
          field: 'descricao',
          displayed: Boolean(complement),
          confirmed: true,
        },
      ],
      ...(boxBand ? { boxBand } : {}),
    },
  });
  // Política de severidade do PILOTO: só "campo não confirmado exibido"
  // bloqueia (disciplina T-D). A divergência da faixa é divergência
  // DECLARADA (decisão do Lucas: sinaliza, nunca corrige nem bloqueia) e
  // os demais achados são avisos — mesmo que o N6 os classifique como
  // erro no seu vocabulário genérico.
  const errors = issues.filter(i => i.kind === 'unconfirmed-field-displayed');
  for (const issue of issues) {
    if (issue.kind !== 'unconfirmed-field-displayed') {
      warnings.push(`Verificação: ${issue.detail}.`);
    }
  }
  if (errors.length > 0) {
    return {
      standard: null,
      error: errors.map(e => e.detail).join(' '),
      warnings,
    };
  }

  return {
    standard: {
      profileId: SCANTECH_STANDARD_PROFILE_ID,
      appliedAt: new Date().toISOString(),
      adjustments,
      shadow: {
        dx: round1(group.shadow.dx),
        dy: round1(group.shadow.dy),
        blur: round1(group.shadow.blur),
      },
      hierarchy,
      organizerSteps,
      warnings,
    },
    error: null,
    warnings,
  };
}

/**
 * Mescla um spec do padrão com o ajuste manual da parte, campo a campo:
 * campo manual PRESENTE vence; os demais vêm do padrão.
 */
export function mergeStandardSpecUnderManual(
  spec: PsdLayerAdjustmentSpec,
  manual: PartAdjustment | undefined
): PartAdjustment {
  const merged: PartAdjustment = {
    dx: spec.dx ?? 0,
    dy: spec.dy ?? 0,
    ...(spec.scale !== undefined ? { scale: spec.scale } : {}),
    ...(spec.scaleX !== undefined ? { scaleX: spec.scaleX } : {}),
    ...(spec.scaleY !== undefined ? { scaleY: spec.scaleY } : {}),
    ...(spec.rotation !== undefined ? { rotation: spec.rotation } : {}),
  };
  if (manual) {
    if (manual.dx !== undefined) merged.dx = manual.dx;
    if (manual.dy !== undefined) merged.dy = manual.dy;
    if (manual.scale !== undefined) merged.scale = manual.scale;
    if (manual.scaleX !== undefined) merged.scaleX = manual.scaleX;
    if (manual.scaleY !== undefined) merged.scaleY = manual.scaleY;
    if (manual.rotation !== undefined) merged.rotation = manual.rotation;
  }
  return merged;
}

/**
 * Arte derivada com o conjunto do padrão mesclado nos ajustes das partes
 * (por baixo dos manuais). A arte original NÃO é mutada; bounds e textos
 * permanecem os originais — só `adjustments` das partes mapeadas muda.
 * Prévia, fila de impressão e job leem a mesma arte derivada.
 */
export function applyStandardToArtwork(
  artwork: ImportedArtwork,
  standard: ScantechAppliedStandard
): ImportedArtwork {
  const mergeParts = (parts: ImportedPricePart[] | undefined) =>
    parts?.map(part => {
      const spec = standard.adjustments[part.layerId];
      if (!spec) return part;
      return { ...part, adjustments: mergeStandardSpecUnderManual(spec, part.adjustments) };
    });
  return {
    ...artwork,
    priceParts: mergeParts(artwork.priceParts) ?? artwork.priceParts,
    templateParts: mergeParts(artwork.templateParts),
    boxParts: mergeParts(artwork.boxParts),
    extraParts: mergeParts(artwork.extraParts),
  };
}
