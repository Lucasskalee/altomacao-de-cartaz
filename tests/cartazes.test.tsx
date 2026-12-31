import { test } from 'node:test';
import './dbf.test';
import './updates.test';
import './offers.test';
import './scantech.test';
import './conductor.test';
import './formatos.test';
import './history.test';
import './filtros.test';
import './textAdjustment.test';
import './visualFidelity.test';
import './validityFooter.test';
import './psdColorDepth.test';
import './boxPrice.test';
import './saveFlow.test';
import './saveCompanionSync.test';
import './saveCompanionBirth.test';
import './libraryEntryState.test';
import './artResponsibilities.test';
import './includeArt.test';
import './nativeArt.test';
import './incluirArteFlow.test';
import './strokeOverride.test';
import './inclusionFlow.test';
import './priceExpansion.test';
import './formatConversion.test';
import './expositorDriver.test';
import './montagem.test';
import './saveConversion.test';
import './sourceRelink.test';
import './scantechDataPolicy.test';
import './compositionCore.test';
import './scantechStandard.test';
import './scantechModelo.test';
import './scantechCaixa.test';
import assert from 'node:assert/strict';
import { createDocument, duplicate, serialize, deserialize } from '../src/features/cartazes/serialization';
import { priceToCents, fileName, MAX_DOCUMENT_CHARS } from '../src/features/cartazes/validation';
import { renderToStaticMarkup } from 'react-dom/server';
import { PosterView } from '../src/components/editor/PosterView';
import { digitsOnly, getF7, indexCartazes, findCartazesByF7, matchesCartazSearch, withoutF7 } from '../src/features/cartazes/f7';
import { posterFromDocument } from '../src/features/cartazes/presentation';
import { exportPng, computePngDimensionsPx } from '../src/components/editor/exportPng';
import { applyProductFieldChange } from '../src/hooks/useCartaz';
import { F7Field } from '../src/components/editor/F7Field';
import { Library } from '../src/components/library/Library';
import type { Entry } from '../src/features/cartazes/types';
import * as storage from '../src/features/cartazes/storage';
import { drawImported, importedPriceWarning } from '../src/components/editor/importedRenderer';
import { analyzePsd, buildArtwork, extractMetadata, extractPriceFromRoles, type PsdAnalysis } from '../src/features/psd/importer';
import { prepareLinkedArtwork, prepareLinkedArtworkAutomatically, suggestLinkedArtworkMapping } from '../src/features/psd/editLinkedArtwork';
import { initializeCanvas } from 'ag-psd';
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import type { ImportedArtwork } from '../src/features/cartazes/types';

const pixel='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

test('PSD legado: sugere textos reais e preserva os mapeamentos já editados', () => {
  const document = createDocument();
  document.product.name = 'DESCRICAO COMPLETA DO PRODUTO';
  document.layout = { template: 'imported-psd', paper: 'A5', orientation: 'portrait', artwork: importedArtwork() };
  const analysis: PsdAnalysis = {
    fileName: 'repolho.psd', hash: 'a'.repeat(64), width: 886, height: 1240, resolutionPpi: 150,
    originalPreview: pixel,
    layers: [
      { id: '1', name: 'MARCA', type: 'text', visible: true, depth: 0, text: 'MARCA ORIGINAL', font: 'Brush Hand New', bounds: { left: 100, top: 300, right: 600, bottom: 400 } },
      { id: '6', name: '2', type: 'text', visible: true, depth: 0, text: '2', font: 'Zullia', bounds: { left: 121, top: 606, right: 422, bottom: 1036 } },
    ],
    suggested: {}, metadata: { name: '', complement: '', unit: '', price: '', validityText: '' },
    warnings: [], psd: { width: 886, height: 1240 }, runtime: new Map(),
  };
  const suggested = suggestLinkedArtworkMapping(document, analysis);
  assert.equal(suggested.roles.title, '1');
  assert.equal(suggested.texts.title, 'MARCA ORIGINAL');
  assert.notEqual(suggested.texts.title, document.product.name);
  if (document.layout.template !== 'imported-psd') throw new Error('PSD esperado.');
  document.layout.artwork.templateParts = [{ role: 'title', layerId: '1', bounds: analysis.layers[0].bounds, color: '#000000' }];
  document.product.name = 'MARCA EDITADA';
  assert.equal(suggestLinkedArtworkMapping(document, analysis).texts.title, 'MARCA EDITADA');
  assert.throws(() => suggestLinkedArtworkMapping(document, { ...analysis, hash: 'b'.repeat(64) }), /não corresponde/);
  document.layout.artwork.templateParts = [];
  assert.throws(() => prepareLinkedArtworkAutomatically(document, { ...analysis, layers: [] }), /camada de nome ou marca/);
});

test('PSD vinculado: prepara camada de sabor sem alterar o arquivo, F7 ou preço', {
  skip: !process.env.SKALEE_TEST_PSD,
}, async () => {
  const drawn: unknown[] = [];
  const printedText: string[] = [];
  const fakeCanvas = (w = 1179, h = 1770): any => ({
    width: w, height: h,
    getContext: () => ({
      clearRect() {}, fillRect() {}, save() {}, restore() {}, putImageData() {},
      translate() {}, scale() {}, transform() {}, strokeText() {},
      fillText(text: string) { printedText.push(text); },
      measureText(text: string) { return { width: text.length * 25 }; },
      drawImage(source: unknown) { drawn.push(source); },
      getImageData: (_x: number, _y: number, cw: number, ch: number) => ({
        data: new Uint8ClampedArray(cw * ch * 4), width: cw, height: ch,
      }),
    }),
    toDataURL: () => pixel,
  });
  initializeCanvas(fakeCanvas, (w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h } as any));
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const imageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'Image');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => fakeCanvas() } });
  Object.defineProperty(globalThis, 'Image', {
    configurable: true,
    value: class {
      onload?: () => void;
      set src(_value: string) { queueMicrotask(() => this.onload?.()); }
    },
  });
  try {
    const raw = readFileSync(process.env.SKALEE_TEST_PSD!);
    const hash = createHash('sha256').update(raw).digest('hex');
    const analysis = await analyzePsd(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength), 'farofa.psd');
    const document = createDocument();
    document.product = { name: 'FAROFA DONANA 400G CALABRESA', complement: '', unit: 'UN', productCode: '21707', priceCents: 699 };
    document.layout = { template: 'imported-psd', paper: 'A5', orientation: 'portrait', artwork: buildArtwork(analysis, analysis.suggested) };
    const texts = { category: '', title: '', complement: 'CALABRESA', packaging: '' };
    drawn.length = 0;
    const updated = prepareLinkedArtwork(document, analysis, { complement: '4' }, texts);
    assert.equal(updated.product.complement, 'CALABRESA');
    assert.equal(updated.product.productCode, '21707');
    assert.equal(updated.product.priceCents, 699);
    assert.equal(document.product.complement, '');
    assert.equal(updated.layout.template, 'imported-psd');
    if (updated.layout.template !== 'imported-psd') throw new Error('Arte PSD esperada.');
    assert.equal(updated.layout.artwork.templateParts?.[0].originalText, 'BACON');
    assert.equal(drawn.includes(analysis.runtime.get('4')?.canvas), false);
    assert.equal(drawn.includes(analysis.runtime.get('10')?.canvas), true);
    await drawImported(fakeCanvas(), updated.layout.artwork, '6,99', 1179, 1770, undefined, { complement: updated.product.complement });
    assert.ok(printedText.includes('CALABRESA'));
    assert.ok(!printedText.includes('BACON'));
    assert.throws(() => prepareLinkedArtwork(document, { ...analysis, hash: '0'.repeat(64) }, { complement: '4' }, texts), /não é o arquivo/);
    assert.throws(() => prepareLinkedArtwork(document, analysis, { title: '4', complement: '4' }, texts), /camada diferente/);
    assert.equal(createHash('sha256').update(readFileSync(process.env.SKALEE_TEST_PSD!)).digest('hex'), hash);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'document', descriptor);
    else Reflect.deleteProperty(globalThis, 'document');
    if (imageDescriptor) Object.defineProperty(globalThis, 'Image', imageDescriptor);
    else Reflect.deleteProperty(globalThis, 'Image');
  }
});
function importedArtwork():ImportedArtwork{return {kind:'imported-psd',compatibility:'ready',source:{fileName:'repolho verde kg.psd',sha256:'a'.repeat(64)},canvas:{width:886,height:1240,resolutionPpi:150,fit:'contain'},staticBackground:pixel,originalPreview:pixel,priceParts:[{role:'whole',layerId:'6',bounds:{left:121,top:606,right:422,bottom:1036},fontFamily:'Zullia',color:'#c74624'},{role:'fraction',layerId:'15',bounds:{left:422,top:602,right:719,bottom:847},fontFamily:'Zullia',color:'#c74624'},{role:'decimal',layerId:'14',bounds:{left:432,top:897,right:492,bottom:963},fontFamily:'Zullia',color:'#c74624'},{role:'fractionRule',layerId:'22',bounds:{left:437,top:865,right:696,bottom:883},color:'#c74624'}],layers:[{id:'6',name:'2',type:'text',visible:true,depth:0,text:'2',font:'Zullia',bounds:{left:121,top:606,right:422,bottom:1036}}],warnings:[]};}
import { mockIPC, clearMocks } from '@tauri-apps/api/mocks';
test('Repolho Verde: serializar, reabrir, editar preço e manter identidade', () => {
  const initial = createDocument();
  const reopened = deserialize(serialize(initial));
  assert.equal(reopened.product.priceCents,289);
  reopened.product.priceCents = priceToCents('3,49');
  const updated = deserialize(serialize(reopened));
  assert.equal(updated.product.priceCents,349);
  assert.equal(updated.id, initial.id);
  assert.equal(updated.metadata.createdAt, initial.metadata.createdAt);
});
test('duplicar mantém original intacto e cria outra identidade', () => {
  const initial = createDocument(); const copy = duplicate(initial);
  copy.product.priceCents = 349;
  assert.notEqual(copy.id,initial.id); assert.equal(initial.product.priceCents,289);
});
test('cartaz PSD é autocontido, preserva F7/zeros e duplica com outro UUID',()=>{
  const d=createDocument();d.product.productCode='001245';d.product.priceCents=299;d.layout={template:'imported-psd',paper:'A5',orientation:'portrait',artwork:importedArtwork()};
  const reopened=deserialize(serialize(d));assert.equal(reopened.layout.template,'imported-psd');assert.equal(reopened.product.productCode,'001245');
  assert.equal((reopened.layout as any).artwork.source.fileName,'repolho verde kg.psd');assert.ok(serialize(reopened).includes(pixel));
  const copy=duplicate(reopened);assert.notEqual(copy.id,reopened.id);assert.deepEqual(copy.layout,reopened.layout);
});
test('compositor PSD recebe somente preço e não projeta F7 na saída',()=>{
  const d=createDocument();d.product.productCode='001245';d.product.priceCents=349;d.layout={template:'imported-psd',paper:'A5',orientation:'portrait',artwork:importedArtwork()};
  const poster=posterFromDocument(d);assert.equal(poster.price,'3,49');assert.equal(poster.artwork?.source.fileName,'repolho verde kg.psd');assert.ok(!JSON.stringify(poster).includes('001245'));
  assert.equal(importedPriceWarning(importedArtwork(),'2,99'),'');
  assert.equal(importedPriceWarning(importedArtwork(),'3,49'),'');
  assert.equal(importedPriceWarning(importedArtwork(),'12,99'),'');
  assert.ok(importedPriceWarning(importedArtwork(),'129,90'));
  assert.ok(importedPriceWarning(importedArtwork(),'123456,78'));
  const html=renderToStaticMarkup(<PosterView poster={poster}/>);assert.ok(html.includes('canvas'));assert.ok(!html.includes('001245'));
});
test('extração de metadados PSD não inventa preço fictício quando não reconhecido',()=>{
  const layers=importedArtwork().layers;
  assert.equal(extractPriceFromRoles(layers,{whole:'6'}),'');
  const unknown=extractMetadata([{id:'1',name:'Camada',type:'raster',visible:true,depth:0,bounds:{left:0,top:0,right:10,bottom:10}}],{});
  assert.deepEqual(unknown,{name:'',complement:'',unit:'',price:'',validityText:''});
});
test('repolho verde kg.psd real: análise de 26 camadas, extração 2,99, alteração 3,49, F7 e integridade', {skip:!existsSync('repolho verde kg.psd')}, async () => {
  const fakeCanvas = (w = 886, h = 1240): any => ({
    width: w, height: h,
    getContext: () => ({ clearRect(){}, save(){}, restore(){}, drawImage(){}, putImageData(){}, getImageData: (_x:number,_y:number,cw:number,ch:number) => ({data:new Uint8ClampedArray(cw*ch*4),width:cw,height:ch}) }),
    toDataURL: () => pixel,
  });
  initializeCanvas(fakeCanvas, (w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h } as any));
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => fakeCanvas() } });
  try {
    const raw = readFileSync('repolho verde kg.psd');
    const hashBefore = createHash('sha256').update(raw).digest('hex');
    const buffer = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
    const analysis = await analyzePsd(buffer, 'repolho verde kg.psd');
    assert.equal(analysis.hash, hashBefore);
    assert.equal(analysis.width, 886); assert.equal(analysis.height, 1240);
    assert.equal(analysis.layers.length, 26);
    assert.deepEqual(analysis.suggested, { whole: '7', fraction: '15', decimal: '14', fractionRule: '22', validity: undefined });
    assert.deepEqual(analysis.metadata, { name: 'REPOLHO', complement: 'VERDE', unit: 'KG', price: '2,99', validityText: '' });
    const artwork = buildArtwork(analysis, analysis.suggested);
    assert.equal(artwork.compatibility, 'ready');
    const doc = createDocument();
    doc.product = { ...doc.product, name: analysis.metadata.name, complement: analysis.metadata.complement, unit: analysis.metadata.unit, productCode: '001245', priceCents: priceToCents('3,49') };
    doc.layout = { template: 'imported-psd', paper: 'A5', orientation: 'portrait', artwork };
    const reopened = deserialize(serialize(doc));
    assert.equal(reopened.product.priceCents, 349);
    assert.equal(reopened.product.productCode, '001245');
    assert.equal(reopened.layout.template, 'imported-psd');
    assert.equal(createHash('sha256').update(readFileSync('repolho verde kg.psd')).digest('hex'), hashBefore);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'document', descriptor); else Reflect.deleteProperty(globalThis, 'document');
  }
});
test('preserva informações adicionais e código do produto', () => {
  const d = createDocument(); d.product.productCode = '000123'; d.product.extra = 'texto'; d.extra = { note: 'observação' };
  assert.deepEqual(deserialize(serialize(d)),d);
});
test('valores monetários em centavos sem arredondamento binário', () => {
  for (const [input, cents] of [['2,89',289],['3.49',349],['0,01',1],['10',1000],['1,1',110]]) assert.equal(priceToCents(String(input)),cents);
  for (const input of ['-1','2,899','2,3,4','NaN','Infinity','','1e5']) assert.throws(() => priceToCents(input));
});
test('rejeita JSON corrompido, versão futura, campos inválidos e documentos grandes', () => {
  for (const s of ['{','null','<script>','{}', 'x'.repeat(MAX_DOCUMENT_CHARS + 1)]) assert.throws(() => deserialize(s));
  for (const mutate of [(d:any) => d.schemaVersion=2,(d:any) => d.product.priceCents=2.89,(d:any) => d.product.priceCents=-1,(d:any) => d.product.name='',(d:any) => d.product.unit=null,(d:any) => d.metadata.updatedAt='ontem',(d:any) => d.layout.paper='B5']) {
    const d = createDocument(); mutate(d); assert.throws(() => deserialize(JSON.stringify(d)));
  }
});
test('nome sugerido seguro e extensão própria', () => {
  assert.equal(fileName('Maçã Fuji'),'maca-fuji.skcartaz');
  assert.equal(fileName('../../'),'cartaz.skcartaz');
});
test('prévia/impressão recebem dados do documento e escapam conteúdo', () => {
  const d = createDocument(); d.product.name='<script>alert(1)</script>';
  const html = renderToStaticMarkup(<PosterView poster={{name:d.product.name,detail:d.product.complement,price:(d.product.priceCents/100).toFixed(2),unit:d.product.unit}}/>);
  assert.ok(html.includes('&lt;script&gt;')); assert.ok(!html.includes('<script>')); assert.ok(html.includes('VERDE')); assert.ok(html.includes('89')); assert.ok(html.includes('KG'));
});
test('F7 é string, aceita digitação/colagem só de dígitos e preserva zeros sem tamanho fixo', () => {
  assert.equal(digitsOnly('001245'), '001245');
  assert.equal(digitsOnly(' 00.12-45\r\nABC'), '001245');
  assert.equal(digitsOnly(''), '');
  assert.equal(getF7('001245'), '001245');
  for (const code of [1245, null, undefined, '', 'A001', ' 001245', '001245\n', '001245\r\n', '１２３']) assert.equal(getF7(code), null);
  const d = createDocument(); d.product.productCode = '0'.repeat(150) + '1245';
  assert.equal(deserialize(serialize(d)).product.productCode, d.product.productCode);
  const html = renderToStaticMarkup(<F7Field value="001245" matches={[]} checking={false} error="" onChange={() => {}} onRefresh={() => {}}/>);
  assert.ok(html.includes('value="001245"')); assert.ok(html.includes('type="text"'));
  assert.ok(html.includes('inputMode="numeric"')); assert.ok(!html.includes('maxLength'));
});

test('abre documentos antigos sem campo, com null/vazio ou código legado e preserva dados', () => {
  const d = createDocument(); delete d.product.productCode;
  d.product.extra = 'preservar';
  const missing = deserialize(JSON.stringify(d));
  assert.equal(missing.product.productCode, undefined);
  assert.deepEqual(deserialize(serialize(missing)), d);
  for (const value of [null, '', 'ABC-001']) {
    d.product.productCode = value;
    assert.deepEqual(deserialize(serialize(d)), d);
  }
  const invalid = {...d, product: {...d.product, productCode: 1245}};
  assert.throws(() => deserialize(JSON.stringify(invalid)));
});

function f7Entries(): Entry[] {
  const a = createDocument(); a.product.productCode = '001245';
  const b = duplicate(a); b.product.priceCents = 349;
  const c = createDocument(); delete c.product.productCode;
  const d = createDocument(); d.product.productCode = '1245'; d.product.name = 'OUTRO';
  return [
    {path:'C:/Biblioteca/Hortifruti/a.skcartaz', name:'a.skcartaz', folder:false, content:serialize(a)},
    {path:'C:/Biblioteca/Promocoes/Subpasta/b.skcartaz', name:'b.skcartaz', folder:false, content:serialize(b)},
    {path:'C:/Biblioteca/antigo.skcartaz', name:'antigo.skcartaz', folder:false, content:serialize(c)},
    {path:'C:/Biblioteca/outro.skcartaz', name:'outro.skcartaz', folder:false, content:serialize(d)},
    {path:'C:/Biblioteca/erro.skcartaz', name:'erro.skcartaz', folder:false, content:'{'},
    {path:'C:/Biblioteca/Pasta', name:'Pasta', folder:true},
  ];
}

test('consulta F7 retorna todos os caminhos, UUIDs e preços sem colapsar cartazes', () => {
  const entries = f7Entries(); const index = indexCartazes(entries);
  const matches = findCartazesByF7('001245', index);
  assert.equal(matches.length, 2);
  assert.deepEqual(matches.map(item => item.document.product.priceCents), [289,349]);
  assert.notEqual(matches[0].document.id, matches[1].document.id);
  assert.ok(matches[1].path.includes('Subpasta'));
  assert.equal(findCartazesByF7('1245', index).length, 1);
  for (const code of ['', 'ABC', ' 001245', '000001245']) assert.equal(findCartazesByF7(code,index).length,0);
  // Copies made outside the app can share UUID: each physical file still counts.
  assert.equal(findCartazesByF7('001245',[matches[0],{...matches[0],path:'C:/copia.skcartaz'}]).length,2);
  assert.equal(indexCartazes(entries).length,4);
});

test('pesquisa por nome/F7 e filtro sem código usam todas as pastas', () => {
  const index = indexCartazes(f7Entries());
  assert.equal(index.filter(item => matchesCartazSearch(item,'001245')).length,2);
  assert.equal(index.filter(item => matchesCartazSearch(item,'repolho')).length,3);
  assert.equal(index.filter(item => matchesCartazSearch(item,'  verde ')).length,4);
  assert.deepEqual(withoutF7(index).map(item => item.fileName),['antigo.skcartaz']);
  const legacy = createDocument(); legacy.product.productCode='LEGADO';
  assert.equal(withoutF7([{path:'antigo',fileName:'antigo',document:legacy}]).length,1);
});

test('alterar F7 e duplicar não modifica preço/layout e mantém identidades independentes', () => {
  const d = createDocument(); const baseline = structuredClone(d);
  d.product.productCode = digitsOnly('001245');
  const reopened = deserialize(serialize(d));
  assert.equal(reopened.product.productCode,'001245');
  assert.equal(reopened.id,baseline.id); assert.deepEqual(reopened.layout,baseline.layout);
  assert.equal(reopened.product.priceCents,baseline.product.priceCents);
  const copy = duplicate(reopened);
  assert.notEqual(copy.id,reopened.id); assert.equal(copy.product.productCode,reopened.product.productCode);
});

test('biblioteca mostra F7/sem F7 e alerta duplicidades permite continuar', () => {
  const html = renderToStaticMarkup(<Library data={{root:'C:/Biblioteca',entries:f7Entries()}} open={async () => {}} newDocument={async () => {}} run={() => {}} refresh={async () => {}} relocated={() => {}} removed={() => {}}/>);
  assert.ok(html.includes('Sem F7')); assert.ok(html.includes('F7: 1245'));
  assert.ok(html.includes('Somente cartazes sem F7')); assert.ok(html.includes('nome ou F7'));
  const matches = findCartazesByF7('001245',indexCartazes(f7Entries()));
  const warning = renderToStaticMarkup(<F7Field value="001245" matches={matches} checking={false} error="" onChange={() => {}} onRefresh={() => {}}/>);
  assert.ok(warning.includes('2 outro(s)')); assert.ok(warning.includes('continuar e salvar normalmente'));
  assert.ok(warning.includes('Hortifruti')); assert.ok(warning.includes('Subpasta'));
  assert.ok(!warning.includes('disabled'));
});

test('F7 não altera markup de prévia/impressão nem comandos de desenho/exportação PNG', () => {
  const d = createDocument();
  const before = posterFromDocument(d);
  d.product.productCode = '001245';
  const after = posterFromDocument(d);
  assert.deepEqual(after,before);
  assert.equal(renderToStaticMarkup(<PosterView poster={before}/>),renderToStaticMarkup(<PosterView poster={after}/>));
  const drawing: unknown[][] = [];
  const ctx = { fillRect: (...args: unknown[]) => drawing.push(['rect',...args]), fillText: (...args: unknown[]) => drawing.push(['text',...args]), measureText: () => ({width:1}) };
  const canvas = {width:0,height:0,getContext:() => ctx,toDataURL:(type:string) => { assert.equal(type,'image/png'); return 'data:image/png;base64,test'; }};
  const anchor = {download:'',href:'',click:() => drawing.push(['download',anchor.download])};
  const descriptor = Object.getOwnPropertyDescriptor(globalThis,'document');
  Object.defineProperty(globalThis,'document',{configurable:true,value:{createElement:(tag:string) => tag === 'canvas' ? canvas : anchor}});
  try {
    exportPng(before); const originalDraw = structuredClone(drawing); drawing.length=0;
    exportPng(after); assert.deepEqual(drawing,originalDraw);
    assert.equal(canvas.width,1748); assert.equal(canvas.height,2480);
    assert.ok(!JSON.stringify(drawing).includes('001245'));
  } finally {
    if (descriptor) Object.defineProperty(globalThis,'document',descriptor); else Reflect.deleteProperty(globalThis,'document');
  }
});

test('serviços locais salvam/reabrem e consultam F7 sem rede (IPC simulado)', async t => {
  const descriptors = ['window','isTauri'].map(key => [key,Object.getOwnPropertyDescriptor(globalThis,key)] as const);
  Object.defineProperty(globalThis,'window',{configurable:true,value:{crypto:globalThis.crypto}});
  Object.defineProperty(globalThis,'isTauri',{configurable:true,value:true});
  t.mock.method(globalThis,'fetch',() => { throw new Error('Rede desligada'); });
  const disk = new Map<string,string>();
  const actions: string[] = [];
  mockIPC((cmd,args:any) => {
    assert.equal(cmd,'files'); const r=args.request; actions.push(r.action);
    if(r.action === 'save') { disk.set(r.path,r.content); return r.path; }
    if(r.action === 'read') return disk.get(r.path);
    if(r.action === 'list') return {root:'C:/Biblioteca',entries:[...disk].map(([path,content]) => ({path,content,name:path,folder:false}))};
    throw new Error('Operação inesperada');
  });

  try {
    const doc = createDocument(); doc.product.productCode='001245';
    await storage.saveDocument('C:/Biblioteca/Hortifruti/a.skcartaz',doc);
    const reopened = await storage.openDocument('C:/Biblioteca/Hortifruti/a.skcartaz');
    assert.equal(reopened.product.productCode,'001245');
    const copy = duplicate(reopened); copy.product.priceCents=349;
    await storage.saveDocument('C:/Biblioteca/Ofertas/b.skcartaz',copy);
    const before = [...disk];
    const matches = await storage.findCartazesByF7('001245');
    assert.equal(matches.length,2); assert.deepEqual(matches.map(item => item.document.product.priceCents),[289,349]);
    assert.deepEqual([...disk],before); assert.equal(actions.at(-1),'list');
  } finally {
    clearMocks();
    for(const [key,descriptor] of descriptors) { if(descriptor) Object.defineProperty(globalThis,key,descriptor); else Reflect.deleteProperty(globalThis,key); }
  }
});

test('Modelos de Layout: criação de Oferta e Vencimento, alternância dinâmica e preservação de dados', async () => {
  const { createOfficialDocument, switchPosterModel, getPosterModel } = await import('../src/features/psd/templateService');

  const docOferta = await createOfficialDocument('oferta', {
    name: 'MACARRÃO INSTANTÂNEO',
    complement: 'GALINHA CAIPIRA',
    priceCents: 249,
    unit: '85G',
  });

  assert.equal(getPosterModel(docOferta), 'oferta');
  assert.equal(docOferta.product.name, 'MACARRÃO INSTANTÂNEO');
  assert.equal(docOferta.product.priceCents, 249);
  assert.equal(docOferta.layout.template, 'imported-psd');

  // Alterna dinamicamente para o modelo Vencimento
  const docVenc = await switchPosterModel(docOferta, 'vencimento');
  assert.equal(getPosterModel(docVenc), 'vencimento');
  assert.equal(docVenc.product.name, 'MACARRÃO INSTANTÂNEO');
  assert.equal(docVenc.product.priceCents, 249);
  assert.equal(docVenc.product.unit, '85G');
  assert.equal((docVenc.layout as any).artwork.posterModel, 'vencimento');
  assert.ok(docVenc.product.validityText, 'Vencimento deve inicializar com data sugerida');

  // Alterna de volta para Oferta
  const docRetornado = await switchPosterModel(docVenc, 'oferta');
  assert.equal(getPosterModel(docRetornado), 'oferta');
  assert.equal(docRetornado.product.name, 'MACARRÃO INSTANTÂNEO');
  assert.equal(docRetornado.product.priceCents, 249);
});

test('Caixa Fechada e Filtros de Formato: suporte a PEQUENOS (A6), MÉDIOS (A5), A4, A3 e EXTERNOS', async () => {
  const { getPosterPaperFormat, getFormatBadge } = await import('../src/components/ofertas/OfferFolders');
  const doc = createDocument();
  doc.product = {
    name: 'CERVEJA AMSTEL',
    complement: 'LATA 269ML',
    priceCents: 269,
    unit: 'UN',
    hasBoxPrice: true,
    boxQuantity: 12,
    boxUnitLabel: 'UND.',
    boxPriceCents: 3228,
  } as any;

  const poster = posterFromDocument(doc);
  assert.equal(poster.name, 'CERVEJA AMSTEL');
  assert.equal(poster.price, '2,69');
  assert.equal(poster.hasBoxPrice, true);
  assert.equal(poster.boxQuantity, 12);
  assert.equal(poster.boxUnitLabel, 'UND.');
  assert.equal(poster.boxPrice, '32,28');

  // Detecção de formatos pelas pastas e metadados
  assert.equal(getPosterPaperFormat(null, 'C:\\Ofertas\\PEQUENOS\\amstel.skcartaz'), 'A6');
  assert.equal(getPosterPaperFormat(null, 'C:\\Ofertas\\MÉDIOS\\amstel.skcartaz'), 'A5');
  assert.equal(getPosterPaperFormat(null, 'C:\\Ofertas\\CARTAZ A4\\amstel.skcartaz'), 'A4');
  assert.equal(getPosterPaperFormat(null, 'C:\\Ofertas\\CARTAZ AÇOUGUE A3\\carne.skcartaz'), 'A3');
  assert.equal(getPosterPaperFormat(null, 'C:\\Ofertas\\CARTAZ EXTERNOS\\outdoor.skcartaz'), 'expositor-a3-2x2');

  const badgeA6 = getFormatBadge('A6');
  assert.equal(badgeA6.label, 'Pequeno (A6)');
  const badgeA5 = getFormatBadge('A5');
  assert.equal(badgeA5.label, 'Médio (A5)');

  // Reconhecimento do setor FLV (Frutas, Legumes e Verduras)
  const { isFlvItem } = await import('../src/components/ofertas/OfferFolders');
  assert.equal(isFlvItem('FLV.ABACATE KG'), true);
  assert.equal(isFlvItem('FLV.MACA KG GALA'), true);
  assert.equal(isFlvItem('FLV ABACAXI C/COROA'), true);
  assert.equal(isFlvItem('CAFE CABOCLO VCO 500G EX.FORT'), false);
  assert.equal(isFlvItem('LEITE LONGA VIDA LIDER 1L INT'), false);
  assert.equal(isFlvItem('CARRE SUINO KG'), false);
});

