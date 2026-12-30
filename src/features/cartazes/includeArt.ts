/**
 * INCLUIR ARTE (Etapa 3, 2026-12-24, plano "Incluir Arte"; contrato em
 * artActions.ts): cadastrar um produto NOVO (outro F7) a partir de uma arte
 * de REFERÊNCIA da biblioteca, herdando dela o layout — sem herdar os dados
 * comerciais dela e sem depender dos arquivos dela depois do cadastro.
 *
 * O que a arte nova herda da referência (a ESTRUTURA da arte):
 * - o layout inteiro: formato (papel/orientação), canvas, partes mapeadas
 *   (preço, textos, caixa, extras) com geometria, fontes (referências por
 *   nome, como o app inteiro trata), transformações, ajustes manuais e
 *   direção de arte — via `duplicate()` (clone profundo, ID persistente
 *   NOVO, datas novas), a mesma base de todas as cópias do app;
 * - para artes de PSD importado, uma CÓPIA GERENCIADA da fonte: o PSD da
 *   referência é copiado para o PSD companheiro do destino e o documento
 *   novo é reapontado para ele (mesmos bytes, mesmo `sha256`) — a
 *   maquinaria da Etapa 2 (`planLibraryDuplicate`). Mover ou apagar a
 *   referência depois NÃO quebra a arte nova: ela abre e exporta da fonte
 *   dela, como qualquer arte nascida do Salvar Como.
 *
 * O que a arte nova NÃO herda (os DADOS COMERCIAIS da referência):
 * - nome, complemento, preço, unidade (gramagem), F7, categoria, validade,
 *   preço de caixa (quantidade/valor/rótulo), imagem do produto e o comando
 *   "Expandir preços" são SEMPRE os do produto de destino — construídos
 *   campo a campo em `buildIncludedProduct`, nunca clonados da referência.
 *   O que o destino não informa fica AUSENTE (para preenchimento no
 *   editor), nunca preenchido com o dado do produto antigo.
 * - a ÚNICA coisa do `product` da referência que atravessa é o
 *   `posterModel`, que não é dado comercial: é o MODELO da arte (oferta/
 *   caixa/scantech…), parte do layout herdado — e o documento importado já
 *   o carrega também no `artwork`, que é quem manda na renderização.
 * - as partes de texto do artwork guardam o `originalText` das camadas do
 *   PSD copiado — isso é o registro fiel do substrato (os bytes copiados
 *   contêm aqueles textos), usado pela maquinaria de conversão/restauração;
 *   quem manda no que é DESENHADO e EXPORTADO são os campos do produto
 *   novo (prévia e exportação leem `product.*`), como em qualquer arte
 *   importada editada no app.
 *
 * Modo NATIVO (Etapa 2 do módulo, 2026-12-29 — `artKind: 'native'`):
 * a mesma orquestração, o mesmo clone e o mesmo firewall de dados
 * comerciais; muda só o nascimento: nenhuma fonte é copiada
 * (`sourceCopy: null`), o documento ganha o marcador de arte nativa
 * (nativeArt.ts) e `source.sourcePath` nasce `null`, com
 * `fileName`/`sha256` preservados como proveniência. A arte nova é um
 * `.skcartaz` independente desde o nascimento.
 *
 * Fronteiras desta etapa (registradas, não improvisadas):
 * - F7 de destino que JÁ tem arte na biblioteca: a inclusão é BLOQUEADA
 *   com erro claro, antes de copiar ou gravar qualquer arquivo. Permitir
 *   "versão adicional do mesmo F7" com UX de conflito é a Etapa 4.
 * - o DBF é somente leitura (o catálogo é carregado pelos serviços
 *   homologados de importação); este módulo só recebe o produto já
 *   escolhido/montado e nunca toca no arquivo do catálogo.
 * - cancelar o diálogo não chama esta orquestração: nada é copiado nem
 *   gravado. Se a gravação falhar DEPOIS da cópia da fonte, a cópia é
 *   removida (rollback) — a operação nunca deixa arquivos órfãos.
 * - o destino é o NOME-BASE do par (documento em `<nome>.skcartaz`, fonte
 *   em `<nome>.psd`), como na Duplicar da Etapa 2: destino existente é
 *   recusado antes de qualquer gravação, nunca sobrescrito em silêncio.
 *
 * A orquestração recebe as dependências de storage por parâmetro para ser
 * testável sem Tauri; a Library liga as implementações reais.
 */
