import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveFontFamily,
  resolveFontWeight,
  normalizeValidityTransform,
  hasInvertedPsdPriceParts,
  normalizePsdPriceParts,
} from '../src/components/editor/importedRenderer';
import {
  linkSavedPosterToCampaignItem,
  updateAllPostersSelection,
  updatePosterSelection,
  formatCampaignDateToValidity,
} from '../src/features/ofertas/service';
import type { Cartaz, ImportedArtwork } from '../src/features/cartazes/types';
import type { OfferCampaign } from '../src/features/ofertas/types';

test('1. Resolução de fontes oficiais PSD: preserva Zullia, Brush Hand New, Arial Black e Arial', () => {
  assert.equal(resolveFontFamily('Zullia'), "'Zullia', sans-serif");
  assert.equal(resolveFontFamily('BrushHandNew'), "'Brush Hand New', BrushHandNew, cursive, sans-serif");
  assert.equal(resolveFontFamily('Brush Hand New'), "'Brush Hand New', BrushHandNew, cursive, sans-serif");
  assert.equal(resolveFontFamily('Arial-Black'), "'Arial Black', ArialMT, Arial, sans-serif");
  assert.equal(resolveFontFamily('ARIBLK'), "'Arial Black', ArialMT, Arial, sans-serif");
  assert.equal(resolveFontFamily('ArialMT'), 'ArialMT, Arial, sans-serif');
  assert.equal(resolveFontFamily('Arial-BoldMT'), "'Arial', ArialMT, sans-serif");
  assert.equal(resolveFontFamily('Impact'), "'Impact', sans-serif");

  assert.equal(resolveFontWeight('Arial-Black'), '900');
  assert.equal(resolveFontWeight('ARIBLK'), '900');
  assert.equal(resolveFontWeight('Arial-BoldMT'), '700');
  assert.equal(resolveFontWeight('BrushHandNew'), '400');
});

test('2. Inversão matemática de vetor de sombra projetada garante offset correto no espaço transformado', () => {
  const xx = 12.27, xy = -0.28, yx = 3.31, yy = 16.35;
  const det = xx * yy - xy * yx;
  const targetShadowDx = 6;
  const targetShadowDy = 10;

  // Fórmula de inversão de matriz 2x2
  const localDx = (yy * targetShadowDx - yx * targetShadowDy) / det;
  const localDy = (-xy * targetShadowDx + xx * targetShadowDy) / det;

  // Projeção direta para a tela
  const resX = xx * localDx + yx * localDy;
  const resY = xy * localDx + yy * localDy;

  assert.ok(Math.abs(resX - targetShadowDx) < 0.0001, 'Offset X da sombra deve projetar exatamente 6px na tela');
  assert.ok(Math.abs(resY - targetShadowDy) < 0.0001, 'Offset Y da sombra deve projetar exatamente 10px na tela');
});

test('3. Espessura do traçado (stroke) compensa escala da matriz para evitar deformação visual', () => {
  const c = 3.31, d = 16.35;
  const scaleY = Math.hypot(c, d); // ~16.68
  const desiredPsdStrokePx = 2; // 2 pixels no PSD original

  const localStrokeWidth = ((desiredPsdStrokePx) / scaleY) * 2;
  const effectiveStrokePxOnScreen = (localStrokeWidth / 2) * scaleY;

  assert.ok(Math.abs(effectiveStrokePxOnScreen - desiredPsdStrokePx) < 0.0001, 'Espessura do stroke deve ser de 2px no documento');
});

test('4. Pasta de Ofertas não injeta data final em ofertas comuns (exclusivo Scantech) e mantém DD/MM em Vencimento', () => {
  const dateIso = '2026-11-19';
  const valVencimento = formatCampaignDateToValidity(dateIso, 'vencimento');
  const valOferta = formatCampaignDateToValidity(dateIso, 'oferta');
  const valCaixa = formatCampaignDateToValidity(dateIso, 'caixa');
  const valDestaque = formatCampaignDateToValidity(dateIso, 'destaque');
  const valClassico = formatCampaignDateToValidity(dateIso);

  assert.equal(valVencimento, '19/11');
  assert.equal(valOferta, '');
  assert.equal(valCaixa, '');
  assert.equal(valDestaque, '');
  assert.equal(valClassico, '');
});

