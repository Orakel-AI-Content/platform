# Deploy do Backoffice: operação

Consulte para publicar uma versão, mudar ou criar uma variável de ambiente de produção, entender
um deploy que falhou e voltar a uma versão anterior. A instalação da VPS e do deploy
é feita uma vez e está no [`vps-setup.md`](vps-setup.md). As decisões estão nos ADRs 0030
(deploy por SSH com chave restrita), 0031 (valores cifrados) e 0039 (entrega só por disparo
manual).

Nos comandos, `<platform>` é a pasta do checkout deste repositório e `<sha>` é o SHA completo de
um commit (40 caracteres). Todos rodam **na sua máquina**, salvo quando o texto diz **na VPS**.

## Quem faz o quê

O Claude Code faz tudo o que não exige um segredo, um painel ou a VPS. O resto é do dono.

| Tarefa                                                            | Quem        |
| ----------------------------------------------------------------- | ----------- |
| Abrir PR, corrigir código, compose e documentação                 | Claude Code |
| Acompanhar um run e ler o log de um deploy que falhou             | Claude Code |
| Dizer por que uma versão foi barrada ou revertida                 | Claude Code |
| Criar uma variável nova no código (`env.ts`, compose, exemplos)   | Claude Code |
| Listar os nomes das variáveis do arquivo cifrado e achar a vazia  | Claude Code |
| Abrir o PR que reverte um commit                                  | Claude Code |
| Disparo, Re-run e pausa da entrega, quando o dono pedir           | Claude Code |
| **Merge na `main`** e **decidir quando entregar**                 | **Dono**    |
| **Escrever ou trocar um valor** no `infra/vps/production.env`     | **Dono**    |
| **Criar ou rotacionar** token, chave ou senha em qualquer painel  | **Dono**    |
| **Qualquer comando na VPS** (SSH, `sudo`, rollback de emergência) | **Dono**    |
| **Secrets do GitHub** e chaves privadas (deploy, age, SSH)        | **Dono**    |

Regras para as duas partes:

- **Nenhum valor secreto passa por chat, issue, PR ou commit.** Um valor que apareceu num desses
  lugares é tratado como vazado: o dono o troca no painel de origem.
- **O Claude Code não decifra o arquivo cifrado** nem lê o `.env` da VPS. Ele trabalha com os
  nomes das variáveis, que ficam em claro.
- **Quando um passo é do dono, o Claude Code para e entrega** o que fazer, onde, o comando
  pronto e como conferir o resultado. Ele não segue adiante supondo que o passo foi feito.

## Como funciona

Nenhum merge publica imagem nem implanta sozinho. A `main` acumula as mudanças, e a produção só
muda quando o dono dispara a entrega (workflow `Deploy`, ADR 0039):

1. O job `Ensaiar o perfil production` sobe o compose do commit no runner, com valores falsos, e
   lista no resumo os commits desde a última entrega.
2. O job `Verificar e publicar` constrói as imagens uma vez, sobe a pilha local com elas, roda o
   E2E completo e, com ele verde, publica no GHCR exatamente as imagens testadas, com a tag do
   commit.
3. O job `Implantar na VPS` entra por SSH com a chave de deploy e envia só o SHA.
4. Na VPS, o `orakel-deploy` baixa a imagem do SHA e extrai dela o `compose.yaml`, o
   `deploy.sh` e o `production.env` cifrado. O `deploy.sh`:
   - decifra os valores e confere o ambiente de cada serviço, antes de trocar qualquer coisa;
   - com o `build-runner` instalado, baixa também a imagem `infra-runner` do mesmo SHA, que roda
     o plano e o apply do botão "Criar infraestrutura" e que o `build-runner` não baixa sozinho
     (o pacote no GHCR é privado);
   - com o motor de geração (`generator`) instalado, confere também o ambiente dele, com a
     imagem `generator` do mesmo SHA. O deploy não cria o motor: até a primeira subida à mão
     (`vps-setup.md`, seção 16), ele fica de fora da conferência, da troca e da volta;
   - troca a versão e roda as migrações;
   - confere a saúde (sonda do processamento em segundo plano e 60 s de observação);
   - volta sozinho à versão anterior se algo falhar depois da troca.

