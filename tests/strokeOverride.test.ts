// Etapa 1 (núcleo) do caso "texto muito em negrito" (2026-12-30):
// override de traçado das partes de texto do modelo, definido no app.
// Cobre a resolução do traçado efetivo, a aplicação em lote, o setter
// imutável e a persistência do campo no documento (.skcartaz).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDocument, deserialize, serialize } from '../src/features/cartazes/serialization';
import { validate } from '../src/features/cartazes/validation';
import {
  effectivePartStroke,
  setPartStrokeSizeOverride,
  withEffectiveStrokes,
} from '../src/features/cartazes/strokeOverride';
import type { Cartaz, ImportedPricePart } from '../src/features/cartazes/types';

const BOUNDS = { left: 5, top: 5, right: 95, bottom: 30 };

function titlePart(extra: Partial<ImportedPricePart> = {}): ImportedPricePart {
  return {
    role: 'title',
    layerId: 'tt',
    bounds: BOUNDS,
    color: '#000000',
    originalText: 'MAÇÃ',
    stroke: { size: 5, color: '#000000' },
    ...extra,
  } as ImportedPricePart;
}

test('effectivePartStroke: sem override devolve o traçado original', () => {
  assert.deepEqual(effectivePartStroke(titlePart()), { size: 5, color: '#000000' });
});

test('effectivePartStroke: override 0 remove o traçado', () => {
  assert.equal(effectivePartStroke(titlePart({ strokeSizeOverride: 0 })), undefined);
});

test('effectivePartStroke: override N troca o tamanho e mantém a cor', () => {
  assert.deepEqual(effectivePartStroke(titlePart({ strokeSizeOverride: 2.5 })), {
    size: 2.5,
    color: '#000000',
  });
});

test('effectivePartStroke: parte sem traçado nunca ganha um', () => {
  const part = titlePart({ stroke: undefined, strokeSizeOverride: 3 });
  assert.equal(effectivePartStroke(part), undefined);
});

test('effectivePartStroke: override inválido é ignorado (vale o original)', () => {
  assert.deepEqual(effectivePartStroke(titlePart({ strokeSizeOverride: Number.NaN })), {
    size: 5,
    color: '#000000',
  });
  assert.deepEqual(effectivePartStroke(titlePart({ strokeSizeOverride: -1 })), {
    size: 5,
    color: '#000000',
  });
});

test('withEffectiveStrokes: sem overrides devolve o mesmo array', () => {
  const parts = [titlePart(), titlePart({ layerId: 't2', stroke: { size: 2, color: '#111111' } })];
  assert.equal(withEffectiveStrokes(parts), parts);
});

test('withEffectiveStrokes: aplica só nas partes com override', () => {
  const sem = titlePart({ layerId: 't2', stroke: { size: 2, color: '#111111' } });
  const com = titlePart({ strokeSizeOverride: 0 });
  const out = withEffectiveStrokes([com, sem]);
  assert.notEqual(out[0], com);
  assert.equal(out[0].stroke, undefined);
  assert.equal(out[0].strokeSizeOverride, 0);
  assert.equal(out[1], sem);
});

test('setPartStrokeSizeOverride: define sem mutar a original', () => {
  const part = titlePart();
  const next = setPartStrokeSizeOverride(part, 0);
  assert.equal(next.strokeSizeOverride, 0);
  assert.equal(part.strokeSizeOverride, undefined);
  assert.deepEqual(next.stroke, { size: 5, color: '#000000' });
});

test('setPartStrokeSizeOverride: null remove o campo', () => {
  const part = titlePart({ strokeSizeOverride: 2 });
  const next = setPartStrokeSizeOverride(part, null);
  assert.equal('strokeSizeOverride' in next, false);
  assert.equal(setPartStrokeSizeOverride(titlePart(), null).strokeSizeOverride, undefined);
});

test('setPartStrokeSizeOverride: rejeita valores inválidos', () => {
  assert.throws(() => setPartStrokeSizeOverride(titlePart(), Number.NaN));
  assert.throws(() => setPartStrokeSizeOverride(titlePart(), -3));
  assert.throws(() => setPartStrokeSizeOverride(titlePart(), Number.POSITIVE_INFINITY));
});