import type { Cartaz, CartazProduct, PaperFormat } from './types';
import { getF7, type IndexedCartaz } from './f7';
import { planLibraryDuplicate } from './duplicateArt';
import { deriveCompanionPaths } from './saveFlow';
import type { DbfProduct } from '../importacao/types';

export type IncludeArtPlan = {
  /** O documento da arte nova: ID novo, estrutura da referência, produto do destino. */
  document: Cartaz;
  /**
   * Cópia binária da fonte a materializar ANTES de gravar o documento.
   * `null` para referências clássicas (autossuficientes).
   */
  sourceCopy: { from: string; to: string } | null;
  /** Caminho `.skcartaz` onde o documento novo será gravado. */
  destination: string;
};

/**
 * Tipo da arte nova (Etapa 2, 2026-12-29):
 * - 'linked' (padrão): arte VINCULADA — par PSD + companion, o
 *   comportamento histórico (a fonte da referência é copiada e a arte
 *   nova nasce com fonte própria);
 * - 'native': arte NATIVA — documento `.skcartaz` independente, sem
 *   criar, copiar ou depender de PSD (ver nativeArt.ts). Só se aplica a
 *   referência de PSD importado; referência clássica já é documento
 *   independente por natureza e produz o mesmo plano nos dois modos.
 */
export type IncludeArtKind = 'linked' | 'native';

export type IncludeArtOptions = {
  /** Dados do produto de destino (F7 novo) — NUNCA os da referência. */
  targetProduct: CartazProduct;
  /** Caminho `.skcartaz` (ou nome-base do par) escolhido para a arte nova. */
  destinationSkPath: string;
  /** Formato da arte nova; ausente = o formato da referência (padrão do plano). */
  paper?: PaperFormat;
  /** Tipo da arte nova; ausente = 'linked' (comportamento histórico). */
  artKind?: IncludeArtKind;
};

/**
 * Monta o `product` da arte nova SOMENTE com os dados do produto de
 * destino. Nenhum campo comercial é lido da referência: o que o destino
 * não informa fica ausente (para preenchimento no editor). A única
 * travessia a partir da referência é o `posterModel` — o modelo da arte
 * (layout), não um dado do produto antigo.
 */
export function buildIncludedProduct(reference: Cartaz, target: CartazProduct): CartazProduct {
  const product: CartazProduct = {
    name: target.name,
    complement: target.complement ?? '',
    priceCents: target.priceCents ?? 0,
    unit: target.unit,
    productCode: target.productCode ?? null,
  };
  if (target.category) product.category = target.category;
  if (target.validityText) product.validityText = target.validityText;
  if (reference.product.posterModel) product.posterModel = reference.product.posterModel;
  return product;
}

/**
 * Produto de destino a partir de um registro do catálogo DBF (somente
 * leitura): descrição vira o nome, o preço do catálogo vira o preço e o
 * F7 é o do registro. Complemento e unidade NÃO são derivados da
 * descrição (nada de fatiar texto do catálogo por conta própria): ficam
 * para o usuário conferir/preencher no diálogo e no editor. O código de
 * barras do DBF não é carregado porque o documento do cartaz não tem
 * campo de barras — ele nunca vira dado da arte.
 */
export function targetProductFromDbf(product: DbfProduct): CartazProduct {
  return {
    name: product.description,
    complement: '',
    priceCents: product.priceCents ?? 0,
    unit: '',
    productCode: product.f7,
  };
}

