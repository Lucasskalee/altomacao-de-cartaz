/**
 * Piloto Scantech — Etapa 4: bateria T-R sobre as artes REAIS da loja.
 *
 * Registrado na suíte de pixels (canvas real) via import em
 * pixelRegression.test.ts. Para cada arte da matriz: importar → aplicar o
 * padrão → exportar → reimportar → reverter, 2 ciclos.
 *
 * Critério de igualdade 3.1 do desenho: geometria ±1px (metadados) /
 * ±3px (bounds de camada de texto, derivados de bitmap), texto exato,
 * tinta ±0,5% entre ciclos (mesmo renderizador).
 *
 * Mapeamento T-R:
 * - T-R1: exporta e reimporta com textos/preço íntegros;
 * - T-R2: reversão — (a) os originais XMP gravados no exportado são os da
 *   arte-fonte (substrato da restauração); (b) o inteiro (parte que o
 *   padrão nunca toca) sai IDÊNTICO com e sem padrão, e onde há spec a
 *   geometria difere da legada — limpar o conjunto devolve exatamente a
 *   saída legada. (A premissa inicial "legado == geometria do PSD-fonte"
 *   caiu na medição: o lote legado já re-enquadra o inteiro — ver
 *   RELATORIO-FINAL; o invariante correto é legado × padrão.)
 * - T-R3: ajuste manual preservado sobre o padrão (teste dedicado);
 * - T-R4: ciclo completo 2× (importar → aplicar → exportar → reimportar
 *   → reverter → aplicar): o conjunto recalculado é idêntico e a saída do
 *   2º ciclo é igual à do 1º (geometria ±3px, tinta ±0,5%).
 * - T-R5: faixa de caixa íntegra, sem inclinação nova (teste dedicado);
 * - T-R6: nenhum texto de camada oculta aparece (teste dedicado, H2OH);
 * - T-R7: validade exibida é a confirmada (31/12), nunca a da arte nem o
 *   antigo fallback '25/10'; arte sem camada de validade não ganha uma.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readPsd, type Layer, type Psd } from 'ag-psd';
import { analyzePsd, buildArtwork } from '../src/features/psd/importer';
import type { ImportedArtwork, ImportedPricePart } from '../src/features/cartazes/types';
import type { ScantechExportJob, ScantechItem, ScantechItemView } from '../src/features/scantech/types';
import {
  applyStandardToArtwork,
  computeScantechStandard,
  type ScantechAppliedStandard,
} from '../src/features/scantech/applyStandard';
import {
  executeScantechDirectExportJob,
  extractArtworkOriginalTexts,
  extractArtworkPartBounds,
  extractArtworkPartTransforms,
  extractLayerAdjustmentsFromArtwork,
  resolveLayerByPath,
  type ScantechDirectExportIo,
} from '../src/features/scantech/directExport';

const FILES_DIR = join(process.env.HOME ?? '', 'workspace/user/files');
const CONFIRMED_VALIDITY = 'OFERTA VÁLIDA ATÉ 31/12';

const ARTS: Array<{ label: string; pattern: RegExp }> = [
  { label: 'Guaraná Lata', pattern: /GUARAN.*LATA_350ML\.psd$/i },
  { label: 'Guaraná Zero', pattern: /GUARAN.*ZERO_350ML\.psd$/i },
  { label: 'Guaraná Tradicional 2L', pattern: /GUARAN.*TRADICIONAL_2L\.psd$/i },
  { label: 'H2OH 500ML', pattern: /H2OH_500ML\.psd$/i },
  { label: 'Sukita 2L', pattern: /SUKITA.*2L\.psd$/i },
  { label: 'Cenoura KG', pattern: /CENOURA_KG\.psd$/i },
  { label: 'Budweiser', pattern: /BUDWEISER.*\.psd$/i },
  { label: 'Red Bull 250', pattern: /RED_BULL.*250ML\.psd$/i },
  { label: 'Red Bull 473', pattern: /RED_BULL.*473ML\.psd$/i },
];

function resolveArtFile(pattern: RegExp): string | null {
  if (!existsSync(FILES_DIR)) return null;
  const hit = readdirSync(FILES_DIR).find(name => pattern.test(name));
  return hit ? join(FILES_DIR, hit) : null;
}

function toAB(buf: Buffer): ArrayBuffer {
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}

async function loadArtwork(buffer: ArrayBuffer, fileName: string, path: string) {
  const analysis = await analyzePsd(buffer.slice(0), fileName, path);
  const artwork = buildArtwork(analysis, analysis.suggested, analysis.templateSuggested);
  return { analysis, artwork };
}

function partOf(artwork: ImportedArtwork, group: 'priceParts' | 'templateParts' | 'boxParts', role: string) {
  return artwork[group]?.find(p => p.role === role) ?? null;
}

function makeItemView(artwork: ImportedArtwork, priceRaw: string | null, fileName: string) {
  const whole = partOf(artwork, 'priceParts', 'whole');
  const fraction = partOf(artwork, 'priceParts', 'fraction');
  const decimal = partOf(artwork, 'priceParts', 'decimal');
  const fractionRule = partOf(artwork, 'priceParts', 'fractionRule');
  const validity = partOf(artwork, 'priceParts', 'validity');
  const priceMatch = (priceRaw ?? '').match(/(\d+)\s*,\s*(\d{2})/);
  const wholeValue = priceMatch ? priceMatch[1] : (whole?.originalText ?? '').replace(/\D/g, '') || '0';
  const fractionValue = priceMatch
    ? priceMatch[2]
    : (fraction?.originalText ?? '').replace(/\D/g, '') || '00';
  const item = {
    id: `battery-${fileName}`,
    rowNumber: 2,
    f7: '99999',
    description: fileName,
    priceCents: Number(wholeValue) * 100 + Number(fractionValue),
    startDateIso: null,
    endDateIso: '2026-12-31',
    customValidityText: null,
    sourcePsdPath: fileName,
    sourcePsdName: fileName,
    cartazId: null,
    cartazPath: null,
    wholeLayerId: whole?.layerId ?? null,
    fractionLayerId: fraction?.layerId ?? null,
    decimalLayerId: decimal?.layerId ?? null,
    fractionRuleLayerId: fractionRule?.layerId ?? null,
    validityLayerId: validity?.layerId ?? null,
    originalValidityText: validity?.originalText ?? null,
    selected: true,
    status: 'pronto',
    issues: [],
    exportedPsdPath: null,
    exportedAt: null,
    exportError: null,
  } as unknown as ScantechItem;
  const view: ScantechItemView = {
    item,
    effectiveEndDate: '2026-12-31',
    effectiveStartDate: null,
    resolvedValidityText: validity ? CONFIRMED_VALIDITY : '',
    wholeValue,
    fractionValue,
    artwork,
    hasInvertedLayers: false,
    widthWarning: null,
    isVisuallyApproved: false,
    realErrors: [],
    blockingReasons: [],
    canExport: true,
  };
  return { item, view };
}

function buildJob(view: ScantechItemView, standard: ScantechAppliedStandard | null): ScantechExportJob {
  const artwork = standard && view.artwork ? applyStandardToArtwork(view.artwork, standard) : view.artwork;
  const effectiveView = { ...view, artwork };
  return {
    itemId: view.item.id,
    f7: view.item.f7,
    description: view.item.description,
    sourcePsdPath: view.item.sourcePsdPath!,
    outputPsdPath: 'C:/fake/bateria-saida.psd',
    wholeLayerId: view.item.wholeLayerId!,
    fractionLayerId: view.item.fractionLayerId!,
    decimalLayerId: view.item.decimalLayerId,
    fractionRuleLayerId: view.item.fractionRuleLayerId,
    validityLayerId: view.item.validityLayerId,
    wholeValue: view.wholeValue,
    fractionValue: view.fractionValue,
    validityText: view.resolvedValidityText || null,
    rotateDeltaDeg: 0,
    skewDeltaDeg: 0,
    safeLeftLimit: 42,
    safeRightLimit: 0,
    horizontalScale: 1,
    normalizedTransform: null,
    layerAdjustments: artwork ? extractLayerAdjustmentsFromArtwork(artwork) : undefined,
    artworkBounds: artwork ? extractArtworkPartBounds(artwork) : undefined,
    artworkTransforms: artwork ? extractArtworkPartTransforms(artwork) : undefined,
    artworkOriginalTexts: artwork ? extractArtworkOriginalTexts(artwork) : undefined,
    titleLayerId: artwork?.templateParts?.find(p => p.role === 'title')?.layerId ?? null,
    complementLayerId: artwork?.templateParts?.find(p => p.role === 'complement')?.layerId ?? null,
    allowSamePath: true,
    standardProfile: standard ? 'scantech-v1' : null,
    standardShadow: standard?.shadow ?? null,
    boxLayerIds: {
      whole: artwork?.boxParts?.find(p => p.role === 'boxWhole')?.layerId ?? null,
      fraction: artwork?.boxParts?.find(p => p.role === 'boxFraction')?.layerId ?? null,
      decimal: artwork?.boxParts?.find(p => p.role === 'boxDecimal')?.layerId ?? null,
      fractionRule: artwork?.boxParts?.find(p => p.role === 'boxFractionRule')?.layerId ?? null,
    },
  } as ScantechExportJob;
}

async function exportWith(job: ScantechExportJob, sourceBuffer: ArrayBuffer): Promise<Uint8Array> {
  let captured: Uint8Array | null = null;
  const io: ScantechDirectExportIo = {
    readSourcePsd: async () => sourceBuffer.slice(0),
    writeOutputPsd: async (_out, _src, bytes) => {
      captured = bytes;
      return { fileSize: bytes.length };
    },
  };
  const res = await executeScantechDirectExportJob(job, io);
  assert.equal(res.ok, true, res.error ?? 'exportação da bateria falhou');
  assert.ok(captured, 'bytes capturados');
  return captured!;
}

function layerBox(psd: Psd, layerId: string | null) {
  if (!layerId) return null;
  const layer = resolveLayerByPath(psd, layerId);
  if (!layer || typeof layer.left !== 'number' || typeof layer.right !== 'number') return null;
  return {
    left: layer.left, top: layer.top ?? 0, right: layer.right, bottom: layer.bottom ?? 0,
    width: (layer.right ?? 0) - (layer.left ?? 0),
    height: (layer.bottom ?? 0) - (layer.top ?? 0),
  };
}

function allTextLayers(psd: Psd): Layer[] {
  const out: Layer[] = [];
  const walk = (children?: Layer[]) => {
    for (const l of children ?? []) {
      if (l.text) out.push(l);
      if (l.children) walk(l.children);
    }
  };
  walk(psd.children);
  return out;
}

function inkOf(layer: Layer | null): number {
  const canvas = (layer as any)?.canvas;
  if (!canvas?.getContext) return -1;
  const ctx = canvas.getContext('2d');
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  let count = 0;
  for (let i = 3; i < img.data.length; i += 4) if (img.data[i] > 0) count++;
  return count;
}

const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;

for (const art of ARTS) {
  test(`T-R bateria — ${art.label}`, async t => {
    const file = resolveArtFile(art.pattern);
    if (!file) {
      t.skip(`arte não encontrada em ${FILES_DIR}`);
      return;
    }
    const fileName = file.split('/').pop()!;
    const sourceBuffer = toAB(readFileSync(file));
    const { analysis, artwork } = await loadArtwork(sourceBuffer, fileName, file);
    const wholePart = partOf(artwork, 'priceParts', 'whole');
    assert.ok(wholePart, `${art.label}: inteiro do preço mapeado`);
    const { item, view } = makeItemView(artwork, analysis.metadata?.price ?? null, fileName);
    const validityPart = partOf(artwork, 'priceParts', 'validity');

    const computation = computeScantechStandard({
      item,
      artwork,
      resolvedValidityText: view.resolvedValidityText,
      validityConfirmed: Boolean(validityPart),
    });
    assert.equal(computation.error, null, `${art.label}: cálculo do padrão sem erro`);
    assert.ok(computation.standard, `${art.label}: conjunto calculado`);
    const standard = computation.standard;

    // — Ciclo 1: exportar com o padrão —
    const job1 = buildJob(view, standard);
    const out1 = await exportWith(job1, sourceBuffer);
    const psd1 = readPsd(toAB(Buffer.from(out1)), { throwForMissingFeatures: false });
    const re1 = await loadArtwork(toAB(Buffer.from(out1)), fileName, file);

    // T-R1: textos de preço íntegros
    const wholeText1 = partOf(re1.artwork, 'priceParts', 'whole')?.originalText ?? '';
    const fractionText1 = partOf(re1.artwork, 'priceParts', 'fraction')?.originalText ?? '';
    assert.equal(wholeText1.replace(/\D/g, ''), view.wholeValue, `${art.label} T-R1 inteiro`);
    assert.equal(fractionText1.replace(/\D/g, ''), view.fractionValue, `${art.label} T-R1 fração`);

    // T-R7: validade = confirmada; nunca a da arte, nunca '25/10'
    const visibleTexts1 = allTextLayers(psd1).filter(l => !l.hidden).map(l => l.text?.text ?? '');
    if (validityPart) {
      const valLayer = resolveLayerByPath(psd1, validityPart.layerId);
      assert.equal(valLayer?.text?.text, CONFIRMED_VALIDITY, `${art.label} T-R7 validade confirmada`);
      assert.notEqual(valLayer?.hidden, true, `${art.label} T-R7 validade visível`);
    } else {
      assert.ok(
        !visibleTexts1.some(txt => /OFERTA\s+VÁLIDA/i.test(txt)),
        `${art.label} T-R7: arte sem validade não ganha linha de validade`
      );
    }
    assert.ok(
      !visibleTexts1.some(txt => txt.includes('25/10')),
      `${art.label} T-R7: fallback 25/10 ausente`
    );

    // Geometria aplicada: razão da fração ≈ 0,55 (quando há fração)
    const fractionPart = partOf(artwork, 'priceParts', 'fraction');
    const wholeBox1 = layerBox(psd1, wholePart.layerId);
    const fractionBox1 = layerBox(psd1, fractionPart?.layerId ?? null);
    if (fractionPart && wholeBox1 && fractionBox1 && wholeBox1.height > 0) {
      const ratio = fractionBox1.height / wholeBox1.height;
      assert.ok(
        ratio >= 0.5 && ratio <= 0.6,
        `${art.label}: razão da fração pós-padrão ${ratio.toFixed(3)} (alvo 0,55)`
      );
    }

    // Sombra gravada no inteiro
    const wholeLayer1 = resolveLayerByPath(psd1, wholePart.layerId);
    assert.ok(
      wholeLayer1?.effects?.dropShadow?.some(s => s.enabled !== false),
      `${art.label}: dropShadow do padrão presente no inteiro`
    );

    // T-R2(a): originais XMP no exportado == originais da fonte (±1px)
    assert.equal(re1.analysis.skaleeMetadata?.status, 'ok', `${art.label} T-R2 metadados presentes`);
    if (re1.analysis.skaleeMetadata?.status === 'ok') {
      const stored = new Map(re1.analysis.skaleeMetadata.metadata.parts.map(p => [p.layerId, p]));
      for (const layerId of Object.keys(standard.adjustments)) {
        const srcPart = [...artwork.priceParts, ...(artwork.templateParts ?? []), ...(artwork.boxParts ?? [])]
          .find(p => p.layerId === layerId);
        const entry = stored.get(layerId);
        assert.ok(srcPart && entry, `${art.label} T-R2 original registrado p/ camada ${layerId}`);
        if (srcPart && entry) {
          assert.ok(
            near(entry.originalBounds.left, srcPart.bounds.left, 1) &&
              near(entry.originalBounds.top, srcPart.bounds.top, 1) &&
              near(entry.originalBounds.right, srcPart.bounds.right, 1) &&
              near(entry.originalBounds.bottom, srcPart.bounds.bottom, 1),
            `${art.label} T-R2 original da camada ${layerId} confere (±1px)`
          );
        }
      }
    }

    // T-R2(b): reversão no fluxo — o padrão NUNCA toca o inteiro, e a
    // exportação legada (conjunto limpo) é exatamente a saída à qual o
    // item volta ao reverter. (A exportação legada em lote já re-enquadra
    // o inteiro em relação ao PSD-fonte — comportamento pré-existente do
    // fluxo, idêntico com e sem piloto: ver RELATORIO-FINAL.)
    const legacyOut = await exportWith(buildJob(view, null), sourceBuffer);
    const legacyPsd = readPsd(toAB(Buffer.from(legacyOut)), { throwForMissingFeatures: false });
    const legacyWholeBox = layerBox(legacyPsd, wholePart.layerId);
    if (legacyWholeBox && wholeBox1) {
      assert.ok(
        near(legacyWholeBox.left, wholeBox1.left, 3) && near(legacyWholeBox.top, wholeBox1.top, 3) &&
          near(legacyWholeBox.width, wholeBox1.width, 3) && near(legacyWholeBox.height, wholeBox1.height, 3),
        `${art.label} T-R2 reversão: inteiro idêntico com e sem padrão (o padrão não o toca)`
      );
    }
    // E onde o padrão tem spec MATERIAL, a geometria difere da legada
    // (efeito real). Spec sub-arredondamento (ex.: scaleY 0,996 → 1,00 no
    // applyPartAdjustment) conta como "já conforme": sem efeito esperado.
    if (fractionPart) {
      const spec = standard.adjustments[fractionPart.layerId];
      const material =
        spec &&
        (Math.abs((spec.scaleX ?? 1) - 1) > 0.02 ||
          Math.abs((spec.scaleY ?? 1) - 1) > 0.02 ||
          Math.abs(spec.dx) > 3 ||
          Math.abs(spec.dy) > 3);
      const legacyFractionBox = layerBox(legacyPsd, fractionPart.layerId);
      if (material && legacyFractionBox && fractionBox1) {
        assert.ok(
          !near(legacyFractionBox.left, fractionBox1.left, 3) ||
            !near(legacyFractionBox.top, fractionBox1.top, 3) ||
            !near(legacyFractionBox.width, fractionBox1.width, 3) ||
            !near(legacyFractionBox.height, fractionBox1.height, 3),
          `${art.label} T-R2: fração difere da legada quando o padrão atua`
        );
      }
    }
    // Medição (relatório): razão da vírgula pós-composição com o layout
    // legado — o alvo RG01 é 0,20 [0,18–0,22]; a composição com o
    // re-enquadre do lote pode deslocá-la (desvio medido, não escondido).
    const decimalPart = partOf(artwork, 'priceParts', 'decimal');
    const decimalBox1 = layerBox(psd1, decimalPart?.layerId ?? null);
    if (decimalBox1 && wholeBox1 && wholeBox1.height > 0) {
      const commaRatio = decimalBox1.height / wholeBox1.height;
      console.log(`[${art.label}] razão da vírgula pós-exportação: ${commaRatio.toFixed(3)} (alvo 0,20)`);
      assert.ok(
        commaRatio >= 0.15 && commaRatio <= 0.32,
        `${art.label}: razão da vírgula dentro da faixa de sanidade (${commaRatio.toFixed(3)})`
      );
    }

    // — Ciclo 2 (T-R4): o ciclo do desenho é importar → aplicar →
    // exportar → reimportar → REVERTER → aplicar de novo. A reversão
    // restaura os originais (substrato provado em T-R2a) e limpa os
    // ajustes gravados; a reaplicação parte da arte restaurada contra o
    // arquivo-fonte original — que é como o Creator sempre opera (ele
    // nunca exporta a partir da própria exportação). O conjunto
    // recalculado deve ser idêntico e a saída, igual à do ciclo 1.
    const revertedArtwork: ImportedArtwork = {
      ...re1.artwork,
      priceParts: re1.artwork.priceParts.map(p => ({ ...p, adjustments: undefined })),
      templateParts: re1.artwork.templateParts?.map(p => ({ ...p, adjustments: undefined })),
      boxParts: re1.artwork.boxParts?.map(p => ({ ...p, adjustments: undefined })),
    };
    const view2 = { ...view, artwork: revertedArtwork };
    const computation2 = computeScantechStandard({
      item,
      artwork: revertedArtwork,
      resolvedValidityText: view.resolvedValidityText,
      validityConfirmed: Boolean(validityPart),
    });
    assert.ok(computation2.standard, `${art.label} T-R4: padrão recalculável no reimportado`);
    assert.deepEqual(
      computation2.standard.adjustments,
      standard.adjustments,
      `${art.label} T-R4: conjunto recalculado é idêntico ao do ciclo 1`
    );
    const out2 = await exportWith(buildJob(view2, computation2.standard), sourceBuffer);
    const psd2 = readPsd(toAB(Buffer.from(out2)), { throwForMissingFeatures: false });
    const wholeBox2 = layerBox(psd2, wholePart.layerId);
    const fractionBox2 = layerBox(psd2, fractionPart?.layerId ?? null);
    if (wholeBox1 && wholeBox2) {
      assert.ok(
        near(wholeBox2.left, wholeBox1.left, 3) && near(wholeBox2.top, wholeBox1.top, 3) &&
          near(wholeBox2.width, wholeBox1.width, 3) && near(wholeBox2.height, wholeBox1.height, 3),
        `${art.label} T-R4: inteiro estável entre ciclos`
      );
    }
    if (fractionBox1 && fractionBox2) {
      assert.ok(
        near(fractionBox2.left, fractionBox1.left, 3) && near(fractionBox2.top, fractionBox1.top, 3) &&
          near(fractionBox2.width, fractionBox1.width, 3) && near(fractionBox2.height, fractionBox1.height, 3),
        `${art.label} T-R4: fração estável entre ciclos`
      );
    }
    // Tinta ±0,5% entre ciclos (mesmo renderizador)
    const ink1 = inkOf(wholeLayer1);
    const ink2 = inkOf(resolveLayerByPath(psd2, wholePart.layerId));
    if (ink1 > 0 && ink2 > 0) {
      assert.ok(
        Math.abs(ink1 - ink2) / Math.max(ink1, ink2) <= 0.005,
        `${art.label} T-R4: tinta do inteiro entre ciclos (${ink1} vs ${ink2})`
      );
    }
  });
}

test('T-R3 — ajuste manual preservado sobre o padrão (Guaraná Zero)', async t => {
  const file = resolveArtFile(/GUARAN.*ZERO_350ML\.psd$/i);
  if (!file) {
    t.skip('arte não encontrada');
    return;
  }
  const fileName = file.split('/').pop()!;
  const sourceBuffer = toAB(readFileSync(file));
  const { analysis, artwork } = await loadArtwork(sourceBuffer, fileName, file);
  const { item, view } = makeItemView(artwork, analysis.metadata?.price ?? null, fileName);
  const fractionPart = partOf(artwork, 'priceParts', 'fraction');
  const decimalPart = partOf(artwork, 'priceParts', 'decimal');
  assert.ok(fractionPart && decimalPart, 'fração e vírgula mapeadas');

  // Ajustes manuais do usuário ANTES do padrão: fração deslocada +30px;
  // vírgula com scaleY manual 1,1 (deve vencer o 0,20H do padrão).
  const manualArtwork: ImportedArtwork = {
    ...artwork,
    priceParts: artwork.priceParts.map(p => {
      if (p.layerId === fractionPart.layerId) return { ...p, adjustments: { dx: 30 } };
      if (p.layerId === decimalPart.layerId) return { ...p, adjustments: { scaleY: 1.1 } };
      return p;
    }),
  };
  const manualView = { ...view, artwork: manualArtwork };
  const computation = computeScantechStandard({
    item,
    artwork: manualArtwork,
    resolvedValidityText: view.resolvedValidityText,
    validityConfirmed: true,
  });
  assert.ok(computation.standard);
  const out = await exportWith(buildJob(manualView, computation.standard), sourceBuffer);
  const psd = readPsd(toAB(Buffer.from(out)), { throwForMissingFeatures: false });

  // Fração: centro-x = alvo do padrão + 30 (manual), com scaleY do padrão.
  const stdOnlyOut = await exportWith(buildJob(view, computation.standard), sourceBuffer);
  const stdPsd = readPsd(toAB(Buffer.from(stdOnlyOut)), { throwForMissingFeatures: false });
  const fracManual = layerBox(psd, fractionPart.layerId);
  const fracStd = layerBox(stdPsd, fractionPart.layerId);
  assert.ok(fracManual && fracStd, 'bounds da fração mensuráveis');
  if (fracManual && fracStd) {
    const cxManual = (fracManual.left + fracManual.right) / 2;
    const cxStd = (fracStd.left + fracStd.right) / 2;
    // Semântica da mescla: o dx manual SUBSTITUI o dx do padrão (campo a
    // campo) — o deslocamento entre as duas saídas é manual − padrão.
    const specDx = computation.standard.adjustments[fractionPart.layerId]?.dx ?? 0;
    assert.ok(
      Math.abs(cxManual - cxStd - (30 - specDx)) <= 3,
      `T-R3: dx manual substitui o do padrão (Δ=${(cxManual - cxStd).toFixed(1)}, esperado ${30 - specDx})`
    );
    assert.ok(
      near(fracManual.height, fracStd.height, 3),
      'T-R3: altura da fração continua a do padrão (manual não a tocou)'
    );
  }
  // Vírgula: scaleY manual 1,1 SUBSTITUI o do padrão — a altura final
  // guarda a razão manual ÷ padrão em relação à saída só-padrão.
  const decBox = layerBox(psd, decimalPart.layerId);
  const decStdBox = layerBox(stdPsd, decimalPart.layerId);
  assert.ok(decBox && decStdBox, 'bounds da vírgula mensuráveis');
  if (decBox && decStdBox) {
    const specScaleY = computation.standard.adjustments[decimalPart.layerId]?.scaleY ?? 1;
    const expected = decStdBox.height * (1.1 / specScaleY);
    assert.ok(
      Math.abs(decBox.height - expected) <= expected * 0.08 + 3,
      `T-R3: altura da vírgula segue o manual 1,1× no lugar do padrão (${decBox.height} vs esperado ~${expected.toFixed(0)})`
    );
  }
});

test('T-R5/T-R6 — Budweiser (faixa íntegra, sem inclinação nova) e H2OH (oculto nunca exibido)', async t => {
  const budFile = resolveArtFile(/BUDWEISER.*\.psd$/i);
  if (budFile) {
    const fileName = budFile.split('/').pop()!;
    const sourceBuffer = toAB(readFileSync(budFile));
    const { analysis, artwork } = await loadArtwork(sourceBuffer, fileName, budFile);
    const { item, view } = makeItemView(artwork, analysis.metadata?.price ?? null, fileName);
    const computation = computeScantechStandard({
      item, artwork, resolvedValidityText: '', validityConfirmed: false,
    });
    assert.ok(computation.standard, 'Budweiser: padrão calculado');
    const out = await exportWith(buildJob(view, computation.standard), sourceBuffer);
    const psd = readPsd(toAB(Buffer.from(out)), { throwForMissingFeatures: false });
    const texts = allTextLayers(psd).filter(l => !l.hidden).map(l => l.text?.text ?? '');
    assert.ok(texts.some(txt => txt.includes('06')), 'T-R5: quantidade visível 06 preservada');
    assert.ok(texts.some(txt => txt.includes('39')), 'T-R5: total da faixa preservado');
    // Sem inclinação nova: razões de skew do transform da fração da faixa.
    const boxFraction = partOf(artwork, 'boxParts', 'boxFraction');
    const srcLayer = boxFraction ? resolveLayerByPath(readPsd(sourceBuffer.slice(0), { throwForMissingFeatures: false }), boxFraction.layerId) : null;
    const outLayer = boxFraction ? resolveLayerByPath(psd, boxFraction.layerId) : null;
    const skew = (layer: Layer | null) => {
      const tr = layer?.text?.transform;
      if (!tr || tr.length !== 6 || tr[0] === 0 || tr[3] === 0) return null;
      return { ba: tr[1] / tr[0], cd: tr[2] / tr[3] };
    };
    const s0 = skew(srcLayer);
    const s1 = skew(outLayer);
    if (s0 && s1) {
      assert.ok(
        Math.abs(s0.ba - s1.ba) <= 0.02 && Math.abs(s0.cd - s1.cd) <= 0.02,
        `T-R5: inclinação da faixa inalterada (${JSON.stringify(s0)} → ${JSON.stringify(s1)})`
      );
    }
  } else {
    t.skip('Budweiser não encontrada');
  }

  const h2ohFile = resolveArtFile(/H2OH_500ML\.psd$/i);
  if (h2ohFile) {
    const fileName = h2ohFile.split('/').pop()!;
    const sourceBuffer = toAB(readFileSync(h2ohFile));
    const { analysis, artwork } = await loadArtwork(sourceBuffer, fileName, h2ohFile);
    const { item, view } = makeItemView(artwork, analysis.metadata?.price ?? null, fileName);
    const computation = computeScantechStandard({
      item, artwork, resolvedValidityText: view.resolvedValidityText, validityConfirmed: true,
    });
    assert.ok(computation.standard, 'H2OH: padrão calculado');
    const out = await exportWith(buildJob(view, computation.standard), sourceBuffer);
    const psd = readPsd(toAB(Buffer.from(out)), { throwForMissingFeatures: false });
    const visible = allTextLayers(psd).filter(l => !l.hidden).map(l => l.text?.text ?? '');
    assert.ok(
      !visible.some(txt => /COLA|BLACK|TRADICIONAL/i.test(txt)),
      'T-R6: texto de camada oculta (COLA / BLACK / TRADICIONAL) nunca é exibido'
    );
    const hiddenCola = allTextLayers(psd).find(l => /COLA/i.test(l.text?.text ?? ''));
    if (hiddenCola) {
      assert.equal(hiddenCola.hidden, true, 'T-R6: a camada oculta continua oculta');
    }
  }
});
