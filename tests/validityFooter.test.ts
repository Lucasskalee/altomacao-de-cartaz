// Rodapé de vencimento no lugar do texto solto "OFERTA VÁLIDA ATÉ"
// (decisão do Lucas, 2026-12-09). Cobre:
//   (a) arte de oferta com camada "OFERTA VÁLIDA ATÉ" desenha o rodapé
//       (faixa + linha + "VENCIMENTO <data>") SEM o texto solto e SEM avisos;
//   (b) normalização da data: "31 / 12" -> "31/12" (camada e campo);
//   (c) duplicadas empilhadas: vale a data da camada VISÍVEL (prévia e PSD);
//   (d) modelo Vencimento original continua com os avisos e sem a nova regra;
//   (e) cartaz sem validade (ou com data solta fora do padrão) não muda;
//   (f) exportação PSD em lote: camada solta sai oculta e o rodapé entra
//       como camadas novas (faixa raster + texto editável "VENCIMENTO <data>").
// Harness de canvas de gravação copiado de validacao-motor-preco.test.ts.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { ImportedArtwork, ImportedPricePart } from '../src/features/cartazes/types';

const PIXEL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const PRICE_COLOR = '#e97858';

type Mat = [number, number, number, number, number, number];
type Box = { left: number; top: number; right: number; bottom: number };

async function setupHarness() {
  const { initializeCanvas } = await import('ag-psd');
  const { estimateZulliaWidth } = await import('../src/features/scantech/priceLayout');

  const makeImageData = (w: number, h: number) => ({
    data: new Uint8ClampedArray(w * h * 4),
    width: w,
    height: h,
  });
  const zulliaCanvas = (w = 10, h = 10): any => ({
    width: w,
    height: h,
    getContext: () => {
      const ctx: any = {
        font: '400 50px "Zullia", sans-serif',
        clearRect() {}, save() {}, restore() {}, drawImage() {}, putImageData() {}, fillRect() {}, fillText() {}, strokeText() {},
        transform() {}, scale() {}, translate() {}, setTransform() {}, rotate() {},
        measureText: (txt: string) => {
          const m = /(\d+(?:\.\d+)?)px/.exec(ctx.font || '');
          return { width: estimateZulliaWidth(txt, m ? Number(m[1]) : 50) };
        },
        getImageData: (_x: number, _y: number, cw: number, ch: number) => makeImageData(cw, ch),
        createImageData: (cw: number, ch: number) => makeImageData(cw, ch),
      };
      return ctx;
    },
    toDataURL: () => PIXEL,
  });
  initializeCanvas(zulliaCanvas as any, makeImageData as any);

  const mulMat = (m1: Mat, m2: Mat): Mat => [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
  const applyMat = (m: Mat, x: number, y: number): [number, number] => [
    m[0] * x + m[2] * y + m[4],
    m[1] * x + m[3] * y + m[5],
  ];

  const drawn: Array<{ text: string; fillStyle: string }> = [];
  const rects: Array<Box & { fillStyle: string }> = [];
  const recordingCtx: any = (() => {
    let ctm: Mat = [1, 0, 0, 1, 0, 0];
    const stack: Mat[] = [];
    const ctx: any = {
      font: '400 50px "Zullia", sans-serif',
      fillStyle: '#000000',
      strokeStyle: '#000000',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      lineWidth: 1,
      shadowOffsetX: 0, shadowOffsetY: 0, shadowBlur: 0, shadowColor: '#000000',
      save() { stack.push([...ctm] as Mat); },
      restore() { const prev = stack.pop(); if (prev) ctm = prev; },
      transform(a: number, b: number, c: number, d: number, e: number, f: number) { ctm = mulMat(ctm, [a, b, c, d, e, f]); },
      setTransform(a: number, b: number, c: number, d: number, e: number, f: number) { ctm = [a, b, c, d, e, f]; },
      resetTransform() { ctm = [1, 0, 0, 1, 0, 0]; },
      translate(tx: number, ty: number) { ctm = mulMat(ctm, [1, 0, 0, 1, tx, ty]); },
      scale(sx: number, sy: number) { ctm = mulMat(ctm, [sx, 0, 0, sy, 0, 0]); },
      rotate(rad: number) {
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);
        ctm = mulMat(ctm, [cos, sin, -sin, cos, 0, 0]);
      },
      measureText(txt: string) {
        const m = /(\d+(?:\.\d+)?)px/.exec(ctx.font || '');
        return { width: estimateZulliaWidth(txt, m ? Number(m[1]) : 50) };
      },
      fillText(text: string) {
        drawn.push({ text, fillStyle: ctx.fillStyle });
      },
      fillRect(x: number, y: number, w: number, h: number) {
        const corners = [applyMat(ctm, x, y), applyMat(ctm, x + w, y), applyMat(ctm, x, y + h), applyMat(ctm, x + w, y + h)];
        const xs = corners.map(p => p[0]);
        const ys = corners.map(p => p[1]);
        rects.push({
          left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys),
          fillStyle: ctx.fillStyle,
        });
      },
      strokeText() {},
      strokeRect() {}, clearRect() {}, drawImage() {}, putImageData() {},
      getImageData: (_x: number, _y: number, cw: number, ch: number) => makeImageData(cw, ch),
      createImageData: (cw: number, ch: number) => makeImageData(cw, ch),
      beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, bezierCurveTo() {},
      arc() {}, rect() {}, fill() {}, stroke() {}, clip() {}, setLineDash() {},
    };
    return ctx;
  })();
  const recordingCanvas: any = {
    width: 1179,
    height: 1770,
    classList: { add() {} },
    getContext: () => recordingCtx,
    toDataURL: () => PIXEL,
  };

  const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const imageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'Image');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => zulliaCanvas() } });
  Object.defineProperty(globalThis, 'Image', {
    configurable: true,
    value: class {
      onload?: () => void;
      set src(_value: string) { queueMicrotask(() => this.onload?.()); }
    },
  });
  const restore = () => {
    if (documentDescriptor) Object.defineProperty(globalThis, 'document', documentDescriptor);
    else delete (globalThis as any).document;
    if (imageDescriptor) Object.defineProperty(globalThis, 'Image', imageDescriptor);
    else delete (globalThis as any).Image;
  };
  return { drawn, rects, recordingCanvas, zulliaCanvas, restore };
}

