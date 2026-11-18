# Claude Code neste repositório

Consulte para entender como o contexto do Claude Code está organizado e onde
acrescentar regras, skills e agentes.

## Onde abrir

Principalmente **na raiz**, com worktrees para trabalho em paralelo (ADR 0003, M.8).
Cada sessão de branch (ex.: `/execute`) trabalha na própria worktree, porque outra sessão pode
trocar a branch do checkout principal entre dois comandos. Sempre pelo `pnpm worktree`
(`docs/guides/local-setup.md`, "Worktrees"): `new` no começo, `rm` ao terminar, e o `gc` do
`SessionStart` remove o que uma sessão interrompida deixou para trás.
A tarefa está pronta com `lint`, `typecheck`, `test`, `test:browser` e, se tocar o domínio,
`test:contract` (ADR 0017). Tela nova exige teste de contrato do domínio que ela usa; teste de
componente só para comportamento não trivial, e nenhuma camada de teste nova (ADR 0029). O E2E
do Backoffice é só de fluxos críticos (ADR 0019). O E2E local é opcional e só na camada de telas:
`pnpm local:e2e:telas <área>` roda o spec da área contra o `next dev` do worktree, numa das
vagas da máquina, com um banco só da sessão e sem build (`docs/guides/local-setup.md`,
"Sessões em paralelo"). A sessão não roda a suíte inteira: as telas rodam no PR (job
`e2e-telas`) e a pilha completa, fora dele (`e2e.yml`).
Cada unidade também terá `CLAUDE.md`, regras e `settings.json` próprios, para quando
a sessão for aberta direto nela.

## Mapa do contexto

| Camada              | Arquivo                                            | Carrega quando                           |
| ------------------- | -------------------------------------------------- | ---------------------------------------- |
| Mapa do repositório | `CLAUDE.md`                                        | Sempre                                   |
| Fronteiras          | `.claude/rules/architecture.md`                    | Sempre                                   |
| Regras por área     | `.claude/rules/{tooling,infra,ci,testing}.md`      | Ao ler arquivos das pastas nos `paths`   |
| Unidade             | `<unidade>/CLAUDE.md` e `<unidade>/.claude/rules/` | Ao trabalhar na unidade                  |
| Detalhe             | `docs/**`                                          | Sob demanda, citado no `CLAUDE.md`       |
| Garantias           | `.claude/settings.json`                            | Sempre (permissões e hook de formatação) |

## Garantias do `settings.json`

- Bloqueia leitura de `.env`, `.env.local` e `dist/`; `.env.example` continua legível.
- Bloqueia `pnpm local:reset`, `rm -rf` e `git push --force`.
- Hook `PostToolUse` formata com Prettier cada arquivo editado (`.claude/hooks/format.sh`).
- Worktrees recebem `.env.local` (`.worktreeinclude`) e reaproveitam `node_modules`.
- Hook `SessionStart` (só no `startup`) roda `pnpm worktree gc` em segundo plano: remove as
  worktrees cujo PR foi mergeado ou fechado, sem mudança pendente nem commit fora do remoto.

## Skills e agentes

As skills do workflow orakel ficam em `.agents/skills/` (instaladas pelo `skills-lock.json`)
com links em `.claude/skills/`. Novas skills vão em `.claude/skills/`; agentes em
`.claude/agents/`.

| Nome                       | Tipo           | Para quê                         |
| -------------------------- | -------------- | -------------------------------- |
| `task`, `bug`, `tech-debt` | skill (orakel) | Criar issues neste repositório   |
| `spec`                     | skill (orakel) | Elaborar a spec de uma issue     |
| `execute`                  | skill (orakel) | Implementar uma issue e abrir PR |

## Manutenção

- Claude errou a mesma coisa duas vezes → regra (`CLAUDE.md` se global, `.claude/rules/`
  com `paths` se local).
- Procedimento de vários passos → skill.
- Precisa ser garantido → hook ou permissão no `settings.json`.
- `CLAUDE.md` passou de ~100 linhas → mova conteúdo para regras ou `docs/`.
- Mudou estrutura ou arquitetura → atualize o doc. ADR só quando a decisão muda contrato,
  segurança ou custo; as demais ficam na descrição do PR (ADR 0029).
