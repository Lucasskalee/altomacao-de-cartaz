import { test } from 'node:test';
import assert from 'node:assert/strict';
import { composePriceGroup, COMMA_HEIGHT_BAND, FRACTION_HEIGHT_BAND } from '../src/features/cartazes/composition/priceGroup';
import { resolveHierarchyScale } from '../src/features/cartazes/composition/hierarchy';
import { organizeBlocks, type OrganizerBlock } from '../src/features/cartazes/composition/organizer';
import { verifyComposition } from '../src/features/cartazes/composition/verification';
import { SCANTECH_PROFILE_V1, SCANTECH_SHADOW } from '../src/features/cartazes/composition/profile';
import { validateBoxBandArithmetic } from '../src/features/cartazes/composition/dataPolicy';

const approx = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps;

test('N1 — sombra fixada: H=800 → dx 21,6, dy 23,2, blur 4; papéis com/sem sombra', () => {
  const g = composePriceGroup({ wholeHeight: 800, wholeDigitCount: 1, unitKind: 'KG', hasSeal: true });
  assert.ok(approx(g.shadow.dx, 21.6));
  assert.ok(approx(g.shadow.dy, 23.2));
  assert.ok(approx(g.shadow.blur, 4));
  assert.equal(g.shadow.opacity, 1);
  assert.equal(g.shadow.color, '#000000');
  assert.deepEqual([...g.shadowRoles], ['whole', 'fraction', 'comma', 'rule']);
  assert.deepEqual([...g.noShadowRoles], ['unit', 'seal']);
});

test('N1 — fração 0,55, vírgula 0,20 dentro da faixa, traço 0,89, selo 0,36 × aspecto 1,35', () => {
  const g = composePriceGroup({ wholeHeight: 800, wholeDigitCount: 2, fractionDigitCount: 2, unitKind: 'UN', hasSeal: true });
  assert.ok(approx(g.fraction.height, 0.55 * 800));
  assert.ok(g.fraction.heightRatio >= FRACTION_HEIGHT_BAND[0] && g.fraction.heightRatio <= FRACTION_HEIGHT_BAND[1]);
  assert.ok(approx(g.comma.height, 0.2 * 800));
  assert.ok(g.comma.heightRatio >= COMMA_HEIGHT_BAND[0] && g.comma.heightRatio <= COMMA_HEIGHT_BAND[1]);
  assert.ok(approx(g.comma.distortion, 1.1));
  assert.ok(approx(g.rule.width, 0.89 * g.fraction.width));
  assert.equal(g.fraction.topAlignedWith, 'whole');
  assert.equal(g.rule.centeredUnder, 'fraction');
  assert.equal(g.comma.anchor, 'left-of-rule');
  assert.ok(g.seal);
  assert.ok(approx(g.seal.height, 0.36 * 800));
  assert.ok(approx(g.seal.width / g.seal.height, 1.35));
  assert.ok(g.unit.slotWidth >= 0.15 * 800 && g.unit.slotWidth <= 0.27 * 800);
  const noSeal = composePriceGroup({ wholeHeight: 800, wholeDigitCount: 1, unitKind: 'KG', hasSeal: false });
  assert.equal(noSeal.seal, null);
});

test('Perfil Scantech v1 — valores medidos e pisos', () => {
  assert.equal(SCANTECH_PROFILE_V1.hierarchy.target, 1.45);
  assert.deepEqual([...SCANTECH_PROFILE_V1.hierarchy.band], [1.3, 2.1]);
  assert.deepEqual({ ...SCANTECH_PROFILE_V1.floors }, { type: 96, brand: 64, description: 44, whole: 480 });
  assert.equal(SCANTECH_PROFILE_V1.priceGroup.wholeFloorPx, 480);
  assert.equal(SCANTECH_SHADOW.dxRatio, 0.027);
  assert.equal(SCANTECH_SHADOW.dyRatio, 0.029);
  assert.equal(SCANTECH_SHADOW.blurRatio, 0.005);
});

test('N2 — hierarquia: razão 0,14 corrige a marca até o alvo 1,45; 1,65 e 2,07 preservam', () => {
  const low = resolveHierarchyScale({ typeInkArea: 14, brandInkArea: 100, target: 1.45, band: [1.3, 2.1] });
  assert.equal(low.action, 'scale-brand');
  assert.equal(low.inBand, false);
  assert.ok(approx(low.factor, Math.sqrt(0.14 / 1.45), 1e-12));
  assert.ok(approx(low.resultingRatio, 1.45, 1e-9), `resultingRatio=${low.resultingRatio}`);
  for (const ratio of [1.65, 2.07]) {
    const r = resolveHierarchyScale({ typeInkArea: ratio * 100, brandInkArea: 100, target: 1.45, band: [1.3, 2.1] });
    assert.equal(r.action, 'preserve');
    assert.equal(r.factor, 1);
    assert.equal(r.inBand, true);
    assert.ok(approx(r.resultingRatio, ratio));
  }
});

