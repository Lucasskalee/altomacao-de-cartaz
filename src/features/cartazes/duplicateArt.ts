/**
 * Duplicar uma arte PELA BIBLIOTECA como cópia independente (Etapa 2,
 * 2026-12-24, plano "Incluir Arte"; contrato em artActions.ts).
 *
 * O defeito que esta etapa corrige: a "Duplicar…" da biblioteca gravava
 * SOMENTE o `.skcartaz` duplicado — e, numa arte de PSD importado, o
 * documento duplicado continuava apontando para o PSD-FONTE DA ORIGEM
 * (`artwork.source.sourcePath`). A cópia e a origem passavam a dividir um
 * arquivo mutável:
 *
 * - salvar a ORIGEM no editor regrava aquele PSD — a cópia, sem ninguém
 *   tocar nela, passava a exportar de uma base diferente da que o
 *   documento dela registra (o `sha256` da fonte ficava velho);
 * - apagar ou mover o PSD da origem quebrava a cópia (relink), embora a
 *   cópia tivesse "arquivos próprios" na biblioteca.
 *
 * A correção mantém o gesto igual por fora (mesmo diálogo, mesmo nome
 * sugerido) e muda o nascimento da cópia:
 *
 * - o documento duplicado é o de sempre (`duplicate()`: clone profundo,
 *   ID persistente novo, datas novas) — nenhuma referência de OBJETO é
 *   compartilhada;
 * - se a arte é de PSD importado, a FONTE é copiada para o PSD companheiro
 *   do destino e o documento da cópia é reapontado para ele (mesmos bytes,
 *   mesmo `sha256`; mudam `fileName`/`sourcePath`). A cópia nasce um par
 *   completo e autossuficiente, como a que o Salvar Como produz;
 * - o destino escolhido no diálogo é interpretado como o NOME-BASE do par
 *   da cópia: escolhendo "copia-X.psd" ou "copia-X.skcartaz", o documento
 *   é gravado em "copia-X.skcartaz" e a fonte em "copia-X.psd". (Antes, o
 *   documento JSON podia ser gravado DENTRO de um caminho ".psd", e a
 *   biblioteca o lia como PSD sem companion.)
 * - nada é sobrescrito em silêncio: se o documento ou o PSD da cópia já
 *   existirem, a duplicação para com erro visível ANTES de gravar qualquer
 *   arquivo (a cópia da fonte é sem sobrescrita também no Rust).
 *
 * A orquestração recebe as dependências de storage por parâmetro para ser
 * testável sem Tauri; a Library liga as implementações reais.
 */
import type { Cartaz } from './types';
import { duplicate } from './serialization';
import { deriveCompanionPaths } from './saveFlow';
import { normalizeLibraryPath } from './storage';
import { markDocumentAsNative } from './nativeArt';

export type LibraryDuplicatePlan = {
  /** O documento da cópia: ID novo, clone profundo, fonte reapontada. */
  document: Cartaz;
  /**
   * Cópia binária da fonte a materializar ANTES de gravar o documento.
   * `null` para artes clássicas (autossuficientes) e para o caso degenerado
   * em que o destino coincide com a própria fonte da origem.
   */
  sourceCopy: { from: string; to: string } | null;
};

export type LibraryDuplicateOptions = {
  /**
   * Modo NATIVO (Etapa 2 do Incluir Arte, 2026-12-29): a cópia nasce como
   * arte nativa — documento `.skcartaz` independente, SEM cópia de fonte
   * (`sourceCopy: null` sempre). Só se aplica a arte de PSD importado:
   * o documento ganha o marcador de nativa (nativeArt.ts) e o vínculo
   * operacional com o PSD é eliminado (`source.sourcePath: null`),
   * preservando `fileName`/`sha256` como proveniência. Arte clássica já
   * é um documento independente por natureza e fica fora da dicotomia
   * vinculada × nativa: o modo não a altera.
   */
  native?: boolean;
};

/** Plano puro da duplicação: decide o documento e a cópia de fonte. */
export function planLibraryDuplicate(
  source: Cartaz,
  destinationSkPath: string,
  options?: LibraryDuplicateOptions
): LibraryDuplicatePlan {
  const document = duplicate(source);
  if (options?.native && document.layout.template === 'imported-psd') {
    const artwork = document.layout.artwork;
    if (artwork.source) {
      document.layout = {
        ...document.layout,
        artwork: {
          ...artwork,
          // Proveniência preservada (fileName/sha256); vínculo operacional
          // eliminado: nenhum PSD é criado, copiado ou apontado.
          source: { fileName: artwork.source.fileName, sha256: artwork.source.sha256, sourcePath: null },
        },
      };
    }
    markDocumentAsNative(document);
    return { document, sourceCopy: null };
  }
  if (document.layout.template !== 'imported-psd') {
    return { document, sourceCopy: null };
  }
  const src = document.layout.artwork.source;
  if (!src?.sourcePath) {
    return { document, sourceCopy: null };
  }
  const to = deriveCompanionPaths(destinationSkPath).psdPath;
  if (normalizeLibraryPath(to) === normalizeLibraryPath(src.sourcePath)) {
    return { document, sourceCopy: null };
  }
  const fileName = to.split(/[\\/]/).pop() || src.fileName;
  document.layout = {
    ...document.layout,
    artwork: {
      ...document.layout.artwork,
      // Mesmos bytes ⇒ mesmo sha256: só muda ONDE a fonte da cópia mora.
      source: { fileName, sha256: src.sha256, sourcePath: to },
    },
  };
  return { document, sourceCopy: { from: src.sourcePath, to } };
}

export type DuplicateLibraryEntryDeps = {
  openDocument: (path: string) => Promise<Cartaz>;
  chooseSave: (name: string) => Promise<string | null>;
  fileExists: (path: string) => Promise<boolean>;
  copyFile: (from: string, to: string) => Promise<unknown>;
  saveDocument: (path: string, document: Cartaz) => Promise<unknown>;
};

/**
 * Executa a duplicação de uma entrada da biblioteca. Devolve o documento e
 * o destino gravados, ou `null` quando o usuário cancela o diálogo — sem
 * gravar nem copiar nada nesse caso. Erros de destino existente propagam
 * com mensagem clara, antes de qualquer gravação.
 */
export async function duplicateLibraryEntry(
  entry: { path: string; name: string },
  deps: DuplicateLibraryEntryDeps
): Promise<{ document: Cartaz; destination: string } | null> {
  const source = await deps.openDocument(entry.path);
  const chosen = await deps.chooseSave('copia-' + entry.name);
  if (!chosen) return null;
  // O destino é o nome-base do par da cópia (documento + fonte própria).
  const destination = deriveCompanionPaths(chosen).skPath;
  const plan = planLibraryDuplicate(source, destination);
  if (await deps.fileExists(destination)) {
    throw new Error(
      `Já existe um documento "${destination.split(/[\\/]/).pop()}" — escolha outro nome para a cópia.`
    );
  }
  if (plan.sourceCopy) {
    if (await deps.fileExists(plan.sourceCopy.to)) {
      throw new Error(
        `Já existe um arquivo PSD "${plan.sourceCopy.to.split(/[\\/]/).pop()}" — escolha outro nome para a cópia.`
      );
    }
    // A fonte nasce ANTES do documento: se a cópia falhar, nenhum documento
    // órfão é gravado apontando para uma fonte que não é dela.
    await deps.copyFile(plan.sourceCopy.from, plan.sourceCopy.to);
  }
  await deps.saveDocument(destination, plan.document);
  return { document: plan.document, destination };
}
