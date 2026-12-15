/**
 * Metadados versionados do Skalee Cartaz gravados no próprio PSD
 * (correção pós-homologação 2026-12-10, item F-02).
 *
 * PROBLEMA (H19 da homologação v1): um PSD exportado pelo app guarda as
 * camadas de preço já na geometria FINAL (pós-layout de caixa/destaque).
 * Ao reabrir esse PSD, o importador só enxerga a geometria final e o
 * exportador a interpreta como geometria ORIGINAL (pré-layout): o layout
 * é reaplicado sobre si mesmo a cada ciclo (fator ×0,64 por salvamento no
 * modo caixa) e o preço encolhe/desloca sem o usuário mudar nada.
 *
 * SOLUÇÃO ARQUITETURAL: a geometria do artwork é SEMPRE a geometria
 * original (pré-layout) — é o invariante que a prévia e o exportador já
 * compartilham no fluxo do documento .skcartaz. Para o invariante
 * sobreviver à viagem pelo arquivo PSD, cada exportação grava no XMP do
 * PSD um bloco JSON versionado com, para cada parte do artwork:
 *   - a geometria ORIGINAL (bounds + transform TySh);
 *   - o ajuste manual do usuário (spec de ajuste, quando existe);
 *   - a geometria FINAL e o texto final com que a parte foi gravada.
 * Na reimportação, o importador confere cada parte contra a geometria
 * final gravada (texto + bounds): parte consistente → geometria original
 * restaurada; parte divergente (editada no Photoshop depois da
 * exportação) → a geometria atual é adotada como nova geometria daquela
 * parte e o fato é sinalizado (metadado desatualizado, por parte). Um
 * fingerprint estrutural do documento inteiro complementa a checagem.
 *
 * O motor de preço NUNCA é desligado para PSDs já exportados: ele apenas
 * volta a receber a geometria original correta, como no fluxo do
 * documento. PSD sem metadados (externo, ou exportado por versão antiga)
 * segue o comportamento de sempre: a geometria lida é a geometria da arte.
 *
 * Canal de persistência: elemento `<skalee:cartaz>` dentro do XMP
 * (`imageResources.xmpMetadata`), com o JSON em base64 (UTF-8). O XMP
 * original do arquivo (Photoshop) é preservado — o elemento é inserido
 * antes de `</rdf:RDF>` ou substituído se já existir. Se o Photoshop
 * descartar o elemento ao salvar, o arquivo degrada com segurança para
 * "PSD externo" (sem restauração), nunca para um estado quebrado.
 */

import type { Layer, Psd } from 'ag-psd';

/**
 * Versão do bloco de metadados. v2 (2026-12-11) adiciona o campo opcional
 * `expansion` (fatores da expansão horizontal de preços aplicados na
 * exportação); blocos v1 continuam legíveis — sem o campo, nenhuma
 * expansão é presumida. Versões mais novas que a suportada são recusadas
 * pela leitura, como sempre.
 */
export const SKALEE_PSD_METADATA_VERSION = 2;
/** Versão do app que grava os metadados (espelha o package.json). */
export const SKALEE_APP_VERSION = '0.11.9';

const XMP_OPEN = '<skalee:cartaz';
const XMP_CLOSE = '</skalee:cartaz>';
const XMP_NS = 'https://skalee.dev/ns/cartaz/1.0/';

/**
 * Tolerância (px) da checagem de consistência por parte: o Photoshop pode
 * re-renderizar o bitmap de uma camada de texto com 1px de diferença ao
 * salvar sem edição real. Acima disto, a parte é considerada editada
 * externamente (metadado desatualizado para ela).
 */
export const SKALEE_PART_CONSISTENCY_TOLERANCE_PX = 2;

export type SkaleeBox = { left: number; top: number; right: number; bottom: number };
export type SkaleeTransform6 = [number, number, number, number, number, number];

/** Ajuste manual do usuário, na mesma forma do spec de exportação. */
export type SkaleeStoredAdjustment = {
  dx: number;
  dy: number;
  scale: number;
  scaleX?: number;
  scaleY?: number;
  rotation?: number;
  customText?: string;
  customColor?: string;
  hidden?: boolean;
};

export type SkaleeStoredPart = {
  layerId: string;
  role: string;
  /** Geometria ORIGINAL (pré-layout) da parte no artwork. */
  originalBounds: SkaleeBox;
  originalTransform: SkaleeTransform6 | null;
  /**
   * Texto ORIGINAL da parte — o texto para o qual a geometria original
   * foi autorada. Sem ele, o fit do inteiro pareia o transform original
   * com o texto ATUAL do arquivo reaberto (ex.: "9" gravado por uma
   * exportação anterior) e devolve a geometria do texto antigo
   * (diagnóstico da cadeia P14, 2026-12-10).
   */
  originalText: string | null;
  /** Ajuste manual vigente na exportação (null = sem ajuste). */
  adjustment: SkaleeStoredAdjustment | null;
  /** Geometria FINAL (pós-layout) com que a parte foi gravada no PSD. */
  finalBounds: SkaleeBox;
  /** Texto final gravado na camada (null para partes não-texto). */
  finalText: string | null;
};

/**
 * Parte VIRTUAL da caixa (a faixa injetada não existe como camada na arte
 * original — é gerada a cada exportação). Sem registrar os ajustes
 * manuais dessas partes, a reimportação os perdia e a faixa reexportada
 * saía em outro tamanho (fator do ajuste de grupo, ex.: 0,78, sumia).
 * Bounds: a geometria dinâmica da parte no artwork (a exportação a
 * reconstrói deterministicamente a cada vez e compõe o ajuste sobre ela).
 */