const noOverlap = (placements: { x: number; y: number; width: number; height: number }[]) => {
  for (let i = 0; i < placements.length; i++) for (let j = i + 1; j < placements.length; j++) {
    const a = placements[i], b = placements[j];
    const ox = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
    const oy = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
    assert.ok(!(ox > 0 && oy > 0), 'sem sobreposição');
  }
};

test('N3 — organizador: caso que cabe sem degraus, ancorado pela base', () => {
  const blocks: OrganizerBlock[] = [
    { id: 'tipo', role: 'type', width: 400, height: 100 },
    { id: 'preco', role: 'whole', width: 600, height: 500 },
  ];
  const r = organizeBlocks(blocks, { width: 800, height: 1000, minGap: 10, gap: 20 });
  assert.deepEqual(r.stepsApplied, []);
  assert.deepEqual(r.violations, []);
  noOverlap(r.placements);
  const last = r.placements[r.placements.length - 1];
  assert.equal(last.y + last.height, 1000); // fecha na base
});

test('N3 — organizador: caso que exige condensação da descrição', () => {
  const r = organizeBlocks(
    [{ id: 'desc', role: 'description', width: 1000, height: 50, condensable: { minDistortion: 0.65 } }],
    { width: 800, height: 500, minGap: 10, gap: 20 }
  );
  assert.ok(r.stepsApplied.some(s => s.startsWith('condense')));
  assert.equal(r.placements[0].width, 800);
  assert.ok(approx(r.placements[0].scaleX!, 0.8));
  assert.deepEqual(r.violations, []);
});

test('N3 — organizador: caso que exige quebra em 2 linhas balanceadas', () => {
  const r = organizeBlocks(
    [{ id: 'desc', role: 'description', width: 1000, height: 50, breakable: true }],
    { width: 600, height: 500, minGap: 10, gap: 20 }
  );
  assert.ok(r.stepsApplied.some(s => s.startsWith('break-lines')));
  assert.equal(r.placements[0].width, 500);
  assert.equal(r.placements[0].height, 100);
  assert.equal(r.placements[0].lines, 2);
  assert.deepEqual(r.violations, []);
});

test('N3 — organizador: caso impossível → violação sinalizada e zero sobreposições mesmo assim', () => {
  const blocks: OrganizerBlock[] = [
    { id: 'a', role: 'type', width: 100, height: 800, floorHeight: 800 },
    { id: 'b', role: 'brand', width: 100, height: 800, floorHeight: 800 },
  ];
  const r = organizeBlocks(blocks, { width: 500, height: 1000, minGap: 10, gap: 20 });
  assert.ok(r.violations.length > 0);
  assert.equal(r.placements.length, 2); // nada cortado/escondido em silêncio
  noOverlap(r.placements);
});

test('N6 — verificação: cada classe de aviso/erro', () => {
  const area = { width: 800, height: 1000 };
  const floors = { type: 96, whole: 480 };
  // sobreposição
  let issues = verifyComposition({ placements: [
    { id: 'a', x: 0, y: 0, width: 200, height: 200 },
    { id: 'b', x: 100, y: 100, width: 200, height: 200 },
  ], area, floors });
  assert.ok(issues.some(i => i.kind === 'overlap'));
  // fora da área
  issues = verifyComposition({ placements: [{ id: 'a', x: 700, y: 0, width: 200, height: 100 }], area, floors });
  assert.ok(issues.some(i => i.kind === 'outside-area'));
  // abaixo do piso
  issues = verifyComposition({ placements: [{ id: 'p', role: 'whole', x: 0, y: 0, width: 100, height: 300 }], area, floors });
  assert.ok(issues.some(i => i.kind === 'below-floor'));
  // campo não confirmado exibido = erro
  issues = verifyComposition({ placements: [], area, floors, dataFlags: [{ field: 'validade', displayed: true, confirmed: false }] });
  assert.ok(issues.some(i => i.kind === 'unconfirmed-field-displayed' && i.severity === 'error'));
  // campo confirmado exibido: sem erro
  issues = verifyComposition({ placements: [], area, floors, dataFlags: [{ field: 'validade', displayed: true, confirmed: true }] });
  assert.deepEqual(issues, []);
  // divergência aritmética da faixa (via dataPolicy)
  const divergent = validateBoxBandArithmetic({ quantity: 12, unitPriceCents: 665, totalCents: 3990 });
  issues = verifyComposition({ placements: [], area, floors, dataFlags: { fields: [], boxBand: divergent } });
  assert.ok(issues.some(i => i.kind === 'box-band-divergence'));
  const coherent = validateBoxBandArithmetic({ quantity: 6, unitPriceCents: 665, totalCents: 3990 });
  issues = verifyComposition({ placements: [], area, floors, dataFlags: { fields: [], boxBand: coherent } });
  assert.deepEqual(issues, []);
  // composição limpa: nenhum aviso
  issues = verifyComposition({ placements: [{ id: 'p', role: 'whole', x: 0, y: 0, width: 100, height: 500 }], area, floors });
  assert.deepEqual(issues, []);
});
