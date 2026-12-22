// Integração caixa × Scantech (2026-12-22, geometria G2) + Pasta de
// modelos do Scantech — testes unitários (sem pixels; os de renderização
// estão em scantechCaixaPixels.test.ts, o "PS5").
//
// Cobre:
//  - switchPosterModel preserva os dados de caixa ao entrar no Scantech;
//  - boxToggleModelAction: o toggle da caixa NÃO troca o modelo no
//    Scantech (nem no Destaque/Caixa); Oferta<->Caixa como sempre;
//  - computeScantechCaixaGroupLayout: divisória G2 (1330 em 1770),
//    escala 0,64×0,90 e compressão adaptativa pela folga; a fórmula
//    comum (computeCaixaGroupLayout) INTOCADA;
//  - buildDynamicBoxParts: divisória G2 só no Scantech;
//  - Pasta de modelos: varredura (scanner injetado, pasta temporária
//    com PSDs reais) lista os PSDs e abrir um nasce documento Scantech.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, copyFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createOfficialDocument,
  getPosterModel,
  switchPosterModel,
} from '../src/features/psd/templateService';
import { boxToggleModelAction } from '../src/features/cartazes/boxPrice';
import {
  boxDividerYForPosterModel,
  computeCaixaGroupLayout,
  computeScantechCaixaGroupLayout,
  SCANTECH_BOX_DIVIDER_RATIO,
} from '../src/features/scantech/priceLayout';
import { buildDynamicBoxParts } from '../src/components/editor/importedRenderer';
import {
  buildScantechModelDocument,
  filterScantechModelEntries,
  scanScantechModelsFolder,
} from '../src/features/scantech/modelFolder';
import { analyzePsd } from '../src/features/psd/importer';
import { deserialize } from '../src/features/cartazes/serialization';
import type { Cartaz, ImportedArtwork } from '../src/features/cartazes/types';
import type { ScannedPsdEntry } from '../src/features/scantech/types';

const TEMPLATE_PATH = join(process.cwd(), 'public', 'templates', 'modelo_scantech.psd');
const ACHO_PSD_PATH = join(
  process.cwd(),
  '..',
  'user',
  'files',
  'achocolatado_em_p__3_cora__es_LATA_350g.psd'
);
const ACHO_SKCARTAZ_PATH = join(
  process.cwd(),
  '..',
  'user',
  'files',
  'achocolatado_em_p__3_cora__es_LATA_350g.skcartaz'
);

function readArrayBuffer(path: string): ArrayBuffer {
  const raw = readFileSync(path);
  return raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
}

test('scantech+caixa: switchPosterModel preserva os dados de caixa ao entrar no Scantech', async () => {
  const docCaixa = await createOfficialDocument('caixa', {
    name: 'CERVEJA AMSTEL',
    complement: 'LAGER',
    priceCents: 279,
  });
  assert.equal(docCaixa.product.hasBoxPrice, true);
  assert.equal(docCaixa.product.boxQuantity, 12);
  assert.equal(docCaixa.product.boxPriceCents, 279 * 12);

  const docScantech = await switchPosterModel(docCaixa, 'scantech');
  assert.equal(getPosterModel(docScantech), 'scantech');
  assert.equal(docScantech.product.hasBoxPrice, true, 'a faixa de caixa sobrevive à troca para o Scantech');
  assert.equal(docScantech.product.boxQuantity, 12);
  assert.equal(docScantech.product.boxUnitLabel, docCaixa.product.boxUnitLabel);
  assert.equal(docScantech.product.boxPriceCents, 279 * 12);
  assert.equal(docScantech.product.boxPriceManual, docCaixa.product.boxPriceManual);

  // Preço de caixa MANUAL também atravessa intacto.
  const docManual: Cartaz = {
    ...docCaixa,
    product: { ...docCaixa.product, boxPriceCents: 3999, boxPriceManual: true },
  };
  const docScantechManual = await switchPosterModel(docManual, 'scantech');
  assert.equal(docScantechManual.product.hasBoxPrice, true);
  assert.equal(docScantechManual.product.boxPriceCents, 3999);
  assert.equal(docScantechManual.product.boxPriceManual, true);

  // Volta Scantech -> Caixa: a faixa continua lá (o modelo Caixa força true).
  const docVolta = await switchPosterModel(docScantech, 'caixa');
  assert.equal(getPosterModel(docVolta), 'caixa');
  assert.equal(docVolta.product.hasBoxPrice, true);
  assert.equal(docVolta.product.boxPriceCents, 279 * 12);

  // Quem NÃO tinha caixa continua sem caixa no Scantech.
  const docOferta = await createOfficialDocument('oferta', { name: 'ARROZ', priceCents: 599 });
  const docOfertaScantech = await switchPosterModel(docOferta, 'scantech');
  assert.equal(docOfertaScantech.product.hasBoxPrice, false);

  // Documento Scantech NOVO nasce sem caixa (o toggle é do operador).
  const docNovo = await createOfficialDocument('scantech');
  assert.equal(docNovo.product.hasBoxPrice, false);
});

