# Backoffice na VPS Hostinger

Consulte para instalar ou reinstalar o Backoffice de produção na VPS da Hostinger, atrás do
Cloudflare Tunnel e do Access. A VPS é configurada pelo **Easypanel**, o painel instalado nela. O
guia cobre a criação de cada recurso: a VPS, o Easypanel, a zona, o Tunnel, o Access, o R2 e os
tokens. Tudo é criado à mão, na ordem abaixo. Divergiu do que está aqui?
Corrija este guia por PR.

Sobem `postgres`, `backoffice-migrate`, `backoffice-web`, `backoffice-worker` e `cloudflared`
(`infra/vps/compose.yaml`). O `build-runner`, a prévia e a infra dos sites ficam para a seção
reservada no fim. Exposição e credenciais seguem o `05-infra-e-operacao.md` do workspace (§9.1
e §9.2):

- nenhuma porta de entrada além do SSH;
- todo hostname atrás do Access;
- todo token restrito ao IP da VPS e com expiração.

O Easypanel é a interface do dia a dia da VPS. O **hPanel** (painel da Hostinger) só aparece no
que fica fora da VPS e que o Easypanel não alcança: IPs, snapshot, sistema operacional, chave SSH
inicial, firewall de rede e o terminal de emergência.

Os nomes de menu do Easypanel, do hPanel e do painel da Cloudflare mudam com o tempo. Se um
caminho não bater, procure pelo nome em negrito.

**Marcadores nos comandos** (nenhum valor real vai para o Git):

| Marcador                         | Valor                                           |
| -------------------------------- | ----------------------------------------------- |
| `<dominio>`                      | domínio do control plane                        |
| `<ipv4-da-vps>`, `<ipv6-da-vps>` | IPs públicos da VPS, que também são os de saída |
| `<email-do-dono>`                | e-mail de quem usa o Backoffice                 |
| `<time>`                         | nome do time no Zero Trust                      |
| `<usuario-github>`               | seu usuário no GitHub                           |

## 0. Mapa dos recursos

