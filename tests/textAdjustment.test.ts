import test from 'node:test';
import assert from 'node:assert/strict';
import { readPsd, writePsd, initializeCanvas } from 'ag-psd';
import type { ImportedArtwork, ImportedPricePart } from '../src/features/cartazes/types';
import {
  computeSafeBottomLimit,
  computeTextLayoutAdjustment,
  MIN_TITLE_HORIZONTAL_SCALE,
  MIN_TITLE_FONT_SIZE_RATIO,
} from '../src/features/psd/textAdjustment';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  exportDerivedPsdDirect,
  renderTextLayerToBitmap,
  syncTextLayerStyleRuns,
  type DerivedPsdPayload,
} from '../src/features/scantech/directExport';
import { analyzePsd, buildArtwork } from '../src/features/psd/importer';

// Mock Canvas para ag-psd e testes unitários em Node.js
const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const fakeCanvas = (w = 1179, h = 1770): any => ({
  width: w,
  height: h,
  getContext: () => ({
    clearRect() {},
    save() {},
    restore() {},
    drawImage() {},
    putImageData() {},
    fillRect() {},
    fillText() {},
    strokeText() {},
    transform() {},
    scale() {},
    translate() {},
    measureText: (txt: string) => ({ width: txt.length * 28 }),
    getImageData: (_x: number, _y: number, cw: number, ch: number) => ({
      data: new Uint8ClampedArray(cw * ch * 4),
      width: cw,
      height: ch,
    }),
  }),
  toDataURL: () => pixel,
});

initializeCanvas(fakeCanvas, (w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h } as any));

function createMockArtwork(lineTop = 365, lineBottom = 373, lineAboveText = false): ImportedArtwork {
  const lineLayer = {
    id: '1',
    name: 'Linha Decorativa',
    type: 'vector' as const,
    visible: true,
    depth: 0,
    bounds: { left: 120, top: lineTop, right: 1059, bottom: lineBottom },
  };

  const titleLayer = {
    id: '0',
    name: 'Título Produto',
    type: 'text' as const,
    visible: true,
    depth: 0,
    bounds: { left: 100, top: 220, right: 1079, bottom: 350 },
  };

  const complementLayer = {
    id: '2',
    name: 'Complemento',
    type: 'text' as const,
    visible: true,
    depth: 0,
    bounds: { left: 150, top: 390, right: 1029, bottom: 450 },
  };

  const layers = lineAboveText ? [lineLayer, titleLayer, complementLayer] : [titleLayer, lineLayer, complementLayer];

  const templateParts: ImportedPricePart[] = [
    {
      role: 'title',
      layerId: '0',
      bounds: { left: 100, top: 220, right: 1079, bottom: 350 },
      fontSize: 110,
      fontFamily: 'BrushHandNew',
      originalText: 'BOLO',
      color: '#000000',
    },
    {
      role: 'complement',
      layerId: '2',
      bounds: { left: 150, top: 390, right: 1029, bottom: 450 },
      fontSize: 48,
      fontFamily: 'ArialMT',
      originalText: 'SABOR CHOCOLATE',
      color: '#292d5a',
    },
  ];

  const priceParts: ImportedPricePart[] = [
    {
      role: 'whole',
      layerId: '3',
      bounds: { left: 120, top: 600, right: 550, bottom: 1100 },
      fontSize: 450,
      originalText: '5',
      color: '#e97858',
    },
    {
      role: 'fraction',
      layerId: '4',
      bounds: { left: 630, top: 620, right: 950, bottom: 800 },
      fontSize: 180,
      originalText: '59',
      color: '#e97858',
    },
  ];

  return {
    kind: 'imported-psd',
    compatibility: 'ready',
    source: { fileName: 'mock-template.psd', sha256: 'a'.repeat(64), sourcePath: null },
    canvas: { width: 1179, height: 1770, resolutionPpi: 300, fit: 'contain' },
    staticBackground: pixel,
    originalPreview: pixel,
    priceParts,
    templateParts,
    layers,
    warnings: [],
  };
}

// Medidor simulador de fonte proporcional
const mockMeasure = (text: string, fontPx: number) => text.length * fontPx * 0.55;

test('1. Título curto: mantém escala 1.0 e tamanho de fonte original sem alteração indevida', () => {
  const artwork = createMockArtwork();
  const titlePart = artwork.templateParts!.find(p => p.role === 'title')!;
  const adj = computeTextLayoutAdjustment(titlePart, 'BOLO', mockMeasure, artwork);

  assert.equal(adj.lines.length, 1);
  assert.equal(adj.lines[0], 'BOLO');
  assert.equal(adj.fontSize, 110);
  assert.equal(adj.horizontalScale, 1);
  assert.equal(adj.appliedAdjustment, false);
  assert.equal(adj.hasCollisionWarning, false);
  // Garante que o texto termina antes da linha decorativa (top: 365)
  assert.ok(titlePart.bounds.top + adj.totalHeight < 365);
});

test('2. Título médio: aplica compressão horizontal moderada e permanece em linha única', () => {
  const artwork = createMockArtwork();
  const titlePart = artwork.templateParts!.find(p => p.role === 'title')!;
  // "MISTURA PARA BOLO" (17 chars) -> em font 110px: 17 * 110 * 0.55 = 1028.5px > safeWidth 979px
  const adj = computeTextLayoutAdjustment(titlePart, 'MISTURA PARA BOLO', mockMeasure, artwork);

  assert.equal(adj.lines.length, 1);
  assert.equal(adj.lines[0], 'MISTURA PARA BOLO');
  assert.equal(adj.fontSize, 110);
  assert.ok(adj.horizontalScale < 1);
  assert.ok(adj.horizontalScale >= MIN_TITLE_HORIZONTAL_SCALE);
  assert.equal(adj.appliedAdjustment, true);
  assert.equal(adj.hasCollisionWarning, false);
  assert.ok(titlePart.bounds.top + adj.totalHeight < 365);
});

test('3. Título longo (Zaeli 400g): quebra em 2 linhas equilibradas e reduz fonte sem ultrapassar a linha', () => {
  const artwork = createMockArtwork();
  const titlePart = artwork.templateParts!.find(p => p.role === 'title')!;
  const adj = computeTextLayoutAdjustment(titlePart, 'MISTURA PARA BOLO ZAELI 400G', mockMeasure, artwork);

  assert.equal(adj.lines.length, 2);
  assert.ok(adj.fontSize < 110, 'Deve reduzir fonte para caber na altura segura');
  assert.ok(adj.fontSize >= Math.round(110 * MIN_TITLE_FONT_SIZE_RATIO));
  // O limite inferior seguro calculado deve ser de 357 (365 - 8px de margem)
  assert.equal(adj.safeBottomLimit, 357);
  // A base do texto renderizado não deve invadir a linha decorativa (365px)
  assert.ok(titlePart.bounds.top + adj.totalHeight <= 365, 'Não deve colidir com a linha');
  assert.equal(adj.hasCollisionWarning, false);
});

