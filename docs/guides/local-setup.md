# Ambiente local

Consulte para preparar a máquina e subir o ambiente local ponta a ponta.

## Pré-requisitos

- **Node 22+** para rodar o pnpm. O pnpm baixa e usa o **Node 24.21.0** fixado
  (`devEngines.runtime`) nos scripts do projeto; com nvm, `nvm use` lê o `.nvmrc`.
- **pnpm 11** via Corepack: `corepack enable` (a versão vem de `packageManager`).
- **Docker** com Compose v2 e Buildx, com pelo menos **8 GB** de memória (Docker Desktop:
  Settings → Resources → Memory). O `local:up` constrói em paralelo as imagens que faltam; o pico
  medido da subida mais o E2E foi de 6,5 GB.
- **No Linux, `*.localhost` resolvendo para o loopback** no sistema, não só no navegador: o
  Node do Backoffice e do Playwright usa o resolvedor do sistema. Com systemd-resolved já
  funciona; sem ele (Debian mínimo, container), `sudo apt-get install libnss-myhostname`.
  Confira com `getent hosts admin.orakel.localhost`.

## Primeira vez

```sh
corepack enable
pnpm install               # instala e ativa os git hooks (lefthook)
cp .env.example .env.local # valores locais; nunca commite .env.local
pnpm local:up              # constrói as imagens que faltam, sobe o compose, cria os buckets e roda as migrações
pnpm local:seed            # usuários de teste, sites de exemplo e o Horta em Casa, com o primeiro build na fila
pnpm local:trust           # CA do Caddy no Keychain do sistema (macOS; pede a senha)
pnpm local:check           # confere serviços, hostnames, buckets, redes e o proxy do socket
```

O `local:up` confere se as imagens `backoffice`, `generator`, `site-builder` e `edge-local` (tag `local`)
estão no host e roda o bake só quando falta alguma; imagem presente, mas desatualizada em
relação ao código, não é detectada: depois de mudar o código, reconstrua com
`pnpm local:images`. O seed pede, pela fila do Backoffice, o primeiro build de cada site ainda
sem publicação; quando o `build-runner` termina, o site está em `https://<site>.localhost`
(acompanhe em `https://admin.orakel.localhost/sites`, coluna "Último build").

O seed cria, se ainda não existirem: os usuários de teste, `exemplo-a` e `exemplo-b` (das
fixtures do `content-model`; os E2E dependem deles) e cada site completo de
`infra/local/seeds/<site>/` — hoje o **Horta em Casa** (`horta-em-casa`), com 10 artigos,
autores, taxonomias, menus e ilustrações de verdade em `imagens/`. As imagens passam pela
mesma normalização e pelas mesmas variantes de um envio e vão para `media-<site>`; por isso o
site precisa estar em `infra/local/seeds/sites.json` (de onde o `s3-init` tira os buckets). As
fixtures não trazem imagem: o seed grava uma imagem lisa em cada variante delas. Site que já
existe não é importado de novo, mas as imagens que faltam no bucket são gravadas outra vez;
para recriar o site, remova-o do banco (ou `pnpm local:reset`) e rode o seed de novo.

Já tinha um `.env.local`? Compare com o `.env.example` e acrescente as variáveis novas
(backoffice, Access local e o bloco "Ambiente local"). Antes de chamar o Docker, o `compose.sh`
confere as obrigatórias do compose (`${VAR:?…}`, inclusive as do `cloudflared` de produção,
que o Compose interpola mesmo com o perfil desligado): se alguma do `.env.example` faltar no
arquivo, ele lista os nomes — nunca os valores — e sai; copie essas linhas do `.env.example`.
Apague ou comente `BLOG_PREVIEW_UPSTREAM`: sem ela, `preview.orakel.localhost` vai para a
prévia que o `build-runner` sobe (apelido `blog-preview`). No Linux, o `compose.sh` usa o gid do dono de
`/var/run/docker.sock` como `DOCKER_SOCKET_GID` (o `0` do `.env.example` é o do Docker
Desktop); outro valor só pelo shell.

Outro arquivo de ambiente (ex.: uma cópia do `.env.example` para testar):
`ORAKEL_ENV_FILE=/caminho/env pnpm local:check` — vale para o `compose.sh` e os scripts.

