# Deploy do Backoffice no dia a dia

Consulte para publicar uma versão, mudar um valor de produção, entender um deploy que falhou ou
voltar a uma versão anterior. A instalação da VPS e do deploy automático (chave de deploy,
bootstrap, secrets e chaves age) é feita uma vez e está no [`vps-setup.md`](vps-setup.md),
seções 9 e 13. As decisões estão nos ADRs 0030 (deploy por push) e 0031 (valores cifrados).

Nos comandos, `<platform>` é a pasta do checkout deste repositório e `<sha>` é o SHA completo de
um commit (40 caracteres).

## Como funciona

1. Um merge na `main` que altera o Backoffice ou `infra/vps/**` dispara o workflow `Images`, que
   publica as imagens com a tag do commit.
2. Quando o `Images` termina com sucesso, o workflow `Deploy` roda sozinho:
   - o job `Ensaiar o perfil production` sobe o compose do commit no runner, com valores falsos;
   - o job `Implantar na VPS` entra por SSH com a chave de deploy e envia só o SHA.
3. Na VPS, o `orakel-deploy` baixa a imagem do SHA e extrai dela o `compose.yaml`, o
   `deploy.sh` e o `production.env` cifrado. O `deploy.sh` decifra os valores, confere o
   ambiente, troca a versão, confere a saúde e, se algo falhar depois da troca, volta sozinho à
   versão anterior.

Merge só de documentação não gera imagem, então não gera deploy nem aviso.

## Publicar uma versão

Faça o merge do PR na `main`. Não há mais nenhum passo. O aviso do GitHub chega quando o run do
`Deploy` termina (`vps-setup.md`, 13.5).

Para acompanhar pelo terminal:

```sh
gh run list --repo Orakel-AI-Content/platform --workflow deploy.yml --limit 3 \
  --json headSha,status,conclusion,url
gh run watch <id-do-run> --repo Orakel-AI-Content/platform
```

O `Deploy` começa cerca de 4 minutos depois do merge, quando o `Images` termina. Sem build de
site em andamento, a versão está no ar em até 15 minutos.

## Ler o resultado

O resumo do run (bloco **Deploy do Backoffice**, na página do run) traz a versão e um destes
resultados:

