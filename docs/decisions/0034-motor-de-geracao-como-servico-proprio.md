# 0034 – Motor de geração como serviço próprio

- Status: aceito
- Data: 2026-12-01

## Contexto

A geração básica (ADR 0018 do backoffice) roda dentro do `backoffice-worker`: uma chamada ao LLM
por job, instruções fixas no código, só artigos. O motor definitivo (workspace#162) gera todo o
conteúdo dos sites em etapas (pesquisa, escrita, SEO, capa, avaliação), com fila, retomada e
custo por etapa, e passa a ser o único lugar da plataforma que fala com o LLM. As decisões de
arquitetura foram tomadas com o dono em 2026-12-01 (`06-motor-de-geracao.md`, seção 6, no
repositório `workspace`); esta ADR registra as que mudam contrato, segurança e custo no
`platform`.

## Decisão

- **Serviço próprio.** `apps/generator` é um processo Node (`node src/bin/serve.ts`, direto do
  `.ts`, como o `tooling/build-site`) com servidor `node:http` sem framework, numa imagem própria
  e só na rede interna, sem hostname público. O Backoffice o chama pela rede interna; nenhum
  outro serviço fala com o LLM.
- **Contrato em pacote.** O HTTP entre os dois é definido em `@orakel/generator-contract`, só
  Zod, porque um app não importa o outro. Toda resposta do motor, inclusive a de erro, segue o
  pacote; quem chama decide pelo código do erro. Mudança aditiva mantém a `CONTRACT_VERSION`.
- **Dados em schema próprio do mesmo Postgres.** Execuções, etapas e fila do motor ficam num
  schema próprio, com migrações próprias, no Postgres que já existe. O Backoffice nunca lê essas
  tabelas: pede ao motor o custo e o andamento, e essas telas dependem de o motor estar no ar.
- **Backoffice no comando.** Pautas, anexos e agenda diária moram no Backoffice, que conhece a
  fila de revisão. Ele pede ao motor "produza este artigo"; o motor executa as etapas, informa o
  andamento quando perguntado e entrega o artigo pela rota interna do Backoffice. O motor não
  conhece agenda nem fila de revisão, e não publica.
- **Entradas no pedido.** O Backoffice manda no pedido tudo o que é dele (perfil do site,
  instruções extras, pauta e anexos), e cada execução registra exatamente o que usou. Só o
  conteúdo já publicado o motor lê sozinho, pela API de exportação, somente leitura.
- **Credencial por sentido.** O Backoffice chama o motor com `Authorization: Bearer
<GENERATOR_SERVICE_TOKEN>`, comparado em tempo constante; só `GET /health` é público. O motor
  chama o Backoffice com o `GENERATOR_TOKEN`, que já existia. Um token por consumidor, como os
  demais tokens internos.

## Alternativas consideradas

- **Motor dentro do Backoffice** (jobs no `backoffice-worker`, como a geração básica): sem
  imagem nem contrato novos, mas o código do LLM, a fila de etapas e os limites de CPU e memória
  ficariam misturados com a UI, a API de exportação e o agregador.
- **Backoffice lendo as tabelas do motor:** telas de custo e andamento sem depender do motor no
  ar, mas o esquema do motor viraria contrato implícito e cada mudança nele quebraria o outro
  app.
- **Motor com agenda e fila de revisão próprias:** duas máquinas de estado para o mesmo
  conteúdo; o Backoffice já tem a fila de revisão e o teto dela.
- **Framework HTTP (Fastify, Hono):** dependência nova para poucas rotas internas.
- **Reaproveitar o `GENERATOR_TOKEN` nos dois sentidos:** um vazamento abriria os dois lados, e
  a rotação seria de um token com dois donos.

## Consequências

- Uma imagem e um serviço a mais no compose, com deploy pelo mesmo caminho do Backoffice
  (Task própria), e um valor secreto novo no `infra/vps/production.env`, gravado pelo dono.
- As telas de custo e andamento da geração ficam indisponíveis quando o motor está fora do ar.
- O motor ganha migrações próprias no mesmo Postgres, num schema que o Backoffice não toca.
- A geração básica continua no Backoffice até o motor a substituir (workspace#188).