const WHOLE_T: Mat = [7.35, 0.04, 2.53, 8.65, 346.25, 994.98];
const FRACTION_T: Mat = [4.86, -0.04, 1.05, 4.42, 598.9, 829.82];

function priceParts(): ImportedPricePart[] {
  return [
    { role: 'whole', layerId: '0', bounds: { left: 0, top: 509, right: 696, bottom: 759 }, fontSize: 50, fontFamily: 'Zullia', originalText: '11', color: PRICE_COLOR, transform: [...WHOLE_T] },
    { role: 'fraction', layerId: '1', bounds: { left: 159, top: 511, right: 886, bottom: 971 }, fontSize: 50, fontFamily: 'Zullia', originalText: '99', color: PRICE_COLOR, transform: [...FRACTION_T] },
  ];
}

function validityPart(originalText: string, layerId = '4'): ImportedPricePart {
  return {
    role: 'validity',
    layerId,
    bounds: { left: 166, top: 1619, right: 967, bottom: 1692 },
    fontSize: 50,
    fontFamily: 'ArialMT',
    originalText,
    color: '#000000',
    transform: [1.9, 0, 0, 1.9, 566, 1670],
  };
}

function makeArtwork(parts: ImportedPricePart[], extra?: Partial<ImportedArtwork>): ImportedArtwork {
  return {
    kind: 'imported-psd',
    compatibility: 'ready',
    source: { fileName: 'oferta-teste.psd', sha256: 'b'.repeat(64), sourcePath: null },
    canvas: { width: 1179, height: 1770, resolutionPpi: 300, fit: 'contain' },
    staticBackground: PIXEL,
    originalPreview: PIXEL,
    priceParts: parts,
    templateParts: [],
    layers: parts.map(p => ({
      id: p.layerId,
      name: p.originalText ?? p.role,
      type: 'text' as const,
      visible: !p.hidden,
      depth: 0,
      bounds: p.bounds,
      text: p.originalText ?? '',
      font: p.fontFamily ?? 'ArialMT',
    })),
    warnings: [],
    ...extra,
  };
}

