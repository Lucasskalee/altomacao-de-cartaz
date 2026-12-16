/**
 * Preparação de cópia para o Expositor 2×2 pelo DRIVER Epson
 * (2026-12-15 — proposta aprovada pelo Lucas com as decisões D1–D8:
 * ~/workspace/proposta-expositor-driver-2026-12-15/
 * PROPOSTA-EXPOSITOR-DRIVER.md).
 *
 * Fluxo real da loja: o app exporta o PSD do cartaz → o Lucas abre no
 * Photoshop CS6 → imprime na EPSON L14150 com o modo "2x2 Pôster" do
 * driver (papel A3) → o DRIVER amplia ×2 e fatia em 4 folhas A3,
 * montando o expositor de 594 × 840 mm. Esta ação alimenta ESSE fluxo:
 * gera UMA cópia nova, de página A3 exata (297 × 420 mm da tabela), no
 * PPI-alvo escolhido (300/450/600 — D1/D7), pronta para o CS6. O app
 * NÃO fatia nada aqui; o modo interno `expositor-a3-2x2` não é tocado.
 *
 * Desenho (espelha a conversão de formato, sem alterá-la):
 * - plano PRÓPRIO com `sourcePpi` e `targetPpi` separados — a conversão
 *   comum preserva o PPI da fonte (D3 dela); aqui o PPI MUDA, e o
 *   `ResolutionInfo` é gravado explicitamente no alvo (a armadilha
 *   medida na proposta: reusar o plano comum sem isso mantém o PPI da
 *   fonte e o CS6 lê o tamanho físico errado);
 * - a geometria reaproveita a máquina provada da conversão (bounds,
 *   transforms TySh, bitmaps, efeitos, ajustes manuais — só dx/dy
 *   escalam — e originais), via um plano adaptado com a mesma álgebra;
 * - a cópia representa o cartaz COMO ESTÁ NO EDITOR: depois da etapa
 *   geométrica, as edições atuais são aplicadas pelo pipeline normal de
 *   PSD (exportDerivedPsdDirect) sobre a própria cópia, como o
 *   salvar-converte faz — mas SEM trocar o documento corrente (D3:
 *   exportação terminal; a cópia de 450/600 PPI não é reanalisada —
 *   analyzePsd tem teto de 80 MB/512 MB que ela excede);
 * - registro XMP PRÓPRIO (`expositorDriver`), separado do `conversion`
 *   (D4: sem volta guiada na v1 — o original intacto é a referência);
 * - impressão gravada pelo mecanismo de tamanho real. Na v1 (D6) ela
 *   só era gravada quando a mídia validada do DEVMODE já era A3
 *   retrato; desde 2026-12-16 (autorização do Lucas, após ele
 *   configurar na mão no CS6 uma cópia de origem A4), a cópia nasce
 *   com a "configuração de impressão pronta": a posição é SEMPRE
 *   gravada para A3 (folha-alvo forçada — 100%, sem fit, Top 0, Left
 *   centrado para 297 mm, `printStyle.resolution` no PPI-alvo) e o
 *   campo dmPaperSize do DEVMODE é gravado para A3 quando o bloco é
 *   válido (só esse campo; os bytes privados do driver ficam byte a
 *   byte idênticos). Fallback honesto, reportado no resultado: sem
 *   blocos de impressão (1062/1083) a posição não é gravada e nenhum
 *   bloco é inventado; sem DEVMODE válido o tamanho do papel não é
 *   gravado e o passo manual restante é informado. O app nunca
 *   promete ligar o "2x2 Pôster" (byte privado do driver Epson).
 */