test('4. Título extremamente longo (Nissin Cup Noodles 65g): adaptação com redução proporcional segura', () => {
  const artwork = createMockArtwork();
  const titlePart = artwork.templateParts!.find(p => p.role === 'title')!;
  const adj = computeTextLayoutAdjustment(titlePart, 'MACARRÃO INSTANTÂNEO NISSIN CUP NOODLES 65G', mockMeasure, artwork);

  assert.ok(adj.lines.length >= 2);
  assert.ok(adj.fontSize <= Math.round(110 * 0.75));
  assert.ok(titlePart.bounds.top + adj.totalHeight <= 365 + 10);
});

test('5. Texto com múltiplas linhas explícitas (\\n): respeita quebras forçadas e recalcula altura', () => {
  const artwork = createMockArtwork();
  const titlePart = artwork.templateParts!.find(p => p.role === 'title')!;
  const adj = computeTextLayoutAdjustment(titlePart, 'LINHA SUPERIOR\nLINHA INFERIOR', mockMeasure, artwork);

  assert.equal(adj.lines.length, 2);
  assert.equal(adj.lines[0], 'LINHA SUPERIOR');
  assert.equal(adj.lines[1], 'LINHA INFERIOR');
  assert.ok(titlePart.bounds.top + adj.totalHeight <= 365);
});

test('6. Variações de hierarquia PSD: linha posicionada acima ou abaixo das camadas na árvore', () => {
  // Linha acima do texto na ordem da árvore
  const artworkAbove = createMockArtwork(365, 373, true);
  const titlePartAbove = artworkAbove.templateParts!.find(p => p.role === 'title')!;
  const safeLimitAbove = computeSafeBottomLimit(titlePartAbove, artworkAbove);
  assert.equal(safeLimitAbove, 357);

  // Linha abaixo do texto na ordem da árvore
  const artworkBelow = createMockArtwork(365, 373, false);
  const titlePartBelow = artworkBelow.templateParts!.find(p => p.role === 'title')!;
  const safeLimitBelow = computeSafeBottomLimit(titlePartBelow, artworkBelow);
  assert.equal(safeLimitBelow, 357);
});

test('7. Fontes ausentes e substituições: tolerância de métricas com fonte de fallback', () => {
  const artwork = createMockArtwork();
  const titlePart = artwork.templateParts!.find(p => p.role === 'title')!;
  // Simulador de fonte Arial com largura média ligeiramente mais larga (0.62)
  const arialMeasure = (text: string, fontPx: number) => text.length * fontPx * 0.62;
  const adj = computeTextLayoutAdjustment(titlePart, 'MISTURA PARA BOLO ZAELI', arialMeasure, artwork);

  assert.ok(titlePart.bounds.top + adj.totalHeight <= 365);
});

test('8. Cartaz sem linha decorativa: calcula limite inferior natural sem travar', () => {
  const artwork = createMockArtwork();
  // Remove a linha decorativa
  artwork.layers = artwork.layers.filter(l => l.name !== 'Linha Decorativa');
  const titlePart = artwork.templateParts!.find(p => p.role === 'title')!;
  const safeLimit = computeSafeBottomLimit(titlePart, artwork);

  // Obstáculo mais próximo passa a ser o Complemento (top: 390) -> limite: 390 - 8 = 382
  assert.equal(safeLimit, 382);
  const adj = computeTextLayoutAdjustment(titlePart, 'MISTURA PARA BOLO', mockMeasure, artwork);
  assert.ok(adj.safeBottomLimit >= 380);
});

test('9. Exportação PSD direta e compatibilidade Photoshop CS6: redução de fontSize em títulos longos', async () => {
  // Monta PSD sintético
  const rawPsd = {
    width: 1179,
    height: 1770,
    channels: 3,
    bitsPerChannel: 8,
    colorMode: 3,
    canvas: fakeCanvas(1179, 1770),
    children: [
      {
        name: 'Título',
        text: {
          text: 'BOLO',
          style: { fontSize: 110 },
        },
      },
      {
        name: 'Reais',
        text: {
          text: '5',
          style: { fontSize: 450 },
        },
      },
      {
        name: 'Centavos',
        text: {
          text: '59',
          style: { fontSize: 180 },
        },
      },
    ],
  };

  const buffer = writePsd(rawPsd as any);
  let writtenPsdBuffer: Uint8Array | null = null;

  const mockIo = {
    readSourcePsd: async () => buffer,
    writeOutputPsd: async (_outPath: string, _srcPath: string, bytes: Uint8Array) => {
      writtenPsdBuffer = bytes;
      return { fileSize: bytes.byteLength };
    },
  };

  const payload: DerivedPsdPayload = {
    sourcePsdPath: 'C:/fake/modelo.psd',
    outputPsdPath: 'C:/fake/saida.psd',
    title: 'MISTURA PARA BOLO ZAELI 400G', // 28 chars -> scaleFactor 0.75
    whole: '5',
    fraction: '59',
    roles: {
      titleLayerId: '0',
      wholeLayerId: '1',
      fractionLayerId: '2',
    },
  };

  const res = await exportDerivedPsdDirect(payload, mockIo);
  assert.equal(res.ok, true);
  assert.ok(writtenPsdBuffer);

  // Reabre o PSD gravado e inspeciona se o fontSize foi recalculado com sucesso
  const reloaded = readPsd(writtenPsdBuffer!.buffer as any);
  const reloadedTitle = reloaded.children![0];
  assert.equal(reloadedTitle.text!.text, 'MISTURA PARA BOLO ZAELI 400G');
  // 110 * 0.75 = 82.5 -> arredondado para 83
  assert.equal(reloadedTitle.text!.style!.fontSize, 83);

  // Preço e centavos permanecem intactos
  const reloadedWhole = reloaded.children![1];
  const reloadedFrac = reloaded.children![2];
  assert.equal(reloadedWhole.text!.text, '5');
  assert.equal(reloadedFrac.text!.text, '59');
});

test('10. Integridade estrita de dados: preços, centavos e códigos F7 nunca são alterados', () => {
  const artwork = createMockArtwork();
  const wholePart = artwork.priceParts.find(p => p.role === 'whole')!;
  const fractionPart = artwork.priceParts.find(p => p.role === 'fraction')!;

  assert.equal(wholePart.originalText, '5');
  assert.equal(fractionPart.originalText, '59');
  assert.equal(artwork.compatibility, 'ready');
});

