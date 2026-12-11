import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computePriceGroupExpansion,
  expandBoxAroundPivotX,
  expandTransformAroundPivotX,
  transformDistortion,
  PRICE_EXPANSION_MAX_FACTOR,
  type PriceExpansionPartInput,
} from '../src/features/scantech/priceLayout';
import {
  parseSkaleeMetadataJson,
  SKALEE_PSD_METADATA_VERSION,
} from '../src/features/scantech/skaleePsdMetadata';
import { computeArtworkExpansionPlan } from '../src/components/editor/importedRenderer';
import type { ImportedArtwork, ImportedPricePart } from '../src/features/cartazes/types';

// ============================================================================
// Expansão horizontal dos conjuntos de preço (regra aprovada pelo Lucas em
// 2026-12-11; proposta em expansao-horizontal-precos-2026-12-11/).
// Testes da FÓRMULA pura e do PLANO da prévia com artwork sintético; os
// testes com renderização real (ciclo de idempotência, espelho prévia×PSD
// e a matriz de valores medidos na fonte) vivem em pixelRegression.test.ts
// (P46–P49).
// ============================================================================

const W = 1179;

function part(
  role: string,
  left: number,
  right: number,
  opts: Partial<PriceExpansionPartInput> = {}
): PriceExpansionPartInput {
  return {
    role,
    box: { left, top: 800, right, bottom: 1080 },
    distortion: null,
    hasManualAdjustment: false,
    visible: true,
    ...opts,
  };
}

test('Expansão: teto absoluto de 1,45 quando a região é larga e a distorção permite', () => {
  const plan = computePriceGroupExpansion({
    canvasW: W,
    parts: [part('whole', 430, 610, { distortion: 0.6 }), part('fraction', 625, 745, { distortion: 0.6 })],
    obstacles: [],
  });
  // Região = [47, 1132] (margem de 4%); conjunto = 315px; alvo = 92% de
  // 1085 = 998 → fator pela região 3,17; pela distorção 0,95/0,6 = 1,58;
  // vale o teto absoluto.
  assert.equal(plan.factor, PRICE_EXPANSION_MAX_FACTOR);
  assert.equal(plan.limitedBy, 'absolute-cap');
  assert.ok(Math.abs(plan.occupancyAfter - (315 * 1.45) / 1085) < 0.01);
  assert.equal(plan.pivotX, (430 + 745) / 2);
});

test('Expansão: teto de distorção de 0,95 limita antes da região', () => {
  const plan = computePriceGroupExpansion({
    canvasW: W,
    parts: [part('whole', 240, 700, { distortion: 0.7 }), part('fraction', 715, 940, { distortion: 0.7 })],
    obstacles: [],
  });
  // Conjunto = 700px; pela região: 998/700 = 1,426; pela distorção:
  // 0,95/0,7 = 1,357 → vale a distorção.
  assert.ok(Math.abs(plan.factor - 0.95 / 0.7) < 0.001, `fator=${plan.factor}`);
  assert.equal(plan.limitedBy, 'distortion');
});

test('Expansão: conjunto que já ocupa a região fica com fator 1 (nunca encolhe)', () => {
  const plan = computePriceGroupExpansion({
    canvasW: W,
    parts: [part('whole', 60, 700, { distortion: 0.6 }), part('fraction', 715, 1120, { distortion: 0.6 })],
    obstacles: [],
  });
  assert.equal(plan.factor, 1);
  assert.equal(plan.limitedBy, 'already-full');
  assert.ok(plan.occupancyBefore >= 0.92);
});

test('Expansão: par já acima do teto de distorção não expande (e não encolhe)', () => {
  const plan = computePriceGroupExpansion({
    canvasW: W,
    parts: [part('whole', 430, 610, { distortion: 1.1 }), part('fraction', 625, 745, { distortion: 1.1 })],
    obstacles: [],
  });
  assert.equal(plan.factor, 1);
  assert.equal(plan.limitedBy, 'distortion');
});

test('Expansão: ajuste manual em qualquer parte suprime o conjunto inteiro', () => {
  const plan = computePriceGroupExpansion({
    canvasW: W,
    parts: [
      part('whole', 430, 610, { distortion: 0.6 }),
      part('fraction', 625, 745, { distortion: 0.6, hasManualAdjustment: true }),
    ],
    obstacles: [],
  });
  assert.equal(plan.factor, 1);
  assert.equal(plan.suppressedByAdjustment, true);
  assert.equal(plan.limitedBy, 'suppressed');
});