**CA local do Caddy:** o Caddy emite os certificados dos hosts `.localhost` com uma CA
interna, criada no primeiro `local:up` e guardada no volume `caddy-data`. Para o navegador
confiar, instale a raiz dela no Keychain do sistema (macOS; pede a senha):

```sh
pnpm local:trust
```

Repita depois de cada `pnpm local:reset`: o volume é recriado e a CA muda. Todas as raízes do
Caddy têm o mesmo nome; o comando troca pela impressão digital, remove as antigas e avisa se a
atual já está instalada. Feche o Chrome por completo (⌘Q) depois. O `pnpm local:check` acusa
quando a raiz instalada não é a em uso. No Linux, o comando mostra como importar no navegador.

Depois, `https://admin.orakel.localhost` abre o Backoffice; o login de teste (access-mock)
oferece um usuário por papel.

**Backoffice em modo dev:** `pnpm --filter @orakel/backoffice dev` na máquina e
`BACKOFFICE_UPSTREAM=host.docker.internal:3000` no `.env.local` (recrie o `caddy`: `infra/local/compose.sh up -d caddy`), para
o `admin.orakel.localhost` apontar para o `next dev`.

## E2E completo

Com o ambiente da "Primeira vez" no ar e o `exemplo-a` publicado:

```sh
pnpm --filter @orakel/backoffice exec playwright install --with-deps chromium   # uma vez por versão do Playwright
pnpm local:e2e             # Playwright contra https://admin.orakel.localhost (E2E_STACK=1)
```

O `--with-deps` instala, no Linux, as bibliotecas do sistema que o Chromium usa (pede root ou
`sudo`); no macOS, não faz nada.

## Worktrees

Cada sessão de branch em paralelo trabalha numa worktree própria, criada e removida pelo
`pnpm worktree` (`infra/local/worktree.sh`). As cópias ficam todas em
`../.worktrees/<repo>-<id>`, ao lado do checkout principal e fora dele (lint, Prettier e
Vitest não as veem). A pasta pode ser trocada com `ORAKEL_WORKTREES_DIR`.

```sh
pnpm worktree new 566 566-tag-imagem-release   # cria (ou reabre) e imprime o caminho
pnpm worktree rm 566                           # ao terminar: remove a worktree e a branch local
pnpm worktree gc --dry-run                     # o que a varredura removeria
pnpm worktree list
```

- `new` usa a branch local, a remota (ajustes de revisão de um PR aberto) ou cria uma nova sobre
  `origin/main`. Copia os arquivos do `.worktreeinclude` (`.env.local`) e roda `pnpm install`.
- `rm` só remove quando nada se perde: árvore limpa e todos os commits num remoto. Senão, diz
  por que não removeu.
- `gc` remove, com o mesmo critério, as worktrees cujo trabalho acabou (PR mergeado ou fechado,
  ou só commits da `main` e parada há mais de 24 h) e que não são o diretório de nenhum processo. Roda sozinho no
  `SessionStart` do Claude Code, em segundo plano. Uma worktree esquecida dura, no máximo, até o
  merge do PR.

## Sessões em paralelo

O `backoffice-web` e o Caddy do compose são um só para todas as sessões: recriá-los com a
imagem de uma branch troca o Backoffice que as outras estão testando, e o `local:images`
regrava a tag `local`. Uma tarefa fica pronta sem E2E (`lint`, `typecheck`, `test` e,
se tocar o domínio, `test:contract`; ADR 0017). O E2E local é opcional e só
na camada de telas, a partir do worktree:

```sh
pnpm local:e2e:telas sites,revisao     # num worktree sem .env.local:
ORAKEL_ENV_FILE=<raiz>/.env.local pnpm local:e2e:telas sites
```

- **Sem build nem Docker a mais:** sobe só o `postgres` do compose (se não estiver no ar) e
  constrói os pacotes do workspace que o Backoffice importa (cache do turbo). O Playwright sobe
  o `next dev` do worktree, que compila cada rota na primeira visita, e um access-mock no host.
  O `.env.local` não é executado: chega ao Playwright pelo `--env-file` do Node.