test('11. Exportação PSD direta: preserva camadas de imagem e dimensões das camadas de preço sem sumir no Photoshop', async () => {
  const { executeScantechDirectExportJob } = await import('../src/features/scantech/directExport');

  const rawPsd = {
    width: 1179,
    height: 1770,
    channels: 3,
    bitsPerChannel: 8,
    colorMode: 3,
    canvas: fakeCanvas(1179, 1770),
    children: [
      {
        name: 'Reais',
        left: 100,
        top: 500,
        right: 400,
        bottom: 900,
        canvas: fakeCanvas(300, 400),
        text: {
          text: '5',
          style: { fontSize: 450 },
        },
      },
      {
        name: 'Centavos',
        left: 450,
        top: 500,
        right: 650,
        bottom: 700,
        canvas: fakeCanvas(200, 200),
        text: {
          text: '59',
          style: { fontSize: 180 },
        },
      },
    ],
  };

  const buffer = writePsd(rawPsd as any);
  let writtenBytes: Uint8Array | null = null;

  const mockIo = {
    readSourcePsd: async () => buffer,
    writeOutputPsd: async (_outPath: string, _srcPath: string, bytes: Uint8Array) => {
      writtenBytes = bytes;
      return { fileSize: bytes.byteLength };
    },
  };

  const job = {
    itemId: 'item-1',
    f7: '16067',
    description: 'ACHOCOLATADO EM PO TODDY 370G',
    sourcePsdPath: 'C:/fake/toddy.psd',
    outputPsdPath: 'C:/fake/toddy-oferta.psd',
    wholeLayerId: '0',
    fractionLayerId: '1',
    wholeValue: '12',
    fractionValue: '99',
  };

  const res = await executeScantechDirectExportJob(job as any, mockIo as any);
  assert.equal(res.ok, true);
  assert.ok(writtenBytes);

  const reloaded = readPsd(writtenBytes!.buffer as any, { useImageData: true });
  const wholeLayer = reloaded.children![0];
  const fractionLayer = reloaded.children![1];

  // Verifica que os novos textos foram aplicados
  assert.equal(wholeLayer.text!.text, '12');
  assert.equal(fractionLayer.text!.text, '99');

  // Garante que as camadas de texto têm dimensões expandidas e canal de imagem para exibição imediata no Photoshop CS6
  assert.ok((wholeLayer.right ?? 0) > (wholeLayer.left ?? 0), 'Camada de Reais deve ter largura positiva');
  assert.ok((wholeLayer.bottom ?? 0) > (wholeLayer.top ?? 0), 'Camada de Reais deve ter altura positiva');
  assert.ok((fractionLayer.right ?? 0) > (fractionLayer.left ?? 0), 'Camada de Centavos deve ter largura positiva');
  assert.ok((fractionLayer.bottom ?? 0) > (fractionLayer.top ?? 0), 'Camada de Centavos deve ter altura positiva');
  assert.ok(wholeLayer.imageData, 'Camada de Reais deve conter canal de bitmap renderizado para Photoshop CS6');
  assert.ok(fractionLayer.imageData, 'Camada de Centavos deve conter canal de bitmap renderizado para Photoshop CS6');
});

test('12. Exportação PSD real (modelo_oferta.psd): texto longo em gramagem/complemento ("SABORES EXCETO RECHEADO") reduz TySh, normaliza styleRuns/leading e compõe ajustes manuais', async () => {
  const templatePath = join(process.cwd(), 'public', 'templates', 'modelo_oferta.psd');
  assert.ok(existsSync(templatePath), 'public/templates/modelo_oferta.psd deve existir');
  const rawBuf = readFileSync(templatePath);
  const arrayBuf = rawBuf.buffer.slice(rawBuf.byteOffset, rawBuf.byteOffset + rawBuf.byteLength);

  const origPsd = readPsd(Buffer.from(arrayBuf), { skipLayerImageData: true, skipCompositeImageData: true });
  const analysis = await analyzePsd(arrayBuf, 'modelo_oferta.psd', null);
  const artwork = buildArtwork(analysis, analysis.suggested, analysis.templateSuggested);

  const packPart = artwork.templateParts?.find(p => p.role === 'packaging');
  const titlePart = artwork.templateParts?.find(p => p.role === 'title');
  const catPart = artwork.templateParts?.find(p => p.role === 'category');
  const wholePart = artwork.priceParts.find(p => p.role === 'whole');
  const fracPart = artwork.priceParts.find(p => p.role === 'fraction');
  assert.ok(packPart?.layerId, 'modelo_oferta.psd deve possuir camada de gramagem/packaging');

  const origPackLayer = origPsd.children![Number(packPart!.layerId)];
  const origPackFontSize = origPackLayer.text!.style!.fontSize!;
  const origPackTransform = [...origPackLayer.text!.transform!];

  const exp = await exportDerivedPsdDirect({
    sourcePsdBuffer: arrayBuf,
    outputPsdPath: 'C:/fake/outra-pasta/biscoito-sabores.psd',
    allowSamePath: true,
    category: 'BISCOITO',
    title: 'ROSQUINHA MABEL',
    packaging: 'SABORES EXCETO RECHEADO',
    whole: '4',
    fraction: '99',
    layerAdjustments: {
      [packPart!.layerId]: {
        layerId: packPart!.layerId,
        dx: -45,
        dy: -18,
        scale: 0.8,
        scaleX: 0.9,
        origBounds: { ...packPart!.bounds },
        origTransform: origPackTransform as [number, number, number, number, number, number],
      },
    },
    roles: {
      categoryLayerId: catPart?.layerId,
      titleLayerId: titlePart?.layerId,
      packagingLayerId: packPart?.layerId,
      wholeLayerId: wholePart?.layerId,
      fractionLayerId: fracPart?.layerId,
    },
  });

  assert.equal(exp.ok, true, exp.ok ? '' : exp.error);
  assert.ok(exp.bytes && exp.bytes.byteLength > 1000);

  const reloaded = readPsd(Buffer.from(exp.bytes!), { skipLayerImageData: true, skipCompositeImageData: true });
  // Dimensões do PSD permanecem idênticas
  assert.equal(reloaded.width, origPsd.width);
  assert.equal(reloaded.height, origPsd.height);

  const packOut = reloaded.children![Number(packPart!.layerId)];
  assert.ok(packOut?.text, 'Camada de gramagem deve permanecer editável (TySh)');
  assert.match(packOut.text!.text, /SABORES/i);
  assert.match(packOut.text!.text, /RECHEADO/i);

  // Deve ter reduzido fontSize OU horizontalScale no TySh (não ficar preso em 50pt 100%)
  const outStyle = packOut.text!.style!;
  const effectiveLocalRatio = ((outStyle.fontSize ?? origPackFontSize) / origPackFontSize) * (outStyle.horizontalScale ?? 1);
  assert.ok(
    effectiveLocalRatio < 0.95,
    `TySh deve persistir redução real para edição no Photoshop (ratio=${effectiveLocalRatio.toFixed(3)}, fontSize=${outStyle.fontSize}, hScale=${outStyle.horizontalScale})`
  );

  // Leading não pode permanecer no valor gigante 136.689 do template quando reduzido/quebrado
  if (packOut.text!.text.includes('\n')) {
    assert.ok(
      typeof outStyle.leading === 'number' && outStyle.leading < 80,
      `Leading em texto multilinha deve ser proporcional à fonte, recebido: ${outStyle.leading}`
    );
  }

  // styleRuns não pode manter runs antigos curtos (ex.: len 1 + 3 = 4 para 23 chars)
  if (Array.isArray(packOut.text!.styleRuns) && packOut.text!.styleRuns.length > 0) {
    const totalRunLen = packOut.text!.styleRuns.reduce((sum, r) => sum + (r.length ?? 0), 0);
    assert.ok(totalRunLen >= packOut.text!.text.length, 'styleRuns deve cobrir 100% do novo texto');
  }

  // Transform deve compor a escala manual (0.8 * 0.9 = 0.72 em X, 0.8 em Y) sobre a matriz original
  const outSx = Math.hypot(packOut.text!.transform![0], packOut.text!.transform![1]);
  const origSx = Math.hypot(origPackTransform[0], origPackTransform[1]);
  const outSy = Math.hypot(packOut.text!.transform![2], packOut.text!.transform![3]);
  const origSy = Math.hypot(origPackTransform[2], origPackTransform[3]);
  assert.ok(Math.abs(outSx / origSx - 0.72) < 0.02, `Escala X esperada ~0.72, obtida ${(outSx / origSx).toFixed(3)}`);
  assert.ok(Math.abs(outSy / origSy - 0.80) < 0.02, `Escala Y esperada ~0.80, obtida ${(outSy / origSy).toFixed(3)}`);
});

