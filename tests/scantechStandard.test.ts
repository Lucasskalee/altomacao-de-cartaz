/**
 * Piloto Scantech — Etapa 3: aplicação do padrão Scantech v1.
 *
 * Provas:
 * - computeScantechStandard sobre geometrias REAIS medidas das artes da
 *   loja (H2OH, Guaraná Zero, Budweiser — bounds dos dumps da Etapa 0):
 *   RG01 (fração 0,55H, vírgula 0,20H, traço 0,89), hierarquia (preserva
 *   na faixa; escala a marca fora dela), sombra fixada do perfil;
 * - disciplina T-D no nível da aplicação: validade exibida sem fonte
 *   confirmada BLOQUEIA o cálculo do conjunto;
 * - aritmética da faixa: divergência vira aviso, nunca correção;
 * - mescla padrão × manual: campo manual presente vence, resto do padrão;
 * - arte derivada não muta a original (reversão por construção);
 * (O portão no job de exportação — conversão do build 127 desligada e
 * sombra gravada — é provado na suíte de pixels, que tem canvas real.)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import type { ImportedArtwork, ImportedPricePart } from '../src/features/cartazes/types';
import type { ScantechItem } from '../src/features/scantech/types';
import {
  applyStandardToArtwork,
  computeScantechStandard,
  mergeStandardSpecUnderManual,
} from '../src/features/scantech/applyStandard';

// ---------- fixtures ----------

const part = (
  role: ImportedPricePart['role'],
  layerId: string,
  bounds: ImportedPricePart['bounds'],
  originalText: string
): ImportedPricePart => ({
  role,
  layerId,
  bounds,
  originalText,
  color: '#000000',
  transform: [1, 0, 0, 1, bounds.left, bounds.top],
});

const item = (over: Partial<ScantechItem> = {}): ScantechItem =>
  ({
    id: 'item-1',
    rowNumber: 2,
    f7: '12345',
    description: 'PRODUTO TESTE',
    priceCents: 499,
    startDateIso: null,
    endDateIso: '2026-12-20',
    customValidityText: null,
    sourcePsdPath: 'C:/fake/fonte.psd',
    sourcePsdName: 'fonte.psd',
    cartazId: null,
    cartazPath: null,
    wholeLayerId: '10',
    fractionLayerId: '11',
    decimalLayerId: '9',
    fractionRuleLayerId: '8',
    validityLayerId: '13',
    originalValidityText: null,
    selected: true,
    status: 'pronto',
    issues: [],
    exportedPsdPath: null,
    exportedAt: null,
    exportError: null,
    ...over,
  }) as ScantechItem;

const artwork = (
  priceParts: ImportedPricePart[],
  templateParts: ImportedPricePart[] = [],
  boxParts: ImportedPricePart[] = []
): ImportedArtwork =>
  ({
    kind: 'imported-psd',
    compatibility: 'ready',
    source: { fileName: 'fonte.psd', sha256: 'a'.repeat(64), sourcePath: null },
    canvas: { width: 1179, height: 1770, resolutionPpi: 300, fit: 'contain' },
    staticBackground: '',
    originalPreview: '',
    priceParts,
    templateParts,
    boxParts,
    layers: [],
    warnings: [],
  }) as unknown as ImportedArtwork;

/** Geometria real da arte do H2OH (dump da Etapa 0). */
function h2ohArtwork(): ImportedArtwork {
  return artwork(
    [
      part('whole', '10', { left: 75, top: 764, right: 546, bottom: 1582 }, '4'),
      part('fraction', '11', { left: 556, top: 765, right: 1021, bottom: 1292 }, '99'),
      part('decimal', '9', { left: 563, top: 1379, right: 673, bottom: 1496 }, ','),
      part('fractionRule', '8', { left: 556, top: 1310, right: 1021, bottom: 1334 }, '-'),
      part('validity', '13', { left: 119, top: 1604, right: 1054, bottom: 1677 }, 'OFERTA VÁLIDA ATÉ 13 / 12'),
    ],
    [
      part('category', '2', { left: 63, top: 401, right: 1112, bottom: 528 }, 'REFRIGERANTE'),
      part('title', '3', { left: 284, top: 545, right: 848, bottom: 703 }, 'H20H'),
      part('packaging', '7', { left: 700, top: 1401, right: 1044, bottom: 1571 }, '500ML'),
    ]
  );
}

// ---------- Etapa 3: cálculo do conjunto ----------