| Recurso                             | Onde                                 | Para quê                                 | Passo   |
| ----------------------------------- | ------------------------------------ | ---------------------------------------- | ------- |
| VPS (Ubuntu 24.04 + Easypanel)      | Hostinger (hPanel)                   | Roda o compose                           | 2       |
| Chave SSH e usuário `orakel`        | Sua máquina e VPS                    | Acesso administrativo, sem senha         | 2.4–2.5 |
| Usuário admin do Easypanel          | Easypanel, pelo túnel SSH            | Configurar e acompanhar a VPS            | 2.8     |
| Firewall da VPS                     | hPanel                               | Só o SSH entra                           | 2.9     |
| Zona `<dominio>`                    | Cloudflare + Registro.br             | DNS de `admin.*` e `preview.*`           | 3       |
| Tunnel `orakel-control-plane`       | Cloudflare                           | Liga a VPS à Cloudflare sem porta aberta | 4       |
| Time do Zero Trust, login e MFA     | Cloudflare Zero Trust + GitHub       | Quem entra e como                        | 5       |
| Aplicação do Access                 | Cloudflare Zero Trust                | Protege `admin.*` e `preview.*`          | 5.5     |
| Bucket `media-originals` e token R2 | Cloudflare R2                        | Originais das imagens                    | 6       |
| PAT `read:packages`                 | GitHub                               | Baixar a imagem do Backoffice            | 7       |
| Chave da Anthropic                  | Console da Anthropic (workspace#126) | Geração com LLM                          | 8       |
| `.env` de produção                  | VPS                                  | Junta tudo acima                         | 9       |

## 1. Pré-requisitos

**Contas e providências:**

- [ ] Conta da Cloudflare protegida, com chave de segurança e Workers Paid (workspace#123).
- [ ] Domínio do control plane registrado no Registro.br (workspace#124).
- [ ] Chave da Anthropic com limite de gasto (workspace#126). Sem ela, suba com
      `LLM_MODEL=fixture` (passo 9).
- [ ] VPS contratada na Hostinger, com acesso ao hPanel (https://hpanel.hostinger.com), para a
      instalação do sistema com o Easypanel (passo 2.3).
- [ ] Acesso de leitura aos pacotes da organização `Orakel-AI-Content` no GitHub.

**Na sua máquina** (não na VPS):

```sh
# macOS
brew install cloudflared openssl nmap
# Debian/Ubuntu: cloudflared pelo repositório da Cloudflare
#   https://pkg.cloudflare.com/index.html
sudo apt-get install -y openssl nmap
cloudflared --version
```

## 2. VPS na Hostinger

### 2.1 Anotar os dados da VPS

1. Abra o hPanel → **VPS** → **Gerenciar** na VPS do projeto.
2. Na **Visão geral**, anote:
   - o **IPv4** (`<ipv4-da-vps>`);
   - o **IPv6** (`<ipv6-da-vps>`);
   - a **localização** (deve ser o data center do Brasil).
3. A VPS sai para a internet pelos mesmos IPs. Eles são os que restringem os tokens nos passos
   6 e 7.

### 2.2 Snapshot antes de mexer

hPanel → VPS → **Snapshots e backups** → **Criar snapshot**. A Hostinger guarda um snapshot por
VPS, e ele serve para voltar ao estado anterior se algum passo der errado. Não substitui o
backup do Postgres (#111).

### 2.3 Sistema operacional

Use o modelo **Ubuntu 24.04 with Easypanel**: Ubuntu 24.04 LTS com Docker e Easypanel já
instalados.

1. hPanel → VPS → **Sistema operacional e painel** (ou **SO e painel**). Confira o sistema
   instalado.
2. Se precisar trocar: **Alterar sistema operacional** → **Aplicativos** (ou **SO com painel**)
   → **Easypanel**, sobre Ubuntu 24.04. Sem esse modelo, escolha **Ubuntu 24.04** puro: o
   Easypanel entra no passo 2.7.
3. **Reinstalar apaga a VPS inteira.** Confira antes que não há nada nela que precise ficar.
4. Na instalação, o hPanel pede a senha de root. Gere uma senha longa e guarde no gestor de
   senhas. Ela só é usada no terminal do navegador do hPanel, em emergência.

### 2.4 Chave SSH

1. Na sua máquina, gere uma chave só para esta VPS:

   ```sh
   ssh-keygen -t ed25519 -C orakel-vps -f ~/.ssh/orakel_vps
   cat ~/.ssh/orakel_vps.pub
   ```

2. hPanel → VPS → **Configurações** → **Chaves SSH** → **Adicionar chave SSH**. Cole o
   conteúdo do `.pub` e dê o nome `orakel-vps`. A Hostinger grava a chave em
   `/root/.ssh/authorized_keys`.
3. Teste:

   ```sh
   ssh -i ~/.ssh/orakel_vps root@<ipv4-da-vps>
   ```

4. Facilite os próximos passos com um atalho no `~/.ssh/config`. Ele passa a valer depois do
   passo 2.5:

   ```text
   Host orakel-vps
     HostName <ipv4-da-vps>
     User orakel
     IdentityFile ~/.ssh/orakel_vps
     IdentitiesOnly yes
   ```

### 2.5 Usuário de operação e SSH só por chave

Como root, na VPS:

```sh
adduser --disabled-password --gecos '' orakel
usermod -aG sudo orakel
install -d -m 700 -o orakel -g orakel /home/orakel/.ssh
install -m 600 -o orakel -g orakel /root/.ssh/authorized_keys /home/orakel/.ssh/authorized_keys
passwd orakel            # senha do sudo; guarde no gestor de senhas
```

**Sem fechar a sessão de root**, abra outro terminal e teste `ssh orakel-vps` e `sudo -v`.
Funcionou? Feche o login por senha e o de root:

```sh
sudo tee /etc/ssh/sshd_config.d/99-orakel.conf >/dev/null <<'EOF'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
EOF
sudo sshd -t && sudo systemctl restart ssh
```

Mantenha a porta 22. No Ubuntu 24.04 o SSH é ativado por `ssh.socket`, e trocar a porta exige
mudar o socket também. Teste de novo `ssh orakel-vps` antes de fechar a sessão antiga.

### 2.6 Atualizações automáticas de segurança

```sh
sudo apt-get update && sudo apt-get -y upgrade
sudo apt-get install -y unattended-upgrades
sudo dpkg-reconfigure -plow unattended-upgrades    # responda "Yes"
```

### 2.7 Docker e Easypanel

Com o modelo "Ubuntu 24.04 with Easypanel", só confira:

```sh
docker version && docker compose version    # Compose v2
docker ps --format '{{.Names}}' | grep easypanel    # o Easypanel está rodando
```

Com o Ubuntu puro, instale o Easypanel pelo script oficial. Ele instala o Docker, inicia o
Docker Swarm e sobe o Easypanel (exige as portas 80 e 443 livres):

```sh
curl -sSL https://get.easypanel.io | sudo sh
```

O Easypanel roda o Docker em modo Swarm e publica no host as portas 80 e 443 (o Traefik dele) e
3000 (o painel). O firewall do passo 2.9 as bloqueia de fora. O `compose.yaml` continua subindo
com `docker compose`, que funciona normalmente num nó Swarm.

Nos dois casos, dê ao `orakel` acesso ao Docker e entre de novo para valer:

```sh
sudo usermod -aG docker orakel
exit
```

Quem está no grupo `docker` tem poder de root na máquina. Só o `orakel` entra nele.

### 2.8 Acesso ao Easypanel

O painel do Easypanel não ganha porta de entrada nem hostname público: ele é aberto por um túnel
SSH, a partir da sua máquina.

1. Abra o túnel e deixe o terminal aberto enquanto usar o painel:

   ```sh
   ssh -N -L 3000:localhost:3000 orakel-vps
   ```

2. Abra http://localhost:3000. No primeiro acesso, o Easypanel pede para criar o usuário
   administrador:
   - e-mail `<email-do-dono>`;
   - senha longa, guardada no gestor de senhas.
3. No seu usuário do Easypanel, ligue a **autenticação em dois fatores** (2FA).
4. Não configure domínio para o painel (**Settings** → **Panel domain** fica vazio). Com domínio,
   ele passaria a responder pelo Traefik nas portas 80 e 443.

No Easypanel você acompanha a VPS (**Monitor**: CPU, memória e disco) e faz a manutenção do
Docker (limpeza de imagens e atualização do próprio Easypanel). Os serviços do Backoffice sobem
pelo `docker compose` do passo 10, fora dos projetos do Easypanel: não crie neles serviços que
publiquem portas ou domínios.

### 2.9 Firewall da VPS (hPanel)

O firewall do hPanel fica fora da VPS e **descarta toda entrada que não tenha regra**. Ele é a
camada principal, e o Easypanel não o substitui: é ele que esconde as portas 80, 443 e 3000 que o
Easypanel publica no host.

1. hPanel → VPS → **Segurança** → **Firewall** → **Criar configuração de firewall** → nome
   `orakel`.
2. Na configuração criada, **Editar** → **Adicionar regra**:
   - Ação **Aceitar**;
   - Protocolo **TCP**;
   - Porta **22**;
   - Origem: o seu IP, se ele for fixo, ou **Qualquer**.
3. Não crie regra para 80, 443 nem 3000. O Backoffice só entra pelo Tunnel, que é conexão de
   saída, e o Easypanel só pelo túnel SSH (passo 2.8).
4. Ative a configuração na VPS (**Ativar** ou **Sincronizar**).
5. Teste `ssh orakel-vps` e o túnel do Easypanel de novo.

Ficou trancado do lado de fora?

1. Use o **terminal do navegador** do hPanel (VPS → **Terminal do navegador**).
2. Se ele também não abrir, desative o firewall no hPanel.
3. Corrija a regra do SSH e ative de novo.

O `ufw` dentro da VPS é opcional. O Docker contorna o `ufw` nas portas publicadas, inclusive nas
do Easypanel, e o compose não publica nenhuma, então ele não protege nada a mais aqui. Se quiser
ligá-lo mesmo assim, libere o SSH antes:

```sh
sudo ufw allow 22/tcp && sudo ufw default deny incoming && sudo ufw enable
```

## 3. Zona do control plane

1. Cloudflare (https://dash.cloudflare.com) → **Add a domain** (ou **Onboard a domain**):
   - informe `<dominio>`;
   - escolha **Manually enter DNS records**;
   - escolha o plano **Free**.
2. Apague qualquer registro sugerido que aponte para a VPS. Nada aponta para o IP dela.
3. Anote os dois **nameservers** que a Cloudflare indicar (`*.ns.cloudflare.com`).
4. Registro.br (https://registro.br) → login com 2FA → domínio `<dominio>` → **DNS** →
   **Alterar servidores DNS** → os dois nameservers acima → **Salvar**.
5. Espere a zona ficar **Active**. A Cloudflare manda e-mail, e pode levar algumas horas.
   Confira com:

   ```sh
   dig +short NS <dominio>
   ```

6. Anote o **Account ID**, que fica na página da zona, na coluna da direita (**API** → **Account
   ID**). Ele monta o endpoint do R2.

## 4. Tunnel gerenciado localmente

O Tunnel é gerenciado localmente: o ingress fica versionado no `compose.yaml`
(`configs.cloudflared`), e não no painel. Rode os comandos **na sua máquina, não na VPS**. O
`cert.pem` do login administra todos os Tunnels da conta e não deve ir para a VPS.

```sh
cloudflared tunnel login                     # abre o navegador; autorize a zona <dominio>
cloudflared tunnel create orakel-control-plane
# imprime o ID (UUID) e grava ~/.cloudflared/<ID>.json, a credencial do Tunnel
cloudflared tunnel route dns orakel-control-plane admin.<dominio>
cloudflared tunnel route dns orakel-control-plane preview.<dominio>
```

- `CLOUDFLARED_TUNNEL_ID` é o UUID impresso pelo `create`.
- A credencial vai para a VPS, legível pelo usuário da imagem do `cloudflared` (uid 65532):

  ```sh
  scp ~/.cloudflared/<ID>.json orakel-vps:/tmp/cloudflared-credentials.json
  ssh orakel-vps 'sudo install -D -o 65532 -g 65532 -m 400 /tmp/cloudflared-credentials.json \
    /etc/orakel/cloudflared-credentials.json && rm /tmp/cloudflared-credentials.json'
  ```

- `CLOUDFLARED_CREDENTIALS_FILE` é `/etc/orakel/cloudflared-credentials.json`.
- Os dois `route dns` criam CNAMEs para `<ID>.cfargotunnel.com`. Confira em DNS → **Records**:
  eles aparecem como **Proxied**.
- Guarde o `~/.cloudflared/cert.pem` e o `<ID>.json` no gestor de senhas e apague-os da máquina
  quando terminar. O `cert.pem` só volta a ser preciso para criar ou apagar Tunnels.

## 5. Access para `admin.*` e `preview.*`

### 5.1 Time do Zero Trust

1. No painel da Cloudflare, abra **Zero Trust**.
2. No primeiro acesso:
   - escolha o **nome do time**, que vira `<time>`;
   - escolha o plano **Free** (até 50 usuários). O painel pode pedir um meio de pagamento
     mesmo no Free.
3. Anote:
   - `ACCESS_TEAM_DOMAIN` = `<time>.cloudflareaccess.com`, sem `https://`. O Backoffice monta
     o emissor do JWT como `https://<time>…`. Confira em **Settings** → **Custom pages** →
     **Team domain**.
   - `ACCESS_JWKS_URL` = `https://<time>.cloudflareaccess.com/cdn-cgi/access/certs`.

### 5.2 Login pelo GitHub

1. GitHub → **Settings** → **Developer settings** → **OAuth Apps** → **New OAuth App**:
   - **Application name**: `Orakel Access`;
   - **Homepage URL**: `https://<time>.cloudflareaccess.com`;
   - **Authorization callback URL**: `https://<time>.cloudflareaccess.com/cdn-cgi/access/callback`.
2. Gere um **Client secret** e copie o **Client ID** e o segredo.
3. Zero Trust → **Settings** → **Authentication** → **Login methods** → **Add new** →
   **GitHub** → cole o ID e o segredo → **Save**.
4. Clique em **Test** ao lado do GitHub: o login precisa voltar com o seu e-mail.
5. Na sua conta do GitHub, deixe o 2FA ligado (Settings → **Password and authentication**).
6. Em Login methods, **desative o One-time PIN**. Ele aceita qualquer e-mail que receba o
   código.

### 5.3 MFA no próprio Access

Não use a regra **Authentication method → mfa** na política. Ela depende de o provedor de login
informar o método usado (claim `amr`), e não há confirmação de que o GitHub faça isso. Sem esse
dado, a regra barra todo mundo, inclusive você.

Use a MFA do próprio Access (**Independent MFA**):

1. Zero Trust → **Settings** → **Authentication** → seção de **MFA** (Independent MFA).
2. Ligue para todas as aplicações.
3. Permita **Security key**. Use a mesma chave WebAuthn da conta Cloudflare (workspace#123) e
   cadastre também a reserva.
4. Mantenha a sessão curta (ex.: `24h`).
5. Cadastre as suas chaves no **App Launcher** (`https://<time>.cloudflareaccess.com`).

Se essa opção não aparecer no seu plano:

1. Registre isso no PR de correção deste guia.
2. Siga só com o GitHub com 2FA obrigatório. O 2FA fica na conta GitHub, não no Access.

### 5.4 Duração da sessão

Zero Trust → **Settings** → **Authentication** → **Global session timeout**: `24 hours`.

### 5.5 Aplicação do Access

1. Zero Trust → **Access** → **Applications** → **Add an application** → **Self-hosted**.
2. **Application name**: `orakel-control-plane`.
3. **Destinations**: `admin.<dominio>` e `preview.<dominio>`. É uma aplicação só, com um AUD.
4. **Policy**:
   - nome `dono`;
   - ação **Allow**;
   - **Include** → **Emails** → `<email-do-dono>`;
   - nenhuma outra regra.
5. **Login methods**: só o GitHub (desmarque "Accept all available identity providers").
6. Salve.
7. `ACCESS_AUD` é a **Application Audience (AUD) Tag** que aparece no Overview da aplicação.

## 6. R2: bucket e token de mídia

1. Cloudflare → **R2 Object Storage**. No primeiro uso, ative o R2:
   - **Purchase R2** ou **Get started**;
   - o plano gratuito cobre 10 GB, mas pede meio de pagamento.
2. **Create bucket**:
   - nome `media-originals`;
   - **Location** automática;
   - classe **Standard**.
3. No bucket → **Settings**:
   - **Public Development URL (`r2.dev`)** desativado;
   - nenhum **Custom domain**.

   O bucket é privado.

4. R2 → **Manage API tokens** → **Create Account API token**:
   - nome `orakel-media`;
   - permissão **Object Read & Write**, aplicada **só** ao bucket `media-originals`;
   - **TTL** de 90 dias (rotação do §9.2). Anote a data no gestor de senhas;
   - **Client IP Address Filtering**: `<ipv4-da-vps>` **e** `<ipv6-da-vps>`. A VPS pode sair
     pelo IPv6, e sem ele o token falha de forma intermitente.
5. Copie o par na hora, porque o segredo não aparece de novo:
   - `S3_ACCESS_KEY_ID` = Access Key ID;
   - `S3_SECRET_ACCESS_KEY` = Secret Access Key;
   - `S3_ENDPOINT` = `https://<account-id>.r2.cloudflarestorage.com`.

Os buckets `media-<site>` nascem com a infra de cada site (`infra/modules/site/media.tf`).
Quando o primeiro existir, inclua-o neste token, ou crie outro com os dois buckets e troque o
par no `.env`.

## 7. Leitura do GHCR

1. GitHub → **Settings** → **Developer settings** → **Personal access tokens** → **Tokens
   (classic)** → **Generate new token (classic)**:
   - nome `orakel-vps-ghcr`;
   - expiração de 12 meses (§9.2);
   - só o escopo `read:packages`.

   O token fine-grained não serve: ele não lê o GHCR.

2. Na VPS:

   ```sh
   echo '<token>' | docker login ghcr.io -u <usuario-github> --password-stdin
   ```

3. `BACKOFFICE_TAG` é o SHA completo do commit da `main` cuja imagem o CI publicou. Sem ela, o
   compose pede a tag `local`, que só existe no ambiente local. Na sua máquina:

   ```sh
   gh api /orgs/Orakel-AI-Content/packages/container/backoffice/versions \
     --jq '.[0].metadata.container.tags[0]'    # imagem mais recente
   ```

   Confira na VPS:

   ```sh
   docker pull ghcr.io/orakel-ai-content/backoffice:<sha>
   ```

## 8. Chave do LLM

A chave da Anthropic vem da workspace#126: workspace `producao`, com limite de gasto. Ela vai
no `LLM_API_KEY` do passo 9. Para testar a instalação sem gastar, suba primeiro com
`LLM_MODEL=fixture` e troque depois.

## 9. `.env` de produção

Na VPS, numa pasta só para a instalação. O Compose lê o `.env` da pasta do `compose.yaml`.

```sh
sudo install -d -m 700 -o orakel -g orakel /opt/orakel
install -m 600 /dev/null /opt/orakel/.env
```

O repositório é privado, então copie o `compose.yaml` de um checkout no mesmo commit do
`BACKOFFICE_TAG`, a partir da sua máquina:

```sh
git -C <checkout-do-platform> show <sha>:infra/vps/compose.yaml > /tmp/compose.yaml
scp /tmp/compose.yaml orakel-vps:/opt/orakel/compose.yaml
```

Gere os segredos com caracteres seguros em URL. A senha do Postgres entra sem escape no
`DATABASE_URL`, e cada token interno precisa de 32 caracteres ou mais:

```sh
openssl rand -hex 32    # um valor novo para cada: POSTGRES_PASSWORD, EXPORT_BUILD_TOKEN,
                        # EXPORT_PREVIEW_TOKEN e GENERATOR_TOKEN
```

Edite com `nano /opt/orakel/.env`:

| Variável                       | Valor ou origem                                                       |
| ------------------------------ | --------------------------------------------------------------------- |
| `POSTGRES_USER`                | `orakel`                                                              |
| `POSTGRES_PASSWORD`            | `openssl rand -hex 32`                                                |
| `ACCESS_TEAM_DOMAIN`           | Passo 5.1: `<time>.cloudflareaccess.com`                              |
| `ACCESS_JWKS_URL`              | Passo 5.1: `https://<time>.cloudflareaccess.com/cdn-cgi/access/certs` |
| `ACCESS_AUD`                   | Passo 5.5: AUD da aplicação                                           |
| `EXPORT_BUILD_TOKEN`           | `openssl rand -hex 32` (12 meses)                                     |
| `EXPORT_PREVIEW_TOKEN`         | `openssl rand -hex 32` (12 meses)                                     |
| `GENERATOR_TOKEN`              | `openssl rand -hex 32` (12 meses)                                     |
| `S3_ENDPOINT`                  | Passo 6.5: `https://<account-id>.r2.cloudflarestorage.com`            |
| `S3_ACCESS_KEY_ID`             | Passo 6.5                                                             |
| `S3_SECRET_ACCESS_KEY`         | Passo 6.5                                                             |
| `PREVIEW_BASE_URL`             | `https://preview.<dominio>`                                           |
| `DEPLOY_TARGET`                | `cloudflare`                                                          |
| `CONTROL_PLANE_DOMAIN`         | `<dominio>`                                                           |
| `CLOUDFLARED_TUNNEL_ID`        | Passo 4: UUID do `cloudflared tunnel create`                          |
| `CLOUDFLARED_CREDENTIALS_FILE` | Passo 4: `/etc/orakel/cloudflared-credentials.json`                   |
| `BACKOFFICE_TAG`               | Passo 7.3: SHA do commit                                              |
| `LLM_API_KEY`                  | Passo 8 (90 dias)                                                     |

- **Obrigatórias no compose:** as 16 primeiras são `:?` no `compose.yaml`. Sem uma delas, o
  Compose não sobe nada, porque interpola o arquivo inteiro, inclusive o `build-runner`.
- **`BACKOFFICE_TAG` e `LLM_API_KEY`:** não são `:?`, mas o Backoffice não sobe sem elas. A
  primeira escolhe a imagem. Sem a segunda, o `env.ts` recusa o boot, a não ser com
  `LLM_MODEL=fixture`, que gera sem LLM, só para testar a instalação.
- **`CLOUDFLARE_ZONE_READ_TOKEN` e `CLOUDFLARE_ACCOUNT_ID`:** ficam vazias por ora. Com
  `DEPLOY_TARGET=cloudflare`, o `backoffice-worker` só as exige ao conferir a zona de um site, o
  que começa com a infra dos sites (seção reservada).
- **Opcionais, com padrão de produção certo:** `POSTGRES_DB` (`orakel`), `IMAGE_REGISTRY`,
  `BUILD_WINDOW_SECONDS` (60), `PUBLISH_DAILY_LIMIT` (10) e `LLM_MODEL`. `SENTRY_DSN` e
  `HEARTBEAT_BASE_URL` vazias desligam os erros e os heartbeats.
- **Cópia dos segredos:** guarde uma cópia fora da VPS, no gestor de senhas de quem opera. O
  gestor de segredos na VPS ainda não foi definido (§9.2).

## 10. Subida

```sh
cd /opt/orakel
docker compose --profile production config --quiet    # falha e nomeia a variável que falta
docker compose --profile production pull postgres backoffice-migrate backoffice-web \
  backoffice-worker cloudflared
docker compose --profile production up -d postgres backoffice-migrate backoffice-web \
  backoffice-worker cloudflared
docker compose ps -a
```

Os serviços são nomeados de propósito. Sem a lista, o `up` também sobe o `build-runner` e o
`docker-socket-proxy`, que ficam para a seção reservada.

Esperado no `ps -a`:

- `postgres` e `backoffice-web` `healthy`;
- `backoffice-migrate` `Exited (0)`;
- `backoffice-worker` e `cloudflared` `Up`.

Falhou? Rode `docker compose logs <serviço>` na VPS. O `env.ts` lista as variáveis inválidas, sem os
valores. No log do `cloudflared`, procure `Registered tunnel connection`. No painel, o Tunnel
aparece como **Healthy** em Zero Trust → **Networks** → **Tunnels**.

Os containers voltam sozinhos depois de um reboot (`restart: unless-stopped`). Confira uma vez
com `sudo reboot`, seguido de `docker compose ps` depois que a VPS voltar.

## 11. Conferência

Cada item corresponde a um critério de aceite da workspace#107.

**Sem login, o navegador cai no Access** (critério 1). Numa janela anônima, abra
`https://admin.<dominio>`: aparece a tela de login do Access. Pelo terminal:

```sh
curl -sI https://admin.<dominio>/ | grep -i '^location'
# location: https://<time>.cloudflareaccess.com/cdn-cgi/access/login/...
```

**Outro e-mail é negado** (critério 2). Numa janela anônima, entre com outra conta do GitHub. O
Access mostra "That account does not have access", e o Backoffice não aparece. Em Zero Trust →
**Logs** → **Access**, a tentativa aparece como bloqueada.

**Nenhum endereço contorna a autenticação** (critério 3):

1. As rotas internas respondem 404 pelo hostname público. Sem sessão, o Access responde antes
   do ingress, e o `curl` só veria o redirecionamento acima. Por isso, autentique-se primeiro:

   ```sh
   cloudflared access login https://admin.<dominio>     # login no navegador, com o dono
   for p in /api/internal/x /api/export/x /api/health; do
     printf '%s ' "$p"
     cloudflared access curl "https://admin.<dominio>$p" -s -o /dev/null -w '%{http_code}\n'
   done
   # /api/internal/x 404 · /api/export/x 404 · /api/health 200
   ```

2. Nenhuma porta da VPS responde ao Backoffice. De fora da VPS, nos dois IPs:

   ```sh
   nmap -Pn -p- <ipv4-da-vps>            # só a 22 aberta
   nmap -6 -Pn -p- <ipv6-da-vps>         # idem (precisa de IPv6 na sua rede)
   curl -m 5 -k https://<ipv4-da-vps>/   # sem resposta (timeout): Traefik do Easypanel bloqueado
   curl -m 5 http://<ipv4-da-vps>:3000/  # idem: painel do Easypanel bloqueado
   ```

   E na VPS, nenhum container do compose escutando no host. As portas 80, 443 e 3000 são do
   Easypanel e só respondem por dentro, porque o firewall do passo 2.9 as bloqueia:

   ```sh
   sudo ss -tlnp | grep -v sshd          # só 80, 443 e 3000 (Easypanel)
   docker compose ps --format '{{.Name}} {{.Ports}}'   # coluna de portas vazia
   ```

3. `preview.<dominio>` passa pelo mesmo Access: repita o `curl -sI` do critério 1 com ele. Até
   a seção reservada, depois do login ele responde erro do Tunnel, porque a prévia ainda não
   existe.

Usar o Backoffice depois do login depende do usuário do dono, criado na #110.

## 12. Registro do que foi criado

Anote no gestor de senhas, com a data de criação e a de rotação (§9.2):

| Item                                       | Rotação             |
| ------------------------------------------ | ------------------- |
| Senha de root (hPanel) e senha do `orakel` | anual               |
| Admin do Easypanel (senha e 2FA)           | anual               |
| Chave SSH `orakel_vps`                     | em troca de máquina |
| `cert.pem` e credencial do Tunnel          | em troca de máquina |
| OAuth App do GitHub (Client secret)        | anual               |
| Token R2 `orakel-media`                    | 90 dias             |
| PAT `orakel-vps-ghcr`                      | 12 meses            |
| Chave da Anthropic                         | 90 dias             |
| Tokens internos e senha do Postgres        | 12 meses            |

## build-runner e prévia (na #108)

Reservada. A #108 acrescenta aqui:

- o `build-runner`, o `docker-socket-proxy` e a prévia (`blog-preview`);
- os buckets `build-cache`, `backups` e `tofu-state`;
- os tokens de deploy, de leitura de zona e de infra (`CLOUDFLARE_*`, `TOFU_STATE_*`, `INFRA_*`);
- o `GITHUB_RELEASE_TOKEN` e o `DOCKER_SOCKET_GID` (gid do grupo `docker` na VPS);
- a conferência deles.