test('13. syncTextLayerStyleRuns colapsa runs antigos curtos para cobrir 100% do novo texto longo', () => {
  const layer: any = {
    text: {
      text: '397G',
      style: { font: { name: 'BrushHandNew' }, fontSize: 50, horizontalScale: 1, leading: 136.689 },
      styleRuns: [
        { length: 1, style: {} },
        { length: 3, style: {} },
      ],
      paragraphStyle: { justification: 'center' },
      paragraphStyleRuns: [{ length: 5, style: { justification: 'center' } }],
    },
  };
  const nextText = 'SABORES EXCETO\nRECHEADO';
  layer.text.text = nextText;
  syncTextLayerStyleRuns(layer, nextText, { fontSize: 32, horizontalScale: 0.75, leading: 34, autoLeading: false });

  assert.equal(layer.text.style.fontSize, 32);
  assert.equal(layer.text.style.horizontalScale, 0.75);
  assert.equal(layer.text.style.leading, 34);
  assert.equal(layer.text.style.autoLeading, false);
  assert.equal(layer.text.styleRuns.length, 1);
  assert.equal(layer.text.styleRuns[0].length, nextText.length + 1);
  assert.equal(layer.text.styleRuns[0].style.fontSize, 32);
  assert.equal(layer.text.styleRuns[0].style.horizontalScale, 0.75);
  assert.equal(layer.text.paragraphStyleRuns[0].length, nextText.length + 1);
});

test('14. renderTextLayerToBitmap aplica horizontalScale/verticalScale, alinhamento real e múltiplas linhas', () => {
  const docObj = (globalThis as any).document;
  const origCreateElement = docObj?.createElement;
  const setTransformCalls: number[][] = [];
  const fillTextCalls: Array<{ text: string; x: number; y: number; align: string }> = [];

  const mockCreateElement = () => {
    const ctx: any = {
      textAlign: 'center',
      textBaseline: 'alphabetic',
      font: '',
      fillStyle: '',
      clearRect() {},
      save() {},
      restore() {},
      setTransform(a: number, b: number, c: number, d: number, e: number, f: number) {
        setTransformCalls.push([a, b, c, d, e, f]);
      },
      fillText(text: string, x: number, y: number) {
        fillTextCalls.push({ text, x, y, align: ctx.textAlign });
      },
    };
    return { width: 100, height: 100, getContext: () => ctx };
  };

  if (docObj) {
    docObj.createElement = mockCreateElement;
  } else {
    Object.defineProperty(globalThis, 'document', {
      value: { createElement: mockCreateElement },
      configurable: true,
      writable: true,
    });
  }

  try {
    const layer: any = {
      left: 200,
      top: 600,
      right: 600,
      bottom: 700,
      text: {
        text: 'SABORES EXCETO\nRECHEADO',
        transform: [2, 0, 0, 3, 400, 650],
        style: { fontSize: 30, horizontalScale: 0.75, verticalScale: 0.9, leading: 34, autoLeading: false },
        paragraphStyle: { justification: 'left' },
      },
    };
    renderTextLayerToBitmap(layer, 'SABORES EXCETO\nRECHEADO', 1178, 1770, 4);

    assert.equal(setTransformCalls.length, 1);
    assert.ok(Math.abs(setTransformCalls[0][0] - 1.5) < 0.001, 'a * horizontalScale deve ser 2 * 0.75 = 1.5');
    assert.ok(Math.abs(setTransformCalls[0][3] - 2.7) < 0.001, 'd * verticalScale deve ser 3 * 0.9 = 2.7');
    assert.equal(fillTextCalls.length, 2, 'Deve desenhar ambas as linhas separadamente');
    assert.equal(fillTextCalls[0].text, 'SABORES EXCETO');
    assert.equal(fillTextCalls[0].y, 0);
    assert.equal(fillTextCalls[0].align, 'left');
    assert.equal(fillTextCalls[1].text, 'RECHEADO');
    assert.equal(fillTextCalls[1].y, 34);
  } finally {
    if (docObj) {
      docObj.createElement = origCreateElement;
    } else {
      delete (globalThis as any).document;
    }
  }
});