function documentWithPart(part: ImportedPricePart): Cartaz {
  const base = createDocument();
  return {
    ...base,
    layout: {
      template: 'imported-psd',
      paper: 'A5',
      orientation: 'portrait',
      artwork: {
        kind: 'imported-psd',
        compatibility: 'ready',
        source: { fileName: 'ref.psd', sha256: 'a'.repeat(64), sourcePath: '/tmp/ref.psd' },
        canvas: { width: 100, height: 100, resolutionPpi: 300, fit: 'contain' },
        staticBackground:
          'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
        originalPreview:
          'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
        priceParts: [
          { role: 'whole', layerId: 'pw', bounds: { left: 10, top: 40, right: 60, bottom: 80 }, color: '#ff0000' },
          { role: 'fraction', layerId: 'pf', bounds: { left: 62, top: 40, right: 90, bottom: 65 }, color: '#ff0000' },
        ],
        templateParts: [part],
        layers: [],
        warnings: [],
      },
    } as any,
  } as Cartaz;
}

test('persistência: override sobrevive a serialize → deserialize', () => {
  const doc = documentWithPart(titlePart({ strokeSizeOverride: 0 }));
  const restored = deserialize(serialize(doc));
  validate(restored);
  const part = (restored.layout as any).artwork.templateParts[0] as ImportedPricePart;
  assert.equal(part.strokeSizeOverride, 0);
  assert.deepEqual(part.stroke, { size: 5, color: '#000000' });
});

test('persistência: documento sem override faz round-trip idêntico', () => {
  const doc = documentWithPart(titlePart());
  assert.deepEqual(deserialize(serialize(doc)), doc);
});

// --- Etapa 2: caminho da interface (patch de propriedade da parte) ---------

test('patch da interface: define e remove o override na parte de texto', async () => {
  const { applyPartPropertyUpdateToDocument } = await import('../src/hooks/useCartaz');
  const doc = documentWithPart(titlePart());

  const withOverride = applyPartPropertyUpdateToDocument(doc, 'title:tt', { strokeSizeOverride: 0 });
  const part = (withOverride.layout as any).artwork.templateParts[0] as ImportedPricePart;
  assert.equal(part.strokeSizeOverride, 0);
  assert.deepEqual(part.stroke, { size: 5, color: '#000000' });
  // documento original intacto e listas não tocadas preservam a referência
  assert.equal((doc.layout as any).artwork.templateParts[0].strokeSizeOverride, undefined);
  assert.equal((withOverride.layout as any).artwork.priceParts, (doc.layout as any).artwork.priceParts);

  const restored = applyPartPropertyUpdateToDocument(withOverride, 'title:tt', { strokeSizeOverride: null });
  const partBack = (restored.layout as any).artwork.templateParts[0] as ImportedPricePart;
  assert.equal('strokeSizeOverride' in partBack, false);
});

test('patch da interface: valor inválido não altera a parte', async () => {
  const { applyPartPropertyUpdateToDocument } = await import('../src/hooks/useCartaz');
  const doc = documentWithPart(titlePart());
  const out = applyPartPropertyUpdateToDocument(doc, 'title:tt', {
    strokeSizeOverride: Number.NaN,
  });
  const part = (out.layout as any).artwork.templateParts[0] as ImportedPricePart;
  assert.equal(part.strokeSizeOverride, undefined);
});

test('resetar tudo também restaura o traçado original', async () => {
  const { applyPartAdjustmentToDocument, applyPartPropertyUpdateToDocument } = await import(
    '../src/hooks/useCartaz'
  );
  let doc = documentWithPart(titlePart({ customColor: '#123456' }));
  doc = applyPartPropertyUpdateToDocument(doc, 'title:tt', { strokeSizeOverride: 0 });
  const reset = applyPartAdjustmentToDocument(doc, '*', null);
  const part = (reset.layout as any).artwork.templateParts[0] as ImportedPricePart;
  assert.equal(part.strokeSizeOverride, undefined);
  assert.equal(part.customColor, undefined);
  assert.deepEqual(part.stroke, { size: 5, color: '#000000' });
});