test('(b) normalizeValidityDateText: limpa prefixo e normaliza "31 / 12" para "31/12"', async () => {
  const { normalizeValidityDateText, resolveOfertaValidityFooterDate } = await import(
    '../src/components/editor/importedRenderer'
  );
  assert.equal(normalizeValidityDateText('OFERTA VÁLIDA ATÉ 31 / 12'), '31/12');
  assert.equal(normalizeValidityDateText('VÁLIDO ATÉ 5/1'), '5/1');
  assert.equal(normalizeValidityDateText('válida até 13 / 12'), '13/12');
  assert.equal(normalizeValidityDateText('31/12/2026'), '31/12/2026');
  assert.equal(normalizeValidityDateText('OFERTA VÁLIDA ATÉ '), null);
  assert.equal(normalizeValidityDateText(''), null);
  assert.equal(normalizeValidityDateText(undefined), null);

  // Campo do cartaz preenchido tem prioridade sobre o texto da camada.
  const artwork = makeArtwork([...priceParts(), validityPart('OFERTA VÁLIDA ATÉ 31 / 12')]);
  assert.equal(resolveOfertaValidityFooterDate(artwork, undefined), '31/12');
  assert.equal(resolveOfertaValidityFooterDate(artwork, 'OFERTA VÁLIDA ATÉ 25/12'), '25/12');
  assert.equal(resolveOfertaValidityFooterDate(artwork, '25 / 12'), '25/12');
  // Sem camada de validade ou fora do padrão: regra não se aplica.
  assert.equal(resolveOfertaValidityFooterDate(makeArtwork(priceParts()), 'OFERTA VÁLIDA ATÉ 25/12'), null);
  assert.equal(
    resolveOfertaValidityFooterDate(makeArtwork([...priceParts(), validityPart('31/12')]), undefined),
    null
  );
});

test('(a) Oferta com "OFERTA VÁLIDA ATÉ": prévia desenha rodapé sem texto solto e sem avisos', async () => {
  const { drawImported } = await import('../src/components/editor/importedRenderer');
  const h = await setupHarness();
  try {
    const artwork = makeArtwork([...priceParts(), validityPart('OFERTA VÁLIDA ATÉ 31 / 12')]);
    await drawImported(h.recordingCanvas, artwork, '11,99', 1179, 1770, undefined, undefined);
    const texts = h.drawn.map(d => d.text);
    assert.ok(texts.includes('11') && texts.includes('99'), `Preço continua desenhado: ${texts.join(', ')}`);
    assert.ok(
      !texts.some(t => /OFERTA\s+VÁLIDA/i.test(t)),
      `Texto solto "OFERTA VÁLIDA ATÉ" NÃO pode aparecer: ${texts.join(', ')}`
    );
    assert.ok(
      texts.includes('VENCIMENTO 31/12'),
      `Rodapé deve trazer "VENCIMENTO 31/12" (data normalizada): ${texts.join(', ')}`
    );
    assert.ok(!texts.includes('ITEM PRÓXIMO AO VENCIMENTO'), 'Sem aviso ITEM PRÓXIMO AO VENCIMENTO');
    assert.ok(!texts.includes('NÃO EFETUAMOS A TROCA'), 'Sem aviso NÃO EFETUAMOS A TROCA');
    // Linha divisória preta na altura oficial do rodapé (0,888 x 1770 = 1572).
    const lineY = Math.round(1770 * 0.888);
    const divider = h.rects.find(
      r => r.fillStyle === '#000000' && Math.abs(r.top - lineY) <= 2 && r.right - r.left > 900
    );
    assert.ok(divider, `Linha divisória do rodapé deve existir em y=${lineY}: ${JSON.stringify(h.rects)}`);
    // Faixa branca cobrindo a base.
    const band = h.rects.find(r => r.fillStyle === '#ffffff' && r.bottom >= 1769 && r.right - r.left >= 1179);
    assert.ok(band, 'Faixa branca do rodapé deve cobrir a base do cartaz');
  } finally {
    h.restore();
  }
});