export type SkaleeVirtualPart = {
  layerId: string;
  role: string;
  bounds: SkaleeBox;
  adjustment: SkaleeStoredAdjustment | null;
  /** Texto original da parte virtual (ex.: inteiro da faixa da caixa) —
   * sem ele o editor não reconstrói a faixa após a reimportação. */
  text?: string;
};

/**
 * Registro da expansão horizontal aplicada na exportação (v2). Os fatores
 * são os do PLANO calculado da geometria original restaurada — é esse
 * registro que torna a regra auditável e impede a multiplicação do fator
 * no ciclo exportar → reimportar → reexportar: na reimportação as partes
 * voltam à geometria original (originalBounds/originalTransform) e o plano
 * recalculado sobre ela produz o mesmo fator, nunca um fator novo sobre a
 * geometria já expandida.
 */
export type SkaleeExpansionRecord = {
  ruleVersion: number;
  /** Fator aplicado ao conjunto principal (1 = sem expansão). */
  main: number;
  /** Fator aplicado ao conjunto da caixa (1 = sem expansão/sem caixa). */
  box: number;
};

/**
 * Registro de conversão de formato (2026-12-12, plano A6→A5 aprovado com
 * as decisões D1–D7). Gravado na CÓPIA convertida pela ação explícita
 * "Converter formato…": o retrato PRÉ-conversão (canvas de origem e os
 * originais de cada parte como estavam antes da reescala) que permite a
 * volta guiada "Restaurar formato original" SEM recomputar fator — os
 * valores voltam do registro, bit a bit. Os originais da cópia em si
 * (parts[]) já são os CONVERTIDOS, consistentes com o canvas novo.
 *
 * Campo opcional de v2, como `expansion`: builds que não o conhecem o
 * ignoram e restauram os originais convertidos normalmente (degradação
 * segura, sem bump de versão). A cópia compatível v1 o OMITE, como já
 * omite `expansion`. Escopo honesto da "volta exata": canvas, originais,
 * transforms, ajustes e textos voltam exatos (vêm do registro); bitmaps
 * raster passam por duas interpolações — e o arquivo original nunca foi
 * tocado, continua sendo a referência em disco.
 */
/**
 * Retrato dos blocos de impressão do Photoshop gravados no PSD-fonte
 * (image resources 1062 PrintScale e 1083 PrintStyle), capturado ANTES
 * de qualquer ajuste de impressão da conversão (2026-12-12 — decisão do
 * Lucas: a conversão ajusta a escala de impressão gravada; a opção
 * "tamanho real" a substitui pela configuração de 100%). É ele que
 * permite à volta guiada restaurar os blocos de impressão EXATAMENTE
 * como os originais (os valores voltam do registro, e a serialização do
 * ag-psd sobre os mesmos valores reproduz os mesmos bytes — a
 * preservação byte a byte dos blocos não ajustados já era o
 * comportamento provado da exportação normal). `null` = o bloco NÃO
 * existia na fonte (a restauração o remove da cópia, se presente).
 * Os demais blocos (1082, 1085, 1011, 10000) nunca são ajustados e
 * viajam verbatim pela leitura/escrita — não precisam de retrato.
 */
export type SkaleePrintScaleSnapshot = {
  style: string;
  x: number;
  y: number;
  scale: number;
};

export type SkaleeUnitsValueSnapshot = {
  value: number;
  units: string;
};

export type SkaleePrintStyleSnapshot = {
  caption?: boolean;
  calibrationBars?: boolean;
  registrationMarks?: boolean;
  cornerCropMarks?: boolean;
  centerCropMarks?: boolean;
  labels?: boolean;
  negative?: boolean;
  emulsionDown?: boolean;
  interpolate?: boolean;
  backgroundColor?: { r: number; g: number; b: number };
  border?: SkaleeUnitsValueSnapshot;
  bleed?: SkaleeUnitsValueSnapshot;
  resolution?: SkaleeUnitsValueSnapshot;
  vectorData?: boolean;
  pagePosition?: string;
  left?: SkaleeUnitsValueSnapshot;
  top?: SkaleeUnitsValueSnapshot;
  scale?: number;
  cropWhenPrinting?: boolean;
  cropRect?: { top: number; left: number; bottom: number; right: number };
};

export type SkaleeSourcePrintSettings = {
  printScale: SkaleePrintScaleSnapshot | null;
  printStyle: SkaleePrintStyleSnapshot | null;
};

export type SkaleeFormatConversionRecord = {
  /** Rótulo do formato de origem (ex.: 'A6'). */
  fromPaper: string;
  /** Rótulo do formato-alvo (ex.: 'A5'). */
  toPaper: string;
  fromCanvas: { width: number; height: number };
  toCanvas: { width: number; height: number };
  ppi: number;
  /** Fator uniforme aplicado na conversão (min(fx, fy) — decisão D1). */
  factor: number;
  /** Deslocamento de centralização aplicado (decisão D1). */
  offsetX: number;
  offsetY: number;
  convertedAt: string;
  /** Originais PRÉ-conversão, no mesmo formato das partes gravadas. */
  sourceOriginals: Array<{
    layerId: string;
    role: string;
    originalBounds: SkaleeBox;
    originalTransform: SkaleeTransform6 | null;
    originalText: string | null;
    adjustment: SkaleeStoredAdjustment | null;
  }>;
  /** Partes virtuais PRÉ-conversão (faixa da caixa), quando existiam. */
  sourceVirtualParts?: SkaleeVirtualPart[];
  /**
   * Blocos de impressão PRÉ-conversão (1062/1083), quando a fonte tinha
   * ao menos um deles. Ausente em registros gravados por builds
   * anteriores ao ajuste de impressão: nesses, os blocos da cópia já
   * são os originais verbatim (nada foi ajustado) e a volta os mantém.
   */
  sourcePrintSettings?: SkaleeSourcePrintSettings;
};