test('5. Seleção em lote rápida (updateAllPostersSelection) marca e desmarca instantaneamente', () => {
  const campaign: OfferCampaign = {
    schemaVersion: 1,
    id: 'camp-1',
    name: 'Campanha Teste',
    campaignDate: '2026-11-19',
    archived: false,
    sourceExcel: null,
    items: [
      {
        id: 'item-1',
        f7: '12345',
        description: 'PRODUTO 1',
        scheduledPriceCents: 599,
        rowNumber: 2,
        posters: [
          { cartazId: 'c1', cartazPath: 'C:\\c1.skcartaz', selected: true, copies: 1, status: 'preparado', printedAt: null },
        ],
      },
      {
        id: 'item-2',
        f7: '67890',
        description: 'PRODUTO 2',
        scheduledPriceCents: 1290,
        rowNumber: 3,
        posters: [
          { cartazId: 'c2', cartazPath: 'C:\\c2.skcartaz', selected: true, copies: 1, status: 'preparado', printedAt: null },
        ],
      },
    ],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  // Desmarca todos
  const unselectedAll = updateAllPostersSelection(campaign, false);
  assert.equal(unselectedAll.items[0].posters[0].selected, false);
  assert.equal(unselectedAll.items[0].posters[0].status, 'pendente');
  assert.equal(unselectedAll.items[1].posters[0].selected, false);
  assert.equal(unselectedAll.items[1].posters[0].status, 'pendente');

  // Marca todos novamente
  const selectedAll = updateAllPostersSelection(unselectedAll, true);
  assert.equal(selectedAll.items[0].posters[0].selected, true);
  assert.equal(selectedAll.items[0].posters[0].status, 'preparado');
  assert.equal(selectedAll.items[1].posters[0].selected, true);
  assert.equal(selectedAll.items[1].posters[0].status, 'preparado');
});

test('6. Troca de imagem PSD de referência (replaceExisting: true) substitui sem duplicar cartazes', () => {
  const campaign: OfferCampaign = {
    schemaVersion: 1,
    id: 'camp-1',
    name: 'Campanha Teste',
    campaignDate: '2026-11-19',
    archived: false,
    sourceExcel: null,
    items: [
      {
        id: 'item-1',
        f7: '18427',
        description: 'BISC.RANCHEIRO 300G C.CRACKER',
        scheduledPriceCents: 439,
        rowNumber: 2,
        posters: [
          { cartazId: 'cartaz-antigo', cartazPath: 'C:\\antigo.skcartaz', selected: true, copies: 1, status: 'preparado', printedAt: null },
        ],
      },
    ],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const newDoc: Cartaz = {
    schemaVersion: 1,
    id: 'cartaz-novo',
    product: {
      name: 'BISC.RANCHEIRO 300G',
      complement: 'CREAM CRACKER',
      unit: 'PCT',
      priceCents: 439,
      productCode: '18427',
    },
    layout: {
      template: 'imported-psd',
      paper: 'A5',
      orientation: 'portrait',
      artwork: {} as any,
    },
    metadata: {
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
  };

  // Substitui a imagem de referência errada pela nova
  const updatedCampaign = linkSavedPosterToCampaignItem(
    campaign,
    'item-1',
    'C:\\novo-rancheiro.skcartaz',
    newDoc,
    true // replaceExisting = true
  );

  const updatedItem = updatedCampaign.items.find(i => i.id === 'item-1')!;
  assert.equal(updatedItem.posters.length, 1, 'Deve ter exatamente 1 cartaz vinculado após a substituição');
  assert.equal(updatedItem.posters[0].cartazId, 'cartaz-novo');
  assert.equal(updatedItem.posters[0].cartazPath, 'C:\\novo-rancheiro.skcartaz');
  assert.equal(updatedItem.posters[0].selected, true);
});

test('7. Extração fiel das camadas do modelo PSD oficial: FRIMESA e 300G sem stroke forçado e cor preta sólida', async () => {
  const { readFileSync } = await import('node:fs');
  const { readPsd, initializeCanvas } = await import('ag-psd');
  const { analyzePsd, buildArtwork } = await import('../src/features/psd/importer');

  const fakeCanvas = (w: number, h: number) => {
    return {
      width: w,
      height: h,
      getContext: () => ({
        fillRect: () => {},
        drawImage: () => {},
        getImageData: () => ({ data: new Uint8ClampedArray(w * h * 4) }),
        putImageData: () => {},
        save: () => {},
        restore: () => {},
      }),
      toDataURL: () => 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    };
  };
  initializeCanvas(fakeCanvas as any, (w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h } as any));

  const buf = readFileSync('public/templates/modelo_oferta.psd');
  const analysis = await analyzePsd(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), 'modelo_oferta.psd');
  const artwork = buildArtwork(analysis, analysis.suggested, analysis.templateSuggested);

  assert.ok(artwork.templateParts && artwork.templateParts.length > 0, 'Deve conter partes dinâmicas de template');
  const titlePart = artwork.templateParts.find(p => p.role === 'title');
  const categoryPart = artwork.templateParts.find(p => p.role === 'category');
  const complementPart = artwork.templateParts.find(p => p.role === 'complement');

  assert.ok(titlePart, 'Deve conter camada de título');
  assert.equal(titlePart.fontFamily, 'BrushHandNew');
  // Camada FRIMESA no PSD original não tem stroke
  assert.equal(titlePart.stroke, undefined, 'Título FRIMESA não deve ter stroke inventado');
  // Cor deve ser preta sólida (#000000) e NÃO cinza claro (#e2e2e2)
  assert.equal(titlePart.color, '#000000', 'Título deve ter cor preta sólida');

  assert.ok(categoryPart, 'Deve conter camada de categoria');
  assert.equal(categoryPart.fontFamily, 'ArialMT');
  // NATA tem stroke de 4px no PSD
  assert.ok(categoryPart.stroke && categoryPart.stroke.size > 0, 'Categoria NATA deve preservar stroke original do PSD');

  assert.ok(complementPart, 'Deve conter camada de complemento');
  assert.equal(complementPart.fontFamily, 'ArialMT');
  // TRADICIONAL tem stroke de 4px no PSD
  assert.ok(complementPart.stroke && complementPart.stroke.size > 0, 'Complemento TRADICIONAL deve preservar stroke original do PSD');

  // Preço grande (whole): Zullia, laranja, com dropShadow e sem stroke
  const wholePart = artwork.priceParts.find(p => p.role === 'whole');
  assert.ok(wholePart, 'Deve conter camada de reais');
  assert.equal(wholePart.fontFamily, 'Zullia');
  assert.ok(wholePart.color.startsWith('#c'), 'Preço deve ter cor laranja original do PSD');
  assert.ok(wholePart.shadow, 'Preço deve conter a sombra projetada original');
  assert.equal(wholePart.stroke, undefined, 'Preço whole não deve conter stroke ativo');
});

test('8. Preservação estrita do nome original do PSD ao gerar arquivo .skcartaz', async () => {
  const { psdFileNameToCartazFileName, buildCartazPathFromPsd } = await import('../src/features/ofertas/service');

  // Caso principal especificado:
  assert.equal(
    psdFileNameToCartazFileName('biscoito-gude-recheado-112g-chocolate.psd'),
    'biscoito-gude-recheado-112g-chocolate.skcartaz'
  );

  // Nomes com prefixo alfabético
  assert.equal(
    psdFileNameToCartazFileName('A_Biscoito Recheado Passatempo 130g.psd'),
    'A_Biscoito Recheado Passatempo 130g.skcartaz'
  );

  // Nomes com números e unidades de medida
  assert.equal(
    psdFileNameToCartazFileName('refrigerante-coca-cola-2l-pet.psd'),
    'refrigerante-coca-cola-2l-pet.skcartaz'
  );
  assert.equal(
    psdFileNameToCartazFileName('amaciante downy concentrado 500ml.psd'),
    'amaciante downy concentrado 500ml.skcartaz'
  );

  // Espaços, acentos e hífens
  assert.equal(
    psdFileNameToCartazFileName('Açúcar Cristal União 1kg - Pacote.psd'),
    'Açúcar Cristal União 1kg - Pacote.skcartaz'
  );
  assert.equal(
    psdFileNameToCartazFileName('Feijão Carioca Camil Tipo 1 - 1kg.psd'),
    'Feijão Carioca Camil Tipo 1 - 1kg.skcartaz'
  );

  // Arquivo PSD já contendo indicação do formato (evita duplicar)
  assert.equal(
    psdFileNameToCartazFileName('cerveja brahma chopp 350ml [A6].psd', 'A6'),
    'cerveja brahma chopp 350ml [A6].skcartaz'
  );
  assert.equal(
    psdFileNameToCartazFileName('sabao em po omo 800g (A5).psd', 'A5'),
    'sabao em po omo 800g (A5).skcartaz'
  );
  assert.equal(
    psdFileNameToCartazFileName('repolho verde kg A5.psd', 'A5'),
    'repolho verde kg A5.skcartaz'
  );

  // Caminho completo no diretório da biblioteca
  assert.equal(
    buildCartazPathFromPsd('C:\\Skalee\\Cartazes', 'biscoito-gude-recheado-112g-chocolate.psd'),
    'C:\\Skalee\\Cartazes\\biscoito-gude-recheado-112g-chocolate.skcartaz'
  );
  assert.equal(
    buildCartazPathFromPsd('C:\\Skalee\\Cartazes\\', 'D:\\Artes\\cerveja corona extra 350ml.psd'),
    'C:\\Skalee\\Cartazes\\cerveja corona extra 350ml.skcartaz'
  );
});

test('9. Troca de referência PSD substitui o vínculo usando o novo nome do arquivo PSD', async () => {
  const { executePsdBatchLinking, psdFileNameToCartazFileName } = await import('../src/features/ofertas/service');

  const campaign: OfferCampaign = {
    schemaVersion: 1,
    id: 'camp-1',
    name: 'Campanha de Ofertas',
    campaignDate: '2026-11-19',
    archived: false,
    sourceExcel: null,
    items: [
      {
        id: 'item-1',
        f7: '38340',
        description: 'ARROZ RAMPINELLI 5KG',
        scheduledPriceCents: 1989,
        rowNumber: 2,
        posters: [
          {
            cartazId: 'cartaz-antigo',
            cartazPath: 'C:\\Skalee\\Cartazes\\arroz-antigo-generico.skcartaz',
            selected: true,
            copies: 1,
            status: 'preparado',
            printedAt: null,
          },
        ],
      },
    ],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const savedFiles: Record<string, any> = {};

  const mockIo = {
    readPsd: async (p: string) => ({ name: p.split(/[\\/]/).pop() || p, path: p, buffer: new ArrayBuffer(8) }),
    buildCartazFromPsd: async (psdData: any, item: any) => ({
      schemaVersion: 1,
      id: 'novo-cartaz-id',
      product: { name: item.description, complement: '', unit: 'UN', priceCents: item.scheduledPriceCents, productCode: item.f7 },
      layout: {
        template: 'imported-psd',
        paper: 'A5',
        orientation: 'portrait',
        artwork: { source: { fileName: psdData.name } },
      },
      metadata: { createdAt: '', updatedAt: '' },
    }),
    saveCartazDocument: async (targetPath: string, doc: any) => {
      savedFiles[targetPath] = doc;
    },
    persistCampaign: async (camp: any) => camp,
  };

  // Troca a referência para um novo arquivo PSD com nome descritivo próprio
  const newPsd = {
    name: 'arroz-rampinelli-tipo-1-5kg-pacote.psd',
    path: 'C:\\Artes\\arroz-rampinelli-tipo-1-5kg-pacote.psd',
    size: 1024,
  };

  const res = await executePsdBatchLinking(
    campaign,
    [{ item: campaign.items[0], psd: newPsd }],
    'A5',
    'C:\\Skalee\\Cartazes',
    mockIo as any
  );

  assert.equal(res.success, true);
  assert.equal(res.linkedCount, 1);

  const updatedItem = res.campaign.items[0];
  assert.equal(updatedItem.posters.length, 1, 'Deve conter apenas 1 vínculo substituído');
  assert.equal(
    updatedItem.posters[0].cartazPath,
    'C:\\Skalee\\Cartazes\\arroz-rampinelli-tipo-1-5kg-pacote.skcartaz',
    'O novo vínculo deve usar o nome exato do novo PSD sem prefixos artificiais ou F7'
  );
  assert.ok(
    savedFiles['C:\\Skalee\\Cartazes\\arroz-rampinelli-tipo-1-5kg-pacote.skcartaz'],
    'O arquivo .skcartaz gravado em disco deve usar o nome completo do PSD de origem'
  );
});

test('10. Exportação direta de PSD atualiza preços e invalida cache de pixels da camada para exibição imediata no Photoshop CS6', async () => {
  const { executeScantechDirectExportJob } = await import('../src/features/scantech/directExport');
  const { readPsd, initializeCanvas } = await import('ag-psd');
  const fs = await import('fs');
  const path = await import('path');

  const makeImageData = (w: number, h: number) => ({
    data: new Uint8ClampedArray(w * h * 4),
    width: w,
    height: h,
  });
  initializeCanvas(
    ((w: number, h: number) => ({
      width: w,
      height: h,
      getContext: () => ({
        getImageData: (_x: number, _y: number, cw: number, ch: number) => makeImageData(cw, ch),
        createImageData: (cw: number, ch: number) => makeImageData(cw, ch),
        putImageData: () => {},
        clearRect: () => {},
        fillText: () => {},
        save: () => {},
        restore: () => {},
      }),
    })) as any,
    makeImageData as any
  );

  const psdPath = path.resolve(process.cwd(), 'public/templates/modelo_oferta.psd');
  const rawPsdBuffer = fs.readFileSync(psdPath);

  // PSD original possui '10' nos reais e '97' nos centavos com imageData gravado (cache legado)
  const initialPsd = readPsd(rawPsdBuffer, { useImageData: true, throwForMissingFeatures: false });
  const wholeInitial = initialPsd.children?.find(l => l.name === '10');
  const fractionInitial = initialPsd.children?.find(l => l.name === '97');

  assert.ok(wholeInitial, 'Camada de reais 10 deve existir no PSD original');
  assert.ok(fractionInitial, 'Camada de centavos 97 deve existir no PSD original');
  assert.equal(wholeInitial.text?.text, '10');
  assert.equal(fractionInitial.text?.text, '97');
  assert.ok(wholeInitial.imageData, 'Camada de reais original tem pixels em cache');
  assert.ok(fractionInitial.imageData, 'Camada de centavos original tem pixels em cache');

  // Mapeamos os índices das camadas no PSD
  const wholeIndex = initialPsd.children!.indexOf(wholeInitial);
  const fractionIndex = initialPsd.children!.indexOf(fractionInitial);

  let writtenBytes: Uint8Array | null = null;
  const mockIo = {
    readSourcePsd: async () => rawPsdBuffer.buffer.slice(rawPsdBuffer.byteOffset, rawPsdBuffer.byteOffset + rawPsdBuffer.byteLength),
    writeOutputPsd: async (_outPath: string, _srcPath: string, bytes: Uint8Array) => {
      writtenBytes = bytes;
      return { fileSize: bytes.byteLength };
    },
  };

  const job = {
    itemId: 'item-27691',
    f7: '27691',
    description: 'BATATA PALITO RAP NEWBRAZ 2KG',
    sourcePsdPath: psdPath,
    outputPsdPath: 'C:\\Users\\Desktop\\Nova pasta\\batata-palito-rap-newbraz-2kg-oferta.psd',
    wholeLayerId: String(wholeIndex),
    fractionLayerId: String(fractionIndex),
    wholeValue: '22',
    fractionValue: '22',
  };

  const result = await executeScantechDirectExportJob(job, mockIo as any);
  assert.equal(result.ok, true, `Exportação deve suceder: ${result.error}`);
  assert.ok(writtenBytes, 'Deve ter gravado os bytes do PSD exportado');

  // Reabre o arquivo PSD exportado gerado
  const exportedPsd = readPsd(writtenBytes!, { useImageData: true, throwForMissingFeatures: false });
  const exportedWhole = exportedPsd.children?.[wholeIndex];
  const exportedFraction = exportedPsd.children?.[fractionIndex];

  assert.ok(exportedWhole && exportedWhole.text, 'Camada de Reais deve existir no PSD exportado');
  assert.ok(exportedFraction && exportedFraction.text, 'Camada de Centavos deve existir no PSD exportado');

  // 1. Textos vetoriais atualizados para a nova oferta da planilha/campanha (22,22)
  assert.equal(exportedWhole.text.text, '22', 'Texto de reais deve ser atualizado para 22');
  assert.equal(exportedFraction.text.text, '22', 'Texto de centavos deve ser atualizado para 22');

  // 2. Garante que as camadas de texto contêm canal de imagem com bounds expandidos
  // No Photoshop CS6, camadas sem canal de imagem têm bounds 0x0 e ficam invisíveis até o clique da ferramenta T.
  // Com bounds expandidos e matriz afim desenhada no bitmap, o texto aparece imediatamente visível e sem cortes.
  assert.ok(exportedWhole.imageData, 'Camada de reais deve conter bitmap renderizado para Photoshop CS6');
  assert.ok(exportedFraction.imageData, 'Camada de centavos deve conter bitmap renderizado para Photoshop CS6');
  assert.ok((exportedWhole.right ?? 0) > (exportedWhole.left ?? 0), 'Camada de reais deve ter largura positiva');
  assert.ok((exportedWhole.bottom ?? 0) > (exportedWhole.top ?? 0), 'Camada de reais deve ter altura positiva');
});

test('11. Normalização da data de vencimento corrige esticamento 1.6x e preserva proporção natural', () => {
  // Matriz real da camada "28/10" em public/templates/modelo_vencimento.psd (a/d = 1.60x)
  const stretched: [number, number, number, number, number, number] = [
    1.2878233216113812,
    0,
    0,
    0.8056093384910318,
    421.4356049037945,
    1631.5668557714353,
  ];
  const bounds = { left: 343, top: 1603, right: 499, bottom: 1633 };
  const vencimentoRef: [number, number, number, number, number, number] = [
    0.7527449194462423,
    0,
    0,
    0.7945186158587775,
    199.46236045683253,
    1632.0909782073193,
  ];

  const normalized = normalizeValidityTransform(stretched, bounds, vencimentoRef);
  const normRatio = normalized[0] / normalized[3];
  const refRatio = vencimentoRef[0] / vencimentoRef[3];

  assert.ok(Math.abs(normRatio - refRatio) < 0.01, `Proporção da data (${normRatio.toFixed(3)}) deve acompanhar VENCIMENTO (${refRatio.toFixed(3)})`);
  assert.equal(normalized[3], stretched[3], 'Escala vertical (altura da fonte) deve ser preservada');
  assert.ok(normalized[4] < 395 && normalized[4] > 385, `Âncora X (${normalized[4].toFixed(1)}) deve manter o espaço logo após VENCIMENTO`);

  // Matriz já proporcional (ex.: OFERTA VÁLIDA ATÉ 25/10) não deve ser alterada
  const alreadyProportional: [number, number, number, number, number, number] = [0.76, 0, 0, 0.8, 390, 1632];
  assert.deepEqual(normalizeValidityTransform(alreadyProportional, bounds), alreadyProportional);
});

test('12. Padronização Arial Bold (700) no vencimento: styles.css, prévia/impressão e importação/exportação PSD', async () => {
  const { readFileSync } = await import('node:fs');
  const { initializeCanvas } = await import('ag-psd');
  const { analyzePsd, buildArtwork } = await import('../src/features/psd/importer');
  const { harmonizeValidityLayerWithVencimento } = await import('../src/features/scantech/directExport');

  // 0. Verifica regra específica no styles.css (font-family: Arial, sans-serif; font-weight: 700;)
  const css = readFileSync('src/styles.css', 'utf-8');
  assert.match(
    css,
    /\.sk-validity-text,[\s\S]*?\.poster canvas\.sk-validity-text,[\s\S]*?\{[^}]*font-family:\s*Arial,\s*sans-serif;[^}]*font-weight:\s*700;/,
    'styles.css deve aplicar Arial Bold (700) aos campos, avisos, canvas e exibições de vencimento/validade'
  );
  const posterViewSrc = readFileSync('src/components/editor/PosterView.tsx', 'utf-8');
  assert.match(
    posterViewSrc,
    /<canvas[\s\S]*?className="sk-validity-text"/,
    'PosterView deve aplicar a classe .sk-validity-text diretamente no componente <canvas>'
  );
  const exportPngSrc = readFileSync('src/components/editor/exportPng.ts', 'utf-8');
  assert.ok(
    exportPngSrc.includes("classList?.add('sk-validity-text')"),
    'exportPng deve aplicar a classe .sk-validity-text no canvas offscreen'
  );
  const { resolveValidityCanvasTypography, VALIDITY_TEXT_CLASS } = await import('../src/components/editor/importedRenderer');
  assert.equal(VALIDITY_TEXT_CLASS, 'sk-validity-text');
  assert.deepEqual(resolveValidityCanvasTypography(null, 'ArialMT', false), {
    fontFamily: 'Arial, sans-serif',
    fontWeight: '700',
  });

  const fakeCanvas = (w: number, h: number) => ({
    width: w,
    height: h,
    getContext: () => ({
      fillRect: () => {},
      drawImage: () => {},
      getImageData: () => ({ data: new Uint8ClampedArray(w * h * 4) }),
      putImageData: () => {},
      save: () => {},
      restore: () => {},
    }),
    toDataURL: () => 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  });
  initializeCanvas(fakeCanvas as any, (w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h } as any));

  // 1. Verifica importação de modelo_vencimento.psd -> data padronizada em Arial-BoldMT sem fauxBold duplicado
  const buf = readFileSync('public/templates/modelo_vencimento.psd');
  const analysis = await analyzePsd(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), 'modelo_vencimento.psd');
  const artwork = buildArtwork(analysis, analysis.suggested, analysis.templateSuggested);
  const valPart = artwork.priceParts.find(p => p.role === 'validity');

  assert.ok(valPart, 'Modelo de vencimento deve mapear camada de validade');
  assert.equal(valPart.fontFamily, 'Arial-BoldMT', 'Data de vencimento deve ser padronizada para Arial-BoldMT (700)');
  assert.equal(valPart.fauxBold, undefined, 'Data de vencimento não deve receber fauxBold duplicado');
  assert.ok(valPart.transform, 'Data de vencimento deve conter transform normalizada');
  const importRatio = Math.hypot(valPart.transform[0], valPart.transform[1]) / Math.hypot(valPart.transform[2], valPart.transform[3]);
  assert.ok(importRatio < 1.05, `Transform importada não deve ficar esticada (ratio=${importRatio.toFixed(3)})`);

  // 2. Verifica harmonização na exportação PSD quando letras e números misturam Arial Regular e Arial Bold
  const mockPsd: any = {
    width: 1181,
    height: 1748,
    children: [
      {
        name: 'VENCIMENTO',
        hidden: false,
        left: 74,
        top: 1603,
        right: 324,
        bottom: 1633,
        text: {
          text: 'VENCIMENTO',
          transform: [0.753, 0, 0, 0.795, 199.5, 1632],
          style: { font: { name: 'ArialMT' }, fauxBold: false, fontSize: 50 },
        },
      },
      {
        name: 'ITEM PRÓXIMO AO VENCIMENTO',
        hidden: false,
        left: 74,
        top: 1640,
        right: 499,
        bottom: 1670,
        text: {
          text: 'ITEM PRÓXIMO AO VENCIMENTO',
          transform: [0.753, 0, 0, 0.795, 286, 1668],
          style: { font: { name: 'ArialMT' }, fauxBold: false, fontSize: 50 },
        },
      },
      {
        name: '06/12',
        hidden: false,
        left: 343,
        top: 1603,
        right: 499,
        bottom: 1633,
        text: {
          text: '06/12',
          transform: [1.288, 0, 0, 0.806, 421.4, 1631.6],
          style: { font: { name: 'ArialMT' }, fauxBold: true, fontSize: 50 },
        },
      },
    ],
  };

  const updatedSiblings = harmonizeValidityLayerWithVencimento(mockPsd, mockPsd.children[2]);
  assert.equal(updatedSiblings.length, 2, 'Camadas irmãs do rodapé em Arial Regular devem ser promovidas a Arial Bold');
  assert.equal(mockPsd.children[0].text.style.font.name, 'Arial-BoldMT');
  assert.equal(mockPsd.children[1].text.style.font.name, 'Arial-BoldMT');
  assert.equal(mockPsd.children[2].text.style.font.name, 'Arial-BoldMT', 'Data de validade deve ficar em Arial-BoldMT');
  assert.equal(mockPsd.children[2].text.style.fauxBold, false, 'fauxBold redundante deve ser desativado');
  const exportRatio = mockPsd.children[2].text.transform[0] / mockPsd.children[2].text.transform[3];
  assert.ok(exportRatio < 1.05, `Transform exportada da data deve ser normalizada (ratio=${exportRatio.toFixed(3)})`);
});



