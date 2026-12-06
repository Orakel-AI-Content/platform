# 0038 – Cache remoto do Turbo na Vercel

- Status: aceito
- Data: 2026-12-06

## Contexto

O CI guardava o cache do Turbo com `actions/cache`: a pasta `.turbo/cache` inteira, por job, com
uma chave nova a cada commit (`turbo-<os>-<job>-<sha>`). Medido de 1 a 5/12/2026:

- O cache do job `e2e-telas` chegou a 2,7 GB por cópia. O repositório tem 10 GB de cache no
  Actions: quatro cópias enchem tudo e o GitHub expulsa o resto. Em 6/12 havia 17 caches vivos,
  o mais antigo com 10 minutos, e nenhum cache de camada Docker.
- Cache criado num PR só é lido por aquele PR; a `main` e os outros PRs não o enxergam. O
  trabalho que passou no PR era refeito no push da `main`.
- O job `contract` não tinha cache nenhum.

A regra em vigor era "CI sem segredos: só `GITHUB_TOKEN`" (ADR 0008, `.claude/rules/ci.md`), e o
`project-spec.yaml` registrava o cache remoto como descartado por exigir token.

## Decisão

- **Cache remoto do Turbo na Vercel** (Remote Cache), no lugar do `actions/cache` de
  `.turbo/cache`. Cada tarefa é guardada uma vez, pelo hash das entradas, e todo run lê o mesmo
  cache, de PR ou da `main`.
- **Configuração no `ci.yml`**: `TURBO_TEAM` (variável do repositório), `TURBO_TOKEN` e
  `TURBO_REMOTE_CACHE_SIGNATURE_KEY` (secrets do repositório).
- **Artefatos assinados**: `remoteCache.signature` no `turbo.json`. O Turbo assina cada artefato
  com HMAC-SHA256 e trata como cache miss o que não confere com a chave. Sem a chave e sem
  cache remoto configurado (máquina de desenvolvimento), nada muda: o cache local não é assinado.
- **Time da Vercel só para o cache**: o token de acesso da Vercel vale para o time inteiro, não
  só para o cache. O time usado aqui não tem projeto, domínio nem deploy.
- **Sem token, o CI roda sem cache remoto** (PR de fork, secret ausente): mais lento, não
  quebrado.

### Regra revista

"CI sem segredos" passa a ser "CI sem segredos de produção": além do `GITHUB_TOKEN`, o CI tem o
token e a chave de assinatura do cache remoto. A exceção do `deploy.yml` (ADR 0030) não muda.

## Alternativas consideradas

- **Manter o `actions/cache` com poda da pasta**: resolve o tamanho, não o isolamento entre PR
  e `main`.
- **Worker com R2 na Cloudflare**: fica na conta que o projeto já usa, mas é um serviço a mais
  para escrever, publicar e manter.
- **Token da Vercel por OIDC** (`vercel/setup-turborepo-remote-cache-action`): o token dura um
  run e só acessa o cache, sem secret de longa duração. Fica como evolução: exige configurar a
  confiança entre o GitHub e a Vercel e um passo a mais em cada job, e não foi testado aqui.

## Consequências

- **Vazamento do token**: dá acesso de API ao time da Vercel do cache, que não tem mais nada.
  Sem a chave de assinatura, quem tem o token não consegue gravar um artefato que o CI aceite.
  Trocar é gerar outro token e outra chave e atualizar os secrets.
- **PR do próprio repositório lê e grava no cache**, com os mesmos secrets da `main`. Com mais
  gente no time, o cache passa a ser só leitura fora da `main`.
- **Teste com serviço fica em cache**: `test:contract` não roda de novo se o código e as
  dependências não mudaram. Variável de ambiente que muda o resultado de uma tarefa precisa
  estar em `env` no `turbo.json`.
- **Limites da Vercel** (conferidos em 2026-12-06): gratuito em todos os planos, 100 GB de
  upload por mês no Hobby, artefatos expiram em 7 dias. A documentação lida não diz se o plano
  Hobby aceita uso comercial só do cache; a conferir nos termos de serviço.
- **Dependência externa**: Vercel fora do ar ou cota estourada deixa o CI mais lento, não
  quebrado.
