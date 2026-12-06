# Sites em produção: operação

Consulte para lançar uma versão do site-builder, cadastrar um site, criar a infraestrutura dele,
publicá-lo, editar um conteúdo publicado e voltar o site a uma publicação anterior, tudo no
Backoffice de produção. A instalação do `build-runner`, dos tokens e dos buckets é feita uma vez
e está no [`vps-setup.md`](vps-setup.md#15-build-runner-e-prévia). O deploy do próprio Backoffice
está no [`deploy.md`](deploy.md). O equivalente no ambiente local está no
[`local-setup.md`](local-setup.md#builds).

Os passos são do dono. Os botões citados exigem o papel admin ou operação. **Backoffice** é a
tela de produção, aberta no navegador. **Na sua máquina** é um terminal seu. **Cloudflare** é o
painel da conta da rede de sites. `<site>` é o ID do site (ex.: `meu-site`), `<domínio>` é o
domínio principal dele e `<dominio>` é o domínio do Backoffice (o mesmo do `vps-setup.md`).

Regra geral para falhas: copie o que a tela mostra (estado, etapa, motivo) para um comentário na
issue que você estiver executando, sem nenhum valor secreto. Falha do Backoffice, do
`build-runner` ou do `infra-runner`, e não de credencial vencida ou de um passo seu, vira issue
de Bug no `platform` (`/bug`), ligada à issue da execução. Não contorne pelo banco, pelo
`wrangler` ou pelo painel da Cloudflare.

## 1. Lançar uma versão do site-builder

Cada site roda numa versão (release) da imagem `site-builder`. Site sem versão não publica. A
primeira versão pelo botão é a `0.1.0`: a `0.0.1` (seção 14 do `vps-setup.md`) existe só no
GHCR e não aparece no Backoffice.

**Antes de começar**

1. O `build-runner` roda em produção ([`vps-setup.md`, 15.9](vps-setup.md#159-primeira-subida)).
2. O último E2E completo da `main` está verde. Ele não roda sozinho: dispare, espere terminar
   e confira. Na sua máquina:

   ```sh
   gh workflow run e2e.yml --repo Orakel-AI-Content/platform --ref main
   gh run list --repo Orakel-AI-Content/platform --workflow e2e.yml --branch main --status completed --limit 5
   ```

   O botão dispara o `release.yml`, que barra o lançamento com o E2E vermelho.

**Lançar**

1. Backoffice → menu **Releases**. Sem nenhuma versão, a tabela mostra "Nenhuma release
   registrada.".
2. Clique em **Gerar nova versão**. No diálogo, escolha o "Tipo de mudança": **Correção**,
   **Melhoria** ou **Mudança grande**, cada um com o número que propõe. Na primeira vez, os três
   propõem `0.1.0`.
3. Confira que o texto diz "A versão X.Y.Z começa a ser gerada agora." com o número esperado e
   clique em **Gerar**.

   **Conferência:** aparece o aviso "Versão X.Y.Z pedida; a geração começou." e a linha da
   versão entra na tabela.

**Acompanhar** (a tela se atualiza sozinha)

1. Estado "Gerando", com "Etapa 1 de 3 · gerando a imagem no CI": o `release.yml` roda no
   GitHub.
2. Estado "Baixando", com "Etapa 2 de 3 · baixando a imagem".
3. Estado "Disponível": terminou bem.

**Conferência final**

1. A coluna "Estado" de **Releases** mostra a versão como "Disponível".
2. Na sua máquina, a tag existe e devolve um SHA:

   ```sh
   gh api repos/Orakel-AI-Content/platform/git/ref/tags/site-builder-vX.Y.Z
   ```

3. Na primeira versão, acima da tabela aparece o aviso amarelo "A prévia não tem versão: nenhuma
   release passou por um build ok.". É o esperado: a prévia só sobe depois do primeiro build com
   sucesso de um site nessa versão (fluxo 4). Com a prévia no ar, a versão dela ganha a etiqueta
   "Prévia" ao lado da tag.

### Quando falha

1. O estado "Falhou" mostra o motivo na segunda linha da coluna "Estado" (ou "Motivo não
   registrado"). Copie-o para a issue.
2. Corrigida a causa (E2E vermelho, PAT vencido, falha do CI), clique em **Tentar de novo** na
   mesma linha. **Conferência:** "Versão X.Y.Z: a geração recomeçou.".
3. **Descartar** só quando a versão não deve sair. O número descartado não volta a ser usado.
4. Se o motivo aponta para o botão ou o `build-runner`, abra o Bug.
5. Um aviso vermelho "A prévia não foi atualizada" traz o motivo da troca que falhou. A prévia
   continua na versão anterior. Copie o motivo para a issue.

## 2. Cadastrar um site

**Antes de começar:** o domínio já está registrado e você tem acesso ao painel do registrador.

1. Backoffice → menu **Sites** → **Criar site**.
2. Em "Identidade", preencha "ID" (kebab-case, ex.: `meu-site`; não muda depois) e "Nome".
   "Idioma" e "Fuso horário" já vêm com `pt-BR` e `America/Sao_Paulo`.
3. Em "Domínios", um por linha, o primeiro é o principal; só o nome de host, em minúsculas.
4. Em "Aparência", escolha o "Tema".
5. Em "Robôs e indexação", confira que **"Indexável" está desligado** (o padrão). Desligado, todas
   as respostas do site levam `noindex`. Ligar exige o G1 registrado e fica para o go-live.
6. Clique em **Criar**.

   **Conferência:** a tela volta para a lista de sites com o aviso "Site `<site>` cadastrado.",
   e a coluna "Ciclo de vida" mostra "Cadastrado".

### Quando falha

1. O formulário não salva e mostra o erro ao lado do campo ou no alto: corrija e clique em
   **Criar** de novo. ID já usado ou domínio mal formado são erros seus, não Bug.
2. O cadastro registra uma mudança pendente, que agenda um build. Antes de haver versão e infra
   (fluxos 1 e 3), esse build pode falhar e pausar o site: a linha "Site" da aba **Publicação**
   mostra "Pausado: {motivo}". Anote o motivo na issue e siga: o site é retomado no fluxo 4.

## 3. Criar a infraestrutura do site

A infraestrutura é a zona na Cloudflare, os registros de DNS, o e-mail, as regras e o bucket de
imagens `media-<site>` ([`infra/site/README.md`](../../infra/site/README.md)). O botão roda o
`infra-runner` na VPS: um plano, que você lê e confirma, e depois o `apply`. Não depende da
versão do site-builder: pode correr junto com o fluxo 1.

**Criar pelo botão**

1. Backoffice → **Sites** → nome do site → aba **Publicação** → etapa "Infra e zona", que mostra
   "Infra e zona pendentes". Clique em **Criar infraestrutura**.
2. O diálogo "Criar a infraestrutura do site?" mostra "Preparando o resumo do que será
   criado…" e depois uma linha por etapa: "Endereço", "Registros de DNS", "E-mail", "Regras" e
   "Armazenamento de imagens", cada uma com o que muda ("2 a criar", "Nada muda"). Nada é
   aplicado antes de **Confirmar**.
3. Clique em **Confirmar**.

   **Conferência:** aviso "Criação da infraestrutura confirmada." e a faixa "Criação da
   infraestrutura em andamento, etapa: …".

4. Espere o fim. **Conferência:** "Criação da infraestrutura concluída em {data}", e a etapa
   passa a "Infra aplicada, zona pendente", com a linha "Nameservers a configurar no registrador
   do domínio: …".

Fechou o diálogo sem confirmar? O botão vira **Revisar e confirmar** e reabre o mesmo plano.

**Nameservers**

1. Na etapa "Infra e zona", copie os dois endereços da linha "Nameservers a configurar no
   registrador do domínio: …".
2. No painel do registrador do domínio, troque os nameservers por esses dois.
3. **Conferência**, na sua máquina (pode levar de minutos a horas):

   ```sh
   dig NS <domínio> +short
   ```

   Devolve os dois nameservers da Cloudflare.

**Zona ativa**

1. Na etapa "Infra e zona", clique em **Conferir agora**. Aviso "Conferência da infra
   enfileirada." e o estado "Conferindo…". A conferência também roda sozinha, de tempos em
   tempos.
2. Enquanto a etapa mostrar "Infra detectada sozinha, zona ainda pendente no provedor", a
   Cloudflare ainda não ativou a zona: espere e confira de novo.

   **Conferência:** a etapa mostra "Infra aplicada e zona ativa", e na lista de sites a coluna
   "Ciclo de vida" mostra "Zona ativa".

**Recursos na conta** (Cloudflare)

1. **Websites**: a zona do domínio aparece como **Active**.
2. Zona → **DNS** → **Records**: existem os registros do `www`, do SPF e do DMARC.
3. **R2** → **Overview**: existe o bucket `media-<site>`.

**Credencial S3 alcançando o bucket de mídia**

O Backoffice grava as imagens do site no `media-<site>` com a credencial S3 única dele
([`vps-setup.md`, seção 6](vps-setup.md#6-r2-bucket-e-token-de-mídia)), que até aqui só alcança
`media-originals` e `build-cache`.

1. Cloudflare → **R2** → **Overview** → **Account Details** → **API Tokens** → **Manage** →
   token `orakel-media` → **Edit**. Em **Permissions**, mantenha **Object Read & Write** e
   acrescente o bucket `media-<site>` aos que já estão. Salve. O par não muda.
2. Se o painel não deixar editar os buckets do token, crie outro `orakel-media` com
   `media-originals`, `build-cache` e todos os `media-<site>`, o mesmo filtro de IP
   (`<ipv4-da-vps>` **e** `<ipv6-da-vps>`) e TTL de 90 dias, e troque `S3_ACCESS_KEY_ID` e
   `S3_SECRET_ACCESS_KEY` pelo passo a passo
   [Mudar um valor que já existe](deploy.md#mudar-um-valor-que-já-existe) do `deploy.md`.
   Apague o token antigo só depois do run do `Deploy` verde.

   **Conferência:** na lista de tokens, o `orakel-media` mostra os buckets, com o
   `media-<site>`. O envio de imagem do fluxo 4 termina em "pronta".

### Quando falha

1. A faixa mostra "Criação da infraestrutura falhou na etapa {etapa} em {data}: {motivo}", e o
   histórico, "Criação da infraestrutura · falhou na etapa {etapa}". Copie a etapa e o motivo
   para a issue.
2. Corrigida a causa, o botão vira **Tentar de novo**: ele prepara um plano novo e pede nova
   confirmação. O `apply` só cria o que faltou.
3. "Não foi possível consultar o provedor (…)" na etapa é falha da conferência, não da infra:
   confira o `CLOUDFLARE_ZONE_READ_TOKEN` (nome e validade, no painel) e clique em **Conferir
   agora** de novo.
4. Se o impedimento é do botão ou do `infra-runner`, abra o Bug.
5. Sem saída pelo botão no prazo combinado na issue, crie a infra à mão: seção "Execução" do
   [`infra/site/README.md`](../../infra/site/README.md#execução), de uma máquina com o IP liberado
   no token de infra, e os "Passos manuais (por site)" dele (nameservers e Crawler Hints). Depois
   siga daqui em **Nameservers**: a conferência da zona leva o site a "Infra aplicada" e a "Zona
   ativa" sem depender do botão. Registre na issue o que impediu o botão.

## 4. Publicar o site

**Antes de começar:** há uma versão "Disponível" (fluxo 1), o site está em "Infra aplicada e
zona ativa" e a credencial S3 alcança `media-<site>` (fluxo 3).

**Versão do site**

1. Backoffice → **Sites** → nome do site → aba **Publicação** → etapa "Versão". Se mostrar
   "X.Y.Z em uso", siga para **Indexação**.
2. Se mostrar "Nenhuma versão", com a etiqueta "X.Y.Z disponível", clique em **Atualizar para a
   mais recente** → diálogo "Atualizar `<site>` para a versão X.Y.Z?" → **Atualizar**.

   **Conferência:** aviso "`<site>` na release X.Y.Z; build enfileirado." e a etapa mostra "X.Y.Z
   em uso".

3. Se a linha "Site" mostrar "Pausado: {motivo}", clique em **Retomar** → "Retomar `<site>`?" →
   **Retomar**. **Conferência:** "`<site>` retomado; build enfileirado.".

**Indexação**

1. Menu do site → **Configuração do site** → "Robôs e indexação": "Indexável" está **desligado**.
   Na lista de sites, a coluna "Indexável" diz o mesmo.

**Imagem**

1. Menu do site → **Mídia** → **Enviar imagens** → escolha ou solte um JPEG, PNG, WebP ou AVIF.
2. **Conferência:** o envio passa por "enviando N%" e "processando" e termina em "pronta".

**Artigo**

1. Menu do site → **Conteúdos** → **Criar conteúdo**.
2. Em "Dados do conteúdo": "Tipo" Artigo, "Título" e "Slug" (preenchido a partir do título).
   "Autores" e "Taxonomias" podem ficar vazios.
3. Em "Capa", **Escolher imagem** e selecione a imagem enviada.
4. Em "Blocos", inclua um bloco "Texto" com um parágrafo e um bloco "Imagem" com a imagem e o
   "Texto alternativo".
5. Clique em **Salvar e enviar para revisão**. **Conferência:** "Conteúdo criado e enviado para
   revisão.".

**Revisão e aprovação**

1. Menu do site → **Revisão** → **Começar revisão**.
2. Passe por "Checagens", "Ajustes" e "Leitura" com **Próximo**. Em "Leitura", marque o
   "Checklist" (**Marcar todos**).
3. Em "Decisão", clique em **Aprovar e publicar agora**.

   **Conferência:** "Versão 1 aprovada: o artigo foi ao ar.". O aviso sai na hora; o site
   público só muda depois do build.

**Build**

1. Aba **Publicação** → etapa "Build". A aprovação já agendou o build para depois da janela de
   agrupamento (60 s por padrão, aba "Janela de agrupamento"). Para não esperar: **Publicar
   agora** → "Publicar `<site>` agora?" → **Publicar**. Aviso "Build de `<site>` enfileirado.".
2. Acompanhe: "Publicação na fila", depois "Publicação em andamento, etapa: Imagem",
   "Renderização" e "Publicação".

   **Conferência:** "Publicação concluída em {data}"; a etapa "No ar" mostra "{versão} · N
   páginas · no ar desde {data}, por {quem}"; o "Histórico" tem um item "Publicação"; na lista
   de sites, "Ciclo de vida" mostra "Publicado".

**Site público** (na sua máquina)

1. A home responde `200` com `noindex`:

   ```sh
   curl -sI https://<domínio>/ | grep -iE '^HTTP|^x-robots-tag'
   ```

   Esperado: `HTTP/2 200` e `x-robots-tag: noindex`.

2. `https://<domínio>/<slug>/` abre no navegador com o título e o texto, e a imagem carrega de
   `media.<domínio>` (confira o endereço da imagem).
3. `https://www.<domínio>/` redireciona para `https://<domínio>/`.

**Prévia**

1. Backoffice → **Releases**: o aviso amarelo da prévia sumiu e a versão do site tem a etiqueta
   "Prévia".
2. Numa janela anônima, `https://preview.<dominio>/<site>/` cai primeiro no login do Access e,
   depois dele, abre o site. A conferência na VPS é a da
   [`vps-setup.md`, 15.11](vps-setup.md#1511-prévia).

### Quando falha

1. **Imagem** em "recusada: {motivo}" ou em "ainda processando; recarregue a página mais tarde":
   o motivo mais comum é a credencial S3 sem o `media-<site>` (fluxo 3). Copie o motivo.
2. **Aprovação** recusada com "Corrija os erros das checagens automáticas antes de aprovar.":
   volte a "Checagens", corrija o artigo em "Ajustes" e recomece.
3. **Build** com "Publicação falhou em {data}" e, no "Histórico", "Publicação · falhou na etapa
   {etapa}": clique em **Ver detalhe da falha de {data}** e copie "Etapa", "Mensagem" e "Fim do
   log" para a issue, conferindo antes que o log não traz nenhum segredo. Abra o Bug.
4. Corrigida a causa: com a linha "Site" em "Pausado: {motivo}", **Retomar**; senão, **Publicar
   agora**.
5. **Prévia** com "A prévia não foi atualizada": copie o motivo e siga a conferência da
   [15.11](vps-setup.md#1511-prévia).

## 5. Editar um conteúdo publicado

1. Menu do site → **Conteúdos** → abra o artigo → **Editar**. A tela mostra "Partindo da versão
   N" e "Salvar grava a versão N+1 em rascunho".
2. Mude o texto de um bloco para algo fácil de reconhecer (ex.: acrescente "edição de teste").
3. Clique em **Salvar e enviar para revisão**. **Conferência:** "Versão N+1 salva e enviada para
   revisão.". O site público continua na versão anterior.
4. Menu do site → **Revisão** → **Começar revisão** → passe pelos passos, marque o "Checklist" e,
   em "Decisão", **Aprovar e publicar agora**. **Conferência:** "Versão N+1 aprovada: o artigo
   foi ao ar.".
5. Sem clicar em nada fora do Backoffice, espere a janela e o build: aba **Publicação** → etapa
   "Build" mostra "Publicação na fila, prevista para {data}", depois "em andamento" e
   "Publicação concluída em {data}". Anote a versão que a etapa "No ar" mostra antes e depois.

   **Conferência**, na sua máquina (devolve 1 ou mais):

   ```sh
   curl -s https://<domínio>/<slug>/ | grep -c 'edição de teste'
   ```

### Quando falha

1. A alteração não aparece e a etapa "Build" não mostra publicação na fila: confira em **Mudanças
   pendentes** (menu do site) se a aprovação registrou a mudança. Se não registrou, abra o Bug.
2. O build falhou: siga o item 3 do "Quando falha" do fluxo 4.
3. O build terminou e o `curl` não acha o texto: recarregue sem cache e repita. Se persistir,
   abra o Bug com a versão da etapa "No ar".

## 6. Voltar o site a uma publicação anterior

A aba **Publicação** tem duas famílias de "voltar". Use a certa:

| Etapa    | Ação                                 | O que troca                                                                         |
| -------- | ------------------------------------ | ----------------------------------------------------------------------------------- |
| "No ar"  | **Desfazer última publicação**       | O site público volta à publicação anterior, sem build novo                          |
| "No ar"  | **Escolher outra versão**            | O site público volta a uma publicação anterior escolhida na lista                   |
| "Versão" | **Voltar à versão anterior (X.Y.Z)** | A versão do site-builder (o motor) volta à anterior, com build novo                 |
| "Versão" | **Escolher outra versão do motor**   | A versão do site-builder passa a uma release "Disponível" escolhida, com build novo |

Este fluxo usa as da etapa "No ar". As da etapa "Versão" só aparecem quando há outra versão do
motor para onde ir.

**Desfazer a última publicação**

1. Aba **Publicação** → etapa "No ar" → **Desfazer última publicação**. A ação só aparece com uma
   publicação anterior.
2. O diálogo "Desfazer a última publicação de `<site>`?" mostra "O site no ar volta para a versão
   anterior:" e a linha "{versão} · release X.Y.Z · N páginas · publicada em {data}". Confira que
   é a publicação de antes da edição e clique em **Desfazer**.

   **Conferência:** aviso "Rollback de `<site>` para {versão} enfileirado."; no "Histórico" entra
   um item "Reversão"; a etapa "No ar" passa a mostrar a versão anterior.

3. Na sua máquina, o texto da edição sumiu (devolve 0):

   ```sh
   curl -s https://<domínio>/<slug>/ | grep -c 'edição de teste'
   ```

**Escolher outra versão**

1. Etapa "No ar" → **Escolher outra versão** → diálogo "Reverter o site para uma versão
   anterior?" → escolha em "Versão" → **Reverter**. **Conferência:** a mesma do desfazer.

**Voltar ao conteúdo corrente**

O rollback não muda o estado do site: se ele estiver ativo, o próximo build volta a publicar o
conteúdo corrente. Para repor já: etapa "Build" → **Publicar agora** → **Publicar**.
**Conferência:** o `curl` do fluxo 5 volta a achar o texto.

### Quando falha

1. O rollback aparece no "Histórico" como "Reversão · falhou na etapa {etapa}": clique em **Ver
   detalhe da falha de {data}**, copie "Etapa", "Mensagem" e "Fim do log" (sem segredos) e abra
   o Bug. O site continua na publicação que estava no ar.
2. "Nenhuma versão anterior publicada para reverter." no diálogo: o site só teve uma publicação;
   não há para onde voltar.