import { readPsd, writePsd, type Psd } from 'ag-psd';
import { STANDARD_PAPER_DIMENSIONS_MM } from '../formatos/types';
import type { PosterTemplateModel } from '../cartazes/types';
import {
  applyConversionToPsd,
  applyRealSizePrintSettings,
  mapArtworkGeometryForConversion,
  setDevModePaperSize,
  snapshotSourcePrintSettings,
  DMPAPER_A3,
  type FormatConversionPlan,
  type PrintPrepReport,
} from './formatConversion';
import {
  collectSkaleeOriginals,
  defaultDirectExportIo,
  exportDerivedPsdDirect,
  preparePsdForWriting,
  type ArtworkPartBounds,
  type DerivedPsdPayload,
  type PsdLayerAdjustmentSpec,
  type ScantechDirectExportIo,
} from './directExport';
import {
  attachSkaleeMetadataToPsd,
  readSkaleeMetadataFromPsd,
  readSkaleeMetadataFromXmp,
  type SkaleeExpositorDriverRecord,
  type SkaleeTransform6,
} from './skaleePsdMetadata';

// ---------------------------------------------------------------------------
// Constantes e plano (funções puras)
// ---------------------------------------------------------------------------

/** PPIs oferecidos no modal (D7); o padrão é 450 (D1). */
export const EXPOSITOR_DRIVER_PPI_OPTIONS = [300, 450, 600] as const;
export const EXPOSITOR_DRIVER_DEFAULT_PPI = 450;

/** Folha-alvo: A3 retrato da tabela oficial de formatos. */
export const EXPOSITOR_DRIVER_TARGET_MM = STANDARD_PAPER_DIMENSIONS_MM.A3;

const MM_PER_INCH = 25.4;

export type ExpositorDriverPrepPlan = {
  sourceCanvas: { width: number; height: number };
  /** PPI MEDIDO na fonte (ResolutionInfo) — nunca presumido. */
  sourcePpi: number;
  targetCanvas: { width: number; height: number };
  /** PPI escolhido para a cópia (300/450/600). */
  targetPpi: number;
  fx: number;
  fy: number;
  /** Fator uniforme aplicado: min(fx, fy) — nunca anisotrópico. */
  factor: number;
  scaledWidth: number;
  scaledHeight: number;
  offsetX: number;
  offsetY: number;
  /** DPI efetivo no expositor montado: o driver amplia ×2. */
  effectiveDriverPpi: number;
  /**
   * Canvas E PPI já são o alvo. O no-op COMPLETO exige também o
   * registro desta preparação no arquivo (ver a orquestração).
   */
  isNoop: boolean;
};

export function computeExpositorDriverPlan(
  sourceCanvas: { width: number; height: number },
  sourcePpi: number,
  targetPpi: number
): ExpositorDriverPrepPlan {
  const safeSourcePpi = Number.isFinite(sourcePpi) && sourcePpi > 0 ? sourcePpi : 72;
  const safeTargetPpi = Number.isFinite(targetPpi) && targetPpi > 0 ? targetPpi : EXPOSITOR_DRIVER_DEFAULT_PPI;
  const targetCanvas = {
    width: Math.max(1, Math.round((EXPOSITOR_DRIVER_TARGET_MM.width / MM_PER_INCH) * safeTargetPpi)),
    height: Math.max(1, Math.round((EXPOSITOR_DRIVER_TARGET_MM.height / MM_PER_INCH) * safeTargetPpi)),
  };
  const fx = targetCanvas.width / sourceCanvas.width;
  const fy = targetCanvas.height / sourceCanvas.height;
  const factor = Math.min(fx, fy);
  const scaledWidth = Math.round(factor * sourceCanvas.width);
  const scaledHeight = Math.round(factor * sourceCanvas.height);
  return {
    sourceCanvas: { ...sourceCanvas },
    sourcePpi: safeSourcePpi,
    targetCanvas,
    targetPpi: safeTargetPpi,
    fx,
    fy,
    factor,
    scaledWidth,
    scaledHeight,
    offsetX: Math.round((targetCanvas.width - scaledWidth) / 2),
    offsetY: Math.round((targetCanvas.height - scaledHeight) / 2),
    effectiveDriverPpi: safeTargetPpi / 2,
    isNoop:
      targetCanvas.width === sourceCanvas.width &&
      targetCanvas.height === sourceCanvas.height &&
      safeTargetPpi === safeSourcePpi,
  };
}