test('padrão Scantech: H2OH — RG01 aplicado, hierarquia preservada, sombra fixada', () => {
  const { standard, error } = computeScantechStandard({
    item: item({ priceCents: 499 }),
    artwork: h2ohArtwork(),
    resolvedValidityText: 'OFERTA VÁLIDA ATÉ 20/12',
    validityConfirmed: true,
  });
  assert.equal(error, null);
  assert.ok(standard);
  // H = 818 → sombra dx 0,027H / dy 0,029H / blur 0,005H
  assert.deepEqual(standard.shadow, { dx: 22.1, dy: 23.7, blur: 4.1 });
  // Hierarquia: (1049×127) ÷ (564×158) ≈ 1,495 — dentro da faixa → preserva
  assert.equal(standard.hierarchy.action, 'preserve');
  assert.equal(standard.adjustments['3'], undefined, 'marca não ganha spec quando preservada');
  // Fração: altura alvo 0,55 × 818 = 449,9 sobre 527 → scaleY ≈ 0,854
  const frac = standard.adjustments['11'];
  assert.ok(frac, 'fração ganha spec');
  assert.ok(Math.abs((frac.scaleY ?? 1) - 449.9 / 527) < 0.002, `scaleY da fração: ${frac.scaleY}`);
  // Vírgula: altura alvo 0,20 × 818 = 163,6 sobre 117 → scaleY ≈ 1,398
  const comma = standard.adjustments['9'];
  assert.ok(comma, 'vírgula ganha spec');
  assert.ok(Math.abs((comma.scaleY ?? 1) - 163.6 / 117) < 0.002, `scaleY da vírgula: ${comma.scaleY}`);
  // Traço: largura alvo 0,89 × largura-alvo da fração (465 × 0,8537 ≈ 397)
  const rule = standard.adjustments['8'];
  assert.ok(rule, 'traço ganha spec');
  const targetRuleW = 0.89 * 465 * (449.9 / 527);
  assert.ok(Math.abs((rule.scaleX ?? 1) - targetRuleW / 465) < 0.01, `scaleX do traço: ${rule.scaleX}`);
});

test('padrão Scantech: Guaraná Zero — hierarquia fora da faixa escala a marca', () => {
  const art = artwork(
    [
      part('whole', '12', { left: 93, top: 907, right: 608, bottom: 1566 }, '2'),
      part('fraction', '13', { left: 642, top: 896, right: 1038, bottom: 1347 }, '99'),
      part('decimal', '11', { left: 615, top: 1423, right: 704, bottom: 1532 }, ','),
      part('fractionRule', '10', { left: 642, top: 1365, right: 1038, bottom: 1389 }, '-'),
      part('validity', '3', { left: 116, top: 1616, right: 1051, bottom: 1689 }, 'OFERTA VÁLIDA ATÉ 13 / 12'),
    ],
    [
      part('category', '2', { left: 186, top: 398, right: 992, bottom: 454 }, 'REFRIGERANTE'),
      part('title', '4', { left: 92, top: 418, right: 1090, bottom: 670 }, 'GUARANÁ'),
      part('complement', '6', { left: 118, top: 718, right: 1068, bottom: 783 }, 'ANTÁRCTICA'),
      part('packaging', '9', { left: 802, top: 1469, right: 1057, bottom: 1585 }, '350ML'),
    ]
  );
  const { standard, error } = computeScantechStandard({
    item: item({ priceCents: 299 }),
    artwork: art,
    resolvedValidityText: 'OFERTA VÁLIDA ATÉ 20/12',
    validityConfirmed: true,
  });
  assert.equal(error, null);
  assert.ok(standard);
  // razão (806×56) ÷ (998×252) ≈ 0,179 → fator = √(0,179 ÷ 1,45) ≈ 0,352
  assert.equal(standard.hierarchy.action, 'scale-brand');
  assert.ok(Math.abs(standard.hierarchy.factor - 0.352) < 0.002, `fator: ${standard.hierarchy.factor}`);
  const titleSpec = standard.adjustments['4'];
  assert.ok(titleSpec);
  assert.ok(Math.abs((titleSpec.scaleX ?? 1) - 0.352) < 0.002);
  assert.ok(Math.abs((titleSpec.scaleY ?? 1) - 0.352) < 0.002);
  assert.ok(
    standard.warnings.some(w => w.includes('Hierarquia')),
    'a escala da marca é avisada, nunca silenciosa'
  );
});

test('padrão Scantech: validade exibida sem confirmação bloqueia (disciplina T-D)', () => {
  const { standard, error } = computeScantechStandard({
    item: item(),
    artwork: h2ohArtwork(),
    resolvedValidityText: 'OFERTA VÁLIDA ATÉ 25/12',
    validityConfirmed: false,
  });
  assert.equal(standard, null);
  assert.ok(error && error.length > 0);
});