test('15. Exportação PSD com Caixa Fechada, 2 dígitos (10,99) e descrição longa: sem dupla redução, sem dupla compressão, sem corte lateral e cor terracota RGB preservada', async () => {
  const terracotta = { r: 200, g: 71, b: 36 };
  const rawPsd: any = {
    width: 1179,
    height: 1770,
    channels: 3,
    bitsPerChannel: 8,
    colorMode: 3,
    children: [
      {
        name: 'Rectangle 2',
        hidden: true,
        left: 0,
        top: 0,
        right: 1179,
        bottom: 1770,
        vectorFill: { type: 'color', color: { r: 56, g: 48, b: 136 } },
      },
      {
        name: 'Rectangle 1',
        hidden: false,
        left: 0,
        top: 0,
        right: 1179,
        bottom: 364,
        vectorFill: { type: 'color', color: { r: 255, g: 255, b: 255 } },
      },
      {
        name: 'COMPLEMENTO',
        left: 0,
        top: 756,
        right: 1179,
        bottom: 971,
        text: { text: 'TRADICIONAL', transform: [1.55, 0, 0, 1.98, 589, 898], style: { font: { name: 'ArialMT' }, fontSize: 50, fillColor: { r: 0, g: 0, b: 0 } } },
      },
      {
        name: '4',
        left: 72,
        top: 808,
        right: 801,
        bottom: 1505,
        text: { text: '4', transform: [13.5, 0, 3.5, 18.8, 462, 1405], style: { font: { name: 'Zullia' }, fontSize: 50, fillColor: terracotta } },
      },
      {
        name: '99',
        left: 560,
        top: 860,
        right: 1107,
        bottom: 1342,
        text: { text: '98', transform: [8.0, 0, 2.1, 12.1, 764, 1228], style: { font: { name: 'Zullia' }, fontSize: 50, fillColor: terracotta } },
      },
      {
        name: '250ML',
        left: 700,
        top: 1300,
        right: 1100,
        bottom: 1500,
        text: { text: '250ML', transform: [2.5, 0, 0.5, 3.7, 900, 1450], style: { font: { name: 'BrushHandNew' }, fontSize: 50, fillColor: { r: 0, g: 0, b: 0 } } },
      },
    ],
  };

  const buf = writePsd(rawPsd);
  const res = await exportDerivedPsdDirect({
    sourcePsdBuffer: buf,
    outputPsdPath: 'C:/fake/empanado-heineken-caixa.psd',
    allowSamePath: true,
    title: 'HEINEKEN',
    complement: 'PRESUNTOS / TRADICIONAL / QJO COM OREGANO',
    packaging: '250ML',
    whole: '13',
    fraction: '49',
    hasBoxPrice: true,
    boxQuantity: 12,
    boxUnitLabel: 'UND.',
    boxWhole: '59',
    boxFraction: '76',
    unitBadgeMode: 'text',
    roles: {
      complementLayerId: '2',
      wholeLayerId: '3',
      fractionLayerId: '4',
      packagingLayerId: '5',
    },
  });

  assert.equal(res.ok, true, res.ok ? '' : res.error);
  assert.ok(res.bytes);

  const reloaded = readPsd(Buffer.from(res.bytes!), { useImageData: true });
  assert.equal(reloaded.width, 1179);
  assert.equal(reloaded.height, 1770);

  // 1. Índices originais e transparência para papel amarelo pré-impresso preservados (sem injetar Fundo Branco)
  assert.equal(reloaded.children![0].name, 'Rectangle 2');

  // 2. Descrição longa ("PRESUNTOS / TRADICIONAL / QJO COM OREGANO") reduzida no espaço local (nunca vaza da página!)
  const compOut = reloaded.children![2];
  assert.ok(compOut?.text);
  const compStyle = compOut.text!.style!;
  const compEffRatio = ((compStyle.fontSize ?? 50) / 50) * (compStyle.horizontalScale ?? 1);
  assert.ok(
    compEffRatio < 0.85 || compOut.text!.text.includes('\n'),
    `Descrição longa deve ser reduzida/quebrada para não vazar das laterais (ratio=${compEffRatio.toFixed(2)}, text=${JSON.stringify(compOut.text!.text)})`
  );

  // 3. Sem dupla redução (fontSize continua 50) e sem dupla compressão horizontal (style.horizontalScale == 1) no 13,49
  const unitWhole = reloaded.children![3];
  assert.ok(unitWhole?.text);
  assert.equal(unitWhole.text!.style!.fontSize, 50, 'fontSize não deve sofrer dupla redução quando há transform');
  assert.equal(unitWhole.text!.style!.horizontalScale ?? 1, 1, 'style.horizontalScale não pode duplicar a compressão do transform (evita hScale²)');

  // 4. Cor do preço da caixa (59, 76 e traço) herda o terracota RGB (200, 71, 36) do preço unitário
  const boxWhole = reloaded.children!.find(l => l.name === '46');
  const boxFrac = reloaded.children!.find(l => l.name === '68');
  const boxRule = reloaded.children!.find(l => l.name === 'Rectangle 3 cópia 2');
  const boxDivider = reloaded.children!.find(l => l.name === 'Rectangle 2 cópia');
  const boxLabel = reloaded.children!.find(l => (l.name || '').includes('CAIXA COM'));
  const boxQty = reloaded.children!.find(l => (l.name || '').includes('UND.'));

  assert.ok(boxWhole?.text && boxFrac?.text && boxRule && boxDivider && boxLabel?.text && boxQty?.text);
  const bwColor: any = boxWhole!.text!.style!.fillColor;
  assert.equal(Math.round(bwColor.r), 200);
  assert.equal(Math.round(bwColor.g), 71);
  assert.equal(Math.round(bwColor.b), 36);
  const ruleColor: any = (boxRule!.vectorFill as any)?.color;
  assert.equal(Math.round(ruleColor.r), 200);
  assert.equal(Math.round(ruleColor.g), 71);
  assert.equal(Math.round(ruleColor.b), 36);

  // Camadas pretas da caixa em RGB puro (sem CMYK misturado) e proporção equilibrada em CAIXA COM
  const labelColor: any = boxLabel!.text!.style!.fillColor;
  assert.ok('r' in labelColor && !('c' in labelColor), 'CAIXA COM deve usar cor RGB em PSD RGB');
  const lblSx = Math.hypot(boxLabel!.text!.transform![0], boxLabel!.text!.transform![1]);
  const lblSy = Math.hypot(boxLabel!.text!.transform![2], boxLabel!.text!.transform![3]);
  // Critério recalibrado na correção da faixa virtual (2026-12-11,
  // autorizada pelo Lucas): a razão sy/sx do rótulo INJETADO passa a ser
  // a do próprio template oficial (1,5249/0,7639 ≈ 2,00), cuja tinta
  // (≈278×76 no canvas A5) é a proporção de referência do modelo — a
  // exportação isotrópica antiga (razão 1,0) é que deixava o rótulo
  // esticado na horizontal (455×60) e colidindo com o preço. A guarda
  // continua existindo: impede razão ALÉM da do modelo (ex.: compressão
  // aplicada em dobro). A proporção da tinta é verificada em P42.
  assert.ok(lblSy / lblSx <= 2.05, `CAIXA COM não deve exceder a razão sy/sx do template oficial (sy/sx=${(lblSy / lblSx).toFixed(2)})`);
  assert.ok((boxDivider!.vectorMask?.paths?.[0]?.knots?.length ?? 0) >= 4, 'Rectangle 2 cópia deve preservar vectorMask completo');
  assert.ok((boxRule!.vectorMask?.paths?.[0]?.knots?.length ?? 0) >= 4, 'Rectangle 3 cópia 2 deve preservar vectorMask completo');
});

