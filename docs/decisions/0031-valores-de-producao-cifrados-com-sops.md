# 0031 – Valores de produção cifrados com SOPS + age no repositório

- Status: aceito
- Data: 2026-11-24

## Contexto

Os valores de produção do Backoffice (variáveis e segredos) ficam num `.env` escrito à mão e
mantido em dois lugares: a máquina do dono e a VPS (`docs/guides/vps-setup.md`, seção 9). Não há
gestor de segredos. Quando uma versão nova precisa de um valor novo, o único caminho é entrar na
VPS por SSH, e o `deploy.sh` barra a versão até lá ("variável nova faltando"). Isso quebra a
promessa do deploy por push do ADR 0030.

A Story workspace#133 pede uma fonte única para esses valores, mudança sem SSH e o mesmo caminho
de um deploy comum (conferência de saúde, volta automática e aviso). Pede também que a escolha
registre de forma explícita se a regra "nenhum segredo de produção no GitHub" (ADR-020 do
workspace, `05-infra-e-operacao.md` §9.2) é mantida ou revista.

O ADR 0030 já fixou a fronteira do deploy. A chave de deploy restrita só escolhe um SHA que o CI
publicou, e o compose e os scripts de deploy viajam dentro da imagem `backoffice` desse SHA. Os
segredos da aplicação ficaram fora do GitHub, à espera desta decisão.

## Decisão

- **Arquivo cifrado no repositório.** Os valores de produção do Backoffice passam a morar em
  `infra/vps/production.env`, cifrado com SOPS + age e versionado. Ele é a fonte única e substitui
  as cópias mantidas à mão.
- **Chave age só na VPS.** A chave privada age fica na VPS, fora do repositório e do GitHub. O
  dono guarda uma cópia offline, que serve para editar o arquivo e para reconstruir o servidor. A
  chave pública fica no repositório, na configuração do SOPS, para cifrar.
- **O arquivo viaja na imagem do SHA.** O `infra/vps/production.env` entra na imagem `backoffice`
  junto com o compose e os scripts de deploy (ADR 0030). Valor, compose e aplicação vêm sempre do
  mesmo commit.
- **Decifrado na VPS, sem instalar nada.** O `deploy.sh` decifra o arquivo na VPS com a imagem
  oficial do `sops`, presa por digest (`imagem:X.Y@sha256:…`). Nada é instalado no host.
- **`.env` gerado a cada deploy.** O `.env` da instalação passa a ser gerado a cada deploy, com os
  valores decifrados e o `BACKOFFICE_TAG` do SHA, e permissão `600`. Ninguém o edita à mão: o que
  for editado ali some no próximo deploy.
- **Mudar um valor é um push.** Mudar um valor é um commit do arquivo cifrado na `main`. Ele
  dispara o `images.yml` (`infra/vps/**`) e vira um deploy comum, com a conferência, a volta e o
  aviso de qualquer deploy. Uma versão barrada por falta de variável entra no ar com o commit que
  acrescenta o valor, sem outro merge de código.
- **Ordem entre valor e versão garantida por construção.** Valor e versão são commits na `main`.
  O `concurrency` do `deploy.yml` (`deploy-production`, sem cancelamento) os implanta em série,
  na ordem dos commits. Cada deploy leva o arquivo do próprio commit, então nunca se mistura o
  valor de um commit com a versão de outro.

### Fora do arquivo cifrado

Três arquivos seguem como arquivos da instalação na VPS, criados à mão pelo runbook. São o
bootstrap: o deploy precisa deles antes de conseguir ler qualquer coisa do arquivo cifrado.

- **A chave privada age.** É ela que decifra o arquivo e não pode estar dentro dele.
- **O login do GHCR.** Sem ele não se baixa a imagem que traz o arquivo.
- **O JSON da credencial do Tunnel.** Ele é montado como arquivo pelo `cloudflared` e não é
  variável do `.env`.

### ADR-020 do workspace: mantido

A regra "nenhum segredo de produção no GitHub" é **mantida**. Ao GitHub (repositório, imagens no
GHCR e logs do CI) só vai texto cifrado, e a chave que o abre nunca passa pelo GitHub: ela existe
só na VPS e na cópia offline do dono. Quem lê o repositório ou baixa a imagem obtém um arquivo que
não consegue decifrar. O valor em claro existe só na VPS, no `.env` gerado.

### Fronteira do ADR 0030: inalterada

A chave de deploy restrita continua só escolhendo um SHA que o CI publicou. Ela não lê valores, não
os recebe nem os envia. O único secret do Environment `production` continua sendo a chave de
deploy (com o host e o `known_hosts`). Nenhum valor da aplicação entra no GitHub Actions: o runner
não decifra nada e não tem a chave age.

## Alternativas consideradas

- **Secrets do Environment `production`** (o `deploy.yml` lê os valores e os envia à VPS): é o
  caminho nativo do GitHub, mas revê o ADR-020, porque os valores em claro passam a morar no GitHub
  e a passar pelo runner. Também rompe a fronteira do ADR 0030: a chave de deploy precisaria aceitar
  conteúdo além de um SHA, e quem a vazasse poderia gravar valores arbitrários na produção. Mudar
  um valor também não seria um commit, e ele não teria histórico nem a mesma ordem de um deploy.
- **Gestor externo com agente na VPS** (Infisical, Doppler, Vault ou similar): mantém o ADR-020,
  mas põe na VPS um processo e uma credencial a mais e cria uma dependência de serviço externo
  para subir o Backoffice. A mudança de valor ficaria fora da `main` e exigiria outro gatilho para
  virar deploy, sem a ordem garantida com as versões. É mais estrutura do que pede um único dono
  numa única VPS.

## Consequências

- **Raio de dano:** vazar o repositório ou a imagem não expõe nenhum valor. Vazar a chave age sem
  acesso ao repositório também não expõe nada, e os dois juntos expõem tudo. Por isso a chave fica
  só na VPS e na cópia offline. A chave de deploy segue com o mesmo raio de dano do ADR 0030.
- **Perda da chave age:** sem a VPS e sem a cópia offline, o arquivo fica ilegível. Os valores são
  então refeitos a partir das fontes (Cloudflare, R2, Postgres) e cifrados com uma chave nova.
- **Edição:** o dono edita o arquivo localmente com `sops` e a cópia offline da chave, e faz push.
  O diff no PR mostra quais chaves mudaram, não os valores.
- **Regra de infra:** `.claude/rules/infra.md` proíbe valor de produção em claro fora do
  `infra/vps/production.env` cifrado.
- **Imagem `backoffice`:** passa a carregar também o `infra/vps/production.env` cifrado.
- **Runbook e `deploy.sh`:** a decifragem no `deploy.sh`, o `.env` gerado e a reescrita da seção
  de valores do runbook ficam nas Tasks seguintes da Story workspace#133.
- Valores de outros sistemas (sites, Easypanel), rotação automática, automação da instalação do
  servidor (workspace#99) e acesso de outras pessoas aos valores ficam fora deste ADR.