test('13. Fidelidade visual editor x PSD: com aumento manual de 1,5x, prévia e PSD exportado desenham inteiro, centavos e caixa com o mesmo bounding box (±5%)', async () => {
  // Regressão do caso Achocolatado 3 Corações (8,95 / 107,40): no editor o
  // preço aparecia correto, mas o PSD exportado saía gigante e cortado e o
  // 107,40 invadia o "CAIXA COM 12 UND.". Causas já unificadas em
  // priceLayout.ts: trava de fonte 1,6x só na prévia, fit de largura da caixa
  // só na prévia, pisos de compressão 0,35 vs 0,48 e larguras disponíveis
  // diferentes. Este teste renderiza a prévia (drawImported) num canvas que
  // grava cada fillText com sua matriz, exporta o mesmo PSD com o mesmo
  // preço e o mesmo aumento manual, relê o PSD e compara os bounding boxes.
  const { writePsd, readPsd, initializeCanvas } = await import('ag-psd');
  const { drawImported } = await import('../src/components/editor/importedRenderer');
  const { exportDerivedPsdDirect } = await import('../src/features/scantech/directExport');
  const { estimateZulliaWidth } = await import('../src/features/scantech/priceLayout');

  const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const storeCmykRed = { c: 34, m: 216, y: 252, k: 8 };
  const storeCmykBlack = { c: 160, m: 133, y: 130, k: 255 };
  const PRICE_COLOR = '#e97858';

  // Medidor do canvas de exportação com a mesma métrica Zullia dos dois lados,
  // para a comparação não depender do fake de outro arquivo de teste.
  const makeImageData = (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h });
  const zulliaCanvas = (w = 10, h = 10): any => ({
    width: w,
    height: h,
    getContext: () => {
      const ctx: any = {
        font: '400 50px "Zullia", sans-serif',
        clearRect() {}, save() {}, restore() {}, drawImage() {}, putImageData() {}, fillRect() {}, fillText() {}, strokeText() {},
        transform() {}, scale() {}, translate() {},
        measureText: (txt: string) => {
          const m = /(\d+(?:\.\d+)?)px/.exec(ctx.font || '');
          return { width: estimateZulliaWidth(txt, m ? Number(m[1]) : 50) };
        },
        getImageData: (_x: number, _y: number, cw: number, ch: number) => makeImageData(cw, ch),
        createImageData: (cw: number, ch: number) => makeImageData(cw, ch),
      };
      return ctx;
    },
    toDataURL: () => pixel,
  });
  initializeCanvas(zulliaCanvas as any, makeImageData as any);

  // Fake "restaurado" ao final (mesma forma do psdColorDepth.test.ts, que é
  // o último initializeCanvas de nível de módulo no bundle de testes).
  const plainCanvas = (w = 100, h = 100): any => ({
    width: w,
    height: h,
    getContext: () => ({
      clearRect() {}, save() {}, restore() {}, drawImage() {}, putImageData() {}, fillRect() {}, fillText() {}, strokeText() {},
      transform() {}, scale() {}, translate() {},
      measureText: (txt: string) => ({ width: txt.length * 20 }),
      getImageData: (_x: number, _y: number, cw: number, ch: number) => makeImageData(cw, ch),
    }),
    toDataURL: () => pixel,
  });

  // Canvas de gravação: acompanha a matriz (CTM) e registra cada fillText com
  // seu bounding box em coordenadas de canvas, usando a mesma métrica Zullia.
  type Mat = [number, number, number, number, number, number];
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
  type DrawnText = { text: string; fillStyle: string; bbox: { left: number; top: number; right: number; bottom: number } };
  const drawn: DrawnText[] = [];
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
      fillText(text: string, x: number, y: number) {
        const m = /(\d+(?:\.\d+)?)px/.exec(ctx.font || '');
        const fontSize = m ? Number(m[1]) : 50;
        const w = estimateZulliaWidth(text, fontSize);
        const x0 = ctx.textAlign === 'center' ? x - w / 2 : ctx.textAlign === 'right' || ctx.textAlign === 'end' ? x - w : x;
        const x1 = x0 + w;
        const y0 = ctx.textBaseline === 'alphabetic' ? y - fontSize * 1.05 : ctx.textBaseline === 'middle' ? y - fontSize * 0.7 : y;
        const y1 = ctx.textBaseline === 'alphabetic' ? y + fontSize * 0.35 : ctx.textBaseline === 'middle' ? y + fontSize * 0.7 : y + fontSize * 1.4;
        const corners = [applyMat(ctm, x0, y0), applyMat(ctm, x1, y0), applyMat(ctm, x0, y1), applyMat(ctm, x1, y1)];
        const xs = corners.map(p => p[0]);
        const ys = corners.map(p => p[1]);
        drawn.push({
          text,
          fillStyle: ctx.fillStyle,
          bbox: { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) },
        });
      },
      strokeText() {},
      fillRect() {}, strokeRect() {}, clearRect() {}, drawImage() {}, putImageData() {},
      getImageData: (_x: number, _y: number, cw: number, ch: number) => makeImageData(cw, ch),
      createImageData: (cw: number, ch: number) => makeImageData(cw, ch),
      beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, bezierCurveTo() {},
      arc() {}, rect() {}, fill() {}, stroke() {}, clip() {}, setLineDash() {},
    };
    return ctx;
  })();
  const recordingCanvas: any = {
    width: 886,
    height: 1240,
    classList: { add() {} },
    getContext: () => recordingCtx,
    toDataURL: () => pixel,
  };

  // Mesmo PSD nativo de loja do teste 19 (5,99 / 71,88), com os preços do
  // caso Achocolatado (8,95 / 107,40) e o inteiro unitário com bounds baixos
  // (altura 250px): no código antigo a trava 1,6x da prévia cortava a fonte
  // (50 x 8,65 = 432 > 250 x 1,6) e a prévia mostrava o preço 34% menor.
  const storePsd: any = {
    width: 886,
    height: 1240,
    channels: 3,
    bitsPerChannel: 8,
    colorMode: 3,
    // Cada camada leva um canvas do tamanho dos seus bounds: sem bitmap, o
    // writePsd/readPsd colapsa right/bottom para left/top e o ajuste de
    // largura da caixa perderia a referência (PSDs reais têm bitmap).
    children: [
      { name: '4', left: 0, top: 509, right: 696, bottom: 759, canvas: zulliaCanvas(696, 250), text: { text: '4', transform: [7.35, 0.04, 2.53, 8.65, 346.25, 994.98], style: { font: { name: 'Zullia' }, fontSize: 50, fillColor: storeCmykRed } } },
      { name: '89', left: 159, top: 511, right: 886, bottom: 971, canvas: zulliaCanvas(727, 460), text: { text: '99', transform: [4.86, -0.04, 1.05, 4.42, 598.9, 829.82], style: { font: { name: 'Zullia' }, fontSize: 50, fillColor: storeCmykRed } } },
      { name: '39', left: 219, top: 977, right: 400, bottom: 1240, canvas: zulliaCanvas(181, 263), text: { text: '39', transform: [2.83, 0.02, -0.03, 4.06, 455.17, 1209.45], style: { font: { name: 'Zullia' }, fontSize: 50, fillColor: storeCmykRed } } },
      { name: '12', left: 187, top: 824, right: 886, bottom: 1240, canvas: zulliaCanvas(699, 416), text: { text: '12', transform: [2.74, 0.02, 0.55, 2.3, 686.72, 1127.48], style: { font: { name: 'Zullia' }, fontSize: 50, fillColor: storeCmykRed } } },
      { name: 'CAIXA COM  cópia 2', left: 0, top: 967, right: 470, bottom: 1169, canvas: zulliaCanvas(470, 202), text: { text: 'CAIXA COM ', transform: [0.75, 0, 0, 1.68, 232.3, 1097.8], style: { font: { name: 'ArialMT' }, fontSize: 50, fillColor: storeCmykBlack } } },
      { name: 'CAIXA COM  cópia 3', left: 123, top: 1037, right: 330, bottom: 1099, canvas: zulliaCanvas(207, 62), text: { text: 'CAIXA COM ', transform: [0.75, 0, 0, 1.68, 232.3, 1097.8], style: { font: { name: 'ArialMT' }, fontSize: 50, fillColor: storeCmykBlack } } },
      { name: ', cópia 3', left: 500, top: 1100, right: 620, bottom: 1240, canvas: zulliaCanvas(120, 140), text: { text: ',', transform: [0.8, 0, 0, 1.2, 540, 1150], style: { font: { name: 'Zullia' }, fontSize: 50, fillColor: storeCmykRed } } },
    ],
  };

  const artwork: ImportedArtwork = {
    kind: 'imported-psd',
    compatibility: 'ready',
    source: { fileName: 'achocolatado-teste.psd', sha256: 'a'.repeat(64), sourcePath: null },
    canvas: { width: 886, height: 1240, resolutionPpi: 300, fit: 'contain' },
    staticBackground: pixel,
    originalPreview: pixel,
    priceParts: [
      { role: 'whole', layerId: '0', bounds: { left: 0, top: 509, right: 696, bottom: 759 }, fontSize: 50, fontFamily: 'Zullia', originalText: '4', color: PRICE_COLOR, transform: [7.35, 0.04, 2.53, 8.65, 346.25, 994.98], adjustments: { scale: 1.5 } },
      { role: 'fraction', layerId: '1', bounds: { left: 159, top: 511, right: 886, bottom: 971 }, fontSize: 50, fontFamily: 'Zullia', originalText: '99', color: PRICE_COLOR, transform: [4.86, -0.04, 1.05, 4.42, 598.9, 829.82] },
    ],
    templateParts: [],
    boxParts: [
      { role: 'boxWhole', layerId: '2', bounds: { left: 219, top: 977, right: 400, bottom: 1240 }, fontSize: 50, fontFamily: 'Zullia', originalText: '39', color: PRICE_COLOR, transform: [2.83, 0.02, -0.03, 4.06, 455.17, 1209.45], adjustments: { scale: 1.5 } },
      { role: 'boxFraction', layerId: '3', bounds: { left: 187, top: 824, right: 886, bottom: 1240 }, fontSize: 50, fontFamily: 'Zullia', originalText: '12', color: PRICE_COLOR, transform: [2.74, 0.02, 0.55, 2.3, 686.72, 1127.48] },
      { role: 'boxQuantity', layerId: '4', bounds: { left: 0, top: 967, right: 470, bottom: 1169 }, fontSize: 50, fontFamily: 'ArialMT', originalText: 'CAIXA COM ', color: '#000000', transform: [0.75, 0, 0, 1.68, 232.3, 1097.8] },
      { role: 'boxDecimal', layerId: '6', bounds: { left: 500, top: 1100, right: 620, bottom: 1240 }, fontSize: 50, fontFamily: 'Zullia', originalText: ',', color: PRICE_COLOR, transform: [0.8, 0, 0, 1.2, 540, 1150] },
    ],
    layers: storePsd.children.map((l: any, i: number) => ({
      id: String(i),
      name: l.name,
      type: 'text' as const,
      visible: true,
      depth: 0,
      bounds: { left: l.left, top: l.top, right: l.right, bottom: l.bottom },
      text: l.text.text,
      font: l.text.style.font.name,
    })),
    warnings: [],
  };

  const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const imageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'Image');
  // createElement devolve o canvas com métrica Zullia: é ele que a exportação
  // usa (createLayerCanvas) para medir os textos — sem isso a medição seria
  // length*20 e divergiria da prévia, que mede com o mesmo estimador.
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => zulliaCanvas() } });
  Object.defineProperty(globalThis, 'Image', {
    configurable: true,
    value: class {
      onload?: () => void;
      set src(_value: string) { queueMicrotask(() => this.onload?.()); }
    },
  });

  try {
    // 1. Prévia do editor com o mesmo aumento manual de 1,5x. O preço da caixa
    // na prévia vem de dynamicTexts.boxPrice (drawPart lê de lá, não do texto
    // original da camada).
    await drawImported(recordingCanvas, artwork, '8,95', 886, 1240, undefined, {
      boxPrice: '107,40',
      boxQuantity: 12,
      boxUnitLabel: 'UND.',
    });
    const previewBox = (text: string) => {
      const found = drawn.filter(d => d.text === text && d.fillStyle === PRICE_COLOR);
      assert.ok(found.length > 0, `Prévia deve desenhar "${text}" (desenhados: ${drawn.map(d => d.text).join(', ')})`);
      return found[0].bbox;
    };

    // 2. Exportação PSD com o mesmo preço e o mesmo aumento manual.
    const buf = writePsd(storePsd);
    const res = await exportDerivedPsdDirect({
      sourcePsdBuffer: buf,
      outputPsdPath: 'C:/fake/achocolatado-fidelidade.psd',
      allowSamePath: true,
      whole: '8',
      fraction: '95',
      hasBoxPrice: true,
      boxQuantity: 12,
      boxUnitLabel: 'UND.',
      boxWhole: '107',
      boxFraction: '40',
      roles: {
        wholeLayerId: '0',
        fractionLayerId: '1',
        boxWholeLayerId: '2',
        boxFractionLayerId: '3',
        boxLabelLayerId: '4',
        boxQtyLayerId: '4',
        boxDecimalLayerId: '6',
      },
      layerAdjustments: {
        '0': { layerId: '0', dx: 0, dy: 0, scale: 1.5, origTransform: [7.35, 0.04, 2.53, 8.65, 346.25, 994.98], origBounds: { left: 0, top: 509, right: 696, bottom: 759 } },
        '2': { layerId: '2', dx: 0, dy: 0, scale: 1.5, origTransform: [2.83, 0.02, -0.03, 4.06, 455.17, 1209.45], origBounds: { left: 219, top: 977, right: 400, bottom: 1240 } },
      },
    });
    assert.equal(res.ok, true, res.ok ? '' : res.error);
    const reloaded = readPsd(Buffer.from(res.bytes!), { useImageData: true });

    // Bounding box do glifo exportado a partir da matriz transform final
    // (mesma geometria da prévia: âncora central, subida 1,05x e descida 0,35x).
    const exportedBox = (index: number) => {
      const layer = reloaded.children![index];
      const t = layer.text!.transform!;
      const fs = layer.text!.style?.fontSize ?? 50;
      const w = estimateZulliaWidth(layer.text!.text, fs);
      const corners: Array<[number, number]> = [
        applyMat(t as Mat, -w / 2, -fs * 1.05),
        applyMat(t as Mat, w / 2, -fs * 1.05),
        applyMat(t as Mat, -w / 2, fs * 0.35),
        applyMat(t as Mat, w / 2, fs * 0.35),
      ];
      const xs = corners.map(p => p[0]);
      const ys = corners.map(p => p[1]);
      return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
    };

    // 3. Os bounding boxes de inteiro, centavos e caixa batem em ±5%.
    const cases: Array<{ text: string; layerIndex: number }> = [
      { text: '8', layerIndex: 0 },
      { text: '95', layerIndex: 1 },
      { text: '107', layerIndex: 2 },
      { text: '40', layerIndex: 3 },
    ];
    for (const { text, layerIndex } of cases) {
      const p = previewBox(text);
      const e = exportedBox(layerIndex);
      const pW = p.right - p.left;
      const eW = e.right - e.left;
      const pH = p.bottom - p.top;
      const eH = e.bottom - e.top;
      assert.ok(
        Math.abs(pW - eW) / eW <= 0.05,
        `"${text}": largura da prévia (${pW.toFixed(1)}px) deve bater com a do PSD (${eW.toFixed(1)}px) em ±5%`
      );
      assert.ok(
        Math.abs(pH - eH) / eH <= 0.05,
        `"${text}": altura da prévia (${pH.toFixed(1)}px) deve bater com a do PSD (${eH.toFixed(1)}px) em ±5%`
      );
      const pCx = (p.left + p.right) / 2;
      const eCx = (e.left + e.right) / 2;
      const pCy = (p.top + p.bottom) / 2;
      const eCy = (e.top + e.bottom) / 2;
      assert.ok(
        Math.abs(pCx - eCx) <= 886 * 0.05,
        `"${text}": centro X da prévia (${pCx.toFixed(1)}) deve bater com o do PSD (${eCx.toFixed(1)}) em ±5% da largura`
      );
      assert.ok(
        Math.abs(pCy - eCy) <= 1240 * 0.05,
        `"${text}": centro Y da prévia (${pCy.toFixed(1)}) deve bater com o do PSD (${eCy.toFixed(1)}) em ±5% da altura`
      );
    }

    // 4. Guarda extra: a vírgula da caixa segue o inteiro (o sintoma do teste
    // 19). Não se afirma aqui "o 107 não invade os centavos": com o aumento
    // manual de 1,5x ele ultrapassa o vão nos DOIS lados (a prévia também) —
    // o que este teste garante é que prévia e PSD concordam nisso.
    const outBoxWhole = reloaded.children![2];
    const outBoxDecimal = reloaded.children![6];
    assert.ok(outBoxWhole.text?.transform && outBoxDecimal.text?.transform);
    const wholeSy = Math.hypot(outBoxWhole.text!.transform![2], outBoxWhole.text!.transform![3]);
    const decSy = Math.hypot(outBoxDecimal.text!.transform![2], outBoxDecimal.text!.transform![3]);
    assert.ok(
      Math.abs(decSy - wholeSy) / wholeSy < 0.1,
      `Vírgula da caixa deve ter sy próximo ao do inteiro (inteiro sy=${wholeSy.toFixed(2)}, vírgula sy=${decSy.toFixed(2)})`
    );
  } finally {
    if (documentDescriptor) Object.defineProperty(globalThis, 'document', documentDescriptor);
    else Reflect.deleteProperty(globalThis, 'document');
    if (imageDescriptor) Object.defineProperty(globalThis, 'Image', imageDescriptor);
    else Reflect.deleteProperty(globalThis, 'Image');
    initializeCanvas(plainCanvas as any, makeImageData as any);
  }
});

