# 0041 – CI só no PR, com merge direto

- Status: aceito (substitui o 0040)
- Data: 2026-12-07

## Contexto

O ADR 0040 ligou a fila de merge na `main` para tirar o CI repetido do push sem perder a
conferência do resultado integrado. Funcionou (2 minutos por PR de código, 18 segundos por PR de
documentação), mas o dono não quis o merge indireto: o `gh pr merge` deixava de mesclar na hora,
e a fila só existe em repositório privado no plano Enterprise.

O pedido foi um desenho clássico: CI no PR, merge direto.

## Decisão

- **O `ci.yml` roda só em `pull_request`.** Nada roda na `main`, nem por push nem por fila.
- **Ruleset na `main`** ("main: PR e CI ok"): só entra por PR, com o check `CI ok` verde, por
  squash. Sem aprovação obrigatória e sem exigir branch atualizada. Apagar a branch e forçar
  push são recusados.
- **Ninguém tem bypass**, nem o administrador da organização: a opção "Merge without waiting for
  requirements to be met" não aparece, e o arquivo cifrado de produção entra por PR, como
  qualquer mudança.
- **`CI ok` continua a única verificação exigida**: o job final que falha se algum outro falhou
  ou foi cancelado.
- **Auto-merge desligado no repositório**, como era antes da fila.

## Alternativas consideradas

- **Fila de merge** (ADR 0040): descartada pelo dono.
- **CI também no push da `main`**: com o cache remoto custaria cerca de 2 minutos por merge, mas
  volta a rodar o CI duas vezes por mudança e só detecta a quebra depois que ela entrou.
- **Exigir branch atualizada com a `main`**: garante o resultado integrado sem fila, mas cada
  merge obriga os outros PRs abertos a atualizar e rodar o CI de novo.

## Consequências

- **O merge volta a ser imediato**, desde que o `CI ok` esteja verde. Com o CI rodando ou
  vermelho, o `gh pr merge` é recusado.
- **Dois PRs verdes que quebram juntos entram na `main`.** A entrega (ADR 0039) barra antes de
  publicar no que ela cobre: lint, tipos e testes no build das imagens do Backoffice e do motor,
  e os fluxos `@stack` do E2E.
- **Sem conferência integrada** do que só o `ci.yml` roda: contrato da API de exportação, sites
  de exemplo, fumaça do site-builder e testes de `infra/`. Uma quebra de integração nesses
  pontos aparece no CI do PR seguinte que tocar a área.
- **Custo**: um run de CI por push no PR, e mais nada por merge.
- **Job novo no `ci.yml` precisa entrar no `needs` do `ci-ok`**, senão a falha dele não barra.
- **Não há atalho de emergência pela `main`**: com o CI quebrado por causa externa, a saída é
  editar o ruleset, o que só o administrador faz. O rollback não passa pela `main`: é a
  reimplantação por SHA (ADR 0039).
- **Mudar um valor de produção custa um PR**: o CI de um PR só do arquivo cifrado leva cerca
  de um minuto.
- **Não depende do plano do GitHub**: ruleset com check exigido existe em repositório público
  e nos planos pagos para privado.