/**
 * Margens resultantes em mm (para o modal e para a regra D5): a sobra
 * de cada eixo, dividida dos dois lados, expressa no PPI-alvo.
 */
export function expositorDriverMarginsMm(plan: ExpositorDriverPrepPlan): {
  horizontalMm: number;
  verticalMm: number;
} {
  const pxToMm = (px: number) => (px / plan.targetPpi) * MM_PER_INCH;
  return {
    horizontalMm: pxToMm(plan.targetCanvas.width - plan.scaledWidth) / 2,
    verticalMm: pxToMm(plan.targetCanvas.height - plan.scaledHeight) / 2,
  };
}

/** Limiar da confirmação adicional de margens (D5). */
export const EXPOSITOR_DRIVER_MARGIN_CONFIRM_MM = 5;

/**
 * Adapta o plano para a álgebra da conversão (que só depende de fator,
 * offsets e canvas-alvo): a geometria reutilizada é EXATAMENTE a mesma;
 * o que muda é como o canvas-alvo é calculado (tabela × PPI-ALVO) e a
 * gravação do ResolutionInfo, feita fora da conversão.
 */
function toConversionPlan(plan: ExpositorDriverPrepPlan): FormatConversionPlan {
  return {
    sourceCanvas: { ...plan.sourceCanvas },
    targetCanvas: { ...plan.targetCanvas },
    ppi: plan.targetPpi,
    fx: plan.fx,
    fy: plan.fy,
    factor: plan.factor,
    scaledWidth: plan.scaledWidth,
    scaledHeight: plan.scaledHeight,
    offsetX: plan.offsetX,
    offsetY: plan.offsetY,
    isNoop: plan.isNoop,
  };
}

// ---------------------------------------------------------------------------
// ResolutionInfo — a gravação explícita do PPI-alvo (a correção da
// armadilha medida: a conversão comum nunca toca neste bloco)
// ---------------------------------------------------------------------------

export function applyTargetResolutionInfo(psd: Psd, targetPpi: number): void {
  psd.imageResources = psd.imageResources ?? {};
  const existing = psd.imageResources.resolutionInfo;
  psd.imageResources.resolutionInfo = {
    horizontalResolution: targetPpi,
    horizontalResolutionUnit: 'PPI',
    widthUnit: existing?.widthUnit ?? 'Inches',
    verticalResolution: targetPpi,
    verticalResolutionUnit: 'PPI',
    heightUnit: existing?.heightUnit ?? 'Inches',
  };
}

// ---------------------------------------------------------------------------
// Preparação de impressão — "configuração pronta" para A3 (2026-12-16;
// substitui a regra D6 original, que só gravava com mídia A3 na fonte)
// ---------------------------------------------------------------------------

export type ExpositorDriverPrintPrepReport = PrintPrepReport & {
  /**
   * A configuração de impressão gravada mira a folha A3 retrato
   * (297 × 420 mm): posição escrita para a folha-alvo. (Até
   * 2026-12-15 este campo significava "a mídia do DEVMODE da fonte
   * já era A3"; com a configuração pronta, a folha-alvo é sempre A3.)
   */
  mediaIsA3Portrait: boolean;
  /** O campo dmPaperSize do DEVMODE da cópia foi gravado para A3. */
  paperSizeWritten: boolean;
  /** Passo manual restante quando o tamanho do papel não foi gravado. */
  paperSizeManualStep?: string;
  /** O que continua sendo conferência do operador no CS6/driver. */
  driverChecklist: string[];
};

export const EXPOSITOR_DRIVER_CHECKLIST: string[] = [
  'No Photoshop (CS6): impressora EPSON L14150 e escala de impressão em 100%, sem "Ajustar à Mídia".',
  'Em "Configurações de Impressão…" da Epson: papel A3 e "Multi pg" = 2x2 Pôster.',
  'Confira a pré-visualização do driver mostrando as quatro páginas antes de imprimir.',
  'Confira no driver as opções que você usa (Agrupar, Inverter ordem) — o app não as grava no arquivo.',
];