/** Plano puro do Incluir Arte: decide o documento e a cópia de fonte. */
export function planIncludeArt(reference: Cartaz, options: IncludeArtOptions): IncludeArtPlan {
  // A base é a duplicação independente da Etapa 2: clone profundo com ID
  // novo e, para PSD importado, a fonte reapontada para o destino. No
  // modo NATIVO (Etapa 2 do módulo, 2026-12-29) é o MESMO plano com a
  // opção native: sem cópia de fonte, sem vínculo operacional com o PSD
  // e com o marcador de arte nativa — nenhum mecanismo novo de clone.
  const base = planLibraryDuplicate(reference, options.destinationSkPath, {
    native: options.artKind === 'native',
  });
  const document = base.document;
  // Os dados comerciais são os do destino — nunca os da referência.
  document.product = buildIncludedProduct(reference, options.targetProduct);
  // Formato: o da referência por padrão; outro formato escolhido entra
  // como o papel do documento (para PSD importado é o mesmo estado que o
  // seletor de formato do editor produz — a conversão pelo salvamento,
  // desenho de 2026-12-12, resolve com confirmação ao salvar).
  const paper = options.paper ?? reference.layout.paper;
  document.layout = { ...document.layout, paper };
  return {
    document,
    sourceCopy: base.sourceCopy,
    destination: deriveCompanionPaths(options.destinationSkPath).skPath,
  };
}

export type IncludeArtDeps = {
  openDocument: (path: string) => Promise<Cartaz>;
  findByF7: (f7: string) => IndexedCartaz[];
  fileExists: (path: string) => Promise<boolean>;
  copyFile: (from: string, to: string) => Promise<unknown>;
  saveDocument: (path: string, document: Cartaz) => Promise<unknown>;
  removeFile: (path: string) => Promise<unknown>;
};

/**
 * Executa o cadastro da arte nova a partir da entrada de referência.
 * Valida o destino e o conflito de F7 ANTES de abrir/copiar/gravar
 * qualquer coisa; em falha depois da cópia da fonte, remove a cópia
 * (rollback) e propaga o erro. Devolve o documento e o destino gravados.
 */
export async function includeArtFromReference(
  entry: { path: string; name: string },
  options: IncludeArtOptions,
  deps: IncludeArtDeps
): Promise<{ document: Cartaz; destination: string }> {
  const target = options.targetProduct;
  const f7 = getF7(target.productCode);
  if (!f7) {
    throw new Error('Informe o F7 do produto de destino (somente dígitos).');
  }
  if (!target.name?.trim()) {
    throw new Error('Informe o nome do produto de destino.');
  }
  if (!target.unit?.trim()) {
    throw new Error('Informe a unidade do produto de destino (ex.: 400G, KG, UN).');
  }
  // Etapa 3: F7 que já tem arte BLOQUEIA o cadastro (nada é sobrescrito
  // nem criado). A versão adicional do mesmo F7, com UX de conflito, é a
  // Etapa 4 do plano.
  const existing = deps.findByF7(f7);
  if (existing.length > 0) {
    throw new Error(
      `O F7 ${f7} já tem ${existing.length} arte(s) na biblioteca (ex.: "${existing[0].fileName}"). ` +
        'Nada foi criado. Cadastrar uma versão adicional do mesmo F7 é a Etapa 4 do plano.'
    );
  }
  const reference = await deps.openDocument(entry.path);
  const plan = planIncludeArt(reference, options);
  if (await deps.fileExists(plan.destination)) {
    throw new Error(
      `Já existe um documento "${plan.destination.split(/[\\/]/).pop()}" — escolha outro nome para a arte nova.`
    );
  }
  if (plan.sourceCopy && (await deps.fileExists(plan.sourceCopy.to))) {
    throw new Error(
      `Já existe um arquivo PSD "${plan.sourceCopy.to.split(/[\\/]/).pop()}" — escolha outro nome para a arte nova.`
    );
  }
  let copied = false;
  try {
    if (plan.sourceCopy) {
      // A fonte nasce ANTES do documento: se a cópia falhar, nenhum
      // documento órfão é gravado apontando para uma fonte que não é dele.
      await deps.copyFile(plan.sourceCopy.from, plan.sourceCopy.to);
      copied = true;
    }
    await deps.saveDocument(plan.destination, plan.document);
  } catch (error) {
    // Rollback: a operação não deixa a fonte copiada órfã no disco.
    if (copied && plan.sourceCopy) {
      await deps.removeFile(plan.sourceCopy.to).catch(() => undefined);
    }
    throw error;
  }
  return { document: plan.document, destination: plan.destination };
}