test('Modelo Caixa Fechada: criação oficial, alternância dinâmica e exportação PSD direta com atacado', async () => {
  const { createOfficialDocument, switchPosterModel, getPosterModel } = await import('../src/features/psd/templateService');
  const { exportDerivedPsdDirect } = await import('../src/features/scantech/directExport');

  // Cria cartaz normal de melancia
  const docMelancia = await createOfficialDocument('oferta', {
    name: 'FLV.MELANCIA KG',
    complement: '',
    priceCents: 399,
    unit: 'KG',
  });

  assert.equal(getPosterModel(docMelancia), 'oferta');
  assert.equal(docMelancia.product.name, 'FLV.MELANCIA KG');

  // Alterna para Caixa Fechada
  const docCaixa = await switchPosterModel(docMelancia, 'caixa');
  assert.equal(getPosterModel(docCaixa), 'caixa');
  assert.equal(docCaixa.product.name, 'FLV.MELANCIA KG');
  assert.equal((docCaixa.product as any).hasBoxPrice, true);
  assert.equal((docCaixa.product as any).boxQuantity, 12);
  assert.equal((docCaixa.product as any).boxPriceCents, 399 * 12);

  // Teste de exportDerivedPsdDirect simulado em memória
  const mockIo = {
    readSourcePsd: async () => {
      const fs = await import('node:fs/promises');
      const path = await import('node:path');
      const buf = await fs.readFile(path.resolve(process.cwd(), 'public/templates/modelo_caixa.psd'));
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    },
    writeOutputPsd: async () => ({ fileSize: 50000 }),
  };

  const exp = await exportDerivedPsdDirect({
    sourcePsdPath: 'C:\\fake\\modelo_caixa.psd',
    outputPsdPath: 'C:\\fake\\PEQUENOS\\FLV.MELANCIA KG.psd',
    title: 'MELANCIA KG',
    whole: '3',
    fraction: '99',
    hasBoxPrice: true,
    boxQuantity: 12,
    boxUnitLabel: 'UND.',
    boxWhole: '47',
    boxFraction: '88',
    roles: {
      wholeLayerId: '2',
      fractionLayerId: '69',
      titleLayerId: 'CERVEJA',
    },
  }, mockIo as any);

  assert.equal(exp.ok, true);
  assert.ok(exp.bytes && exp.bytes.length > 100);
});

test('sincronização de preço no editor: price <-> priceCents mantém consistência em ambas as direções', () => {
  const base = createDocument();
  assert.equal(base.product.priceCents, 289);

  // Edição via input de texto principal atualiza string e priceCents juntos
  const edited = applyProductFieldChange(base, '2,89', 'price', '14,90');
  assert.equal(edited.price, '14,90');
  assert.equal(edited.document.product.priceCents, 1490);

  // Digitação intermediária ("14,") preserva texto digitado e mantém último priceCents válido
  const partial = applyProductFieldChange(edited.document, edited.price, 'price', '14,');
  assert.equal(partial.price, '14,');
  assert.equal(partial.document.product.priceCents, 1490);

  // Edição via Editor Cirúrgico (priceCents numérico) atualiza price formatado em pt-BR
  const surgical = applyProductFieldChange(partial.document, partial.price, 'priceCents', 995);
  assert.equal(surgical.document.product.priceCents, 995);
  assert.equal(surgical.price, '9,95');
});

test('posterFromDocument propaga campos estendidos de embalagem/imagem e respeita priceOverride sem vazar F7', () => {
  const doc = createDocument();
  doc.product.productCode = '009988';
  doc.product.hasBoxPrice = true;
  doc.product.boxQuantity = 24;
  doc.product.boxUnitLabel = 'UN';
  doc.product.boxPriceCents = 4800;
  doc.product.boxPackageType = 'fardo';
  doc.product.boxPackageLabel = 'NO FARDO C/ 24';
  doc.product.unitBadgeMode = 'un';
  doc.product.productImage = { dataUrl: pixel, fileName: 'foto.png', bounds: { left: 10, top: 20, right: 200, bottom: 220 } };

  const poster = posterFromDocument(doc, '3,49');
  assert.equal(poster.price, '3,49');
  assert.equal(poster.hasBoxPrice, true);
  assert.equal(poster.boxQuantity, 24);
  assert.equal(poster.boxPrice, '48,00');
  assert.equal(poster.boxPackageType, 'fardo');
  assert.equal(poster.boxPackageLabel, 'NO FARDO C/ 24');
  assert.equal(poster.unitBadgeMode, 'un');
  assert.deepEqual(poster.productImage, { dataUrl: pixel, fileName: 'foto.png', bounds: { left: 10, top: 20, right: 200, bottom: 220 } });
  assert.equal('productCode' in poster, false);
});

test('computePngDimensionsPx calcula dimensões exatas em 300 DPI para todos os formatos de papel', () => {
  assert.deepEqual(computePngDimensionsPx(), { width: 1748, height: 2480 });
  assert.deepEqual(computePngDimensionsPx({ paper: 'A5', orientation: 'portrait' }), { width: 1748, height: 2480 });
  assert.deepEqual(computePngDimensionsPx({ paper: 'A5', orientation: 'landscape' }), { width: 2480, height: 1748 });
  assert.deepEqual(computePngDimensionsPx({ paper: 'A6', orientation: 'portrait' }), { width: 1240, height: 1748 });
  assert.deepEqual(computePngDimensionsPx({ paper: 'A4', orientation: 'portrait' }), { width: 2480, height: 3508 });
  assert.deepEqual(computePngDimensionsPx({ paper: 'A3', orientation: 'portrait' }), { width: 3508, height: 4961 });
  assert.deepEqual(
    computePngDimensionsPx({ paper: 'custom', orientation: 'portrait', customWidthMm: 100, customHeightMm: 200 }),
    { width: 1181, height: 2362 },
  );
});

test('exportPng em PSD importado aplica formato 300 DPI, validade e textos dinâmicos editados', async () => {
  const artwork = importedArtwork();
  artwork.posterModel = 'vencimento';
  artwork.templateParts = [
    {
      role: 'validity',
      layerId: 'val-1',
      bounds: { left: 100, top: 900, right: 400, bottom: 960 },
      fontSize: 36,
      originalText: '01/01/2026',
      color: '#ffffff',
    },
    {
      role: 'title',
      layerId: 'title-1',
      bounds: { left: 80, top: 220, right: 800, bottom: 320 },
      fontSize: 64,
      originalText: 'PRODUTO ANTIGO',
      color: '#292d5a',
    },
  ];
  const doc = createDocument();
  doc.product.name = 'LEITE INTEGRAL';
  doc.product.complement = 'CAIXA 1L';
  doc.product.unit = 'UN';
  doc.product.priceCents = 499;
  doc.product.validityText = '31/12/2026';
  doc.layout = { template: 'imported-psd', paper: 'A5', orientation: 'portrait', artwork };

  const poster = posterFromDocument(doc);
  const drawnTexts: string[] = [];
  const ctx = {
    clearRect: () => {},
    fillRect: () => {},
    drawImage: () => {},
    save: () => {},
    restore: () => {},
    translate: () => {},
    scale: () => {},
    transform: () => {},
    fillText: (text: string) => drawnTexts.push(String(text)),
    strokeText: () => {},
    measureText: (t: string) => ({ width: Math.max(10, String(t).length * 20) }),
  };
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ctx,
    toDataURL: () => 'data:image/png;base64,ok',
  };
  const anchor = { download: '', href: '', click: () => {} };
  const docDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const imgDesc = Object.getOwnPropertyDescriptor(globalThis, 'Image');

  class FakeImage {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    naturalWidth = 100;
    naturalHeight = 100;
    set src(_v: string) {
      queueMicrotask(() => this.onload?.());
    }
  }

  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { createElement: (tag: string) => (tag === 'canvas' ? canvas : anchor) },
  });
  Object.defineProperty(globalThis, 'Image', { configurable: true, value: FakeImage });

  try {
    await exportPng(poster, { paper: 'A4', orientation: 'portrait' });
    assert.equal(canvas.width, 2480);
    assert.equal(canvas.height, 3508);
    assert.ok(drawnTexts.some(t => t.includes('31/12/2026')), 'Data de validade editada deve aparecer no PNG exportado');
    assert.ok(drawnTexts.some(t => t.includes('LEITE INTEGRAL')), 'Nome dinâmico editado deve aparecer no PNG exportado');
    assert.ok(drawnTexts.some(t => t.includes('4')), 'Preço inteiro deve aparecer no PNG exportado');
    assert.ok(drawnTexts.some(t => t.includes('99')), 'Centavos devem aparecer no PNG exportado');
  } finally {
    if (docDesc) Object.defineProperty(globalThis, 'document', docDesc);
    else Reflect.deleteProperty(globalThis, 'document');
    if (imgDesc) Object.defineProperty(globalThis, 'Image', imgDesc);
    else Reflect.deleteProperty(globalThis, 'Image');
  }
});

test('alternar de Caixa para Vencimento carrega modelo_vencimento.psd e desativa modo Caixa Fechada', async () => {
  const { createOfficialDocument, switchPosterModel, getPosterModel } = await import('../src/features/psd/templateService');

  const docCaixa = await createOfficialDocument('caixa', {
    name: 'CERVEJA AMSTEL',
    complement: 'LATA 269ML',
    priceCents: 269,
    unit: 'UN',
  });
  assert.equal(getPosterModel(docCaixa), 'caixa');
  assert.equal(docCaixa.product.hasBoxPrice, true);

  // Alterna de Caixa -> Vencimento: deve trocar a arte para modelo_vencimento.psd e desligar hasBoxPrice
  const docVenc = await switchPosterModel(docCaixa, 'vencimento');
  assert.equal(getPosterModel(docVenc), 'vencimento');
  assert.equal(docVenc.product.hasBoxPrice, false);
  assert.ok(docVenc.product.validityText, 'Vencimento deve ter data sugerida');
  assert.equal(docVenc.layout.template, 'imported-psd');
  if (docVenc.layout.template === 'imported-psd') {
    assert.equal(docVenc.layout.artwork.source.fileName, 'modelo_vencimento.psd');
    assert.ok(docVenc.layout.artwork.priceParts.some(p => p.role === 'validity'));
  }

  // Alterna de Vencimento -> Oferta: deve trocar a arte para modelo_oferta.psd, limpar validade e manter hasBoxPrice = false
  const docOferta = await switchPosterModel(docVenc, 'oferta');
  assert.equal(getPosterModel(docOferta), 'oferta');
  assert.equal(docOferta.product.hasBoxPrice, false);
  assert.equal(docOferta.product.validityText, '');
  if (docOferta.layout.template === 'imported-psd') {
    assert.equal(docOferta.layout.artwork.source.fileName, 'modelo_oferta.psd');
  }
});

test('upsertLibraryEntry e removeLibraryEntry atualizam biblioteca em memória sem reescanear disco', async () => {
  const { upsertLibraryEntry, removeLibraryEntry } = await import('../src/features/cartazes/storage');
  const root = 'C:\\Skalee\\Cartazes';
  const doc1 = createDocument();
  doc1.product = { name: 'SALGADINHO CHEETOS', complement: '95G LUA', priceCents: 1099, unit: 'UN', productCode: '009911' };

  const initialLib = {
    root,
    entries: [
      { path: `${root}\\Mercearia`, name: 'Mercearia', folder: true },
      { path: `${root}\\Mercearia\\cheetos.psd`, name: 'cheetos.psd', folder: false, content: serialize(doc1), modifiedAt: 1000 },
      { path: `${root}\\Mercearia\\cheetos.skcartaz`, name: 'cheetos.skcartaz', folder: false, content: serialize(doc1), modifiedAt: 1000 },
    ],
  };

  // Atualiza gramagem e preço em memória para ambos .psd e .skcartaz companheiro
  const updatedDoc = { ...doc1, product: { ...doc1.product, complement: '80G LUA', priceCents: 949 } };
  const afterUpsert = upsertLibraryEntry(initialLib, `${root}\\Mercearia\\cheetos.psd`, updatedDoc, 2000);
  assert.ok(afterUpsert);
  assert.equal(afterUpsert!.entries.length, 3);
  const psdEntry = afterUpsert!.entries.find(e => e.name === 'cheetos.psd');
  const skEntry = afterUpsert!.entries.find(e => e.name === 'cheetos.skcartaz');
  assert.ok(psdEntry?.content?.includes('80G LUA'));
  assert.ok(skEntry?.content?.includes('949'));

  // Novo arquivo salvo na raiz da biblioteca é inserido incrementalmente
  const doc2 = createDocument();
  doc2.product = { name: 'BATATA RUFFLES', complement: 'TUBO 100G', priceCents: 1299, unit: 'UN', productCode: '009922' };
  const afterInsert = upsertLibraryEntry(afterUpsert, `${root}\\Mercearia\\ruffles.skcartaz`, doc2, 3000);
  assert.equal(afterInsert?.entries.length, 4);

  // Remoção limpa apenas o alvo (ou subpasta)
  const afterRemove = removeLibraryEntry(afterInsert, `${root}\\Mercearia\\ruffles.skcartaz`);
  assert.equal(afterRemove?.entries.length, 3);
  assert.equal(afterRemove?.entries.some(e => e.name === 'ruffles.skcartaz'), false);
});

test('applyPartAdjustmentToDocument aplica, limita e reseta deslocamento (X/Y) e escala de camadas PSD', async () => {
  const { applyPartAdjustmentToDocument } = await import('../src/hooks/useCartaz');
  const { getEditableParts, getEffectivePartBounds, getPartKey } = await import('../src/components/editor/importedRenderer');

  const doc = createDocument();
  const baseArtwork = importedArtwork();
  doc.layout = { template: 'imported-psd', paper: 'A5', orientation: 'portrait', artwork: baseArtwork };

  const parts = getEditableParts(baseArtwork);
  const fractionPart = parts.find(p => p.role === 'fraction');
  assert.ok(fractionPart, 'Deve existir parte de centavos editável');
  const key = getPartKey(fractionPart!);

  const moved = applyPartAdjustmentToDocument(doc, key, { dx: 18, dy: -12, scale: 1.25 });
  assert.equal(moved.layout.template, 'imported-psd');
  if (moved.layout.template === 'imported-psd') {
    const updatedPart = moved.layout.artwork.priceParts.find(p => getPartKey(p) === key)!;
    assert.deepEqual(updatedPart.adjustments, { dx: 18, dy: -12, scale: 1.25 });
    const origCx = (fractionPart!.bounds.left + fractionPart!.bounds.right) / 2;
    const eff = getEffectivePartBounds(updatedPart);
    const effCx = (eff.left + eff.right) / 2;
    assert.equal(Math.round(effCx - origCx), 18);
  }

  // Clamp de segurança impede valores absurdos
  const clamped = applyPartAdjustmentToDocument(moved, key, { dx: 5000, dy: -5000, scale: 9 });
  if (clamped.layout.template === 'imported-psd') {
    const p = clamped.layout.artwork.priceParts.find(item => getPartKey(item) === key)!;
    assert.deepEqual(p.adjustments, { dx: 600, dy: -800, scale: 2.5 });
  }

  // Resetar camada limpa o campo adjustments
  const reset = applyPartAdjustmentToDocument(clamped, key, null);
  if (reset.layout.template === 'imported-psd') {
    const p = reset.layout.artwork.priceParts.find(item => getPartKey(item) === key)!;
    assert.equal(p.adjustments, undefined);
  }
});

test('createDebouncedAsyncSaver agrupa edições rápidas, reporta progresso e serializa alterações durante a gravação', async () => {
  const { createDebouncedAsyncSaver } = await import('../src/features/cartazes/asyncSave');

  let calls = 0;
  let activeWrites = 0;
  let maxConcurrentWrites = 0;
  const phases: string[] = [];
  const percents: number[] = [];
  let releaseFirstWrite: (() => void) | null = null;

  const saver = createDebouncedAsyncSaver({
    debounceMs: 25,
    performSave: async ({ onProgress }) => {
      calls += 1;
      activeWrites += 1;
      maxConcurrentWrites = Math.max(maxConcurrentWrites, activeWrites);
      onProgress({ percent: 45, stage: 'Gravando…' });
      if (calls === 1) {
        await new Promise<void>(resolve => {
          releaseFirstWrite = resolve;
        });
      }
      onProgress({ percent: 95, stage: 'Finalizando…' });
      activeWrites -= 1;
      return true;
    },
    onStateChange: state => {
      phases.push(state.phase);
      percents.push(state.percent);
    },
  });

  // 4 alterações rápidas devem ser agrupadas em apenas 1 gravação
  saver.schedule();
  saver.schedule();
  saver.schedule();
  saver.schedule();
  assert.equal(saver.getState().phase, 'scheduled');

  await new Promise(resolve => setTimeout(resolve, 45));
  assert.equal(calls, 1);
  assert.equal(saver.isInFlight(), true);
  assert.ok(percents.includes(45));

  // Nova edição enquanto grava: não inicia 2ª gravação paralela, mas enfileira 1 follow-up automático
  saver.schedule();
  saver.schedule();
  assert.equal(calls, 1);

  releaseFirstWrite?.();
  await new Promise(resolve => setTimeout(resolve, 35));

  assert.equal(calls, 2, 'Deve executar exatamente 1 gravação adicional com as alterações ocorridas durante a escrita');
  assert.equal(maxConcurrentWrites, 1, 'Nunca deve executar duas escritas simultâneas no mesmo arquivo');
  assert.equal(saver.getState().phase, 'saved');
  assert.equal(saver.getState().percent, 100);
  assert.ok(phases.includes('scheduled'));
  assert.ok(phases.includes('saving'));
  assert.ok(phases.includes('saved'));
  saver.dispose();
});

test('createDebouncedAsyncSaver suporta flush imediato (Ctrl+S) e recupera de erro de escrita', async () => {
  const { createDebouncedAsyncSaver } = await import('../src/features/cartazes/asyncSave');

  let shouldFail = true;
  let lastReason = '';
  const saver = createDebouncedAsyncSaver({
    debounceMs: 500,
    performSave: async ({ reason, onProgress }) => {
      lastReason = reason;
      onProgress({ percent: 50, stage: 'Gravando…' });
      if (shouldFail) throw new Error('Disco protegido contra gravação');
      return true;
    },
  });

  saver.schedule();
  const failed = await saver.flush('manual');
  assert.equal(failed, false);
  assert.equal(lastReason, 'manual');
  assert.equal(saver.getState().phase, 'error');
  assert.match(saver.getState().error ?? '', /Disco protegido/);

  shouldFail = false;
  const retried = await saver.flush('manual');
  assert.equal(retried, true);
  assert.equal(saver.getState().phase, 'saved');
  assert.equal(saver.getState().error, null);
  saver.dispose();
});

test('useMarqueeSelection helpers: normalizeMarqueeRect e computeMarqueeSelection selecionam itens no quadrado azul e suportam modo aditivo', async () => {
  const { normalizeMarqueeRect, computeMarqueeSelection } = await import('../src/hooks/useMarqueeSelection');

  // Arraste de baixo-direita para cima-esquerda deve normalizar corretamente
  const rect = normalizeMarqueeRect(250, 220, 40, 80);
  assert.deepEqual(rect, { left: 40, top: 80, right: 250, bottom: 220, width: 210, height: 140 });

  const rows = [
    { id: 'item-1', bounds: { left: 20, top: 20, right: 300, bottom: 60 } },   // fora (acima)
    { id: 'item-2', bounds: { left: 20, top: 90, right: 300, bottom: 130 } },  // dentro
    { id: 'item-3', bounds: { left: 20, top: 180, right: 300, bottom: 240 } }, // intersecção parcial
    { id: 'item-4', bounds: { left: 20, top: 260, right: 300, bottom: 300 } }, // fora (abaixo)
  ];

  const replaced = computeMarqueeSelection(rows, rect, new Set(['item-1']), false);
  assert.deepEqual([...replaced].sort(), ['item-2', 'item-3']);

  const additive = computeMarqueeSelection(rows, rect, new Set(['item-1']), true);
  assert.deepEqual([...additive].sort(), ['item-1', 'item-2', 'item-3']);
});

test('useMarqueeSelection auto-scroll e seleção em espaço de conteúdo permitem selecionar 100+ itens ao rolar', async () => {
  const { computeAutoScrollDelta, normalizeMarqueeRect, computeMarqueeSelection } = await import(
    '../src/hooks/useMarqueeSelection'
  );

  // Meio da lista: não rola
  assert.equal(computeAutoScrollDelta(350, 100, 600, 200, 8000), 0);

  // Perto da borda inferior: rola para baixo e acelera ao puxar além da borda
  const nearBottom = computeAutoScrollDelta(580, 100, 600, 200, 8000);
  const pastBottom = computeAutoScrollDelta(650, 100, 600, 200, 8000);
  assert.ok(nearBottom > 0, 'Deve rolar para baixo perto da borda inferior');
  assert.ok(pastBottom >= nearBottom, 'Deve acelerar quando o ponteiro passa da borda inferior');

  // Perto da borda superior: rola para cima
  const nearTop = computeAutoScrollDelta(115, 100, 600, 500, 8000);
  assert.ok(nearTop < 0, 'Deve rolar para cima perto da borda superior');

  // Limites: não ultrapassa 0 nem maxScroll
  assert.equal(computeAutoScrollDelta(80, 100, 600, 0, 8000), 0);
  assert.equal(computeAutoScrollDelta(650, 100, 600, 8000, 8000), 0);

  // Simula 120 linhas (cada uma com 80px) em coordenadas de conteúdo rolável:
  // Arrastando do item 1 (y=20) até o item 100 (y=7950), todos os 100 itens permanecem selecionados
  const rows120 = Array.from({ length: 120 }, (_, i) => ({
    id: `item-${i + 1}`,
    bounds: { left: 10, top: i * 80, right: 600, bottom: (i + 1) * 80 - 2 },
  }));
  const scrolledRect = normalizeMarqueeRect(120, 20, 260, 7950);
  const selected100 = computeMarqueeSelection(rows120, scrolledRect, new Set(), false);
  assert.equal(selected100.size, 100, 'Todos os 100 itens entre a âncora inicial e a posição rolada devem ficar selecionados');
  assert.ok(selected100.has('item-1') && selected100.has('item-50') && selected100.has('item-100'));
  assert.ok(!selected100.has('item-101'));
});

test('selectExportCandidates filtra corretamente por escopo (checked-rows, print-marked e all)', async () => {
  const { selectExportCandidates } = await import('../src/components/ofertas/OfferFolders');
  const docA = createDocument();
  docA.product.name = 'PRODUTO A';
  const docB = createDocument();
  docB.product.name = 'PRODUTO B';
  const docC = createDocument();
  docC.product.name = 'PRODUTO C';

  const makeView = (id: string, f7: string, path: string, doc: typeof docA, printSelected: boolean) => ({
    item: {
      id,
      rowNumber: 1,
      f7,
      description: doc.product.name,
      scheduledPriceCents: 499,
      conflicting: false,
      issues: [],
      posters: [],
    },
    matchedPosters: [
      {
        state: {
          cartazId: doc.id,
          cartazPath: path,
          selected: printSelected,
          copies: 1,
          status: 'preparado' as const,
          printedAt: null,
        },
        libraryCartaz: null,
        currentPriceCents: 499,
        scheduledDocument: doc,
        appliedPriceCents: 499,
        hasInvertedLayers: false,
        priceMismatchReason: null,
      },
    ],
    unlinkedLibraryPosters: [],
    hasConflict: false,
    missingPoster: false,
  });

  const views = [
    makeView('row-a', '100', 'C:\\a.skcartaz', docA, true),
    makeView('row-b', '200', 'C:\\b.skcartaz', docB, false),
    makeView('row-c', '300', 'C:\\c.skcartaz', docC, true),
  ];

  const checkedOnly = selectExportCandidates(views, 'checked-rows', new Set(['row-b', 'row-c']));
  assert.deepEqual(checkedOnly.map(c => c.item.id), ['row-b', 'row-c']);

  const printMarkedOnly = selectExportCandidates(views, 'print-marked', new Set(['row-b']));
  assert.deepEqual(printMarkedOnly.map(c => c.item.id), ['row-a', 'row-c']);

  const allLinked = selectExportCandidates(views, 'all', new Set());
  assert.equal(allLinked.length, 3);
});

test('selectExportCandidates e buildOfferConductorBatchEntries respeitam filtro de tamanho único (ex.: apenas Pequenos A6)', async () => {
  const { selectExportCandidates, buildOfferConductorBatchEntries } = await import(
    '../src/components/ofertas/OfferFolders'
  );
  const docA6 = createDocument();
  docA6.product.name = 'SABONETE DOVE';
  docA6.layout.paper = 'A6';
  const docA5 = createDocument();
  docA5.product.name = 'SABONETE DOVE';
  docA5.layout.paper = 'A5';
  const docOnlyA5 = createDocument();
  docOnlyA5.product.name = 'ARROZ TIO JOAO';
  docOnlyA5.layout.paper = 'A5';

  const makePoster = (doc: typeof docA6, path: string) => ({
    state: {
      cartazId: doc.id,
      cartazPath: path,
      selected: true,
      copies: 1,
      status: 'preparado' as const,
      printedAt: null,
    },
    libraryCartaz: null,
    currentPriceCents: 499,
    scheduledDocument: doc,
    appliedPriceCents: 499,
    hasInvertedLayers: false,
    priceMismatchReason: null,
  });

  const views = [
    {
      item: {
        id: 'row-multi',
        rowNumber: 1,
        f7: '101',
        description: 'SABONETE DOVE',
        scheduledPriceCents: 499,
        conflicting: false,
        issues: [],
        posters: [],
      },
      matchedPosters: [
        makePoster(docA6, 'C:\\Pequenos (A6)\\sabonete.skcartaz'),
        makePoster(docA5, 'C:\\Medios (A5)\\sabonete.skcartaz'),
      ],
      unlinkedLibraryPosters: [],
      hasConflict: false,
      missingPoster: false,
    },
    {
      item: {
        id: 'row-a5',
        rowNumber: 2,
        f7: '202',
        description: 'ARROZ TIO JOAO',
        scheduledPriceCents: 1999,
        conflicting: false,
        issues: [],
        posters: [],
      },
      matchedPosters: [makePoster(docOnlyA5, 'C:\\Medios (A5)\\arroz.skcartaz')],
      unlinkedLibraryPosters: [],
      hasConflict: false,
      missingPoster: false,
    },
  ];

  const selected = new Set(['row-multi', 'row-a5']);
  const onlyA6 = selectExportCandidates(views, 'checked-rows', selected, 'A6');
  assert.deepEqual(onlyA6.map(c => c.cartazPath), ['C:\\Pequenos (A6)\\sabonete.skcartaz']);

  const onlyA5 = selectExportCandidates(views, 'checked-rows', selected, 'A5');
  assert.deepEqual(
    onlyA5.map(c => c.cartazPath),
    ['C:\\Medios (A5)\\sabonete.skcartaz', 'C:\\Medios (A5)\\arroz.skcartaz']
  );

  const conductorA6 = buildOfferConductorBatchEntries(views, selected, {
    useOriginalFormat: true,
    formatConfig: { paper: 'A6', orientation: 'portrait' },
    formatFilter: 'A6',
  });
  assert.deepEqual(conductorA6.entries.map(e => e.path), ['C:\\Pequenos (A6)\\sabonete.skcartaz']);
  assert.equal(conductorA6.skippedWithoutPoster, 1);
});

test('App.tsx expõe useMarqueeSelection e renderiza a superfície de seleção de arraste (sk-marquee-surface)', async () => {
  const appModule = await import('../src/App');
  assert.equal(typeof appModule.useMarqueeSelection, 'function');
  const html = renderToStaticMarkup(<appModule.default />);
  assert.match(html, /sk-main-content sk-marquee-surface/);
});

test('computeSnapAdjustment e computeHorizontalCenterDx aplicam imã no centro, camadas vizinhas e grade', async () => {
  const { computeSnapAdjustment, computeHorizontalCenterDx } = await import('../src/components/editor/importedRenderer');
  const artwork = importedArtwork();
  const wholePart = artwork.priceParts.find(p => p.role === 'whole')!;
  const fractionPart = artwork.priceParts.find(p => p.role === 'fraction')!;

  // Centralização horizontal exata do Reais no canvas (tolerância de 0.5px por arredondamento inteiro de dx)
  const centerDx = computeHorizontalCenterDx(wholePart, artwork);
  const wholeBaseCenter = (wholePart.bounds.left + wholePart.bounds.right) / 2;
  assert.ok(Math.abs(wholeBaseCenter + centerDx - artwork.canvas.width / 2) <= 0.5);

  // Imã magnético próximo ao centro do canvas (desvio de 4px puxa para o centro exato)
  const snappedCenter = computeSnapAdjustment(wholePart, centerDx + 4, 0, 1, artwork, [fractionPart], false);
  assert.equal(snappedCenter.dx, centerDx);
  assert.equal(snappedCenter.guides.verticalX, artwork.canvas.width / 2);

  // Alinhamento magnético com o topo da camada vizinha (Centavos alinhado ao topo de Reais)
  const deltaToWholeTop = Math.round(wholePart.bounds.top - fractionPart.bounds.top);
  const snappedSibling = computeSnapAdjustment(fractionPart, 0, deltaToWholeTop + 3, 1, artwork, [wholePart], false);
  assert.equal(snappedSibling.dy, deltaToWholeTop);
  assert.equal(snappedSibling.guides.horizontalY, wholePart.bounds.top);
});