- **Vagas:** antes de abrir o navegador, ocupa uma das `E2E_SLOTS` vagas da máquina (padrão
  2), as mesmas do `local:e2e:area`; com todas ocupadas, espera. A vaga N tem o banco
  `orakel_e2e_N`, o Next na porta 3100+N e o access-mock na 8790+N. Cada execução usa
  `E2E_WORKERS` workers (padrão 2). Uma execução por worktree: o `next dev` trava o
  `.next/dev`, e a segunda sai com "Another next dev server is already running".
- **Banco da sessão:** cópia por `CREATE DATABASE … TEMPLATE orakel_e2e_template`. O template
  é um banco próprio (o TEMPLATE exige a origem sem conexões, e o compartilhado sempre tem),
  semeado pelo `globalSetup` da camada (migrações, usuários de teste, `exemplo-a` e
  `exemplo-b`) e depois fechado para conexões. A impressão das migrações, das fixtures, de
  `infra/local/seeds/sites.json` e do `globalSetup` fica no comentário do template; quando
  muda, a execução seguinte o recria. Na saída (sucesso, falha ou Ctrl+C), o banco da vaga é
  apagado; o template fica.
- Só a área tocada, nunca a suíte inteira: as telas rodam no PR (job `e2e-telas`) e a pilha
  completa, fora dele (`e2e.yml`). Argumentos a mais vão para o Playwright (ex.: `--list`,
  `-g <título>`).

Contra a pilha local (`E2E_STACK=1`, com o ambiente compartilhado no ar):

- `pnpm local:e2e:area <área>[,<área>…]` roda `apps/backoffice/test/e2e/<área>.spec.ts` no
  projeto `chromium`; `pnpm local:e2e:area smoke` roda as jornadas marcadas com `@smoke` (uma
  por área). Ocupa uma das mesmas vagas.

## Comandos

| Comando                                                     | O que faz                                                                           |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `pnpm dev`                                                  | Todas as unidades em modo dev                                                       |
| `pnpm build` · `pnpm lint` · `pnpm typecheck` · `pnpm test` | Pipeline do Turborepo                                                               |
| `pnpm format`                                               | Prettier no repositório                                                             |
| `pnpm local:up`                                             | Constrói as imagens que faltam, sobe o compose e roda `db:migrate`                  |
| `pnpm local:check`                                          | Confere o ambiente; sai com 1 se algo falhar                                        |
| `pnpm local:publish <site>`                                 | Pede o build ao Backoffice (fila do "Publicar agora") e espera o resultado          |
| `pnpm local:load [<site>]`                                  | Carga k6 (só com a audiência); confere ClickHouse, tabelas diárias e ausência de IP |
| `pnpm local:trust`                                          | Instala a CA atual do Caddy no Keychain (macOS)                                     |
| `pnpm local:seed`                                           | Roda `db:seed` (usuários, exemplos e `infra/local/seeds/`) e enfileira os builds    |
| `pnpm local:down`                                           | Para os containers, prévia do `build-runner` inclusive (mantém os dados)            |
| `pnpm local:reset`                                          | Para e **apaga os volumes**                                                         |
| `pnpm local:images`                                         | Reconstrói as imagens depois de mudar o código (tags de produção, SHA do commit)    |
| `pnpm local:e2e`                                            | E2E completo com Playwright                                                         |
| `pnpm local:e2e:telas <área>`                               | E2E de telas de uma área, sem build, numa das vagas                                 |
| `pnpm local:e2e:area <área>` · `smoke`                      | E2E de uma área ou só os `@smoke`, numa das vagas da máquina                        |
| `infra/local/compose.sh <args>`                             | Qualquer comando do compose com os arquivos certos                                  |

O `local:load` precisa do site publicado, do `backoffice-worker` de pé e da audiência simulada
ligada (veja "Audiência simulada"); sem ela, sai com 1 antes do k6. Depois do k6, confere
no ClickHouse que todos os pageviews chegaram (com `sid` só fora do EEE, Reino Unido e Suíça),
dispara `aggregate-audience` no `backoffice-worker`, espera o job terminar (prazo em
`AGGREGATE_TIMEOUT`, padrão 120 s) e compara o total de `audience_daily_site` com o ClickHouse na
janela da consolidação (ontem e hoje de São Paulo). Por fim, procura o IP do container do k6 em
`analytics.events`, nas tabelas diárias e nos logs do `edge-local` e do `backoffice-worker`
durante a carga; achar o IP, como qualquer outra divergência, faz o comando sair com 1.

## Serviços locais