function applyExpositorDriverPrintSettings(
  psd: Psd,
  plan: ExpositorDriverPrepPlan
): { report: ExpositorDriverPrintPrepReport; snapshot: ReturnType<typeof snapshotSourcePrintSettings> } {
  const snapshot = snapshotSourcePrintSettings(psd);
  // Posição/escala: folha-alvo FORÇADA para A3 — a cópia É A3 por
  // construção, então a gravação não depende mais da mídia que a
  // fonte trazia gravada (a divergência vira aviso no relatório).
  const base = applyRealSizePrintSettings(psd, {
    imageWidthMm: (plan.targetCanvas.width / plan.targetPpi) * MM_PER_INCH,
    ppi: plan.targetPpi,
    targetMedia: {
      widthMm: EXPOSITOR_DRIVER_TARGET_MM.width,
      heightMm: EXPOSITOR_DRIVER_TARGET_MM.height,
      label: 'A3 vertical (297 × 420 mm)',
    },
    syncStyleResolution: true,
  });
  // Tamanho do papel no DEVMODE: DEPOIS da etapa acima, para a
  // leitura da mídia dela (avisos) refletir a folha ORIGINAL da
  // fonte. Só o campo dmPaperSize muda; o restante do bloco é
  // preservado byte a byte por `setDevModePaperSize`.
  const paper = setDevModePaperSize(psd, DMPAPER_A3);
  const mediaIsA3Portrait = Boolean(
    base.positionWritten &&
      base.mediaWidthMm !== undefined &&
      Math.abs(base.mediaWidthMm - EXPOSITOR_DRIVER_TARGET_MM.width) <= 1
  );
  return {
    report: {
      ...base,
      mediaIsA3Portrait,
      paperSizeWritten: paper.written,
      ...(paper.written
        ? {}
        : {
            paperSizeManualStep:
              'O tamanho do papel não foi gravado no arquivo (a origem não trazia um DEVMODE válido): no driver da Epson, confira "Tamanho do documento" = A3 (297 × 420 mm) antes de imprimir.',
          }),
      driverChecklist: EXPOSITOR_DRIVER_CHECKLIST,
    },
    snapshot,
  };
}

// ---------------------------------------------------------------------------
// Leitura leve de validação (cabeçalho + recursos de imagem) — NÃO é o
// analyzePsd: nenhum pixel é decodificado, nenhum teto de 80 MB/512 MB
// se aplica. Confere assinatura, canvas, ResolutionInfo e o XMP.
// ---------------------------------------------------------------------------

export type PsdHeaderLightInfo = {
  width: number;
  height: number;
  horizontalPpi: number | null;
  verticalPpi: number | null;
  xmpMetadata: string | null;
};