A entrega sempre leva a ponta da `main`, com tudo o que entrou desde a anterior. E2E vermelho ou
ensaio que falha barram antes de qualquer imagem ser publicada.

## Publicar uma versão

1. Faça o merge dos PRs na `main`, quantos quiser.
2. Quando quiser levar a `main` para produção, dispare a entrega:

   ```sh
   gh workflow run deploy.yml --repo Orakel-AI-Content/platform
   ```

3. O aviso do GitHub chega quando o run do `Deploy` termina.

Sem build de site em andamento, a versão está no ar em cerca de 20 minutos depois do disparo.
Para acompanhar pelo terminal:

```sh
gh run list --repo Orakel-AI-Content/platform --workflow deploy.yml --limit 3
gh run watch <id-do-run> --repo Orakel-AI-Content/platform
```

### Atalhos na máquina do dono

O dono tem dois comandos instalados na própria máquina, que disparam o mesmo workflow `Deploy`
pelo `gh`. Eles ficam fora deste repositório, em `~/.local/bin/deploy` (o `rollback` é um link
para o mesmo script), e não mudam nada do que este guia descreve: quem não os tem usa os
comandos `gh` de cada seção.

| Comando                   | Equivale a                                                        |
| ------------------------- | ----------------------------------------------------------------- |
| `deploy platform`         | `gh workflow run deploy.yml`: entrega a ponta da `main`           |
| `rollback platform <sha>` | `gh workflow run deploy.yml -f sha=<sha>` ([Rollback](#rollback)) |
| `rollback platform`       | Lista as últimas entregas verdes, sem disparar nada               |
| `deploy --list`           | Mostra os nomes configurados                                      |

- Os dois mostram o que vai para produção e pedem confirmação antes de disparar. O `deploy`
  lista os commits desde a última entrega verde.
- `-y` pula a confirmação, `-w` acompanha o run até o fim e `-h` mostra a ajuda.
- O `rollback` aceita o SHA curto e o expande para os 40 caracteres que o workflow exige.
- O nome `platform` aponta para este repositório em `~/.config/deploy/repos.conf`, uma linha por
  nome: `nome = dono/repositório [workflow] [branch]`, com `deploy.yml` e `main` como padrões.

## Ler o resultado

O resumo do run (bloco **Deploy do Backoffice**, na página do run) traz a versão implantada e
um destes resultados:

| Resultado                           | Run      | Produção                                | O que fazer                           |
| ----------------------------------- | -------- | --------------------------------------- | ------------------------------------- |
| `no ar`                             | verde    | Versão nova no ar                       | Nada                                  |
| `barrada no ensaio ...`             | vermelho | Versão anterior no ar, nada foi trocado | [Versão barrada](#versão-barrada)     |
| `barrada: nada foi trocado na VPS`  | vermelho | Versão anterior no ar, nada foi trocado | [Versão barrada](#versão-barrada)     |
| `revertida: ... a anterior voltou`  | vermelho | Versão anterior de volta, sem ação sua  | [Versão revertida](#versão-revertida) |
| `falhou (...)`, `não executado ...` | vermelho | Depende da mensagem                     | [Outras falhas](#outras-falhas)       |

A versão implantada é a do resumo e a das linhas `deploy:` do log. O `headSha` que o
`gh run list` mostra é o topo da `main` quando o run começou, e pode ser um commit mais novo.

O log do run que falhou:

```sh
gh run view <id-do-run> --repo Orakel-AI-Content/platform --log-failed
```

A versão que está no ar e o estado dos serviços:

```sh
ssh orakel-vps "grep '^BACKOFFICE_TAG=' /opt/orakel/.env"
ssh orakel-vps 'cd /opt/orakel && docker compose --profile production ps -a'
```

## Variáveis de ambiente

Os valores de produção moram só no `infra/vps/production.env`, cifrado. O `/opt/orakel/.env` da
VPS é gerado a cada deploy e nunca é editado.

Três regras valem para toda edição do arquivo:

- **Abra sempre pelo `sops`**, da raiz do checkout. Dentro do editor os valores aparecem em
  claro, e o `sops` cifra ao salvar. Editado por outro editor, o arquivo fica com o valor em
  claro e deixa de decifrar no deploy.
- **Confira antes do commit** que a linha ficou cifrada (comando abaixo).
- **Na mensagem do commit, cite só o nome** da variável, nunca o valor.

Para conferir o arquivo sem decifrar nada:

```sh
# nomes de todas as variáveis
cut -d= -f1 infra/vps/production.env | grep -v -e '^#' -e '^sops_'

# variáveis vazias ou em claro (não pode haver nenhuma em claro)
grep -v -e '^#' -e '^sops_' -e 'ENC\[' infra/vps/production.env | cut -d= -f1
```

### Mudar um valor que já existe

Quem faz: o dono. Não usa SSH.

1. Se o valor vem de um painel (Cloudflare, R2, Anthropic), crie ou rotacione-o lá primeiro.
2. Abra o arquivo, troque o valor, salve e feche:

   ```sh
   cd <platform>
   git switch main && git pull --ff-only origin main
   EDITOR=nano sops infra/vps/production.env
   ```

3. Confira que a linha ficou cifrada. Precisa mostrar `=ENC[AES256_GCM,data:`:

   ```sh
   grep '^<NOME_DA_VARIAVEL>=' infra/vps/production.env | cut -c1-60
   ```

4. Faça o commit numa branch, abra o PR e faça o merge. A `main` não aceita push direto, nem do
   administrador:

   ```sh
   git diff --stat infra/vps/production.env
   git switch -c chore/troca-<nome-da-variavel>
   git commit -m 'chore(infra): troca o <NOME_DA_VARIAVEL>' infra/vps/production.env
   git push -u origin chore/troca-<nome-da-variavel>
   gh pr create --fill
   gh pr merge --squash
   ```

   O `gh pr merge` só passa com o `CI ok` verde; num PR só desse arquivo, ele leva
   cerca de um minuto.

O valor entra em produção na próxima entrega. Um valor que deixa o Backoffice doente é desfeito
pela volta automática: corrija com outro PR do arquivo. Nos demais passos deste guia e do
`vps-setup.md`, "push do arquivo cifrado" é este caminho: branch, PR e merge.

### Criar uma variável nova

São duas partes: o código que passa a ler a variável (Claude Code, por PR) e o valor de
produção (dono, pelo arquivo cifrado).

**1. No código, num PR** (Claude Code):

| Arquivo                                | O que entra                                                         |
| -------------------------------------- | ------------------------------------------------------------------- |
| `apps/backoffice/src/env.ts`           | A variável no schema Zod do serviço que a usa, com a validação      |
| `infra/vps/compose.yaml`               | A linha em `environment` do serviço. Use `:?` só se for obrigatória |
| `.env.example`                         | A variável, com comentário e um valor de exemplo, nunca o real      |
| `infra/vps/deploy/rehearse.env`        | Um valor falso, só se a variável for `:?` no compose                |
| `docs/guides/vps-setup.md`, tabela 9.6 | A linha da variável, com a origem do valor e a rotação              |
| `apps/backoffice/src/bin/check-env.ts` | Só se um serviço passar a aplicar um schema novo                    |

Nunca leia `process.env` fora do `env.ts` (`docs/conventions/coding.md`). O PR diz, na
descrição, o nome da variável, de onde vem o valor e se ela é obrigatória.

**2. O valor de produção** (dono), **antes do merge do PR**:

1. Acrescente a linha `NOME=valor` no arquivo cifrado, pelo passo a passo de
   [Mudar um valor que já existe](#mudar-um-valor-que-já-existe).
2. Faça o push do arquivo cifrado na `main`.

**3. O merge do PR** (dono). A próxima entrega leva o código novo já com o valor.

**E se a entrega sair com o PR e sem o valor?** Nada quebra. Se a variável for obrigatória, a
versão é barrada, a anterior segue no ar e o log nomeia a variável. Acrescente o valor, faça o
push e dispare a entrega de novo.

### Remover uma variável

1. Num PR, tire a variável do `env.ts`, do `compose.yaml`, do `.env.example`, do `rehearse.env`
   e da tabela 9.6 do `vps-setup.md`. Faça o merge, dispare a entrega e espere o deploy verde.
2. Só então apague a linha do arquivo cifrado, pelo `sops`, e faça o push.

Na ordem inversa, a versão que ainda exige a variável seria barrada.

### Rotacionar um segredo

1. Gere o valor novo no painel de origem, com a mesma restrição de IP e o mesmo prazo
   (`vps-setup.md`, seção 12).
2. Troque o valor pelo passo a passo de
   [Mudar um valor que já existe](#mudar-um-valor-que-já-existe).
3. Depois do deploy verde, revogue o valor antigo no painel.
4. Anote a data nova no gestor de senhas.

Os quatro segredos internos (`POSTGRES_PASSWORD`, `EXPORT_BUILD_TOKEN`, `EXPORT_PREVIEW_TOKEN` e
`GENERATOR_TOKEN`) são gerados com `openssl rand -hex 32`. Trocar o `POSTGRES_PASSWORD` exige
também trocar a senha dentro do Postgres, na VPS, antes do push.

## Versão barrada

A versão não chegou a subir. O `.env`, o `compose.yaml` e os serviços da VPS seguem como
estavam. O motivo está no resumo do run.

| Onde barrou                              | Causa                                                  | Como resolver                                              | Quem               |
| ---------------------------------------- | ------------------------------------------------------ | ---------------------------------------------------------- | ------------------ |
| No ensaio (`rehearse:`)                  | O `infra/vps/compose.yaml` do commit não sobe          | Corrigir o compose, fazer o merge e entregar de novo       | Claude Code + dono |
| Na VPS, variável ausente ou inválida     | A versão pede algo que o arquivo cifrado não tem       | Acrescentar ou corrigir o valor, push e entregar de novo   | Dono               |
| Na VPS, `compose inválido ...`           | O compose usa uma variável que o arquivo não define    | Acrescentar o valor, push e entregar de novo               | Dono               |
| Na VPS, `production.env ausente`         | O commit é anterior ao arquivo cifrado                 | Implantar um commit mais novo                              | Dono               |
| Na VPS, `age.key ausente` ou não decifra | Chave da VPS fora do lugar ou arquivo sem a chave dela | Corrigir a chave (`vps-setup.md`, 9.3 e 9.4) e usar Re-run | Dono               |

O log lista o nome de cada variável com problema, nunca o valor. Uma variável vazia conta como
ausente.

O push do arquivo cifrado cria um commit novo na `main`; a entrega seguinte leva o código
barrado com o valor novo. O Re-run não serve aqui: ele repetiria o mesmo commit.

## Versão revertida

A versão subiu, não ficou saudável dentro do prazo, e a anterior voltou sozinha em até 5
minutos. A volta devolve o `.env` anterior inteiro e sobe os serviços com o compose anterior. Os
dados ficam, porque as migrações são só aditivas.

O começo do motivo diz o que falhou:

| Motivo começa com | O que falhou                                                                |
| ----------------- | --------------------------------------------------------------------------- |
| `up:`             | Os serviços não ficaram prontos no prazo                                    |
| `sonda:`          | O `backoffice-worker` não processou a tarefa de teste                       |
| `reinício:`       | Um container reiniciou, saiu ou deixou de estar `healthy` na janela de 60 s |

A saída da versão que falhou está no log do run. O `docker compose logs` da VPS já mostra a
anterior. Para resolver:

- **defeito no código ou no compose:** corrija num PR, faça o merge e dispare a entrega;
- **valor que passa na conferência mas não funciona** (credencial recusada, por exemplo):
  corrija no arquivo cifrado, faça push e dispare a entrega.

## Tentar de novo

O `Deploy` nunca repete sozinho. Uma versão barrada ou revertida só volta a ser tentada com um
novo disparo da entrega.

O **Re-run** implanta de novo o mesmo SHA, com o arquivo cifrado daquele commit. Use só quando
a causa estava fora do commit (login do GHCR vencido, chave age ausente, falha de rede) e só no
run da versão mais recente:

```sh
gh run rerun <id-do-run> --repo Orakel-AI-Content/platform --failed
```

Num run antigo, o Re-run implantaria uma versão que já foi substituída.

## Rollback

A volta automática cobre a versão que acabou de subir doente. Para desfazer uma versão que
subiu saudável e só depois se mostrou errada, há três caminhos.

### Reimplantar uma versão anterior (mais rápido)

A entrega aceita o SHA de uma versão que já foi publicada e pula o build e o E2E: só o ensaio e
a troca na VPS, com as mesmas conferências. Quem faz: o dono, ou o Claude Code quando o dono
pedir.

```sh
gh run list --repo Orakel-AI-Content/platform --workflow deploy.yml --status success --limit 5
gh workflow run deploy.yml --repo Orakel-AI-Content/platform -f sha=<sha>
```

Com os [atalhos na máquina do dono](#atalhos-na-máquina-do-dono), os mesmos dois passos são
`rollback platform` (lista as entregas) e `rollback platform <sha>`.

A `main` continua com o commit ruim: reverta-o em seguida, senão a próxima entrega completa o
leva de volta.

### Reverter o commit (caminho normal)

A versão revertida passa pelo ensaio, pela conferência e pela volta automática, como qualquer
outra. O Claude Code abre o PR, e o dono faz o merge:

```sh
cd <platform>
git switch main && git pull --ff-only origin main
git switch -c revert-<assunto>
git revert <sha-do-commit-ruim>
git push -u origin revert-<assunto>
gh pr create --fill
```

Depois do merge, dispare a entrega.

### Implantar um SHA antigo direto (emergência)

Quem faz: o dono, na VPS. Use quando não dá para esperar o PR. É o mesmo caminho do deploy, com
as mesmas conferências.

1. Escolha o SHA entre as versões que já subiram bem. Ele aparece no resumo de cada run verde:

   ```sh
   gh run list --repo Orakel-AI-Content/platform --workflow deploy.yml --status success --limit 5
   gh run view <id-do-run> --repo Orakel-AI-Content/platform
   ```

2. Rode o bootstrap na VPS com esse SHA:

   ```sh
   ssh orakel-vps 'SSH_ORIGINAL_COMMAND=<sha> /usr/local/bin/orakel-deploy'
   ```

3. Reverta o commit ruim em seguida, pelo caminho normal. A `main` continua com ele, e a
   próxima entrega o implantaria de novo.

Limites deste caminho:

- o SHA precisa ter imagem publicada e ser de um commit que já tem o
  `infra/vps/production.env`. Um mais antigo é barrado com `production.env ausente`;
- os valores voltam junto: a versão antiga sobe com o arquivo cifrado do próprio commit;
- o banco não volta. O código antigo roda com o schema atual, o que as migrações só aditivas
  garantem.

## Outras falhas

O resumo diz `falhou (...)` ou `não executado (...)`. As mensagens do bootstrap e do
`deploy.sh` começam com `deploy:`.

| Mensagem                                     | O que houve                                                | O que fazer                                                 |
| -------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------- |
| Falha no `ssh`, sem linha `deploy:`          | Secret errado, porta 22 fechada ou `known_hosts` diferente | `vps-setup.md`, 2.9 e 13.4                                  |
| `não consegui baixar ...`                    | Login do GHCR vencido ou imagem inexistente                | Refazer o login (`vps-setup.md`, 7.2) e usar o Re-run       |
| `não consegui baixar .../infra-runner:<sha>` | Imagem do botão de infra ausente; nada trocado             | [infra-runner](#infra-runner-que-não-baixa)                 |
| `... a volta a <sha> também falhou ...`      | A versão nova e a anterior não subiram                     | [Recuperação](#recuperação-quando-a-volta-automática-falha) |
| `... não há versão anterior para voltar`     | Não havia versão anterior registrada                       | [Recuperação](#recuperação-quando-a-volta-automática-falha) |
| `... da versão anterior está ausente`        | Falta o `/opt/orakel/compose.yaml` da anterior             | [Recuperação](#recuperação-quando-a-volta-automática-falha) |

### infra-runner que não baixa

Com o `build-runner` instalado, o deploy baixa a `infra-runner` do SHA antes de trocar qualquer
coisa. Se ela não baixa, a versão anterior segue no ar e o botão "Criar infraestrutura"
continua com a imagem dela. Para destravar:

1. No job `Verificar e publicar` do run desse SHA, confira que a `infra-runner` foi publicada.
   Não foi? A causa está no commit: corrija por PR e dispare a entrega de novo.
2. Foi publicada? É o login do GHCR na VPS: refaça-o (`vps-setup.md`, 7.2) e use o Re-run.

### Rede orakel-publish ausente

Sintoma no Backoffice, ao criar a infraestrutura de um site, publicar ou voltar à publicação
anterior: `Could not attach to network orakel-publish: ... network orakel-publish not found`.
O `build-runner` fica ligado à rede para ela nunca ficar sem container (ADR 0033); com ele no
ar, nenhuma limpeza do Docker a remove. Ela some quando o `build-runner` estava parado (ou numa
versão anterior à platform#986) e algo podou as redes sem uso, como o Docker Cleanup do
Easypanel. Para destravar, **na VPS**, suba o `build-runner` de novo: o Compose recria a rede e
o liga a ela. O `up` espera o build em andamento terminar, se houver.

```sh
cd /opt/orakel
docker compose --profile production up -d build-runner
docker network inspect orakel-publish --format '{{range .Containers}}{{.Name}} {{end}}'
```

Esperado: o nome do container do `build-runner` (`orakel-build-runner-1`). Uma rede criada à mão
(o contorno da platform#986) é adotada pelo Compose como está.

## Recuperação: quando a volta automática falha

É o único caso em que a produção pode ficar fora do ar à espera de ação. Quem faz: o dono, na
VPS.

1. Descubra o SHA do último deploy que deu certo. É também o `<sha>` da mensagem
   `a volta a <sha> também falhou`:

   ```sh
   gh run list --repo Orakel-AI-Content/platform --workflow deploy.yml --status success --limit 1
   gh run view <id-do-run> --repo Orakel-AI-Content/platform
   ```

2. Rode o bootstrap com esse SHA:

   ```sh
   ssh orakel-vps 'SSH_ORIGINAL_COMMAND=<sha> /usr/local/bin/orakel-deploy'
   ```

3. Se o bootstrap não servir (ele próprio quebrado, ou a mensagem `anterior ao deploy
automático`), troque a versão direto, **na VPS**. O `/opt/orakel/compose.yaml` continua o do
   último deploy que deu certo, porque o `deploy.sh` só o troca no fim:

   ```sh
   cd /opt/orakel
   sed -i 's/^BACKOFFICE_TAG=.*/BACKOFFICE_TAG=<sha>/' .env
   docker compose --profile production config --quiet
   docker compose --profile production up -d --wait \
     postgres backoffice-migrate backoffice-web backoffice-worker cloudflared
   # com o motor já instalado (vps-setup.md, seção 16), suba-o também:
   docker compose --profile production up -d --wait generator
   docker compose ps -a
   ```

4. Se o `compose.yaml` também precisar voltar, envie o daquela versão:

   ```sh
   git -C <platform> show <sha>:infra/vps/compose.yaml > /tmp/compose.yaml
   scp /tmp/compose.yaml orakel-vps:/opt/orakel/compose.yaml
   ```

Depois de recuperar, abra uma issue de Bug com o log do run: a volta automática não deveria
falhar.

## Bloquear a entrega

A produção só muda quando alguém dispara o workflow. Para impedir até o disparo manual:

```sh
gh workflow disable deploy.yml --repo Orakel-AI-Content/platform
gh workflow enable deploy.yml --repo Orakel-AI-Content/platform
```

## Provocar um erro de teste

Comprova que um erro de cada parte (web, `backoffice-worker` e `build-runner`) chega ao Sentry e
ao aviso no Slack. Rode depois de gravar ou trocar o `SENTRY_DSN` ou o webhook do Slack, e quando
quiser conferir que os avisos seguem funcionando. Quem faz: o dono, **na VPS**, com a pilha no ar.

```sh
cd /opt/orakel
docker compose --profile production run --rm --no-deps --no-TTY \
  backoffice-worker node src/bin/error-test.ts
```

O comando enfileira um job de uma tentativa só para o `backoffice-worker` e outro para o
`build-runner`, chama a rota interna de teste do web e espera os dois jobs falharem (até 90 s).
Imprime uma linha de log por parte (campo `msg`) e sai com 0 quando as três confirmaram:

```text
web: erro de teste disparado; a rota lançou o erro de teste (HTTP 500)
worker: erro de teste disparado; o job falhou: Erro de teste de diagnóstico (worker): ...
build-runner: erro de teste disparado; o job falhou: Erro de teste de diagnóstico (build-runner): ...
```

Para conferir: no Sentry, três problemas com a mensagem `Erro de teste de diagnóstico`, um por
valor da tag `part` (`web`, `worker`, `build-runner`); no Slack, o aviso de cada um em até 10
minutos. Depois, marque os três como resolvidos no Sentry. Rodar de novo antes disso não gera
aviso novo, porque o Sentry agrupa no mesmo problema.

Quando uma parte não confirma, o comando sai com 1 e a linha dela diz `não confirmado`:

- `o job não foi processado pelo build-runner`: dois builds em andamento ocupam o
  `build-runner`, ou ele está parado. Confira com `docker compose ps build-runner` e rode de novo
  depois dos builds.
- `o job não foi processado pelo backoffice-worker`: o worker está parado ou travado. Confira
  com `docker compose ps backoffice-worker` e o log dele.
- `rota não alcançada` ou `HTTP 401`: o `backoffice-web` está fora do ar ou com outro
  `GENERATOR_TOKEN`. Confira com `docker compose ps backoffice-web`.

O comando tira os dois jobs da fila ao terminar, confirmados ou não. A linha confirmada prova
que o processo pegou e falhou o job; se as três confirmam e o Sentry não mostra os problemas,
confira se o `SENTRY_DSN` está preenchido no arquivo cifrado
([listar os nomes](#variáveis-de-ambiente)).

## Manutenção

| Quando                                    | O que fazer                                                                                                                                                                      | Quem |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| O `infra/vps/deploy/bootstrap.sh` mudou   | Reinstalar o bootstrap na VPS (`vps-setup.md`, 13.2)                                                                                                                             | Dono |
| Rotação ou suspeita de vazamento da chave | Gerar um par novo e trocar o `authorized_keys` e o secret (13.1 a 13.4)                                                                                                          | Dono |
| O PAT do GHCR venceu                      | Refazer o login na VPS (`vps-setup.md`, 7.2)                                                                                                                                     | Dono |
| A VPS foi reinstalada                     | Refazer o `known_hosts` (13.4) e restaurar a chave age da VPS (9.3)                                                                                                              | Dono |
| Disco enchendo                            | Apagar pastas antigas de `/opt/orakel/releases/` e usar o Docker Cleanup, com a pilha no ar (ele remove rede sem container: [Rede orakel-publish](#rede-orakel-publish-ausente)) | Dono |