test('padrão Scantech: arte sem inteiro mapeado não se aplica', () => {
  const art = artwork([part('fraction', '11', { left: 0, top: 0, right: 100, bottom: 100 }, '99')]);
  const { standard, error } = computeScantechStandard({
    item: item(),
    artwork: art,
    resolvedValidityText: '',
    validityConfirmed: false,
  });
  assert.equal(standard, null);
  assert.ok(error?.includes('inteiro'));
});

test('padrão Scantech: Budweiser — faixa confere (06 × 6,65 = 39,90) e divergência avisa sem corrigir', () => {
  const budParts = {
    price: [
      part('whole', '26', { left: 65, top: 418, right: 408, bottom: 899 }, '6'),
      part('fraction', '27', { left: 436, top: 414, right: 798, bottom: 657 }, '65'),
      part('decimal', '24', { left: 462, top: 735, right: 533, bottom: 829 }, ','),
      part('fractionRule', '25', { left: 436, top: 675, right: 798, bottom: 699 }, '-'),
    ],
    template: [
      part('category', '18', { left: 100, top: 109, right: 800, bottom: 210 }, 'CERVEJA'),
      part('title', '19', { left: 236, top: 225, right: 658, bottom: 306 }, 'BUDWEISER'),
      part('complement', '36', { left: 138, top: 331, right: 771, bottom: 382 }, 'LAGER / LONG NECK / 330ML'),
    ],
    box: [
      part('boxWhole', '30', { left: 451, top: 956, right: 638, bottom: 1167 }, '39'),
      part('boxFraction', '31', { left: 641, top: 949, right: 774, bottom: 1066 }, '90'),
      part('boxDecimal', '28', { left: 644, top: 1103, right: 669, bottom: 1151 }, ','),
      part('boxFractionRule', '29', { left: 641, top: 1084, right: 774, bottom: 1104 }, '-'),
      part('boxQuantity', '40', { left: 103, top: 1053, right: 355, bottom: 1165 }, '06 UND.'),
      part('boxLabel', '39', { left: 93, top: 961, right: 341, bottom: 1042 }, 'CAIXA COM'),
    ],
  };
  const okCase = computeScantechStandard({
    item: item({ priceCents: 665 }),
    artwork: artwork(budParts.price, budParts.template, budParts.box),
    resolvedValidityText: '',
    validityConfirmed: false,
  });
  assert.equal(okCase.error, null);
  assert.ok(okCase.standard);
  assert.ok(
    !okCase.standard.warnings.some(w => w.toLowerCase().includes('caixa')),
    `sem aviso de faixa quando confere: ${okCase.standard.warnings.join(' | ')}`
  );

  const divergentBox = budParts.box.map(p =>
    p.role === 'boxQuantity' ? { ...p, originalText: '12 UND.' } : p
  );
  const divCase = computeScantechStandard({
    item: item({ priceCents: 665 }),
    artwork: artwork(budParts.price, budParts.template, divergentBox),
    resolvedValidityText: '',
    validityConfirmed: false,
  });
  assert.equal(divCase.error, null);
  assert.ok(divCase.standard);
  assert.ok(
    divCase.standard.warnings.some(w => w.toLowerCase().includes('caixa')),
    'divergência da faixa (12 × 6,65 ≠ 39,90) vira aviso'
  );
  // E nada é "corrigido": nenhuma spec mexe nas partes da faixa de texto.
  assert.equal(divCase.standard.adjustments['40'], undefined);
});

test('padrão Scantech: mescla — campo manual vence, restante vem do padrão; original intacta', () => {
  const merged = mergeStandardSpecUnderManual(
    { layerId: '11', dx: 10, dy: 5, scale: 1, scaleY: 0.854 },
    { dx: -4 }
  );
  assert.equal(merged.dx, -4, 'dx manual vence');
  assert.equal(merged.dy, 5, 'dy do padrão permanece');
  assert.equal(merged.scaleY, 0.854, 'scaleY do padrão permanece');

  const art = h2ohArtwork();
  const { standard } = computeScantechStandard({
    item: item(),
    artwork: art,
    resolvedValidityText: 'OFERTA VÁLIDA ATÉ 20/12',
    validityConfirmed: true,
  });
  assert.ok(standard);
  const derived = applyStandardToArtwork(art, standard);
  const origFraction = art.priceParts.find(p => p.role === 'fraction');
  const derivedFraction = derived.priceParts.find(p => p.role === 'fraction');
  assert.equal(origFraction?.adjustments, undefined, 'arte original não é mutada');
  assert.ok(derivedFraction?.adjustments?.scaleY, 'arte derivada carrega o ajuste do padrão');
  assert.deepEqual(derivedFraction?.bounds, origFraction?.bounds, 'bounds originais preservados');
});
