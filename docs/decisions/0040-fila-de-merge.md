# 0040 – Fila de merge na main, sem CI no push

- Status: substituído pelo 0041 (a fila de merge e o gatilho `merge_group` saíram; o ruleset e
  o check `CI ok` ficaram)
- Data: 2026-12-06

## Contexto

O `ci.yml` rodava duas vezes por mudança: no PR e de novo no push da `main`. De 1 a 5/12/2026, o
segundo run somou 112 execuções (37 canceladas) e 1.400 minutos faturados, 22% do total do
repositório. Ele existia para pegar dois PRs verdes que quebram juntos, mas refazia tudo: o
cache de um PR não era lido pela `main`.

A `main` não tinha proteção nenhuma ("sem proteção enquanto o time tiver uma pessoa",
`docs/conventions/git.md`): o CI verde antes do merge era convenção, não regra.

Com o cache remoto do Turbo (ADR 0038), uma tarefa que já rodou com as mesmas entradas não roda
de novo, em nenhum run.

## Decisão

- **Ruleset na `main`**: só entra por PR, com o check `CI ok` verde, pela fila de merge (squash).
  Sem aprovação obrigatória. Administrador da organização tem bypass, para o push do arquivo
  cifrado de produção e para emergência.
- **O `ci.yml` roda em `pull_request` e em `merge_group`**, e não mais em `push`. Na fila, o CI
  roda no resultado do PR integrado à ponta da `main`: é esse commit que entra.
- **`CI ok` é a única verificação exigida**: um job final que falha se algum outro falhou ou foi
  cancelado. Os demais dependem do filtro de caminho, e job pulado não pode ser exigido.
- **Parâmetros da fila**: até 5 entradas construídas em paralelo, entra com 1 PR sem esperar
  outros, 30 minutos de limite para os checks.
- **Auto-merge ligado no repositório**: sem ele, o `gh pr merge` não enfileira.

## Alternativas consideradas

- **Só tirar o CI do push**: custo zero no merge, mas dois PRs verdes que quebram juntos só
  apareceriam na entrega seguinte.
- **Exigir branch atualizada com a `main`** (verificação estrita): com dezenas de merges por
  dia, cada merge invalidaria os outros PRs abertos, que rodariam o CI de novo.
- **Manter o CI no push, lendo o cache remoto**: detecta a quebra depois que ela já está na
  `main`.

## Consequências

- **Custo**: medido em 2026-12-06, o run da fila de um PR atualizado levou 2 minutos, com 10 de
  11 tarefas do Turbo vindas do cache; o de um PR só de documentação, 18 segundos. O run de
  push que ele substitui levava de 3 a 5 minutos em quatro jobs.
- **O merge deixa de ser imediato**: `gh pr merge --squash` põe o PR na fila, e ele entra
  quando o `CI ok` da fila fica verde.
- **PR sem o `CI ok` não entra**: branch aberta antes de o job existir precisa ser atualizada
  com a `main`.
- **Job novo no `ci.yml` precisa entrar no `needs` do `ci-ok`**, senão a falha dele não barra.
- **Fila de merge em repositório privado exige o plano Enterprise** do GitHub. Sem ele, o
  ruleset perde a fila e a `main` volta a depender de outra verificação.
- **Push direto do administrador não passa pelo CI**: vale para o arquivo cifrado de produção,
  que a entrega confere no ensaio e na VPS.