| Serviço              | Endereço                                            | Credenciais                                          |
| -------------------- | --------------------------------------------------- | ---------------------------------------------------- |
| Postgres 18.6        | `localhost:5432`                                    | `POSTGRES_*` do `.env.local`                         |
| S3 (SeaweedFS 4.48)  | `http://localhost:8333`                             | `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY`          |
| Backoffice           | `https://admin.orakel.localhost`                    | Login de teste do access-mock (um usuário por papel) |
| Visualização         | `https://preview.orakel.localhost/<site>/<caminho>` | Login de teste do access-mock                        |
| Sites publicados     | `https://<site>.localhost`                          | Público (edge-local)                                 |
| Mídia dos sites      | `https://media.<site>.localhost`                    | Público, só leitura (filer do SeaweedFS)             |
| ClickHouse (AE)      | `http://localhost:8123` (só com a audiência)        | `CLICKHOUSE_USER` / `CLICKHOUSE_PASSWORD`            |
| access-mock (Access) | `http://localhost:8788`                             | JWKS em `/cdn-cgi/access/certs`                      |
| Caddy (Tunnel)       | portas 80 e 443                                     | CA interna (veja "Primeira vez")                     |

As portas só escutam em `127.0.0.1`. Buckets (criados pelo `s3-init` a cada `local:up`):
`media-originals`, `build-cache`, `backups`, `brasil` e `media-<site>` de cada site de
`infra/local/seeds/sites.json`.

## Audiência simulada

O ClickHouse (o Analytics Engine local) e a consolidação da audiência no `backoffice-worker`
ficam fora do `local:up` padrão (ADR 0029). Sem eles, os sites publicados continuam mandando
pageviews: o ae-sim do `edge-local` grava cada ponto em NDJSON no volume
(`/data/events/<dia>.ndjson`) e o job `aggregate-audience` só avisa que não consolidou.

Para ligar, `LOCAL_AUDIENCE=1` no `.env.local` (ou no shell, que vence) e suba de novo:

```sh
LOCAL_AUDIENCE=1 pnpm local:up
LOCAL_AUDIENCE=1 pnpm local:check   # confere analytics.events e as redes do ClickHouse
LOCAL_AUDIENCE=1 pnpm local:load
```

Com a variável, o `compose.sh` acrescenta `--profile audience` e
`infra/local/compose.audience.yaml` (ClickHouse, `EDGE_LOCAL_CLICKHOUSE_*` no `edge-local` e
`AE_SQL_*` no `backoffice-worker`) a todo comando, `ps`, `logs` e `down` inclusive. Para
desligar, tire a variável e rode `pnpm local:up`: o `--remove-orphans` remove o container do
ClickHouse e o volume `clickhouse-data` fica. O worker rodado na máquina lê as `AE_SQL_*` do
`.env.local`; descomente-as só com a audiência ligada.

## Builds