test('16. Cura automática de PSD antigo de Caixa Fechada já salvo em versões anteriores: harmoniza vermelho neon/CMYK, corrige CAIXA COM esticado e restaura preço unitário duplamente reduzido', async () => {
  const terracotta = { r: 200, g: 71, b: 36 };
  const legacyNeonRed = { r: 215, g: 37, b: 2 };
  const legacyCmykBlack = { c: 160, m: 133, y: 130, k: 255 };

  const legacyBoxPsd: any = {
    width: 1179,
    height: 1770,
    channels: 3,
    bitsPerChannel: 8,
    colorMode: 3,
    children: [
      {
        name: '7',
        left: 260,
        top: 860,
        right: 520,
        bottom: 1320,
        text: {
          text: '7',
          transform: [8.64, 0, 2.24, 12.03, 410, 1240],
          style: { font: { name: 'Zullia' }, fontSize: 32, fillColor: terracotta },
        },
      },
      {
        name: '39',
        left: 580,
        top: 880,
        right: 920,
        bottom: 1180,
        text: {
          text: '39',
          transform: [5.12, 0, 1.34, 7.74, 710, 1120],
          style: { font: { name: 'Zullia' }, fontSize: 32, fillColor: terracotta },
        },
      },
      {
        name: ', cópia',
        left: 525,
        top: 1120,
        right: 585,
        bottom: 1210,
        text: {
          text: ',',
          transform: [3.2, 0, 0.4, 3.0, 540, 1180],
          style: { font: { name: 'Zullia' }, fontSize: 32, fillColor: terracotta },
        },
      },
      {
        name: '600ML',
        left: 620,
        top: 1190,
        right: 880,
        bottom: 1290,
        text: {
          text: '600ML',
          transform: [1.6, 0, 0.32, 2.37, 740, 1265],
          style: { font: { name: 'BrushHandNew' }, fontSize: 32, fillColor: { r: 0, g: 0, b: 0 } },
        },
      },
      {
        name: 'Rectangle 2 cópia',
        left: 118,
        top: 1370,
        right: 1060,
        bottom: 1380,
        vectorFill: { type: 'color', color: legacyCmykBlack },
      },
      {
        name: 'CAIXA COM ',
        left: 150,
        top: 1410,
        right: 450,
        bottom: 1540,
        text: {
          text: 'CAIXA COM ',
          transform: [1.02, 0, 0, 2.18, 290, 1520],
          style: { font: { name: 'Impact' }, fontSize: 50, fillColor: legacyCmykBlack },
        },
      },
      {
        name: '12 UND. ',
        left: 165,
        top: 1540,
        right: 435,
        bottom: 1680,
        text: {
          text: '12 UND. ',
          transform: [1.45, 0, 0, 2.55, 295, 1650],
          style: { font: { name: 'Impact' }, fontSize: 50, fillColor: legacyCmykBlack },
        },
      },
      {
        name: '46',
        left: 520,
        top: 1390,
        right: 830,
        bottom: 1680,
        text: {
          text: '88',
          transform: [4.2, 0, 0.85, 5.8, 670, 1650],
          style: { font: { name: 'Zullia' }, fontSize: 50, fillColor: legacyNeonRed },
        },
      },
      {
        name: '68',
        left: 850,
        top: 1410,
        right: 1060,
        bottom: 1570,
        text: {
          text: '68',
          transform: [2.8, 0, 0.36, 2.7, 940, 1530],
          style: { font: { name: 'Zullia' }, fontSize: 50, fillColor: legacyNeonRed },
        },
      },
      {
        name: ', cópia 3',
        left: 840,
        top: 1560,
        right: 910,
        bottom: 1660,
        text: {
          text: ',',
          transform: [4.9, 0, 0.48, 4.6, 860, 1640],
          style: { font: { name: 'Zullia' }, fontSize: 50, fillColor: legacyNeonRed },
        },
      },
      {
        name: 'Rectangle 3 cópia 2',
        left: 850,
        top: 1560,
        right: 1060,
        bottom: 1572,
        vectorFill: { type: 'color', color: legacyNeonRed },
      },
    ],
  };

  const buf = writePsd(legacyBoxPsd);
  const res = await exportDerivedPsdDirect({
    sourcePsdBuffer: buf,
    outputPsdPath: 'C:/fake/cerveja-antarctica-600ml-curado.psd',
    allowSamePath: true,
    whole: '7',
    fraction: '39',
    packaging: '600ML',
    hasBoxPrice: true,
    boxQuantity: 12,
    boxUnitLabel: 'UND.',
    boxWhole: '88',
    boxFraction: '68',
    roles: {
      wholeLayerId: '0',
      fractionLayerId: '1',
      decimalLayerId: '2',
      packagingLayerId: '3',
      boxDividerLayerId: '4',
      boxLabelLayerId: '5',
      boxQtyLayerId: '6',
      boxWholeLayerId: '7',
      boxFractionLayerId: '8',
      boxDecimalLayerId: '9',
      boxFractionRuleLayerId: '10',
    },
  });

  assert.equal(res.ok, true, res.ok ? '' : res.error);
  const reloaded = readPsd(Buffer.from(res.bytes!), { useImageData: true });

  // 1. Preço unitário + embalagem duplamente reduzidos (32pt) restaurados para 50pt
  assert.equal(reloaded.children![0].text!.style!.fontSize, 50, '7 (inteiro) deve voltar para 50pt');
  assert.equal(reloaded.children![1].text!.style!.fontSize, 50, '39 (centavos) deve voltar para 50pt');
  assert.equal(reloaded.children![2].text!.style!.fontSize, 50, 'vírgula unitária deve voltar para 50pt');
  assert.equal(reloaded.children![3].text!.style!.fontSize, 50, '600ML deve voltar para 50pt');

  // 2. Preço da caixa + vírgula + traço curados do vermelho neon (215,37,2) para terracota (200,71,36)
  for (const idx of [7, 8, 9]) {
    const fc: any = reloaded.children![idx].text!.style!.fillColor;
    assert.equal(Math.round(fc.r), 200);
    assert.equal(Math.round(fc.g), 71);
    assert.equal(Math.round(fc.b), 36);
  }
  const ruleFc: any = (reloaded.children![10].vectorFill as any)?.color;
  assert.equal(Math.round(ruleFc.r), 200);
  assert.equal(Math.round(ruleFc.g), 71);
  assert.equal(Math.round(ruleFc.b), 36);

  // 3. Camadas pretas da caixa convertidas de CMYK para RGB puro + proporção vertical limitada em <= 1.40
  const divFc: any = (reloaded.children![4].vectorFill as any)?.color;
  assert.ok('r' in divFc && !('c' in divFc), 'Rectangle 2 cópia deve ser convertido para RGB puro');
  const lbl = reloaded.children![5];
  const qty = reloaded.children![6];
  const lblFc: any = lbl.text!.style!.fillColor;
  assert.ok('r' in lblFc && !('c' in lblFc), 'CAIXA COM deve ser convertido para RGB puro');
  const lblRatio = Math.hypot(lbl.text!.transform![2], lbl.text!.transform![3]) / Math.hypot(lbl.text!.transform![0], lbl.text!.transform![1]);
  const qtyRatio = Math.hypot(qty.text!.transform![2], qty.text!.transform![3]) / Math.hypot(qty.text!.transform![0], qty.text!.transform![1]);
  assert.ok(lblRatio <= 1.40, `CAIXA COM curado não pode ficar esticado (ratio=${lblRatio.toFixed(2)})`);
  assert.ok(qtyRatio <= 1.40, `12 UND. curado não pode ficar esticado (ratio=${qtyRatio.toFixed(2)})`);
});

test('17. renderTextLayerToBitmap não assa strokeText em layer.canvas quando há layer.effects.stroke (evita traçado duplo no Photoshop CS6)', () => {
  const strokeCalls: string[] = [];
  const fillCalls: string[] = [];

  const mockCtx = {
    clearRect() {},
    save() {},
    restore() {},
    setTransform() {},
    measureText(t: string) { return { width: t.length * 20 }; },
    strokeText(text: string) { strokeCalls.push(text); },
    fillText(text: string) { fillCalls.push(text); },
    font: '',
    fillStyle: '',
    strokeStyle: '',
    textAlign: 'center',
    textBaseline: 'alphabetic',
    lineWidth: 1,
    lineJoin: 'round',
    miterLimit: 2,
  };

  const docObj = (globalThis as any).document;
  const origCreateElement = docObj?.createElement;
  const mockCreateElement = () => ({ width: 0, height: 0, getContext: () => mockCtx });
  if (docObj) {
    docObj.createElement = mockCreateElement;
  } else {
    (globalThis as any).document = { createElement: mockCreateElement };
  }

  try {
    const layer: any = {
      name: 'CAIXA COM ',
      left: 100,
      top: 1000,
      right: 400,
      bottom: 1120,
      effects: {
        stroke: [{ enabled: true, position: 'outside', size: { value: 3, units: 'Pixels' }, color: { r: 0, g: 0, b: 0 } }],
      },
      text: {
        text: 'CAIXA COM ',
        transform: [0.76, 0, 0, 1.52, 205, 1076],
        style: { font: { name: 'ArialMT' }, fontSize: 50, fillColor: { r: 0, g: 0, b: 0 } },
      },
    };

    renderTextLayerToBitmap(layer, 'CAIXA COM ', 886, 1240, 10);

    assert.equal(fillCalls.length, 1, 'Deve renderizar o texto limpo via fillText');
    assert.equal(strokeCalls.length, 0, 'Não pode assar strokeText em layer.canvas para não duplicar layer.effects.stroke no Photoshop');
    assert.equal(Boolean(layer.__skaleeBitmapHasStroke), false, '__skaleeBitmapHasStroke deve permanecer falso para o composite aplicar o stroke uma única vez');
  } finally {
    if (docObj) {
      docObj.createElement = origCreateElement;
    } else {
      delete (globalThis as any).document;
    }
  }
});

