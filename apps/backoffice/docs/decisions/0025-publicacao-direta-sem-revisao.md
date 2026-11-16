# 0025 – Salvar e publicar sem revisão

- Status: aceito (exceção à revisão da 0015, com o limite e o transbordo da 0017)
- Data: 2026-11-16

## Contexto

Pelo fluxo da 0015, uma versão só chega a `publicado` depois de passar por `em_revisao` e
`aprovado`. Para aprovar, `approveVersion` exige o checklist humano (0021). Para um ajuste
pequeno, como um erro de digitação num artigo no ar, quem edita e também publica precisa
salvar, enviar para revisão, abrir a revisão, marcar o checklist e aprovar a própria versão.
Nesse caminho, a revisão vira formalidade. O pedido é ter, no editor, uma opção de salvar e
publicar direto.

## Decisão

- **"Salvar e publicar" no editor**, na criação e na edição (fora da correção na revisão), ao
  lado de "Salvar e enviar para revisão". Funciona como o envio: valida, grava e leva ao
  detalhe do conteúdo. A página só mostra o botão para quem tem `content.write` e
  `content.publish`. Hoje, isso é só o `admin`: o editor não publica e o revisor não cria
  versões fora da revisão. O gerador continua sem publicar (RN-GEN-02).
- **Domínio** (`createAndPublish` e `updateAndPublish`, em `domain/publications/direct.ts`):
  exige as duas permissões e, num savepoint, grava a versão como `createContent` ou
  `updateContent`. Depois trava o conteúdo e confere a versão mais recente: ela precisa estar
  em `rascunho`, `em_revisao` ou `aprovado`. Sem alteração, nenhuma versão nova é gravada e
  vale a mais recente, desde que ainda não esteja no ar nem agendada
  (`publication.nothing_to_publish`). A versão é validada de novo pela release do site e passa
  a `aprovado` sem linha em `reviews`, porque não houve revisão. Em seguida, é publicada por
  `publishVersion`. Qualquer recusa desfaz tudo, inclusive a versão gravada.
- **Limite diário e transbordo, como na decisão do revisor**: com o dia de São Paulo cheio, a
  versão é agendada na próxima vaga, no mesmo horário (`publishNowOrNextSlot`, em
  `domain/publications/overflow.ts`, agora compartilhado com `approveAndPublish`). Sem vaga no
  horizonte, a recusa é `publication.no_slot`.
- **Rastro**: a linha em `publications` registra quem publicou. Na tela de versões, a versão
  publicada assim aparece sem aprovação.

## Alternativas consideradas

- **Autoaprovação**, gravando uma linha em `reviews` com o checklist marcado em nome de quem
  publica: daria a impressão de uma revisão humana que não houve, o que vai contra a 0021.
- **Permissão nova** (`content.publish_direct`): por enquanto, só o `admin` tem as duas
  permissões, então a regra seria a mesma. Fica para quando houver um papel que edite e
  publique sem poder pular a revisão.
- **Recusar quando o limite diário está cheio**: obrigaria a refazer a ação no dia seguinte.
  O transbordo já é o comportamento que o revisor conhece.

## Consequências

- A revisão deixa de ser obrigatória para o `admin`. A versão publicada direto não passa pelo
  checklist, pelo parecer automático nem pela checagem de links, a menos que tenha sido
  enviada para revisão antes.
- Uma versão `em_revisao` publicada direto sai da fila, porque a fila só lê `em_revisao`.
