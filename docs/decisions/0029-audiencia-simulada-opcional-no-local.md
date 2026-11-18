# 0029 – Audiência simulada opcional no ambiente local

- Status: aceito
- Data: 2026-11-17

## Contexto

O ambiente local subia sempre o ClickHouse (o Analytics Engine local, ADR 0014) e ligava a
consolidação da audiência no `backoffice-worker` (ADR 0018), mesmo quando ninguém olhava a
audiência. Com um site só, isso é peso sem uso no `pnpm local:up` (workspace#102).

Só pôr o `clickhouse` num perfil do override não bastava: o `edge-local` e o
`backoffice-worker` tinham a URL do ClickHouse fixa e `depends_on: clickhouse`, e o compose
recusa um serviço ativo que depende de um serviço de perfil desligado.

## Decisão

- O ClickHouse e o que aponta para ele (`EDGE_LOCAL_CLICKHOUSE_*` e o `depends_on` no
  `edge-local`, `AE_SQL_*` e o `depends_on` no `backoffice-worker`) saem do
  `infra/local/compose.override.yaml` e vão para `infra/local/compose.audience.yaml`, com o
  `clickhouse` no perfil `audience`.
- Uma variável liga tudo: com `LOCAL_AUDIENCE=1` (no shell, que vence, ou no `.env.local`), o
  `infra/local/compose.sh` acrescenta `--profile audience -f infra/local/compose.audience.yaml`
  a todo comando. A leitura é `audience_on`, em `infra/local/lib.sh`, a mesma do `local:check`
  e do `local:load`.
- Desligada, nada no código muda: o ae-sim continua no `edge-local` (o binding `EVENTS` dos
  sites depende dele) e grava em NDJSON no volume, e o `aggregate-audience`, sem `AE_SQL_*`,
  só avisa (`findAudienceEnv`).
- O `local:check` só confere `analytics.events` e as redes do ClickHouse com a audiência; o
  `local:load` sai com 1 sem ela, em vez de ligá-la sozinho ou passar sem conferir nada.
- No `.env.example`, `LOCAL_AUDIENCE` e as `AE_SQL_*` ficam comentadas: o worker rodado na
  máquina lê o `.env.local` e tentaria um ClickHouse que, por padrão, não existe.

## Alternativas consideradas

- **Perfil e variáveis passados à mão** (`--profile audience` e as URLs no `.env.local`):
  descartada no refinamento; são três lugares para lembrar, e o `local:check` não saberia o que
  conferir.
- **Só `profiles:` no override atual**: quebra pelo `depends_on` e pelas URLs fixas.
- **Remover a audiência simulada**: fora de escopo; ela continua o único jeito de exercitar a
  consolidação de ponta a ponta antes da produção.

## Consequências

- `pnpm local:up` sobe um serviço a menos e não abre a porta 8123.
- Ao desligar a audiência, o `--remove-orphans` do `local:up` remove o container do ClickHouse;
  o volume `clickhouse-data` fica até o `local:reset`.
- O job `quality` do CI segue com o ClickHouse como service, sem passar pelo compose.
- Atualiza as ADRs 0014 e 0018 (o ClickHouse local só existe com a audiência ligada) e a 0015
  (o `local:check` pula o ClickHouse sem ela).