test('(c) Duplicada empilhada visível como texto extra: vale a data da camada de validade', async () => {
  const { drawImported } = await import('../src/components/editor/importedRenderer');
  const h = await setupHarness();
  try {
    const artwork = makeArtwork([...priceParts(), validityPart('OFERTA VÁLIDA ATÉ 13 / 12')], {
      extraParts: [
        {
          role: 'extraText',
          layerId: '9',
          bounds: { left: 166, top: 1617, right: 950, bottom: 1689 },
          fontSize: 50,
          fontFamily: 'ArialMT',
          originalText: 'OFERTA VÁLIDA ATÉ 14/09',
          color: '#000000',
          transform: [1.9, 0, 0, 1.9, 558, 1668],
        },
      ],
    });
    await drawImported(h.recordingCanvas, artwork, '11,99', 1179, 1770, undefined, undefined);
    const texts = h.drawn.map(d => d.text);
    assert.ok(texts.includes('VENCIMENTO 13/12'), `Vale a data da camada de validade: ${texts.join(', ')}`);
    assert.ok(!texts.some(t => t.includes('14/09')), `Data da duplicada não pode vazar: ${texts.join(', ')}`);
    assert.ok(!texts.some(t => /OFERTA\s+VÁLIDA/i.test(t)), 'Nenhum texto solto de validade');
  } finally {
    h.restore();
  }
});

test('(d) Modelo Vencimento original: regra nova não se aplica e os avisos continuam', async () => {
  const { drawImported, resolveOfertaValidityFooterDate } = await import(
    '../src/components/editor/importedRenderer'
  );
  const h = await setupHarness();
  try {
    // d1: vencimento com camada de validade nativa (só a data) — desenho solto preservado.
    const nativeArtwork = makeArtwork([...priceParts(), validityPart('28/10')], { posterModel: 'vencimento' });
    assert.equal(resolveOfertaValidityFooterDate(nativeArtwork, '28/10'), null);
    await drawImported(h.recordingCanvas, nativeArtwork, '11,99', 1179, 1770, '28/10', undefined);
    let texts = h.drawn.map(d => d.text);
    assert.ok(texts.includes('28/10'), `Data nativa continua desenhada: ${texts.join(', ')}`);
    assert.ok(!texts.includes('VENCIMENTO 28/10'), 'Rodapé dinâmico não duplica o rodapé nativo');

    // d2: vencimento sem rodapé nativo — rodapé dinâmico COM os avisos de sempre.
    h.drawn.length = 0;
    const dynamicArtwork = makeArtwork(priceParts(), { posterModel: 'vencimento', layers: [] });
    await drawImported(h.recordingCanvas, dynamicArtwork, '11,99', 1179, 1770, undefined, undefined);
    texts = h.drawn.map(d => d.text);
    assert.ok(texts.includes('VENCIMENTO 02/12'), `Rodapé dinâmico do vencimento: ${texts.join(', ')}`);
    assert.ok(texts.includes('ITEM PRÓXIMO AO VENCIMENTO'), 'Aviso 1 do vencimento preservado');
    assert.ok(texts.includes('NÃO EFETUAMOS A TROCA'), 'Aviso 2 do vencimento preservado');
  } finally {
    h.restore();
  }
});

test('(e) Sem validade no padrão: nada muda (sem rodapé, texto solto preservado)', async () => {
  const { drawImported } = await import('../src/components/editor/importedRenderer');
  const h = await setupHarness();
  try {
    // e1: cartaz sem camada de validade.
    const noValidity = makeArtwork(priceParts());
    await drawImported(h.recordingCanvas, noValidity, '11,99', 1179, 1770, undefined, undefined);
    let texts = h.drawn.map(d => d.text);
    assert.ok(!texts.some(t => /^VENCIMENTO\b/i.test(t)), `Sem rodapé de vencimento: ${texts.join(', ')}`);
    const lineY = Math.round(1770 * 0.888);
    assert.ok(
      !h.rects.some(r => r.fillStyle === '#000000' && Math.abs(r.top - lineY) <= 2 && r.right - r.left > 900),
      'Sem linha divisória de rodapé'
    );

    // e2: camada de validade com data solta fora do padrão "OFERTA VÁLIDA ATÉ".
    h.drawn.length = 0;
    const bareDate = makeArtwork([...priceParts(), validityPart('31/12')]);
    await drawImported(h.recordingCanvas, bareDate, '11,99', 1179, 1770, undefined, undefined);
    texts = h.drawn.map(d => d.text);
    assert.ok(texts.includes('31/12'), `Data solta continua desenhada como antes: ${texts.join(', ')}`);
    assert.ok(!texts.some(t => /^VENCIMENTO\b/i.test(t)), 'Sem rodapé para data fora do padrão');
  } finally {
    h.restore();
  }
});

