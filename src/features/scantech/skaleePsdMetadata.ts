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
export function buildSkaleePsdMetadata(
  psd: Psd,
  input: {
    mode: string;
    originals: Iterable<SkaleeOriginalEntry>;
    virtualParts?: SkaleeVirtualPart[];
    expansion?: SkaleeExpansionRecord | null;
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
    /** Ver buildSkaleePsdMetadata: grava o bloco como v1 compatível. */
    version?: 1 | 2;
  }
): SkaleePsdMetadata | null {
  const metadata = buildSkaleePsdMetadata(psd, input);
  if (metadata.parts.length === 0 && !(metadata.virtualParts && metadata.virtualParts.length > 0)) {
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
  return { status: 'ok', metadata: meta as SkaleePsdMetadata };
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
