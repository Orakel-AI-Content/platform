# 0039 – Entrega por disparo manual: imagens, E2E e deploy fora do merge

- Status: aceito
- Data: 2026-12-06

## Contexto

Cada merge na `main` disparava quatro workflows além do CI do PR: o CI de novo, o E2E completo
(`e2e.yml`), a publicação das imagens (`images.yml`) e o deploy na VPS (`deploy.yml`, ADR 0030).
Medido de 1 a 5/12/2026, com 110 PRs mergeados:

| Workflow por merge | Runs | Minutos faturados |
| ------------------ | ---- | ----------------- |
| E2E completo       | 77   | 1.064             |
| Images             | 105  | 690               |
| Deploy             | 105  | 460               |

O repositório esgotou a franquia de Actions em menos de quatro dias. Além do custo:

- o deploy disparava pelo `Images` e não esperava o CI da `main` nem o E2E: uma versão podia ir
  para produção com o E2E dela ainda rodando, ou vermelho;
- o E2E e o `Images` construíam as mesmas imagens em runs separados, e a imagem testada não era
  a publicada;
- 22 deploys por dia, cada um com troca de versão e migrações, para um time de uma pessoa.

A Story workspace#131 pedia que todo merge chegasse sozinho à VPS, e o ADR 0030 atendeu com o
gatilho por push. O ADR 0017 punha o E2E completo em todo push na `main` e toda noite.

## Decisão

- **Nenhum merge publica imagem, roda E2E completo nem implanta.** A `main` acumula, e o dono
  dispara a entrega: `gh workflow run deploy.yml`. Não há agenda.
- **Uma entrega, um run** (`deploy.yml`): ensaia o perfil production, constrói as imagens uma
  vez, roda o E2E completo nelas, publica no GHCR as imagens que o E2E usou (`docker push` do
  que está carregado, sem novo build) e só então implanta. Ensaio ou E2E vermelho barram antes
  de qualquer publicação.
- **Reimplantação por SHA** (`-f sha=<sha>`): pula o build e o E2E e implanta uma versão que
  uma entrega anterior já testou e publicou. É o rollback rápido.
- **`images.yml` sai.** O `e2e.yml` fica para o disparo manual e para o PR com o label
  `e2e:completo`; os passos da pilha passam a uma action composta, usada pelos dois workflows.
- **Trava do release do site-builder** (`release.yml`): lê o E2E mais recente da `main`, de um
  disparo do `e2e.yml` ou do job "Verificar e publicar" de uma entrega.
- **Cache de camadas no Actions** (`type=gha`), com um escopo por imagem, comum ao `e2e.yml` e
  ao `deploy.yml`.

Do ADR 0030 continuam valendo a chave de deploy restrita, os secrets só no Environment
`production`, o compose e os scripts dentro da imagem e o resumo do run como aviso. Muda só o
gatilho. Do ADR 0017 sai o E2E em push e o noturno; a camada de telas já tinha sido removida.

## Alternativas consideradas

- **Agenda diária, além do disparo manual**: a produção nunca ficaria mais de um dia atrás, e a
  `main` seria conferida todo dia. Descartada pelo dono: nada roda sem ele decidir.
- **Manter o deploy por merge, só mais barato** (cache, runner menor): corta minutos, não o
  deploy sem teste nem as 22 trocas de versão por dia.
- **Aprovação no Environment `production`** (o run fica esperando um revisor): mesma decisão
  manual, mas ainda constrói e testa a cada merge.
- **Cache de camadas no registro** (`type=registry` no GHCR): fora do limite de 10 GB do cache
  do Actions, mas cria um pacote a mais, e o armazenamento de pacote privado tem cota própria.
  Fica para quando o cache do Actions voltar a expulsar camadas.

## Consequências

- **Custo**: imagens, E2E e deploy passam de cerca de 2.200 minutos a cada cinco dias para
  uma estimativa de 20 minutos por entrega.
- **Lote maior por deploy**: uma entrega leva tudo o que entrou na `main` desde a anterior. O
  resumo do run lista os commits; achar o que quebrou num lote grande dá mais trabalho.
- **Defeito de integração aparece na entrega**, não no merge, e sem aviso automático. Em troca,
  o que está quebrado não chega à produção.
- **Push do arquivo cifrado não implanta mais**: mudar um valor de produção passa a ser push
  mais entrega (`docs/guides/deploy.md`).
- **O requisito R1 da Story workspace#131 deixa de valer** ("todo merge chega sozinho à VPS").
  Continua valendo o R2: aplicação e configuração do mesmo commit.
- **O job de deploy segue no runner padrão**: o de 1 núcleo tem limite de 15 minutos, e a troca
  pode esperar um build de site por até 30.