test('(c2) PSD: duplicadas empilhadas — resolve usa a visível; apply oculta as duas e cria o rodapé', async () => {
  const { resolveOfertaValidityFooterDateInPsd, applyOfertaValidityFooterToPsd, extractValidityDateFromText } =
    await import('../src/features/scantech/directExport');
  const h = await setupHarness();
  try {
    assert.equal(extractValidityDateFromText('OFERTA VÁLIDA ATÉ 31 / 12'), '31/12');
    assert.equal(extractValidityDateFromText('sem data'), null);

    const mkLayer = (text: string, hidden = false): any => ({
      name: text,
      hidden,
      left: 100, top: 1600, right: 900, bottom: 1680,
      text: {
        text,
        transform: [1.9, 0, 0, 1.9, 500, 1660],
        style: { font: { name: 'ArialMT' }, fontSize: 50, fillColor: { r: 0, g: 0, b: 0 } },
      },
    });
    const mkPsd = (visibleText: string, hiddenText: string): any => ({
      width: 1179,
      height: 1770,
      children: [mkLayer(visibleText), mkLayer(hiddenText, true), mkLayer('11')],
    });

    // Visível = 13/12 (caso Guaraná): a oculta (14/09) é ignorada.
    assert.equal(resolveOfertaValidityFooterDateInPsd(mkPsd('OFERTA VÁLIDA ATÉ 13 / 12', 'OFERTA VÁLIDA ATÉ 14/09'), {}), '13/12');
    // Visibilidade invertida: vale a outra.
    const inverted: any = mkPsd('OFERTA VÁLIDA ATÉ 13 / 12', 'OFERTA VÁLIDA ATÉ 14/09');
    inverted.children[0].hidden = true;
    inverted.children[1].hidden = false;
    assert.equal(resolveOfertaValidityFooterDateInPsd(inverted, {}), '14/09');
    // Campo do job tem prioridade; sem padrão em lugar nenhum: null.
    assert.equal(
      resolveOfertaValidityFooterDateInPsd(mkPsd('OFERTA VÁLIDA ATÉ 13 / 12', 'OFERTA VÁLIDA ATÉ 14/09'), { validityText: 'OFERTA VÁLIDA ATÉ 25/12' }),
      '25/12'
    );
    assert.equal(resolveOfertaValidityFooterDateInPsd({ width: 100, height: 100, children: [mkLayer('11')] } as any, {}), null);

    const psd = mkPsd('OFERTA VÁLIDA ATÉ 13 / 12', 'OFERTA VÁLIDA ATÉ 14/09');
    assert.equal(applyOfertaValidityFooterToPsd(psd, '13/12'), true);
    assert.equal(psd.children[0].hidden, true, 'Camada visível do padrão é ocultada');
    assert.equal(psd.children[1].hidden, true, 'Duplicada oculta permanece oculta');
    assert.ok(!psd.children[2].hidden, 'Camadas fora do padrão não são tocadas');
    const band = psd.children.find((l: any) => l.name === 'Rodapé Vencimento (faixa)');
    assert.ok(band, 'Camada raster da faixa do rodapé é criada');
    assert.equal(band.top, Math.round(1770 * 0.888) - Math.max(6, Math.round(1770 * 0.0075)));
    assert.equal(band.bottom, 1770);
    const heading = psd.children.find((l: any) => l.text?.text === 'VENCIMENTO 13/12');
    assert.ok(heading, 'Camada de texto editável "VENCIMENTO 13/12" é criada');
    assert.ok(heading.canvas, 'Título do rodapé tem bitmap renderizado');
    assert.ok(!heading.hidden, 'Título do rodapé nasce visível');
  } finally {
    h.restore();
  }
});