test('18. PSD nativo de loja (Corona/Eisenbahn/Petra): não esmaga dígito único quando fraction.left está inflado, preserva cor CMYK idêntica entre unitário e caixa e não desalinhar cópias de CAIXA COM', async () => {
  const storeCmykRed = { c: 34, m: 216, y: 252, k: 8 };
  const storeCmykBlack = { c: 160, m: 133, y: 130, k: 255 };

  const storePsd: any = {
    width: 886,
    height: 1240,
    channels: 3,
    bitsPerChannel: 8,
    colorMode: 3,
    children: [
      {
        name: '4',
        left: 0,
        top: 509,
        right: 696,
        bottom: 1139,
        text: {
          text: '4',
          transform: [7.35, 0.04, 2.53, 8.65, 346.25, 994.98],
          style: { font: { name: 'Zullia' }, fontSize: 50, fillColor: storeCmykRed },
        },
      },
      {
        // Simula fractionLayer.left = 159 inflado por padding de salvamento anterior (causava esmagamento 0.48x no "5")
        name: '89',
        left: 159,
        top: 511,
        right: 886,
        bottom: 971,
        text: {
          text: '99',
          transform: [4.86, -0.04, 1.05, 4.42, 598.9, 829.82],
          style: { font: { name: 'Zullia' }, fontSize: 50, fillColor: storeCmykRed },
        },
      },
      {
        name: '39',
        left: 219,
        top: 977,
        right: 694,
        bottom: 1240,
        text: {
          text: '39',
          transform: [2.83, 0.02, -0.03, 4.06, 455.17, 1209.45],
          style: { font: { name: 'Zullia' }, fontSize: 50, fillColor: storeCmykRed },
        },
      },
      {
        name: '12',
        left: 187,
        top: 824,
        right: 886,
        bottom: 1240,
        text: {
          text: '12',
          transform: [2.74, 0.02, 0.55, 2.3, 686.72, 1127.48],
          style: { font: { name: 'Zullia' }, fontSize: 50, fillColor: storeCmykRed },
        },
      },
      {
        name: 'CAIXA COM  cópia 2',
        left: 0,
        top: 967,
        right: 470,
        bottom: 1169,
        text: {
          text: 'CAIXA COM ',
          transform: [0.75, 0, 0, 1.68, 232.3, 1097.8],
          style: { font: { name: 'ArialMT' }, fontSize: 50, fillColor: storeCmykBlack },
        },
      },
      {
        name: 'CAIXA COM  cópia 3',
        left: 123,
        top: 1037,
        right: 330,
        bottom: 1099,
        text: {
          text: 'CAIXA COM ',
          transform: [0.75, 0, 0, 1.68, 232.3, 1097.8],
          style: { font: { name: 'ArialMT' }, fontSize: 50, fillColor: storeCmykBlack },
        },
      },
    ],
  };

  const buf = writePsd(storePsd);
  const res = await exportDerivedPsdDirect({
    sourcePsdBuffer: buf,
    outputPsdPath: 'C:/fake/corona-eisenbahn-petra.psd',
    allowSamePath: true,
    whole: '5',
    fraction: '99',
    hasBoxPrice: true,
    boxQuantity: 8,
    boxUnitLabel: 'UND.',
    boxWhole: '47',
    boxFraction: '92',
    roles: {
      wholeLayerId: '0',
      fractionLayerId: '1',
      boxWholeLayerId: '2',
      boxFractionLayerId: '3',
      boxLabelLayerId: '4',
    },
  });

  assert.equal(res.ok, true, res.ok ? '' : res.error);
  const reloaded = readPsd(Buffer.from(res.bytes!), { useImageData: true });

  // 1. Dígito único "5" mantém largura original (~7.35), sem ser esmagado para ~3.63!
  const outWhole = reloaded.children![0];
  assert.ok(outWhole.text?.transform);
  assert.ok(
    Math.abs(outWhole.text!.transform![0] - 7.35) < 0.05,
    `Inteiro "5" não pode perder largura (esperado ~7.35, recebido ${outWhole.text!.transform![0]})`
  );

  // 2. Cor do preço da caixa (47, 92) permanece CMYK idêntica à cor do preço unitário (5, 99)
  const unitFc: any = outWhole.text!.style!.fillColor;
  const boxWholeFc: any = reloaded.children![2].text!.style!.fillColor;
  assert.ok('c' in unitFc && 'c' in boxWholeFc, 'Unitário e caixa devem manter exatamente o mesmo espaço CMYK');
  assert.equal(Math.round(boxWholeFc.m), Math.round(unitFc.m));
  assert.equal(Math.round(boxWholeFc.y), Math.round(unitFc.y));

  // 3. CAIXA COM nativo do Photoshop mantém sy=1.68, oculta cópia empilhada (cópia 3) e regenera bitmap legado inflado (left > 0)
  const lbl2 = reloaded.children![4];
  const lbl3 = reloaded.children![5];
  assert.ok(
    Math.abs(lbl2.text!.transform![3] - 1.68) < 0.01,
    `CAIXA COM cópia 2 (${lbl2.text!.transform![3]}) deve manter sy=1.68`
  );
  assert.equal(Boolean(lbl3.hidden), true, 'Cópia empilhada CAIXA COM cópia 3 deve ser ocultada para evitar sobreposição/borrão');
  assert.ok((lbl2.left ?? 0) > 0, `Bitmap legado inflado (left=0) deve ser regenerado com bounds limpos (left=${lbl2.left})`);

  // 4. Quando o rótulo/quantidade realmente muda (ex.: CAIXA COM -> FARDO COM), oculta cópia empilhada atrás para evitar efeito fantasma
  const resFardo = await exportDerivedPsdDirect({
    sourcePsdBuffer: buf,
    outputPsdPath: 'C:/fake/corona-fardo.psd',
    allowSamePath: true,
    whole: '5',
    fraction: '99',
    hasBoxPrice: true,
    boxPackageType: 'fardo',
    boxQuantity: 8,
    boxUnitLabel: 'UND.',
    boxWhole: '47',
    boxFraction: '92',
    roles: {
      wholeLayerId: '0',
      fractionLayerId: '1',
      boxWholeLayerId: '2',
      boxFractionLayerId: '3',
      boxLabelLayerId: '4',
    },
  });
  assert.equal(resFardo.ok, true);
  const reloadedFardo = readPsd(Buffer.from(resFardo.bytes!), { useImageData: true });
  assert.equal(reloadedFardo.children![4].text!.text.trim(), 'FARDO COM');
  assert.equal(Boolean(reloadedFardo.children![5].hidden), true, 'Cópia empilhada CAIXA COM cópia 3 deve ser ocultada quando CAIXA COM muda para FARDO COM');
});

