# Testes do Backoffice

Complementa `docs/conventions/testing.md` da raiz só com o que é desta unidade.

| Tarefa          | Configuração                | Precisa                            |
| --------------- | --------------------------- | ---------------------------------- |
| `test`          | `vitest.config.ts`          | nada                               |
| `test:contract` | `vitest.contract.config.ts` | `DATABASE_URL` (Postgres limpo)    |
| `test:e2e`      | `playwright.config.ts`      | `pnpm local:up && pnpm local:seed` |

Pronto, numa tarefa: `lint`, `typecheck`, `test` e, se tocar o domínio, `test:contract`
(ADR 0017 da raiz). O E2E local é opcional.

- **Unitários** ao lado do código; o domínio é testado sem banco quando a regra é pura
  (RBAC, mapeamentos) e pela suíte de contrato quando depende de transação.
- **Integração com o ClickHouse** (`src/**/*.integration.test.ts`, dentro do `test`; #545,
  #546): o cliente SQL e a SQL da audiência contra o Analytics Engine local, num banco
  descartável criado do `infra/local/clickhouse/init.sql`. Rodam com
  `BACKOFFICE_TEST_AE_SQL_URL` (no CI, o serviço `clickhouse` do job `backoffice-test`); sem ela, são
  pulados. Na máquina: `docker run -d --rm --name ch-teste -e CLICKHOUSE_USER=orakel -e
CLICKHOUSE_PASSWORD=orakel-ci -p 127.0.0.1:58123:8123 clickhouse/clickhouse-server:25.8.33.6`
  e `BACKOFFICE_TEST_AE_SQL_URL='http://orakel:orakel-ci@127.0.0.1:58123/?database=default'`.
- **Componente** (`src/**/*.test.tsx`, ao lado do componente, dentro do `test`): happy-dom,
  declarado no arquivo (`// @vitest-environment happy-dom`). Não há camada em navegador real:
  axe/WCAG, teclado, foco e tema não têm verificação automática (ADR 0032 da raiz).
- **Projetos do `test`** (#956): `unit` (`*.test.ts`, pool `forks`) e `component`
  (`*.test.tsx`, pool `vmForks`, um contexto de VM por arquivo no mesmo processo), com no mínimo
  dois workers. O ambiente continua vindo do comentário no arquivo, não do projeto. Num `.tsx`,
  `instanceof` com objetos do Node (erros e respostas do `fetch`) falha entre contextos: teste
  essa lógica num `.ts`. Um só projeto: `pnpm vitest run --project component`.
- **Contrato** (`test/contract/`): cada arquivo migra e limpa o banco (`helpers.ts`);
  rodam um arquivo por vez. Antes de migrar, a suíte recusa um banco com sites que ela não
  marcou (tabela `contract_suite`, fora das migrations): apontada para o banco do
  `local:up`, ela apagaria o seed. Use o Postgres descartável abaixo. O snapshot de cada fixture do `content-model` tem de passar no
  `validateSnapshot` e reproduzir a fixture, menos as mudanças pendentes do header.
- **Volume no contrato** (#461): as listas grandes (`listContents`, `listMediaPage` com busca e
  página 2) são medidas com 2.000 linhas por site, numa rede de 5 sites, no banco descartável.
  As sementes ficam em `test/volume.ts` (`createVolumeSite`, `seedContents`, `seedMedia`, que
  rodam o `analyzeTables` no fim, antes de qualquer `EXPLAIN`); `profileQueries`
  (`test/contract/helpers.ts`) roda a leitura, mede o tempo e devolve as tabelas lidas por
  `Seq Scan` no `EXPLAIN (FORMAT JSON)` de cada consulta. O critério é o plano sem `Seq Scan`
  nas tabelas grandes; o teto de 300 ms só pega regressão grosseira. Com um site só, o
  `Seq Scan` é o plano certo (lê a tabela inteira) e não diria nada: por isso os vizinhos. A
  busca sem acento e o filtro das listas no cliente têm o caso de 2.000 itens no unitário de
  `useListState`.
- **E2E** (`test/e2e/`): só fluxos críticos (ADR 0019 da raiz), todos contra a pilha local e
  com `{ tag: '@stack' }`: por padrão, a imagem `backoffice:local` do compose. O projeto `stack`
  do `playwright.config.ts` é o do `e2e.yml`; o `chromium`, o do `local:e2e:area`. A sessão vem
  de `asRole(page, papel)` (`test/e2e/auth.ts`): o JWT da rota de token do access-mock, no
  header `cf-access-jwt-assertion` e no cookie `CF_Authorization`. Login pela tela do mock só no
  teste da sessão do Access. Numa sessão, o E2E é opcional e só da área tocada:
  `pnpm local:e2e:area <arquivo sem .spec.ts>` (ou `smoke`), na raiz.
- **Quando escrever E2E** (ADR 0019 da raiz): só para um fluxo crítico novo (gravação pela
  tela, permissão por papel, publicação), nunca por tela nova ou alterada. Teclado, foco, tema e axe
  não entram no E2E nem têm outra verificação automática (ADR 0032 da raiz). No teste de fluxo não vai
  asserção de aparência (classe, tamanho, posição, título da aba, ordem de colunas) nem axe. O
  tempo com volume é medido no contrato, não no navegador.
- **Sites do E2E**: quem cadastra site (`e2e-<timestamp>`) registra o ID e o remove do banco
  no `afterAll` com `removeSites` (`test/e2e/cleanup.ts`), junto com o build agendado.

## Postgres para o contrato, na máquina

```sh
docker run -d --rm --name pg-contrato -e POSTGRES_USER=orakel -e POSTGRES_PASSWORD=orakel-ci \
  -e POSTGRES_DB=orakel -p 127.0.0.1:55432:5432 postgres:18.6-alpine
DATABASE_URL=postgres://orakel:orakel-ci@127.0.0.1:55432/orakel pnpm test:contract
```
