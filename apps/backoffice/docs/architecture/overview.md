# Visão geral do Backoffice

Consulte antes de mudar um fluxo, uma rota da API ou os processos. Sistema e contratos entre
unidades: `docs/architecture/overview.md` da raiz.

## Papel

Ferramenta administrativa (não é CMS): fonte única do conteúdo e da configuração dos sites,
revisão humana, publicação, registro de sites e releases. Dona do Postgres e da API de
exportação. Os sites nunca chamam o Backoffice.

```mermaid
flowchart LR
  P([Pessoa]) -->|Access: JWT| WEB[backoffice-web<br/>UI · API de exportação]
  WEB --> D[src/domain]
  W[backoffice-worker<br/>jobs · agregador · heartbeat] --> D
  BR[build-runner<br/>tasks build e rollback] --> D
  D --> PG[(Postgres<br/>dados e filas)]
  RD[render do site-builder] -->|Bearer do build · rede interna| WEB
```

## Processos (uma imagem)

| Processo             | Comando                                           | Faz                                                                                                                                                      |
| -------------------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `backoffice-web`     | `node .next/standalone/apps/backoffice/server.js` | UI e route handlers (API de exportação, saúde)                                                                                                           |
| `backoffice-worker`  | `node src/bin/worker.ts`                          | Jobs gerais (imagens, publicação agendada, geração de artigos pela rota interna do gerador, ADR 0019) e, pelo cron, agregador e rodada diária da geração |
| `build-runner`       | `node src/bin/build-runner.ts`                    | Tasks `build` e `rollback` (fila `build:<site>`), concorrência 2 (ADR 0008)                                                                              |
| `backoffice-migrate` | `node src/bin/migrate.ts`                         | Migrações do Drizzle e do Graphile Worker; sai ao terminar                                                                                               |

## Fluxo gerado: Sites → exportação

1. `db:seed` importa as fixtures do `content-model` pelo domínio (`importSnapshot`), com
   `recordPendingChange` em cada gravação.
2. `GET /api/export/v1/sites/{site}/snapshot` (só rede interna, token do build) abre uma
   transação `REPEATABLE READ` só de leitura e devolve NDJSON: `header` com as mudanças
   pendentes visíveis, entidades, `end` com as contagens.
   `…/preview-snapshot` (token da visualização) devolve o mesmo formato com a versão mais
   recente de cada conteúdo, rascunhos inclusive (ADR 0009).
3. A tela `/sites` lista o registro de instâncias para quem tem `site.read`, com o último
   build e, para `operations.run`, a ação "Publicar agora".

## Fluxo de build (L3, ADR 0008)

```mermaid
flowchart LR
  G[gravação no domínio] -->|recordPendingChange + scheduleBuild| J[(job build:site<br/>janela)]
  J --> BR[build-runner]
  BR -->|docker-socket-proxy| R[render · rede export]
  R -->|result.json| BR
  BR -->|docker-socket-proxy| PB[publish · rede publish]
  PB -->|publish.json| BR
  BR -->|builds + baixa das mudanças| PG[(Postgres)]
```

Transitória → o Graphile Worker repete (até 5); permanente → site pausado com o motivo.

## Rodada diária da geração (workspace#170)

A task `daily-generation` roda pelo cron do `backoffice-worker` no horário de
`GENERATION_ROUND_CRON` (padrão 6h de São Paulo) e delega a `runDailyRound`
(`src/domain/briefs/daily-round.ts`). Para cada site, com o ritmo lido na hora: geração
pausada, fila de revisão no teto ou fila de pautas vazia não disparam; senão as primeiras
pautas que aguardam vão ao motor por `dispatchBrief`, até a quantidade diária. O desfecho fica
em `generation_rounds`, uma linha por site e dia de São Paulo, reivindicada antes do disparo:
a segunda rodada do mesmo dia pula o site. A falha de um site não para os outros.

## Correção pelo motor na devolução (workspace#172)

Devolver com "Pedir correção automática" grava, na transação da devolução, o pedido em
`correction_requests` (um por devolução) e o job `request-correction`, numa tentativa só. O job
(`requestCorrection`, `src/domain/reviews/correction-requests.ts`) pede ao motor a produção no
pipeline `correction`, com a versão devolvida, o comentário, o perfil, a instrução extra e os
tipos de bloco, e grava o id da produção. Motor fora do ar ou não configurado fica no pedido, e
o artigo continua devolvido. A versão corrigida chega pela rota interna de versões, e a fila a
reconhece como a N+1 do `generator` sobre o pedido. A rotina antiga `correct-article` (ADR 0023)
não é mais enfileirada e sai na workspace#188.

## Regras

- Regra de negócio só em `src/domain`; rotas, telas e jobs delegam.
- Toda gravação exportada registra a mudança pendente na mesma transação.
- Validação pelo `content-model`, contra os recursos da release do site.
- Identidade pelo Access em cada requisição; papéis no domínio.

## Backlog e pendências

`docs/decisions/0002-escopo-e-backlog.md` e `open_questions` em `docs/project-spec.yaml`.
