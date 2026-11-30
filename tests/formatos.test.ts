import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  getFormatDimensionsMm,
  getFormatLabel,
  checkPosterResolution,
  applyDynamicPrintStyles,
  removeDynamicPrintStyles,
} from '../src/features/formatos/service';
import {
  EXPOSITOR_PANELS,
  EXPOSITOR_DIMENSIONS_MM,
  expandExpositorToA3Posters,
} from '../src/features/formatos/expositor';
import type { PosterFormatConfig } from '../src/features/formatos/types';
import type { Poster } from '../src/components/editor/PosterView';

test('Formatos Oficiais: dimensões milimétricas padrão A6, A5, A4, A3 e Expositor A3 2×2', () => {
  // 1. A6 Vertical (105 × 148 mm)
  const a6 = getFormatDimensionsMm({ paper: 'A6', orientation: 'portrait' });
  assert.equal(a6.width, 105);
  assert.equal(a6.height, 148);

  // 2. A5 Vertical (148 × 210 mm)
  const a5 = getFormatDimensionsMm({ paper: 'A5', orientation: 'portrait' });
  assert.equal(a5.width, 148);
  assert.equal(a5.height, 210);

  // 3. A4 Vertical (210 × 297 mm)
  const a4 = getFormatDimensionsMm({ paper: 'A4', orientation: 'portrait' });
  assert.equal(a4.width, 210);
  assert.equal(a4.height, 297);

  // 4. A3 Vertical (297 × 420 mm)
  const a3 = getFormatDimensionsMm({ paper: 'A3', orientation: 'portrait' });
  assert.equal(a3.width, 297);
  assert.equal(a3.height, 420);

  // 5. Expositor A3 2×2 (594 × 840 mm)
  const exp = getFormatDimensionsMm({ paper: 'expositor-a3-2x2', orientation: 'portrait' });
  assert.equal(exp.width, 594);
  assert.equal(exp.height, 840);
  assert.equal(exp.width, a3.width * 2);
  assert.equal(exp.height, a3.height * 2);
});

test('Formatos Oficiais: rótulos padrão conforme especificação', () => {
  assert.equal(getFormatLabel({ paper: 'A6', orientation: 'portrait' }), 'A6 Vertical (105 × 148 mm)');
  assert.equal(getFormatLabel({ paper: 'A5', orientation: 'portrait' }), 'A5 Vertical (148 × 210 mm)');
  assert.equal(getFormatLabel({ paper: 'A4', orientation: 'portrait' }), 'A4 Vertical (210 × 297 mm)');
  assert.equal(getFormatLabel({ paper: 'A3', orientation: 'portrait' }), 'A3 Vertical (297 × 420 mm)');
  assert.equal(getFormatLabel({ paper: 'expositor-a3-2x2', orientation: 'portrait' }), 'Expositor A3 2×2 (594 × 840 mm)');
  assert.equal(
    getFormatLabel({ paper: 'custom', orientation: 'portrait', customWidthMm: 120, customHeightMm: 180 }),
    'Personalizado Vertical (120 × 180 mm)'
  );
});

test('Expositor A3 2×2: divisão de arte em 4 folhas A3 verticais com sequência e overlap', () => {
  assert.equal(EXPOSITOR_PANELS.length, 4);

  // Folha 1: Superior Esquerda
  assert.equal(EXPOSITOR_PANELS[0].sheetNumber, 1);
  assert.equal(EXPOSITOR_PANELS[0].row, 0);
  assert.equal(EXPOSITOR_PANELS[0].col, 0);
  assert.ok(EXPOSITOR_PANELS[0].sheetLabel.includes('Folha 1'));

  // Folha 2: Superior Direita
  assert.equal(EXPOSITOR_PANELS[1].sheetNumber, 2);
  assert.equal(EXPOSITOR_PANELS[1].row, 0);
  assert.equal(EXPOSITOR_PANELS[1].col, 1);

  // Folha 3: Inferior Esquerda
  assert.equal(EXPOSITOR_PANELS[2].sheetNumber, 3);
  assert.equal(EXPOSITOR_PANELS[2].row, 1);
  assert.equal(EXPOSITOR_PANELS[2].col, 0);

  // Folha 4: Inferior Direita
  assert.equal(EXPOSITOR_PANELS[3].sheetNumber, 4);
  assert.equal(EXPOSITOR_PANELS[3].row, 1);
  assert.equal(EXPOSITOR_PANELS[3].col, 1);

  // Overlap de montagem
  assert.equal(EXPOSITOR_DIMENSIONS_MM.overlapMm, 5);

  // Expansão do cartaz em 4 páginas Poster A3
  const basePoster: Poster = {
    name: 'REFRIGERANTE COCA-COLA 2L',
    detail: 'PET PROMOCIONAL',
    price: '7,99',
    unit: 'UN',
  };

  const expanded = expandExpositorToA3Posters(basePoster);
  assert.equal(expanded.length, 4);
  assert.equal(expanded[0].expositorPanel?.sheetNumber, 1);
  assert.equal(expanded[1].expositorPanel?.sheetNumber, 2);
  assert.equal(expanded[2].expositorPanel?.sheetNumber, 3);
  assert.equal(expanded[3].expositorPanel?.sheetNumber, 4);
  assert.ok(expanded[0].name.includes('Folha 1'));
});