test('Expansão: obstáculos estreitam a região com respiro mínimo', () => {
  const plan = computePriceGroupExpansion({
    canvasW: W,
    parts: [part('whole', 430, 610, { distortion: 0.6 }), part('fraction', 625, 745, { distortion: 0.6 })],
    obstacles: [
      { left: 40, top: 700, right: 380, bottom: 1200, visible: true },
      { left: 820, top: 700, right: 1140, bottom: 1200, visible: true },
    ],
  });
  // Respiro = max(16, 2% de 1179) = 24 → região [404, 796] (392px);
  // alvo = 92% × 392 = 360,6; conjunto = 315 → fator pela região =
  // 1,145, abaixo do teto absoluto (1,45) e do teto de distorção
  // (0,95/0,6 = 1,58): quem limita é a região.
  assert.equal(plan.regionLeft, 404);
  assert.equal(plan.regionRight, 796);
  assert.ok(Math.abs(plan.factor - (392 * 0.92) / 315) < 0.01, `fator=${plan.factor}`);
  assert.equal(plan.limitedBy, 'region');
});

test('Expansão: verificação geométrica final reduz o fator para não invadir obstáculo', () => {
  // Obstáculo à direita do conjunto, DENTRO da faixa vertical dele mas
  // fora da união: a região pelo respiro vai até 692, porém a fração —
  // a parte mais à direita — cruzaria a borda do obstáculo (716) com o
  // fator cheio; só a verificação final sobre as caixas expandidas das
  // partes enxerga isso e reduz o fator em passos de 5%.
  const plan = computePriceGroupExpansion({
    canvasW: W,
    parts: [part('whole', 400, 580, { distortion: 0.5 }), part('fraction', 595, 700, { distortion: 0.5 })],
    obstacles: [{ left: 716, top: 820, right: 820, bottom: 1000, visible: true }],
  });
  const expandedFractionRight = plan.pivotX + (700 - plan.pivotX) * plan.factor;
  assert.ok(plan.factor > 1, 'ainda deve expandir algo');
  assert.ok(plan.factor < PRICE_EXPANSION_MAX_FACTOR, `fator=${plan.factor}`);
  assert.ok(
    expandedFractionRight <= 716 + 0.001,
    `borda expandida ${expandedFractionRight.toFixed(1)} não pode invadir o obstáculo (716)`
  );
});

test('Expansão: fundo de página inteira não é obstáculo; parte oculta não entra no conjunto', () => {
  const plan = computePriceGroupExpansion({
    canvasW: W,
    parts: [
      part('whole', 430, 610, { distortion: 0.6 }),
      part('fraction', 625, 745, { distortion: 0.6 }),
      part('decimal', 100, 140, { visible: false }),
    ],
    obstacles: [{ left: 0, top: 0, right: 1179, bottom: 1770, visible: true }],
  });
  assert.equal(plan.regionLeft, 47);
  assert.equal(plan.regionRight, 1132);
  assert.equal(plan.groupLeft, 430);
  assert.equal(plan.factor, PRICE_EXPANSION_MAX_FACTOR);
});

test('Expansão: matriz de transform — só a horizontal escala em torno do pivô', () => {
  const t = expandTransformAroundPivotX([2, 0, 0, 4, 100, 50], 1.5, 200);
  assert.deepEqual(t, [3, 0, 0, 4, 50, 50]);
  const box = expandBoxAroundPivotX({ left: 100, top: 10, right: 300, bottom: 90 }, 1.5, 200);
  assert.deepEqual(box, { left: 50, top: 10, right: 350, bottom: 90 });
  assert.equal(transformDistortion([3, 0, 0, 4, 0, 0]), 0.75);
  assert.equal(transformDistortion(null), null);
  assert.equal(transformDistortion([0, 0, 0, 0, 0, 0]), null);
});

// ---- Plano da prévia (computeArtworkExpansionPlan) -------------------------