| Resultado                           | Run      | Produção                                | O que fazer                     |
| ----------------------------------- | -------- | --------------------------------------- | ------------------------------- |
| `no ar`                             | verde    | Versão nova no ar                       | Nada                            |
| `barrada no ensaio ...`             | vermelho | Versão anterior no ar, nada foi trocado | [Barrada](#versão-barrada)      |
| `barrada: nada foi trocado na VPS`  | vermelho | Versão anterior no ar, nada foi trocado | [Barrada](#versão-barrada)      |
| `revertida: ... a anterior voltou`  | vermelho | Versão anterior de volta, sem ação sua  | [Revertida](#versão-revertida)  |
| `falhou (...)`, `não executado ...` | vermelho | Depende da mensagem                     | [Outras falhas](#outras-falhas) |

O log completo do run que falhou:

```sh
gh run view <id-do-run> --repo Orakel-AI-Content/platform --log-failed
```

Para saber qual versão está no ar:

```sh
ssh orakel-vps "grep '^BACKOFFICE_TAG=' /opt/orakel/.env && docker compose -f /opt/orakel/compose.yaml --profile production ps -a"
```

## Mudar um valor de produção

Acrescentar, alterar ou remover uma variável ou um segredo não usa SSH. É um commit do arquivo
cifrado na `main`, que vira um deploy comum. A chave age do dono precisa estar em
`SOPS_AGE_KEY_FILE` (`vps-setup.md`, 9.2).

```sh
cd <platform>
git switch main && git pull --ff-only origin main
EDITOR=nano sops infra/vps/production.env    # edite, salve e feche
git diff --stat infra/vps/production.env
git commit -m 'chore(infra): <o que mudou, sem o valor>' infra/vps/production.env
git push origin main
```

- O diff mostra quais variáveis mudaram, nunca os valores. Na mensagem do commit, cite só o nome.
- Nunca edite o `/opt/orakel/.env` da VPS: o próximo deploy o refaz a partir do arquivo cifrado.
- Um valor que deixa o Backoffice doente é desfeito pela volta automática. Corrija com outro
  commit do arquivo.

Para listar as variáveis sem mostrar os valores:

```sh
sops decrypt infra/vps/production.env | cut -d= -f1
```

## Versão barrada

A versão não chegou a subir. O `.env`, o `compose.yaml` e os serviços da VPS seguem como
estavam. O motivo está no resumo do run.

| Onde barrou                              | Causa                                                  | Como resolver                                                      |
| ---------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------ |
| No ensaio (`rehearse:`)                  | O `infra/vps/compose.yaml` do commit não sobe          | Corrija o compose e faça um novo merge                             |
| Na VPS, variável ausente ou inválida     | A versão pede algo que o arquivo cifrado não tem       | Acrescente ou corrija no arquivo cifrado e faça push               |
| Na VPS, `production.env ausente`         | O commit é anterior ao arquivo cifrado                 | Implante um commit mais novo                                       |
| Na VPS, `age.key ausente` ou não decifra | Chave da VPS fora do lugar ou arquivo sem a chave dela | Corrija a chave (`vps-setup.md`, 9.3 e 9.4) e use o Re-run ou push |

O log lista o nome de cada variável com problema, nunca o valor. O push do arquivo cifrado gera
uma versão nova, que leva o código barrado com o valor novo: não é preciso novo merge de código.

## Versão revertida

A versão subiu, não ficou saudável dentro do prazo, e a anterior voltou sozinha em até 5
minutos. A volta devolve o `.env` anterior inteiro e sobe os serviços com o compose anterior. Os
dados ficam, porque as migrações são só aditivas. O começo do motivo diz o que falhou:

| Motivo começa com | O que falhou                                                             |
| ----------------- | ------------------------------------------------------------------------ |
| `up:`             | Os serviços não ficaram prontos no prazo                                 |
| `sonda:`          | O `backoffice-worker` não processou a tarefa de teste                    |
| `reinício:`       | Um container reiniciou, saiu ou deixou de estar `healthy` na janela 60 s |

A saída da versão que falhou está no log do run. O `docker compose logs` da VPS já mostra a
anterior. Para resolver:

- defeito no código ou no compose: corrija e faça um novo merge;
- valor que passa na conferência mas não funciona (credencial recusada, por exemplo): corrija no
  arquivo cifrado e faça push.

## Tentar de novo

O `Deploy` nunca repete sozinho. Uma versão barrada ou revertida só volta a ser tentada com um
novo merge ou com o push do arquivo cifrado.

O **Re-run** implanta de novo o mesmo SHA, com o arquivo cifrado daquele commit. Use só quando a
causa estava fora do commit (login do GHCR vencido, chave age ausente, falha de rede) e só no
run da versão mais recente:

```sh
gh run rerun <id-do-run> --repo Orakel-AI-Content/platform --failed
```

## Voltar a uma versão anterior

A volta automática cobre a versão que acabou de subir doente. Para desfazer uma versão que
subiu saudável e só depois se mostrou errada, há dois caminhos.

**Reverter o commit (caminho normal).** A versão corrigida passa pelo ensaio, pela conferência
e pela volta automática, como qualquer outra:

```sh
cd <platform>
git switch main && git pull --ff-only origin main
git switch -c revert-<assunto>
git revert <sha-do-commit-ruim>
git push -u origin revert-<assunto>
gh pr create --fill
```

Depois do merge do PR, o deploy é o de sempre.

**Implantar um SHA antigo direto (emergência).** Quando não dá para esperar o PR, rode o
bootstrap na VPS com o SHA da versão desejada. É o mesmo caminho do deploy, com as mesmas
conferências:

```sh
gh run list --repo Orakel-AI-Content/platform --workflow deploy.yml --status success \
  --limit 5 --json headSha,createdAt
ssh orakel-vps 'SSH_ORIGINAL_COMMAND=<sha> /usr/local/bin/orakel-deploy'
```

Limites deste caminho:

- o SHA precisa ter imagem publicada e ser de um commit que já tem o
  `infra/vps/production.env`. Um mais antigo é barrado com `production.env ausente`;
- os valores voltam junto: a versão antiga sobe com o arquivo cifrado do próprio commit;
- o banco não volta. O código antigo roda com o schema atual, o que as migrações só aditivas
  garantem;
- a `main` continua com o commit ruim. O próximo merge o implanta de novo, então reverta o
  commit em seguida.

## Outras falhas

| Mensagem                                 | O que houve                                                | O que fazer                                         |
| ---------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------- |
| Falha no `ssh`, sem linha `deploy:`      | Secret errado, porta 22 fechada ou `known_hosts` diferente | `vps-setup.md`, 2.9 e 13.4                          |
| `não consegui baixar ...`                | Login do GHCR vencido ou imagem inexistente                | Refaça o login (`vps-setup.md`, 7.2) e use o Re-run |
| `... a volta a <sha> também falhou ...`  | A versão nova e a anterior não subiram                     | Recuperação manual (`vps-setup.md`, fim da 13.7)    |
| `... não há versão anterior para voltar` | Não havia versão anterior registrada                       | Recuperação manual (`vps-setup.md`, fim da 13.7)    |

A recuperação manual é o único caso em que a produção pode ficar fora do ar à espera de ação.

## Pausar o deploy automático

Para segurar a produção numa versão enquanto os merges continuam:

```sh
gh workflow disable deploy.yml --repo Orakel-AI-Content/platform
gh workflow enable deploy.yml --repo Orakel-AI-Content/platform
```

Com o workflow desligado, as imagens seguem sendo publicadas. Ao religar, nada é implantado
sozinho: a próxima versão entra no merge seguinte, ou com o bootstrap na VPS e o SHA da `main`.

## Manutenção

| Quando                                    | O que fazer                                                             |
| ----------------------------------------- | ----------------------------------------------------------------------- |
| O `infra/vps/deploy/bootstrap.sh` mudou   | Reinstale o bootstrap na VPS (`vps-setup.md`, 13.2)                     |
| Rotação ou suspeita de vazamento da chave | Gere um par novo e troque o `authorized_keys` e o secret (13.1 a 13.4)  |
| A VPS foi reinstalada                     | Refaça o `known_hosts` (13.4) e restaure a chave age da VPS (9.3)       |
| Disco enchendo                            | Apague pastas antigas de `/opt/orakel/releases/` e use o Docker Cleanup |