export function readPsdHeaderLight(bytes: Uint8Array): PsdHeaderLightInfo | null {
  try {
    if (bytes.length < 30) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const signature = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
    if (signature !== '8BPS') return null;
    const height = view.getUint32(14);
    const width = view.getUint32(18);
    let offset = 26;
    const colorModeLength = view.getUint32(offset);
    offset += 4 + colorModeLength;
    if (offset + 4 > bytes.length) return { width, height, horizontalPpi: null, verticalPpi: null, xmpMetadata: null };
    const resourcesLength = view.getUint32(offset);
    offset += 4;
    const resourcesEnd = Math.min(bytes.length, offset + resourcesLength);
    let horizontalPpi: number | null = null;
    let verticalPpi: number | null = null;
    let xmpMetadata: string | null = null;
    while (offset + 8 <= resourcesEnd) {
      const sig = String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
      if (sig !== '8BIM' && sig !== 'PSIR') break;
      const resourceId = view.getUint16(offset + 4);
      let cursor = offset + 6;
      // Nome Pascal: 1 byte de tamanho + dados, campo padded para par.
      const nameLength = bytes[cursor];
      cursor += 1 + nameLength;
      if ((1 + nameLength) % 2 === 1) cursor += 1;
      if (cursor + 4 > resourcesEnd) break;
      const dataLength = view.getUint32(cursor);
      cursor += 4;
      const dataStart = cursor;
      const dataEnd = Math.min(resourcesEnd, dataStart + dataLength);
      if (resourceId === 1005 && dataLength >= 16) {
        const rawH = view.getUint32(dataStart) / 65536;
        const hUnit = view.getUint16(dataStart + 4);
        const rawV = view.getUint32(dataStart + 8) / 65536;
        const vUnit = view.getUint16(dataStart + 12);
        horizontalPpi = hUnit === 2 ? rawH * MM_PER_INCH : rawH;
        verticalPpi = vUnit === 2 ? rawV * MM_PER_INCH : rawV;
      } else if (resourceId === 1060) {
        xmpMetadata = new TextDecoder('utf-8').decode(bytes.subarray(dataStart, dataEnd));
      }
      cursor = dataStart + dataLength;
      if (dataLength % 2 === 1) cursor += 1;
      offset = cursor;
    }
    return { width, height, horizontalPpi, verticalPpi, xmpMetadata };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Orquestração: ler fonte → geometria A3/PPI-alvo → edições atuais →
// gravar a cópia (nunca a fonte; o documento corrente NÃO muda)
// ---------------------------------------------------------------------------

/** Edições atuais do documento, na forma do pipeline normal de PSD. */
export type ExpositorDriverEdits = {
  category?: string;
  title: string;
  complement?: string;
  packaging?: string;
  whole: string;
  fraction: string;
  validityText?: string;
  hasBoxPrice?: boolean;
  boxQuantity?: number;
  boxUnitLabel?: string;
  boxWhole?: string;
  boxFraction?: string;
  boxPackageType?: 'caixa' | 'fardo';
  boxPackageLabel?: string;
  unitBadgeMode?: 'auto' | 'un' | 'text';
  productImage?: { dataUrl: string; fileName?: string };
  posterModel?: PosterTemplateModel;
  forcePriceExpansion?: boolean;
  roles: DerivedPsdPayload['roles'];
};

export type ExpositorDriverPrepRequest = {
  sourcePsdPath?: string;
  sourcePsdBuffer?: ArrayBuffer;
  outputPsdPath: string;
  /** Modo/modelo gravado nos metadados ('oferta' | 'caixa' | ...). */
  mode: string;
  /** PPI-alvo da cópia (300/450/600 — decisão D7). */
  targetPpi: number;
  /** PPI da fonte (padrão: o ResolutionInfo do PSD-fonte). */
  sourcePpi?: number;
  artworkBounds?: Record<string, ArtworkPartBounds>;
  artworkTransforms?: Record<string, SkaleeTransform6>;
  artworkOriginalTexts?: Record<string, string>;
  layerAdjustments?: Record<string, PsdLayerAdjustmentSpec>;
  rolesByLayerId?: Map<string, string>;
  /** Edições atuais do editor, aplicadas sobre a cópia antes de concluir. */
  edits?: ExpositorDriverEdits;
};

export type ExpositorDriverPrepResult = {
  ok: boolean;
  error?: string;
  /** A arte já é a cópia preparada neste PPI: nenhum arquivo foi gerado. */
  noop?: boolean;
  outputPsdPath: string;
  bytes?: Uint8Array;
  plan?: ExpositorDriverPrepPlan;
  printPrep?: ExpositorDriverPrintPrepReport;
  record?: SkaleeExpositorDriverRecord;
  /** Validação leve pós-escrita (cabeçalho/ResolutionInfo/XMP). */
  validation?: PsdHeaderLightInfo;
  /** A fonte foi relida após a gravação e o hash confere (quando há caminho). */
  sourceUnchanged?: boolean;
};

function normalizePathKey(path: string): string {
  return path.replace(/\\/g, '/').toLowerCase();
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return [...new Uint8Array(digest)].map(v => v.toString(16).padStart(2, '0')).join('');
}

export async function prepareExpositorDriverPsdDirect(
  request: ExpositorDriverPrepRequest,
  io: ScantechDirectExportIo = defaultDirectExportIo
): Promise<ExpositorDriverPrepResult> {
  const fail = (
    error: string,
    extra?: Partial<ExpositorDriverPrepResult>
  ): ExpositorDriverPrepResult => ({
    ok: false,
    error,
    outputPsdPath: request.outputPsdPath,
    ...extra,
  });

  // Guarda permanente: a preparação NUNCA sobrescreve o PSD-fonte.
  if (
    request.sourcePsdPath &&
    normalizePathKey(request.sourcePsdPath) === normalizePathKey(request.outputPsdPath)
  ) {
    return fail('Bloqueado por segurança: a preparação do Expositor nunca sobrescreve o PSD-fonte.');
  }
  if (!EXPOSITOR_DRIVER_PPI_OPTIONS.includes(request.targetPpi as (typeof EXPOSITOR_DRIVER_PPI_OPTIONS)[number])) {
    return fail(`PPI-alvo inválido para o Expositor 2×2: ${request.targetPpi}. Use 300, 450 ou 600.`);
  }

  let rawBuffer: ArrayBuffer;
  try {
    if (request.sourcePsdBuffer) {
      rawBuffer = request.sourcePsdBuffer;
    } else if (request.sourcePsdPath) {
      rawBuffer = await io.readSourcePsd(request.sourcePsdPath);
    } else {
      return fail('PSD-fonte não informado para a preparação do Expositor.');
    }
  } catch (e) {
    return fail(`Falha ao ler o PSD-fonte: ${e instanceof Error ? e.message : String(e)}`);
  }
  const sourceBytes = new Uint8Array(rawBuffer);
  const sourceHashBefore = await sha256Hex(sourceBytes);

  let psd: Psd;
  try {
    psd = readPsd(rawBuffer, { throwForMissingFeatures: false });
  } catch (e) {
    return fail(`Falha ao interpretar o PSD-fonte: ${e instanceof Error ? e.message : String(e)}`);
  }

  // Elegibilidade da v1: somente arte-fonte em retrato (proposta §2.1).
  if (psd.width > psd.height) {
    return fail(
      `A arte-fonte está em paisagem (${psd.width}×${psd.height}px); a preparação do Expositor 2×2 (driver) cobre apenas artes em retrato nesta versão.`
    );
  }

  const sourcePpi =
    request.sourcePpi ??
    psd.imageResources?.resolutionInfo?.horizontalResolution ??
    72;
  const plan = computeExpositorDriverPlan(
    { width: psd.width, height: psd.height },
    sourcePpi,
    request.targetPpi
  );

  // No-op completo: canvas e PPI já são o alvo E o arquivo já carrega o
  // registro desta preparação para o mesmo PPI-alvo.
  const existingMeta = readSkaleeMetadataFromPsd(psd);
  const existingRecord =
    existingMeta.status === 'ok' ? existingMeta.metadata.expositorDriver : undefined;
  if (
    plan.isNoop &&
    existingRecord &&
    existingRecord.targetPpi === plan.targetPpi &&
    existingRecord.targetCanvas.width === plan.targetCanvas.width &&
    existingRecord.targetCanvas.height === plan.targetCanvas.height
  ) {
    return fail('A arte já é uma cópia preparada para o Expositor 2×2 neste PPI; nenhum arquivo foi gerado.', {
      noop: true,
      plan,
    });
  }

  const conversionPlan = toConversionPlan(plan);
  const rolesByLayerId = request.rolesByLayerId ?? new Map<string, string>();
  const mapped = mapArtworkGeometryForConversion(
    {
      artworkBounds: request.artworkBounds,
      artworkTransforms: request.artworkTransforms,
      layerAdjustments: request.layerAdjustments,
    },
    conversionPlan
  );
  const collected = collectSkaleeOriginals({
    artworkBounds: mapped.artworkBounds,
    artworkTransforms: mapped.artworkTransforms,
    artworkOriginalTexts: request.artworkOriginalTexts,
    layerAdjustments: mapped.layerAdjustments,
    rolesByLayerId,
  });

  // Etapa geométrica: canvas A3 exato, geometria reescalada, composite
  // reconstruído (margens brancas), ResolutionInfo no PPI-alvo.
  applyConversionToPsd(psd, conversionPlan);
  applyTargetResolutionInfo(psd, plan.targetPpi);

  // Preparação de impressão (retrato PRÉ-ajuste vai para o registro).
  const { report: printPrep, snapshot: sourcePrintSettings } =
    applyExpositorDriverPrintSettings(psd, plan);

  const record: SkaleeExpositorDriverRecord = {
    kind: 'epson-2x2-driver-a3',
    preparedAt: new Date().toISOString(),
    sourceCanvas: { ...plan.sourceCanvas },
    sourcePpi: plan.sourcePpi,
    targetCanvas: { ...plan.targetCanvas },
    targetPpi: plan.targetPpi,
    effectiveDriverPpi: plan.effectiveDriverPpi,
    factor: plan.factor,
    offsetX: plan.offsetX,
    offsetY: plan.offsetY,
    ...(sourcePrintSettings ? { sourcePrintSettings } : {}),
    printPrep: {
      status: printPrep.positionWritten ? 'written' : 'fallback',
      positionWritten: printPrep.positionWritten,
      ...(printPrep.mediaWidthMm !== undefined ? { mediaWidthMm: printPrep.mediaWidthMm } : {}),
      ...(printPrep.leftMm !== undefined ? { leftMm: printPrep.leftMm } : {}),
    },
  };

  let preparedBytes: Uint8Array;
  try {
    attachSkaleeMetadataToPsd(psd, {
      mode: request.mode,
      originals: collected.originals,
      virtualParts: collected.virtualParts,
      expositorDriver: record,
    });
    preparePsdForWriting(psd);
    preparedBytes = new Uint8Array(writePsd(psd, { invalidateTextLayers: true }));
  } catch (e) {
    return fail(`Falha ao serializar o PSD do Expositor: ${e instanceof Error ? e.message : String(e)}`, {
      plan,
      printPrep,
      record,
    });
  }

  // Edições atuais: o pipeline normal de PSD roda SOBRE a cópia (fonte =
  // os bytes preparados, destino = a cópia final, mapas já mapeados pelo
  // plano) — o mesmo desenho do salvar-converte, sem trocar o documento.
  // Se esta etapa falhar, NADA foi gravado no caminho final: uma cópia
  // boa anterior permanece intacta e a fonte também.
  let finalBytes = preparedBytes;
  if (request.edits) {
    const edits = request.edits;
    const derivedPayload: DerivedPsdPayload = {
      sourcePsdPath: request.sourcePsdPath,
      sourcePsdBuffer: preparedBytes.buffer.slice(
        preparedBytes.byteOffset,
        preparedBytes.byteOffset + preparedBytes.byteLength
      ) as ArrayBuffer,
      outputPsdPath: request.outputPsdPath,
      allowSamePath: false,
      category: edits.category,
      title: edits.title,
      complement: edits.complement,
      packaging: edits.packaging,
      whole: edits.whole,
      fraction: edits.fraction,
      validityText: edits.validityText,
      hasBoxPrice: edits.hasBoxPrice,
      boxQuantity: edits.boxQuantity,
      boxUnitLabel: edits.boxUnitLabel,
      boxWhole: edits.boxWhole,
      boxFraction: edits.boxFraction,
      boxPackageType: edits.boxPackageType,
      boxPackageLabel: edits.boxPackageLabel,
      unitBadgeMode: edits.unitBadgeMode,
      productImage: edits.productImage,
      posterModel: edits.posterModel,
      forcePriceExpansion: edits.forcePriceExpansion,
      layerAdjustments: mapped.layerAdjustments,
      artworkBounds: mapped.artworkBounds,
      artworkTransforms: mapped.artworkTransforms,
      artworkOriginalTexts: request.artworkOriginalTexts,
      roles: edits.roles,
    };
    const exp = await exportDerivedPsdDirect(derivedPayload, io);
    if (!exp.ok) {
      return fail(
        `A cópia geométrica foi preparada, mas aplicar as edições atuais falhou: ${exp.error ?? 'erro desconhecido'} Nenhum arquivo foi promovido a pronto no caminho final.`,
        { plan, printPrep, record }
      );
    }
    if (exp.bytes) finalBytes = exp.bytes;
  } else {
    try {
      await io.writeOutputPsd(
        request.outputPsdPath,
        request.sourcePsdPath || '',
        preparedBytes,
        false
      );
    } catch (e) {
      return fail(`Falha ao gravar o PSD do Expositor: ${e instanceof Error ? e.message : String(e)}`, {
        plan,
        printPrep,
        record,
      });
    }
  }

  // Validação leve pós-escrita sobre os bytes finais: assinatura,
  // canvas exato, ResolutionInfo no alvo e o registro no XMP. Sem
  // analyzePsd — a cópia de 450/600 PPI excede os tetos dele por desenho.
  const validation = readPsdHeaderLight(finalBytes);
  if (!validation) {
    return fail('A validação leve do arquivo gerado falhou: cabeçalho PSD ilegível.', {
      plan,
      printPrep,
      record,
    });
  }
  const validationProblems: string[] = [];
  if (validation.width !== plan.targetCanvas.width || validation.height !== plan.targetCanvas.height) {
    validationProblems.push(
      `canvas ${validation.width}×${validation.height} ≠ alvo ${plan.targetCanvas.width}×${plan.targetCanvas.height}`
    );
  }
  if (
    validation.horizontalPpi === null ||
    Math.abs(validation.horizontalPpi - plan.targetPpi) > 0.5 ||
    validation.verticalPpi === null ||
    Math.abs(validation.verticalPpi - plan.targetPpi) > 0.5
  ) {
    validationProblems.push(
      `ResolutionInfo ${validation.horizontalPpi ?? '?'}×${validation.verticalPpi ?? '?'} ≠ alvo ${plan.targetPpi} PPI`
    );
  }
  const finalMeta = validation.xmpMetadata
    ? readSkaleeMetadataFromXmp(validation.xmpMetadata)
    : null;
  if (
    !finalMeta ||
    finalMeta.status !== 'ok' ||
    finalMeta.metadata.expositorDriver?.targetPpi !== plan.targetPpi
  ) {
    validationProblems.push('o registro expositorDriver não foi encontrado no XMP final');
  }
  if (validationProblems.length > 0) {
    return fail(`A validação leve do arquivo gerado falhou: ${validationProblems.join('; ')}.`, {
      plan,
      printPrep,
      record,
      validation,
    });
  }

  // Prova de que a fonte não mudou: relê o arquivo-fonte (quando há
  // caminho) e confere o hash com o de antes da operação.
  let sourceUnchanged: boolean | undefined;
  if (request.sourcePsdPath) {
    try {
      const after = new Uint8Array(await io.readSourcePsd(request.sourcePsdPath));
      sourceUnchanged = (await sha256Hex(after)) === sourceHashBefore;
    } catch {
      sourceUnchanged = undefined;
    }
    if (sourceUnchanged === false) {
      return fail('A conferência de integridade falhou: o hash do PSD-fonte mudou durante a preparação.', {
        plan,
        printPrep,
        record,
        validation,
        sourceUnchanged,
      });
    }
  }

  return {
    ok: true,
    outputPsdPath: request.outputPsdPath,
    bytes: finalBytes,
    plan,
    printPrep,
    record,
    validation,
    ...(sourceUnchanged !== undefined ? { sourceUnchanged } : {}),
  };
}