function syntheticArtwork(overrides: Partial<ImportedArtwork> = {}): ImportedArtwork {
  const pricePart = (
    role: ImportedPricePart['role'],
    layerId: string,
    bounds: ImportedPricePart['bounds'],
    originalText: string,
    distortion = 0.643
  ): ImportedPricePart => ({
    role,
    layerId,
    bounds,
    originalText,
    transform: [distortion * 1.4, 0, 0, 1.4, bounds.left, bounds.bottom],
    color: '#d72502',
  });
  const artwork: ImportedArtwork = {
    kind: 'imported-psd',
    compatibility: 'ready',
    source: { fileName: 'sintetico.psd', sha256: '' },
    canvas: { width: 1179, height: 1770, resolutionPpi: 150, fit: 'contain' },
    staticBackground: '',
    originalPreview: '',
    priceParts: [
      pricePart('whole', '10', { left: 430, top: 800, right: 610, bottom: 1080 }, '4'),
      pricePart('fraction', '11', { left: 625, top: 800, right: 745, bottom: 940 }, '99'),
      pricePart('decimal', '12', { left: 625, top: 960, right: 665, bottom: 1040 }, ','),
      pricePart('fractionRule', '13', { left: 620, top: 945, right: 750, bottom: 960 }, ''),
    ],
    templateParts: [
      {
        role: 'packaging',
        layerId: '14',
        bounds: { left: 680, top: 960, right: 790, bottom: 1040 },
        originalText: 'UN',
        color: '#d72502',
      },
    ],
    layers: [],
    warnings: [],
    posterModel: 'oferta',
    ...overrides,
  } as ImportedArtwork;
  return artwork;
}

test('Plano da prévia: sem edição de dados, nada expande (importação preservada)', () => {
  const plan = computeArtworkExpansionPlan(syntheticArtwork(), undefined, '4', '99');
  assert.ok(plan);
  assert.equal(plan.mainTriggered, false);
  assert.equal(plan.main.factor, 1);
});

test('Plano da prévia: editar o preço dispara a expansão do conjunto', () => {
  const plan = computeArtworkExpansionPlan(syntheticArtwork(), undefined, '21', '98');
  assert.ok(plan);
  assert.equal(plan.mainTriggered, true);
  // Conjunto = 430..790 (360px); região 1085; distorção 0,643 → tetos:
  // região 2,77 / distorção 1,477 / absoluto 1,45 → 1,45.
  assert.equal(plan.main.factor, PRICE_EXPANSION_MAX_FACTOR);
  assert.ok(Math.abs(plan.main.occupancyAfter - (360 * 1.45) / 1085) < 0.01);
});

test('Plano da prévia: comando explícito força a expansão sem edição', () => {
  const plan = computeArtworkExpansionPlan(
    syntheticArtwork(),
    { forcePriceExpansion: true },
    '4',
    '99'
  );
  assert.ok(plan);
  assert.equal(plan.mainTriggered, true);
  assert.equal(plan.main.factor, PRICE_EXPANSION_MAX_FACTOR);
});

test('Plano da prévia: ajuste manual numa parte suprime mesmo com edição de dados', () => {
  const artwork = syntheticArtwork();
  artwork.priceParts = artwork.priceParts.map(part =>
    part.role === 'fraction' ? { ...part, adjustments: { scaleX: 1.3 } } : part
  );
  const plan = computeArtworkExpansionPlan(artwork, undefined, '21', '98');
  assert.ok(plan);
  assert.equal(plan.mainTriggered, true);
  assert.equal(plan.main.factor, 1);
  assert.equal(plan.main.suppressedByAdjustment, true);
});

test('Plano da prévia: modelo Vencimento é congelado (plano nulo)', () => {
  const plan = computeArtworkExpansionPlan(
    syntheticArtwork({ posterModel: 'vencimento' }),
    { forcePriceExpansion: true },
    '21',
    '98'
  );
  assert.equal(plan, null);
});

// ---- Metadados XMP v2 -------------------------------------------------------

test('Metadados v2: registro de expansão válido é aceito; v1 continua legível', () => {
  assert.equal(SKALEE_PSD_METADATA_VERSION, 2);
  const base = {
    app: 'skalee-cartaz',
    appVersion: '0.11.9',
    exportedAt: '2026-12-11T00:00:00.000Z',
    mode: 'oferta',
    page: { width: 1179, height: 1770 },
    fingerprint: 'x',
    parts: [],
  };
  const v1 = parseSkaleeMetadataJson({ ...base, version: 1 });
  assert.equal(v1.status, 'ok');
  const v2 = parseSkaleeMetadataJson({
    ...base,
    version: 2,
    expansion: { ruleVersion: 1, main: 1.45, box: 1 },
  });
  assert.equal(v2.status, 'ok');
  if (v2.status === 'ok') {
    assert.equal(v2.metadata.expansion?.main, 1.45);
    assert.equal(v2.metadata.expansion?.box, 1);
  }
  const invalid = parseSkaleeMetadataJson({
    ...base,
    version: 2,
    expansion: { ruleVersion: 1, main: 0.5, box: 1 },
  });
  assert.equal(invalid.status, 'incompatible');
});