test('14. Fidelidade visual editor x PSD: camada-obstáculo acima do preço (barrinha sob o título) encolhe a prévia e deve encolher a exportação pelo mesmo fator — caso Amstel 2,79 / caixa 33,48', async () => {
  // Regressão do caso real (2026-12-08): em cartazes de loja como a Amstel
  // Lager 269ml (2,79, caixa com 12 = 33,48), a prévia do editor mostrava o
  // bloco do preço bem menor e o PSD exportado saía bem maior. Causa: a trava
  // de segurança da prévia (computeSafePriceFontSize) calcula o obstáculo
  // superior a partir de TODAS as camadas acima do preço (inclusive a
  // barrinha/underline sob o título, que termina colada no topo do preço),
  // enquanto a exportação (applySafePriceFactorIfAny) só considerava as
  // camadas de título/complemento — sem elas mapeadas, o fator era 1 e o PSD
  // saía sem o encolhimento. Este teste usa um PSD nativo com uma camada-
  // obstáculo terminando 36px abaixo do topo do preço: fator esperado do
  // inteiro = (759 - (545+16)) / (759-509) = 0,792 e dos centavos = 0,891.
  const { writePsd, readPsd, initializeCanvas } = await import('ag-psd');
  const { drawImported } = await import('../src/components/editor/importedRenderer');
  const { exportDerivedPsdDirect } = await import('../src/features/scantech/directExport');
  const { estimateZulliaWidth } = await import('../src/features/scantech/priceLayout');

  const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const storeCmykRed = { c: 34, m: 216, y: 252, k: 8 };
  const storeCmykBlack = { c: 160, m: 133, y: 130, k: 255 };
  const PRICE_COLOR = '#e97858';

  const makeImageData = (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h });
  const zulliaCanvas = (w = 10, h = 10): any => ({
    width: w,
    height: h,
    getContext: () => {
      const ctx: any = {
        font: '400 50px "Zullia", sans-serif',
        clearRect() {}, save() {}, restore() {}, drawImage() {}, putImageData() {}, fillRect() {}, fillText() {}, strokeText() {},
        transform() {}, scale() {}, translate() {},
        measureText: (txt: string) => {
          const m = /(\d+(?:\.\d+)?)px/.exec(ctx.font || '');
          return { width: estimateZulliaWidth(txt, m ? Number(m[1]) : 50) };
        },
        getImageData: (_x: number, _y: number, cw: number, ch: number) => makeImageData(cw, ch),
        createImageData: (cw: number, ch: number) => makeImageData(cw, ch),
      };
      return ctx;
    },
    toDataURL: () => pixel,
  });
  initializeCanvas(zulliaCanvas as any, makeImageData as any);

  const plainCanvas = (w = 100, h = 100): any => ({
    width: w,
    height: h,
    getContext: () => ({
      clearRect() {}, save() {}, restore() {}, drawImage() {}, putImageData() {}, fillRect() {}, fillText() {}, strokeText() {},
      transform() {}, scale() {}, translate() {},
      measureText: (txt: string) => ({ width: txt.length * 20 }),
      getImageData: (_x: number, _y: number, cw: number, ch: number) => makeImageData(cw, ch),
    }),
    toDataURL: () => pixel,
  });

  type Mat = [number, number, number, number, number, number];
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
  type DrawnText = { text: string; fillStyle: string; bbox: { left: number; top: number; right: number; bottom: number } };
  const drawn: DrawnText[] = [];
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
      fillText(text: string, x: number, y: number) {
        const m = /(\d+(?:\.\d+)?)px/.exec(ctx.font || '');
        const fontSize = m ? Number(m[1]) : 50;
        const w = estimateZulliaWidth(text, fontSize);
        const x0 = ctx.textAlign === 'center' ? x - w / 2 : ctx.textAlign === 'right' || ctx.textAlign === 'end' ? x - w : x;
        const x1 = x0 + w;
        const y0 = ctx.textBaseline === 'alphabetic' ? y - fontSize * 1.05 : ctx.textBaseline === 'middle' ? y - fontSize * 0.7 : y;
        const y1 = ctx.textBaseline === 'alphabetic' ? y + fontSize * 0.35 : ctx.textBaseline === 'middle' ? y + fontSize * 0.7 : y + fontSize * 1.4;
        const corners = [applyMat(ctm, x0, y0), applyMat(ctm, x1, y0), applyMat(ctm, x0, y1), applyMat(ctm, x1, y1)];
        const xs = corners.map(p => p[0]);
        const ys = corners.map(p => p[1]);
        drawn.push({
          text,
          fillStyle: ctx.fillStyle,
          bbox: { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) },
        });
      },
      strokeText() {},
      fillRect() {}, strokeRect() {}, clearRect() {}, drawImage() {}, putImageData() {},
      getImageData: (_x: number, _y: number, cw: number, ch: number) => makeImageData(cw, ch),
      createImageData: (cw: number, ch: number) => makeImageData(cw, ch),
      beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, bezierCurveTo() {},
      arc() {}, rect() {}, fill() {}, stroke() {}, clip() {}, setLineDash() {},
    };
    return ctx;
  })();
  const recordingCanvas: any = {
    width: 886,
    height: 1240,
    classList: { add() {} },
    getContext: () => recordingCtx,
    toDataURL: () => pixel,
  };

  // Mesmo PSD nativo do teste 13, com os preços da Amstel (2,79 / 33,48),
  // SEM ajuste manual, mais a camada-obstáculo "Rectangle 1" (barrinha sob o
  // título, bounds 100,470 -> 800,545) que NÃO é título nem complemento.
  const storePsd: any = {
    width: 886,
    height: 1240,
    channels: 3,
    bitsPerChannel: 8,
    colorMode: 3,
    children: [
      { name: '4', left: 0, top: 509, right: 696, bottom: 759, canvas: zulliaCanvas(696, 250), text: { text: '4', transform: [7.35, 0.04, 2.53, 8.65, 346.25, 994.98], style: { font: { name: 'Zullia' }, fontSize: 50, fillColor: storeCmykRed } } },
      { name: '89', left: 159, top: 511, right: 886, bottom: 971, canvas: zulliaCanvas(727, 460), text: { text: '99', transform: [4.86, -0.04, 1.05, 4.42, 598.9, 829.82], style: { font: { name: 'Zullia' }, fontSize: 50, fillColor: storeCmykRed } } },
      { name: '39', left: 219, top: 977, right: 400, bottom: 1240, canvas: zulliaCanvas(181, 263), text: { text: '39', transform: [2.83, 0.02, -0.03, 4.06, 455.17, 1209.45], style: { font: { name: 'Zullia' }, fontSize: 50, fillColor: storeCmykRed } } },
      { name: '12', left: 187, top: 824, right: 886, bottom: 1240, canvas: zulliaCanvas(699, 416), text: { text: '12', transform: [2.74, 0.02, 0.55, 2.3, 686.72, 1127.48], style: { font: { name: 'Zullia' }, fontSize: 50, fillColor: storeCmykRed } } },
      { name: 'CAIXA COM  cópia 2', left: 0, top: 967, right: 470, bottom: 1169, canvas: zulliaCanvas(470, 202), text: { text: 'CAIXA COM ', transform: [0.75, 0, 0, 1.68, 232.3, 1097.8], style: { font: { name: 'ArialMT' }, fontSize: 50, fillColor: storeCmykBlack } } },
      { name: 'CAIXA COM  cópia 3', left: 123, top: 1037, right: 330, bottom: 1099, canvas: zulliaCanvas(207, 62), text: { text: 'CAIXA COM ', transform: [0.75, 0, 0, 1.68, 232.3, 1097.8], style: { font: { name: 'ArialMT' }, fontSize: 50, fillColor: storeCmykBlack } } },
      { name: ', cópia 3', left: 500, top: 1100, right: 620, bottom: 1240, canvas: zulliaCanvas(120, 140), text: { text: ',', transform: [0.8, 0, 0, 1.2, 540, 1150], style: { font: { name: 'Zullia' }, fontSize: 50, fillColor: storeCmykRed } } },
      { name: 'Rectangle 1', left: 100, top: 470, right: 800, bottom: 545, canvas: zulliaCanvas(700, 75) },
    ],
  };

  const artwork: ImportedArtwork = {
    kind: 'imported-psd',
    compatibility: 'ready',
    source: { fileName: 'amstel-teste.psd', sha256: 'b'.repeat(64), sourcePath: null },
    canvas: { width: 886, height: 1240, resolutionPpi: 300, fit: 'contain' },
    staticBackground: pixel,
    originalPreview: pixel,
    priceParts: [
      { role: 'whole', layerId: '0', bounds: { left: 0, top: 509, right: 696, bottom: 759 }, fontSize: 50, fontFamily: 'Zullia', originalText: '4', color: PRICE_COLOR, transform: [7.35, 0.04, 2.53, 8.65, 346.25, 994.98] },
      { role: 'fraction', layerId: '1', bounds: { left: 159, top: 511, right: 886, bottom: 971 }, fontSize: 50, fontFamily: 'Zullia', originalText: '99', color: PRICE_COLOR, transform: [4.86, -0.04, 1.05, 4.42, 598.9, 829.82] },
    ],
    templateParts: [],
    boxParts: [
      { role: 'boxWhole', layerId: '2', bounds: { left: 219, top: 977, right: 400, bottom: 1240 }, fontSize: 50, fontFamily: 'Zullia', originalText: '39', color: PRICE_COLOR, transform: [2.83, 0.02, -0.03, 4.06, 455.17, 1209.45] },
      { role: 'boxFraction', layerId: '3', bounds: { left: 187, top: 824, right: 886, bottom: 1240 }, fontSize: 50, fontFamily: 'Zullia', originalText: '12', color: PRICE_COLOR, transform: [2.74, 0.02, 0.55, 2.3, 686.72, 1127.48] },
      { role: 'boxQuantity', layerId: '4', bounds: { left: 0, top: 967, right: 470, bottom: 1169 }, fontSize: 50, fontFamily: 'ArialMT', originalText: 'CAIXA COM ', color: '#000000', transform: [0.75, 0, 0, 1.68, 232.3, 1097.8] },
      { role: 'boxDecimal', layerId: '6', bounds: { left: 500, top: 1100, right: 620, bottom: 1240 }, fontSize: 50, fontFamily: 'Zullia', originalText: ',', color: PRICE_COLOR, transform: [0.8, 0, 0, 1.2, 540, 1150] },
    ],
    layers: storePsd.children.map((l: any, i: number) => ({
      id: String(i),
      name: l.name,
      type: 'text' as const,
      visible: true,
      depth: 0,
      bounds: { left: l.left, top: l.top, right: l.right, bottom: l.bottom },
      text: l.text?.text ?? '',
      font: l.text?.style?.font?.name ?? 'ArialMT',
    })),
    warnings: [],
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

  try {
    await drawImported(recordingCanvas, artwork, '2,79', 886, 1240, undefined, {
      boxPrice: '33,48',
      boxQuantity: 12,
      boxUnitLabel: 'UND.',
    });
    const previewBox = (text: string) => {
      const found = drawn.filter(d => d.text === text && d.fillStyle === PRICE_COLOR);
      assert.ok(found.length > 0, `Prévia deve desenhar "${text}" (desenhados: ${drawn.map(d => d.text).join(', ')})`);
      return found[0].bbox;
    };

    const buf = writePsd(storePsd);
    const res = await exportDerivedPsdDirect({
      sourcePsdBuffer: buf,
      outputPsdPath: 'C:/fake/amstel-fidelidade.psd',
      allowSamePath: true,
      whole: '2',
      fraction: '79',
      hasBoxPrice: true,
      boxQuantity: 12,
      boxUnitLabel: 'UND.',
      boxWhole: '33',
      boxFraction: '48',
      roles: {
        wholeLayerId: '0',
        fractionLayerId: '1',
        boxWholeLayerId: '2',
        boxFractionLayerId: '3',
        boxLabelLayerId: '4',
        boxQtyLayerId: '4',
        boxDecimalLayerId: '6',
      },
    });
    assert.equal(res.ok, true, res.ok ? '' : res.error);
    const reloaded = readPsd(Buffer.from(res.bytes!), { useImageData: true });

    const exportedBox = (index: number) => {
      const layer = reloaded.children![index];
      const t = layer.text!.transform!;
      const fs = layer.text!.style?.fontSize ?? 50;
      const w = estimateZulliaWidth(layer.text!.text, fs);
      const corners: Array<[number, number]> = [
        applyMat(t as Mat, -w / 2, -fs * 1.05),
        applyMat(t as Mat, w / 2, -fs * 1.05),
        applyMat(t as Mat, -w / 2, fs * 0.35),
        applyMat(t as Mat, w / 2, fs * 0.35),
      ];
      const xs = corners.map(p => p[0]);
      const ys = corners.map(p => p[1]);
      return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
    };

    const cases: Array<{ text: string; layerIndex: number }> = [
      { text: '2', layerIndex: 0 },
      { text: '79', layerIndex: 1 },
      { text: '33', layerIndex: 2 },
      { text: '48', layerIndex: 3 },
    ];
    for (const { text, layerIndex } of cases) {
      const p = previewBox(text);
      const e = exportedBox(layerIndex);
      const pW = p.right - p.left;
      const eW = e.right - e.left;
      const pH = p.bottom - p.top;
      const eH = e.bottom - e.top;
      assert.ok(
        Math.abs(pW - eW) / eW <= 0.05,
        `"${text}": largura da prévia (${pW.toFixed(1)}px) deve bater com a do PSD (${eW.toFixed(1)}px) em ±5%`
      );
      assert.ok(
        Math.abs(pH - eH) / eH <= 0.05,
        `"${text}": altura da prévia (${pH.toFixed(1)}px) deve bater com a do PSD (${eH.toFixed(1)}px) em ±5%`
      );
    }
  } finally {
    if (documentDescriptor) Object.defineProperty(globalThis, 'document', documentDescriptor);
    else Reflect.deleteProperty(globalThis, 'document');
    if (imageDescriptor) Object.defineProperty(globalThis, 'Image', imageDescriptor);
    else Reflect.deleteProperty(globalThis, 'Image');
    initializeCanvas(plainCanvas as any, makeImageData as any);
  }
});

