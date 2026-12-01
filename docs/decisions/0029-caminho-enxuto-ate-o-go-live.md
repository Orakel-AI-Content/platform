# 0029 – Caminho enxuto até o go-live

- Status: aceito (congelamento encerrado em 2026-12-01: ver Revisão)
- Data: 2026-11-17

## Contexto

As regras de processo produzem registro e teste em volume desproporcional ao estágio do projeto:
cerca de 131 ADRs entre a raiz e as unidades, e mais linhas de teste que de produção no
Backoffice. Nenhum site está em produção, e cada tela nova ainda arrastava porte do Ecme, teste
de componente e, às vezes, ambiente local novo. A prioridade passa a ser chegar à produção
(workspace#103).

## Decisão

Até o go-live, o caminho até a produção é o mais curto que mantém o contrato e a segurança:

- **ADR só quando a decisão muda contrato, segurança ou custo.** As demais decisões ficam na
  descrição do PR. Substitui a regra de criar um ADR para toda decisão de arquitetura ou mudança
  de estrutura (`CLAUDE.md`, `docs/guides/claude-code.md`).
- **Contrato sem N-1 enquanto todos os sites estiverem na mesma versão do site-builder:** a
  mudança incompatível é permitida atualizando produtor e consumidores juntos. O texto da regra
  é o de platform#899, em `.claude/rules/architecture.md` e `docs/conventions/coding.md`.
- **Tela nova exige teste de contrato do domínio** que ela usa; teste de componente só para
  comportamento não trivial; nenhuma camada de teste nova é criada.
- **Congelamento até o go-live:** polimento de UI e portes novos do Ecme ficam congelados, e tela
  nova reaproveita os componentes já portados; nenhuma funcionalidade nova entra no ambiente
  local.

## Alternativas consideradas

- Manter as regras e só acelerar: o custo por tela e por decisão continuaria o mesmo.
- Remover ADRs e testes existentes: apaga história e cobertura que já foram pagas, sem ganho
  para o que vem.

## Consequências

- ADRs e testes existentes ficam como estão; os que citam a regra antiga continuam válidos como
  registro.
- O PR passa a carregar o porquê das decisões menores: a descrição precisa dizê-lo.
- Uma tela que precise de componente ainda não portado espera o go-live ou usa o que existe.
- O congelamento é revisto depois do go-live. O N-1 volta a valer sozinho quando houver sites em
  versões diferentes do site-builder em produção (platform#899).

## Revisão (2026-12-01)

O congelamento foi encerrado para todo o projeto. O motor de geração é construído antes do
go-live (Orakel-AI-Content/workspace#182, R5), e ele precisa de telas e de ambiente local que o
congelamento barrava. Portes novos do Ecme voltam a seguir as regras de
`apps/backoffice/docs/migration/ecme.md`, e funcionalidade nova pode entrar no ambiente local.

As demais decisões continuam: ADR só quando a decisão muda contrato, segurança ou custo; contrato
sem N-1 enquanto todos os sites estiverem na mesma versão do site-builder; tela nova com teste de
contrato do domínio que ela usa. O texto acima fica como registro da decisão original.