test(
  'scantech+caixa: documento real do Achocolatado (caixa ativa) troca para Scantech sem perder a caixa',
  { skip: !existsSync(ACHO_SKCARTAZ_PATH) },
  async () => {
    const doc = deserialize(readFileSync(ACHO_SKCARTAZ_PATH, 'utf8'));
    assert.equal(doc.product.hasBoxPrice, true);
    assert.equal(doc.product.boxPriceCents, 10740);
    const docScantech = await switchPosterModel(doc, 'scantech');
    assert.equal(getPosterModel(docScantech), 'scantech');
    assert.equal(docScantech.product.hasBoxPrice, true);
    assert.equal(docScantech.product.boxQuantity, 12);
    assert.equal(docScantech.product.boxPriceCents, 10740);
    // A arte importada é preservada (ramo personalizado da troca).
    if (docScantech.layout.template !== 'imported-psd') throw new Error('documento PSD esperado');
    assert.equal(docScantech.layout.artwork.canvas.width, 1179);
    assert.equal(docScantech.layout.artwork.posterModel, 'scantech');
  }
);

test('scantech+caixa: toggle da caixa não troca o modelo no Scantech (boxToggleModelAction)', () => {
  // Scantech: liga e desliga DENTRO do modelo.
  assert.equal(boxToggleModelAction('scantech', true), 'stay');
  assert.equal(boxToggleModelAction('scantech', false), 'stay');
  // Comportamentos de sempre, intactos:
  assert.equal(boxToggleModelAction('caixa', true), 'stay');
  assert.equal(boxToggleModelAction('caixa', false), 'switch-to-oferta');
  assert.equal(boxToggleModelAction('destaque', true), 'stay');
  assert.equal(boxToggleModelAction('destaque', false), 'stay');
  assert.equal(boxToggleModelAction('oferta', true), 'switch-to-caixa');
  assert.equal(boxToggleModelAction('oferta', false), 'stay');
  assert.equal(boxToggleModelAction('vencimento', true), 'switch-to-caixa');
  assert.equal(boxToggleModelAction('vencimento', false), 'stay');
});

