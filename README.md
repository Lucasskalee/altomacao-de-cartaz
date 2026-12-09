# Skalee Cartaz

Editor desktop de cartazes de oferta em A5 para supermercados, feito para a operação real de loja: criar, editar, importar artes do Photoshop, atualizar preços e imprimir com fidelidade entre a prévia do editor e o arquivo final.

**Versão atual:** v0.11.9 · Windows x64 · funciona offline, sem serviços remotos nem banco de dados.

![Skalee Cartaz](docs/imagens/capa.webp)

## O que o aplicativo faz

- **Editor de cartazes A5** — nome, complemento, preço unitário e de caixa, unidade e código F7, com prévia em tempo real.
- **Biblioteca de cartazes** — pastas e subpastas, pesquisa por nome ou F7, miniaturas, duplicar, mover, renombrar e excluir com confirmação.
- **Importação de artes PSD** — importa o PSD do Photoshop, preserva a composição e mapeia as camadas de texto editáveis (preço inteiro, centavos, vírgula, traço, título, complemento e caixa), salvando como documento `.skcartaz` autocontido.
- **Exportação PSD fiel à prévia** — o que aparece no editor é o que sai no PSD: tamanhos, rotações, escalas, deslocamentos e demais transformações manuais das camadas são preservados na exportação individual e em lote, com camadas de texto editáveis no Photoshop.
- **Fila de impressão (Condutor)** — monta a fila de cartazes, exporta em lote e imprime em A5, com PNG a 300 DPI.
- **Pastas de Ofertas** — campanhas por data (ex.: *Ofertas de Amanhã*), importação de planilhas Excel com mapeamento de colunas (F7, descrição e preço programado), vínculo automático dos cartazes pelo F7 e controle de status (`pendente`, `preparado`, `impresso`).
- **Importação de Preços via DBF** — compara os preços do DBF com todos os cartazes do mesmo F7 antes de gravar, com backup, histórico local e restauração mediante confirmação.

## Apresentação

**O editor** — o cartaz é montado e ajustado com prévia em tempo real:

![Editor do Skalee Cartaz](docs/imagens/editor.webp)

**Automação de preços** — a tecnologia reconhece os preços da tabela e atualiza os cartazes automaticamente, sem digitar preço por preço:

![Automação de preços](docs/imagens/automacao.webp)

**O resultado na loja** — cartazes impressos em A5, prontos para a gôndola:

![Cartazes impressos](docs/imagens/cartazes.webp)

**Edição vermelha de ofertas** — modelo de alto impacto para campanhas e encartes:

![Edição vermelha de ofertas](docs/imagens/edicao-vermelha.webp)

## Baixar e instalar

1. Abra a aba [Actions — Compilar instalador Windows](https://github.com/Lucasskalee/altomacao-de-cartaz/actions/workflows/windows-exe.yml) e entre na execução mais recente concluída com sucesso.
2. Baixe o artefato **Skalee-Cartaz-v0.11.9-Windows-x64**.
3. O ZIP contém o instalador **EXE** (NSIS), o instalador **MSI**, o `SHA256SUMS.txt` com os hashes SHA-256 de cada arquivo e o `BUILD-INFO.txt` com o commit de origem. Confira o hash antes de instalar.

## Como usar (resumo)

- **Criar/editar:** preencha os campos no editor; a prévia, a impressão e o PNG usam os mesmos dados.
- **Salvar:** o primeiro salvamento pede nome e pasta no diálogo nativo; depois, salva atualiza o mesmo arquivo. **Salvar Como** cria outro arquivo sem alterar o original.
- **Importar PSD:** em *Meus Cartazes → Importar Arte · PSD*, selecione o arquivo, confira o mapeamento das camadas de preço e salve. Só camadas de texto editáveis podem ser preparadas; texto achatado (rasterizado) não.
- **Atualizar preços em massa:** na aba *Importação de Preços*, selecione o DBF, revise as diferenças por F7 e confirme a gravação dos cartazes escolhidos.
- **Imprimir em lote:** monte a fila no Condutor de Impressão, confira a prévia de cada cartaz e imprima ou exporte os PSDs.

A biblioteca padrão fica na pasta Documentos do Windows, em `Skalee Cartazes`. Na primeira utilização são criadas as pastas Hortifruti, Açougue, Padaria, Mercearia e Bebidas.

## Formato `.skcartaz`

Documento JSON autocontido, validado ao abrir e ao salvar:

```json
{
  "schemaVersion": 1,
  "id": "identificador-preservado-ao-editar",
  "product": { "name": "REPOLHO", "complement": "VERDE", "priceCents": 289, "unit": "KG", "productCode": null },
  "layout": { "template": "oferta-classica", "paper": "A5", "orientation": "portrait" },
  "metadata": { "createdAt": "2026-10-26T12:00:00Z", "updatedAt": "2026-10-26T12:00:00Z" }
}
```

- `priceCents` é inteiro (289 = R$ 2,89), com limite de R$ 999.999,99.
- O código F7 é salvo como string em `product.productCode`, preservando zeros à esquerda; ele não aparece na impressão nem no PNG.
- Arquivos de versões anteriores continuam abrindo; versões de esquema desconhecidas são recusadas com mensagem clara.

## Tecnologias

- **Tauri 2** (backend Rust) + **React 19** + **TypeScript** + **Vite**
- **ag-psd** para leitura e escrita de PSD com camadas editáveis
- Escrita de arquivos com temporário no mesmo diretório, sincronização e no-clobber; acesso restrito à biblioteca e aos arquivos que o usuário seleciona na sessão

## Desenvolvimento

Requisitos: Node.js 22.12+ (ou 24), Rust stable MSVC, Microsoft C++ Build Tools (Desktop development with C++) com Windows SDK e WebView2.

```powershell
npm.cmd ci
npm.cmd run typecheck   # TypeScript
npm.cmd test            # suíte principal
npm.cmd run test:pixels # testes de regressão com renderização real de pixels
npm.cmd run build       # build de produção do frontend
cargo test --manifest-path src-tauri/Cargo.toml
npm.cmd run tauri -- dev
```

O workflow **Compilar instalador Windows** roda no GitHub Actions (push na `main` ou disparo manual) e executa tipos, testes e build antes de gerar os instaladores EXE e MSI.

## Histórico de desenvolvimento

O aplicativo foi construído em sprints; os documentos detalhados de cada etapa estão em [`docs/`](docs/):

- **Sprint 03** — código F7 nos cartazes e na biblioteca
- **Sprint 04 / 04.1** — Importação de Preços via DBF, com revisão, backup e histórico
- **Sprint 05** — importação de artes PSD com camadas mapeáveis
- **Sprint 06 / 06.1** — Pastas de Ofertas com Excel, vínculo por F7 e impressão por campanha
- **v0.11.x** — unificação do motor de dimensionamento de preços (prévia = PSD), exportação em lote com os mesmos ajustes do editor e testes de regressão com renderização real de pixels