test('applyPartAdjustmentsBatchToDocument move e reseta o bloco de preço atomicamente', async () => {
  const { applyPartAdjustmentsBatchToDocument } = await import('../src/hooks/useCartaz');
  const { getPartKey } = await import('../src/components/editor/importedRenderer');
  const doc = createDocument();
  const artwork = importedArtwork();
  doc.layout = { template: 'imported-psd', paper: 'A5', orientation: 'portrait', artwork };

  const wholePart = artwork.priceParts.find(p => p.role === 'whole')!;
  const fractionPart = artwork.priceParts.find(p => p.role === 'fraction')!;
  const kWhole = getPartKey(wholePart);
  const kFrac = getPartKey(fractionPart);

  const moved = applyPartAdjustmentsBatchToDocument(doc, {
    [kWhole]: { dx: 24, dy: -12, scale: 1.15 },
    [kFrac]: { dx: 24, dy: -12, scale: 1.15 },
  });
  assert.equal(moved.layout.template, 'imported-psd');
  if (moved.layout.template === 'imported-psd') {
    assert.deepEqual(moved.layout.artwork.priceParts.find(p => p.role === 'whole')?.adjustments, { dx: 24, dy: -12, scale: 1.15 });
    assert.deepEqual(moved.layout.artwork.priceParts.find(p => p.role === 'fraction')?.adjustments, { dx: 24, dy: -12, scale: 1.15 });
  }

  const reset = applyPartAdjustmentsBatchToDocument(moved, { [kWhole]: null, [kFrac]: null });
  if (reset.layout.template === 'imported-psd') {
    assert.equal(reset.layout.artwork.priceParts.find(p => p.role === 'whole')?.adjustments, undefined);
    assert.equal(reset.layout.artwork.priceParts.find(p => p.role === 'fraction')?.adjustments, undefined);
  }
});

test('indexCartazes reutiliza cache WeakMap por Entry e findCartazesByF7 opera em O(1)', () => {
  const doc1 = createDocument();
  doc1.product.name = 'CAFE EXTRA FORTE';
  doc1.product.productCode = '004411';
  const doc2 = createDocument();
  doc2.product.name = 'LEITE INTEGRAL';
  doc2.product.productCode = '009922';

  const e1: Entry = { name: 'cafe.skcartaz', path: 'C:\\Lib\\cafe.skcartaz', folder: false, content: serialize(doc1) };
  const e2: Entry = { name: 'leite.skcartaz', path: 'C:\\Lib\\leite.skcartaz', folder: false, content: serialize(doc2) };

  const first = indexCartazes([e1, e2]);
  const second = indexCartazes([e1, e2]);
  // Mesma referência reutilizada do WeakMap (sem re-executar JSON.parse)
  assert.equal(first[0], second[0]);
  assert.equal(first[1], second[1]);

  const found = findCartazesByF7('004411', first);
  assert.equal(found.length, 1);
  assert.equal(found[0].document.product.name, 'CAFE EXTRA FORTE');
});

test('atalho Delete: isTextEditingElement libera checkboxes e buildBatchDeleteConfirmation lista itens para exclusão permanente', async () => {
  const { isTextEditingElement, buildBatchDeleteConfirmation } = await import('../src/features/cartazes/keyboard');

  // Checkboxes e botões NÃO bloqueiam o atalho Delete na lista
  assert.equal(isTextEditingElement({ tagName: 'INPUT', type: 'checkbox' } as unknown as EventTarget), false);
  assert.equal(isTextEditingElement({ tagName: 'INPUT', type: 'radio' } as unknown as EventTarget), false);
  assert.equal(isTextEditingElement({ tagName: 'BUTTON' } as unknown as EventTarget), false);

  // Campos de digitação continuam bloqueando o atalho Delete para não apagar itens enquanto digita
  assert.equal(isTextEditingElement({ tagName: 'INPUT', type: 'text' } as unknown as EventTarget), true);
  assert.equal(isTextEditingElement({ tagName: 'INPUT', type: 'search' } as unknown as EventTarget), true);
  assert.equal(isTextEditingElement({ tagName: 'TEXTAREA' } as unknown as EventTarget), true);
  assert.equal(isTextEditingElement({ tagName: 'SELECT' } as unknown as EventTarget), true);
  assert.equal(isTextEditingElement({ tagName: 'DIV', isContentEditable: true } as unknown as EventTarget), true);

  const single = buildBatchDeleteConfirmation(['C:\\Lib\\arroz.skcartaz'], () => 'ARROZ 5KG');
  assert.equal(single.tone, 'danger');
  assert.match(single.title, /1 cartaz permanentemente/);
  assert.match(single.description, /"ARROZ 5KG"/);

  const many = buildBatchDeleteConfirmation(
    ['C:\\1.skcartaz', 'C:\\2.skcartaz', 'C:\\3.skcartaz', 'C:\\4.skcartaz', 'C:\\5.skcartaz', 'C:\\6.skcartaz'],
    p => p.split('\\').pop() || p
  );
  assert.equal(many.tone, 'danger');
  assert.match(many.title, /6 cartazes permanentemente/);
  assert.match(many.description, /e mais 2/);
  assert.match(many.note ?? '', /não pode ser desfeita/);
});

test('WebWorker de renderização: extractSerializableArtwork remove base64 pesados e preparePosterRenderPlan serializa plano completo', async () => {
  const { extractSerializableArtwork, preparePosterRenderPlan } = await import(
    '../src/components/editor/posterRenderPlan'
  );

  const artwork: ImportedArtwork = {
    kind: 'imported-psd',
    compatibility: 'ready',
    source: { fileName: 'complexo.psd', sha256: 'hash-worker-1' },
    canvas: { width: 1000, height: 1414, resolutionPpi: 300, fit: 'contain' },
    staticBackground: 'data:image/png;base64,' + 'A'.repeat(2048),
    originalPreview: 'data:image/png;base64,' + 'B'.repeat(2048),
    warnings: [],
    layers: [
      { id: '1', name: 'Fundo', type: 'raster', visible: true, depth: 0, bounds: { left: 0, top: 0, right: 1000, bottom: 1414 } },
      { id: '2', name: 'Caixa com 12 un', type: 'text', visible: true, depth: 0, text: 'CAIXA COM 12 UN', bounds: { left: 100, top: 1100, right: 900, bottom: 1180 } },
    ],
    priceParts: [
      {
        layerId: '10',
        role: 'whole',
        originalText: '10',
        bounds: { left: 120, top: 600, right: 520, bottom: 1100 },
        adjustments: { dx: 9999, dy: -9999, scale: 9 },
        fontFamily: 'Impact',
        fontSize: 400,
        color: '#d32f2f',
      },
      {
        layerId: '11',
        role: 'fraction',
        originalText: '99',
        bounds: { left: 540, top: 620, right: 860, bottom: 880 },
        fontFamily: 'Impact',
        fontSize: 220,
        color: '#d32f2f',
      },
    ],
  };

  const serializable = extractSerializableArtwork(artwork);
  assert.equal('staticBackground' in serializable, false);
  assert.equal('originalPreview' in serializable, false);
  assert.equal(serializable.source.sha256, 'hash-worker-1');
  assert.equal(serializable.priceParts.length, 2);

  const plan = preparePosterRenderPlan({
    artwork: serializable,
    price: '19,90',
    outputWidth: 500,
    outputHeight: 707,
    validityText: 'OFERTA VALIDA HOJE',
    dynamicTexts: { name: 'SALGADINHO', complement: '80G', unit: 'UN' },
  });

  assert.equal(plan.whole, '19');
  assert.equal(plan.fraction, '90');
  assert.equal(plan.outputWidth, 500);
  assert.equal(plan.outputHeight, 707);
  assert.ok(Math.abs(plan.scale - 0.5) < 0.001);
  assert.equal(plan.hasNativeBoxLayers, true);

  // Ajustes fora dos limites foram clampados antes do desenho no Canvas
  const wholePart = plan.normalizedPriceParts.find(p => p.role === 'whole');
  assert.ok(wholePart?.adjustments);
  assert.equal(wholePart!.adjustments!.dx, 600);
  assert.equal(wholePart!.adjustments!.dy, -800);
  assert.equal(wholePart!.adjustments!.scale, 2.5);

  // serializedPayload é um JSON íntegro produzido fora da thread principal
  const parsed = JSON.parse(plan.serializedPayload);
  assert.equal(parsed.sourceHash, 'hash-worker-1');
  assert.equal(parsed.whole, '19');
  assert.equal(parsed.fraction, '90');
  assert.equal(parsed.hasNativeBoxLayers, true);
});

test('preparePosterRenderOffThread executa via Worker (mock) e cancela requisições obsoletas via AbortController', async () => {
  const { extractSerializableArtwork, preparePosterRenderPlan } = await import(
    '../src/components/editor/posterRenderPlan'
  );
  const {
    preparePosterRenderOffThread,
    isPosterRenderWorkerActive,
    setPosterRenderWorkerFactory,
    terminatePosterRenderWorker,
  } = await import('../src/components/editor/posterRenderWorkerClient');

  const artwork: ImportedArtwork = {
    kind: 'imported-psd',
    compatibility: 'ready',
    source: { fileName: 'oferta.psd', sha256: 'hash-worker-2' },
    canvas: { width: 800, height: 1131, resolutionPpi: 300, fit: 'contain' },
    staticBackground: 'data:image/png;base64,abc',
    originalPreview: 'data:image/png;base64,def',
    warnings: [],
    layers: [],
    priceParts: [
      {
        layerId: '1',
        role: 'whole',
        originalText: '9',
        bounds: { left: 100, top: 500, right: 420, bottom: 950 },
        fontFamily: 'Impact',
        fontSize: 320,
        color: '#b91c1c',
      },
      {
        layerId: '2',
        role: 'fraction',
        originalText: '99',
        bounds: { left: 440, top: 520, right: 700, bottom: 760 },
        fontFamily: 'Impact',
        fontSize: 180,
        color: '#b91c1c',
      },
    ],
  };

  const baseInput = {
    artwork: extractSerializableArtwork(artwork),
    price: '12,49',
    outputWidth: 400,
    outputHeight: 566,
  };

  // 1) Fallback automático quando Worker não existe (ambiente Node)
  setPosterRenderWorkerFactory(null);
  const fallbackPlan = await preparePosterRenderOffThread(baseInput);
  assert.equal(fallbackPlan.whole, '12');
  assert.equal(fallbackPlan.fraction, '49');

  // 2) Execução real via Worker simulado (valida postMessage / onmessage)
  let workerCalls = 0;

  class MockWorker {
    onmessage: ((event: MessageEvent) => void) | null = null;
    onerror: ((event: Event) => void) | null = null;
    postMessage(data: { requestId: number; input: Parameters<typeof preparePosterRenderPlan>[0] }) {
      workerCalls += 1;
      setTimeout(() => {
        const plan = preparePosterRenderPlan(data.input);
        this.onmessage?.({ data: { requestId: data.requestId, ok: true, plan } } as MessageEvent);
      }, 5);
    }
    terminate() {
      // noop
    }
  }

  try {
    setPosterRenderWorkerFactory(() => new MockWorker() as unknown as Worker);

    const workerPlan = await preparePosterRenderOffThread({
      ...baseInput,
      price: '24,95',
    });
    assert.equal(isPosterRenderWorkerActive(), true);
    assert.equal(workerCalls, 1);
    assert.equal(workerPlan.whole, '24');
    assert.equal(workerPlan.fraction, '95');

    // 3) Cancelamento de edição anterior em digitação rápida via AbortController
    const controller = new AbortController();
    const pending = preparePosterRenderOffThread({ ...baseInput, price: '99,99' }, controller.signal);
    controller.abort();
    await assert.rejects(pending, (err: unknown) => (err as { name?: string })?.name === 'AbortError');
  } finally {
    setPosterRenderWorkerFactory(null);
    terminatePosterRenderWorker();
  }
});