test('15. Fidelidade editor x PSD em LOTE: camada-obstáculo acima do preço encolhe a prévia e deve encolher executeScantechDirectExportJob pelo mesmo fator — Amstel 2,79 e preços 0,99 / 999,99', async () => {
  // Regressão (2026-12-08): a exportação individual (exportDerivedPsdDirect)
  // já aplica a trava de segurança do obstáculo superior (teste 14), mas o
  // caminho de LOTE (executeScantechDirectExportJob, que gera os PSDs da
  // fila de impressão) não aplicava trava nenhuma. Com a barrinha sob o
  // título ("Rectangle 1", bounds 100,470 -> 800,545, terminando 36px
  // abaixo do topo do preço), a prévia encolhe o inteiro por 0,792 e os
  // centavos por 0,891 — e o PSD do lote saía ~26% maior no inteiro.
  // Este teste exporta pelo caminho do lote e compara os bounding boxes
  // (largura, altura e posição absoluta) com a prévia, para 2,79 (caso
  // Amstel), 0,99 e 12,34; para 999,99 e 1.999,99 ver o bloco próprio no
  // final (unificação do motor de dimensionamento nos três caminhos).
  const { writePsd, readPsd, initializeCanvas } = await import('ag-psd');
  const { drawImported } = await import('../src/components/editor/importedRenderer');
  const { executeScantechDirectExportJob, exportDerivedPsdDirect } = await import('../src/features/scantech/directExport');
  const { estimateZulliaWidth } = await import('../src/features/scantech/priceLayout');

  const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const storeCmykRed = { c: 34, m: 216, y: 252, k: 8 };
  const PRICE_COLOR = '#e97858';

  const makeImageData = (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h });
  const zulliaCanvas = (w = 10, h = 10): any => ({
    width: w,
    height: h,
    getContext: () => {
      const ctx: any = {
        font: '400 50px "Zullia", sans-serif',
        clearRect() {}, save() {}, restore() {}, drawImage() {}, putImageData() {}, fillRect() {}, fillText() {}, strokeText() {},
        transform() {}, scale() {}, translate() {},
        measureText: (txt: string) => {
          const m = /(\d+(?:\.\d+)?)px/.exec(ctx.font || '');
          return { width: estimateZulliaWidth(txt, m ? Number(m[1]) : 50) };
        },
        getImageData: (_x: number, _y: number, cw: number, ch: number) => makeImageData(cw, ch),
        createImageData: (cw: number, ch: number) => makeImageData(cw, ch),
      };
      return ctx;
    },
    toDataURL: () => pixel,
  });
  initializeCanvas(zulliaCanvas as any, makeImageData as any);

  const plainCanvas = (w = 100, h = 100): any => ({
    width: w,
    height: h,
    getContext: () => ({
      clearRect() {}, save() {}, restore() {}, drawImage() {}, putImageData() {}, fillRect() {}, fillText() {}, strokeText() {},
      transform() {}, scale() {}, translate() {},
      measureText: (txt: string) => ({ width: txt.length * 20 }),
      getImageData: (_x: number, _y: number, cw: number, ch: number) => makeImageData(cw, ch),
    }),
    toDataURL: () => pixel,
  });

  type Mat = [number, number, number, number, number, number];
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
  type DrawnText = { text: string; fillStyle: string; bbox: { left: number; top: number; right: number; bottom: number } };
  const drawn: DrawnText[] = [];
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
      fillText(text: string, x: number, y: number) {
        const m = /(\d+(?:\.\d+)?)px/.exec(ctx.font || '');
        const fontSize = m ? Number(m[1]) : 50;
        const w = estimateZulliaWidth(text, fontSize);
        const x0 = ctx.textAlign === 'center' ? x - w / 2 : ctx.textAlign === 'right' || ctx.textAlign === 'end' ? x - w : x;
        const x1 = x0 + w;
        const y0 = ctx.textBaseline === 'alphabetic' ? y - fontSize * 1.05 : ctx.textBaseline === 'middle' ? y - fontSize * 0.7 : y;
        const y1 = ctx.textBaseline === 'alphabetic' ? y + fontSize * 0.35 : ctx.textBaseline === 'middle' ? y + fontSize * 0.7 : y + fontSize * 1.4;
        const corners = [applyMat(ctm, x0, y0), applyMat(ctm, x1, y0), applyMat(ctm, x0, y1), applyMat(ctm, x1, y1)];
        const xs = corners.map(p => p[0]);
        const ys = corners.map(p => p[1]);
        drawn.push({
          text,
          fillStyle: ctx.fillStyle,
          bbox: { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) },
        });
      },
      strokeText() {},
      fillRect() {}, strokeRect() {}, clearRect() {}, drawImage() {}, putImageData() {},
      getImageData: (_x: number, _y: number, cw: number, ch: number) => makeImageData(cw, ch),
      createImageData: (cw: number, ch: number) => makeImageData(cw, ch),
      beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, bezierCurveTo() {},
      arc() {}, rect() {}, fill() {}, stroke() {}, clip() {}, setLineDash() {},
    };
    return ctx;
  })();
  const recordingCanvas: any = {
    width: 886,
    height: 1240,
    classList: { add() {} },
    getContext: () => recordingCtx,
    toDataURL: () => pixel,
  };

  // PSD nativo mínimo do caminho do lote: inteiro + centavos + a camada-
  // obstáculo "Rectangle 1" (barrinha sob o título, NÃO é título nem
  // complemento). Mesma geometria dos testes 13/14.
  const makeStorePsd = (): any => ({
    width: 886,
    height: 1240,
    channels: 3,
    bitsPerChannel: 8,
    colorMode: 3,
    children: [
      { name: '4', left: 0, top: 509, right: 696, bottom: 759, canvas: zulliaCanvas(696, 250), text: { text: '4', transform: [7.35, 0.04, 2.53, 8.65, 346.25, 994.98], style: { font: { name: 'Zullia' }, fontSize: 50, fillColor: storeCmykRed } } },
      { name: '89', left: 159, top: 511, right: 886, bottom: 971, canvas: zulliaCanvas(727, 460), text: { text: '99', transform: [4.86, -0.04, 1.05, 4.42, 598.9, 829.82], style: { font: { name: 'Zullia' }, fontSize: 50, fillColor: storeCmykRed } } },
      { name: 'Rectangle 1', left: 100, top: 470, right: 800, bottom: 545, canvas: zulliaCanvas(700, 75) },
    ],
  });

  const makeArtwork = (storePsd: any): ImportedArtwork => ({
    kind: 'imported-psd',
    compatibility: 'ready',
    source: { fileName: 'amstel-lote-teste.psd', sha256: 'c'.repeat(64), sourcePath: null },
    canvas: { width: 886, height: 1240, resolutionPpi: 300, fit: 'contain' },
    staticBackground: pixel,
    originalPreview: pixel,
    priceParts: [
      { role: 'whole', layerId: '0', bounds: { left: 0, top: 509, right: 696, bottom: 759 }, fontSize: 50, fontFamily: 'Zullia', originalText: '4', color: PRICE_COLOR, transform: [7.35, 0.04, 2.53, 8.65, 346.25, 994.98] },
      { role: 'fraction', layerId: '1', bounds: { left: 159, top: 511, right: 886, bottom: 971 }, fontSize: 50, fontFamily: 'Zullia', originalText: '99', color: PRICE_COLOR, transform: [4.86, -0.04, 1.05, 4.42, 598.9, 829.82] },
    ],
    templateParts: [],
    boxParts: [],
    layers: storePsd.children.map((l: any, i: number) => ({
      id: String(i),
      name: l.name,
      type: 'text' as const,
      visible: true,
      depth: 0,
      bounds: { left: l.left, top: l.top, right: l.right, bottom: l.bottom },
      text: l.text?.text ?? '',
      font: l.text?.style?.font?.name ?? 'ArialMT',
    })),
    warnings: [],
  });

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

  const runCase = async (wholeValue: string, fractionValue: string, compareWithPreview = true) => {
    const storePsd = makeStorePsd();
    const artwork = makeArtwork(storePsd);

    drawn.length = 0;
    await drawImported(recordingCanvas, artwork, `${wholeValue},${fractionValue}`, 886, 1240, undefined, undefined);
    const previewBox = (text: string) => {
      const found = drawn.filter(d => d.text === text && d.fillStyle === PRICE_COLOR);
      assert.ok(found.length > 0, `Prévia deve desenhar "${text}" (desenhados: ${drawn.map(d => d.text).join(', ')})`);
      return found[0].bbox;
    };

    const raw = writePsd(storePsd) as any;
    const rawBytes: Uint8Array = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
    let writtenBytes: Uint8Array | null = null;
    const mockIo = {
      readSourcePsd: async () =>
        rawBytes.buffer.slice(rawBytes.byteOffset, rawBytes.byteOffset + rawBytes.byteLength),
      writeOutputPsd: async (_outPath: string, _srcPath: string, bytes: Uint8Array) => {
        writtenBytes = bytes;
        return { fileSize: bytes.byteLength };
      },
    };
    const result = await executeScantechDirectExportJob(
      {
        itemId: 'item-lote-amstel',
        f7: '99999',
        description: 'CERVEJA AMSTEL LAGER 269ML',
        sourcePsdPath: 'C:/fake/amstel-269.psd',
        outputPsdPath: 'C:/fake/amstel-269-lote.psd',
        wholeLayerId: '0',
        fractionLayerId: '1',
        wholeValue,
        fractionValue,
      } as any,
      mockIo as any
    );
    assert.equal(result.ok, true, `Exportação em lote deve suceder: ${result.error}`);
    assert.ok(writtenBytes, 'Lote deve gravar os bytes do PSD exportado');
    const reloaded = readPsd(Buffer.from(writtenBytes!), { useImageData: true });

    const exportedBox = (index: number) => {
      const layer = reloaded.children![index];
      const t = layer.text!.transform!;
      const fs = layer.text!.style?.fontSize ?? 50;
      const w = estimateZulliaWidth(layer.text!.text, fs);
      const corners: Array<[number, number]> = [
        applyMat(t as Mat, -w / 2, -fs * 1.05),
        applyMat(t as Mat, w / 2, -fs * 1.05),
        applyMat(t as Mat, -w / 2, fs * 0.35),
        applyMat(t as Mat, w / 2, fs * 0.35),
      ];
      const xs = corners.map(p => p[0]);
      const ys = corners.map(p => p[1]);
      return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
    };

    const cases: Array<{ text: string; layerIndex: number }> = [
      { text: wholeValue, layerIndex: 0 },
      { text: fractionValue, layerIndex: 1 },
    ];
    if (compareWithPreview) {
      for (const { text, layerIndex } of cases) {
        const p = previewBox(text);
        const e = exportedBox(layerIndex);
        assertBoxClose(`[lote ${wholeValue},${fractionValue}] prévia x lote "${text}"`, p, e);
      }
    }
    return { previewBox, exportedBox };
  };

  // Largura, altura E posicionamento absoluto: a posição é comparada com
  // tolerância de 5% do tamanho da caixa de referência (left em função da
  // largura, top em função da altura).
  const assertBoxClose = (
    label: string,
    a: { left: number; top: number; right: number; bottom: number },
    b: { left: number; top: number; right: number; bottom: number }
  ) => {
    const aW = a.right - a.left;
    const bW = b.right - b.left;
    const aH = a.bottom - a.top;
    const bH = b.bottom - b.top;
    assert.ok(Math.abs(aW - bW) / bW <= 0.05, `${label}: largura (${aW.toFixed(1)}px) deve bater com (${bW.toFixed(1)}px) em ±5%`);
    assert.ok(Math.abs(aH - bH) / bH <= 0.05, `${label}: altura (${aH.toFixed(1)}px) deve bater com (${bH.toFixed(1)}px) em ±5%`);
    assert.ok(Math.abs(a.left - b.left) <= bW * 0.05, `${label}: left (${a.left.toFixed(1)}px) deve bater com (${b.left.toFixed(1)}px) em ±5% da largura`);
    assert.ok(Math.abs(a.top - b.top) <= bH * 0.05, `${label}: top (${a.top.toFixed(1)}px) deve bater com (${b.top.toFixed(1)}px) em ±5% da altura`);
  };

  // Mesmo PSD exportado pela exportação INDIVIDUAL, para o confronto do
  // caso 999,99 (ver o bloco no try): devolve o exportedBox desse caminho.
  const runIndividualCase = async (wholeValue: string, fractionValue: string) => {
    const storePsd = makeStorePsd();
    const raw = writePsd(storePsd) as any;
    const rawBytes: Uint8Array = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
    const res = await exportDerivedPsdDirect({
      sourcePsdBuffer: rawBytes.buffer.slice(rawBytes.byteOffset, rawBytes.byteOffset + rawBytes.byteLength),
      outputPsdPath: 'C:/fake/amstel-269-individual.psd',
      allowSamePath: true,
      whole: wholeValue,
      fraction: fractionValue,
      roles: { wholeLayerId: '0', fractionLayerId: '1' },
    } as any);
    assert.equal(res.ok, true, `Exportação individual deve suceder: ${res.ok ? '' : res.error}`);
    const reloaded = readPsd(Buffer.from(res.bytes!), { useImageData: true });
    const exportedBox = (index: number) => {
      const layer = reloaded.children![index];
      const t = layer.text!.transform!;
      const fs = layer.text!.style?.fontSize ?? 50;
      const w = estimateZulliaWidth(layer.text!.text, fs);
      const corners: Array<[number, number]> = [
        applyMat(t as Mat, -w / 2, -fs * 1.05),
        applyMat(t as Mat, w / 2, -fs * 1.05),
        applyMat(t as Mat, -w / 2, fs * 0.35),
        applyMat(t as Mat, w / 2, fs * 0.35),
      ];
      const xs = corners.map(p => p[0]);
      const ys = corners.map(p => p[1]);
      return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
    };
    return { exportedBox };
  };

  try {
    // Caso principal: Amstel 2,79. Guarda do cenário: a prévia TEM que ter
    // encolhido o inteiro (sem a trava ele teria ~375px de largura).
    const main = await runCase('2', '79');
    const previewWholeW = main.previewBox('2').right - main.previewBox('2').left;
    assert.ok(
      previewWholeW < 340,
      `Cenário válido: a prévia deve encolher o inteiro por causa do obstáculo (largura ${previewWholeW.toFixed(1)}px < 340px)`
    );
    // Preços variados pelo mesmo caminho do lote, com o mesmo obstáculo:
    // 1 dígito no inteiro (0,99) e 2 dígitos (12,34).
    await runCase('0', '99');
    await runCase('12', '34');

    // 999,99 e 1.999,99 — unificação do motor de dimensionamento
    // (2026-12-08): com inteiro de 3+ dígitos, o fit de largura TAMBÉM
    // dispara junto com a trava. Antes desta etapa, a ordem das operações
    // divergia: a prévia fazia o fit sobre o texto já encolhido pela
    // trava (largura final = largura disponível, ex.: 569,1px de caixa),
    // enquanto as exportações faziam o fit na fonte cheia e encolhiam
    // depois (largura = disponível × fator, 479,9px), e o deltaU de
    // recentralização também era medido em fontes diferentes — sem falar
    // que o lote usava o texto novo como âncora "original". Agora a
    // composição é ÚNICA (priceLayout.computeWholeWidthFit: trava
    // primeiro, fit depois, deltaU nas unidades da fonte reduzida, texto
    // original do PSD como âncora nos três caminhos) e largura, altura E
    // posição absoluta batem nos TRÊS caminhos em ±5%.
    for (const [wholeValue, fractionValue] of [['999', '99'], ['1999', '99']] as const) {
      const batch = await runCase(wholeValue, fractionValue);
      const ind = await runIndividualCase(wholeValue, fractionValue);
      for (const layerIndex of [0, 1]) {
        const text = layerIndex === 0 ? wholeValue : fractionValue;
        assertBoxClose(
          `[unificação ${wholeValue},${fractionValue}] prévia x individual "${text}"`,
          batch.previewBox(text),
          ind.exportedBox(layerIndex)
        );
        assertBoxClose(
          `[unificação ${wholeValue},${fractionValue}] lote x individual "${text}"`,
          batch.exportedBox(layerIndex),
          ind.exportedBox(layerIndex)
        );
      }
    }
  } finally {
    if (documentDescriptor) Object.defineProperty(globalThis, 'document', documentDescriptor);
    else Reflect.deleteProperty(globalThis, 'document');
    if (imageDescriptor) Object.defineProperty(globalThis, 'Image', imageDescriptor);
    else Reflect.deleteProperty(globalThis, 'Image');
    initializeCanvas(plainCanvas as any, makeImageData as any);
  }
});