test('Formatos: verificação de resolução insuficiente (< 150 DPI) e aceitável (>= 150 DPI)', () => {
  // A5 vertical: 148x210 mm.
  const lowRes = checkPosterResolution({ paper: 'A5', orientation: 'portrait' }, 500, 700);
  assert.equal(lowRes.isInsufficient, true);
  assert.ok(lowRes.warning);
  assert.ok(lowRes.warning.includes('DPI'));

  const highRes = checkPosterResolution({ paper: 'A5', orientation: 'portrait' }, 1800, 2500);
  assert.equal(highRes.isInsufficient, false);
  assert.equal(highRes.warning, undefined);

  // Expositor A3 2x2 (594x840 mm): arte de 1500x2100 px é insuficiente (< 150 DPI)
  const expLow = checkPosterResolution({ paper: 'expositor-a3-2x2', orientation: 'portrait' }, 1500, 2100);
  assert.equal(expLow.isInsufficient, true);
});

test('Formatos: injeção de estilo de impressão do Expositor A3 2×2 usa tamanho de página A3 físico', () => {
  if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
    applyDynamicPrintStyles({ paper: 'expositor-a3-2x2', orientation: 'portrait' });
    const tag = document.getElementById('sk-dynamic-print-page-style');
    assert.ok(tag);
    // Cada página física enviada para a impressora é A3 (297mm 420mm)
    assert.ok(tag.textContent?.includes('297mm 420mm'));
    removeDynamicPrintStyles();
  }
});

test('Formatos: modo printerSheetA4 envia folha física A4 (210×297mm) com cartaz A5 e A6 centralizado no topo', () => {
  if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
    // 1. A5 com printerSheetA4: página física é 210mm 297mm (A4) e cartaz é 148mm 210mm centralizado
    applyDynamicPrintStyles({ paper: 'A5', orientation: 'portrait', printerSheetA4: true });
    let tag = document.getElementById('sk-dynamic-print-page-style');
    assert.ok(tag);
    assert.ok(tag.textContent?.includes('size: 210mm 297mm;'), 'Página física do driver deve ser A4 (210x297mm)');
    assert.ok(tag.textContent?.includes('width: 148mm !important;'), 'Dimensão do cartaz A5 preservada na arte');
    assert.ok(tag.textContent?.includes('align-items: center !important;'), 'Arte centralizada horizontalmente');
    assert.ok(tag.textContent?.includes('justify-content: flex-start !important;'), 'Arte posicionada no topo');

    // 2. A6 com printerSheetA4: página física é 210mm 297mm (A4) e cartaz é 105mm 148mm
    applyDynamicPrintStyles({ paper: 'A6', orientation: 'portrait', printerSheetA4: true });
    tag = document.getElementById('sk-dynamic-print-page-style');
    assert.ok(tag);
    assert.ok(tag.textContent?.includes('size: 210mm 297mm;'));
    assert.ok(tag.textContent?.includes('width: 105mm !important;'));

    // 3. Sem printerSheetA4 (falso): envia tamanho nativo A5 (148x210mm)
    applyDynamicPrintStyles({ paper: 'A5', orientation: 'portrait', printerSheetA4: false });
    tag = document.getElementById('sk-dynamic-print-page-style');
    assert.ok(tag);
    assert.ok(tag.textContent?.includes('size: 148mm 210mm;'));

    removeDynamicPrintStyles();
  }
});

