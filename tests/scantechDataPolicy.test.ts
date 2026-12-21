import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  resolveValidityText,
  resolveConfirmedText,
  validateBoxBandArithmetic,
} from '../src/features/cartazes/composition/dataPolicy';
import { applyValidityDateToLayerText } from '../src/features/ofertas/excel';
import {
  buildScantechItemViews,
  buildCartazFromScantechView,
  detectValidityLayer,
} from '../src/features/scantech/service';
import type { ScantechCampaign, ScantechItem } from '../src/features/scantech/types';
import type { ImportedArtwork } from '../src/features/cartazes/types';

/**
 * Piloto Scantech — Etapa 1: política de dados (N4) sob teste (T-D1–T-D5
 * do desenho consolidado, no nível de política/views; as varreduras sobre
 * PSDs exportados no ciclo completo rodam na bateria da Etapa 4).
 * Um único dado inventado reprova o piloto: estes testes são a trava.
 */

function makeItem(overrides: Partial<ScantechItem> = {}): ScantechItem {
  return {
    id: 'item-1',
    rowNumber: 1,
    f7: '12345',
    description: 'PRODUTO TESTE',
    priceCents: 499,
    previousPriceCents: null,
    startDateIso: null,
    endDateIso: null,
    customValidityText: null,
    sourcePsdPath: 'C:/Artes/produto.psd',
    sourcePsdName: 'produto.psd',
    cartazId: null,
    cartazPath: null,
    wholeLayerId: 'w',
    fractionLayerId: 'f',
    decimalLayerId: null,
    fractionRuleLayerId: null,
    validityLayerId: null,
    originalValidityText: null,
    selected: true,
    status: 'pronto',
    issues: [],
    importedPriceWarning: null,
    sourcePsdSha256: null,
    visualApproval: null,
    exportedPsdPath: null,
    exportedAt: null,
    exportError: null,
    ...overrides,
  };
}

function makeCampaign(items: ScantechItem[], globalEndDate = ''): ScantechCampaign {
  return {
    schemaVersion: 1,
    id: 'camp-1',
    name: 'Campanha Piloto',
    globalStartDate: null,
    globalEndDate,
    psdSourceFolder: null,
    exportFolder: null,
    archived: false,
    sourceExcel: null,
    items,
    createdAt: '2026-12-18T00:00:00.000Z',
    updatedAt: '2026-12-18T00:00:00.000Z',
  };
}

function makeArtwork(layers: ImportedArtwork['layers'], priceParts: ImportedArtwork['priceParts'] = []): ImportedArtwork {
  return {
    kind: 'imported-psd',
    compatibility: 'ready',
    source: { fileName: 'produto.psd', sha256: 'a'.repeat(64), sourcePath: 'C:/Artes/produto.psd' },
    canvas: { width: 1179, height: 1770, resolutionPpi: 150, fit: 'contain' },
    staticBackground: '',
    originalPreview: '',
    priceParts,
    layers,
    warnings: [],
  };
}

function viewFor(item: ScantechItem, artwork?: ImportedArtwork, globalEndDate = '') {
  const extra = new Map<string, ImportedArtwork>();
  if (artwork) extra.set(item.id, artwork);
  return buildScantechItemViews(makeCampaign([item], globalEndDate), [], extra)[0];
}