test('16. Fidelidade editor x PSD em LOTE sem obstáculo: executeScantechDirectExportJob não encolhe o preço e bate com a prévia (±5%)', async () => {
  // Contracaso do teste 15: SEM camada-obstáculo acima do preço, a trava de
  // segurança não pode disparar em nenhum dos lados — o lote deve exportar
  // o preço no tamanho integral, igual à prévia (sem regressão para os
  // cartazes que hoje já saem certos).
  const { writePsd, readPsd, initializeCanvas } = await import('ag-psd');
  const { drawImported } = await import('../src/components/editor/importedRenderer');
  const { executeScantechDirectExportJob, exportDerivedPsdDirect } = await import('../src/features/scantech/directExport');
  const { estimateZulliaWidth } = await import('../src/features/scantech/priceLayout');

  const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const storeCmykRed = { c: 34, m: 216, y: 252, k: 8 };
  const PRICE_COLOR = '#e97858';

  const makeImageData = (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h });
  const zulliaCanvas = (w = 10, h = 10): any => ({
    width: w,
    height: h,
    getContext: () => {
      const ctx: any = {
        font: '400 50px "Zullia", sans-serif',
        clearRect() {}, save() {}, restore() {}, drawImage() {}, putImageData() {}, fillRect() {}, fillText() {}, strokeText() {},
        transform() {}, scale() {}, translate() {},
        measureText: (txt: string) => {
          const m = /(\d+(?:\.\d+)?)px/.exec(ctx.font || '');
          return { width: estimateZulliaWidth(txt, m ? Number(m[1]) : 50) };
        },
        getImageData: (_x: number, _y: number, cw: number, ch: number) => makeImageData(cw, ch),
        createImageData: (cw: number, ch: number) => makeImageData(cw, ch),
      };
      return ctx;
    },
    toDataURL: () => pixel,
  });
  initializeCanvas(zulliaCanvas as any, makeImageData as any);

  const plainCanvas = (w = 100, h = 100): any => ({
    width: w,
    height: h,
    getContext: () => ({
      clearRect() {}, save() {}, restore() {}, drawImage() {}, putImageData() {}, fillRect() {}, fillText() {}, strokeText() {},
      transform() {}, scale() {}, translate() {},
      measureText: (txt: string) => ({ width: txt.length * 20 }),
      getImageData: (_x: number, _y: number, cw: number, ch: number) => makeImageData(cw, ch),
    }),
    toDataURL: () => pixel,
  });

  // Largura, altura E posicionamento absoluto (posição com tolerância de
  // 5% do tamanho da caixa de referência).
  const assertBoxClose = (
    label: string,
    a: { left: number; top: number; right: number; bottom: number },
    b: { left: number; top: number; right: number; bottom: number }
  ) => {
    const aW = a.right - a.left;
    const bW = b.right - b.left;
    const aH = a.bottom - a.top;
    const bH = b.bottom - b.top;
    assert.ok(Math.abs(aW - bW) / bW <= 0.05, `${label}: largura (${aW.toFixed(1)}px) deve bater com (${bW.toFixed(1)}px) em ±5%`);
    assert.ok(Math.abs(aH - bH) / bH <= 0.05, `${label}: altura (${aH.toFixed(1)}px) deve bater com (${bH.toFixed(1)}px) em ±5%`);
    assert.ok(Math.abs(a.left - b.left) <= bW * 0.05, `${label}: left (${a.left.toFixed(1)}px) deve bater com (${b.left.toFixed(1)}px) em ±5% da largura`);
    assert.ok(Math.abs(a.top - b.top) <= bH * 0.05, `${label}: top (${a.top.toFixed(1)}px) deve bater com (${b.top.toFixed(1)}px) em ±5% da altura`);
  };

  type Mat = [number, number, number, number, number, number];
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
  type DrawnText = { text: string; fillStyle: string; bbox: { left: number; top: number; right: number; bottom: number } };
  const drawn: DrawnText[] = [];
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
      fillText(text: string, x: number, y: number) {
        const m = /(\d+(?:\.\d+)?)px/.exec(ctx.font || '');
        const fontSize = m ? Number(m[1]) : 50;
        const w = estimateZulliaWidth(text, fontSize);
        const x0 = ctx.textAlign === 'center' ? x - w / 2 : ctx.textAlign === 'right' || ctx.textAlign === 'end' ? x - w : x;
        const x1 = x0 + w;
        const y0 = ctx.textBaseline === 'alphabetic' ? y - fontSize * 1.05 : ctx.textBaseline === 'middle' ? y - fontSize * 0.7 : y;
        const y1 = ctx.textBaseline === 'alphabetic' ? y + fontSize * 0.35 : ctx.textBaseline === 'middle' ? y + fontSize * 0.7 : y + fontSize * 1.4;
        const corners = [applyMat(ctm, x0, y0), applyMat(ctm, x1, y0), applyMat(ctm, x0, y1), applyMat(ctm, x1, y1)];
        const xs = corners.map(p => p[0]);
        const ys = corners.map(p => p[1]);
        drawn.push({
          text,
          fillStyle: ctx.fillStyle,
          bbox: { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) },
        });
      },
      strokeText() {},
      fillRect() {}, strokeRect() {}, clearRect() {}, drawImage() {}, putImageData() {},
      getImageData: (_x: number, _y: number, cw: number, ch: number) => makeImageData(cw, ch),
      createImageData: (cw: number, ch: number) => makeImageData(cw, ch),
      beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, bezierCurveTo() {},
      arc() {}, rect() {}, fill() {}, stroke() {}, clip() {}, setLineDash() {},
    };
    return ctx;
  })();
  const recordingCanvas: any = {
    width: 886,
    height: 1240,
    classList: { add() {} },
    getContext: () => recordingCtx,
    toDataURL: () => pixel,
  };

  // Mesmo PSD do teste 15, SEM a camada "Rectangle 1".
  const storePsd: any = {
    width: 886,
    height: 1240,
    channels: 3,
    bitsPerChannel: 8,
    colorMode: 3,
    children: [
      { name: '4', left: 0, top: 509, right: 696, bottom: 759, canvas: zulliaCanvas(696, 250), text: { text: '4', transform: [7.35, 0.04, 2.53, 8.65, 346.25, 994.98], style: { font: { name: 'Zullia' }, fontSize: 50, fillColor: storeCmykRed } } },
      { name: '89', left: 159, top: 511, right: 886, bottom: 971, canvas: zulliaCanvas(727, 460), text: { text: '99', transform: [4.86, -0.04, 1.05, 4.42, 598.9, 829.82], style: { font: { name: 'Zullia' }, fontSize: 50, fillColor: storeCmykRed } } },
    ],
  };

  const artwork: ImportedArtwork = {
    kind: 'imported-psd',
    compatibility: 'ready',
    source: { fileName: 'sem-obstaculo-lote-teste.psd', sha256: 'd'.repeat(64), sourcePath: null },
    canvas: { width: 886, height: 1240, resolutionPpi: 300, fit: 'contain' },
    staticBackground: pixel,
    originalPreview: pixel,
    priceParts: [
      { role: 'whole', layerId: '0', bounds: { left: 0, top: 509, right: 696, bottom: 759 }, fontSize: 50, fontFamily: 'Zullia', originalText: '4', color: PRICE_COLOR, transform: [7.35, 0.04, 2.53, 8.65, 346.25, 994.98] },
      { role: 'fraction', layerId: '1', bounds: { left: 159, top: 511, right: 886, bottom: 971 }, fontSize: 50, fontFamily: 'Zullia', originalText: '99', color: PRICE_COLOR, transform: [4.86, -0.04, 1.05, 4.42, 598.9, 829.82] },
    ],
    templateParts: [],
    boxParts: [],
    layers: storePsd.children.map((l: any, i: number) => ({
      id: String(i),
      name: l.name,
      type: 'text' as const,
      visible: true,
      depth: 0,
      bounds: { left: l.left, top: l.top, right: l.right, bottom: l.bottom },
      text: l.text?.text ?? '',
      font: l.text?.style?.font?.name ?? 'ArialMT',
    })),
    warnings: [],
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

  try {
    await drawImported(recordingCanvas, artwork, '2,79', 886, 1240, undefined, undefined);
    const previewBox = (text: string) => {
      const found = drawn.filter(d => d.text === text && d.fillStyle === PRICE_COLOR);
      assert.ok(found.length > 0, `Prévia deve desenhar "${text}" (desenhados: ${drawn.map(d => d.text).join(', ')})`);
      return found[0].bbox;
    };

    const raw = writePsd(storePsd) as any;
    const rawBytes: Uint8Array = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
    let writtenBytes: Uint8Array | null = null;
    const mockIo = {
      readSourcePsd: async () =>
        rawBytes.buffer.slice(rawBytes.byteOffset, rawBytes.byteOffset + rawBytes.byteLength),
      writeOutputPsd: async (_outPath: string, _srcPath: string, bytes: Uint8Array) => {
        writtenBytes = bytes;
        return { fileSize: bytes.byteLength };
      },
    };
    const result = await executeScantechDirectExportJob(
      {
        itemId: 'item-lote-sem-obstaculo',
        f7: '99998',
        description: 'PRODUTO SEM OBSTACULO 269ML',
        sourcePsdPath: 'C:/fake/sem-obstaculo.psd',
        outputPsdPath: 'C:/fake/sem-obstaculo-lote.psd',
        wholeLayerId: '0',
        fractionLayerId: '1',
        wholeValue: '2',
        fractionValue: '79',
      } as any,
      mockIo as any
    );
    assert.equal(result.ok, true, `Exportação em lote deve suceder: ${result.error}`);
    assert.ok(writtenBytes, 'Lote deve gravar os bytes do PSD exportado');
    const reloaded = readPsd(Buffer.from(writtenBytes!), { useImageData: true });

    const exportedBoxFrom = (anyPsd: any, index: number) => {
      const layer = anyPsd.children![index];
      const t = layer.text!.transform!;
      const fs = layer.text!.style?.fontSize ?? 50;
      const w = estimateZulliaWidth(layer.text!.text, fs);
      const corners: Array<[number, number]> = [
        applyMat(t as Mat, -w / 2, -fs * 1.05),
        applyMat(t as Mat, w / 2, -fs * 1.05),
        applyMat(t as Mat, -w / 2, fs * 0.35),
        applyMat(t as Mat, w / 2, fs * 0.35),
      ];
      const xs = corners.map(p => p[0]);
      const ys = corners.map(p => p[1]);
      return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
    };
    const exportedBox = (index: number) => exportedBoxFrom(reloaded, index);

    const cases: Array<{ text: string; layerIndex: number }> = [
      { text: '2', layerIndex: 0 },
      { text: '79', layerIndex: 1 },
    ];
    for (const { text, layerIndex } of cases) {
      assertBoxClose(`[lote sem obstáculo] prévia x lote "${text}"`, previewBox(text), exportedBox(layerIndex));
    }
    // Sem obstáculo, o inteiro exportado mantém a altura integral (~375px):
    // a trava nova não pode encolher o que a prévia não encolhe.
    const exportedWholeH = exportedBox(0).bottom - exportedBox(0).top;
    assert.ok(
      exportedWholeH > 340,
      `Sem obstáculo, o inteiro do lote deve sair integral (altura ${exportedWholeH.toFixed(1)}px > 340px)`
    );

    // 999,99 SEM obstáculo: só o fit de largura dispara (sem trava). Com a
    // unificação do motor, largura, altura e posição batem nos três
    // caminhos também neste caso — o fit isolado já era igual, e a âncora
    // do lote (texto original) agora é a mesma das demais.
    drawn.length = 0;
    await drawImported(recordingCanvas, artwork, '999,99', 886, 1240, undefined, undefined);
    let written999: Uint8Array | null = null;
    const mockIo999 = {
      readSourcePsd: async () =>
        rawBytes.buffer.slice(rawBytes.byteOffset, rawBytes.byteOffset + rawBytes.byteLength),
      writeOutputPsd: async (_outPath: string, _srcPath: string, bytes: Uint8Array) => {
        written999 = bytes;
        return { fileSize: bytes.byteLength };
      },
    };
    const result999 = await executeScantechDirectExportJob(
      {
        itemId: 'item-lote-sem-obstaculo-999',
        f7: '99997',
        description: 'PRODUTO SEM OBSTACULO 999',
        sourcePsdPath: 'C:/fake/sem-obstaculo.psd',
        outputPsdPath: 'C:/fake/sem-obstaculo-lote-999.psd',
        wholeLayerId: '0',
        fractionLayerId: '1',
        wholeValue: '999',
        fractionValue: '99',
      } as any,
      mockIo999 as any
    );
    assert.equal(result999.ok, true, `Exportação em lote 999,99 sem obstáculo deve suceder: ${result999.error}`);
    assert.ok(written999, 'Lote 999,99 deve gravar os bytes do PSD exportado');
    const reloaded999 = readPsd(Buffer.from(written999!), { useImageData: true });
    const resInd999 = await exportDerivedPsdDirect({
      sourcePsdBuffer: rawBytes.buffer.slice(rawBytes.byteOffset, rawBytes.byteOffset + rawBytes.byteLength),
      outputPsdPath: 'C:/fake/sem-obstaculo-individual-999.psd',
      allowSamePath: true,
      whole: '999',
      fraction: '99',
      roles: { wholeLayerId: '0', fractionLayerId: '1' },
    } as any);
    assert.equal(resInd999.ok, true, `Exportação individual 999,99 sem obstáculo deve suceder: ${resInd999.ok ? '' : resInd999.error}`);
    const reloadedInd999 = readPsd(Buffer.from(resInd999.bytes!), { useImageData: true });
    for (const layerIndex of [0, 1]) {
      const text = layerIndex === 0 ? '999' : '99';
      assertBoxClose(
        `[sem obstáculo 999,99] prévia x lote "${text}"`,
        previewBox(text),
        exportedBoxFrom(reloaded999, layerIndex)
      );
      assertBoxClose(
        `[sem obstáculo 999,99] prévia x individual "${text}"`,
        previewBox(text),
        exportedBoxFrom(reloadedInd999, layerIndex)
      );
    }
  } finally {
    if (documentDescriptor) Object.defineProperty(globalThis, 'document', documentDescriptor);
    else Reflect.deleteProperty(globalThis, 'document');
    if (imageDescriptor) Object.defineProperty(globalThis, 'Image', imageDescriptor);
    else Reflect.deleteProperty(globalThis, 'Image');
    initializeCanvas(plainCanvas as any, makeImageData as any);
  }
});