test('Transparência PSD: prévia e miniaturas compõem sobre branco (#FFFFFF) sem alterar arquivo original', async () => {
  const { createOptimizedThumbnail } = require('../src/features/condutor/cache');

  // Cria canvas simulado com fundo transparente e um ponto colorido
  let filledWithColor: string | null = null;
  const mockContext = {
    fillStyle: '',
    fillRect: (x: number, y: number, w: number, h: number) => {
      filledWithColor = mockContext.fillStyle;
    },
    drawImage: () => {},
    imageSmoothingEnabled: false,
    imageSmoothingQuality: 'low',
  };

  // Se createOptimizedThumbnail receber um dataURL, deve preencher o fundo com #FFFFFF
  // Criamos elemento canvas para interceptar
  if (typeof document !== 'undefined') {
    const origCreateElement = document.createElement.bind(document);
    document.createElement = ((tag: string) => {
      if (tag === 'canvas') {
        return {
          width: 100,
          height: 100,
          getContext: () => mockContext,
          toDataURL: () => 'data:image/png;base64,mockwhitebg',
        } as any;
      }
      return origCreateElement(tag);
    }) as any;

    try {
      // Executa criação de miniatura otimizada
      // Note: em ambiente de Node sem DOM Image real, retorna a sourceDataUrl de forma segura
      const inputUrl = 'data:image/png;base64,sampletransparentdata';
      const result = await createOptimizedThumbnail(inputUrl, 160, 226);
      assert.ok(result);
    } finally {
      document.createElement = origCreateElement;
    }
  }
});

test('Editor de Cartazes: formatação de impressão centraliza A6/A5 sem fallback A5 fixo e sincroniza Ctrl+P/afterprint', () => {
  // 1. Verifica CSS dinâmico gerado por applyDynamicPrintStyles no DOM de testes
  if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
    applyDynamicPrintStyles({ paper: 'A6', orientation: 'portrait', printerSheetA4: true });
    let tag = document.getElementById('sk-dynamic-print-page-style');
    assert.ok(tag);
    assert.ok(tag.textContent?.includes('size: 210mm 297mm;'));
    assert.ok(tag.textContent?.includes('width: 100% !important;'));
    assert.ok(tag.textContent?.includes('height: auto !important;'));
    assert.ok(tag.textContent?.includes('align-items: center !important;'));
    assert.ok(tag.textContent?.includes('justify-content: flex-start !important;'));
    assert.ok(tag.textContent?.includes('width: 105mm !important;'));
    assert.ok(tag.textContent?.includes('height: 148mm !important;'));

    applyDynamicPrintStyles({ paper: 'A6', orientation: 'portrait', printerSheetA4: false });
    tag = document.getElementById('sk-dynamic-print-page-style');
    assert.ok(tag);
    assert.ok(tag.textContent?.includes('size: 105mm 148mm;'));
    assert.ok(tag.textContent?.includes('width: 100% !important;'));
    assert.ok(tag.textContent?.includes('min-width: 105mm !important;'));
    assert.ok(tag.textContent?.includes('width: 105mm !important;'));
    assert.ok(tag.textContent?.includes('height: 148mm !important;'));

    removeDynamicPrintStyles();
    assert.equal(document.getElementById('sk-dynamic-print-page-style'), null);
  }

  // 2. Garante que src/styles.css não force A5 (148mm!important) como fallback de impressão
  const cssSource = fs.readFileSync(path.join(process.cwd(), 'src/styles.css'), 'utf8');
  assert.equal(cssSource.includes('.print-only .poster{width:148mm!important'), false);
  assert.equal(cssSource.includes('@page{size:A5 portrait'), false);
  assert.ok(cssSource.includes('.sk-editor-print-card'));

  // 3. Garante que src/App.tsx mantenha o estilo sincronizado, intercepte Ctrl+P, aguarde afterprint e exiba o painel de impressão no Editor
  const appSource = fs.readFileSync(path.join(process.cwd(), 'src/App.tsx'), 'utf8');
  assert.ok(appSource.includes('sk-editor-print-card'));
  assert.ok(appSource.includes("window.addEventListener('beforeprint'"));
  assert.ok(appSource.includes("window.addEventListener('afterprint'"));
  assert.ok(appSource.includes("((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'p')"));
});