/**
 * Registro da preparação para o Expositor 2×2 pelo driver Epson
 * (2026-12-15, proposta aprovada com as decisões D1–D8). Gravado SOMENTE
 * nas cópias produzidas pela ação "Preparar cópia para Expositor 2×2
 * (driver Epson)…": a procedência da cópia (canvas/PPI da fonte e do
 * alvo, fator, retrato dos blocos de impressão pré-ajuste e o desfecho
 * da preparação de impressão). É um derivado de SAÍDA — diferente do
 * registro `conversion`, ele NÃO sustenta nenhuma "volta" guiada (D4:
 * sem Restaurar na v1; o arquivo original intacto é a referência).
 *
 * Campo opcional de v2, como `conversion`: builds que não o conhecem o
 * ignoram. Um registro malformado degrada isolado (o campo some) sem
 * derrubar a restauração de geometria do bloco — mesma filosofia do
 * registro de conversão.
 */
export type SkaleeExpositorDriverPrintPrep = {
  /** 'written': 100%/Top 0/Left gravados; 'fallback': posição verbatim + checklist. */
  status: 'written' | 'fallback';
  positionWritten: boolean;
  /** Largura da mídia validada (mm), quando lida do DEVMODE. */
  mediaWidthMm?: number;
  /** Left gravado (mm), quando a posição foi calculada. */
  leftMm?: number;
};

export type SkaleeExpositorDriverRecord = {
  kind: 'epson-2x2-driver-a3';
  preparedAt: string;
  sourceCanvas: { width: number; height: number };
  sourcePpi: number;
  targetCanvas: { width: number; height: number };
  targetPpi: number;
  /** DPI efetivo no expositor montado (o driver amplia ×2): targetPpi / 2. */
  effectiveDriverPpi: number;
  /** Fator uniforme aplicado (min(fx, fy)). */
  factor: number;
  offsetX: number;
  offsetY: number;
  /** Blocos de impressão PRÉ-ajuste (1062/1083), quando a fonte os tinha. */
  sourcePrintSettings?: SkaleeSourcePrintSettings;
  printPrep: SkaleeExpositorDriverPrintPrep;
};

export type SkaleePsdMetadata = {
  app: 'skalee-cartaz';
  version: number;
  appVersion: string;
  exportedAt: string;
  /** Modo/modelo da exportação ('oferta' | 'caixa' | 'destaque' | ...). */
  mode: string;
  page: { width: number; height: number };
  /** Fingerprint estrutural do PSD final (ver computePsdStructureFingerprint). */
  fingerprint: string;
  parts: SkaleeStoredPart[];
  /** Partes virtuais da caixa com ajustes a preservar (opcional). */
  virtualParts?: SkaleeVirtualPart[];
  /** Expansão horizontal aplicada nesta exportação (v2, opcional). */
  expansion?: SkaleeExpansionRecord;
  /**
   * Conversão de formato que gerou este arquivo (v2, opcional) — só
   * existe em cópias produzidas por "Converter formato…"; exportações
   * comuns nunca o gravam.
   */
  conversion?: SkaleeFormatConversionRecord;
  /**
   * Preparação para o Expositor 2×2 (driver Epson) que gerou este
   * arquivo (v2, opcional) — só existe nas cópias da ação própria;
   * exportações comuns e conversões nunca o gravam.
   */
  expositorDriver?: SkaleeExpositorDriverRecord;
};

export type SkaleeMetadataReadResult =
  | { status: 'absent' }
  | { status: 'incompatible'; reason: string }
  | { status: 'ok'; metadata: SkaleePsdMetadata };