test('scantech+caixa G2: geometria do grupo — divisória 1330, escala 0,576 e adaptativa', () => {
  // Caso Skol (template): vão do preço 840–1572, obstáculo ~767.
  const skol = computeScantechCaixaGroupLayout({
    canvasW: 1178,
    canvasH: 1770,
    priceTop: 840,
    priceBottom: 1572,
    obstacleBottom: 767,
  });
  assert.equal(skol.boxDividerY, 1330);
  assert.equal(boxDividerYForPosterModel('scantech', 1770), 1330);
  assert.ok(Math.abs(SCANTECH_BOX_DIVIDER_RATIO - 1330 / 1770) < 1e-9);
  assert.ok(Math.abs(skol.scale - 0.576) < 1e-9, `escala G2 = 0,64 × 0,90 (veio ${skol.scale})`);
  // Base dos bounds do preço mapeada fica ACIMA da divisória, com folga.
  const skolBottom = skol.effectiveCenterY + (1572 - skol.origCenterY) * skol.scale;
  assert.ok(skolBottom < 1330 - 20, `base do preço (${skolBottom.toFixed(1)}) com folga da divisória (1330)`);

  // A fórmula comum segue INTOCADA (divisória 1453, escala 0,64).
  const comum = computeCaixaGroupLayout({
    canvasW: 1178,
    canvasH: 1770,
    priceTop: 840,
    priceBottom: 1572,
    obstacleBottom: 767,
  });
  assert.equal(comum.boxDividerY, 1453);
  assert.equal(comum.scale, 0.64);
  assert.equal(boxDividerYForPosterModel('oferta', 1770), 1453);
  assert.equal(boxDividerYForPosterModel('caixa', 1770), 1453);
  assert.equal(boxDividerYForPosterModel('destaque', 1770), 1453);
  assert.equal(boxDividerYForPosterModel(undefined, 1770), 1453);

  // Compressão adaptativa: obstáculo superior MUITO baixo (textos
  // terminando em 1150) empurra o centro até a trava da divisória e,
  // mesmo assim, a tinta estimada ficaria a só ~17px dela — a
  // adaptativa encolhe o grupo um pouco mais até abrir a folga-alvo.
  const alto = computeScantechCaixaGroupLayout({
    canvasW: 1178,
    canvasH: 1770,
    priceTop: 600,
    priceBottom: 1100,
    obstacleBottom: 1150,
  });
  assert.ok(alto.scale < 0.576, `o caso deve encolher além do ×0,90 (escala=${alto.scale})`);
  const inkAllowance = Math.max(8, Math.round(1770 * 0.011));
  const inkBottom =
    alto.effectiveCenterY + (1100 + inkAllowance - alto.origCenterY) * alto.scale;
  assert.ok(
    1330 - inkBottom >= 19,
    `folga tinta×divisória deve ser ≥ ~20px (veio ${(1330 - inkBottom).toFixed(1)}px)`
  );

  // E nos casos reais medidos (Skol/Achocolatado) a trava do centro já
  // abre a folga sem precisar da adaptativa: a escala fica no ×0,90.
  const acho = computeScantechCaixaGroupLayout({
    canvasW: 1179,
    canvasH: 1770,
    priceTop: 815,
    priceBottom: 1695,
    obstacleBottom: 767,
  });
  assert.ok(Math.abs(acho.scale - 0.576) < 1e-9, `Achocolatado fica no ×0,90 (veio ${acho.scale})`);
  const achoInkBottom =
    acho.effectiveCenterY + (1695 + inkAllowance - acho.origCenterY) * acho.scale;
  assert.ok(
    1330 - achoInkBottom >= 20,
    `Achocolatado: folga tinta×divisória ≥ ~20px (veio ${(1330 - achoInkBottom).toFixed(1)}px)`
  );
});