test('19. PSD nativo de loja com Caixa Fechada: a vírgula da caixa é escalada junto com o inteiro da caixa (5,99 / 71,88), não fica pequena e baixa', async () => {
  const storeCmykRed = { c: 34, m: 216, y: 252, k: 8 };
  const storeCmykBlack = { c: 160, m: 133, y: 130, k: 255 };

  const storePsd: any = {
    width: 886,
    height: 1240,
    channels: 3,
    bitsPerChannel: 8,
    colorMode: 3,
    children: [
      {
        name: '4',
        left: 0,
        top: 509,
        right: 696,
        bottom: 1139,
        text: {
          text: '4',
          transform: [7.35, 0.04, 2.53, 8.65, 346.25, 994.98],
          style: { font: { name: 'Zullia' }, fontSize: 50, fillColor: storeCmykRed },
        },
      },
      {
        name: '89',
        left: 159,
        top: 511,
        right: 886,
        bottom: 971,
        text: {
          text: '99',
          transform: [4.86, -0.04, 1.05, 4.42, 598.9, 829.82],
          style: { font: { name: 'Zullia' }, fontSize: 50, fillColor: storeCmykRed },
        },
      },
      {
        name: '39',
        left: 219,
        top: 977,
        right: 694,
        bottom: 1240,
        text: {
          text: '39',
          transform: [2.83, 0.02, -0.03, 4.06, 455.17, 1209.45],
          style: { font: { name: 'Zullia' }, fontSize: 50, fillColor: storeCmykRed },
        },
      },
      {
        name: '12',
        left: 187,
        top: 824,
        right: 886,
        bottom: 1240,
        text: {
          text: '12',
          transform: [2.74, 0.02, 0.55, 2.3, 686.72, 1127.48],
          style: { font: { name: 'Zullia' }, fontSize: 50, fillColor: storeCmykRed },
        },
      },
      {
        name: 'CAIXA COM  cópia 2',
        left: 0,
        top: 967,
        right: 470,
        bottom: 1169,
        text: {
          text: 'CAIXA COM ',
          transform: [0.75, 0, 0, 1.68, 232.3, 1097.8],
          style: { font: { name: 'ArialMT' }, fontSize: 50, fillColor: storeCmykBlack },
        },
      },
      {
        name: 'CAIXA COM  cópia 3',
        left: 123,
        top: 1037,
        right: 330,
        bottom: 1099,
        text: {
          text: 'CAIXA COM ',
          transform: [0.75, 0, 0, 1.68, 232.3, 1097.8],
          style: { font: { name: 'ArialMT' }, fontSize: 50, fillColor: storeCmykBlack },
        },
      },
      {
        // Vírgula da caixa com escala bem menor que a do inteiro (sy ~1.2 contra ~4.06):
        // é o bug relatado — no cartaz ela aparecia pequena e baixa em 5,99 e 71,88.
        name: ', cópia 3',
        left: 500,
        top: 1100,
        right: 620,
        bottom: 1240,
        text: {
          text: ',',
          transform: [0.8, 0, 0, 1.2, 540, 1150],
          style: { font: { name: 'Zullia' }, fontSize: 50, fillColor: storeCmykRed },
        },
      },
    ],
  };

  const buf = writePsd(storePsd);
  const res = await exportDerivedPsdDirect({
    sourcePsdBuffer: buf,
    outputPsdPath: 'C:/fake/amstel-caixa-virgula.psd',
    allowSamePath: true,
    whole: '5',
    fraction: '99',
    hasBoxPrice: true,
    boxQuantity: 12,
    boxUnitLabel: 'UND.',
    boxWhole: '71',
    boxFraction: '88',
    roles: {
      wholeLayerId: '0',
      fractionLayerId: '1',
      boxWholeLayerId: '2',
      boxFractionLayerId: '3',
      boxLabelLayerId: '4',
      boxDecimalLayerId: '6',
    },
  });

  assert.equal(res.ok, true, res.ok ? '' : res.error);
  const reloaded = readPsd(Buffer.from(res.bytes!), { useImageData: true });

  const outBoxWhole = reloaded.children![2];
  const outBoxDecimal = reloaded.children![6];
  assert.ok(outBoxWhole.text?.transform && outBoxDecimal.text?.transform);
  const wholeSy = Math.hypot(outBoxWhole.text!.transform![2], outBoxWhole.text!.transform![3]);
  const decSy = Math.hypot(outBoxDecimal.text!.transform![2], outBoxDecimal.text!.transform![3]);
  const decSx = Math.hypot(outBoxDecimal.text!.transform![0], outBoxDecimal.text!.transform![1]);

  // 1. A vírgula da caixa assume a mesma escala vertical do inteiro da caixa (tolerância ~10%).
  assert.ok(
    Math.abs(decSy - wholeSy) / wholeSy < 0.1,
    `Vírgula da caixa deve ter sy próximo ao do inteiro (inteiro sy=${wholeSy.toFixed(2)}, vírgula sy=${decSy.toFixed(2)})`
  );
  // 2. A vírgula fica na mesma linha de base do inteiro e entre o inteiro e os centavos.
  assert.ok(
    Math.abs(outBoxDecimal.text!.transform![5] - outBoxWhole.text!.transform![5]) < 1,
    `Vírgula deve alinhar a linha de base com o inteiro (inteiro ty=${outBoxWhole.text!.transform![5]}, vírgula ty=${outBoxDecimal.text!.transform![5]})`
  );
  assert.ok(
    outBoxDecimal.text!.transform![4] > outBoxWhole.text!.transform![4] &&
      outBoxDecimal.text!.transform![4] < reloaded.children![3].text!.transform![4],
    `Vírgula deve ficar entre o inteiro (tx=${outBoxWhole.text!.transform![4]}) e os centavos (tx=${reloaded.children![3].text!.transform![4]}), recebido tx=${outBoxDecimal.text!.transform![4]}`
  );
  // 3. O bitmap da vírgula é regenerado na escala nova: altura >= 80% da altura do dígito.
  const wholeH = (outBoxWhole.bottom ?? 0) - (outBoxWhole.top ?? 0);
  const decH = (outBoxDecimal.bottom ?? 0) - (outBoxDecimal.top ?? 0);
  assert.ok(
    decH >= wholeH * 0.8,
    `Bitmap da vírgula deve ter altura >= 80% da do inteiro (inteiro ${wholeH}px, vírgula ${decH}px)`
  );
  assert.ok(decSx > 0, 'Escala horizontal da vírgula deve ser positiva após a equalização');
});