test('(f) Exportação em lote: PSD sai sem texto solto de validade e com o rodapé novo', async () => {
  const { writePsd, readPsd } = await import('ag-psd');
  const { executeScantechDirectExportJob } = await import('../src/features/scantech/directExport');
  const h = await setupHarness();
  try {
    const cmykRed = { c: 34, m: 216, y: 252, k: 8 };
    const cmykBlack = { c: 0, m: 0, y: 0, k: 255 };
    const textLayer = (name: string, text: string, transform: Mat, fontName: string, fill: any, bounds: Box, hidden = false): any => ({
      name,
      left: bounds.left, top: bounds.top, right: bounds.right, bottom: bounds.bottom,
      ...(hidden ? { hidden: true } : {}),
      canvas: h.zulliaCanvas(Math.max(1, bounds.right - bounds.left), Math.max(1, bounds.bottom - bounds.top)),
      text: { text, transform: [...transform], style: { font: { name: fontName }, fontSize: 50, fillColor: fill } },
    });
    const storePsd: any = {
      width: 1179,
      height: 1770,
      channels: 3,
      bitsPerChannel: 8,
      colorMode: 3,
      children: [
        textLayer('11', '11', WHOLE_T, 'Zullia', cmykRed, { left: 0, top: 509, right: 696, bottom: 759 }),
        textLayer(',', ',', [1.3, 0, 0, 2.2, 632, 782], 'Zullia', cmykRed, { left: 600, top: 690, right: 665, bottom: 800 }),
        textLayer('99', '99', FRACTION_T, 'Zullia', cmykRed, { left: 159, top: 511, right: 886, bottom: 971 }),
        textLayer('OFERTA VÁLIDA ATÉ 31 / 12', 'OFERTA VÁLIDA ATÉ 31 / 12', [1.9, 0, 0, 1.9, 566, 1670], 'ArialMT', cmykBlack, { left: 166, top: 1619, right: 967, bottom: 1692 }),
        textLayer('OFERTA VÁLIDA ATÉ 14/09', 'OFERTA VÁLIDA ATÉ 14/09', [1.9, 0, 0, 1.9, 558, 1668], 'ArialMT', cmykBlack, { left: 166, top: 1617, right: 950, bottom: 1689 }, true),
      ],
    };
    const buf = writePsd(storePsd);
    const sourceBuffer = new Uint8Array(buf as any).buffer as ArrayBuffer;
    let writtenBytes: Uint8Array | null = null;
    const mockIo = {
      readSourcePsd: async () => sourceBuffer,
      writeOutputPsd: async (_out: string, _src: string, bytes: Uint8Array) => {
        writtenBytes = bytes;
        return { fileSize: bytes.byteLength };
      },
    };
    const result = await executeScantechDirectExportJob(
      {
        itemId: 'item-validade',
        f7: '12345',
        description: 'ENERGÉTICO TESTE 250ML',
        sourcePsdPath: 'C:/fake/oferta-validade.psd',
        outputPsdPath: 'C:/fake/oferta-validade-saida.psd',
        wholeLayerId: '0',
        fractionLayerId: '2',
        decimalLayerId: '1',
        wholeValue: '12',
        fractionValue: '99',
        validityText: 'OFERTA VÁLIDA ATÉ 31 / 12',
        validityLayerId: '3',
      } as any,
      mockIo as any
    );
    assert.equal(result.ok, true, `Exportação em lote deve suceder: ${result.error}`);
    assert.ok(writtenBytes, 'Bytes do PSD exportado foram gravados');

    const exported = readPsd(writtenBytes!, { useImageData: true, throwForMissingFeatures: false });
    const layers = exported.children ?? [];
    const loose = layers.filter(l => l.text && /OFERTA\s+VÁLIDA/i.test(l.text.text || ''));
    assert.equal(loose.length, 2, 'As duas camadas do padrão continuam no arquivo (ocultas)');
    assert.ok(loose.every(l => l.hidden), 'Nenhuma camada "OFERTA VÁLIDA ATÉ" pode sair visível');
    const heading = layers.find(l => l.text?.text === 'VENCIMENTO 31/12');
    assert.ok(heading, 'Rodapé traz a camada de texto "VENCIMENTO 31/12"');
    assert.ok(!heading!.hidden, 'Título do rodapé visível');
    assert.ok(
      layers.some(l => l.name === 'Rodapé Vencimento (faixa)' && !l.hidden),
      'Faixa do rodapé presente e visível'
    );
    const whole = layers[0];
    assert.equal(whole.text?.text, '12', 'Preço do lote continua atualizado normalmente');
  } finally {
    h.restore();
  }
});