test('scantech+caixa G2: buildDynamicBoxParts põe a divisória em 1330 só no Scantech', () => {
  const baseArtwork = {
    canvas: { width: 1178, height: 1770, resolutionPpi: 300, fit: 'contain' },
    priceParts: [],
    templateParts: [],
    boxParts: [],
    layers: [],
    source: { fileName: 'x.psd', sha256: '' },
    staticBackground: '',
    originalPreview: '',
    kind: 'imported-psd',
    compatibility: 'ready',
    warnings: [],
  } as unknown as ImportedArtwork;

  const ctx = { hasBoxPrice: true, boxPrice: '33,48', boxQuantity: 12, boxUnitLabel: 'UND.' };
  const partsScantech = buildDynamicBoxParts({ ...baseArtwork, posterModel: 'scantech' }, ctx);
  const dividerScantech = partsScantech.find(p => p.role === 'boxDivider');
  assert.ok(dividerScantech);
  assert.equal(dividerScantech!.bounds.top, 1330);
  const wholeScantech = partsScantech.find(p => p.role === 'boxWhole');
  assert.ok(wholeScantech!.bounds.bottom <= 1330 + 300, 'a faixa G2 termina logo abaixo da divisória');
  assert.ok(wholeScantech!.bounds.bottom < 1682, 'a faixa G2 termina ACIMA da faixa da validade dinâmica (1682)');

  const partsOferta = buildDynamicBoxParts({ ...baseArtwork, posterModel: 'oferta' }, ctx);
  const dividerOferta = partsOferta.find(p => p.role === 'boxDivider');
  assert.equal(dividerOferta!.bounds.top, 1453, 'nos demais modelos a divisória continua em 0,821H');
});

test('scantech modelos: filtro de varredura mantém só PSDs ordenados', () => {
  const entries: ScannedPsdEntry[] = [
    { name: 'zeta.psd', path: '/p/zeta.psd', size: 10 },
    { name: 'notas.txt', path: '/p/notas.txt', size: 10 },
    { name: 'Alfa.PSD', path: '/p/Alfa.PSD', size: 10 },
  ];
  const filtered = filterScantechModelEntries(entries);
  assert.deepEqual(filtered.map(e => e.name), ['Alfa.PSD', 'zeta.psd']);
});

test(
  'scantech modelos: pasta temporária com 2 PSDs reais — varredura lista os 2 e abrir um nasce Scantech',
  { skip: !(existsSync(TEMPLATE_PATH) && existsSync(ACHO_PSD_PATH)) },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'skalee-modelos-scantech-'));
    try {
      copyFileSync(TEMPLATE_PATH, join(dir, 'modelo_skol_269.psd'));
      copyFileSync(ACHO_PSD_PATH, join(dir, 'achocolatado_350g.psd'));
      writeFileSync(join(dir, 'LEIA-ME.txt'), 'não é arte');

      // Scanner injetado (o de produção é o comando Tauri do F5): lista
      // o diretório de verdade, como o comando faz.
      const { readdirSync, statSync } = await import('node:fs');
      const nodeScanner = async (folderPath: string): Promise<ScannedPsdEntry[]> =>
        readdirSync(folderPath).map(name => ({
          name,
          path: join(folderPath, name),
          size: statSync(join(folderPath, name)).size,
        }));

      const entries = await scanScantechModelsFolder(dir, nodeScanner);
      assert.equal(entries.length, 2, 'a varredura lista só os 2 PSDs (o .txt fica fora)');
      assert.deepEqual(
        entries.map(e => e.name),
        ['achocolatado_350g.psd', 'modelo_skol_269.psd']
      );

      // Abrir um item: análise + documento — nasce Scantech, arte preservada.
      const skolEntry = entries.find(e => e.name === 'modelo_skol_269.psd')!;
      const analysis = await analyzePsd(
        readArrayBuffer(skolEntry.path),
        skolEntry.name,
        skolEntry.path
      );
      const doc = buildScantechModelDocument(analysis);
      assert.equal(doc.product.posterModel, 'scantech');
      if (doc.layout.template !== 'imported-psd') throw new Error('documento PSD esperado');
      assert.equal(doc.layout.artwork.posterModel, 'scantech');
      assert.equal(doc.layout.artwork.canvas.width, 1178);
      assert.equal(doc.layout.artwork.canvas.height, 1770);
      assert.equal(doc.layout.artwork.source.fileName, 'modelo_skol_269.psd');
      // Sem caixa forçada: documento novo de modelo nasce sem a faixa
      // (o toggle é do operador), mesmo com a integração disponível.
      assert.notEqual(doc.product.hasBoxPrice, true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
);