test('T-D1 — descrição não confirmada nunca aparece: camada oculta não é fonte e o campo fica vazio sinalizado', () => {
  // Caso H2OH: a única "descrição" candidata vive numa camada OCULTA do PSD.
  const artwork = makeArtwork([
    { id: 'd1', name: 'COLA / BLACK / TRADICIONAL', type: 'text', visible: false, depth: 0, text: 'COLA / BLACK / TRADICIONAL', bounds: { left: 100, top: 500, right: 900, bottom: 560 } },
    { id: 'w', name: '4', type: 'text', visible: true, depth: 0, text: '4', bounds: { left: 100, top: 800, right: 500, bottom: 1500 } },
    { id: 'f', name: '99', type: 'text', visible: true, depth: 0, text: '99', bounds: { left: 600, top: 800, right: 1000, bottom: 1300 } },
  ]);
  // Sem confirmação comercial, o resolvedor devolve vazio + sinalização.
  const resolution = resolveConfirmedText(null);
  assert.equal(resolution.text, '');
  assert.equal(resolution.flagged, true);
  // E nada nas superfícies de SAÍDA do fluxo importa o texto da camada
  // oculta (a arte em si é entrada bruta e continua contendo suas camadas;
  // o que a política governa é o que é exibido/composto a partir dela):
  const item = makeItem({ description: '', endDateIso: '2026-12-13' });
  const view = viewFor(item, artwork);
  const cartaz = buildCartazFromScantechView(view);
  assert.equal(view.item.description, '');
  assert.ok(!JSON.stringify(cartaz.product).includes('COLA'));
  assert.ok(!view.resolvedValidityText.includes('COLA'));
  assert.ok(!cartaz.product.name.includes('TRADICIONAL'));
});

test('T-D2 — sem campanha confirmada, sem linha de validade; a faixa do dado permanece intacta', () => {
  // Caso Budweiser: data 13/08 somente em camada oculta; faixa 06/39,90 é do dado.
  const artwork = makeArtwork([
    { id: 'v1', name: 'OFERTA VÁLIDA ATÉ 13/08', type: 'text', visible: false, depth: 0, text: 'OFERTA VÁLIDA ATÉ 13/08', bounds: { left: 118, top: 1602, right: 1033, bottom: 1675 } },
    { id: 'w', name: '6', type: 'text', visible: true, depth: 0, text: '6', bounds: { left: 100, top: 800, right: 500, bottom: 1500 } },
    { id: 'f', name: '65', type: 'text', visible: true, depth: 0, text: '65', bounds: { left: 600, top: 800, right: 1000, bottom: 1300 } },
  ]);
  // A barreira de visibilidade da detecção se mantém: camada oculta não é detectada.
  assert.equal(detectValidityLayer(artwork.layers), null);

  const item = makeItem({ priceCents: 665, endDateIso: null });
  const view = viewFor(item, artwork);
  assert.equal(view.resolvedValidityText, '');
  // Item sinalizado/bloqueado pela ausência de data (comportamento existente).
  assert.ok(view.blockingReasons.some(r => /validade/i.test(r)));
  // A faixa é validada pela aritmética do dado, sem correção silenciosa:
  assert.deepEqual(validateBoxBandArithmetic({ quantity: 6, unitPriceCents: 665, totalCents: 3990 }), { ok: true });
});

test('T-D3 — fallback extinto: sem data confirmada, nenhuma view resolve texto de validade (nem o antigo texto fixo)', () => {
  const variants: Array<{ item: ScantechItem; artwork?: ImportedArtwork }> = [
    // Sem arte vinculada
    { item: makeItem({ id: 'a' }) },
    // Arte sem camada de validade
    {
      item: makeItem({ id: 'b' }),
      artwork: makeArtwork([
        { id: 'w', name: '4', type: 'text', visible: true, depth: 0, text: '4', bounds: { left: 100, top: 800, right: 500, bottom: 1500 } },
      ]),
    },
    // Arte com camada de validade VISÍVEL com data antiga (forma, não dado)
    {
      item: makeItem({ id: 'c', originalValidityText: 'OFERTA VÁLIDA ATÉ 13/08' }),
      artwork: makeArtwork([
        { id: 'v', name: 'OFERTA VÁLIDA ATÉ 13/08', type: 'text', visible: true, depth: 0, text: 'OFERTA VÁLIDA ATÉ 13/08', bounds: { left: 118, top: 1602, right: 1033, bottom: 1675 } },
      ]),
    },
    // Arte com validade apenas em camada oculta
    {
      item: makeItem({ id: 'd' }),
      artwork: makeArtwork([
        { id: 'v', name: 'OFERTA VÁLIDA ATÉ 13/08', type: 'text', visible: false, depth: 0, text: 'OFERTA VÁLIDA ATÉ 13/08', bounds: { left: 118, top: 1602, right: 1033, bottom: 1675 } },
      ]),
    },
  ];
  for (const { item, artwork } of variants) {
    const view = viewFor(item, artwork);
    assert.equal(view.resolvedValidityText, '', `item ${item.id} não pode exibir validade sem dado confirmado`);
    assert.ok(!/25\/10/.test(view.resolvedValidityText));
  }
  // Trava de regressão no código-fonte: o degrau de texto fixo não existe mais.
  const serviceSource = readFileSync('src/features/scantech/service.ts', 'utf-8');
  assert.ok(!serviceSource.includes("'OFERTA VÁLIDA ATÉ 25/10'"), 'o fallback fixo de validade precisa continuar removido');
  const policySource = readFileSync('src/features/cartazes/composition/dataPolicy.ts', 'utf-8');
  assert.ok(!policySource.includes('25/10'), 'o núcleo de política de dados não pode conter data fixa');
});