O `build-runner` constrói e publica sozinho: toda gravação que vai para um site agenda o build,
que roda depois de `BUILD_WINDOW_SECONDS` (30 s no local). Em
`https://admin.orakel.localhost/sites`, "Publicar agora" antecipa e "Último build" mostra o
resultado. Falha permanente pausa o site (motivo na coluna Estado); transitória é repetida até
5 vezes. Logs: `infra/local/compose.sh logs -f build-runner`; histórico: tabela `builds`. Pelo
terminal, `pnpm local:publish <site>` faz o mesmo pedido do "Publicar agora" e espera o
resultado, saindo com erro se o build falhar. A imagem usada é `site-builder:<release do site>`
ou, antes da primeira promoção, `site-builder:local` (a que o `local:up` construiu). Detalhes:
ADR 0008 do backoffice. Versão do site-builder, quando usar "Atualizar todos os sites",
"Atualizar para a mais recente", "Voltar à versão anterior" e "Publicar agora", e como testar
uma versão nova no local:
[README, "Versão do site-builder e builds"](../../README.md#versão-do-site-builder-e-builds).

### Gerar nova versão

No local, "Gerar nova versão" (Releases) não usa GitHub nem GHCR: o `build-runner` sobe com
`RELEASE_DRIVER=local`, dá o CI como concluído e etiqueta a `site-builder:local` do host como
`site-builder:X.Y.Z` (ADR 0023 da raiz). A versão é uma cópia da imagem do momento: se o
site-builder mudou, reconstrua com `pnpm local:images` antes. Sem a `site-builder:local` no
host, a release termina em "falhou" pedindo o `pnpm local:images`. Com a versão "Disponível",
"Atualizar todos os sites" (ou "Atualizar para a mais recente", num site) a leva aos sites como
na produção. Para a rodada com o GitHub de
verdade, defina `GITHUB_RELEASE_TOKEN` no `.env.local` e suba com
`LOCAL_RELEASE_DRIVER=github pnpm local:up`.

### Criar infraestrutura

No local, "Criar infraestrutura" (aba Publicação do site) não usa a Cloudflare: o
`build-runner` sobe com `INFRA_DRIVER=local`, que percorre as etapas do módulo `site`, mostra
um resumo simulado e termina com os nameservers fictícios (ADR 0027 da raiz). Por padrão, a
primeira criação de cada site falha uma vez na etapa Regras (`INFRA_LOCAL_FAIL_STEP=regras`),
e "Tentar de novo" conclui só o que faltou: é o cenário do E2E (`pnpm local:e2e:area sites`).
Para criar sem a falha, suba com `LOCAL_INFRA_FAIL_STEP= pnpm local:up`; outra etapa, com
`LOCAL_INFRA_FAIL_STEP=dns`. O driver guarda o que "criou" na memória do processo: reiniciar
o `build-runner` zera. Para a rodada com o OpenTofu de verdade, defina os segredos de infra
no `.env.local` e suba com `LOCAL_INFRA_DRIVER=tofu LOCAL_INFRA_FAIL_STEP= pnpm local:up`.

## Geração

A aba Geração de cada site (`/sites/<site>/geracao`) dispara um artigo por tema; o
`backoffice-worker` chama o LLM e o artigo vai para a fila de revisão (ADRs 0018 e 0019 do
backoffice). O site precisa de um contexto editorial (aba Contextos) e de um autor.

- **Modo `fixture` (padrão):** os processos do backoffice no compose local sobem com
  `LLM_MODEL=fixture`, mesmo que o `.env.local` aponte para o provedor ou não defina
  `LLM_MODEL`, e o worker responde sem rede. O `db:migrate` e o `db:seed` que rodam no host
  (`pnpm local:up` e `pnpm local:seed`) seguem a mesma regra. É o modo do E2E
  (`pnpm local:e2e:area geracao`) e do CI. O tema `fixture-saida-invalida` exercita a falha.
  Para o fixture ter custo na lista, o `LLM_PRICING` do `.env.local` precisa da entrada
  `fixture`, como no `.env.example`.
- **Chave do provedor:** `LLM_API_KEY=<chave da Anthropic>` no `.env.local`, nunca em outro
  arquivo (é lida por `src/env.ts` e passada ao provedor; `ANTHROPIC_API_KEY` é ignorada). O
  preço do modelo fica no `LLM_PRICING`; modelo fora da tabela aparece sem custo.
- **Limite de gasto (RN-GEN-07):** fica no provedor, não no código. No Console da Anthropic,
  crie uma chave num workspace só da geração local e defina o limite de gasto mensal do
  workspace (Settings → Limits); ao atingir o limite, as chamadas são recusadas e a execução
  aparece como falha na lista.
- **Rodada com o LLM real:** suba a pilha com o modelo no shell, que vale para os processos
  do backoffice e tem precedência sobre o `.env.local`:

  ```sh
  LOCAL_LLM_MODEL=anthropic:claude-haiku-5-5 pnpm local:up
  ```

  Dispare os temas pela aba Geração e acompanhe custo e tokens na lista. Para conferir por
  site:

  ```sh
  infra/local/compose.sh exec postgres psql -U orakel -d orakel -c \
    "SELECT site_id, status, count(*), sum(cost_usd) FROM generation_runs GROUP BY 1, 2 ORDER BY 1, 2"
  ```

  Volte ao fixture com `pnpm local:up` sem a variável antes de rodar o E2E.

### Motor de geração

O motor (`generator`, ADR 0034) sobe com a pilha, só na rede `orakel-internal` e sem porta no
host, como na VPS. Ele também usa `fixture` por padrão, pelo mesmo `LOCAL_LLM_MODEL`. Na rodada
com o LLM real, ele lê a própria chave, `GENERATOR_LLM_API_KEY` no `.env.local`, separada da
`LLM_API_KEY` do Backoffice. O `GENERATOR_SERVICE_TOKEN` do `.env.example` é a credencial com
que o Backoffice o chama; um `.env.local` antigo sem ela faz o `compose.sh` listá-la como
faltando.

Para chamar o motor a partir do Backoffice (devolve o texto da chamada de teste):

```sh
infra/local/compose.sh exec -T backoffice-worker node src/bin/generator-test.ts
```

Para consultar as execuções registradas e o custo (uma execução, as de um conteúdo, o total de um
site num período, o custo de um artigo por etapa ou as gerações de um site num período, com datas
inclusivas em UTC; custo nulo aparece como "desconhecido"); com o motor fora do ar, o comando
avisa e sai com erro, sem mostrar valor nenhum:

```sh
infra/local/compose.sh exec -T backoffice-worker node src/bin/generator-runs.ts run <id>
infra/local/compose.sh exec -T backoffice-worker node src/bin/generator-runs.ts content <site> <conteúdo>
infra/local/compose.sh exec -T backoffice-worker node src/bin/generator-runs.ts cost <site> 2026-11-01 2026-11-30
infra/local/compose.sh exec -T backoffice-worker node src/bin/generator-runs.ts article-cost <site> <conteúdo>
infra/local/compose.sh exec -T backoffice-worker node src/bin/generator-runs.ts generations <site> 2026-11-01 2026-11-30
```

Para pedir ao motor o artigo de exemplo e acompanhar as etapas até ele chegar "em revisão" no
Backoffice (saída e falhas no `apps/backoffice/README.md`):

```sh
infra/local/compose.sh exec -T backoffice-worker node src/bin/generator-article.ts <site>
```

## Redes

`orakel-internal` (serviços da VPS, o motor e a prévia), `orakel-export` (API de exportação, a prévia e
`render`; sem internet), `orakel-publish` (`publish`, `edge-local`, S3), `orakel-docker`
(`build-runner` e `docker-socket-proxy`) e `orakel-edge` (Caddy, `edge-local`, S3 e, com a
audiência, o ClickHouse). O ClickHouse também fica na `orakel-internal`, para o
`backoffice-worker` (ADR 0018).
Detalhes no ADR 0010; o proxy do socket, nos ADRs 0011 e 0021.

## Problemas comuns

- **`Falta .env.local`**: `cp .env.example .env.local`.
- **`ERR_PNPM_NO_MATURE_MATCHING_VERSION`**: a versão pedida saiu há menos de 24 h;
  use a anterior no `catalog` ou espere.
- **Porta ocupada**: pare o serviço local que usa 5432, 8333 ou, com a audiência, 8123.
- **`exit code: 137` ou `Killed` no `local:up` ou no `local:images`**: memória do Docker abaixo do mínimo
  (veja "Pré-requisitos"); aumente e rode de novo.
- **`getaddrinfo ENOTFOUND admin.orakel.localhost` no E2E (Linux)**: o sistema não resolve
  `*.localhost`, embora o curl e o Chromium resolvam; instale o `libnss-myhostname` (veja
  "Pré-requisitos"). O `local:check` acusa em "Hostnames".
- **`local:check` falha em "Serviços"**: `infra/local/compose.sh logs <serviço>`. Um serviço
  parado só é aceito se for one-shot (`backoffice-migrate`, `generator-migrate`, `s3-init`).
- **Imagem quebrada num site local**: `pnpm local:check` confere se cada `media.<site>.localhost`
  chega ao filer (`Server: SeaweedFS`; o edge-local também responde 404) e se o bucket existe.
  Sem o bucket, ponha o site em `infra/local/seeds/sites.json` e rode `local:up`; sem as
  imagens, `pnpm local:seed` grava de novo as que faltam. Um `.env.local` antigo ainda pode ter
  `LOCAL_SITES` e `LOCAL_MEDIA_HOSTS`: não são mais lidas, apague-as.
- **Aviso de plataforma (`linux/amd64`) no `local:up` ou num build**: imagens de antes
  do build nativo; reconstrua com `pnpm local:images` (usa a arquitetura da máquina; o CI
  constrói amd64, a da VPS). Para testar amd64 no local: `PLATFORM=linux/amd64 pnpm local:images`.