test('Reutilização de referência PSD entre produtos/F7 diferentes gera arquivos .skcartaz independentes sem sobrescrever', async () => {
  const {
    buildUniqueCartazPathForOfferItem,
    executePsdBatchLinking,
  } = await import('../src/features/ofertas/service');

  const itemA = {
    id: 'item-a',
    f7: '31404',
    description: 'PAPEL ALUMINIO GIOPACK 30CMX4M',
    scheduledPriceCents: 498,
    rowNumber: 2,
    posters: [],
  };
  const itemB = {
    id: 'item-b',
    f7: '31405',
    description: 'PAPEL ALUMINIO GIOPACK 45CMX7M',
    scheduledPriceCents: 899,
    rowNumber: 3,
    posters: [],
  };

  // 1) Primeiro uso do PSD: usa o nome canônico do PSD
  const first = buildUniqueCartazPathForOfferItem(
    'C:\\Skalee\\Cartazes',
    'papel aluminio GIOPACK 30CMX4M.psd',
    itemA,
    'A6',
    []
  );
  assert.equal(first.reusedReference, false);
  assert.equal(first.existsForSameProduct, false);
  assert.equal(first.path, 'C:\\Skalee\\Cartazes\\papel aluminio GIOPACK 30CMX4M.skcartaz');

  // 2) Re-vincular para o MESMO F7 reconhece o arquivo existente do mesmo produto
  const existing = [{ path: first.path, productCode: itemA.f7 }];
  const sameF7 = buildUniqueCartazPathForOfferItem(
    'C:\\Skalee\\Cartazes',
    'papel aluminio GIOPACK 30CMX4M.psd',
    itemA,
    'A6',
    existing
  );
  assert.equal(sameF7.reusedReference, false);
  assert.equal(sameF7.existsForSameProduct, true);
  assert.equal(sameF7.path, first.path);

  // 3) Reutilizar o MESMO PSD para OUTRO F7 gera caminho independente sem sobrescrever o itemA
  const second = buildUniqueCartazPathForOfferItem(
    'C:\\Skalee\\Cartazes',
    'papel aluminio GIOPACK 30CMX4M.psd',
    itemB,
    'A6',
    existing
  );
  assert.equal(second.reusedReference, true);
  assert.equal(second.existsForSameProduct, false);
  assert.notEqual(second.path.toLowerCase(), first.path.toLowerCase());
  assert.ok(second.path.includes('31405'));

  // 4) Vinculação em lote usando o mesmo PSD para dois F7 diferentes cria 2 arquivos distintos
  const campaign = {
    schemaVersion: 1 as const,
    id: 'camp-reuse',
    name: 'Ofertas',
    campaignDate: '2026-11-28',
    archived: false,
    sourceExcel: null,
    items: [itemA, itemB],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  const savedPaths: string[] = [];
  const sharedPsd = { name: 'modelo-aluminio.psd', path: 'C:\\PSDs\\modelo-aluminio.psd', size: 100 };
  const result = await executePsdBatchLinking(
    campaign,
    [
      { item: itemA, psd: sharedPsd },
      { item: itemB, psd: sharedPsd },
    ],
    'A6',
    'C:\\Skalee\\Cartazes',
    {
      readPsd: async p => ({ name: 'modelo-aluminio.psd', path: p, buffer: new ArrayBuffer(8) }),
      buildCartazFromPsd: async (_psdData, item) => ({
        schemaVersion: 1,
        id: `doc-${item.f7}`,
        product: { name: item.description, complement: '', unit: 'UN', priceCents: item.scheduledPriceCents, productCode: item.f7 },
        layout: { template: 'oferta-classica', paper: 'A6', orientation: 'portrait' },
        metadata: { createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
      }),
      saveCartazDocument: async targetPath => {
        savedPaths.push(targetPath);
      },
      persistCampaign: async c => c,
    },
    []
  );
  assert.equal(result.success, true);
  assert.equal(result.linkedCount, 2);
  assert.equal(savedPaths.length, 2);
  assert.notEqual(savedPaths[0].toLowerCase(), savedPaths[1].toLowerCase());
});

test('Exportação direta de PSD persiste ajustes de mover/redimensionar camadas (dx, dy, scale) de forma idempotente', async () => {
  const {
    extractLayerAdjustmentsFromArtwork,
    applyPartAdjustmentToPsdLayer,
    exportDerivedPsdDirect,
  } = await import('../src/features/scantech/directExport');
  const { readPsd, writePsd } = await import('ag-psd');

  const artwork: ImportedArtwork = {
    kind: 'imported-psd',
    compatibility: 'ready',
    source: { fileName: 'papel.psd', sha256: 'c'.repeat(64) },
    canvas: { width: 1000, height: 1400, resolutionPpi: 300, fit: 'contain' },
    staticBackground: pixel,
    originalPreview: pixel,
    warnings: [],
    layers: [],
    priceParts: [
      {
        role: 'whole',
        layerId: '0',
        originalText: '4',
        bounds: { left: 120, top: 600, right: 420, bottom: 1000 },
        fontFamily: 'Zullia',
        fontSize: 50,
        transform: [6, 0, 0, 8, 270, 980],
        color: '#c74624',
      },
      {
        role: 'fraction',
        layerId: '1',
        originalText: '98',
        bounds: { left: 460, top: 620, right: 780, bottom: 860 },
        fontFamily: 'Zullia',
        fontSize: 50,
        transform: [4, 0, 0, 5, 620, 840],
        color: '#c74624',
        adjustments: { dx: 14, dy: -11, scale: 1.2 },
      },
    ],
  };

  const extracted = extractLayerAdjustmentsFromArtwork(artwork);
  assert.ok(extracted['1']);
  assert.equal(extracted['1'].dx, 14);
  assert.equal(extracted['1'].dy, -11);
  assert.equal(extracted['1'].scale, 1.2);
  assert.equal(extracted['0'], undefined);

  // Testa idempotência ao aplicar duas vezes o mesmo ajuste
  const syntheticLayer: any = {
    name: '98',
    left: 460,
    top: 620,
    right: 780,
    bottom: 860,
    text: {
      text: '98',
      transform: [4, 0, 0, 5, 620, 840],
      style: { fontSize: 50 },
    },
  };
  applyPartAdjustmentToPsdLayer(syntheticLayer, extracted['1']);
  const afterFirst = [...syntheticLayer.text.transform];
  assert.ok(Math.abs(afterFirst[0] - 4.8) < 0.01);
  assert.ok(Math.abs(afterFirst[3] - 6.0) < 0.01);
  assert.ok(Math.abs(afterFirst[4] - 634) < 0.5);
  // Pivot Y = origCy (740): 740 + (840 - 740) * 1.2 - 11 = 849
  assert.ok(Math.abs(afterFirst[5] - 849) < 0.5);

  // Segunda aplicação no mesmo layer já ajustado NÃO deve dobrar deslocamento nem escala
  applyPartAdjustmentToPsdLayer(syntheticLayer, extracted['1']);
  const afterSecond = [...syntheticLayer.text.transform];
  assert.ok(Math.abs(afterSecond[0] - afterFirst[0]) < 0.01);
  assert.ok(Math.abs(afterSecond[3] - afterFirst[3]) < 0.01);
  assert.ok(Math.abs(afterSecond[4] - afterFirst[4]) < 0.5);
  assert.ok(Math.abs(afterSecond[5] - afterFirst[5]) < 0.5);

  // Exportação completa via exportDerivedPsdDirect preserva os ajustes no PSD salvo
  const rawPsd = {
    width: 1000,
    height: 1400,
    channels: 3,
    bitsPerChannel: 8,
    colorMode: 3,
    children: [
      {
        name: '4',
        left: 120,
        top: 600,
        right: 420,
        bottom: 1000,
        text: { text: '4', transform: [6, 0, 0, 8, 270, 980], style: { fontSize: 50 } },
      },
      {
        name: '98',
        left: 460,
        top: 620,
        right: 780,
        bottom: 860,
        text: { text: '98', transform: [4, 0, 0, 5, 620, 840], style: { fontSize: 50 } },
      },
    ],
  };
  const srcBuffer = writePsd(rawPsd as any);
  let exportedBytes: Uint8Array | null = null;
  const exportRes = await exportDerivedPsdDirect(
    {
      sourcePsdBuffer: srcBuffer,
      outputPsdPath: 'C:\\Saida\\papel-ajustado.psd',
      title: 'GIOPACK',
      whole: '4',
      fraction: '98',
      layerAdjustments: extracted,
      roles: { wholeLayerId: '0', fractionLayerId: '1' },
    },
    {
      readSourcePsd: async () => srcBuffer,
      writeOutputPsd: async (_out, _src, bytes) => {
        exportedBytes = bytes;
        return { fileSize: bytes.byteLength };
      },
    }
  );
  assert.equal(exportRes.ok, true);
  assert.ok(exportedBytes);
  const reloaded = readPsd(exportedBytes!.buffer as any);
  const fracLayer = reloaded.children![1];
  assert.ok(fracLayer.text?.transform);
  assert.ok(Math.abs(fracLayer.text!.transform![0] - 4.8) < 0.05);
  assert.ok(Math.abs(fracLayer.text!.transform![3] - 6.0) < 0.05);
  assert.ok(Math.abs(fracLayer.text!.transform![4] - 634) < 1);
  assert.ok(Math.abs(fracLayer.text!.transform![5] - 849) < 1);
});

test('computeWheelScaledValue redimensiona camada via rolagem do mouse com suporte a Shift (fino) e limites seguros', async () => {
  const { computeWheelScaledValue } = await import('../src/components/editor/PosterView');

  // Rolar para cima (deltaY < 0) aumenta 4%
  assert.equal(computeWheelScaledValue(1, -120, false), 1.04);
  // Rolar para baixo (deltaY > 0) diminui 4%
  assert.equal(computeWheelScaledValue(1, 120, false), 0.96);
  // Shift + rolagem aplica ajuste fino de 1%
  assert.equal(computeWheelScaledValue(1, -120, true), 1.01);
  assert.equal(computeWheelScaledValue(1, 120, true), 0.99);
  // Respeita limites mínimo (0.4) e máximo (2.5)
  assert.equal(computeWheelScaledValue(0.4, 120, false), 0.4);
  assert.equal(computeWheelScaledValue(2.5, -120, false), 2.5);
  // deltaY === 0 mantém a escala atual
  assert.equal(computeWheelScaledValue(1.15, 0, false), 1.15);
});

test('Fidelidade de fonte Arial Regular (ArialMT) em Complemento/Categoria: mantém peso 400 sem forçar negrito 900', async () => {
  const { resolveFontWeight } = await import('../src/components/editor/importedRenderer');

  assert.equal(resolveFontWeight('ArialMT', '900'), '400');
  assert.equal(resolveFontWeight('Arial', '900'), '400');
  assert.equal(resolveFontWeight('Arial-BoldMT', '400'), '700');
  assert.equal(resolveFontWeight('Arial-Black', '400'), '900');

  const usedFonts: string[] = [];
  const fakeCanvas: any = {
    width: 800,
    height: 1131,
    getContext: () => ({
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      lineJoin: 'miter',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      set font(val: string) {
        usedFonts.push(val);
      },
      get font() {
        return usedFonts[usedFonts.length - 1] ?? '';
      },
      fillRect() {},
      drawImage() {},
      save() {},
      restore() {},
      translate() {},
      scale() {},
      transform() {},
      measureText: (txt: string) => ({ width: txt.length * 14 }),
      strokeText() {},
      fillText() {},
    }),
  };

  const imageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'Image');
  Object.defineProperty(globalThis, 'Image', {
    configurable: true,
    value: class {
      onload?: () => void;
      set src(_v: string) {
        queueMicrotask(() => this.onload?.());
      }
    },
  });
  try {
    const artwork: ImportedArtwork = {
      kind: 'imported-psd',
      compatibility: 'ready',
      source: { fileName: 'papel.psd', sha256: 'd'.repeat(64) },
      canvas: { width: 1000, height: 1400, resolutionPpi: 300, fit: 'contain' },
      staticBackground: pixel,
      originalPreview: pixel,
      warnings: [],
      layers: [],
      priceParts: [
        {
          role: 'whole',
          layerId: '1',
          originalText: '4',
          bounds: { left: 100, top: 700, right: 400, bottom: 1200 },
          fontFamily: 'Zullia',
          fontSize: 50,
          color: '#c74624',
        },
      ],
      templateParts: [
        {
          role: 'complement',
          layerId: '2',
          originalText: '30CMX4M',
          bounds: { left: 350, top: 560, right: 650, bottom: 640 },
          fontFamily: 'ArialMT',
          fontSize: 23.74,
          transform: [2.2, 0, 0, 4.16, 500, 635],
          color: '#000000',
        },
      ],
    };

    await drawImported(fakeCanvas, artwork, '4,98', 800, 1131, undefined, {
      complement: '30CMX4M',
    });

    const arialFontUsed = usedFonts.find(f => f.includes('ArialMT'));
    assert.ok(arialFontUsed, 'Deve usar fonte ArialMT na camada de complemento');
    assert.ok(arialFontUsed!.startsWith('400 '), `Esperava peso 400 para ArialMT Regular, recebeu: ${arialFontUsed}`);
  } finally {
    if (imageDescriptor) {
      Object.defineProperty(globalThis, 'Image', imageDescriptor);
    } else {
      delete (globalThis as Record<string, unknown>).Image;
    }
  }
});

test('atalho Ctrl+O: isOpenReferencePsdShortcut ativa apenas em Editor de Cartazes e Meus Cartazes', async () => {
  const { isOpenReferencePsdShortcut } = await import('../src/features/cartazes/keyboard');
  const fs = await import('node:fs');

  // Ativa com Ctrl+O e Cmd+O nas duas abas esperadas (editor e library)
  assert.equal(
    isOpenReferencePsdShortcut({ key: 'o', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false }, 'editor'),
    true
  );
  assert.equal(
    isOpenReferencePsdShortcut({ key: 'O', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false }, 'library'),
    true
  );
  assert.equal(
    isOpenReferencePsdShortcut({ key: 'o', ctrlKey: false, metaKey: true, altKey: false, shiftKey: false }, 'library'),
    true
  );

  // Não dispara em outras abas nem com modificadores extras ou sem Ctrl/Cmd
  assert.equal(
    isOpenReferencePsdShortcut({ key: 'o', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false }, 'offers'),
    false
  );
  assert.equal(
    isOpenReferencePsdShortcut({ key: 'o', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false }, 'conductor'),
    false
  );
  assert.equal(
    isOpenReferencePsdShortcut({ key: 'o', ctrlKey: true, metaKey: false, altKey: false, shiftKey: true }, 'editor'),
    false
  );
  assert.equal(
    isOpenReferencePsdShortcut({ key: 'o', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false }, 'editor'),
    false
  );

  // Garante que App.tsx conecta o atalho Ctrl+O ao fluxo openReferencePsdInEditor
  const appSource = fs.readFileSync('src/App.tsx', 'utf-8');
  assert.ok(appSource.includes('isOpenReferencePsdShortcut(e, section)'));
  assert.ok(appSource.includes('openReferencePsdInEditor'));
});

test('layout fixo do sidebar: sk-sidebar usa position fixed 100vh com z-index elevado sem alterar a largura de sk-main-content', async () => {
  const fs = await import('node:fs');
  const css = fs.readFileSync('src/styles.css', 'utf-8');
  const appSource = fs.readFileSync('src/App.tsx', 'utf-8');

  // App.tsx mantém labels sempre montados para transição suave e expõe estado no contêiner
  assert.ok(appSource.includes('data-sidebar-collapsed={sidebarCollapsed ? \'true\' : \'false\'}'));
  assert.ok(appSource.includes('aria-expanded={!sidebarCollapsed}'));
  assert.ok(appSource.includes('<span className="sk-sidebar-label">Editor de Cartazes</span>'));

  // CSS garante sk-sidebar fixed, height: 100vh, z-index elevado (>= 50)
  const sidebarBlock = css.match(/\.sk-sidebar\s*\{[\s\S]*?\}/)?.[0] ?? '';
  assert.ok(sidebarBlock.includes('position: fixed;'), 'sk-sidebar deve ter position: fixed');
  assert.ok(sidebarBlock.includes('height: 100vh;'), 'sk-sidebar deve ter height: 100vh');
  const zIndexMatch = sidebarBlock.match(/z-index:\s*(\d+)/);
  assert.ok(zIndexMatch && Number(zIndexMatch[1]) >= 50, 'sk-sidebar deve possuir z-index elevado');
  assert.ok(sidebarBlock.includes('transition:'), 'sk-sidebar deve ter transição suave de colapso');

  // sk-main-content tem scroll vertical independente e largura constante baseada no rail colapsado
  const mainBlock = css.match(/\.sk-main-content\s*\{[\s\S]*?\}/)?.[0] ?? '';
  assert.ok(mainBlock.includes('overflow-y: auto'), 'sk-main-content deve ter scroll vertical independente');
  assert.ok(
    mainBlock.includes('var(--sk-sidebar-collapsed-width, 64px)'),
    'sk-main-content deve manter largura e deslocamento constantes independentemente do estado do sidebar'
  );
  assert.ok(
    !css.includes('.sidebar-collapsed .sk-main-content'),
    'Colapso do sidebar não deve alterar a largura do conteúdo principal'
  );
});

test('atalho F7: isQuickSearchShortcut ativa a busca rápida sem modificadores e substitui o Ctrl+K', async () => {
  const { isQuickSearchShortcut } = await import('../src/features/cartazes/keyboard');
  const fs = await import('node:fs');

  // F7 puro ativa (pedido do Lucas em 2026-12-18, no lugar do Ctrl+K)
  assert.equal(
    isQuickSearchShortcut({ key: 'F7', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false }),
    true
  );
  assert.equal(
    isQuickSearchShortcut({ key: 'f7', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false }),
    true
  );

  // Qualquer modificador desqualifica (mesma regra da família F1–F6)
  assert.equal(
    isQuickSearchShortcut({ key: 'F7', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false }),
    false
  );
  assert.equal(
    isQuickSearchShortcut({ key: 'F7', ctrlKey: false, metaKey: false, altKey: true, shiftKey: false }),
    false
  );
  assert.equal(
    isQuickSearchShortcut({ key: 'F7', ctrlKey: false, metaKey: false, altKey: false, shiftKey: true }),
    false
  );

  // Ctrl+K não ativa mais, e outras teclas de função seguem com suas seções
  assert.equal(
    isQuickSearchShortcut({ key: 'k', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false }),
    false
  );
  assert.equal(
    isQuickSearchShortcut({ key: 'F6', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false }),
    false
  );

  // App.tsx usa o predicado no handler global e o modal de atalhos mostra F7
  const appSource = fs.readFileSync('src/App.tsx', 'utf-8');
  assert.ok(appSource.includes('isQuickSearchShortcut(e)'));
  const modalSource = fs.readFileSync('src/components/common/ShortcutsModal.tsx', 'utf-8');
  assert.ok(modalSource.includes("{ keys: ['F7'], description: 'Buscar produto rapidamente"));
});

test('atalhos Salvar (Ctrl+S) e Salvar Como (Ctrl+Shift+S) concentrados na barra do documento', async () => {
  const { getEditorSaveShortcutAction } = await import('../src/features/cartazes/keyboard');
  const fs = await import('node:fs');

  // Ctrl+S / Cmd+S -> save; Ctrl+Shift+S / Cmd+Shift+S -> save-as
  assert.equal(
    getEditorSaveShortcutAction({ key: 's', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false }, 'editor'),
    'save'
  );
  assert.equal(
    getEditorSaveShortcutAction({ key: 'S', ctrlKey: true, metaKey: false, altKey: false, shiftKey: true }, 'editor'),
    'save-as'
  );
  assert.equal(
    getEditorSaveShortcutAction({ key: 's', ctrlKey: false, metaKey: true, altKey: false, shiftKey: true }, 'editor'),
    'save-as'
  );

  // Ignora fora do editor ou com Alt pressionado
  assert.equal(
    getEditorSaveShortcutAction({ key: 's', ctrlKey: true, metaKey: false, altKey: false, shiftKey: true }, 'library'),
    null
  );
  assert.equal(
    getEditorSaveShortcutAction({ key: 's', ctrlKey: true, metaKey: false, altKey: true, shiftKey: true }, 'editor'),
    null
  );

  const appSource = fs.readFileSync('src/App.tsx', 'utf-8');
  assert.ok(appSource.includes('getEditorSaveShortcutAction(e, section)'));
  // Etapa 3 da interface (autorizada pelo Lucas em 2026-12-14): a faixa
  // duplicada de Salvar/Salvar Como abaixo da prévia foi removida; as duas
  // ações vivem só na barra do documento, com as mesmas dicas de atalho.
  assert.ok(!appSource.includes('sk-preview-save-bar'));
  assert.ok(appSource.includes('data-shortcut-tip="Atalho: Ctrl+Shift+S"'));
  assert.ok(appSource.includes('data-shortcut-tip="Atalho: Ctrl+S"'));

  const modalSource = fs.readFileSync('src/components/common/ShortcutsModal.tsx', 'utf-8');
  assert.ok(modalSource.includes("keys: ['Ctrl', 'Shift', 'S']"));
});

test('seleção em caixa (clicar e arrastar) no modo edição seleciona múltiplas camadas e ajusta posição/tamanho em grupo', async () => {
  const {
    normalizeArtworkRect,
    getPartsIntersectingRect,
    getUnionPartBounds,
    computeGroupScaleAdjustments,
    computeGroupSnapAdjustment,
    getPartKey,
  } = await import('../src/components/editor/importedRenderer');
  const fs = await import('node:fs');

  const art = importedArtwork();
  const parts = [
    { role: 'title' as const, layerId: 't1', bounds: { left: 100, top: 100, right: 786, bottom: 220 }, color: '#000' },
    { role: 'whole' as const, layerId: 'w1', bounds: { left: 120, top: 580, right: 420, bottom: 1000 }, color: '#d72502' },
    { role: 'fraction' as const, layerId: 'f1', bounds: { left: 460, top: 580, right: 740, bottom: 800 }, color: '#d72502' },
    { role: 'packaging' as const, layerId: 'p1', bounds: { left: 480, top: 860, right: 720, bottom: 980 }, color: '#000' },
  ];

  // 1. Caixa desenhada de baixo-direita para cima-esquerda normaliza corretamente e pega Centavos + Unidade
  const dragRect = normalizeArtworkRect(760, 990, 450, 570);
  assert.deepEqual(dragRect, { left: 450, top: 570, right: 760, bottom: 990 });
  const matched = getPartsIntersectingRect(parts, dragRect);
  assert.deepEqual(
    matched.map(getPartKey),
    ['fraction:f1', 'packaging:p1'],
    'Marquee deve selecionar apenas camadas tocadas pela caixa'
  );

  // 2. Bounding box unificado do grupo selecionado
  const union = getUnionPartBounds(matched);
  assert.deepEqual(union, { left: 460, top: 580, right: 740, bottom: 980 });

  // 3. Redimensionamento proporcional em grupo preserva espaçamento relativo em torno do pivô central
  const pivotX = (union!.left + union!.right) / 2; // 600
  const pivotY = (union!.top + union!.bottom) / 2; // 780
  const initialMap = {
    'fraction:f1': { dx: 0, dy: 0, scale: 1 },
    'packaging:p1': { dx: 0, dy: 0, scale: 1 },
  };
  const scaledUp = computeGroupScaleAdjustments(matched, initialMap, pivotX, pivotY, 1.2);
  assert.equal(scaledUp['fraction:f1'].scale, 1.2);
  assert.equal(scaledUp['packaging:p1'].scale, 1.2);
  assert.ok(scaledUp['fraction:f1'].dy < 0, 'Camada superior afasta-se para cima ao ampliar em grupo');
  assert.ok(scaledUp['packaging:p1'].dy > 0, 'Camada inferior afasta-se para baixo ao ampliar em grupo');

  // 4. Snap magnético de grupo ao centro horizontal do canvas (canvas width = 886 -> center = 443)
  // Grupo original tem centro X = 600; mover -155 leva a 445 (dentro do limiar de 443 -> imã trava em -157)
  const snapped = computeGroupSnapAdjustment(
    matched,
    -155,
    10,
    initialMap,
    art,
    [parts[0], parts[1]],
    false
  );
  assert.equal(snapped.deltaX, -157);
  assert.equal(snapped.guides.verticalX, art.canvas.width / 2);

  // 5. Verifica integração no PosterView, App.tsx e SurgicalLayerEditor
  const posterViewSource = fs.readFileSync('src/components/editor/PosterView.tsx', 'utf-8');
  assert.ok(posterViewSource.includes("mode: 'marquee'"));
  assert.ok(posterViewSource.includes('getSelectionHandleHit'));
  assert.ok(posterViewSource.includes('computeGroupScaleAdjustments'));

  const appSource = fs.readFileSync('src/App.tsx', 'utf-8');
  assert.ok(appSource.includes('Selecionar (M)'));
  assert.ok(appSource.includes('sk-canvas-multi-pill'));
  assert.ok(appSource.includes('selectedPartKeys={selectedPartKeys}'));

  const surgicalSource = fs.readFileSync('src/components/editor/SurgicalLayerEditor.tsx', 'utf-8');
  assert.ok(surgicalSource.includes('onSelectParts'));
  assert.ok(surgicalSource.includes('marqueeMode={marqueeMode}'));
});

test('transformação livre independente (Largura L / Altura A) via alças laterais e Shift+mouse funciona para 1 ou várias camadas e persiste no PSD', async () => {
  const {
    computeGroupAxisScaleAdjustments,
    getEffectivePartBounds,
    getEffectivePartScales,
    clampPartAdjustment,
  } = await import('../src/components/editor/importedRenderer');
  const { applyPartAdjustmentToPsdLayer, extractLayerAdjustmentsFromArtwork } = await import(
    '../src/features/scantech/directExport'
  );
  const fs = await import('node:fs');

  const partA = {
    role: 'title' as const,
    layerId: 't1',
    bounds: { left: 100, top: 500, right: 1000, bottom: 620 },
    color: '#000',
    transform: [5.4, 0, 0, 3.2, 550, 600] as [number, number, number, number, number, number],
  };
  const partB = {
    role: 'complement' as const,
    layerId: 'c1',
    bounds: { left: 250, top: 640, right: 850, bottom: 720 },
    color: '#000',
  };

  // 1. Achatar apenas Largura (L = 70%, A = 100%) ancorado na borda esquerda (x = 100)
  const singleBatch = computeGroupAxisScaleAdjustments(
    [partA],
    { 'title:t1': clampPartAdjustment(undefined) },
    100,
    560,
    0.7,
    1
  );
  assert.equal(singleBatch['title:t1'].scaleX, 0.7);
  assert.equal(singleBatch['title:t1'].scaleY, undefined);
  assert.equal(singleBatch['title:t1'].dy, 0);
  const squeezedBounds = getEffectivePartBounds({ ...partA, adjustments: singleBatch['title:t1'] });
  assert.equal(Math.round(squeezedBounds.left), 100, 'Borda esquerda deve permanecer ancorada');
  assert.equal(Math.round(squeezedBounds.right), 730, 'Largura deve reduzir de 900px para 630px');
  assert.equal(Math.round(squeezedBounds.bottom - squeezedBounds.top), 120, 'Altura não deve ser alterada');

  // 2. Transformação livre em grupo (várias camadas selecionadas)
  const groupBatch = computeGroupAxisScaleAdjustments(
    [partA, partB],
    {
      'title:t1': clampPartAdjustment(undefined),
      'complement:c1': clampPartAdjustment(undefined),
    },
    550,
    610,
    0.75,
    1.2
  );
  assert.deepEqual(getEffectivePartScales(groupBatch['title:t1']), { sx: 0.75, sy: 1.2 });
  assert.deepEqual(getEffectivePartScales(groupBatch['complement:c1']), { sx: 0.75, sy: 1.2 });
  assert.ok((groupBatch['title:t1'].dy ?? 0) < 0, 'Camada superior afasta-se proporcionalmente ao esticar altura em grupo');
  assert.ok((groupBatch['complement:c1'].dy ?? 0) > 0, 'Camada inferior afasta-se proporcionalmente ao esticar altura em grupo');

  // 3. Exportação PSD preserva scaleX e scaleY separadamente na matriz afim
  const art = importedArtwork();
  art.templateParts = [{ ...partA, adjustments: singleBatch['title:t1'] }];
  const extracted = extractLayerAdjustmentsFromArtwork(art);
  assert.equal(extracted['t1']?.scaleX, 0.7);
  const mockLayer: any = {
    left: 100,
    top: 500,
    right: 1000,
    bottom: 620,
    text: { text: 'VERDE CAMPO', transform: [5.4, 0, 0, 3.2, 550, 600] },
  };
  const changed = applyPartAdjustmentToPsdLayer(mockLayer, extracted['t1']!, false);
  assert.equal(changed, true);
  assert.ok(Math.abs(mockLayer.text.transform[0] - 5.4 * 0.7) < 0.01, 'Escala horizontal da matriz PSD deve aplicar 0.7x');
  assert.ok(Math.abs(mockLayer.text.transform[3] - 3.2) < 0.01, 'Escala vertical da matriz PSD deve permanecer intacta');

  // 4. Verifica integração de alças laterais + Shift+mouse (somente com camada ligada) no PosterView e controles L/A no App
  const posterViewSource = fs.readFileSync('src/components/editor/PosterView.tsx', 'utf-8');
  assert.ok(posterViewSource.includes("mode: 'axis-resize'"));
  assert.ok(posterViewSource.includes("mode: 'shift-stretch'"));
  assert.ok(posterViewSource.includes('activeSelectedKeys.length > 0 && (clickedSelectedLayer'));
  assert.ok(posterViewSource.includes('computeGroupAxisScaleAdjustments'));

  const appSource = fs.readFileSync('src/App.tsx', 'utf-8');
  assert.ok(appSource.includes('computeGroupAxisScaleAdjustments'));
  assert.ok(appSource.includes('Largura independente'));
  assert.ok(appSource.includes('Altura independente'));
});

test('Exportações e pastas em ordem alfabética: sem F7 na frente dos nomes de arquivos', async () => {
  const {
    buildAlphabeticalExportFileName,
    buildOfferPsdCartazTargetPath,
    buildUniqueCartazPathForOfferItem,
    compareAlphabeticalPtBr,
    stripLeadingF7FromName,
  } = await import('../src/features/ofertas/service');
  const { buildOutputPsdPath, buildOutputSkcartazPath } = await import('../src/features/scantech/service');

  // 1. stripLeadingF7FromName remove prefixo numérico de F7 sem afetar marcas que começam com número curto
  assert.equal(stripLeadingF7FromName('8473-mac-liane-semola-500g-parafuso', '8473'), 'mac-liane-semola-500g-parafuso');
  assert.equal(stripLeadingF7FromName('0018722 - leite-l-vida-lider', '18722'), 'leite-l-vida-lider');
  assert.equal(stripLeadingF7FromName('51-cachaca-pirassununga', '9999'), '51-cachaca-pirassununga');
  assert.equal(stripLeadingF7FromName('3-coracoes-cafe-500g', '44388'), '3-coracoes-cafe-500g');

  // 2. Nomes exportados de Pastas de Ofertas começam pelo produto e ordenam A-Z no Windows Explorer
  const sampleItems = [
    { f7: '8473', description: 'MAC LIANE SEMOLA 500G PARAFUSO' },
    { f7: '44388', description: 'CAFE CABOCLO VCO 500G EX FORT' },
    { f7: '21351', description: 'AZEITONA ATALAIA SC 80G C CAR' },
    { f7: '14783', description: 'GRANOLA NATURALE 250G CEREAIS FRU' },
    { f7: '18722', description: 'LEITE L VIDA LIDER 1L INT' },
  ];
  const exportedNames = sampleItems.map(it =>
    buildAlphabeticalExportFileName({
      description: it.description,
      f7: it.f7,
      paperFormat: 'A6',
      extension: 'psd',
    })
  );
  for (const name of exportedNames) {
    assert.ok(!/^\d+[-_\s]/.test(name), `Arquivo exportado não deve começar com F7: ${name}`);
  }
  const sortedNames = [...exportedNames].sort((a, b) => a.localeCompare(b, 'pt-BR'));
  assert.deepEqual(sortedNames, [
    'azeitona-atalaia-sc-80g-c-car-[A6]-21351-oferta.psd',
    'cafe-caboclo-vco-500g-ex-fort-[A6]-44388-oferta.psd',
    'granola-naturale-250g-cereais-fru-[A6]-14783-oferta.psd',
    'leite-l-vida-lider-1l-int-[A6]-18722-oferta.psd',
    'mac-liane-semola-500g-parafuso-[A6]-8473-oferta.psd',
  ]);

  // 3. Caminho alternativo da biblioteca e reutilização de PSD não colocam F7 na frente
  const offerTarget = buildOfferPsdCartazTargetPath('C:\\Biblioteca', '21351', 'AZEITONA ATALAIA 80G', 'A6');
  assert.equal(offerTarget, 'C:\\Biblioteca\\azeitona-atalaia-80g [A6] - 21351.skcartaz');

  const reused = buildUniqueCartazPathForOfferItem(
    'C:\\Biblioteca',
    'leite-lider.psd',
    { f7: '18722', description: 'LEITE L VIDA LIDER 1L' },
    'A5',
    [{ path: 'C:\\Biblioteca\\leite-lider.skcartaz', productCode: '99999' }]
  );
  assert.equal(reused.path, 'C:\\Biblioteca\\leite-l-vida-lider-1l [A5] - 18722.skcartaz');

  // 4. Scantech preserva o nome exato do arquivo PSD de origem ao exportar .psd (e mantém .skcartaz padronizado)
  const scantechItem: any = {
    f7: '8473',
    description: 'MAC LIANE SEMOLA 500G',
    sourcePsdName: '8473-mac-liane-semola-500g.psd',
  };
  assert.equal(
    buildOutputPsdPath('C:\\Exportados', scantechItem),
    'C:\\Exportados\\8473-mac-liane-semola-500g.psd'
  );
  assert.equal(
    buildOutputSkcartazPath('C:\\Exportados', scantechItem),
    'C:\\Exportados\\mac-liane-semola-500g-8473-oferta.skcartaz'
  );

  // 5. Ordenação alfabética pt-BR ignora acentos e caixa
  assert.deepEqual(
    ['Pão', 'Açúcar', 'Banana', 'Água'].sort(compareAlphabeticalPtBr),
    ['Açúcar', 'Água', 'Banana', 'Pão']
  );
});

test('Seleção de camadas inclui gramagem e todas as letras em qualquer resolução, Preço junto e modo Caixa', async () => {
  const { isPackagingText, suggestTemplateLayers } = await import('../src/features/psd/importer');
  const { hasUnmappedTextLayersInArtwork } = await import('../src/features/psd/editLinkedArtwork');
  const {
    PRICE_GROUP_ROLES,
    isPriceGroupRole,
    getEffectivePartBoundsInArtwork,
    getPartsIntersectingRect,
  } = await import('../src/components/editor/importedRenderer');

  // 1. Reconhecimento amplo de gramagem/embalagem sem falsos positivos em cortes ou rodapé de vencimento
  for (const valid of ['180G', '200G.', '300G', '1,5L', '2,5KG', '0,5L', '1LT', 'KG', 'UN', 'UNID', 'BDJ', 'LATA 350ML', 'PET 2L', '12X350ML', 'C/12']) {
    assert.equal(isPackagingText(valid), true, `Deve reconhecer gramagem "${valid}"`);
  }
  for (const invalid of ['SUÍNO', 'BOVINO', 'TRADICIONAL', 'INTEGRAL', 'VENCIMENTO', '28/10', 'NÃO EFETUAMOS A TROCA']) {
    assert.equal(isPackagingText(invalid), false, `Não deve classificar "${invalid}" como gramagem`);
  }

  // 2. Detecção independente de resolução: A4 300 DPI (2480x3508) com categoria, título, complemento e gramagem decimal
  const highResLayers = [
    { id: 'c1', name: 'REFRIGERANTE', type: 'text' as const, visible: true, depth: 0, text: 'REFRIGERANTE', font: 'ArialMT', bounds: { left: 300, top: 920, right: 2180, bottom: 1120 } },
    { id: 't1', name: 'GUARANÁ ANTARCTICA', type: 'text' as const, visible: true, depth: 0, text: 'GUARANÁ ANTARCTICA', font: 'BrushHandNew', bounds: { left: 220, top: 1180, right: 2260, bottom: 1460 } },
    { id: 's1', name: 'ZERO AÇÚCAR', type: 'text' as const, visible: true, depth: 0, text: 'ZERO AÇÚCAR', font: 'ArialMT', bounds: { left: 400, top: 1500, right: 2080, bottom: 1680 } },
    { id: 'w1', name: '7', type: 'text' as const, visible: true, depth: 0, text: '7', font: 'Zullia', bounds: { left: 320, top: 1780, right: 1320, bottom: 3020 } },
    { id: 'f1', name: '99', type: 'text' as const, visible: true, depth: 0, text: '99', font: 'Zullia', bounds: { left: 1420, top: 1780, right: 2180, bottom: 2420 } },
    { id: 'p1', name: '1,5L', type: 'text' as const, visible: true, depth: 0, text: '1,5L', font: 'BrushHandNew', bounds: { left: 1460, top: 2560, right: 2120, bottom: 2920 } },
    { id: 'v1', name: 'VENCIMENTO', type: 'text' as const, visible: true, depth: 0, text: 'VENCIMENTO', font: 'ArialMT', bounds: { left: 200, top: 3220, right: 900, bottom: 3300 } },
  ];
  const highResSuggested = suggestTemplateLayers(highResLayers, { whole: 'w1', fraction: 'f1' });
  assert.deepEqual(highResSuggested, {
    category: 'c1',
    title: 't1',
    complement: 's1',
    packaging: 'p1',
  });

  // 3. Detecção em PSD pequeno (A6 72 DPI) com fallback posicional de gramagem abaixo dos centavos
  const smallA6Layers = [
    { id: 't2', name: 'QUEIJO MINAS', type: 'text' as const, visible: true, depth: 0, text: 'QUEIJO MINAS', font: 'Arial-BoldMT', bounds: { left: 20, top: 80, right: 280, bottom: 125 } },
    { id: 's2', name: 'FRESCAL', type: 'text' as const, visible: true, depth: 0, text: 'FRESCAL', font: 'ArialMT', bounds: { left: 40, top: 130, right: 260, bottom: 158 } },
    { id: 'w2', name: '19', type: 'text' as const, visible: true, depth: 0, text: '19', font: 'Zullia', bounds: { left: 20, top: 175, right: 175, bottom: 340 } },
    { id: 'f2', name: '90', type: 'text' as const, visible: true, depth: 0, text: '90', font: 'Zullia', bounds: { left: 185, top: 175, right: 280, bottom: 250 } },
    { id: 'p2', name: 'A CADA 100', type: 'text' as const, visible: true, depth: 0, text: 'PEÇA', font: 'ArialMT', bounds: { left: 190, top: 268, right: 278, bottom: 315 } },
  ];
  const smallSuggested = suggestTemplateLayers(smallA6Layers, { whole: 'w2', fraction: 'f2' });
  assert.equal(smallSuggested.title, 't2');
  assert.equal(smallSuggested.complement, 's2');
  assert.equal(smallSuggested.packaging, 'p2');

  // 4. Preço junto inclui packaging (gramagem) junto com reais, centavos, vírgula e traço
  assert.equal(PRICE_GROUP_ROLES.has('packaging'), true);
  assert.equal(isPriceGroupRole('packaging'), true);
  assert.equal(isPriceGroupRole('title'), false);

  // 5. Hit-test/marquee em modo Caixa adaptado usa coordenadas efetivas da gramagem e preserva letras no topo
  const art = importedArtwork();
  art.templateParts = [
    { role: 'title', layerId: 't1', bounds: { left: 100, top: 300, right: 700, bottom: 420 }, color: '#000000', originalText: 'FRIMESA' },
    { role: 'packaging', layerId: 'p1', bounds: { left: 560, top: 880, right: 780, bottom: 1000 }, color: '#000000', originalText: '300G' },
  ];
  const titleCaixaBounds = getEffectivePartBoundsInArtwork(art.templateParts[0], art, true);
  const packNormalBounds = getEffectivePartBoundsInArtwork(art.templateParts[1], art, false);
  const packCaixaBounds = getEffectivePartBoundsInArtwork(art.templateParts[1], art, true);
  assert.deepEqual(titleCaixaBounds, art.templateParts[0].bounds, 'Letras do topo mantêm bounds originais no modo Caixa');
  assert.notDeepEqual(packCaixaBounds, packNormalBounds, 'Gramagem acompanha a transformação do bloco de preço no modo Caixa');
  const hitPack = getPartsIntersectingRect(art.templateParts, packCaixaBounds, art, true);
  assert.ok(hitPack.some(p => p.role === 'packaging'), 'Marquee/clique encontra gramagem na posição adaptada do modo Caixa');

  // 6. Auto-recuperação detecta camadas de gramagem/letras faltando e preserva mapeamentos e ajustes existentes
  const doc = createDocument();
  const baseArt = importedArtwork();
  baseArt.layers = [
    { id: 'c1', name: 'NATA', type: 'text', visible: true, depth: 0, text: 'NATA', font: 'ArialMT', bounds: { left: 100, top: 220, right: 700, bottom: 300 } },
    { id: 't1', name: 'FRIMESA', type: 'text', visible: true, depth: 0, text: 'FRIMESA', font: 'BrushHandNew', bounds: { left: 100, top: 330, right: 760, bottom: 440 } },
    { id: 'p1', name: '300G', type: 'text', visible: true, depth: 0, text: '300G', font: 'BrushHandNew', bounds: { left: 560, top: 860, right: 780, bottom: 980 } },
    { id: '6', name: '2', type: 'text', visible: true, depth: 0, text: '2', font: 'Zullia', bounds: { left: 121, top: 606, right: 422, bottom: 1036 } },
    { id: '5', name: '89', type: 'text', visible: true, depth: 0, text: '89', font: 'Zullia', bounds: { left: 461, top: 615, right: 721, bottom: 840 } },
  ];
  baseArt.templateParts = [
    { role: 'title', layerId: 't1', bounds: baseArt.layers[1].bounds, color: '#000000', originalText: 'FRIMESA', adjustments: { dx: 18, dy: -6, scale: 1.1 } },
  ];
  doc.product.name = 'FRIMESA EDITADA';
  doc.product.category = '';
  doc.product.unit = '';
  doc.layout = { template: 'imported-psd', paper: 'A5', orientation: 'portrait', artwork: baseArt };

  assert.equal(hasUnmappedTextLayersInArtwork(baseArt), true, 'Deve detectar que categoria e gramagem ainda não foram mapeadas');

  const analysis: PsdAnalysis = {
    fileName: 'nata.psd',
    hash: baseArt.source.sha256,
    width: 886,
    height: 1240,
    resolutionPpi: 150,
    originalPreview: pixel,
    layers: baseArt.layers,
    suggested: { whole: '6', fraction: '5' },
    metadata: { name: 'FRIMESA', complement: '', unit: '300G', price: '2,89', validityText: '' },
    warnings: [],
    psd: { width: 886, height: 1240 },
    runtime: new Map(),
  };
  const recoveredMapping = suggestLinkedArtworkMapping(doc, analysis);
  assert.equal(recoveredMapping.roles.title, 't1');
  assert.equal(recoveredMapping.roles.category, 'c1');
  assert.equal(recoveredMapping.roles.packaging, 'p1');
  assert.equal(recoveredMapping.texts.title, 'FRIMESA EDITADA');
  assert.equal(recoveredMapping.texts.category, 'NATA');
  assert.equal(recoveredMapping.texts.packaging, '300G');
});

test('Meus Cartazes: pastas organizadas por tamanho e finalidade (Pequenos, FLV Médio, Médio, A4, A3 Açougue, Externos, Vencimentos e Destaques)', async () => {
  const {
    STANDARD_LIBRARY_FOLDERS,
    getMissingStandardFolders,
    sortLibraryFolders,
  } = await import('../src/features/cartazes/folders');
  const { detectPsdPaperFormat } = await import('../src/features/ofertas/service');

  const expectedNames = [
    'Pequenos (A6)',
    'FLV Médio (A5)',
    'Cartaz Médio (A5)',
    'Cartaz A4',
    'Cartaz A3 Açougue',
    'Externos Gerais',
    'Vencimentos',
    'Destaques',
    'Caixas',
  ];
  assert.deepEqual(STANDARD_LIBRARY_FOLDERS.map(f => f.name), expectedNames);

  // Ordenação mantém sequência lógica por tamanho + subpastas agrupadas + pastas personalizadas em A-Z
  const root = 'C:\\Skalee\\Cartazes';
  const shuffledEntries: Entry[] = [
    { name: 'Zebra', path: `${root}\\Zebra`, folder: true },
    { name: 'Caixas', path: `${root}\\Caixas`, folder: true },
    { name: 'Destaques', path: `${root}\\Destaques`, folder: true },
    { name: 'Cartaz A4', path: `${root}\\Cartaz A4`, folder: true },
    { name: 'Sub B', path: `${root}\\Cartaz A4\\Sub B`, folder: true },
    { name: 'Sub A', path: `${root}\\Cartaz A4\\Sub A`, folder: true },
    { name: 'Pequenos (A6)', path: `${root}\\Pequenos (A6)`, folder: true },
    { name: 'Avulso', path: `${root}\\Avulso`, folder: true },
    { name: 'Vencimentos', path: `${root}\\Vencimentos`, folder: true },
    { name: 'FLV Médio (A5)', path: `${root}\\FLV Médio (A5)`, folder: true },
  ];
  const sorted = sortLibraryFolders(shuffledEntries, root);
  assert.deepEqual(
    sorted.map(e => e.name),
    ['Pequenos (A6)', 'FLV Médio (A5)', 'Cartaz A4', 'Sub A', 'Sub B', 'Vencimentos', 'Destaques', 'Caixas', 'Avulso', 'Zebra']
  );

  // Detecta pastas padrão faltantes ignorando caixa e acentos
  const partialEntries: Entry[] = [
    { name: 'pequenos (a6)', path: `${root}\\pequenos (a6)`, folder: true },
    { name: 'flv medio (a5)', path: `${root}\\flv medio (a5)`, folder: true },
  ];
  const missing = getMissingStandardFolders(partialEntries, root);
  assert.equal(missing.length, 7);
  assert.equal(missing.some(m => m.name === 'Pequenos (A6)'), false);
  assert.equal(missing.some(m => m.name === 'FLV Médio (A5)'), false);
  assert.equal(missing.some(m => m.name === 'Vencimentos'), true);
  assert.equal(missing.some(m => m.name === 'Destaques'), true);
  assert.equal(missing.some(m => m.name === 'Caixas'), true);

  // Detecção de formato por pasta funciona com os novos nomes padrão
  assert.equal(detectPsdPaperFormat(`${root}\\Pequenos (A6)\\feijao.psd`), 'A6');
  assert.equal(detectPsdPaperFormat(`${root}\\FLV Médio (A5)\\repolho.psd`), 'A5');
  assert.equal(detectPsdPaperFormat(`${root}\\Cartaz Médio (A5)\\cerveja.psd`), 'A5');
  assert.equal(detectPsdPaperFormat(`${root}\\Cartaz A4\\arroz.psd`), 'A4');
  assert.equal(detectPsdPaperFormat(`${root}\\Cartaz A3 Açougue\\picanha.psd`), 'A3');
  assert.equal(detectPsdPaperFormat(`${root}\\Externos Gerais\\guarana.psd`), 'expositor-a3-2x2');

  // Renderização da aba Meus Cartazes exibe botão de criação quando faltam pastas padrão e o oculta quando todas existem
  const htmlPartial = renderToStaticMarkup(
    <Library
      data={{ root, entries: partialEntries }}
      open={async () => {}}
      newDocument={async () => {}}
      run={() => {}}
      refresh={async () => {}}
      relocated={() => {}}
      removed={() => {}}
    />
  );
  assert.ok(htmlPartial.includes('Criar pastas por tamanho (7)'));

  const fullEntries: Entry[] = expectedNames.map(name => ({
    name,
    path: `${root}\\${name}`,
    folder: true,
  }));
  const htmlFull = renderToStaticMarkup(
    <Library
      data={{ root, entries: fullEntries }}
      open={async () => {}}
      newDocument={async () => {}}
      run={() => {}}
      refresh={async () => {}}
      relocated={() => {}}
      removed={() => {}}
    />
  );
  assert.equal(htmlFull.includes('Criar pastas por tamanho'), false);
  for (const name of expectedNames) {
    assert.ok(htmlFull.includes(name), `Deve exibir pasta "${name}" na lateral`);
  }
});

test('Modo Destaque: isQuickEditNoAutoSaveModel desativa auto-save em Destaque e Vencimento e preserva Oferta/Caixa', async () => {
  const { isQuickEditNoAutoSaveModel, getPosterModel } = await import('../src/features/psd/templateService');

  assert.equal(isQuickEditNoAutoSaveModel('destaque'), true);
  assert.equal(isQuickEditNoAutoSaveModel('vencimento'), true);
  assert.equal(isQuickEditNoAutoSaveModel('oferta'), false);
  assert.equal(isQuickEditNoAutoSaveModel('caixa'), false);
  assert.equal(isQuickEditNoAutoSaveModel('scantech'), false);

  // Reconhece posterModel === 'destaque' em cartazes clássicos e importados
  const classicDestaque = createDocument();
  classicDestaque.product.posterModel = 'destaque';
  assert.equal(getPosterModel(classicDestaque), 'destaque');

  const importedDestaque = createDocument();
  const art = importedArtwork();
  art.posterModel = 'destaque';
  importedDestaque.layout = { template: 'imported-psd', paper: 'A5', orientation: 'portrait', artwork: art };
  assert.equal(getPosterModel(importedDestaque), 'destaque');
});

test('Modo Destaque: createOfficialDocument e switchPosterModel preservam Destaque e permitem combinar Caixa Fechada', async () => {
  const { createOfficialDocument, switchPosterModel, getPosterModel } = await import('../src/features/psd/templateService');

  const destaqueDoc = await createOfficialDocument('destaque', {
    name: 'CAFÉ PILÃO 500G',
    priceCents: 1899,
  });
  assert.equal(getPosterModel(destaqueDoc), 'destaque');
  assert.equal(destaqueDoc.product.posterModel, 'destaque');
  assert.equal(destaqueDoc.product.hasBoxPrice, false);
  assert.equal(destaqueDoc.layout.template, 'imported-psd');
  if (destaqueDoc.layout.template === 'imported-psd') {
    assert.equal(destaqueDoc.layout.artwork.posterModel, 'destaque');
  }

  // Trocar de Caixa Fechada para Destaque preserva hasBoxPrice=true
  const caixaDoc = await createOfficialDocument('caixa');
  assert.equal(caixaDoc.product.hasBoxPrice, true);
  const destaqueComCaixa = await switchPosterModel(caixaDoc, 'destaque');
  assert.equal(getPosterModel(destaqueComCaixa), 'destaque');
  assert.equal(destaqueComCaixa.product.hasBoxPrice, true);

  // Trocar de Oferta Normal para Destaque mantém hasBoxPrice=false
  const ofertaDoc = await createOfficialDocument('oferta');
  const destaqueUnitario = await switchPosterModel(ofertaDoc, 'destaque');
  assert.equal(getPosterModel(destaqueUnitario), 'destaque');
  assert.equal(destaqueUnitario.product.hasBoxPrice, false);
});

test('Modo Destaque: getDestaqueLayoutTransform sobe textos para o topo, amplia o preço e atualiza hit-test/bounds', async () => {
  const {
    getDestaqueLayoutTransform,
    getPartLayoutTransform,
    getEffectivePartBoundsInArtwork,
    getPartsIntersectingRect,
  } = await import('../src/components/editor/importedRenderer');

  const baseArt: ImportedArtwork = {
    ...importedArtwork(),
    posterModel: 'destaque',
    canvas: { width: 886, height: 1260, resolutionPpi: 150, fit: 'contain' },
    templateParts: [
      {
        layerId: 'cat',
        role: 'category',
        originalText: 'MERCEARIA',
        bounds: { left: 220, top: 340, right: 666, bottom: 390 },
        fontSize: 42,
        fontFamily: 'Arial',
        color: '#000000',
        alignment: 'center',
      },
      {
        layerId: 'title',
        role: 'title',
        originalText: 'ARROZ CAMIL',
        bounds: { left: 100, top: 400, right: 786, bottom: 485 },
        fontSize: 80,
        fontFamily: 'Arial',
        color: '#000000',
        alignment: 'center',
      },
      {
        layerId: 'comp',
        role: 'complement',
        originalText: 'TIPO 1',
        bounds: { left: 240, top: 490, right: 646, bottom: 535 },
        fontSize: 38,
        fontFamily: 'Arial',
        color: '#000000',
        alignment: 'center',
      },
      {
        layerId: 'pack',
        role: 'packaging',
        originalText: '5KG',
        bounds: { left: 600, top: 820, right: 730, bottom: 890 },
        fontSize: 55,
        fontFamily: 'Arial',
        color: '#000000',
        alignment: 'left',
      },
    ],
    priceParts: [
      {
        layerId: 'whole',
        role: 'whole',
        originalText: '24',
        bounds: { left: 140, top: 610, right: 560, bottom: 1020 },
        fontSize: 390,
        fontFamily: 'Zullia',
        color: '#ff0000',
        alignment: 'right',
      },
      {
        layerId: 'frac',
        role: 'fraction',
        originalText: '90',
        bounds: { left: 580, top: 620, right: 740, bottom: 800 },
        fontSize: 180,
        fontFamily: 'Zullia',
        color: '#ff0000',
        alignment: 'left',
      },
    ],
  };

  // 1. Modo Destaque unitário: textos sobem para ~6,5% do topo e preço amplia (scale > 1) dentro das margens
  const unitTx = getDestaqueLayoutTransform(baseArt, false);
  assert.ok(unitTx, 'Deve calcular transformação de Destaque');
  assert.ok(unitTx.topShiftY < -200, `Textos devem subir para o topo (shift=${unitTx.topShiftY})`);
  assert.equal(unitTx.topTransform.scale, 1);
  assert.ok(unitTx.priceTransform.scale > 1.05, `Preço unitário deve ampliar no Destaque (scale=${unitTx.priceTransform.scale})`);

  const catPart = baseArt.templateParts![0];
  const wholePart = baseArt.priceParts[0];
  const packPart = baseArt.templateParts![3];

  const catEff = getEffectivePartBoundsInArtwork(catPart, baseArt, false);
  assert.ok(Math.abs(catEff.top - Math.round(1260 * 0.065)) <= 2, 'Categoria deve iniciar próxima ao topo (~6,5%)');

  const wholeEff = getEffectivePartBoundsInArtwork(wholePart, baseArt, false);
  assert.ok(wholeEff.left >= 0 && wholeEff.right <= 886, 'Preço ampliado não pode vazar horizontalmente');
  assert.ok(wholeEff.bottom <= 1260, 'Preço ampliado não pode vazar na base');
  assert.ok(
    (wholeEff.right - wholeEff.left) > (wholePart.bounds.right - wholePart.bounds.left),
    'Largura efetiva do preço deve refletir ampliação do Modo Destaque'
  );

  // Hit-test / seleção por arraste encontra a categoria no topo e a gramagem ampliada no preço
  const allParts = [...baseArt.priceParts, ...baseArt.templateParts!];
  const hitTop = getPartsIntersectingRect(
    allParts,
    { left: catEff.left + 10, top: catEff.top + 5, right: catEff.left + 30, bottom: catEff.top + 20 },
    baseArt,
    false
  );
  assert.ok(hitTop.some(p => p.role === 'category'), 'Hit-test deve selecionar categoria na nova posição superior');

  const packEff = getEffectivePartBoundsInArtwork(packPart, baseArt, false);
  const hitPack = getPartsIntersectingRect(
    allParts,
    { left: packEff.left + 5, top: packEff.top + 5, right: packEff.left + 20, bottom: packEff.top + 20 },
    baseArt,
    false
  );
  assert.ok(hitPack.some(p => p.role === 'packaging'), 'Hit-test deve selecionar gramagem ampliada no Modo Destaque');

  // 2. Modo Destaque com Caixa Fechada ativada: mantém textos no topo e encaixa preço acima da faixa da caixa (82,1%)
  const caixaTx = getDestaqueLayoutTransform(baseArt, true);
  assert.ok(caixaTx);
  assert.equal(caixaTx.topShiftY, unitTx.topShiftY);
  const wholeCaixaEff = getEffectivePartBoundsInArtwork(wholePart, baseArt, true);
  const boxDividerY = Math.round(1260 * 0.821);
  assert.ok(wholeCaixaEff.bottom <= boxDividerY, `Preço no Destaque+Caixa deve ficar acima da divisória (${wholeCaixaEff.bottom} <= ${boxDividerY})`);
  assert.ok(
    getPartLayoutTransform(wholePart, baseArt, true)!.scale > 0.64,
    'Destaque+Caixa deve aproveitar o espaço superior para manter preço maior que Caixa tradicional (0.64)'
  );
});

test('Modo Destaque: App renderiza botão + Destaque, seletor Destaque e prévia clássica aplica classe poster-destaque', async () => {
  const appModule = await import('../src/App');
  const html = renderToStaticMarkup(<appModule.default />);
  assert.ok(html.includes('+ Destaque'), 'Barra superior deve exibir botão + Destaque');
  assert.ok(html.includes('Destaque'), 'Seletor de Modelo de Layout deve exibir opção Destaque');

  const classicDoc = createDocument();
  classicDoc.product.posterModel = 'destaque';
  const poster = posterFromDocument(classicDoc);
  assert.equal(poster.posterModel, 'destaque');
  const classicHtml = renderToStaticMarkup(<PosterView poster={poster} />);
  assert.ok(classicHtml.includes('poster-destaque'), 'Cartaz clássico em Modo Destaque deve aplicar classe poster-destaque');
});

test('PosterThumbnail: chave de cache muda ao criar/salvar novo F7 a partir de um modelo PSD existente', async () => {
  const { buildPosterThumbnailCacheKey, PosterThumbnail, clearPosterThumbnailCache } = await import(
    '../src/components/library/PosterThumbnail'
  );
  clearPosterThumbnailCache();

  const art = importedArtwork();
  const baseDoc = createDocument();
  baseDoc.product = {
    name: 'FRIMESA',
    complement: 'TRADICIONAL',
    category: 'NATA',
    priceCents: 1097,
    unit: '300G',
    productCode: '11111',
    validityText: '28/10',
  };
  baseDoc.layout = { template: 'imported-psd', paper: 'A5', orientation: 'portrait', artwork: art };

  // Novo F7 salvo usando o mesmo modelo PSD (mesmo sha256 e mesmo originalPreview antigo)
  const newF7Doc = duplicate(baseDoc);
  newF7Doc.product = {
    ...newF7Doc.product,
    name: 'SADIA',
    complement: 'CALABRESA',
    category: 'LASANHA',
    priceCents: 1497,
    unit: '600G',
    productCode: '48113',
    validityText: '16/12',
  };

  const keyBase = buildPosterThumbnailCacheKey(posterFromDocument(baseDoc), 300);
  const keyNewF7 = buildPosterThumbnailCacheKey(posterFromDocument(newF7Doc), 300);
  assert.notEqual(keyBase, keyNewF7, 'Miniatura de novo F7 derivado do mesmo PSD deve gerar chave distinta');

  // Mudar apenas validade, modelo Destaque ou ajuste de camada também invalida a chave
  const destaqueDoc = duplicate(newF7Doc);
  if (destaqueDoc.layout.template === 'imported-psd') {
    destaqueDoc.layout.artwork = { ...destaqueDoc.layout.artwork, posterModel: 'destaque' };
  }
  assert.notEqual(
    keyNewF7,
    buildPosterThumbnailCacheKey(posterFromDocument(destaqueDoc), 300),
    'Trocar para Modo Destaque deve gerar nova chave de miniatura'
  );

  const html = renderToStaticMarkup(<PosterThumbnail document={newF7Doc} className="sk-lib-thumb-img" />);
  assert.ok(html.includes('SADIA'), 'PosterThumbnail deve renderizar alt com o nome atualizado do produto');
});

test('EditorQuickSearch: busca instantânea na biblioteca por F7, acentos, múltiplos termos e barra renderizada no Editor', async () => {
  const { searchLibraryCartazes, extractRelativeFolderLabel } = await import(
    '../src/components/editor/EditorQuickSearch'
  );
  const appModule = await import('../src/App');

  const root = 'C:\\Skalee\\Cartazes';
  const doc1 = createDocument();
  doc1.product = {
    name: 'LASANHA SADIA',
    complement: 'CALABRESA',
    category: 'CONGELADOS',
    priceCents: 1497,
    unit: '600G',
    productCode: '48113',
  };
  const doc2 = createDocument();
  doc2.product = {
    name: 'LINGUIÇA SADIA',
    complement: 'SUÍNA',
    category: 'AÇOUGUE',
    priceCents: 1599,
    unit: 'KG',
    productCode: '29245',
  };
  const doc3 = createDocument();
  doc3.product = {
    name: 'CAFÉ PILÃO',
    complement: 'EXTRA FORTE',
    category: 'MERCEARIA',
    priceCents: 1899,
    unit: '500G',
    productCode: '481139',
  };

  const entries: Entry[] = [
    { name: 'lasanha-sadia.skcartaz', path: `${root}\\Vencimentos\\lasanha-sadia.skcartaz`, folder: false, content: serialize(doc1) },
    { name: 'linguica-sadia.skcartaz', path: `${root}\\Cartaz A3 Açougue\\linguica-sadia.skcartaz`, folder: false, content: serialize(doc2) },
    { name: 'cafe-pilao.skcartaz', path: `${root}\\cafe-pilao.skcartaz`, folder: false, content: serialize(doc3) },
  ];
  const indexed = indexCartazes(entries);

  // Busca por F7 prioriza correspondência exata antes de prefixo
  const byF7 = searchLibraryCartazes(indexed, '48113');
  assert.equal(byF7.totalMatches, 2);
  assert.equal(byF7.items[0].document.product.name, 'LASANHA SADIA');
  assert.equal(byF7.items[1].document.product.name, 'CAFÉ PILÃO');

  // Busca sem acento e com múltiplos termos encontra produto por nome + complemento/gramagem
  const byMulti = searchLibraryCartazes(indexed, 'linguica suina');
  assert.equal(byMulti.totalMatches, 1);
  assert.equal(byMulti.items[0].document.product.name, 'LINGUIÇA SADIA');

  const byAccentFree = searchLibraryCartazes(indexed, 'cafe 500g');
  assert.equal(byAccentFree.totalMatches, 1);
  assert.equal(byAccentFree.items[0].document.product.name, 'CAFÉ PILÃO');

  // Extrai pasta relativa corretamente
  assert.equal(extractRelativeFolderLabel(`${root}\\Vencimentos\\lasanha-sadia.skcartaz`, root), 'Vencimentos');
  assert.equal(extractRelativeFolderLabel(`${root}\\cafe-pilao.skcartaz`, root), 'Principal');

  // Barra de busca rápida renderizada na barra de ferramentas do Editor com atalho F7
  const html = renderToStaticMarkup(<appModule.default />);
  assert.ok(html.includes('sk-editor-quick-search'), 'Editor deve renderizar barra de busca rápida');
  assert.ok(html.includes('>F7</kbd>'), 'Barra de busca rápida deve indicar o atalho F7');
});

test('switchPosterModel: alternar por Destaque, Vencimento e Caixa e voltar para Oferta preserva integralmente o PSD customizado (traço preto e ajustes)', async () => {
  const { switchPosterModel } = await import('../src/features/psd/templateService');
  const { artworkHasNativeVencimentoFooter, getPartLayoutTransform } = await import(
    '../src/components/editor/importedRenderer'
  );

  const customDividerBg = 'data:image/png;base64,CUSTOM_DIVIDER_LINE_PNG_DATA';
  const customArtwork: ImportedArtwork = {
    kind: 'imported-psd',
    compatibility: 'ready',
    source: {
      fileName: '6055-achocolatado-3-coracoes.psd',
      sha256: 'c'.repeat(64),
      sourcePath: 'C:\\Skalee\\6055-achocolatado-3-coracoes.psd',
    },
    canvas: { width: 886, height: 1240, resolutionPpi: 150, fit: 'contain' },
    staticBackground: customDividerBg,
    originalPreview: customDividerBg,
    priceParts: [
      { role: 'whole', layerId: 'p0', bounds: { left: 100, top: 650, right: 480, bottom: 1120 }, color: '#c74624' },
      { role: 'fraction', layerId: 'p1', bounds: { left: 500, top: 660, right: 760, bottom: 920 }, color: '#c74624' },
    ],
    templateParts: [
      { role: 'category', layerId: 't0', bounds: { left: 100, top: 260, right: 780, bottom: 340 }, color: '#000000' },
      {
        role: 'title',
        layerId: 't1',
        bounds: { left: 120, top: 360, right: 760, bottom: 440 },
        color: '#000000',
        adjustments: { dx: 19, dy: 0, scale: 0.68 },
      },
      { role: 'complement', layerId: 't2', bounds: { left: 200, top: 480, right: 680, bottom: 540 }, color: '#000000' },
    ],
    layers: [
      { id: 'bg', name: 'Rounded Rectangle 1', type: 'vector', visible: true, depth: 0, bounds: { left: 60, top: 452, right: 820, bottom: 468 } },
    ],
    warnings: [],
    isReferenceTemplate: true,
    posterModel: 'oferta',
  };

  let doc: Cartaz = {
    ...createDocument(),
    product: {
      name: '3 CORAÇÕES',
      complement: 'PACOTE',
      category: 'ACHOCOLATADO EM PÓ',
      unit: '700G',
      priceCents: 1695,
      productCode: '6055',
      posterModel: 'oferta',
    },
    layout: {
      template: 'imported-psd',
      paper: 'A6',
      orientation: 'portrait',
      artwork: customArtwork,
    },
  };

  // Ciclo completo: Oferta -> Destaque -> Vencimento -> Caixa -> Oferta
  doc = await switchPosterModel(doc, 'destaque');
  assert.equal(doc.layout.template, 'imported-psd');
  assert.equal(doc.layout.artwork.posterModel, 'destaque');
  assert.equal(doc.layout.artwork.staticBackground, customDividerBg);

  doc = await switchPosterModel(doc, 'vencimento');
  assert.equal(doc.layout.template, 'imported-psd');
  assert.equal(doc.layout.artwork.posterModel, 'vencimento');
  assert.equal(doc.layout.artwork.source.fileName, '6055-achocolatado-3-coracoes.psd');
  assert.equal(doc.layout.artwork.staticBackground, customDividerBg);
  assert.equal(artworkHasNativeVencimentoFooter(doc.layout.artwork), false);
  const vencTransform = getPartLayoutTransform({ role: 'whole' }, doc.layout.artwork, false);
  assert.ok(vencTransform && vencTransform.scale < 1, 'Preço deve ser adaptado acima do rodapé dinâmico de Vencimento');

  doc = await switchPosterModel(doc, 'caixa');
  assert.equal(doc.layout.template, 'imported-psd');
  assert.equal(doc.layout.artwork.posterModel, 'caixa');
  assert.equal(doc.layout.artwork.staticBackground, customDividerBg);

  doc = await switchPosterModel(doc, 'oferta');
  assert.equal(doc.layout.template, 'imported-psd');
  assert.equal(doc.layout.artwork.posterModel, 'oferta');
  assert.equal(doc.layout.artwork.source.fileName, '6055-achocolatado-3-coracoes.psd');
  assert.equal(doc.layout.artwork.staticBackground, customDividerBg);
  assert.deepEqual(
    doc.layout.artwork.templateParts?.find(p => p.role === 'title')?.adjustments,
    { dx: 19, dy: 0, scale: 0.68 }
  );
});

test('Histórico de salvamento: registra versões por documento, suprime duplicatas, deduplica assets PSD, limita a 25 e calcula diffs', async () => {
  const {
    clearDocumentSaveVersions,
    deleteSaveVersion,
    diffSaveVersionSummary,
    getInMemoryAssetCountForTests,
    listSaveVersions,
    recordSaveVersion,
    resetSaveHistoryForTests,
  } = await import('../src/features/cartazes/saveHistory');

  resetSaveHistoryForTests();

  const heavyBg = 'data:image/png;base64,' + 'Z'.repeat(8192);
  const docA: Cartaz = {
    ...createDocument(),
    id: 'doc-history-a',
    product: {
      name: 'CAFÉ PILÃO',
      complement: 'TRADICIONAL',
      unit: '500G',
      priceCents: 1899,
      productCode: '4401',
      posterModel: 'oferta',
    },
    layout: {
      template: 'imported-psd',
      paper: 'A6',
      orientation: 'portrait',
      artwork: {
        ...importedArtwork(),
        staticBackground: heavyBg,
        originalPreview: heavyBg,
      },
    },
  };

  const docB: Cartaz = {
    ...createDocument(),
    id: 'doc-history-b',
    product: {
      name: 'AÇÚCAR UNIÃO',
      complement: 'REFINADO',
      unit: '1KG',
      priceCents: 499,
      productCode: '4402',
    },
  };

  const pathA = 'C:\\Skalee\\Cartazes\\cafe-pilao.skcartaz';
  const pathAWinPrefix = '\\\\?\\c:/Skalee/Cartazes/cafe-pilao.skcartaz';
  const pathB = 'C:\\Skalee\\Cartazes\\acucar-uniao.skcartaz';

  // 1) Registro inicial sem caminho e posterior promoção com caminho
  const v1 = await recordSaveVersion(docA, null, 'manual');
  assert.ok(v1);
  // Mesmo conteúdo agora com caminho apenas vincula o caminho sem duplicar
  const dupWithPath = await recordSaveVersion(docA, pathA, 'manual');
  assert.equal(dupWithPath, null);

  // 2) Nova versão com preço e modelo alterados
  const docAEdited: Cartaz = {
    ...docA,
    product: { ...docA.product, priceCents: 1590, posterModel: 'destaque' },
    layout:
      docA.layout.template === 'imported-psd'
        ? {
            ...docA.layout,
            artwork: { ...docA.layout.artwork, posterModel: 'destaque' },
          }
        : docA.layout,
  };
  await new Promise(resolve => setTimeout(resolve, 5));
  const v2 = await recordSaveVersion(docAEdited, pathA, 'autosave');
  assert.ok(v2);

  // 3) Outro documento não mistura com docA
  await recordSaveVersion(docB, pathB, 'manual');

  // 4) Consulta usando caminho com prefixo \\?\ e barras invertidas normaliza corretamente
  const versionsA = await listSaveVersions('different-reopened-id', pathAWinPrefix);
  assert.equal(versionsA.length, 2);
  assert.equal(versionsA[0].summary.priceCents, 1590);
  assert.equal(versionsA[0].reason, 'autosave');
  assert.equal(versionsA[1].summary.priceCents, 1899);
  assert.equal(versionsA[1].reason, 'manual');

  // 5) Asset pesado deduplicado (1 único blob para 2 versões + staticBackground/originalPreview idênticos)
  assert.equal(getInMemoryAssetCountForTests(), 1);
  assert.equal(
    versionsA[1].document.layout.template === 'imported-psd'
      ? versionsA[1].document.layout.artwork.staticBackground
      : '',
    heavyBg,
    'Hidratação deve restaurar staticBackground integralmente'
  );

  // 6) Diff entre versão antiga (v1) e documento atual (docAEdited)
  const diffs = diffSaveVersionSummary(versionsA[1], docAEdited);
  assert.ok(diffs.some(d => d.includes('18,99')), `Esperava diff de preço, recebeu: ${diffs.join(', ')}`);
  assert.ok(diffs.some(d => d.includes('Oferta')), `Esperava diff de modelo, recebeu: ${diffs.join(', ')}`);
  assert.deepEqual(diffSaveVersionSummary(versionsA[0], docAEdited), []);

  // 7) Excluir uma versão individual e limpar todo o histórico do documento
  await deleteSaveVersion(versionsA[0].id);
  const afterSingleDelete = await listSaveVersions(docA.id, pathA);
  assert.equal(afterSingleDelete.length, 1);

  await clearDocumentSaveVersions(docA.id, pathA);
  assert.equal((await listSaveVersions(docA.id, pathA)).length, 0);
  assert.equal(getInMemoryAssetCountForTests(), 0, 'Limpeza deve coletar assets órfãos');
  // Doc B continua intacto
  assert.equal((await listSaveVersions(docB.id, pathB)).length, 1);

  // 8) Limite máximo de 25 versões por documento
  for (let i = 1; i <= 28; i++) {
    const nextDoc: Cartaz = {
      ...docB,
      product: { ...docB.product, priceCents: 100 + i },
    };
    await recordSaveVersion(nextDoc, pathB, 'manual');
  }
  const capped = await listSaveVersions(docB.id, pathB);
  assert.equal(capped.length, 25);

  resetSaveHistoryForTests();
});

test('SaveHistoryPanel renderiza lista de versões, diffs e ações de restauração sem sair do editor', async () => {
  const { SaveHistoryPanel } = await import('../src/components/editor/SaveHistoryPanel');
  const { recordSaveVersion, resetSaveHistoryForTests, listSaveVersions } = await import(
    '../src/features/cartazes/saveHistory'
  );

  resetSaveHistoryForTests();

  const docV1: Cartaz = {
    ...createDocument(),
    id: 'panel-doc-1',
    product: {
      name: 'LEITE INTEGRAL',
      complement: '1 LITRO',
      unit: 'UN',
      priceCents: 449,
      productCode: '1209',
    },
  };
  const docV2: Cartaz = {
    ...docV1,
    product: {
      ...docV1.product,
      priceCents: 399,
    },
  };

  await recordSaveVersion(docV1, 'C:\\Cartazes\\leite.skcartaz', 'opened');
  await new Promise(resolve => setTimeout(resolve, 5));
  await recordSaveVersion(docV2, 'C:\\Cartazes\\leite.skcartaz', 'manual');
  const versions = await listSaveVersions(docV2.id, 'C:\\Cartazes\\leite.skcartaz');

  const html = renderToStaticMarkup(
    <SaveHistoryPanel
      isOpen={true}
      onClose={() => {}}
      versions={versions}
      currentDocument={docV2}
      activePath="C:\\Cartazes\\leite.skcartaz"
      dirty={false}
      onRestoreVersion={() => {}}
      onDeleteVersion={() => {}}
      onClearHistory={() => {}}
      onSaveCurrentNow={() => {}}
    />
  );

  assert.match(html, /Histórico de Salvamento/);
  assert.match(html, /leite\.skcartaz/);
  assert.match(html, /Salvo manualmente/);
  assert.match(html, /Ao abrir/);
  assert.match(html, /Já está no editor/);
  assert.match(html, /Restaurar esta versão/);
  assert.match(html, /Preço era R\$ 4,49/);

  resetSaveHistoryForTests();
});

test('Rotação de camadas: normalização, snap 15°/magnético, bounds rotacionados, hit-test e alça circular', async () => {
  const {
    normalizeRotationDeg,
    snapRotationAngle,
    clampPartAdjustment,
    getEffectivePartBounds,
    isPointInPartBounds,
    getRotateHandleGeometry,
    computeGroupRotationAdjustments,
    computeGroupScaleAdjustments,
    computeGroupAxisScaleAdjustments,
  } = await import('../src/components/editor/importedRenderer');

  // Normalização no intervalo (-180, 180] e omissão quando 0
  assert.equal(normalizeRotationDeg(0), 0);
  assert.equal(normalizeRotationDeg(-0), 0);
  assert.equal(normalizeRotationDeg(370), 10);
  assert.equal(normalizeRotationDeg(-190), 170);
  assert.equal(normalizeRotationDeg(180), 180);
  assert.equal(normalizeRotationDeg(-180), 180);
  assert.equal(normalizeRotationDeg(45.26), 45.3);

  assert.equal('rotation' in clampPartAdjustment({ dx: 0, dy: 0, scale: 1, rotation: 0 }), false);
  assert.equal(clampPartAdjustment({ dx: 0, dy: 0, scale: 1, rotation: -15 }).rotation, -15);
  assert.equal(clampPartAdjustment({ dx: 0, dy: 0, scale: 1, rotation: 375 }).rotation, 15);

  // Snap com Shift (15°) e imã em 0° / ±90° / 180° (desativável com Alt)
  assert.deepEqual(snapRotationAngle(14, { snap15: true }), { angle: 15, snappedToCardinal: false });
  assert.deepEqual(snapRotationAngle(-88, { snap15: true }), { angle: -90, snappedToCardinal: true });
  assert.deepEqual(snapRotationAngle(1.8), { angle: 0, snappedToCardinal: true });
  assert.deepEqual(snapRotationAngle(88.2), { angle: 90, snappedToCardinal: true });
  assert.deepEqual(snapRotationAngle(1.8, { disableMagnetic: true }), { angle: 1.8, snappedToCardinal: false });

  // Bounds AABB rotacionados (retângulo 200x100 girado 90° vira 100x200 ao redor do centro 500, 500)
  const rectPart = {
    role: 'title' as const,
    layerId: 'layer-title',
    bounds: { left: 400, top: 450, right: 600, bottom: 550 },
    color: '#000000',
    adjustments: { dx: 0, dy: 0, scale: 1, rotation: 90 },
  };
  const rotatedBounds = getEffectivePartBounds(rectPart);
  assert.ok(Math.abs(rotatedBounds.left - 450) <= 1, `left esperado ~450, recebeu ${rotatedBounds.left}`);
  assert.ok(Math.abs(rotatedBounds.right - 550) <= 1, `right esperado ~550, recebeu ${rotatedBounds.right}`);
  assert.ok(Math.abs(rotatedBounds.top - 400) <= 1, `top esperado ~400, recebeu ${rotatedBounds.top}`);
  assert.ok(Math.abs(rotatedBounds.bottom - 600) <= 1, `bottom esperado ~600, recebeu ${rotatedBounds.bottom}`);

  // Hit-test no sistema rotacionado: ponto (500, 415) está DENTRO após girar 90°, enquanto (415, 500) fica FORA
  assert.equal(isPointInPartBounds({ x: 500, y: 415 }, rectPart, 0), true);
  assert.equal(isPointInPartBounds({ x: 415, y: 500 }, rectPart, 0), false);

  // Alça circular de rotação prefere base e inverte para o topo quando encosta na borda inferior
  const geomNormal = getRotateHandleGeometry({ left: 300, top: 300, right: 700, bottom: 500 }, 1000, 1400);
  assert.equal(geomNormal.placement, 'bottom');
  assert.ok(geomNormal.knobY > 500);
  const geomNearBottom = getRotateHandleGeometry({ left: 300, top: 1180, right: 700, bottom: 1385 }, 1000, 1400);
  assert.equal(geomNearBottom.placement, 'top');
  assert.ok(geomNearBottom.knobY < 1180);

  // Rotação individual e em grupo (órbita em torno do pivô) + preservação da rotação ao redimensionar grupo
  const p1 = {
    role: 'whole' as const,
    layerId: 'p1',
    bounds: { left: 100, top: 450, right: 200, bottom: 550 }, // centro (150, 500)
    color: '#000000',
    adjustments: { dx: 0, dy: 0, scale: 1, rotation: 0 },
  };
  const p2 = {
    role: 'fraction' as const,
    layerId: 'p2',
    bounds: { left: 300, top: 450, right: 400, bottom: 550 }, // centro (350, 500)
    color: '#000000',
    adjustments: { dx: 0, dy: 0, scale: 1, rotation: 10 },
  };
  const singleRot = computeGroupRotationAdjustments([p1], { 'whole:p1': clampPartAdjustment(p1.adjustments) }, 150, 500, -30);
  assert.equal(singleRot['whole:p1']?.rotation, -30);
  assert.equal(singleRot['whole:p1']?.dx, 0);
  assert.equal(singleRot['whole:p1']?.dy, 0);

  // Grupo girado +90° ao redor do pivô (250, 500): (150, 500) -> (250, 400), (350, 500) -> (250, 600)
  const initMap = {
    'whole:p1': clampPartAdjustment(p1.adjustments),
    'fraction:p2': clampPartAdjustment(p2.adjustments),
  };
  const groupRot = computeGroupRotationAdjustments([p1, p2], initMap, 250, 500, 90);
  assert.equal(groupRot['whole:p1']?.dx, 100);
  assert.equal(groupRot['whole:p1']?.dy, -100);
  assert.equal(groupRot['whole:p1']?.rotation, 90);
  assert.equal(groupRot['fraction:p2']?.dx, -100);
  assert.equal(groupRot['fraction:p2']?.dy, 100);
  assert.equal(groupRot['fraction:p2']?.rotation, 100);

  // Escala em grupo preserva a rotação existente
  const scaledGroup = computeGroupScaleAdjustments(
    [p1, p2],
    {
      'whole:p1': clampPartAdjustment(groupRot['whole:p1']),
      'fraction:p2': clampPartAdjustment(groupRot['fraction:p2']),
    },
    250,
    500,
    1.2
  );
  assert.equal(scaledGroup['whole:p1']?.rotation, 90);
  assert.equal(scaledGroup['fraction:p2']?.rotation, 100);

  const axisScaledGroup = computeGroupAxisScaleAdjustments(
    [p1, p2],
    {
      'whole:p1': clampPartAdjustment(groupRot['whole:p1']),
      'fraction:p2': clampPartAdjustment(groupRot['fraction:p2']),
    },
    250,
    500,
    1.1,
    0.9
  );
  assert.equal(axisScaledGroup['whole:p1']?.rotation, 90);
  assert.equal(axisScaledGroup['fraction:p2']?.rotation, 100);
});

test('Rotação de camadas: persiste em applyPartAdjustmentToDocument, exportação direta de PSD (idempotente) e UI do editor', async () => {
  const { applyPartAdjustmentToDocument } = await import('../src/hooks/useCartaz');
  const { extractLayerAdjustmentsFromArtwork, applyPartAdjustmentToPsdLayer } = await import(
    '../src/features/scantech/directExport'
  );

  // 1) Persistência no documento e remoção ao zerar
  const doc = createDocument();
  doc.layout = {
    template: 'imported-psd',
    paper: 'A6',
    orientation: 'portrait',
    artwork: importedArtwork(),
  };
  const wholePart = doc.layout.artwork.priceParts.find(p => p.role === 'whole')!;
  const partKey = `${wholePart.role}:${wholePart.layerId}`;

  const rotatedDoc = applyPartAdjustmentToDocument(doc, partKey, { dx: 0, dy: 0, scale: 1, rotation: -15 });
  assert.equal(rotatedDoc.layout.template, 'imported-psd');
  if (rotatedDoc.layout.template !== 'imported-psd') throw new Error('Esperava imported-psd');
  const updatedWhole = rotatedDoc.layout.artwork.priceParts.find(p => p.role === 'whole')!;
  assert.equal(updatedWhole.adjustments?.rotation, -15);

  const resetDoc = applyPartAdjustmentToDocument(rotatedDoc, partKey, { dx: 0, dy: 0, scale: 1, rotation: 0 });
  if (resetDoc.layout.template !== 'imported-psd') throw new Error('Esperava imported-psd');
  assert.equal(resetDoc.layout.artwork.priceParts.find(p => p.role === 'whole')?.adjustments, undefined);

  // 2) Extração e aplicação idempotente na matriz afim do PSD
  const specs = extractLayerAdjustmentsFromArtwork(rotatedDoc.layout.artwork);
  const wholeSpec = specs[wholePart.layerId!];
  assert.ok(wholeSpec, 'Esperava spec de ajuste extraído para camada rotacionada');
  assert.equal(wholeSpec.rotation, -15);

  const origTransform: [number, number, number, number, number, number] = [2, 0, 0, 2, 300, 700];
  const psdLayer: any = {
    name: '2',
    left: 200,
    top: 600,
    right: 400,
    bottom: 800,
    text: {
      text: '2',
      transform: [...origTransform],
      style: { fontSize: 100 },
    },
  };
  const specWithTransform = {
    ...wholeSpec,
    rotation: 90,
    origBounds: { left: 200, top: 600, right: 400, bottom: 800 },
    origTransform,
  };

  assert.equal(applyPartAdjustmentToPsdLayer(psdLayer, specWithTransform, false), true);
  const firstPass = [...psdLayer.text.transform];
  // 90° aplicado em [2, 0, 0, 2, 300, 700] -> [0, 2, -2, 0, 300, 700]
  assert.ok(Math.abs(firstPass[0] - 0) < 0.001);
  assert.ok(Math.abs(firstPass[1] - 2) < 0.001);
  assert.ok(Math.abs(firstPass[2] - -2) < 0.001);
  assert.ok(Math.abs(firstPass[3] - 0) < 0.001);
  assert.ok(Math.abs(firstPass[4] - 300) < 0.001);
  assert.ok(Math.abs(firstPass[5] - 700) < 0.001);

  // Idempotência: chamar novamente com o mesmo spec mantém exatamente a mesma matriz
  applyPartAdjustmentToPsdLayer(psdLayer, specWithTransform, false);
  for (let i = 0; i < 6; i++) {
    assert.ok(Math.abs(psdLayer.text.transform[i] - firstPass[i]) < 0.001);
  }

  // 3) Presença do controle numérico Rot (°) no App.tsx e modo rotate no PosterView.tsx
  const appSrc = readFileSync('src/App.tsx', 'utf8');
  const posterViewSrc = readFileSync('src/components/editor/PosterView.tsx', 'utf8');
  assert.match(appSrc, /<span>Rot<\/span>/);
  assert.match(appSrc, /computeGroupRotationAdjustments/);
  assert.match(posterViewSrc, /mode:\s*'rotate'/);
  assert.match(posterViewSrc, /getRotateHandleGeometry/);
});

test('Valores com caixa: composeStatic aplica dropShadow nas camadas nativas da caixa e drawBoxPriceSection desenha sombra sólida em coordenadas da arte', async () => {
  // 1) Verifica que composeStatic (em buildArtwork) aplica dropShadow ao renderizar camadas nativas de preço da caixa
  const shadowCalls: Array<{
    shadowColor: string;
    shadowOffsetX: number;
    shadowOffsetY: number;
    shadowBlur: number;
    kind: 'image' | 'rect' | 'text';
  }> = [];

  const origCreateElement = document.createElement.bind(document);
  (document as any).createElement = () => {
      const state = {
        fillStyle: '#000000',
        shadowColor: 'transparent',
        shadowOffsetX: 0,
        shadowOffsetY: 0,
        shadowBlur: 0,
        globalAlpha: 1,
        globalCompositeOperation: 'source-over',
      };
      const stack: Array<typeof state> = [];
      return {
        width: 0,
        height: 0,
        getContext: () => ({
          get fillStyle() { return state.fillStyle; },
          set fillStyle(v: string) { state.fillStyle = v; },
          get shadowColor() { return state.shadowColor; },
          set shadowColor(v: string) { state.shadowColor = v; },
          get shadowOffsetX() { return state.shadowOffsetX; },
          set shadowOffsetX(v: number) { state.shadowOffsetX = v; },
          get shadowOffsetY() { return state.shadowOffsetY; },
          set shadowOffsetY(v: number) { state.shadowOffsetY = v; },
          get shadowBlur() { return state.shadowBlur; },
          set shadowBlur(v: number) { state.shadowBlur = v; },
          get globalAlpha() { return state.globalAlpha; },
          set globalAlpha(v: number) { state.globalAlpha = v; },
          get globalCompositeOperation() { return state.globalCompositeOperation; },
          set globalCompositeOperation(v: string) { state.globalCompositeOperation = v; },
          save() { stack.push({ ...state }); },
          restore() {
            const prev = stack.pop();
            if (prev) Object.assign(state, prev);
          },
          fillRect() {
            if (state.shadowOffsetX !== 0 || state.shadowOffsetY !== 0) {
              shadowCalls.push({
                shadowColor: state.shadowColor,
                shadowOffsetX: state.shadowOffsetX,
                shadowOffsetY: state.shadowOffsetY,
                shadowBlur: state.shadowBlur,
                kind: 'rect',
              });
            }
          },
          drawImage() {
            if (state.shadowOffsetX !== 0 || state.shadowOffsetY !== 0) {
              shadowCalls.push({
                shadowColor: state.shadowColor,
                shadowOffsetX: state.shadowOffsetX,
                shadowOffsetY: state.shadowOffsetY,
                shadowBlur: state.shadowBlur,
                kind: 'image',
              });
            }
          },
          transform() {},
          strokeText() {},
          fillText() {
            if (state.shadowOffsetX !== 0 || state.shadowOffsetY !== 0) {
              shadowCalls.push({
                shadowColor: state.shadowColor,
                shadowOffsetX: state.shadowOffsetX,
                shadowOffsetY: state.shadowOffsetY,
                shadowBlur: state.shadowBlur,
                kind: 'text',
              });
            }
          },
        }),
        toDataURL: () => pixel,
      };
  };

  try {
    const unitWholeLayer: any = {
      name: '3',
      left: 150,
      top: 500,
      right: 450,
      bottom: 900,
      text: { text: '3', style: { font: { name: 'Zullia' }, fontSize: 180, fillColor: { r: 215, g: 37, b: 2 } } },
    };
    const unitFracLayer: any = {
      name: '49',
      left: 500,
      top: 520,
      right: 780,
      bottom: 720,
      text: { text: '49', style: { font: { name: 'Zullia' }, fontSize: 90, fillColor: { r: 215, g: 37, b: 2 } } },
    };
    const boxWholeLayer: any = {
      name: '52',
      left: 520,
      top: 1050,
      right: 680,
      bottom: 1200,
      canvas: { width: 160, height: 150 },
      effects: {
        dropShadow: [
          { enabled: true, angle: 120, distance: { value: 9, units: 'Pixels' }, size: { value: 2, units: 'Pixels' }, opacity: 1, color: { r: 0, g: 0, b: 0 } },
        ],
      },
      text: { text: '52', style: { font: { name: 'Zullia' }, fontSize: 70, fillColor: { r: 215, g: 37, b: 2 } } },
    };
    const boxBarLayer: any = {
      name: 'Rectangle 3 cópia 2',
      left: 700,
      top: 1130,
      right: 810,
      bottom: 1142,
      vectorFill: { type: 'color', color: { r: 215, g: 37, b: 2 } },
      effects: {
        dropShadow: [
          { enabled: true, angle: 120, distance: { value: 6, units: 'Pixels' }, size: { value: 2, units: 'Pixels' }, opacity: 1, color: { r: 0, g: 0, b: 0 } },
        ],
      },
    };
    const analysis: PsdAnalysis = {
      fileName: 'cerveja_caixa.psd',
      hash: 'c'.repeat(64),
      width: 900,
      height: 1260,
      resolutionPpi: 150,
      originalPreview: pixel,
      layers: [
        { id: '0', name: '3', type: 'text', visible: true, depth: 0, text: '3', font: 'Zullia', bounds: { left: 150, top: 500, right: 450, bottom: 900 } },
        { id: '1', name: '49', type: 'text', visible: true, depth: 0, text: '49', font: 'Zullia', bounds: { left: 500, top: 520, right: 780, bottom: 720 } },
        { id: '2', name: '52', type: 'text', visible: true, depth: 0, text: '52', font: 'Zullia', bounds: { left: 520, top: 1050, right: 680, bottom: 1200 } },
        { id: '3', name: 'Rectangle 3 cópia 2', type: 'vector', visible: true, depth: 0, bounds: { left: 700, top: 1130, right: 810, bottom: 1142 } },
      ],
      suggested: { whole: '0', fraction: '1' },
      metadata: { name: 'CERVEJA', complement: '', unit: 'UN', price: '3,49', validityText: '' },
      warnings: [],
      psd: { width: 900, height: 1260, children: [unitWholeLayer, unitFracLayer, boxWholeLayer, boxBarLayer] } as any,
      runtime: new Map([
        ['0', unitWholeLayer],
        ['1', unitFracLayer],
        ['2', boxWholeLayer],
        ['3', boxBarLayer],
      ]),
    };

    buildArtwork(analysis, { whole: '0', fraction: '1' }, {});
    const imageShadow = shadowCalls.find(c => c.kind === 'image');
    const rectShadow = shadowCalls.find(c => c.kind === 'rect');
    assert.ok(imageShadow, 'Camada nativa de valor da caixa (52) deve receber dropShadow em composeStatic');
    assert.equal(imageShadow.shadowColor, '#000000');
    assert.ok(imageShadow.shadowOffsetX > 3 && imageShadow.shadowOffsetY > 6);
    assert.ok(rectShadow, 'Traço vermelho da caixa (Rectangle 3 cópia 2) deve receber dropShadow em composeStatic');
    assert.equal(rectShadow.shadowColor, '#000000');
  } finally {
    (document as any).createElement = origCreateElement;
  }

  // 2) Verifica que drawBoxPriceSection (caixa dinâmica em drawImported) desenha Pass 1 sombra sólida (#000000) + Pass 2 frente
  const fillTextCalls: Array<{ text: string; x: number; y: number; fillStyle: string }> = [];
  const fillRectCalls: Array<{ x: number; y: number; w: number; h: number; fillStyle: string }> = [];
  const origImage = (globalThis as any).Image;
  (globalThis as any).Image = class FakeImage {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    set src(_v: string) {
      queueMicrotask(() => this.onload?.());
    }
  };
  try {
    const state = { fillStyle: '#000000' };
    const stack: Array<typeof state> = [];
    const mockCanvas: any = {
      width: 900,
      height: 1260,
      classList: { add() {} },
      getContext: () => ({
        get fillStyle() { return state.fillStyle; },
        set fillStyle(v: string) { state.fillStyle = v; },
        save() { stack.push({ ...state }); },
        restore() {
          const prev = stack.pop();
          if (prev) Object.assign(state, prev);
        },
        translate() {},
        scale() {},
        transform() {},
        rotate() {},
        drawImage() {},
        strokeText() {},
        measureText(t: string) { return { width: t.length * 42 }; },
        fillRect(x: number, y: number, w: number, h: number) {
          fillRectCalls.push({ x, y, w, h, fillStyle: state.fillStyle });
        },
        fillText(text: string, x: number, y: number) {
          fillTextCalls.push({ text, x, y, fillStyle: state.fillStyle });
        },
      }),
    };

    const art = importedArtwork();
    await drawImported(mockCanvas, art, '3,49', 900, 1260, '', {
      hasBoxPrice: true,
      boxQuantity: 15,
      boxUnitLabel: 'UND.',
      boxPrice: '52,35',
    });

    const boxWholeDraws = fillTextCalls.filter(c => c.text === '52');
    assert.equal(boxWholeDraws.length, 2, 'Inteiro da caixa (52) deve ter Pass 1 sombra + Pass 2 preenchimento');
    assert.equal(boxWholeDraws[0].fillStyle, '#000000');
    assert.ok(boxWholeDraws[0].x > boxWholeDraws[1].x && boxWholeDraws[0].y > boxWholeDraws[1].y);

    const boxFracDraws = fillTextCalls.filter(c => c.text === '35');
    assert.equal(boxFracDraws.length, 2, 'Centavos da caixa (35) deve ter Pass 1 sombra + Pass 2 preenchimento');
    assert.equal(boxFracDraws[0].fillStyle, '#000000');
    assert.ok(boxFracDraws[0].x > boxFracDraws[1].x && boxFracDraws[0].y > boxFracDraws[1].y);

    // Traço sublinhado dos centavos da caixa: Pass 1 sombra (#000000) deslocada + Pass 2 barra colorida
    const shadowRuleIdx = fillRectCalls.findIndex((r, idx) => {
      const next = fillRectCalls[idx + 1];
      return (
        next &&
        r.fillStyle === '#000000' &&
        next.fillStyle !== '#000000' &&
        Math.abs(r.w - next.w) < 0.01 &&
        Math.abs(r.h - next.h) < 0.01 &&
        r.x > next.x &&
        r.y > next.y
      );
    });
    assert.ok(shadowRuleIdx >= 0, 'Traço sublinhado dos centavos da caixa deve ter sombra sólida deslocada');
  } finally {
    (globalThis as any).Image = origImage;
  }
});

test('Salvar Como: sugere nome começando pela descrição do produto/PSD e deixa o F7 por último', async () => {
  const { buildSuggestedSaveFileName } = await import('../src/hooks/useCartaz');

  // 1) Categoria específica + Nome + Complemento + F7 -> descrição na frente, F7 por último
  const docCerveja = createDocument();
  docCerveja.product = {
    category: 'CERVEJA',
    name: 'ANTARCTICA',
    complement: 'ORIGINAL / LATA - 269ML',
    unit: 'UN',
    priceCents: 349,
    productCode: '48113',
  };
  assert.equal(
    buildSuggestedSaveFileName(docCerveja),
    'cerveja-antarctica-original-lata-269ml-48113.psd'
  );

  // 2) Não duplica categoria quando o nome já começa com ela
  const docDupCat = createDocument();
  docDupCat.product = {
    category: 'CERVEJA',
    name: 'CERVEJA PETRA',
    complement: 'PURO MALTE',
    unit: 'UN',
    priceCents: 269,
    productCode: '15020',
  };
  assert.equal(buildSuggestedSaveFileName(docDupCat), 'cerveja-petra-puro-malte-15020.psd');

  // 3) Ignora categoria genérica padrão de template e mantém F7 no final
  const docGenerica = createDocument();
  docGenerica.product = {
    category: 'MERCEARIA',
    name: 'ARROZ TIO JOÃO',
    complement: 'TIPO 1 5KG',
    unit: 'PCT',
    priceCents: 1990,
    productCode: '0038340',
  };
  assert.equal(buildSuggestedSaveFileName(docGenerica), 'arroz-tio-joao-tipo-1-5kg-0038340.psd');

  // 4) Sem F7 gera apenas a descrição limpa do produto
  const docSemF7 = createDocument();
  docSemF7.product = {
    category: 'LINGUIÇA',
    name: 'SADIA SUINA',
    complement: '',
    unit: 'KG',
    priceCents: 1599,
    productCode: null,
  };
  assert.equal(buildSuggestedSaveFileName(docSemF7), 'linguica-sadia-suina.psd');
});

test('Edição por caixa: extrai as 7 camadas nativas de modelo_caixa.psd e habilita mover/escalar/rotacionar na caixa dinâmica', async () => {
  const { readFileSync } = await import('node:fs');
  const { resolve } = await import('node:path');
  const { analyzePsd, buildArtwork } = await import('../src/features/psd/importer');
  const {
    getEditableParts,
    getLockedGroupParts,
    getPartKey,
    VIRTUAL_BOX_LAYER_IDS,
  } = await import('../src/components/editor/importedRenderer');
  const { applyPartAdjustmentToDocument } = await import('../src/hooks/useCartaz');

  // 1) PSD nativo de caixa (modelo_caixa.psd) deve expor todas as 7 camadas da caixa como editáveis
  const caixaPath = resolve(process.cwd(), 'public/templates/modelo_caixa.psd');
  const caixaBuf = readFileSync(caixaPath);
  const caixaAb = caixaBuf.buffer.slice(caixaBuf.byteOffset, caixaBuf.byteOffset + caixaBuf.byteLength);
  const caixaAnalysis = await analyzePsd(caixaAb, 'modelo_caixa.psd', '/templates/modelo_caixa.psd');
  const caixaArtwork = buildArtwork(caixaAnalysis, caixaAnalysis.suggested, caixaAnalysis.templateSuggested);

  const nativeBoxRoles = new Set((caixaArtwork.boxParts ?? []).map(p => p.role));
  for (const role of ['boxDivider', 'boxLabel', 'boxQuantity', 'boxWhole', 'boxFraction', 'boxFractionRule', 'boxDecimal'] as const) {
    assert.ok(nativeBoxRoles.has(role), `modelo_caixa.psd deve expor camada nativa ${role}`);
  }

  const nativeEditable = getEditableParts(caixaArtwork, { hasBoxPrice: true, boxPrice: '32,28', boxQuantity: 12, boxUnitLabel: 'UND.' });
  const boxWholePart = nativeEditable.find(p => p.role === 'boxWhole');
  assert.ok(boxWholePart, 'boxWhole deve aparecer em getEditableParts');
  const lockedBoxGroup = getLockedGroupParts(nativeEditable, 'boxWhole');
  const lockedBoxRoles = new Set(lockedBoxGroup.map(p => p.role));
  assert.deepEqual(
    [...lockedBoxRoles].sort(),
    ['boxDecimal', 'boxFraction', 'boxFractionRule', 'boxWhole']
  );

  // 2) PSD de oferta com modo caixa dinâmico ativado deve expor as 7 camadas virtuais da caixa e persistir ajustes
  const ofertaPath = resolve(process.cwd(), 'public/templates/modelo_oferta.psd');
  const ofertaBuf = readFileSync(ofertaPath);
  const ofertaAb = ofertaBuf.buffer.slice(ofertaBuf.byteOffset, ofertaBuf.byteOffset + ofertaBuf.byteLength);
  const ofertaAnalysis = await analyzePsd(ofertaAb, 'modelo_oferta.psd', '/templates/modelo_oferta.psd');
  const ofertaArtwork = buildArtwork(ofertaAnalysis, ofertaAnalysis.suggested, ofertaAnalysis.templateSuggested);

  const dynamicCtx = {
    hasBoxPrice: true,
    boxPrice: '52,35',
    boxQuantity: 15,
    boxUnitLabel: 'UND.',
  };
  const dynEditable = getEditableParts(ofertaArtwork, dynamicCtx);
  const dynBoxWhole = dynEditable.find(p => p.role === 'boxWhole');
  const dynBoxQty = dynEditable.find(p => p.role === 'boxQuantity');
  assert.ok(dynBoxWhole && dynBoxWhole.layerId === VIRTUAL_BOX_LAYER_IDS.boxWhole);
  assert.ok(dynBoxQty && dynBoxQty.layerId === VIRTUAL_BOX_LAYER_IDS.boxQuantity);

  let doc = createDocument();
  doc = {
    ...doc,
    product: {
      ...doc.product,
      hasBoxPrice: true,
      boxPriceCents: 5235,
      boxQuantity: 15,
      boxUnitLabel: 'UND.',
    },
    layout: {
      template: 'imported-psd',
      paper: 'A5',
      orientation: 'portrait',
      artwork: ofertaArtwork,
    },
  };

  // Aplica movimento + escala + rotação em boxWhole e boxQuantity
  doc = applyPartAdjustmentToDocument(doc, getPartKey(dynBoxWhole), { dx: 24, dy: -16, scale: 1.15, rotation: 8 });
  doc = applyPartAdjustmentToDocument(doc, getPartKey(dynBoxQty), { dx: -18, dy: 12, scale: 1 });
  assert.equal(doc.layout.template, 'imported-psd');
  const updatedEditable = getEditableParts(doc.layout.artwork, dynamicCtx);
  const movedWhole = updatedEditable.find(p => p.role === 'boxWhole');
  const movedQty = updatedEditable.find(p => p.role === 'boxQuantity');
  assert.deepEqual(movedWhole?.adjustments, { dx: 24, dy: -16, scale: 1.15, rotation: 8 });
  assert.deepEqual(movedQty?.adjustments, { dx: -18, dy: 12, scale: 1 });

  // Reset geral limpa todos os ajustes virtuais de caixa
  const resetDoc = applyPartAdjustmentToDocument(doc, '*', null);
  assert.equal(resetDoc.layout.template, 'imported-psd');
  assert.equal(resetDoc.layout.artwork.boxParts, undefined);
});

test('Exportação PSD preserva ajustes manuais de posição/escala/rotação nos valores e textos da caixa', async () => {
  const { readFileSync } = await import('node:fs');
  const { resolve } = await import('node:path');
  const { readPsd } = await import('ag-psd');
  const { analyzePsd, buildArtwork } = await import('../src/features/psd/importer');
  const { VIRTUAL_BOX_LAYER_IDS } = await import('../src/components/editor/importedRenderer');
  const {
    exportDerivedPsdDirect,
    extractLayerAdjustmentsFromArtwork,
  } = await import('../src/features/scantech/directExport');
  const { applyPartAdjustmentToDocument } = await import('../src/hooks/useCartaz');

  const ofertaPath = resolve(process.cwd(), 'public/templates/modelo_oferta.psd');
  const ofertaBuf = readFileSync(ofertaPath);
  const ofertaAb = ofertaBuf.buffer.slice(ofertaBuf.byteOffset, ofertaBuf.byteOffset + ofertaBuf.byteLength);
  const analysis = await analyzePsd(ofertaAb, 'modelo_oferta.psd', '/templates/modelo_oferta.psd');
  const artwork = buildArtwork(analysis, analysis.suggested, analysis.templateSuggested);

  const memIo = () => {
    let written: Uint8Array | null = null;
    return {
      io: {
        readSourcePsd: async () => ofertaAb,
        writeOutputPsd: async (_out: string, _src: string, bytes: Uint8Array) => {
          written = bytes;
        },
      },
      getBytes: () => written,
    };
  };

  // Exportação base sem ajuste manual na caixa
  const baseStore = memIo();
  const baseRes = await exportDerivedPsdDirect(
    {
      sourcePsdBuffer: ofertaAb,
      outputPsdPath: 'base.psd',
      title: 'ANTARCTICA',
      whole: '3',
      fraction: '49',
      hasBoxPrice: true,
      boxQuantity: 15,
      boxUnitLabel: 'UND.',
      boxWhole: '52',
      boxFraction: '35',
      roles: {
        wholeLayerId: artwork.priceParts.find(p => p.role === 'whole')?.layerId,
        fractionLayerId: artwork.priceParts.find(p => p.role === 'fraction')?.layerId,
      },
    },
    baseStore.io
  );
  assert.equal(baseRes.ok, true);

  // Exportação com ajuste manual em boxWhole (+30, -20) e boxQuantity (-22, +14)
  let doc = createDocument();
  doc = {
    ...doc,
    product: { ...doc.product, hasBoxPrice: true, boxPriceCents: 5235, boxQuantity: 15, boxUnitLabel: 'UND.' },
    layout: { template: 'imported-psd', paper: 'A5', orientation: 'portrait', artwork },
  };
  doc = applyPartAdjustmentToDocument(doc, `boxWhole:${VIRTUAL_BOX_LAYER_IDS.boxWhole}`, { dx: 30, dy: -20, scale: 1 });
  doc = applyPartAdjustmentToDocument(doc, `boxQuantity:${VIRTUAL_BOX_LAYER_IDS.boxQuantity}`, { dx: -22, dy: 14, scale: 1 });

  const adjStore = memIo();
  const adjRes = await exportDerivedPsdDirect(
    {
      sourcePsdBuffer: ofertaAb,
      outputPsdPath: 'adj.psd',
      title: 'ANTARCTICA',
      whole: '3',
      fraction: '49',
      hasBoxPrice: true,
      boxQuantity: 15,
      boxUnitLabel: 'UND.',
      boxWhole: '52',
      boxFraction: '35',
      layerAdjustments: extractLayerAdjustmentsFromArtwork(doc.layout.template === 'imported-psd' ? doc.layout.artwork : null),
      roles: {
        wholeLayerId: artwork.priceParts.find(p => p.role === 'whole')?.layerId,
        fractionLayerId: artwork.priceParts.find(p => p.role === 'fraction')?.layerId,
      },
    },
    adjStore.io
  );
  assert.equal(adjRes.ok, true);

  const basePsd = readPsd(baseStore.getBytes()!.buffer as ArrayBuffer, { skipLayerImageData: true, skipCompositeImageData: true });
  const adjPsd = readPsd(adjStore.getBytes()!.buffer as ArrayBuffer, { skipLayerImageData: true, skipCompositeImageData: true });

  const baseBoxWhole = basePsd.children?.find(l => l.name === '46');
  const adjBoxWhole = adjPsd.children?.find(l => l.name === '46');
  assert.ok(baseBoxWhole?.text?.transform && adjBoxWhole?.text?.transform);
  // Expansão horizontal (regra 2026-12-11): a exportação BASE (sem ajuste
  // manual) expande o conjunto da caixa — a faixa é virtual e nasce dos
  // dados — enquanto a exportação COM ajuste em boxWhole tem a expansão
  // SUPRIMIDA por esse ajuste. A comparação do deslocamento manual, por
  // isso, desfaz a expansão da base em torno do pivô antes de conferir o
  // +30px do ajuste (antes da regra os dois lados coincidiam direto).
  const baseBoxExpansion = baseRes.expansion?.box;
  assert.ok(
    baseBoxExpansion && baseBoxExpansion.factor > 1,
    'exportação base deve expandir o conjunto da caixa (faixa virtual, dados novos)'
  );
  assert.equal(
    adjRes.expansion?.box.factor,
    1,
    'ajuste manual em boxWhole deve suprimir a expansão do conjunto da caixa'
  );
  const baseWholeEUnexpanded =
    baseBoxExpansion.pivotX +
    (baseBoxWhole.text.transform[4] - baseBoxExpansion.pivotX) / baseBoxExpansion.factor;
  assert.ok(
    Math.abs(adjBoxWhole.text.transform[4] - baseWholeEUnexpanded - 30) <= 2,
    'boxWhole deve deslocar +30px em X no PSD exportado'
  );
  assert.ok(
    Math.abs((adjBoxWhole.text.transform[5] - baseBoxWhole.text.transform[5]) - (-20)) <= 2,
    'boxWhole deve deslocar -20px em Y no PSD exportado'
  );

  const baseBoxQty = basePsd.children?.find(l => l.name?.includes('UND.'));
  const adjBoxQty = adjPsd.children?.find(l => l.name?.includes('UND.'));
  assert.ok(baseBoxQty?.text?.transform && adjBoxQty?.text?.transform);
  assert.ok(
    Math.abs((adjBoxQty.text.transform[4] - baseBoxQty.text.transform[4]) - (-22)) <= 2,
    'boxQuantity deve deslocar -22px em X no PSD exportado'
  );
  assert.ok(
    Math.abs((adjBoxQty.text.transform[5] - baseBoxQty.text.transform[5]) - 14) <= 2,
    'boxQuantity deve deslocar +14px em Y no PSD exportado'
  );
});

test('Todos os elementos editáveis: extrai divisórias, selos, textos extras de vencimento e imagem do produto', async () => {
  const { resolve } = await import('node:path');
  const {
    getEditableParts,
    getPartDisplayLabel,
    getPartKey,
    VIRTUAL_PRODUCT_IMAGE_LAYER_ID,
  } = await import('../src/components/editor/importedRenderer');
  const {
    applyPartAdjustmentToDocument,
    applyPartPropertyUpdateToDocument,
  } = await import('../src/hooks/useCartaz');

  const loadTemplate = async (name: string) => {
    const buf = readFileSync(resolve(process.cwd(), 'public/templates', name));
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    const analysis = await analyzePsd(ab, name, `/templates/${name}`);
    return buildArtwork(analysis, analysis.suggested, analysis.templateSuggested);
  };

  // 1) modelo_oferta.psd: divisória superior extraída, mas fundo de página (Rectangle 5) fica no staticBackground
  const ofertaArt = await loadTemplate('modelo_oferta.psd');
  assert.ok((ofertaArt.extraParts?.length ?? 0) >= 1, 'modelo_oferta deve extrair a barra divisória como extraShape');
  assert.ok(
    ofertaArt.extraParts?.some(p => p.role === 'extraShape'),
    'modelo_oferta deve conter ao menos um extraShape editável'
  );
  assert.ok(
    !ofertaArt.extraParts?.some(p => (p.bounds.right - p.bounds.left) >= ofertaArt.canvas.width * 0.9 && (p.bounds.bottom - p.bounds.top) >= ofertaArt.canvas.height * 0.9),
    'Fundo de página inteira (Rectangle 5) não deve ser extraído como extraPart'
  );

  // 2) modelo_caixa.psd: extrai divisória superior e selo UN
  const caixaArt = await loadTemplate('modelo_caixa.psd');
  assert.ok(caixaArt.extraParts?.some(p => p.role === 'extraShape'), 'modelo_caixa deve extrair barra divisória');
  assert.ok(caixaArt.extraParts?.some(p => p.role === 'extraGraphic'), 'modelo_caixa deve extrair selo UN');

  // 3) modelo_vencimento.psd: extrai textos de aviso (VENCIMENTO, ITEM PRÓXIMO..., NÃO EFETUAMOS...) e barras
  const vencArt = await loadTemplate('modelo_vencimento.psd');
  const vencExtraTexts = (vencArt.extraParts ?? []).filter(p => p.role === 'extraText');
  assert.ok(vencExtraTexts.length >= 3, `modelo_vencimento deve extrair >=3 textos extras, encontrou ${vencExtraTexts.length}`);
  assert.ok(
    vencExtraTexts.some(p => /N[AÃ]O EFETUAMOS A TROCA/i.test(p.originalText ?? '')),
    'Texto NÃO EFETUAMOS A TROCA deve estar editável'
  );

  // 4) getEditableParts inclui extraParts + imagem do produto quando presente, e omite extraParts no Destaque
  const partsWithImg = getEditableParts(vencArt, {
    productImage: { dataUrl: pixel, fileName: 'foto.png' },
  });
  const prodImgPart = partsWithImg.find(p => p.layerId === VIRTUAL_PRODUCT_IMAGE_LAYER_ID);
  assert.ok(prodImgPart, 'Imagem do produto deve aparecer como elemento editável no canvas');
  assert.equal(getPartDisplayLabel(prodImgPart!), 'Foto do Produto');

  const destaqueParts = getEditableParts({ ...vencArt, posterModel: 'destaque' });
  assert.ok(
    !destaqueParts.some(p => p.role === 'extraText'),
    'Modo Destaque não deve listar textos de aviso de vencimento do PSD padrão'
  );
  assert.ok(
    !destaqueParts.some(p => p.role === 'extraShape' && /rodap[eé]/i.test(p.label ?? '')),
    'Modo Destaque não deve listar divisórias de rodapé de vencimento'
  );
  assert.ok(
    destaqueParts.some(p => p.role === 'extraShape' && p.bounds.top < vencArt.canvas.height * 0.65),
    'Modo Destaque deve preservar o tracinho preto divisor superior editável'
  );

  // 5) Mover/editar texto/cor/ocultar em extraText e na imagem do produto via helpers puros
  const targetExtra = vencExtraTexts[0];
  const extraKey = getPartKey(targetExtra);
  const prodKey = getPartKey(prodImgPart!);
  let doc = createDocument();
  doc = {
    ...doc,
    product: { ...doc.product, productImage: { dataUrl: pixel, fileName: 'foto.png' } },
    layout: { template: 'imported-psd', paper: 'A5', orientation: 'portrait', artwork: vencArt },
  };

  doc = applyPartAdjustmentToDocument(doc, extraKey, { dx: 18, dy: -24, scale: 1.15, rotation: -5 });
  doc = applyPartPropertyUpdateToDocument(doc, extraKey, {
    customText: 'OFERTA RELÂMPAGO',
    customColor: '#0044cc',
    hidden: true,
  });
  doc = applyPartAdjustmentToDocument(doc, prodKey, { dx: 40, dy: 25, scale: 0.9, rotation: 10 });

  assert.equal(doc.layout.template, 'imported-psd');
  const savedExtra = doc.layout.artwork.extraParts?.find(p => getPartKey(p) === extraKey);
  assert.equal(savedExtra?.adjustments?.dx, 18);
  assert.equal(savedExtra?.adjustments?.dy, -24);
  assert.equal(savedExtra?.adjustments?.rotation, -5);
  assert.equal(savedExtra?.customText, 'OFERTA RELÂMPAGO');
  assert.equal(savedExtra?.customColor, '#0044cc');
  assert.equal(savedExtra?.hidden, true);

  const savedProd = doc.layout.artwork.extraParts?.find(p => p.layerId === VIRTUAL_PRODUCT_IMAGE_LAYER_ID);
  assert.equal(savedProd?.adjustments?.dx, 40);
  assert.equal(savedProd?.adjustments?.rotation, 10);

  // Resetar tudo limpa ajustes, cor e oculto e remove entrada virtual da imagem do produto
  const resetDoc = applyPartAdjustmentToDocument(doc, '*', null);
  assert.equal(resetDoc.layout.template, 'imported-psd');
  const resetExtra = resetDoc.layout.artwork.extraParts?.find(p => getPartKey(p) === extraKey);
  assert.equal(resetExtra?.adjustments, undefined);
  assert.equal(resetExtra?.customColor, undefined);
  assert.equal(resetExtra?.hidden, undefined);
  assert.equal(
    resetDoc.layout.artwork.extraParts?.some(p => p.layerId === VIRTUAL_PRODUCT_IMAGE_LAYER_ID),
    false
  );
});

test('Exportação PSD persiste texto customizado, cor, ocultação e deslocamento de camadas extras (modelo_vencimento)', async () => {
  const { resolve } = await import('node:path');
  const { readPsd } = await import('ag-psd');
  const {
    exportDerivedPsdDirect,
    extractLayerAdjustmentsFromArtwork,
    resolveLayerByPath,
  } = await import('../src/features/scantech/directExport');
  const { getPartKey } = await import('../src/components/editor/importedRenderer');
  const {
    applyPartAdjustmentToDocument,
    applyPartPropertyUpdateToDocument,
  } = await import('../src/hooks/useCartaz');

  const vencPath = resolve(process.cwd(), 'public/templates/modelo_vencimento.psd');
  const vencBuf = readFileSync(vencPath);
  const vencAb = vencBuf.buffer.slice(vencBuf.byteOffset, vencBuf.byteOffset + vencBuf.byteLength);
  const analysis = await analyzePsd(vencAb, 'modelo_vencimento.psd', '/templates/modelo_vencimento.psd');
  const artwork = buildArtwork(analysis, analysis.suggested, analysis.templateSuggested);

  const noExchangePart = (artwork.extraParts ?? []).find(
    p => p.role === 'extraText' && /N[AÃ]O EFETUAMOS/i.test(p.originalText ?? '')
  );
  const dividerPart = (artwork.extraParts ?? []).find(p => p.role === 'extraShape');
  assert.ok(noExchangePart, 'Camada NÃO EFETUAMOS A TROCA deve existir em extraParts');
  assert.ok(dividerPart, 'Camada divisória extraShape deve existir em extraParts');

  let doc = createDocument();
  doc = {
    ...doc,
    product: { ...doc.product, name: 'BALANCE', validityText: '15/06', priceCents: 1197 },
    layout: { template: 'imported-psd', paper: 'A5', orientation: 'portrait', artwork },
  };
  doc = applyPartAdjustmentToDocument(doc, getPartKey(noExchangePart), { dx: 25, dy: -15, scale: 1 });
  doc = applyPartPropertyUpdateToDocument(doc, getPartKey(noExchangePart), {
    customText: 'SEM TROCA NA PROMOCAO',
    customColor: '#123456',
  });
  doc = applyPartPropertyUpdateToDocument(doc, getPartKey(dividerPart), { hidden: true });

  let written: Uint8Array | null = null;
  const res = await exportDerivedPsdDirect(
    {
      sourcePsdBuffer: vencAb,
      outputPsdPath: 'vencimento_editado.psd',
      title: 'BALANCE',
      whole: '11',
      fraction: '97',
      validityText: '15/06',
      layerAdjustments: extractLayerAdjustmentsFromArtwork(
        doc.layout.template === 'imported-psd' ? doc.layout.artwork : null
      ),
      roles: {
        wholeLayerId: artwork.priceParts.find(p => p.role === 'whole')?.layerId,
        fractionLayerId: artwork.priceParts.find(p => p.role === 'fraction')?.layerId,
        validityLayerId: artwork.priceParts.find(p => p.role === 'validity')?.layerId,
      },
    },
    {
      readSourcePsd: async () => vencAb,
      writeOutputPsd: async (_out, _src, bytes) => {
        written = bytes;
      },
    }
  );
  assert.equal(res.ok, true);
  assert.ok(written, 'PSD derivado deve ter sido gravado');

  const outPsd = readPsd(written!.buffer as ArrayBuffer, {
    skipLayerImageData: true,
    skipCompositeImageData: true,
  });
  const exportedNoExchange = resolveLayerByPath(outPsd, noExchangePart.layerId);
  const exportedDivider = resolveLayerByPath(outPsd, dividerPart.layerId);
  assert.equal(exportedNoExchange?.text?.text, 'SEM TROCA NA PROMOCAO');
  const exportedRgb = exportedNoExchange?.text?.style?.fillColor as { r: number; g: number; b: number } | undefined;
  assert.ok(exportedRgb, 'Cor customizada deve persistir no PSD');
  assert.deepEqual(
    { r: Math.round(exportedRgb.r), g: Math.round(exportedRgb.g), b: Math.round(exportedRgb.b) },
    { r: 0x12, g: 0x34, b: 0x56 }
  );
  assert.equal(exportedDivider?.hidden, true);
});

test('Nomeação exata de PSD exportado preserva nome original do PSD da loja e conflitos oferecem Substituir ou Trocar nome', async () => {
  const {
    extractLinkedPsdFileName,
    hasLinkedStorePsd,
    isOfficialStarterPsdName,
    resolveExactPsdExportFileName,
    sanitizePsdFileName,
    isSamePsdPath,
    replacePathFileName,
    suggestAlternatePsdFileName,
  } = await import('../src/features/psd/exportFileName');
  const { buildSuggestedSaveFileName } = await import('../src/hooks/useCartaz');
  const { PsdConflictModal } = await import('../src/components/common/PsdConflictModal');

  // 1. Mantém exatamente maiúsculas, acentos, espaços, pontos internos e código do PSD original da loja
  assert.equal(
    resolveExactPsdExportFileName({
      sourceFileName: 'CERVEJA ANTARCTICA ORIGINAL 269ML - 48113.psd',
      sourcePath: 'C:\\Loja\\CERVEJA ANTARCTICA ORIGINAL 269ML - 48113.psd',
      fallbackFileName: 'cerveja-antarctica-a5-48113.psd',
      fallbackDescription: 'cerveja-descricao-skcartaz',
    }),
    'CERVEJA ANTARCTICA ORIGINAL 269ML - 48113.psd'
  );

  // 1b. Prioridade estrita ao PSD vinculado em sourcePath mesmo se sourceFileName estiver vazio, starter ou .skcartaz
  assert.equal(
    resolveExactPsdExportFileName({
      sourceFileName: 'modelo_oferta.psd',
      sourcePath: 'C:\\Loja\\REFRIGERANTE COCA-COLA 2.5L.psd',
      fallbackFileName: 'refrigerante-coca-cola-sk.psd',
      fallbackDescription: 'REFRIGERANTE COCA COLA SK',
    }),
    'REFRIGERANTE COCA-COLA 2.5L.psd'
  );
  assert.equal(
    resolveExactPsdExportFileName({
      sourceFileName: 'refrigerante-coca-cola-48113.skcartaz',
      sourcePath: '\\\\SERVIDOR\\Cartazes\\COCA COLA PET 2.5L.psd',
      fallbackFileName: 'coca-cola-sk-fallback.psd',
      fallbackDescription: 'DESCRICAO INTERNA SK',
    }),
    'COCA COLA PET 2.5L.psd'
  );
  assert.equal(
    resolveExactPsdExportFileName({
      sourceFileName: 'descricao-interna-sk.psd',
      sourcePath: 'C:\\Loja\\ARROZ CAMIL TIPO 1 5KG.psd',
      fallbackFileName: 'arroz-camil-sk.psd',
      fallbackDescription: 'ARROZ CAMIL SK',
    }),
    'ARROZ CAMIL TIPO 1 5KG.psd'
  );

  // 1c. Um sourcePath de modelo oficial (/templates/...) não invalida um sourceFileName real da loja
  assert.equal(
    resolveExactPsdExportFileName({
      sourceFileName: 'Café Pilão 500g.psd',
      sourcePath: '/templates/modelo_oferta.psd',
      fallbackFileName: 'cafe-pilao-sk.psd',
      fallbackDescription: 'CAFE PILAO SK',
    }),
    'Café Pilão 500g.psd'
  );
  assert.equal(
    extractLinkedPsdFileName({
      sourceFileName: 'cerveja-sk.skcartaz',
      sourcePath: null,
    }),
    null
  );
  assert.equal(
    hasLinkedStorePsd({
      sourceFileName: 'modelo_oferta.psd',
      sourcePath: 'C:\\Loja\\FEIJAO CARIOCA 1KG.psd',
    }),
    true
  );
  assert.equal(sanitizePsdFileName('arroz-camil.skcartaz'), 'arroz-camil.psd');
  assert.equal(sanitizePsdFileName('COCA COLA 2.5L.psd'), 'COCA COLA 2.5L.psd');

  // 2. Modelos oficiais em branco caem no fallback da descrição (não sobrescrevem modelo_oferta.psd)
  assert.equal(isOfficialStarterPsdName('modelo_oferta.psd'), true);
  assert.equal(isOfficialStarterPsdName('modelo_oferta'), true);
  assert.equal(isOfficialStarterPsdName('/templates/modelo_caixa.psd'), true);
  assert.equal(isOfficialStarterPsdName('templates/modelo_vencimento.psd'), true);
  assert.equal(isOfficialStarterPsdName('CERVEJA ANTARTICA.psd'), false);
  assert.equal(
    resolveExactPsdExportFileName({
      sourceFileName: 'modelo_oferta.psd',
      sourcePath: '/templates/modelo_oferta.psd',
      fallbackDescription: 'ARROZ TIPO 1 5KG',
    }),
    'ARROZ TIPO 1 5KG.psd'
  );

  // 3. buildSuggestedSaveFileName mantém o nome exato do PSD da loja quando layout é imported-psd
  const storePsdDoc = createDocument();
  storePsdDoc.product.name = 'DESCRICAO ALTERADA NO SKCARTAZ';
  storePsdDoc.product.productCode = '48113';
  storePsdDoc.layout = {
    template: 'imported-psd',
    paper: 'A5',
    orientation: 'portrait',
    artwork: {
      kind: 'imported-psd',
      compatibility: 'ready',
      source: {
        fileName: 'Café Pilão Tradicional 500g.psd',
        sha256: 'a'.repeat(64),
        sourcePath: 'C:\\Cartazes\\Café Pilão Tradicional 500g.psd',
      },
      canvas: { width: 1000, height: 1400, resolutionPpi: 150, fit: 'contain' },
      staticBackground: '',
      originalPreview: '',
      priceParts: [],
      layers: [],
      warnings: [],
    },
  };
  assert.equal(buildSuggestedSaveFileName(storePsdDoc), 'Café Pilão Tradicional 500g.psd');

  // 4. Modelo oficial em branco continua sugerindo descrição + F7 no final
  const officialDoc = createDocument();
  officialDoc.product.name = 'CERVEJA ORIGINAL LATA 269ML';
  officialDoc.product.complement = '';
  officialDoc.product.productCode = '48113';
  officialDoc.layout = {
    ...storePsdDoc.layout,
    artwork: {
      ...storePsdDoc.layout.artwork,
      source: {
        fileName: 'modelo_oferta.psd',
        sha256: 'b'.repeat(64),
        sourcePath: '/templates/modelo_oferta.psd',
      },
    },
  };
  assert.equal(buildSuggestedSaveFileName(officialDoc), 'cerveja-original-lata-269ml-48113.psd');

  // 5. Detecção de mesmo arquivo PSD, troca de nome no caminho e sugestão incremental
  assert.equal(
    isSamePsdPath('C:\\Cartazes\\Café Pilão.psd', 'c:/cartazes/café pilão.psd'),
    true
  );
  assert.equal(
    replacePathFileName('C:\\Cartazes\\Café Pilão.psd', 'Café Pilão Oferta'),
    'C:\\Cartazes\\Café Pilão Oferta.psd'
  );
  assert.equal(suggestAlternatePsdFileName('Café Pilão.psd'), 'Café Pilão (2).psd');
  assert.equal(suggestAlternatePsdFileName('Café Pilão (2).psd'), 'Café Pilão (3).psd');

  // 6. Modal de conflito PSD renderiza opções de Substituir arquivo e Trocar nome
  const html = renderToStaticMarkup(
    <PsdConflictModal
      request={{
        currentFileName: 'Café Pilão Tradicional 500g.psd',
        destinationPath: 'C:\\Cartazes\\Café Pilão Tradicional 500g.psd',
        isSameAsSource: true,
        allowApplyAll: true,
      }}
      onResolve={() => {}}
    />
  );
  assert.match(html, /Mesmo arquivo PSD de origem/);
  assert.match(html, /Substituir arquivo/);
  assert.match(html, /Trocar nome/);
  assert.match(html, /Aplicar a mesma decisão/);
});

test('Modo Destaque: preserva o tracinho preto superior, recupera em cartazes antigos salvos, sobe com os textos e permite mover/editar', async () => {
  const {
    getDestaqueLayoutTransform,
    getDestaqueTopDividerParts,
    getEditableParts,
    getEffectivePartBoundsInArtwork,
    getPartKey,
    getPartLayoutTransform,
    isVirtualDestaqueDividerLayerId,
  } = await import('../src/components/editor/importedRenderer');
  const {
    applyPartAdjustmentToDocument,
    applyPartPropertyUpdateToDocument,
  } = await import('../src/hooks/useCartaz');

  // 1) Cartaz antigo salvo na biblioteca (sem extraParts, apenas metadata em artwork.layers)
  const legacySavedArt: ImportedArtwork = {
    ...importedArtwork(),
    posterModel: 'destaque',
    canvas: { width: 886, height: 1260, resolutionPpi: 150, fit: 'contain' },
    layers: [
      { id: 'bg-page', name: 'Rectangle 5', type: 'vector', visible: true, depth: 0, bounds: { left: 0, top: 0, right: 886, bottom: 1260 } },
      { id: 'cat', name: 'ACHOCOLATADO EM PÓ', type: 'text', visible: true, depth: 0, text: 'ACHOCOLATADO EM PÓ', bounds: { left: 80, top: 320, right: 806, bottom: 390 } },
      { id: 'title', name: '3 CORAÇÕES', type: 'text', visible: true, depth: 0, text: '3 CORAÇÕES', bounds: { left: 120, top: 398, right: 766, bottom: 472 } },
      { id: 'bar-top', name: 'Rounded Rectangle 1', type: 'vector', visible: true, depth: 0, bounds: { left: 90, top: 482, right: 796, bottom: 498 } },
      { id: 'comp', name: 'PACOTE', type: 'text', visible: true, depth: 0, text: 'PACOTE', bounds: { left: 260, top: 508, right: 626, bottom: 556 } },
      { id: 'bar-footer', name: 'Linha divisoria rodape', type: 'vector', visible: true, depth: 0, bounds: { left: 70, top: 1120, right: 816, bottom: 1132 } },
      { id: 'whole', name: '16', type: 'text', visible: true, depth: 0, text: '16', bounds: { left: 120, top: 610, right: 480, bottom: 1080 } },
      { id: 'frac', name: '95', type: 'text', visible: true, depth: 0, text: '95', bounds: { left: 500, top: 620, right: 740, bottom: 840 } },
    ],
    templateParts: [
      { layerId: 'cat', role: 'category', originalText: 'ACHOCOLATADO EM PÓ', bounds: { left: 80, top: 320, right: 806, bottom: 390 }, fontSize: 54, fontFamily: 'Arial', color: '#000000', alignment: 'center' },
      { layerId: 'title', role: 'title', originalText: '3 CORAÇÕES', bounds: { left: 120, top: 398, right: 766, bottom: 472 }, fontSize: 70, fontFamily: 'Arial', color: '#000000', alignment: 'center' },
      { layerId: 'comp', role: 'complement', originalText: 'PACOTE', bounds: { left: 260, top: 508, right: 626, bottom: 556 }, fontSize: 42, fontFamily: 'Arial', color: '#000000', alignment: 'center' },
    ],
    priceParts: [
      { layerId: 'whole', role: 'whole', originalText: '16', bounds: { left: 120, top: 610, right: 480, bottom: 1080 }, fontSize: 380, fontFamily: 'Zullia', color: '#d8471f', alignment: 'right' },
      { layerId: 'frac', role: 'fraction', originalText: '95', bounds: { left: 500, top: 620, right: 740, bottom: 840 }, fontSize: 180, fontFamily: 'Zullia', color: '#d8471f', alignment: 'left' },
    ],
  };

  const recovered = getDestaqueTopDividerParts(legacySavedArt);
  assert.equal(recovered.length, 1, 'Deve recuperar apenas o tracinho preto superior (ignorando fundo e rodapé)');
  assert.equal(isVirtualDestaqueDividerLayerId(recovered[0].layerId), true);
  assert.deepEqual(recovered[0].bounds, { left: 90, top: 482, right: 796, bottom: 498 });
  assert.ok((recovered[0].shapeRadius ?? 0) > 0, 'Rounded Rectangle deve manter cantos arredondados');

  // 2) Sobe exatamente o mesmo topShiftY que os textos superiores (mantendo o espaço entre 3 CORAÇÕES e PACOTE)
  const destaqueTx = getDestaqueLayoutTransform(legacySavedArt, false)!;
  const barTx = getPartLayoutTransform(recovered[0], legacySavedArt, false);
  assert.deepEqual(barTx, destaqueTx.topTransform, 'Tracinho preto deve receber a mesma topTransform dos textos no Destaque');

  const shiftedTitle = getEffectivePartBoundsInArtwork(legacySavedArt.templateParts![1], legacySavedArt, false);
  const shiftedBar = getEffectivePartBoundsInArtwork(recovered[0], legacySavedArt, false);
  const shiftedComp = getEffectivePartBoundsInArtwork(legacySavedArt.templateParts![2], legacySavedArt, false);
  assert.ok(shiftedBar.top > shiftedTitle.bottom && shiftedBar.bottom < shiftedComp.top, 'Tracinho deve continuar exatamente entre Título e Complemento após subir');

  // 3) Pode mover, girar, trocar cor e ocultar o tracinho recuperado e não duplica ao voltar para Oferta
  let doc = createDocument();
  doc = {
    ...doc,
    layout: { template: 'imported-psd', paper: 'A6', orientation: 'portrait', artwork: legacySavedArt },
  };
  const dividerKey = getPartKey(recovered[0]);
  doc = applyPartAdjustmentToDocument(doc, dividerKey, { dx: 15, dy: -12, scale: 1, scaleX: 0.9, scaleY: 1.2, rotation: 3 });
  doc = applyPartPropertyUpdateToDocument(doc, dividerKey, { customColor: '#222222', hidden: true });

  assert.equal(doc.layout.template, 'imported-psd');
  const editedPartsDestaque = getEditableParts(doc.layout.artwork);
  const editedDivider = editedPartsDestaque.find(p => getPartKey(p) === dividerKey);
  assert.ok(editedDivider, 'Tracinho editado deve continuar acessível em getEditableParts no Destaque');
  assert.equal(editedDivider?.adjustments?.dx, 15);
  assert.equal(editedDivider?.adjustments?.dy, -12);
  assert.equal(editedDivider?.customColor, '#222222');
  assert.equal(editedDivider?.hidden, true);

  // Ao voltar para Oferta, o tracinho virtual NÃO deve duplicar sobre o staticBackground original
  const ofertaParts = getEditableParts({ ...doc.layout.artwork, posterModel: 'oferta' });
  assert.equal(
    ofertaParts.some(p => isVirtualDestaqueDividerLayerId(p.layerId)),
    false,
    'Elemento virtual do Destaque não pode aparecer no modo Oferta'
  );

  // Reset limpa o override virtual
  const resetDoc = applyPartAdjustmentToDocument(doc, '*', null);
  assert.equal(resetDoc.layout.template, 'imported-psd');
  assert.equal(
    (resetDoc.layout.artwork.extraParts ?? []).some(p => isVirtualDestaqueDividerLayerId(p.layerId)),
    false,
    'Reset geral deve remover overrides virtuais do tracinho do Destaque'
  );
});

test('Ctrl+S organizado + filtro inteligente combinado em Meus Cartazes (Vencimentos, Destaques, Caixas e tamanhos)', async () => {
  const {
    STANDARD_LIBRARY_FOLDERS,
    doesCartazMatchLibraryFolder,
    resolveAutoSaveFolderName,
    resolveAutoSaveTargetPath,
  } = await import('../src/features/cartazes/folders');
  const { upsertLibraryEntry } = await import('../src/features/cartazes/storage');

  const root = 'C:\\Users\\Supermercado Sol\\Documents\\Skalee Cartazes';

  const docVenc = createDocument();
  docVenc.product = { ...docVenc.product, name: 'IOGURTE NATURAL', posterModel: 'vencimento', validityText: '05/12' };

  const docDest = createDocument();
  docDest.product = { ...docDest.product, name: '3 CORAÇÕES', posterModel: 'destaque' };

  const docCaixa = createDocument();
  docCaixa.product = { ...docCaixa.product, name: 'CERVEJA SKOL', posterModel: 'caixa', hasBoxPrice: true };

  const docA6 = createDocument();
  docA6.product = { ...docA6.product, name: 'DESODORANTE ABOVE', posterModel: 'oferta' };
  docA6.layout = { ...docA6.layout, paper: 'A6' };

  const docFlv = createDocument();
  docFlv.product = { ...docFlv.product, name: 'ABACATE', complement: '', posterModel: 'oferta' };
  docFlv.layout = { ...docFlv.layout, paper: 'A5' };

  const docA5 = createDocument();
  docA5.product = { ...docA5.product, name: 'CAFÉ PILÃO 500G', complement: '', posterModel: 'oferta' };
  docA5.layout = { ...docA5.layout, paper: 'A5' };

  const docA4 = createDocument();
  docA4.product = { ...docA4.product, name: 'ARROZ CAMIL 5KG', complement: '', posterModel: 'oferta' };
  docA4.layout = { ...docA4.layout, paper: 'A4' };

  const docA3 = createDocument();
  docA3.product = { ...docA3.product, name: 'PICANHA BOVINA', complement: '', posterModel: 'oferta' };
  docA3.layout = { ...docA3.layout, paper: 'A3' };

  const docBatataPalito = createDocument();
  docBatataPalito.product = { ...docBatataPalito.product, name: 'BATATA PALITO RAP NEWBRAZ', complement: '', unit: 'UN', posterModel: 'oferta' };
  docBatataPalito.layout = { ...docBatataPalito.layout, paper: 'A5' };

  const docBatataBemBrasil = createDocument();
  docBatataBemBrasil.product = { ...docBatataBemBrasil.product, category: 'BATATA', name: 'BEM BRASIL', complement: 'CARINHA', unit: '400G', posterModel: 'oferta' };
  docBatataBemBrasil.layout = { ...docBatataBemBrasil.layout, paper: 'A5' };

  const docExtratoTomate = createDocument();
  docExtratoTomate.product = { ...docExtratoTomate.product, name: 'EXTRATO DE TOMATE', complement: 'ODERICH SACHE', unit: '300G', posterModel: 'oferta' };
  docExtratoTomate.layout = { ...docExtratoTomate.layout, paper: 'A5' };

  const docBatataFresca = createDocument();
  docBatataFresca.product = { ...docBatataFresca.product, name: 'BATATA LAVADA', complement: '', unit: 'KG', posterModel: 'oferta' };
  docBatataFresca.layout = { ...docBatataFresca.layout, paper: 'A5' };

  const docFlvAbacaxi = createDocument();
  docFlvAbacaxi.product = { ...docFlvAbacaxi.product, name: 'FLV.ABACAXI C/COROA PEROLA', complement: '', unit: 'UN', posterModel: 'oferta' };
  docFlvAbacaxi.layout = { ...docFlvAbacaxi.layout, paper: 'A5' };

  // 1) Roteamento por modelo e tamanho (e exclusão de industrializados/congelados do FLV)
  assert.equal(resolveAutoSaveFolderName(docVenc), 'Vencimentos');
  assert.equal(resolveAutoSaveFolderName(docDest), 'Destaques');
  assert.equal(resolveAutoSaveFolderName(docCaixa), 'Caixas');
  assert.equal(resolveAutoSaveFolderName(docA6), 'Pequenos (A6)');
  assert.equal(resolveAutoSaveFolderName(docFlv), 'FLV Médio (A5)');
  assert.equal(resolveAutoSaveFolderName(docBatataFresca), 'FLV Médio (A5)');
  assert.equal(resolveAutoSaveFolderName(docFlvAbacaxi), 'FLV Médio (A5)');
  assert.equal(resolveAutoSaveFolderName(docBatataPalito), 'Cartaz Médio (A5)');
  assert.equal(resolveAutoSaveFolderName(docBatataBemBrasil), 'Cartaz Médio (A5)');
  assert.equal(resolveAutoSaveFolderName(docExtratoTomate), 'Cartaz Médio (A5)');
  assert.equal(resolveAutoSaveFolderName(docA5), 'Cartaz Médio (A5)');
  assert.equal(resolveAutoSaveFolderName(docA4), 'Cartaz A4');
  assert.equal(resolveAutoSaveFolderName(docA3), 'Cartaz A3 Açougue');

  // 2) Ctrl+S em cartaz novo salva direto na pasta certa sem diálogo
  const newVencSave = resolveAutoSaveTargetPath({
    doc: docVenc,
    activePath: null,
    libraryRoot: root,
    suggestedFileName: 'IOGURTE NATURAL.psd',
  });
  assert.equal(newVencSave?.shouldRouteToFolder, true);
  assert.equal(newVencSave?.folderName, 'Vencimentos');
  assert.equal(newVencSave?.targetSkPath, `${root}\\Vencimentos\\IOGURTE NATURAL.skcartaz`);

  // 3) Oferta aberta da Principal convertida em Destaque/Vencimento/Caixa salva na pasta especial SEM sobrescrever a Principal
  const convertedDestSave = resolveAutoSaveTargetPath({
    doc: docDest,
    activePath: `${root}\\3 CORAÇÕES.skcartaz`,
    libraryRoot: root,
    suggestedFileName: '3 CORAÇÕES.psd',
  });
  assert.equal(convertedDestSave?.shouldRouteToFolder, true);
  assert.equal(convertedDestSave?.folderName, 'Destaques');
  assert.equal(convertedDestSave?.targetSkPath, `${root}\\Destaques\\3 CORAÇÕES.skcartaz`);

  // 4) Vencimento já dentro de Vencimentos atualiza no próprio local sem duplicar
  const existingVencSave = resolveAutoSaveTargetPath({
    doc: docVenc,
    activePath: `${root}\\Vencimentos\\IOGURTE NATURAL.skcartaz`,
    libraryRoot: root,
    suggestedFileName: 'IOGURTE NATURAL.psd',
  });
  assert.equal(existingVencSave?.shouldRouteToFolder, false);
  assert.equal(existingVencSave?.targetSkPath, `${root}\\Vencimentos\\IOGURTE NATURAL.skcartaz`);

  // 5) Oferta já existente na Principal continua atualizando no próprio arquivo
  const existingOfertaSave = resolveAutoSaveTargetPath({
    doc: docA6,
    activePath: `${root}\\DESODORANTE ABOVE.skcartaz`,
    libraryRoot: root,
    suggestedFileName: 'DESODORANTE ABOVE.psd',
  });
  assert.equal(existingOfertaSave?.shouldRouteToFolder, false);
  assert.equal(existingOfertaSave?.targetSkPath, `${root}\\DESODORANTE ABOVE.skcartaz`);

  // 6) Filtro inteligente combinado: cartazes soltos na Principal aparecem nas pastas padrão correspondentes sem mover arquivos
  const folderEntries: Entry[] = STANDARD_LIBRARY_FOLDERS.map(f => ({
    name: f.name,
    path: `${root}\\${f.name}`,
    folder: true,
  }));
  const a6Folder = folderEntries.find(f => f.name === 'Pequenos (A6)')!;
  const flvFolder = folderEntries.find(f => f.name === 'FLV Médio (A5)')!;
  const caixasFolder = folderEntries.find(f => f.name === 'Caixas')!;
  const customFolder: Entry = { name: 'Natal', path: `${root}\\Natal`, folder: true };

  assert.equal(doesCartazMatchLibraryFolder(a6Folder, `${root}\\above.skcartaz`, docA6, root), true);
  assert.equal(doesCartazMatchLibraryFolder(flvFolder, `${root}\\abacate.skcartaz`, docFlv, root), true);
  assert.equal(doesCartazMatchLibraryFolder(caixasFolder, `${root}\\skol-cx.skcartaz`, docCaixa, root), true);
  assert.equal(doesCartazMatchLibraryFolder(a6Folder, `${root}\\abacate.skcartaz`, docFlv, root), false);
  assert.equal(doesCartazMatchLibraryFolder(customFolder, `${root}\\above.skcartaz`, docA6, root), false);

  // 7) upsertLibraryEntry registra automaticamente a nova pasta Caixas na biblioteca em memória
  const updatedLib = upsertLibraryEntry(
    { root, entries: [] },
    `${root}\\Caixas\\CERVEJA SKOL.skcartaz`,
    docCaixa
  );
  assert.ok(updatedLib?.entries.some(e => e.folder && e.name === 'Caixas'));
  assert.ok(updatedLib?.entries.some(e => !e.folder && e.path === `${root}\\Caixas\\CERVEJA SKOL.skcartaz`));

  // 8) Library renderiza contagens combinadas imediatamente para cartazes soltos na Principal
  const looseEntries: Entry[] = [
    ...folderEntries,
    { name: 'above.skcartaz', path: `${root}\\above.skcartaz`, folder: false, content: serialize(docA6) },
    { name: 'abacate.skcartaz', path: `${root}\\abacate.skcartaz`, folder: false, content: serialize(docFlv) },
    { name: 'skol-cx.skcartaz', path: `${root}\\skol-cx.skcartaz`, folder: false, content: serialize(docCaixa) },
  ];
  const htmlLib = renderToStaticMarkup(
    <Library
      data={{ root, entries: looseEntries }}
      open={async () => {}}
      newDocument={async () => {}}
      run={() => {}}
      refresh={async () => {}}
      relocated={() => {}}
      removed={() => {}}
    />
  );
  assert.match(htmlLib, /Pequenos \(A6\)<\/span><span class="sk-lib-folder-badge">1<\/span>/);
  assert.match(htmlLib, /FLV Médio \(A5\)<\/span><span class="sk-lib-folder-badge">1<\/span>/);
  assert.match(htmlLib, /Caixas<\/span><span class="sk-lib-folder-badge">1<\/span>/);
});

test('Seleção em caixa (quadrado) mantém múltiplas camadas selecionadas e escala/rotaciona em conjunto no Destaque e Caixa', async () => {
  const { readFileSync } = await import('node:fs');
  const { resolve } = await import('node:path');
  const {
    clampPartAdjustment,
    computeGroupAxisScaleAdjustments,
    computeGroupRotationAdjustments,
    computeGroupScaleAdjustments,
    computeGroupSnapAdjustment,
    getEditableParts,
    getEffectivePartBoundsInArtwork,
    getPartKey,
    getPartsIntersectingRect,
    getUnionPartBounds,
  } = await import('../src/components/editor/importedRenderer');

  // 1) PosterView commitSelection NÃO deve chamar onSelectPart depois de onSelectParts (evita apagar a seleção múltipla ao soltar o quadrado)
  const posterViewSrc = readFileSync(resolve(process.cwd(), 'src/components/editor/PosterView.tsx'), 'utf8');
  assert.match(
    posterViewSrc,
    /if\s*\(\s*onSelectParts\s*\)\s*\{\s*onSelectParts\(unique\);\s*\}\s*else\s*\{\s*onSelectPart\?\.\(unique\[0\]\s*\?\?\s*null\);\s*\}/
  );

  // 2) Em Destaque + Caixa Fechada, arrastar o quadrado sobre os valores da caixa seleciona as 4 camadas (203, ,, 40, _)
  const destaqueBoxArt: ImportedArtwork = {
    ...importedArtwork(),
    posterModel: 'destaque',
    canvas: { width: 886, height: 1260, resolutionPpi: 150, fit: 'contain' },
    templateParts: [
      { layerId: 'cat', role: 'category', originalText: 'ACHOCOLATADO EM PÓ', bounds: { left: 80, top: 320, right: 806, bottom: 390 }, fontSize: 54, fontFamily: 'Arial', color: '#000000', alignment: 'center' },
      { layerId: 'title', role: 'title', originalText: '3 CORAÇÕES', bounds: { left: 120, top: 398, right: 766, bottom: 472 }, fontSize: 70, fontFamily: 'Arial', color: '#000000', alignment: 'center' },
      { layerId: 'comp', role: 'complement', originalText: 'PACOTE', bounds: { left: 260, top: 508, right: 626, bottom: 556 }, fontSize: 42, fontFamily: 'Arial', color: '#000000', alignment: 'center' },
    ],
    priceParts: [
      { layerId: 'whole', role: 'whole', originalText: '16', bounds: { left: 120, top: 610, right: 480, bottom: 1080 }, fontSize: 380, fontFamily: 'Zullia', color: '#d8471f', alignment: 'right' },
      { layerId: 'frac', role: 'fraction', originalText: '95', bounds: { left: 500, top: 620, right: 740, bottom: 840 }, fontSize: 180, fontFamily: 'Zullia', color: '#d8471f', alignment: 'left' },
    ],
  };

  const parts = getEditableParts(destaqueBoxArt, {
    hasBoxPrice: true,
    boxPrice: '203,40',
    boxQuantity: 12,
    boxUnitLabel: 'UND.',
  });

  // Seleciona os textos superiores no Destaque (que sofrem topTransform para cima) e redimensiona em conjunto sem salto vertical
  const topParts = parts.filter(p => p.role === 'category' || p.role === 'title' || p.role === 'complement');
  assert.equal(topParts.length, 3);
  const topUnionBefore = getUnionPartBounds(topParts, destaqueBoxArt, true)!;
  const topCenterBeforeX = (topUnionBefore.left + topUnionBefore.right) / 2;
  const topCenterBeforeY = (topUnionBefore.top + topUnionBefore.bottom) / 2;

  const initTopMap: Record<string, ReturnType<typeof clampPartAdjustment>> = {};
  for (const p of topParts) initTopMap[getPartKey(p)] = clampPartAdjustment(p.adjustments);

  const scaledTop = computeGroupScaleAdjustments(
    topParts,
    initTopMap,
    topCenterBeforeX,
    topCenterBeforeY,
    1.25,
    destaqueBoxArt,
    true
  );
  const scaledTopParts = topParts.map(p => ({ ...p, adjustments: scaledTop[getPartKey(p)] }));
  const topUnionAfter = getUnionPartBounds(scaledTopParts, destaqueBoxArt, true)!;
  const topCenterAfterY = (topUnionAfter.top + topUnionAfter.bottom) / 2;
  assert.ok(
    Math.abs(topCenterAfterY - topCenterBeforeY) <= 4,
    `Centro vertical do grupo no Destaque deve permanecer ancorado ao escalar (antes=${topCenterBeforeY.toFixed(1)}, depois=${topCenterAfterY.toFixed(1)})`
  );

  // Seleciona as 4 camadas de valor da caixa (203,40) via retângulo de seleção e verifica escala/eixo/rotação/snap
  const boxValueParts = parts.filter(p =>
    p.role === 'boxWhole' || p.role === 'boxFraction' || p.role === 'boxDecimal' || p.role === 'boxFractionRule'
  );
  assert.equal(boxValueParts.length, 4);
  const boxUnion = getUnionPartBounds(boxValueParts, destaqueBoxArt, true)!;
  const marqueeMatched = getPartsIntersectingRect(parts, boxUnion, destaqueBoxArt, true);
  for (const bp of boxValueParts) {
    assert.ok(marqueeMatched.some(m => getPartKey(m) === getPartKey(bp)), `${bp.role} deve ser selecionado pelo quadrado`);
  }

  const initBoxMap: Record<string, ReturnType<typeof clampPartAdjustment>> = {};
  for (const p of boxValueParts) initBoxMap[getPartKey(p)] = clampPartAdjustment(p.adjustments);

  const axisBatch = computeGroupAxisScaleAdjustments(
    boxValueParts,
    initBoxMap,
    boxUnion.left,
    (boxUnion.top + boxUnion.bottom) / 2,
    1.2,
    1,
    destaqueBoxArt,
    true
  );
  for (const p of boxValueParts) {
    assert.equal(axisBatch[getPartKey(p)].scaleX, 1.2);
  }

  const rotBatch = computeGroupRotationAdjustments(
    boxValueParts,
    initBoxMap,
    (boxUnion.left + boxUnion.right) / 2,
    (boxUnion.top + boxUnion.bottom) / 2,
    15,
    destaqueBoxArt,
    true
  );
  for (const p of boxValueParts) {
    assert.equal(rotBatch[getPartKey(p)].rotation, 15);
  }

  const snapRes = computeGroupSnapAdjustment(
    boxValueParts,
    -50,
    -20,
    initBoxMap,
    destaqueBoxArt,
    parts.filter(p => !boxValueParts.some(bp => getPartKey(bp) === getPartKey(p))),
    false,
    true
  );
  assert.equal(typeof snapRes.deltaX, 'number');
  assert.equal(typeof snapRes.deltaY, 'number');
  const movedWholeEff = getEffectivePartBoundsInArtwork(
    { ...boxValueParts[0], adjustments: { dx: snapRes.deltaX, dy: snapRes.deltaY, scale: 1 } },
    destaqueBoxArt,
    true
  );
  assert.ok(movedWholeEff.left < getEffectivePartBoundsInArtwork(boxValueParts[0], destaqueBoxArt, true).left);
});

test('Modal de Histórico: barra de pesquisa filtra Fila de Produtos por nome (sem acentos/múltiplos termos) e código F7', async () => {
  const {
    clearProductQueueHistory,
    filterPrintHistory,
    filterProductQueueHistory,
    recordProductQueueEntry,
  } = await import('../src/features/history/service');
  const { PrintHistoryModal } = await import('../src/components/history/PrintHistoryModal');

  clearProductQueueHistory();

  const docCafe = createDocument();
  docCafe.id = 'hist-cafe';
  docCafe.product = {
    ...docCafe.product,
    name: 'CAFÉ 3 CORAÇÕES',
    complement: 'TRADICIONAL 500G',
    productCode: '006055',
    priceCents: 1695,
  };

  const docAcucar = createDocument();
  docAcucar.id = 'hist-acucar';
  docAcucar.product = {
    ...docAcucar.product,
    name: 'AÇÚCAR CRISTAL UNIÃO',
    complement: 'PACOTE 1KG',
    productCode: '48113',
    priceCents: 499,
  };

  const docBatata = createDocument();
  docBatata.id = 'hist-batata';
  docBatata.product = {
    ...docBatata.product,
    name: 'BATATA PALITO BEM BRASIL',
    complement: 'CONGELADA 2KG',
    productCode: '27691',
    priceCents: 2395,
  };

  const e1 = recordProductQueueEntry({ document: docCafe, action: 'saved', timestamp: 1700000001000 });
  const e2 = recordProductQueueEntry({ document: docAcucar, action: 'edited', timestamp: 1700000002000 });
  const e3 = recordProductQueueEntry({ document: docBatata, action: 'opened', timestamp: 1700000003000 });
  const queue = [e3, e2, e1];

  // Busca por nome ignorando acentos e múltiplos termos fora de ordem
  assert.deepEqual(
    filterProductQueueHistory(queue, 'cafe coracoes').map(e => e.documentId),
    ['hist-cafe']
  );
  assert.deepEqual(
    filterProductQueueHistory(queue, 'acucar uniao').map(e => e.documentId),
    ['hist-acucar']
  );

  // Busca por código F7 (exato, sem zeros à esquerda, com prefixo F7 e parcial)
  assert.deepEqual(
    filterProductQueueHistory(queue, '6055').map(e => e.documentId),
    ['hist-cafe']
  );
  assert.deepEqual(
    filterProductQueueHistory(queue, '006055').map(e => e.documentId),
    ['hist-cafe']
  );
  assert.deepEqual(
    filterProductQueueHistory(queue, 'F7 48113').map(e => e.documentId),
    ['hist-acucar']
  );
  assert.deepEqual(
    filterProductQueueHistory(queue, '2769').map(e => e.documentId),
    ['hist-batata']
  );

  // Busca sem resultados retorna lista vazia
  assert.equal(filterProductQueueHistory(queue, 'inexistente-99999').length, 0);

  // filterPrintHistory também suporta acento e F7 com zeros à esquerda
  const printRes = filterPrintHistory(
    [
      {
        id: 'p1',
        timestamp: Date.now(),
        formattedDate: '02/12/2026 10:00',
        productName: 'CAFÉ 3 CORAÇÕES',
        f7: '006055',
        paper: 'A6',
        formatLabel: 'A6',
        copies: 2,
        status: 'confirmed',
      },
    ],
    { period: 'all', query: 'cafe 6055' }
  );
  assert.equal(printRes.length, 1);

  // PrintHistoryModal renderiza a barra de pesquisa na aba Fila de Produtos e exibe os cartazes
  const modalHtml = renderToStaticMarkup(
    <PrintHistoryModal isOpen={true} onClose={() => {}} />
  );
  assert.match(modalHtml, /id="history-product-search"/);
  assert.match(modalHtml, /Pesquisar na fila por nome do produto ou código F7/);
  assert.match(modalHtml, /CAFÉ 3 CORAÇÕES/);
  assert.match(modalHtml, /48113/);

  clearProductQueueHistory();
});

test('Edição em lote: atalhos globais ↑/↓ alternam Nome, Complemento e Preço com foco travado apenas durante o lote', async () => {
  const {
    resolveBatchFieldTarget,
    resolveNextBatchField,
    getBatchFieldArrowDirection,
  } = await import('../src/features/cartazes/keyboard');
  const { ShortcutsModal } = await import('../src/components/common/ShortcutsModal');

  const allAvailable = { name: true, complement: true, price: true };

  // Ciclo circular para baixo e para cima
  assert.equal(resolveNextBatchField('name', 'next', allAvailable), 'complement');
  assert.equal(resolveNextBatchField('complement', 'next', allAvailable), 'price');
  assert.equal(resolveNextBatchField('price', 'next', allAvailable), 'name');
  assert.equal(resolveNextBatchField('name', 'prev', allAvailable), 'price');
  assert.equal(resolveNextBatchField('price', 'prev', allAvailable), 'complement');
  assert.equal(resolveNextBatchField('complement', 'prev', allAvailable), 'name');

  // Quando PSD desabilita Complemento (ou Nome), pula automaticamente o campo indisponível
  const noComplement = { name: true, complement: false, price: true };
  assert.equal(resolveNextBatchField('name', 'next', noComplement), 'price');
  assert.equal(resolveNextBatchField('price', 'prev', noComplement), 'name');
  assert.equal(resolveBatchFieldTarget(noComplement, 'complement'), 'name');

  const onlyPrice = { name: false, complement: false, price: true };
  assert.equal(resolveBatchFieldTarget(onlyPrice, 'name'), 'price');
  assert.equal(resolveNextBatchField('price', 'next', onlyPrice), 'price');
  assert.equal(resolveNextBatchField(null, 'next', onlyPrice, 'name'), 'price');

  const baseCtx = {
    isBatchActive: true,
    isEditorSection: true,
    isSurgicalOpen: false,
    hasModalOpen: false,
    focusedField: 'name' as const,
    hasCanvasSelection: false,
    isOtherTextFieldFocused: false,
  };
  const keyEvent = (
    key: string,
    mods?: Partial<{ altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }>
  ) => ({
    key,
    altKey: Boolean(mods?.altKey),
    ctrlKey: Boolean(mods?.ctrlKey),
    metaKey: Boolean(mods?.metaKey),
    shiftKey: Boolean(mods?.shiftKey),
  });

  // Setas Cima/Baixo ativas no lote; Esquerda/Direita permanecem livres no texto
  assert.equal(getBatchFieldArrowDirection(keyEvent('ArrowDown'), baseCtx), 'next');
  assert.equal(getBatchFieldArrowDirection(keyEvent('ArrowUp'), baseCtx), 'prev');
  assert.equal(getBatchFieldArrowDirection(keyEvent('ArrowLeft'), baseCtx), null);
  assert.equal(getBatchFieldArrowDirection(keyEvent('ArrowRight'), baseCtx), null);

  // Modificadores (Alt+Arrow, Ctrl+Arrow, Shift+Arrow) não disparam troca de campo
  assert.equal(getBatchFieldArrowDirection(keyEvent('ArrowDown', { altKey: true }), baseCtx), null);
  assert.equal(getBatchFieldArrowDirection(keyEvent('ArrowUp', { shiftKey: true }), baseCtx), null);
  assert.equal(getBatchFieldArrowDirection(keyEvent('ArrowDown', { ctrlKey: true }), baseCtx), null);

  // Desativado fora da edição em lote, fora da aba editor, com modal aberto ou editor cirúrgico aberto
  assert.equal(getBatchFieldArrowDirection(keyEvent('ArrowDown'), { ...baseCtx, isBatchActive: false }), null);
  assert.equal(getBatchFieldArrowDirection(keyEvent('ArrowDown'), { ...baseCtx, isEditorSection: false }), null);
  assert.equal(getBatchFieldArrowDirection(keyEvent('ArrowDown'), { ...baseCtx, hasModalOpen: true }), null);
  assert.equal(getBatchFieldArrowDirection(keyEvent('ArrowDown'), { ...baseCtx, isSurgicalOpen: true }), null);

  // Sem foco em um dos 3 campos: respeita camada selecionada no canvas ou outro input focado, mas puxa o foco quando neutro
  assert.equal(
    getBatchFieldArrowDirection(keyEvent('ArrowDown'), {
      ...baseCtx,
      focusedField: null,
      hasCanvasSelection: true,
    }),
    null
  );
  assert.equal(
    getBatchFieldArrowDirection(keyEvent('ArrowDown'), {
      ...baseCtx,
      focusedField: null,
      isOtherTextFieldFocused: true,
    }),
    null
  );
  assert.equal(
    getBatchFieldArrowDirection(keyEvent('ArrowDown'), {
      ...baseCtx,
      focusedField: null,
      hasCanvasSelection: false,
      isOtherTextFieldFocused: false,
    }),
    'next'
  );

  // ShortcutsModal documenta o atalho de edição em lote
  const shortcutsHtml = renderToStaticMarkup(
    <ShortcutsModal isOpen={true} onClose={() => {}} />
  );
  assert.match(shortcutsHtml, /Na edição em lote, alternar entre Nome, Complemento e Preço com foco travado/);

  // App.tsx integra refs, atributos data-batch-field, badge visual e handler de teclado
  const appSource = readFileSync('src/App.tsx', 'utf-8');
  assert.match(appSource, /data-batch-field="name"/);
  assert.match(appSource, /data-batch-field="complement"/);
  assert.match(appSource, /data-batch-field="price"/);
  assert.match(appSource, /sk-batch-kbd-badge/);
  assert.match(appSource, /getBatchFieldArrowDirection/);
  assert.match(appSource, /resolveNextBatchField/);
});

test('Menu lateral: atalhos F1–F4 e F6 alternam entre as abas do programa sem conflitar com modificadores do sistema', async () => {
  const { SECTION_SHORTCUTS, getSectionShortcutTarget } = await import(
    '../src/features/cartazes/keyboard'
  );
  const { ShortcutsModal } = await import('../src/components/common/ShortcutsModal');

  const ev = (
    key: string,
    mods?: Partial<{ altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }>
  ) => ({
    key,
    altKey: Boolean(mods?.altKey),
    ctrlKey: Boolean(mods?.ctrlKey),
    metaKey: Boolean(mods?.metaKey),
    shiftKey: Boolean(mods?.shiftKey),
  });

  // F1..F4 e F6 mapeados na ordem exata do menu lateral (F5/Scantech removido a pedido do Lucas)
  assert.deepEqual(
    SECTION_SHORTCUTS.map(s => `${s.key}:${s.section}`),
    [
      'F1:editor',
      'F2:library',
      'F3:import',
      'F4:offers',
      'F6:conductor',
    ]
  );

  assert.equal(getSectionShortcutTarget(ev('F1'))?.section, 'editor');
  assert.equal(getSectionShortcutTarget(ev('F2'))?.section, 'library');
  assert.equal(getSectionShortcutTarget(ev('F3'))?.section, 'import');
  assert.equal(getSectionShortcutTarget(ev('F4'))?.section, 'offers');
  assert.equal(getSectionShortcutTarget(ev('F5')), null);
  assert.equal(getSectionShortcutTarget(ev('F6'))?.section, 'conductor');

  // Abas dependentes da biblioteca pedem refresh quando ainda não carregada
  assert.equal(getSectionShortcutTarget(ev('F2'))?.needsLibraryRefresh, true);
  assert.equal(getSectionShortcutTarget(ev('F4'))?.needsLibraryRefresh, true);
  assert.equal(getSectionShortcutTarget(ev('F6'))?.needsLibraryRefresh, true);

  // Não interfere com Alt+F4, Ctrl+F5, Shift+F3 ou F7+
  assert.equal(getSectionShortcutTarget(ev('F4', { altKey: true })), null);
  assert.equal(getSectionShortcutTarget(ev('F5', { ctrlKey: true })), null);
  assert.equal(getSectionShortcutTarget(ev('F3', { shiftKey: true })), null);
  assert.equal(getSectionShortcutTarget(ev('F1', { metaKey: true })), null);
  assert.equal(getSectionShortcutTarget(ev('F7')), null);
  assert.equal(getSectionShortcutTarget(ev('F12')), null);

  // ShortcutsModal exibe a seção Navegação (Menu Lateral) com F1..F4 e F6
  const shortcutsHtml = renderToStaticMarkup(
    <ShortcutsModal isOpen={true} onClose={() => {}} />
  );
  assert.match(shortcutsHtml, /Navegação \(Menu Lateral\)/);
  assert.match(shortcutsHtml, /Abrir Editor de Cartazes/);
  assert.match(shortcutsHtml, /Abrir Meus Cartazes/);
  assert.match(shortcutsHtml, /Abrir Condutor de Impressão/);

  // App.tsx exibe os indicadores F1..F4 e F6 e conecta o handler global
  const appSource = readFileSync('src/App.tsx', 'utf-8');
  assert.match(appSource, /getSectionShortcutTarget/);
  for (const key of ['F1', 'F2', 'F3', 'F4', 'F6']) {
    assert.match(appSource, new RegExp(`aria-keyshortcuts="${key}"`));
    assert.match(appSource, new RegExp(`<kbd className="sk-sidebar-kbd">${key}</kbd>`));
  }
});