test('T-D4 — dado confirmado aparece uma única vez e correto (data da planilha vence a forma; texto do operador é exato)', () => {
  // Forma carrega data antiga (13/08); a confirmada é 13/12: só a confirmada aparece, uma vez.
  const resolved = resolveValidityText(
    { customText: null, endDateIso: '2026-12-13', formText: 'OFERTA VÁLIDA ATÉ 13/08' },
    applyValidityDateToLayerText
  );
  assert.equal(resolved.source, 'confirmed-date');
  assert.equal(resolved.text, 'OFERTA VÁLIDA ATÉ 13/12');
  assert.equal(resolved.text.split('13/12').length - 1, 1);
  assert.ok(!resolved.text.includes('13/08'));

  // Sem forma disponível, a linha nasce só da data confirmada (forma canônica do modelo).
  const noForm = resolveValidityText(
    { customText: null, endDateIso: '2026-12-13', formText: null },
    applyValidityDateToLayerText
  );
  assert.equal(noForm.text, 'OFERTA VÁLIDA ATÉ 13/12');

  // Texto do operador: exibido exatamente como ele escreveu.
  const custom = resolveValidityText(
    { customText: 'OFERTA VÁLIDA ATÉ 20/12', endDateIso: '2026-12-13', formText: 'OFERTA VÁLIDA ATÉ 13/08' },
    applyValidityDateToLayerText
  );
  assert.equal(custom.source, 'operator');
  assert.equal(custom.text, 'OFERTA VÁLIDA ATÉ 20/12');

  // Descrição confirmada: devolvida exatamente, sem sinalização.
  const desc = resolveConfirmedText('COLA / BLACK / TRADICIONAL');
  assert.equal(desc.text, 'COLA / BLACK / TRADICIONAL');
  assert.equal(desc.flagged, false);

  // Na view completa: item com data global da campanha confirmada resolve a data global.
  const item = makeItem({ endDateIso: null, originalValidityText: 'OFERTA VÁLIDA ATÉ 13/08' });
  const view = viewFor(item, undefined, '2026-12-13');
  assert.equal(view.resolvedValidityText, 'OFERTA VÁLIDA ATÉ 13/12');
});

test('T-D5 — quantidade nunca é inferida: divergência aritmética vira inconsistência, nunca total corrigido', () => {
  // Budweiser: 06 × 6,65 = 39,90 (coerente) × o "12" do arquivo geraria 79,80.
  const divergent = validateBoxBandArithmetic({ quantity: 12, unitPriceCents: 665, totalCents: 3990 });
  assert.equal(divergent.ok, false);
  if (!divergent.ok) {
    // O total declarado permanece o do dado; o calculado é só diagnóstico.
    assert.equal(divergent.declaredTotalCents, 3990);
    assert.equal(divergent.computedTotalCents, 7980);
  }
  const coherent = validateBoxBandArithmetic({ quantity: 6, unitPriceCents: 665, totalCents: 3990 });
  assert.deepEqual(coherent, { ok: true });
});