export type SkaleeOriginalEntry = {
  layerId: string;
  role: string;
  bounds: SkaleeBox;
  transform: SkaleeTransform6 | null;
  adjustment: SkaleeStoredAdjustment | null;
  /** Texto original da parte no artwork (ver SkaleeStoredPart). */
  originalText?: string | null;
};

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function fnv1a(input: string, seed: number): number {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function encodeBase64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

function decodeBase64Utf8(encoded: string): string {
  const binary = atob(encoded.replace(/\s+/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

/**
 * Resolve uma camada pelo id de caminho ("0", "1.2", ...) — o mesmo
 * esquema de ids do importador (índices separados por ponto).
 */
export function resolveLayerByPathId(
  children: Layer[] | undefined,
  pathId: string
): Layer | null {
  if (!children || !pathId) return null;
  const segments = pathId.split('.').map(segment => Number(segment));
  if (segments.some(segment => !Number.isInteger(segment) || segment < 0)) return null;
  let nodes: Layer[] | undefined = children;
  let current: Layer | null = null;
  for (const segment of segments) {
    if (!nodes || segment >= nodes.length) return null;
    current = nodes[segment];
    nodes = current.children;
  }
  return current;
}

/**
 * Caixa geométrica FINAL comparável de uma camada. Para camadas de forma
 * vetorial (ex.: a régua dos centavos), o ag-psd deriva os bounds, ao
 * reler o arquivo, dos extremos dos nós do vetor — não da caixa gravada
 * na camada —, logo a conferência de consistência usa os extremos dos
 * nós dos dois lados (gravação e reimportação). Para as demais camadas,
 * valem os bounds da camada.
 */
export function layerFinalGeometryBox(layer: Layer): SkaleeBox {
  const paths = (layer as unknown as { vectorMask?: { paths?: Array<{ knots?: Array<{ points?: number[] }> }> } })
    .vectorMask?.paths;
  if (paths && paths.length > 0) {
    let left = Number.POSITIVE_INFINITY;
    let top = Number.POSITIVE_INFINITY;
    let right = Number.NEGATIVE_INFINITY;
    let bottom = Number.NEGATIVE_INFINITY;
    let found = false;
    for (const path of paths) {
      for (const knot of path.knots ?? []) {
        const points = knot.points ?? [];
        for (let i = 0; i + 1 < points.length; i += 2) {
          found = true;
          if (points[i] < left) left = points[i];
          if (points[i] > right) right = points[i];
          if (points[i + 1] < top) top = points[i + 1];
          if (points[i + 1] > bottom) bottom = points[i + 1];
        }
      }
    }
    if (found) {
      return { left: Math.round(left), top: Math.round(top), right: Math.round(right), bottom: Math.round(bottom) };
    }
  }
  return {
    left: layer.left ?? 0,
    top: layer.top ?? 0,
    right: layer.right ?? 0,
    bottom: layer.bottom ?? 0,
  };
}

function layerSignature(layer: Layer, pathId: string): string {
  const transform = layer.text?.transform;
  const transformText = Array.isArray(transform) && transform.length === 6
    ? transform.map(value => round4(value)).join(',')
    : '';
  const box = layerFinalGeometryBox(layer);
  return [
    pathId,
    layer.name ?? '',
    layer.hidden ? '1' : '0',
    layer.text?.text ?? '',
    `${box.left},${box.top},${box.right},${box.bottom}`,
    transformText,
  ].join('|');
}

/**
 * Fingerprint estrutural do documento: camadas em ordem (caminho, nome,
 * visibilidade, texto, bounds e transform), sem pixels. Serve para
 * detectar QUALQUER edição externa posterior à exportação; a decisão de
 * restaurar é por parte (ver checkSkaleePartConsistency), o fingerprint
 * é a evidência global registrada nos metadados.
 */
export function computePsdStructureFingerprint(psd: Psd): string {
  const lines: string[] = [`${psd.width}x${psd.height}`];
  const walk = (nodes: Layer[] | undefined, prefix: string): void => {
    if (!nodes) return;
    nodes.forEach((layer, index) => {
      const id = prefix ? `${prefix}.${index}` : String(index);
      lines.push(layerSignature(layer, id));
      if (layer.children) walk(layer.children, id);
    });
  };
  walk(psd.children, '');
  const joined = lines.join('\n');
  const hi = fnv1a(joined, 0x811c9dc5).toString(16).padStart(8, '0');
  const lo = fnv1a(joined, 0x01000193).toString(16).padStart(8, '0');
  return `${hi}${lo}`;
}

// ---------------------------------------------------------------------------
// Escrita (exportação)
// ---------------------------------------------------------------------------

function serializeMetadata(metadata: SkaleePsdMetadata): string {
  return encodeBase64Utf8(JSON.stringify(metadata));
}

function embedInXmp(existingXmp: string | undefined, payload: string): string {
  const element = `${XMP_OPEN} xmlns:skalee="${XMP_NS}">${payload}${XMP_CLOSE}`;
  if (existingXmp && existingXmp.includes(XMP_OPEN)) {
    return existingXmp.replace(
      new RegExp(`${XMP_OPEN}[^>]*>[^<]*${XMP_CLOSE.replace(/\//g, '\\/')}`),
      element
    );
  }
  if (existingXmp && existingXmp.includes('</rdf:RDF>')) {
    return existingXmp.replace('</rdf:RDF>', `${element}\n</rdf:RDF>`);
  }
  return (
    `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>\n` +
    `<x:xmpmeta xmlns:x="adobe:ns:meta/">\n` +
    `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">\n` +
    `${element}\n</rdf:RDF>\n</x:xmpmeta>\n<?xpacket end="w"?>`
  );
}

/**
 * Monta o bloco de metadados a partir da geometria ORIGINAL das partes
 * (mapa layerId → original) e da geometria FINAL presente no PSD já
 * montado para gravação. Partes cuja camada não é encontrada no PSD final
 * são omitidas (não há final contra o qual conferir na reimportação).
 */
/** Cópia profunda do registro de conversão (sem aliasing com o chamador). */
export function cloneSkaleeConversionRecord(
  record: SkaleeFormatConversionRecord
): SkaleeFormatConversionRecord {
  return {
    fromPaper: record.fromPaper,
    toPaper: record.toPaper,
    fromCanvas: { ...record.fromCanvas },
    toCanvas: { ...record.toCanvas },
    ppi: record.ppi,
    factor: record.factor,
    offsetX: record.offsetX,
    offsetY: record.offsetY,
    convertedAt: record.convertedAt,
    sourceOriginals: record.sourceOriginals.map(entry => ({
      layerId: entry.layerId,
      role: entry.role,
      originalBounds: { ...entry.originalBounds },
      originalTransform: entry.originalTransform ? [...entry.originalTransform] : null,
      originalText: entry.originalText,
      adjustment: entry.adjustment ? { ...entry.adjustment } : null,
    })),
    ...(record.sourceVirtualParts && record.sourceVirtualParts.length > 0
      ? {
          sourceVirtualParts: record.sourceVirtualParts.map(part => ({
            ...part,
            bounds: { ...part.bounds },
            adjustment: part.adjustment ? { ...part.adjustment } : null,
          })),
        }
      : {}),
    ...(record.sourcePrintSettings
      ? { sourcePrintSettings: cloneSkaleeSourcePrintSettings(record.sourcePrintSettings) }
      : {}),
  };
}

/** Cópia profunda do registro do Expositor 2×2/driver (sem aliasing). */
export function cloneSkaleeExpositorDriverRecord(
  record: SkaleeExpositorDriverRecord
): SkaleeExpositorDriverRecord {
  return {
    kind: record.kind,
    preparedAt: record.preparedAt,
    sourceCanvas: { ...record.sourceCanvas },
    sourcePpi: record.sourcePpi,
    targetCanvas: { ...record.targetCanvas },
    targetPpi: record.targetPpi,
    effectiveDriverPpi: record.effectiveDriverPpi,
    factor: record.factor,
    offsetX: record.offsetX,
    offsetY: record.offsetY,
    ...(record.sourcePrintSettings
      ? { sourcePrintSettings: cloneSkaleeSourcePrintSettings(record.sourcePrintSettings) }
      : {}),
    printPrep: { ...record.printPrep },
  };
}

/** Cópia profunda do retrato de impressão (valores JSON-seguros). */
export function cloneSkaleeSourcePrintSettings(
  snapshot: SkaleeSourcePrintSettings
): SkaleeSourcePrintSettings {
  return {
    printScale: snapshot.printScale ? { ...snapshot.printScale } : null,
    printStyle: snapshot.printStyle
      ? {
          ...snapshot.printStyle,
          ...(snapshot.printStyle.backgroundColor
            ? { backgroundColor: { ...snapshot.printStyle.backgroundColor } }
            : {}),
          ...(snapshot.printStyle.border
            ? { border: { ...snapshot.printStyle.border } }
            : {}),
          ...(snapshot.printStyle.bleed ? { bleed: { ...snapshot.printStyle.bleed } } : {}),
          ...(snapshot.printStyle.resolution
            ? { resolution: { ...snapshot.printStyle.resolution } }
            : {}),
          ...(snapshot.printStyle.left ? { left: { ...snapshot.printStyle.left } } : {}),
          ...(snapshot.printStyle.top ? { top: { ...snapshot.printStyle.top } } : {}),
          ...(snapshot.printStyle.cropRect
            ? { cropRect: { ...snapshot.printStyle.cropRect } }
            : {}),
        }
      : null,
  };
}

export function buildSkaleePsdMetadata(
  psd: Psd,
  input: {
    mode: string;
    originals: Iterable<SkaleeOriginalEntry>;
    virtualParts?: SkaleeVirtualPart[];
    expansion?: SkaleeExpansionRecord | null;
    /**
     * Registro de conversão de formato (ação "Converter formato…").
     * Só é gravado na semântica v2+, como `expansion`: a cópia
     * compatível v1 o omite (a geometria final das partes já incorpora
     * a conversão; a build antiga apenas não oferece a volta guiada).
     */
    conversion?: SkaleeFormatConversionRecord | null;
    /**
     * Registro da preparação do Expositor 2×2/driver. Só é gravado na
     * semântica v2+, como `conversion`: a cópia compatível v1 o omite.
     */
    expositorDriver?: SkaleeExpositorDriverRecord | null;
    /**
     * Versão do bloco a gravar (correção 2026-12-11, Ponto 3 — "Exportar
     * cópia compatível (v1)"). O padrão é a versão corrente
     * (SKALEE_PSD_METADATA_VERSION). Com `version: 1`, o bloco sai na
     * semântica v1 — SEM o registro `expansion`, que as builds 128/129
     * não conhecem — mas com originais/finais corretos, para essas
     * builds abrirem a cópia COM restauração de geometria. Regra
     * permanente: cada salto de versão dos metadados passa a oferecer a
     * exportação compatível com a versão anterior.
     */
    version?: 1 | 2;
  }
): SkaleePsdMetadata {
  const parts: SkaleeStoredPart[] = [];
  for (const original of input.originals) {
    const layer = resolveLayerByPathId(psd.children, original.layerId);
    if (!layer) continue;
    parts.push({
      layerId: original.layerId,
      role: original.role,
      originalBounds: { ...original.bounds },
      originalTransform: original.transform ? [...original.transform] : null,
      originalText: typeof original.originalText === 'string' ? original.originalText : null,
      adjustment: original.adjustment ? { ...original.adjustment } : null,
      finalBounds: layerFinalGeometryBox(layer),
      finalText: typeof layer.text?.text === 'string' ? layer.text.text : null,
    });
  }
  const metadataVersion = input.version ?? SKALEE_PSD_METADATA_VERSION;
  return {
    app: 'skalee-cartaz',
    version: metadataVersion,
    appVersion: SKALEE_APP_VERSION,
    exportedAt: new Date().toISOString(),
    mode: input.mode,
    page: { width: psd.width, height: psd.height },
    fingerprint: computePsdStructureFingerprint(psd),
    parts,
    ...(input.virtualParts && input.virtualParts.length > 0
      ? { virtualParts: input.virtualParts.map(part => ({ ...part, bounds: { ...part.bounds } })) }
      : {}),
    // O registro de expansão só existe na semântica v2+: numa cópia
    // compatível v1 ele é omitido por completo (a geometria final
    // gravada nas partes já o incorpora; a build antiga simplesmente
    // não expande de novo).
    ...(input.expansion && metadataVersion >= 2
      ? {
          expansion: {
            ruleVersion: input.expansion.ruleVersion,
            main: input.expansion.main,
            box: input.expansion.box,
          },
        }
      : {}),
    // Idem para o registro de conversão de formato: v2+ apenas.
    ...(input.conversion && metadataVersion >= 2
      ? { conversion: cloneSkaleeConversionRecord(input.conversion) }
      : {}),
    // Idem para o registro do Expositor 2×2/driver: v2+ apenas.
    ...(input.expositorDriver && metadataVersion >= 2
      ? { expositorDriver: cloneSkaleeExpositorDriverRecord(input.expositorDriver) }
      : {}),
  };
}

/**
 * Grava os metadados no XMP do PSD (última mutação antes de writePsd).
 * Devolve o bloco gravado, ou null quando não há partes para registrar.
 */
export function attachSkaleeMetadataToPsd(
  psd: Psd,
  input: {
    mode: string;
    originals: Iterable<SkaleeOriginalEntry>;
    virtualParts?: SkaleeVirtualPart[];
    expansion?: SkaleeExpansionRecord | null;
    /** Registro de conversão de formato (ver buildSkaleePsdMetadata). */
    conversion?: SkaleeFormatConversionRecord | null;
    /** Registro do Expositor 2×2/driver (ver buildSkaleePsdMetadata). */
    expositorDriver?: SkaleeExpositorDriverRecord | null;
    /** Ver buildSkaleePsdMetadata: grava o bloco como v1 compatível. */
    version?: 1 | 2;
  }
): SkaleePsdMetadata | null {
  const metadata = buildSkaleePsdMetadata(psd, input);
  if (
    metadata.parts.length === 0 &&
    !(metadata.virtualParts && metadata.virtualParts.length > 0) &&
    // Expositor 2×2/driver (2026-12-15): a cópia preparada precisa da
    // procedência MESMO sem partes mapeadas (um cartaz só de fundo
    // raster, por exemplo) — sem o registro, ela não se reconhece como
    // preparada e a reexecução não detecta o no-op. Os demais chamadores
    // não passam o campo e seguem com a guarda de sempre.
    !metadata.expositorDriver
  ) {
    return null;
  }
  psd.imageResources = psd.imageResources ?? {};
  psd.imageResources.xmpMetadata = embedInXmp(
    psd.imageResources.xmpMetadata,
    serializeMetadata(metadata)
  );
  return metadata;
}

// ---------------------------------------------------------------------------
// Leitura (importação)
// ---------------------------------------------------------------------------

function isValidBox(value: unknown): value is SkaleeBox {
  if (!value || typeof value !== 'object') return false;
  const box = value as Record<string, unknown>;
  return ['left', 'top', 'right', 'bottom'].every(
    key => typeof box[key] === 'number' && Number.isFinite(box[key] as number)
  );
}

function isValidTransform(value: unknown): value is SkaleeTransform6 | null {
  if (value === null) return true;
  return (
    Array.isArray(value) &&
    value.length === 6 &&
    value.every(item => typeof item === 'number' && Number.isFinite(item))
  );
}

export function parseSkaleeMetadataJson(raw: unknown): SkaleeMetadataReadResult {
  if (!raw || typeof raw !== 'object') {
    return { status: 'incompatible', reason: 'bloco de metadados não é um objeto' };
  }
  const meta = raw as Partial<SkaleePsdMetadata>;
  if (meta.app !== 'skalee-cartaz') {
    return { status: 'incompatible', reason: 'bloco de metadados não pertence ao Skalee Cartaz' };
  }
  if (typeof meta.version !== 'number' || !Number.isInteger(meta.version)) {
    return { status: 'incompatible', reason: 'versão de metadados ausente ou inválida' };
  }
  if (meta.version > SKALEE_PSD_METADATA_VERSION) {
    return {
      status: 'incompatible',
      reason: `versão de metadados ${meta.version} é mais nova que a suportada (${SKALEE_PSD_METADATA_VERSION})`,
    };
  }
  if (meta.version < 1 || !Array.isArray(meta.parts)) {
    return { status: 'incompatible', reason: 'estrutura de metadados incompleta' };
  }
  for (const part of meta.parts as Array<Partial<SkaleeStoredPart>>) {
    if (
      !part ||
      typeof part.layerId !== 'string' ||
      !isValidBox(part.originalBounds) ||
      !isValidBox(part.finalBounds) ||
      !isValidTransform(part.originalTransform)
    ) {
      return { status: 'incompatible', reason: 'parte de metadados com geometria inválida' };
    }
  }
  if (meta.virtualParts !== undefined) {
    if (!Array.isArray(meta.virtualParts)) {
      return { status: 'incompatible', reason: 'partes virtuais de metadados inválidas' };
    }
    for (const part of meta.virtualParts as Array<Partial<SkaleeVirtualPart>>) {
      if (!part || typeof part.layerId !== 'string' || !isValidBox(part.bounds)) {
        return { status: 'incompatible', reason: 'parte virtual de metadados com geometria inválida' };
      }
    }
  }
  if (meta.expansion !== undefined) {
    const expansion = meta.expansion as Partial<SkaleeExpansionRecord> | null;
    if (
      !expansion ||
      typeof expansion !== 'object' ||
      typeof expansion.ruleVersion !== 'number' ||
      !Number.isFinite(expansion.ruleVersion) ||
      typeof expansion.main !== 'number' ||
      !Number.isFinite(expansion.main) ||
      expansion.main < 1 ||
      typeof expansion.box !== 'number' ||
      !Number.isFinite(expansion.box) ||
      expansion.box < 1
    ) {
      return { status: 'incompatible', reason: 'registro de expansão de metadados inválido' };
    }
  }
  if (meta.conversion !== undefined && !isValidConversionRecord(meta.conversion)) {
    // Degradação deliberada e DIFERENTE da do `expansion`: um registro de
    // conversão malformado custa apenas a volta guiada ao formato
    // original — ele NÃO pode derrubar a restauração de geometria (F-02)
    // do bloco inteiro. O campo é descartado e o restante segue válido.
    delete meta.conversion;
  }
  if (
    meta.conversion &&
    meta.conversion.sourcePrintSettings !== undefined &&
    !isValidSourcePrintSettings(meta.conversion.sourcePrintSettings)
  ) {
    // Mesma filosofia, um nível abaixo: um retrato de impressão
    // malformado custa apenas a restauração exata dos blocos de
    // impressão na volta — o registro (e a volta de geometria) segue.
    delete meta.conversion.sourcePrintSettings;
  }
  if (meta.expositorDriver !== undefined && !isValidExpositorDriverRecord(meta.expositorDriver)) {
    // Degradação isolada, como no registro de conversão: um registro do
    // Expositor/driver malformado custa apenas a procedência da cópia —
    // nunca a restauração de geometria do bloco inteiro.
    delete meta.expositorDriver;
  }
  if (
    meta.expositorDriver &&
    meta.expositorDriver.sourcePrintSettings !== undefined &&
    !isValidSourcePrintSettings(meta.expositorDriver.sourcePrintSettings)
  ) {
    delete meta.expositorDriver.sourcePrintSettings;
  }
  return { status: 'ok', metadata: meta as SkaleePsdMetadata };
}

function isValidExpositorDriverRecord(
  value: unknown
): value is SkaleeExpositorDriverRecord {
  if (!value || typeof value !== 'object') return false;
  const record = value as Partial<SkaleeExpositorDriverRecord>;
  const isCanvas = (canvas: unknown): canvas is { width: number; height: number } =>
    Boolean(canvas) &&
    typeof canvas === 'object' &&
    typeof (canvas as { width?: unknown }).width === 'number' &&
    Number.isFinite((canvas as { width: number }).width) &&
    (canvas as { width: number }).width > 0 &&
    typeof (canvas as { height?: unknown }).height === 'number' &&
    Number.isFinite((canvas as { height: number }).height) &&
    (canvas as { height: number }).height > 0;
  const isPositive = (v: unknown): v is number =>
    typeof v === 'number' && Number.isFinite(v) && v > 0;
  const isFinite = (v: unknown): v is number =>
    typeof v === 'number' && Number.isFinite(v);
  if (
    record.kind !== 'epson-2x2-driver-a3' ||
    typeof record.preparedAt !== 'string' ||
    !isCanvas(record.sourceCanvas) ||
    !isCanvas(record.targetCanvas) ||
    !isPositive(record.sourcePpi) ||
    !isPositive(record.targetPpi) ||
    !isPositive(record.effectiveDriverPpi) ||
    !isPositive(record.factor) ||
    !isFinite(record.offsetX) ||
    !isFinite(record.offsetY)
  ) {
    return false;
  }
  const prep = record.printPrep as Partial<SkaleeExpositorDriverPrintPrep> | undefined;
  if (
    !prep ||
    typeof prep !== 'object' ||
    (prep.status !== 'written' && prep.status !== 'fallback') ||
    typeof prep.positionWritten !== 'boolean'
  ) {
    return false;
  }
  if (prep.mediaWidthMm !== undefined && !isPositive(prep.mediaWidthMm)) return false;
  if (prep.leftMm !== undefined && !isFinite(prep.leftMm)) return false;
  return true;
}

function isValidSourcePrintSettings(value: unknown): value is SkaleeSourcePrintSettings {
  if (!value || typeof value !== 'object') return false;
  const snapshot = value as Partial<SkaleeSourcePrintSettings>;
  const isFiniteNumber = (v: unknown): v is number =>
    typeof v === 'number' && Number.isFinite(v);
  const isUnitsValue = (v: unknown): boolean =>
    Boolean(v) &&
    typeof v === 'object' &&
    isFiniteNumber((v as SkaleeUnitsValueSnapshot).value) &&
    typeof (v as SkaleeUnitsValueSnapshot).units === 'string';
  if (snapshot.printScale !== null) {
    const ps = snapshot.printScale as Partial<SkaleePrintScaleSnapshot> | undefined;
    if (
      !ps ||
      typeof ps !== 'object' ||
      typeof ps.style !== 'string' ||
      !isFiniteNumber(ps.x) ||
      !isFiniteNumber(ps.y) ||
      !isFiniteNumber(ps.scale)
    ) {
      return false;
    }
  }
  if (snapshot.printStyle !== null) {
    const st = snapshot.printStyle as Partial<SkaleePrintStyleSnapshot> | undefined;
    if (!st || typeof st !== 'object') return false;
    if (st.scale !== undefined && !isFiniteNumber(st.scale)) return false;
    if (st.pagePosition !== undefined && typeof st.pagePosition !== 'string') return false;
    if (st.left !== undefined && !isUnitsValue(st.left)) return false;
    if (st.top !== undefined && !isUnitsValue(st.top)) return false;
    if (st.border !== undefined && !isUnitsValue(st.border)) return false;
    if (st.bleed !== undefined && !isUnitsValue(st.bleed)) return false;
    if (st.resolution !== undefined && !isUnitsValue(st.resolution)) return false;
  }
  return true;
}

function isValidConversionRecord(value: unknown): value is SkaleeFormatConversionRecord {
  if (!value || typeof value !== 'object') return false;
  const record = value as Partial<SkaleeFormatConversionRecord>;
  const isCanvas = (canvas: unknown): canvas is { width: number; height: number } =>
    Boolean(canvas) &&
    typeof canvas === 'object' &&
    typeof (canvas as { width?: unknown }).width === 'number' &&
    Number.isFinite((canvas as { width: number }).width) &&
    (canvas as { width: number }).width > 0 &&
    typeof (canvas as { height?: unknown }).height === 'number' &&
    Number.isFinite((canvas as { height: number }).height) &&
    (canvas as { height: number }).height > 0;
  if (
    typeof record.fromPaper !== 'string' ||
    typeof record.toPaper !== 'string' ||
    !isCanvas(record.fromCanvas) ||
    !isCanvas(record.toCanvas) ||
    typeof record.ppi !== 'number' ||
    !Number.isFinite(record.ppi) ||
    record.ppi <= 0 ||
    typeof record.factor !== 'number' ||
    !Number.isFinite(record.factor) ||
    record.factor <= 0 ||
    typeof record.offsetX !== 'number' ||
    !Number.isFinite(record.offsetX) ||
    typeof record.offsetY !== 'number' ||
    !Number.isFinite(record.offsetY) ||
    typeof record.convertedAt !== 'string' ||
    !Array.isArray(record.sourceOriginals)
  ) {
    return false;
  }
  for (const entry of record.sourceOriginals) {
    if (
      !entry ||
      typeof entry.layerId !== 'string' ||
      !isValidBox(entry.originalBounds) ||
      !isValidTransform(entry.originalTransform)
    ) {
      return false;
    }
  }
  if (record.sourceVirtualParts !== undefined) {
    if (!Array.isArray(record.sourceVirtualParts)) return false;
    for (const part of record.sourceVirtualParts) {
      if (!part || typeof part.layerId !== 'string' || !isValidBox(part.bounds)) return false;
    }
  }
  return true;
}

export function readSkaleeMetadataFromXmp(
  xmpMetadata: string | undefined | null
): SkaleeMetadataReadResult {
  if (!xmpMetadata || !xmpMetadata.includes(XMP_OPEN)) return { status: 'absent' };
  const match = xmpMetadata.match(
    new RegExp(`${XMP_OPEN}[^>]*>([^<]*)${XMP_CLOSE.replace(/\//g, '\\/')}`)
  );
  if (!match) {
    return { status: 'incompatible', reason: 'elemento de metadados malformado no XMP' };
  }
  try {
    const json = decodeBase64Utf8(match[1].trim());
    return parseSkaleeMetadataJson(JSON.parse(json));
  } catch {
    return { status: 'incompatible', reason: 'metadados do Skalee ilegíveis (JSON inválido)' };
  }
}

export function readSkaleeMetadataFromPsd(psd: Psd): SkaleeMetadataReadResult {
  return readSkaleeMetadataFromXmp(psd.imageResources?.xmpMetadata);
}

// ---------------------------------------------------------------------------
// Consistência na reimportação
// ---------------------------------------------------------------------------

export type SkaleePartConsistency = 'consistent' | 'stale' | 'missing';

/**
 * Confere cada parte gravada contra o estado ATUAL do PSD reaberto:
 * - 'consistent': a camada existe, com o mesmo texto final e bounds
 *   finais dentro da tolerância — a geometria original pode ser
 *   restaurada com segurança;
 * - 'stale': a camada existe mas diverge (edição externa posterior, ex.:
 *   Photoshop) — NÃO restaurar; a geometria atual vira a da parte;
 * - 'missing': a camada sumiu (estrutura alterada) — nada a restaurar.
 */
export function checkSkaleePartConsistency(
  psd: Psd,
  metadata: SkaleePsdMetadata
): Map<string, SkaleePartConsistency> {
  const result = new Map<string, SkaleePartConsistency>();
  for (const part of metadata.parts) {
    const layer = resolveLayerByPathId(psd.children, part.layerId);
    if (!layer) {
      result.set(part.layerId, 'missing');
      continue;
    }
    const currentText = typeof layer.text?.text === 'string' ? layer.text.text : null;
    const textMatches = part.finalText === null || currentText === part.finalText;
    const currentBox = layerFinalGeometryBox(layer);
    const boundsMatch =
      Math.abs(currentBox.left - part.finalBounds.left) <= SKALEE_PART_CONSISTENCY_TOLERANCE_PX &&
      Math.abs(currentBox.top - part.finalBounds.top) <= SKALEE_PART_CONSISTENCY_TOLERANCE_PX &&
      Math.abs(currentBox.right - part.finalBounds.right) <= SKALEE_PART_CONSISTENCY_TOLERANCE_PX &&
      Math.abs(currentBox.bottom - part.finalBounds.bottom) <= SKALEE_PART_CONSISTENCY_TOLERANCE_PX;
    result.set(part.layerId, textMatches && boundsMatch ? 'consistent' : 'stale');
  }
  return result;
}

/** O documento reaberto é idêntico (estruturalmente) ao que foi exportado? */
export function skaleeFingerprintMatches(psd: Psd, metadata: SkaleePsdMetadata): boolean {
  return computePsdStructureFingerprint(psd) === metadata.fingerprint;
}