test('17. Grupo oculto: camada-obstáculo dentro de grupo invisível NÃO encolhe o preço em nenhum caminho; dentro de grupo visível, encolhe nos três', async () => {
  // Visibilidade EFETIVA (2026-12-08): o importador da prévia propaga o
  // estado dos grupos (visible = parentVisible && !layer.hidden), então
  // uma barrinha dentro de um grupo oculto nunca é obstáculo na prévia.
  // Os coletores das exportações usavam só `!child.hidden` da própria
  // camada — a mesma barrinha invisível encolhia o PSD exportado sem
  // encolher no editor. A coleta agora é ÚNICA (collectObstacleScanLayers)
  // e propaga a visibilidade dos ancestrais, igual à prévia.
  const { writePsd, readPsd, initializeCanvas } = await import('ag-psd');
  const { drawImported } = await import('../src/components/editor/importedRenderer');
  const { executeScantechDirectExportJob, exportDerivedPsdDirect } = await import('../src/features/scantech/directExport');
  const { estimateZulliaWidth } = await import('../src/features/scantech/priceLayout');

  const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const storeCmykRed = { c: 34, m: 216, y: 252, k: 8 };
  const PRICE_COLOR = '#e97858';

  const makeImageData = (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h });
  const zulliaCanvas = (w = 10, h = 10): any => ({
    width: w,
    height: h,
    getContext: () => {
      const ctx: any = {
        font: '400 50px "Zullia", sans-serif',
        clearRect() {}, save() {}, restore() {}, drawImage() {}, putImageData() {}, fillRect() {}, fillText() {}, strokeText() {},
        transform() {}, scale() {}, translate() {},
        measureText: (txt: string) => {
          const m = /(\d+(?:\.\d+)?)px/.exec(ctx.font || '');
          return { width: estimateZulliaWidth(txt, m ? Number(m[1]) : 50) };
        },
        getImageData: (_x: number, _y: number, cw: number, ch: number) => makeImageData(cw, ch),
        createImageData: (cw: number, ch: number) => makeImageData(cw, ch),
      };
      return ctx;
    },
    toDataURL: () => pixel,
  });
  initializeCanvas(zulliaCanvas as any, makeImageData as any);

  const plainCanvas = (w = 100, h = 100): any => ({
    width: w,
    height: h,
    getContext: () => ({
      clearRect() {}, save() {}, restore() {}, drawImage() {}, putImageData() {}, fillRect() {}, fillText() {}, strokeText() {},
      transform() {}, scale() {}, translate() {},
      measureText: (txt: string) => ({ width: txt.length * 20 }),
      getImageData: (_x: number, _y: number, cw: number, ch: number) => makeImageData(cw, ch),
    }),
    toDataURL: () => pixel,
  });

  type Mat = [number, number, number, number, number, number];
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
  type DrawnText = { text: string; fillStyle: string; bbox: { left: number; top: number; right: number; bottom: number } };
  const drawn: DrawnText[] = [];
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
      fillText(text: string, x: number, y: number) {
        const m = /(\d+(?:\.\d+)?)px/.exec(ctx.font || '');
        const fontSize = m ? Number(m[1]) : 50;
        const w = estimateZulliaWidth(text, fontSize);
        const x0 = ctx.textAlign === 'center' ? x - w / 2 : ctx.textAlign === 'right' || ctx.textAlign === 'end' ? x - w : x;
        const x1 = x0 + w;
        const y0 = ctx.textBaseline === 'alphabetic' ? y - fontSize * 1.05 : ctx.textBaseline === 'middle' ? y - fontSize * 0.7 : y;
        const y1 = ctx.textBaseline === 'alphabetic' ? y + fontSize * 0.35 : ctx.textBaseline === 'middle' ? y + fontSize * 0.7 : y + fontSize * 1.4;
        const corners = [applyMat(ctm, x0, y0), applyMat(ctm, x1, y0), applyMat(ctm, x0, y1), applyMat(ctm, x1, y1)];
        const xs = corners.map(p => p[0]);
        const ys = corners.map(p => p[1]);
        drawn.push({
          text,
          fillStyle: ctx.fillStyle,
          bbox: { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) },
        });
      },
      strokeText() {},
      fillRect() {}, strokeRect() {}, clearRect() {}, drawImage() {}, putImageData() {},
      getImageData: (_x: number, _y: number, cw: number, ch: number) => makeImageData(cw, ch),
      createImageData: (cw: number, ch: number) => makeImageData(cw, ch),
      beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, bezierCurveTo() {},
      arc() {}, rect() {}, fill() {}, stroke() {}, clip() {}, setLineDash() {},
    };
    return ctx;
  })();
  const recordingCanvas: any = {
    width: 886,
    height: 1240,
    classList: { add() {} },
    getContext: () => recordingCtx,
    toDataURL: () => pixel,
  };

  const assertBoxClose = (
    label: string,
    a: { left: number; top: number; right: number; bottom: number },
    b: { left: number; top: number; right: number; bottom: number }
  ) => {
    const aW = a.right - a.left;
    const bW = b.right - b.left;
    const aH = a.bottom - a.top;
    const bH = b.bottom - b.top;
    assert.ok(Math.abs(aW - bW) / bW <= 0.05, `${label}: largura (${aW.toFixed(1)}px) deve bater com (${bW.toFixed(1)}px) em ±5%`);
    assert.ok(Math.abs(aH - bH) / bH <= 0.05, `${label}: altura (${aH.toFixed(1)}px) deve bater com (${bH.toFixed(1)}px) em ±5%`);
    assert.ok(Math.abs(a.left - b.left) <= bW * 0.05, `${label}: left (${a.left.toFixed(1)}px) deve bater com (${b.left.toFixed(1)}px) em ±5% da largura`);
    assert.ok(Math.abs(a.top - b.top) <= bH * 0.05, `${label}: top (${a.top.toFixed(1)}px) deve bater com (${b.top.toFixed(1)}px) em ±5% da altura`);
  };

  // Mesmo PSD dos testes 15/16, mas a barrinha "Rectangle 1" mora dentro
  // de um grupo (oculto ou visível, conforme o cenário).
  const makeStorePsd = (groupHidden: boolean): any => ({
    width: 886,
    height: 1240,
    channels: 3,
    bitsPerChannel: 8,
    colorMode: 3,
    children: [
      { name: '4', left: 0, top: 509, right: 696, bottom: 759, canvas: zulliaCanvas(696, 250), text: { text: '4', transform: [7.35, 0.04, 2.53, 8.65, 346.25, 994.98], style: { font: { name: 'Zullia' }, fontSize: 50, fillColor: storeCmykRed } } },
      { name: '89', left: 159, top: 511, right: 886, bottom: 971, canvas: zulliaCanvas(727, 460), text: { text: '99', transform: [4.86, -0.04, 1.05, 4.42, 598.9, 829.82], style: { font: { name: 'Zullia' }, fontSize: 50, fillColor: storeCmykRed } } },
      {
        name: 'Grupo da barrinha',
        left: 100, top: 470, right: 800, bottom: 545,
        hidden: groupHidden,
        children: [
          { name: 'Rectangle 1', left: 100, top: 470, right: 800, bottom: 545, canvas: zulliaCanvas(700, 75) },
        ],
      },
    ],
  });

  // Lista plana como o importador da prévia a produz: grupo e filha entram
  // com a visibilidade EFETIVA (grupo oculto => filha invisível também).
  const makeArtwork = (groupHidden: boolean): ImportedArtwork => ({
    kind: 'imported-psd',
    compatibility: 'ready',
    source: { fileName: 'grupo-teste.psd', sha256: 'e'.repeat(64), sourcePath: null },
    canvas: { width: 886, height: 1240, resolutionPpi: 300, fit: 'contain' },
    staticBackground: pixel,
    originalPreview: pixel,
    priceParts: [
      { role: 'whole', layerId: '0', bounds: { left: 0, top: 509, right: 696, bottom: 759 }, fontSize: 50, fontFamily: 'Zullia', originalText: '4', color: PRICE_COLOR, transform: [7.35, 0.04, 2.53, 8.65, 346.25, 994.98] },
      { role: 'fraction', layerId: '1', bounds: { left: 159, top: 511, right: 886, bottom: 971 }, fontSize: 50, fontFamily: 'Zullia', originalText: '99', color: PRICE_COLOR, transform: [4.86, -0.04, 1.05, 4.42, 598.9, 829.82] },
    ],
    templateParts: [],
    boxParts: [],
    layers: [
      { id: '0', name: '4', type: 'text' as const, visible: true, depth: 0, bounds: { left: 0, top: 509, right: 696, bottom: 759 }, text: '4', font: 'Zullia' },
      { id: '1', name: '89', type: 'text' as const, visible: true, depth: 0, bounds: { left: 159, top: 511, right: 886, bottom: 971 }, text: '99', font: 'Zullia' },
      { id: '2', name: 'Grupo da barrinha', type: 'text' as const, visible: !groupHidden, depth: 0, bounds: { left: 100, top: 470, right: 800, bottom: 545 }, text: '', font: 'ArialMT' },
      { id: '2.0', name: 'Rectangle 1', type: 'text' as const, visible: !groupHidden, depth: 1, bounds: { left: 100, top: 470, right: 800, bottom: 545 }, text: '', font: 'ArialMT' },
    ],
    warnings: [],
  });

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

  const exportedBoxFrom = (anyPsd: any, index: number) => {
    const layer = anyPsd.children![index];
    const t = layer.text!.transform!;
    const fs = layer.text!.style?.fontSize ?? 50;
    const w = estimateZulliaWidth(layer.text!.text, fs);
    const corners: Array<[number, number]> = [
      applyMat(t as Mat, -w / 2, -fs * 1.05),
      applyMat(t as Mat, w / 2, -fs * 1.05),
      applyMat(t as Mat, -w / 2, fs * 0.35),
      applyMat(t as Mat, w / 2, fs * 0.35),
    ];
    const xs = corners.map(p => p[0]);
    const ys = corners.map(p => p[1]);
    return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
  };

  const runScenario = async (groupHidden: boolean) => {
    const label = groupHidden ? 'grupo oculto' : 'grupo visível';
    const storePsd = makeStorePsd(groupHidden);
    drawn.length = 0;
    await drawImported(recordingCanvas, makeArtwork(groupHidden), '2,79', 886, 1240, undefined, undefined);
    const previewBox = (text: string) => {
      const found = drawn.filter(d => d.text === text && d.fillStyle === PRICE_COLOR);
      assert.ok(found.length > 0, `[${label}] Prévia deve desenhar "${text}"`);
      return found[0].bbox;
    };

    const raw = writePsd(storePsd) as any;
    const rawBytes: Uint8Array = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
    let writtenBytes: Uint8Array | null = null;
    const mockIo = {
      readSourcePsd: async () =>
        rawBytes.buffer.slice(rawBytes.byteOffset, rawBytes.byteOffset + rawBytes.byteLength),
      writeOutputPsd: async (_outPath: string, _srcPath: string, bytes: Uint8Array) => {
        writtenBytes = bytes;
        return { fileSize: bytes.byteLength };
      },
    };
    const result = await executeScantechDirectExportJob(
      {
        itemId: `item-grupo-${groupHidden ? 'oculto' : 'visivel'}`,
        f7: '99996',
        description: 'CERVEJA TESTE GRUPO 269ML',
        sourcePsdPath: 'C:/fake/grupo.psd',
        outputPsdPath: 'C:/fake/grupo-lote.psd',
        wholeLayerId: '0',
        fractionLayerId: '1',
        wholeValue: '2',
        fractionValue: '79',
      } as any,
      mockIo as any
    );
    assert.equal(result.ok, true, `[${label}] Exportação em lote deve suceder: ${result.error}`);
    assert.ok(writtenBytes, `[${label}] Lote deve gravar os bytes do PSD exportado`);
    const reloadedBatch = readPsd(Buffer.from(writtenBytes!), { useImageData: true });

    const resInd = await exportDerivedPsdDirect({
      sourcePsdBuffer: rawBytes.buffer.slice(rawBytes.byteOffset, rawBytes.byteOffset + rawBytes.byteLength),
      outputPsdPath: 'C:/fake/grupo-individual.psd',
      allowSamePath: true,
      whole: '2',
      fraction: '79',
      roles: { wholeLayerId: '0', fractionLayerId: '1' },
    } as any);
    assert.equal(resInd.ok, true, `[${label}] Exportação individual deve suceder: ${resInd.ok ? '' : resInd.error}`);
    const reloadedInd = readPsd(Buffer.from(resInd.bytes!), { useImageData: true });

    // Guarda do cenário (altura do inteiro na prévia): com grupo oculto a
    // trava NÃO pode disparar (inteiro integral, ~606px); com grupo
    // visível ela TEM que disparar (× 0,792, ~480px). A comparação fina
    // entre os cenários é feita no corpo do teste, com os retornos.
    const previewWholeH = previewBox('2').bottom - previewBox('2').top;
    if (groupHidden) {
      assert.ok(previewWholeH > 550, `[${label}] prévia não deve encolher o inteiro (altura ${previewWholeH.toFixed(1)}px > 550px)`);
    } else {
      assert.ok(previewWholeH < 520, `[${label}] prévia deve encolher o inteiro (altura ${previewWholeH.toFixed(1)}px < 520px)`);
    }
    for (const layerIndex of [0, 1]) {
      const text = layerIndex === 0 ? '2' : '79';
      assertBoxClose(`[${label}] prévia x lote "${text}"`, previewBox(text), exportedBoxFrom(reloadedBatch, layerIndex));
      assertBoxClose(`[${label}] prévia x individual "${text}"`, previewBox(text), exportedBoxFrom(reloadedInd, layerIndex));
    }
    return previewWholeH;
  };

  try {
    const hiddenH = await runScenario(true);
    const visibleH = await runScenario(false);
    assert.ok(
      visibleH < hiddenH * 0.9,
      `A barrinha em grupo visível deve encolher o inteiro da prévia (altura ${visibleH.toFixed(1)}px < 90% da altura com grupo oculto ${hiddenH.toFixed(1)}px)`
    );
  } finally {
    if (documentDescriptor) Object.defineProperty(globalThis, 'document', documentDescriptor);
    else Reflect.deleteProperty(globalThis, 'document');
    if (imageDescriptor) Object.defineProperty(globalThis, 'Image', imageDescriptor);
    else Reflect.deleteProperty(globalThis, 'Image');
    initializeCanvas(plainCanvas as any, makeImageData as any);
  }
});