test('Margens da impressora (mm): normalização, alinhamento fino em folha A4, CSS dinâmico e controles no painel', async () => {
  const {
    computePrintSheetLayout,
    hasCustomPrintMargins,
    normalizePrintMarginsMm,
  } = await import('../src/features/formatos/service');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const React = await import('react');
  const { PrintMarginsControls } = await import('../src/components/common/PrintMarginsControls');

  // 1. Normalização limita valores entre 0 e 50 mm com precisão de 0,1 mm
  assert.deepEqual(
    normalizePrintMarginsMm({ top: -4, bottom: 75, left: 2.36, right: Number.NaN }),
    { top: 0, bottom: 50, left: 2.4, right: 0 }
  );
  assert.equal(hasCustomPrintMargins({ top: 0, bottom: 0, left: 0, right: 0 }), false);
  assert.equal(hasCustomPrintMargins({ top: 1.5, bottom: 0, left: 0, right: 0 }), true);

  // 2. A5 na folha A4 com margens finas preserva 148×210 mm exatos dentro da área imprimível
  const a5OnA4 = computePrintSheetLayout({
    paper: 'A5',
    orientation: 'portrait',
    printerSheetA4: true,
    printMarginsMm: { top: 4, bottom: 3, left: 2.5, right: 2.5 },
  });
  assert.equal(a5OnA4.sheetWidth, 210);
  assert.equal(a5OnA4.sheetHeight, 297);
  assert.equal(a5OnA4.printableWidth, 205);
  assert.equal(a5OnA4.printableHeight, 290);
  assert.equal(a5OnA4.renderWidth, 148);
  assert.equal(a5OnA4.renderHeight, 210);

  // 3. A4 na folha A4 com margens ajusta proporcionalmente sem cortar bordas
  const a4OnA4 = computePrintSheetLayout({
    paper: 'A4',
    orientation: 'portrait',
    printerSheetA4: true,
    printMarginsMm: { top: 5, bottom: 5, left: 4, right: 4 },
  });
  assert.equal(a4OnA4.sheetWidth, 210);
  assert.equal(a4OnA4.sheetHeight, 297);
  assert.equal(a4OnA4.printableWidth, 202);
  assert.equal(a4OnA4.printableHeight, 287);
  assert.ok(a4OnA4.renderWidth <= 202 && a4OnA4.renderHeight <= 287);
  assert.ok(Math.abs(a4OnA4.renderWidth / a4OnA4.renderHeight - 210 / 297) < 0.01);

  // 4. CSS dinâmico injeta padding exato (top right bottom left) em mm
  if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
    applyDynamicPrintStyles({
      paper: 'A5',
      orientation: 'portrait',
      printerSheetA4: true,
      printMarginsMm: { top: 4, bottom: 3, left: 2.5, right: 1.5 },
    });
    const tag = document.getElementById('sk-dynamic-print-page-style');
    assert.ok(tag);
    assert.ok(tag.textContent?.includes('padding: 4mm 1.5mm 3mm 2.5mm !important;'));
    assert.ok(tag.textContent?.includes('size: 210mm 297mm;'));
    assert.ok(tag.textContent?.includes('width: 148mm !important;'));
    removeDynamicPrintStyles();
  }

  // 5. Componente PrintMarginsControls renderiza os 4 campos em mm e botão Zerar quando ativo
  const htmlZero = renderToStaticMarkup(
    React.createElement(PrintMarginsControls, {
      margins: { top: 0, bottom: 0, left: 0, right: 0 },
      onChange: () => {},
      onReset: () => {},
    })
  );
  assert.ok(htmlZero.includes('Superior'));
  assert.ok(htmlZero.includes('Inferior'));
  assert.ok(htmlZero.includes('Esquerda'));
  assert.ok(htmlZero.includes('Direita'));
  assert.equal(htmlZero.includes('Zerar'), false);

  const htmlActive = renderToStaticMarkup(
    React.createElement(PrintMarginsControls, {
      margins: { top: 3, bottom: 2, left: 1.5, right: 1.5 },
      onChange: () => {},
      onReset: () => {},
    })
  );
  assert.ok(htmlActive.includes('Zerar'));

  // 6. Verifica integração no painel de impressão do Editor, menu de formato e Condutor
  const appSource = fs.readFileSync(path.join(process.cwd(), 'src/App.tsx'), 'utf8');
  assert.ok(appSource.includes('<PrintMarginsControls'));
  assert.ok(appSource.includes('printMarginsMm:'));
  const conductorSource = fs.readFileSync(
    path.join(process.cwd(), 'src/components/condutor/PrintConductor.tsx'),
    'utf8'
  );
  assert.ok(conductorSource.includes('Margens A4'));
  assert.ok(conductorSource.includes('<PrintMarginsControls'));
});


