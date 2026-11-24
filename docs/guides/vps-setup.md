# Backoffice na VPS Hostinger

Consulte para instalar ou reinstalar o Backoffice de produção na VPS da Hostinger, atrás do
Cloudflare Tunnel e do Access. Depois da instalação, as versões novas chegam sozinhas pelo
deploy automático, instalado uma vez na seção 13. A VPS é configurada pelo **Easypanel**, o
painel instalado nela. O guia cobre a criação de cada recurso: a VPS, o Easypanel, a zona, o
Tunnel, o Access, o R2 e os tokens. Tudo é criado à mão, na ordem abaixo. Divergiu do que está
aqui? Corrija este guia por PR.

Sobem `postgres`, `backoffice-migrate`, `backoffice-web`, `backoffice-worker` e `cloudflared`
(`infra/vps/compose.yaml`). O `build-runner`, a prévia e a infra dos sites ficam para a seção
reservada no fim. Exposição e credenciais seguem o `05-infra-e-operacao.md` do workspace (§9.1
e §9.2):

- nenhuma porta de entrada além do SSH (e de 80 e 443, se a VPS também hospedar outros sites
  pelo Easypanel);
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

| Recurso                                    | Onde                                 | Para quê                                            | Passo   |
| ------------------------------------------ | ------------------------------------ | --------------------------------------------------- | ------- |
| VPS (Ubuntu 24.04 + Easypanel)             | Hostinger (hPanel)                   | Roda o compose                                      | 2       |
| Chave SSH e usuário `orakel`               | Sua máquina e VPS                    | Acesso administrativo, sem senha                    | 2.4–2.5 |
| Usuário admin do Easypanel                 | Easypanel, pelo túnel SSH            | Configurar e acompanhar a VPS                       | 2.8     |
| Firewall da VPS                            | hPanel                               | Só entram o SSH e, se houver outros sites, 80 e 443 | 2.9     |
| Zona `<dominio>`                           | Cloudflare + Registro.br             | DNS de `backoffice.*` e `preview.*`                 | 3       |
| Token de leitura de zona                   | Cloudflare                           | O worker confere a zona dos sites                   | 3       |
| Tunnel `orakel-control-plane`              | Cloudflare                           | Liga a VPS à Cloudflare sem porta aberta            | 4       |
| Time do Zero Trust, login e MFA            | Cloudflare Zero Trust + GitHub       | Quem entra e como                                   | 5       |
| Aplicação do Access                        | Cloudflare Zero Trust                | Protege `backoffice.*` e `preview.*`                | 5.5     |
| Bucket `media-originals` e token R2        | Cloudflare R2                        | Originais das imagens                               | 6       |
| PAT `read:packages`                        | GitHub                               | Baixar a imagem do Backoffice                       | 7       |
| Chave da Anthropic                         | Console da Anthropic (workspace#126) | Geração com LLM                                     | 8       |
| Valores de produção cifrados e chaves age  | Repositório e VPS                    | Juntam tudo acima, sem cópia à mão                  | 9       |
| Chave de deploy e Environment `production` | VPS e GitHub                         | Deploy automático a cada merge                      | 13      |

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

hPanel → VPS → **Gerenciar** → **Backups e Monitoramento** → **Snapshots e Backups** → **Criar
Snapshot**. A Hostinger guarda um snapshot por vez, e criar outro substitui o anterior. Ele serve
para voltar ao estado anterior se algum passo der errado, mas dura pouco:

- a Hostinger o apaga sozinha (a documentação atual fala em 1 dia);
- trocar ou reinstalar o sistema operacional também o apaga. Se for reinstalar no passo 2.3, tire
  o snapshot depois dele.

Não substitui o backup do Postgres (#111).

### 2.3 Sistema operacional

Use o modelo **Ubuntu 24.04 with Easypanel**: Ubuntu 24.04 LTS com Docker e Easypanel já
instalados.

1. hPanel → VPS → **Gerenciar** → **SO e painel** → **Sistema operacional**. Confira o sistema
   instalado.
2. Se precisar trocar: procure **Easypanel**, sobre Ubuntu 24.04, entre os modelos com painel de
   controle ou de aplicativos, e clique em **Mudar SO**. Sem esse modelo, escolha **Ubuntu
   24.04** puro: o Easypanel entra no passo 2.7.
3. **Reinstalar apaga a VPS inteira, inclusive o snapshot.** Confira antes que não há nada nela
   que precise ficar. Se ela já hospeda outros sites, não reinstale: siga a partir do passo 2.4.
4. Na instalação, o hPanel pede a senha de root. Gere uma senha longa e guarde no gestor de
   senhas. Ela só é usada no terminal do navegador do hPanel, em emergência.

**Com esse modelo, a VPS já sobe com o painel do Easypanel aberto para a internet** na porta 3000
(e o Traefik dele nas portas 80 e 443), e quem fizer a primeira visita cria o administrador.
Aplique o firewall do passo 2.9 logo depois do passo 2.5, antes de seguir para o 2.7.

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
sudo tee /etc/ssh/sshd_config.d/00-orakel.conf >/dev/null <<'EOF'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
EOF
sudo sshd -t && sudo systemctl restart ssh
sudo sshd -T | grep -Ei '^(passwordauthentication|kbdinteractiveauthentication|permitrootlogin) '
```

As três linhas do último comando precisam sair com `no`. O sshd usa o **primeiro** valor que lê
de cada opção e lê os arquivos em ordem alfabética, por isso o nome começa com `00-`: um
`50-cloud-init.conf` com `PasswordAuthentication yes`, comum nas imagens de nuvem do Ubuntu,
venceria um arquivo `99-`. Se alguma linha sair diferente de `no`, procure quem a define com
`sudo grep -ri -E 'passwordauthentication|permitrootlogin' /etc/ssh/sshd_config.d/`.

Confira também de fora, na sua máquina. A resposta precisa ser `Permission denied (publickey)`,
sem `password` na lista:

```sh
ssh -o PreferredAuthentications=none -o IdentitiesOnly=yes orakel-vps true
```

Mantenha a porta 22. No Ubuntu 24.04 o SSH é ativado por `ssh.socket`, e trocar a porta exige
também `sudo systemctl daemon-reload` e `sudo systemctl restart ssh.socket`. Teste de novo
`ssh orakel-vps` antes de fechar a sessão antiga.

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

O Easypanel roda o Docker em modo Swarm e publica no host as portas 80 e 443 (o Traefik dele),
3000 (o painel) e as do Swarm (2377 e 7946). O firewall do passo 2.9 fecha de fora as que não
precisam de entrada. O `compose.yaml` continua subindo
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

   Se ele pedir login em vez do cadastro, já existe um administrador. Redefina a senha na VPS,
   com o comando da documentação do Easypanel:

   ```sh
   sudo docker run --rm -it \
     -v /etc/easypanel:/etc/easypanel \
     -v /var/run/docker.sock:/var/run/docker.sock:ro \
     easypanel/easypanel reset-password
   ```

   Depois de entrar, confira o e-mail do administrador em **Settings** → **Server** → **Users**.
   Numa VPS que já hospeda outros sites, ele é de quem instalou o Easypanel. Numa VPS nova, se o
   e-mail não for o seu, alguém chegou antes pela porta 3000: reinstale o sistema (passo 2.3) e
   aplique o firewall antes de qualquer outro passo.

3. No seu usuário do Easypanel, ligue a **autenticação em dois fatores** (2FA).
4. Não configure domínio próprio para o painel (**Settings** → **General**). Com domínio, ele
   passaria a responder pelo Traefik nas portas 80 e 443, que ficam abertas quando a VPS hospeda
   outros sites.

No Easypanel você acompanha a VPS (**Monitor**: CPU, memória e disco) e faz a manutenção do
Docker: a limpeza de imagens (**Settings** → **Server** → **General** → **Docker Cleanup**) e a
atualização do próprio Easypanel. Os serviços do Backoffice sobem pelo `docker compose` do passo
10, fora dos projetos do Easypanel, e nunca ganham porta nem domínio nele. Outros sites da VPS
continuam nos projetos do Easypanel, atrás do Traefik.

### 2.9 Firewall da VPS (hPanel)

O firewall do hPanel fica fora da VPS e **descarta toda entrada que não tenha regra**. Ele é a
camada principal, e o Easypanel não o substitui: é ele que esconde o painel (porta 3000) e as
portas do Docker Swarm (2377 e 7946) que o Easypanel publica no host.

**A VPS hospeda outros sites pelo Easypanel?** Eles entram pelo Traefik, nas portas 80 e 443. Sem
regra para as duas, esses sites saem do ar assim que o firewall é ativado.

1. hPanel → VPS → **Segurança** → **Firewall** → **Adicionar Firewall** → nome `orakel` →
   **Criar**.
2. Na configuração criada, **⋯** → **Editar** → em **Adicionar regra de firewall**:
   - Ação **Aceitar**;
   - Protocolo **TCP**;
   - Porta **22**;
   - Fonte **Qualquer lugar**;
   - **Adicionar regra**.

   O deploy automático (seção 13) entra por esta porta a partir dos runners do GitHub, que não
   têm IP fixo, então a fonte não pode ser restrita ao seu IP (ADR 0030). A proteção fica no
   SSH só por chave, sem senha e sem root (passo 2.5), e na chave de deploy restrita, que só
   aceita um SHA de commit.

3. Só se a VPS hospedar outros sites: mais duas regras iguais, com as portas **80** e **443** e a
   fonte **Qualquer lugar**. Numa VPS só do Backoffice, não as crie.
4. Nunca crie regra para 3000, 2377 nem 7946. O Backoffice só entra pelo Tunnel, que é conexão de
   saída, e o painel do Easypanel só pelo túnel SSH (passo 2.8).
5. Ative a configuração na VPS. A mudança leva até 2 minutos e só vale para conexões novas.
6. Teste `ssh orakel-vps` e o túnel do Easypanel de novo, em terminais novos, e abra os outros
   sites da VPS, se houver. De fora, o painel do Easypanel precisa parar de responder:

   ```sh
   nc -vz -w 5 <ipv4-da-vps> 3000    # timeout
   ```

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

1. Cloudflare (https://dash.cloudflare.com) → **Domains** → **Onboard a domain**:
   - informe `<dominio>`;
   - escolha inserir os registros DNS manualmente (**Manually enter DNS records**), e não a
     varredura automática;
   - escolha o plano **Free**.
2. Na revisão dos registros, apague qualquer um que aponte para a VPS. Nada aponta para o IP
   dela.
3. Anote os dois **nameservers** que a Cloudflare indicar (`*.ns.cloudflare.com`).
4. Registro.br (https://registro.br) → login com 2FA → domínio `<dominio>` → **DNS** →
   **Alterar servidores DNS** → os dois nameservers acima → salve.
   - Se o domínio tiver DNSSEC ativo no Registro.br (registro DS), remova-o antes da troca.
   - O Registro.br só aceita a troca se os nameservers já responderem pelo domínio, por isso a
     zona é criada antes. Se ele recusar, espere alguns minutos e tente de novo.
5. Espere a zona ficar **Active**. A Cloudflare manda e-mail. Costuma levar de minutos a poucas
   horas, e pode chegar a 24 horas. Confira com:

   ```sh
   dig +short NS <dominio>
   ```

6. Anote o **Account ID**: na **Overview** do domínio, seção **API**, perto do fim da página
   (ou `Cmd/Ctrl+K` → "Copy account ID"). Ele monta o endpoint do R2 e é o
   `CLOUDFLARE_ACCOUNT_ID` do passo 9.
7. Crie o token de leitura de zona, o `CLOUDFLARE_ZONE_READ_TOKEN` do passo 9. O
   `backoffice-worker` confere com ele se a zona de cada site existe e está ativa, e não sobe sem
   ele. Ícone do perfil → **My Profile** → **API Tokens** → **Create Token** → **Create Custom
   Token**:
   - nome `orakel-zone-read`;
   - **Permissions**: **Zone** → **Zone** → **Read**, e nenhuma outra;
   - **Zone Resources**: **Include** → **All zones from an account** → a conta do projeto. As
     zonas dos sites ainda não existem, então não dá para listar uma a uma;
   - **Client IP Address Filtering**: **Is in** → `<ipv4-da-vps>` **e** `<ipv6-da-vps>`;
   - **TTL** de 90 dias (rotação do §9.2);
   - copie o token na hora, porque ele não aparece de novo.

## 4. Tunnel gerenciado localmente

O Tunnel é gerenciado localmente: o ingress fica versionado no `compose.yaml`
(`configs.cloudflared`), e não no painel. Rode os comandos **na sua máquina, não na VPS**. O
`cert.pem` do login administra todos os Tunnels da conta e não deve ir para a VPS.

```sh
cloudflared tunnel login                     # abre o navegador; autorize a zona <dominio>
cloudflared tunnel create orakel-control-plane
# imprime o ID (UUID) e grava ~/.cloudflared/<ID>.json, a credencial do Tunnel
cloudflared tunnel route dns orakel-control-plane backoffice.<dominio>
cloudflared tunnel route dns orakel-control-plane preview.<dominio>
```

- `CLOUDFLARED_TUNNEL_ID` é o UUID impresso pelo `create`.
- A credencial vai para a VPS, legível pelo usuário da imagem do `cloudflared` (uid 65532):

  ```sh
  scp ~/.cloudflared/<ID>.json orakel-vps:/tmp/cloudflared-credentials.json
  ssh -t orakel-vps 'sudo install -D -o 65532 -g 65532 -m 400 /tmp/cloudflared-credentials.json \
    /etc/orakel/cloudflared-credentials.json && rm -f /tmp/cloudflared-credentials.json'
  ```

  O `-t` dá um terminal ao `sudo`, para ele pedir a senha. Se o `scp` responder
  `Permission denied`, a cópia de uma tentativa anterior ficou em `/tmp`, somente leitura: rode só
  o segundo comando.

- `CLOUDFLARED_CREDENTIALS_FILE` é `/etc/orakel/cloudflared-credentials.json`.
- Os dois `route dns` criam CNAMEs para `<ID>.cfargotunnel.com`. Confira em DNS → **Records**:
  eles aparecem como **Proxied**. Os hostnames não ficam expostos antes do Access (passo 5): o
  `cloudflared` só sobe no passo 10, e até lá eles respondem erro do Tunnel.
- Guarde o `~/.cloudflared/cert.pem` e o `<ID>.json` no gestor de senhas e apague-os da máquina
  quando terminar. O `cert.pem` só volta a ser preciso para criar ou apagar Tunnels e para criar
  novas rotas de DNS.

## 5. Access para `backoffice.*` e `preview.*`

### 5.1 Time do Zero Trust

1. No painel da Cloudflare, abra **Zero Trust**.
2. No primeiro acesso:
   - escolha o **nome do time**, que vira `<time>`;
   - escolha o plano **Free** (até 50 usuários). O painel pede um meio de pagamento mesmo no
     Free, sem cobrança.
3. Anote:
   - `ACCESS_TEAM_DOMAIN` = `<time>.cloudflareaccess.com`, sem `https://`. O Backoffice monta
     o emissor do JWT como `https://<time>…`. Confira em Zero Trust → **Settings** (team name
     e team domain).
   - `ACCESS_JWKS_URL` = `https://<time>.cloudflareaccess.com/cdn-cgi/access/certs`.

### 5.2 Login pelo GitHub

1. GitHub → **Settings** → **Developer settings** → **OAuth Apps** → **New OAuth App**:
   - **Application name**: `Orakel Access`;
   - **Homepage URL**: `https://<time>.cloudflareaccess.com`;
   - **Authorization callback URL**: `https://<time>.cloudflareaccess.com/cdn-cgi/access/callback`;
   - **Register application**.
2. Gere um **Client secret** e copie o **Client ID** e o segredo.
3. Zero Trust (o painel aparece também como **Cloudflare One**) → **Integrations** →
   **Identity providers** → **Add new identity provider** → **GitHub** → cole o Client ID no
   campo **App ID** e o segredo em **Client secret** → **Save** → **Finish setup** →
   **Authorize** no GitHub.
4. Na lista de Identity providers, clique em **Test** ao lado do GitHub: o login precisa voltar
   com o seu e-mail ("Your connection works!"). Entre no GitHub antes de testar.
5. Na sua conta do GitHub, deixe o 2FA ligado (Settings → **Password and authentication**).
6. Na mesma lista, se houver **One-time PIN**, remova-o: ele aceita qualquer e-mail que receba o
   código. Times novos trazem no lugar o provedor **Cloudflare** (login com a conta Cloudflare,
   restrito aos membros da conta). Ele pode ficar, porque a aplicação do passo 5.5 aceita só o
   GitHub.

### 5.3 MFA no próprio Access

Não use a regra **Authentication method → mfa** na política. Ela depende de o provedor de login
informar o método usado (claim `amr`), e a Cloudflare só a suporta com Okta, Microsoft Entra ID,
OIDC genérico e SAML genérico. O GitHub não está na lista: com ele, a regra barra todo mundo,
inclusive você.

Use a MFA do próprio Access (**Independent MFA**):

1. Zero Trust → **Access controls** → **Access settings** → **Allow multi-factor authentication
   (MFA)**.
2. Marque **Security key**. Use a mesma chave WebAuthn da conta Cloudflare (workspace#123) e
   cadastre também a reserva.
3. **Authentication duration**: `24h`. É o prazo da MFA, separado da sessão do passo 5.4.
4. Deixe **Use identity provider MFA** desligado.
5. Marque **Apply global MFA settings by default**, para valer em todas as aplicações → **Save**.
6. Cadastre as suas chaves no **App Launcher**: `https://<time>.cloudflareaccess.com` →
   **Account** → **MFA devices** → **Add an MFA device**.

Se essa opção não aparecer no seu plano:

1. Registre isso no PR de correção deste guia.
2. Siga só com o GitHub com 2FA obrigatório. O 2FA fica na conta GitHub, não no Access.

### 5.4 Duração da sessão

O objetivo é que o login pelo GitHub valha por 24 horas: passado esse prazo, o Access pede o
login de novo. É o padrão da Cloudflare, então este passo é uma conferência, e só muda algo se o
valor estiver diferente.

1. Abra Zero Trust → **Access controls** → **Access settings**. É a mesma tela do passo 5.3.
2. Ache o bloco **Set your global session duration** e clique em **Edit**.
3. Na lista, escolha **24 hours** → **Save**.

O Access tem três prazos, e só o primeiro é ajustado aqui:

| Prazo                                    | O que controla                                                     | Onde fica              | Valor                |
| ---------------------------------------- | ------------------------------------------------------------------ | ---------------------- | -------------------- |
| Sessão global (_global session_)         | De quanto em quanto tempo o Access exige o login no GitHub         | Este passo             | `24 hours`           |
| Sessão da aplicação (_Session Duration_) | Validade do cookie em `backoffice.<dominio>` e `preview.<dominio>` | Aplicação do passo 5.5 | `24 hours`, o padrão |
| MFA (_Authentication duration_)          | De quanto em quanto tempo o Access pede a chave de segurança       | Passo 5.3              | `24h`                |

Quando a sessão da aplicação vence e a global ainda vale, o Access renova o acesso sozinho, sem
tela de login. O login no GitHub só volta quando a sessão global vence. Por isso a global não
deve ficar maior que 24 horas.

Para derrubar as sessões abertas antes do prazo (por exemplo, se um computador for perdido):
Zero Trust → **Access controls** → **Applications** → a aplicação → **Edit** → **Revoke
existing tokens**.

### 5.5 Aplicação do Access

1. Crie a política, que é reutilizável: Zero Trust → **Access controls** → **Policies** → **Add
   a policy**:
   - **Policy name** `owner`;
   - **Action** **Allow**;
   - **Include** → **Emails** → `<email-do-dono>`;
   - nenhuma outra regra → **Save**.
2. Zero Trust → **Access controls** → **Applications** → **Create new application** →
   **Self-hosted and private**. Se o formulário pedir um nome, use `orakel-control-plane`.
3. **Add public hostname**, duas vezes: `backoffice.<dominio>` e `preview.<dominio>`. É uma
   aplicação só, com um AUD.
4. Em **Access policies**, adicione a política `owner`.
5. Nos provedores de login, deixe só o **GitHub** e ligue **Apply instant authentication**, que
   pula a tela de escolha do provedor.
6. Mantenha a MFA no padrão global (passo 5.3) e o **Session Duration** em `24 hours`, que é o
   padrão (passo 5.4) → **Create**.
7. `ACCESS_AUD` é a **Application Audience (AUD) Tag**: na lista de Applications → **Edit** →
   **Additional settings**.

## 6. R2: bucket e token de mídia

1. Cloudflare → **Storage & databases** → **R2** → **Overview**. No primeiro uso, conclua o
   checkout que adiciona a assinatura do R2 à conta. Ele pede meio de pagamento, e a franquia
   gratuita cobre 10 GB por mês na classe Standard.
2. **Create bucket**:
   - nome `media-originals`;
   - **Location**: **Automatic**, sem jurisdição;
   - **Default storage class**: **Standard**.
3. No bucket → **Settings**:
   - **Public Development URL** (`r2.dev`) desativada;
   - nenhum domínio em **Custom Domains**.

   O bucket é privado.

4. R2 → **Overview** → **Account Details** → **API Tokens** → **Manage** → **Create Account API
   token**:
   - nome `orakel-media`;
   - permissão **Object Read & Write**, com **Apply to specific buckets only** → só o bucket
     `media-originals`;
   - **TTL** de 90 dias (rotação do §9.2). Anote a data no gestor de senhas;
   - **Client IP Address Filtering**: `<ipv4-da-vps>` **e** `<ipv6-da-vps>`. A VPS pode sair
     pelo IPv6, e sem ele o token falha de forma intermitente.
5. Copie o par na hora, porque o segredo não aparece de novo:
   - `S3_ACCESS_KEY_ID` = Access Key ID;
   - `S3_SECRET_ACCESS_KEY` = Secret Access Key;
   - `S3_ENDPOINT` = `https://<account-id>.r2.cloudflarestorage.com`.

Os buckets `media-<site>` nascem com a infra de cada site (`infra/modules/site/media.tf`).
Quando o primeiro existir, inclua-o neste token, ou crie outro com os dois buckets e troque o
par no arquivo cifrado (9.7).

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
   # SHA do último run verde do workflow Images na main: é a tag da imagem mais recente
   gh run list --repo Orakel-AI-Content/platform --workflow images.yml --branch main \
     --status success --limit 1 --json headSha --jq '.[0].headSha'
   ```

   Nem todo commit da `main` gera imagem: o workflow só roda quando o código do Backoffice ou a
   configuração de produção (`infra/vps/**`) muda.

   Confira na VPS:

   ```sh
   docker pull ghcr.io/orakel-ai-content/backoffice:<sha>
   ```

## 8. Chave do LLM

A chave da Anthropic vem da workspace#126: workspace `producao`, com limite de gasto. Ela vai
no `LLM_API_KEY` do passo 9. Para testar a instalação sem gastar, suba primeiro com
`LLM_MODEL=fixture` e troque depois.

## 9. Valores de produção cifrados

Os valores de produção do Backoffice (variáveis e segredos) moram num único lugar: o
`infra/vps/production.env`, versionado e cifrado com SOPS + age (ADR 0031). Quem lê o repositório
ou baixa a imagem só vê os nomes das variáveis, e os valores aparecem cifrados. Para abrir o
arquivo é preciso uma das duas chaves privadas age:

- **chave da VPS:** fica em `/opt/orakel/age.key`. O deploy a usa para gerar o `.env` da
  instalação a cada versão. A cópia offline fica no gestor de senhas;
- **chave do dono:** fica na sua máquina e serve para editar o arquivo. Ela também tem cópia no
  gestor de senhas.

As chaves públicas ficam no `.sops.yaml` da raiz do repositório e servem só para cifrar.

O `/opt/orakel/.env` da VPS é gerado pelo deploy com os valores decifrados e o `BACKOFFICE_TAG`
da versão. Ninguém o edita à mão, porque o que for editado ali some no próximo deploy. Três
arquivos ficam fora do arquivo cifrado, porque o deploy precisa deles antes de decifrar
qualquer coisa: a chave age da VPS (9.3), o login do GHCR (passo 7.2) e o JSON da credencial do
Tunnel (passo 4).

Numa instalação nova, faça de 9.1 a 9.5 e depois 9.8. Numa VPS que já roda com um `.env` escrito
à mão, faça de 9.1 a 9.4 e depois 9.6. Para reinstalar a VPS com o arquivo cifrado já na `main`,
restaure a chave da VPS do gestor de senhas (9.3) e faça a 9.8.

### 9.1 `sops` e `age` na sua máquina

Na sua máquina (não na VPS):

```sh
# macOS
brew install sops age
# Debian/Ubuntu: age pelo apt; sops pelo binário da release
#   https://github.com/getsops/sops/releases
sudo apt-get install -y age
sops --version    # 3.9 ou mais nova
age --version
```

Na VPS não se instala nada: lá, o `sops` roda pela imagem oficial (9.8 e o deploy).

### 9.2 Chaves age

Gere as duas chaves na sua máquina, no mesmo terminal da 9.3 (ela usa o `$tmp`). O `age-keygen` grava o arquivo com
permissão `600` e mostra a chave pública (`age1...`):

```sh
mkdir -m 700 -p ~/.config/orakel
age-keygen -o ~/.config/orakel/age-dono.key    # Public key: age1... (a do dono)
tmp=$(mktemp -d)
age-keygen -o "$tmp/age-vps.key"               # Public key: age1... (a da VPS)
age-keygen -y ~/.config/orakel/age-dono.key    # repete a pública do dono
age-keygen -y "$tmp/age-vps.key"               # repete a pública da VPS
```

Guarde as duas chaves privadas (o conteúdo de cada arquivo, inclusive a linha
`AGE-SECRET-KEY-...`) no gestor de senhas, como dois itens: `orakel age VPS` e
`orakel age dono`. Essa é a cópia offline. Sem a VPS e sem ela, o arquivo cifrado fica ilegível,
e os valores precisam ser refeitos a partir das fontes (Cloudflare, R2, Postgres) com chaves
novas.

Para o `sops` achar a chave do dono, acrescente ao `~/.zshrc` (ou ao `~/.bashrc`) e abra um
terminal novo:

```sh
export SOPS_AGE_KEY_FILE="$HOME/.config/orakel/age-dono.key"
```

### 9.3 Chave da VPS em `/opt/orakel/age.key`

A pasta da instalação é a do `compose.yaml`, porque o Compose lê o `.env` de lá. Na VPS:

```sh
sudo install -d -m 700 -o orakel -g orakel /opt/orakel
```

Na sua máquina, envie a chave da VPS pelo SSH, sem passar por arquivo temporário na VPS, e apague
a cópia local. No gestor de senhas ela já está guardada (9.2):

```sh
ssh orakel-vps 'umask 077 && cat > /opt/orakel/age.key' < "$tmp/age-vps.key"
ssh orakel-vps 'chmod 600 /opt/orakel/age.key && ls -l /opt/orakel/age.key'
rm -r "$tmp"
```

O `ls` precisa mostrar `-rw-------` e o dono `orakel`. Numa reinstalação, cole a chave do item
`orakel age VPS` do gestor de senhas num arquivo temporário e use os mesmos comandos.

Numa instalação nova, copie também o `compose.yaml` da sua máquina, porque o repositório é
privado. `<pasta-do-platform>`
é a pasta onde você clonou o repositório `platform` (por exemplo, `~/dev/platform`):

```sh
git -C <pasta-do-platform> pull --ff-only origin main
scp <pasta-do-platform>/infra/vps/compose.yaml orakel-vps:/opt/orakel/compose.yaml
```

Toda mudança em `infra/vps/**` gera imagem, então o `compose.yaml` da `main` é o do commit da
imagem mais recente (passo 7.3). Esta cópia só serve à instalação: depois da seção 13, cada
deploy traz o `compose.yaml` da própria versão.

### 9.4 `.sops.yaml`

O `.sops.yaml` na raiz do repositório diz ao `sops` com quais chaves públicas cifrar o
`infra/vps/production.env`. Na raiz do checkout, troque os dois marcadores pelas chaves públicas
da 9.2:

```sh
cd <pasta-do-platform>
cat > .sops.yaml <<'EOF'
creation_rules:
  - path_regex: infra/vps/production\.env$
    age: >-
      <chave-publica-da-vps>,
      <chave-publica-do-dono>
EOF
```

Só as chaves públicas (`age1...`) entram aqui. Rode os comandos do `sops` sempre da raiz do
checkout, porque é dali que ele acha o `.sops.yaml`.

### 9.5 Criar o `infra/vps/production.env`

Numa instalação nova, gere os segredos com caracteres seguros em URL. A senha do Postgres entra
sem escape no `DATABASE_URL`, e cada token interno precisa de 32 caracteres ou mais:

```sh
openssl rand -hex 32    # um valor novo para cada: POSTGRES_PASSWORD, EXPORT_BUILD_TOKEN,
                        # EXPORT_PREVIEW_TOKEN e GENERATOR_TOKEN
```

Abra o arquivo novo no editor. O `sops` cifra ao salvar, e o valor em claro nunca chega ao
disco:

```sh
cd <pasta-do-platform>
EDITOR=nano sops infra/vps/production.env
```

O editor abre com um exemplo. Apague-o e preencha as variáveis da tabela abaixo (9.9), no
formato `NOME=valor`, sem aspas e sem espaços em volta do `=`. O `BACKOFFICE_TAG` não entra,
porque o deploy o grava. Confira e faça o commit direto na `main`:

```sh
grep -c 'ENC\[' infra/vps/production.env       # uma linha por variável
sops decrypt infra/vps/production.env | cut -d= -f1    # só os nomes
git switch main && git pull --ff-only origin main
git add .sops.yaml infra/vps/production.env
git commit -m 'chore(infra): cria os valores de produção cifrados'
git push origin main
```

O push muda `infra/vps/**`, então gera imagem e deploy, como qualquer mudança de valor (9.7).
Na primeira instalação, o deploy automático ainda não existe: siga para a 9.8.

### 9.6 Migrar o `.env` atual

Numa VPS que já roda com um `.env` escrito à mão, os valores passam dele para o arquivo cifrado.
Na raiz do checkout, na sua máquina, leia o `.env` da VPS sem o `BACKOFFICE_TAG` e cifre direto
do SSH. O valor em claro não é gravado na sua máquina:

```sh
cd <pasta-do-platform>
git switch main && git pull --ff-only origin main
ssh orakel-vps "grep -v '^BACKOFFICE_TAG=' /opt/orakel/.env" |
  sops encrypt --filename-override infra/vps/production.env \
    --input-type dotenv --output-type dotenv /dev/stdin > infra/vps/production.env
```

Confira que o arquivo cifrado tem os mesmos valores da VPS, sem mostrar nenhum deles, e que
tem as variáveis da tabela (9.9):

```sh
cmp -s <(sops decrypt infra/vps/production.env) \
  <(ssh orakel-vps "grep -v '^BACKOFFICE_TAG=' /opt/orakel/.env") && echo iguais
sops decrypt infra/vps/production.env | cut -d= -f1    # só os nomes
```

A primeira linha precisa imprimir `iguais`. Se não imprimir, apague o arquivo e repita a
migração. Depois faça o commit direto na `main`:

```sh
git add .sops.yaml infra/vps/production.env
git commit -m 'chore(infra): migra os valores de produção para o arquivo cifrado'
git push origin main
```

O `/opt/orakel/.env` da VPS fica onde está. A partir de agora o deploy o gera de novo a cada
versão, então não o edite mais. Por fim, acabe com as cópias mantidas à mão:

- apague o `.env.prod` da raiz do checkout, se existir: `rm -f <pasta-do-platform>/.env.prod`;
- apague do gestor de senhas os itens com valores do `.env` (tokens internos, senha do
  Postgres, chaves do R2, da Anthropic e da Cloudflare). O gestor fica só com as duas chaves age
  (9.2) e as datas de rotação (seção 12).

### 9.7 Mudar um valor

Acrescentar, alterar ou remover um valor não usa SSH. É um commit do arquivo cifrado na `main`,
que vira um deploy comum, com a conferência, a volta automática e o aviso de qualquer deploy
(13.5 e 13.7). Na raiz do checkout:

```sh
cd <pasta-do-platform>
git switch main && git pull --ff-only origin main
EDITOR=nano sops infra/vps/production.env    # edite, salve e feche
git diff --stat infra/vps/production.env
git commit -m 'chore(infra): <o que mudou, sem o valor>' infra/vps/production.env
git push origin main
```

O diff mostra quais variáveis mudaram, nunca os valores. Na mensagem do commit, cite só o nome da
variável. Acompanhe o run do `Deploy`, que chega pelo aviso (13.5):

```sh
gh run list --repo Orakel-AI-Content/platform --workflow deploy.yml --limit 1 \
  --json headSha,conclusion,url
```

O `headSha` precisa ser o do seu commit e a `conclusion`, `success`. Se o valor novo deixar o
Backoffice doente, a versão é revertida sozinha e o aviso chega. Corrija com outro commit do
arquivo (13.7).

### 9.8 `.env` da instalação

Só na primeira subida (seção 10), antes de existir o deploy automático, e numa reinstalação: o
`.env` é gerado à mão, na VPS, do mesmo jeito que o deploy faz. Envie o arquivo cifrado. Ele não
tem nenhum valor em claro:

```sh
scp <pasta-do-platform>/infra/vps/production.env orakel-vps:/opt/orakel/production.env
```

Na VPS, decifre com a imagem oficial do `sops` e acrescente o `BACKOFFICE_TAG` do passo 7.3:

```sh
cd /opt/orakel
umask 077
docker run --rm \
  -v /opt/orakel/age.key:/age.key:ro -e SOPS_AGE_KEY_FILE=/age.key \
  -v /opt/orakel/production.env:/production.env:ro \
  ghcr.io/getsops/sops:v3.13.3@sha256:857f5a151ac0b2bfc55c1e4e5581d66fb8e268e4d106b38e74191f3bac9d58ea \
  decrypt /production.env > .env
echo 'BACKOFFICE_TAG=<sha>' >> .env
rm production.env
ls -l .env    # -rw------- orakel
```

Depois da seção 13, o deploy refaz o `.env` a cada versão, e este passo não se repete.

### 9.9 Variáveis

O arquivo cifrado precisa ter estas variáveis. A tabela é a referência do conteúdo, e os valores
ficam só no arquivo:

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
| `LLM_API_KEY`                  | Passo 8 (90 dias)                                                     |
| `CLOUDFLARE_ACCOUNT_ID`        | Passo 3.6: Account ID, 32 caracteres hexadecimais                     |
| `CLOUDFLARE_ZONE_READ_TOKEN`   | Passo 3.7 (90 dias)                                                   |

- **Obrigatórias no compose:** as 16 primeiras são `:?` no `compose.yaml`. Sem uma delas, o
  Compose não sobe nada, porque interpola o arquivo inteiro, inclusive o `build-runner`.
- **`BACKOFFICE_TAG`:** fica fora do arquivo. O deploy a grava no `.env` com o SHA da versão (e
  a 9.8, à mão). Ela escolhe a imagem.
- **`LLM_API_KEY`:** não é `:?`, mas sem ela o `env.ts` recusa o boot, a não ser com
  `LLM_MODEL=fixture`, que gera sem LLM, só para testar a instalação.
- **`CLOUDFLARE_ACCOUNT_ID` e `CLOUDFLARE_ZONE_READ_TOKEN`:** também não são `:?`, mas com
  `DEPLOY_TARGET=cloudflare` o `backoffice-worker` as valida ao subir e não sobe sem elas.
- **Opcionais, com padrão de produção certo:** `POSTGRES_DB` (`orakel`), `IMAGE_REGISTRY`,
  `BUILD_WINDOW_SECONDS` (60), `PUBLISH_DAILY_LIMIT` (10) e `LLM_MODEL`. `SENTRY_DSN` e
  `HEARTBEAT_BASE_URL` vazias desligam os erros e os heartbeats.
- **Sem cópia fora do arquivo:** nenhum desses valores é guardado em outro lugar, nem no gestor
  de senhas. Perdeu um? Decifre o arquivo com a chave do dono (`sops decrypt`). Só as chaves age
  têm cópia offline (9.2).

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
aparece como **Healthy** em **Networking** → **Tunnels** (antes, Zero Trust → Networks →
Tunnels).

Os containers voltam sozinhos depois de um reboot (`restart: unless-stopped`). Confira uma vez
com `sudo reboot`, seguido de `docker compose ps` depois que a VPS voltar.

### 10.1 Conta do dono no Backoffice

O Backoffice só libera quem está na tabela `users` com um papel. Num banco novo não há ninguém:
depois do login no Access, a tela mostra "Sem acesso. Sua identidade não tem acesso ao
Backoffice". Isso é esperado na primeira subida.

O comando próprio para criar a conta fica para a workspace#110. Até lá, crie-a direto no
Postgres, na VPS. Troque `<email-do-dono>` pelo e-mail da política `owner` (passo 5.5), em
minúsculas:

```sh
cd /opt/orakel
docker compose exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL'
WITH u AS (
  INSERT INTO users (email, name)
  VALUES ('<email-do-dono>', 'Owner')
  ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name
  RETURNING id
)
INSERT INTO user_roles (user_id, role)
SELECT id, 'admin' FROM u
ON CONFLICT DO NOTHING;

SELECT u.email, r.role FROM users u JOIN user_roles r ON r.user_id = u.id;
SQL
```

- **Saída esperada:** `INSERT 0 1` e uma linha com o e-mail e o papel `admin`. Depois, recarregue
  `https://backoffice.<dominio>`.
- **`-T`:** é obrigatório. Sem ele, o `exec` responde `cannot attach stdin to a TTY-enabled
container`, e nada é gravado.
- **Papel `admin`:** reúne todas as permissões (configurar sites, escrever, revisar, publicar e
  operar). O comando pode ser repetido sem duplicar a conta.
- **Continua "Sem acesso"?** O e-mail gravado não é o que o Access envia. O GitHub repassa o
  e-mail primário da conta. Confira qual apareceu no seu login em Zero Trust → **Insights** →
  **Logs** → **Access authentication logs** e repita o comando com ele.

## 11. Conferência

Cada item corresponde a um critério de aceite da workspace#107.

**Sem login, o navegador cai no Access** (critério 1). Numa janela anônima, abra
`https://backoffice.<dominio>`: aparece a tela de login do Access. Pelo terminal:

```sh
curl -sI https://backoffice.<dominio>/ | grep -i '^location'
# location: https://<time>.cloudflareaccess.com/cdn-cgi/access/login/...
```

**Outro e-mail é negado** (critério 2). Numa janela anônima, entre com outra conta do GitHub. O
Access mostra "That account does not have access", e o Backoffice não aparece. Em Zero Trust →
**Insights** → **Logs** → **Access authentication logs**, a tentativa aparece como negada.

**Nenhum endereço contorna a autenticação** (critério 3):

1. As rotas internas respondem 404 pelo hostname público. Sem sessão, o Access responde antes
   do ingress, e o `curl` só veria o redirecionamento acima. Por isso, autentique-se primeiro:

   ```sh
   cloudflared access login https://backoffice.<dominio>     # login no navegador, com o dono
   for p in /api/internal/x /api/export/x /api/health; do
     printf '%s ' "$p"
     cloudflared access curl "https://backoffice.<dominio>$p" -s -o /dev/null -w '%{http_code}\n'
   done
   # /api/internal/x 404 · /api/export/x 404 · /api/health 200
   ```

2. Nenhuma porta da VPS responde ao Backoffice. De fora da VPS, nos dois IPs:

   ```sh
   nmap -Pn -p- <ipv4-da-vps>            # só a 22 aberta (e 80 e 443, com outros sites na VPS)
   nmap -6 -Pn -p- <ipv6-da-vps>         # idem (precisa de IPv6 na sua rede)
   curl -m 5 http://<ipv4-da-vps>:3000/  # sem resposta (timeout): painel do Easypanel bloqueado
   ```

   Com 80 e 443 abertas, confira que o Traefik não entrega o Backoffice nem a prévia pelo IP. A
   resposta não pode ser o redirecionamento do Access nem uma página do Backoffice:

   ```sh
   curl -m 5 -skI https://<ipv4-da-vps>/ -H 'Host: backoffice.<dominio>' | head -1    # 404
   curl -m 5 -skI https://<ipv4-da-vps>/ -H 'Host: preview.<dominio>' | head -1       # 404
   ```

   Numa VPS só do Backoffice, o `curl -m 5 -k https://<ipv4-da-vps>/` nem responde (timeout).

   E na VPS, nenhum container do compose escutando no host. As portas 80, 443, 3000, 2377 e 7946
   são do Easypanel e do Swarm:

   ```sh
   sudo ss -tlnp | grep -v sshd          # só as portas do Easypanel e do Swarm
   docker compose ps --format '{{.Name}} {{.Ports}}'   # coluna de portas vazia
   ```

3. `preview.<dominio>` passa pelo mesmo Access: repita o `curl -sI` do critério 1 com ele. Até
   a seção reservada, depois do login ele responde erro do Tunnel, porque a prévia ainda não
   existe.

Usar o Backoffice depois do login depende da conta do dono, criada no passo 10.1.

## 12. Registro do que foi criado

Anote no gestor de senhas a data de criação e a de rotação de cada item (§9.2). Os valores do
R2, da Cloudflare, da Anthropic, dos tokens internos e do Postgres ficam só no arquivo cifrado
(seção 9): deles, o gestor guarda só as datas. As chaves age são a única cópia offline.

| Item                                       | Rotação             |
| ------------------------------------------ | ------------------- |
| Senha de root (hPanel) e senha do `orakel` | anual               |
| Admin do Easypanel (senha e 2FA)           | anual               |
| Chave SSH `orakel_vps`                     | em troca de máquina |
| Chaves age da VPS e do dono (9.2)          | em troca de máquina |
| Chave de deploy `orakel_deploy` (13.4)     | anual               |
| `cert.pem` e credencial do Tunnel          | em troca de máquina |
| OAuth App do GitHub (Client secret)        | anual               |
| Token R2 `orakel-media`                    | 90 dias             |
| Token `orakel-zone-read`                   | 90 dias             |
| PAT `orakel-vps-ghcr`                      | 12 meses            |
| Chave da Anthropic                         | 90 dias             |
| Tokens internos e senha do Postgres        | 12 meses            |

## 13. Deploy automático

Depois desta seção, toda versão nova chega sozinha à VPS (ADR 0030). Cada merge na `main` que
altera o Backoffice ou a configuração de produção (`infra/vps/**`) gera imagens no `images.yml`.
Quando ele termina com sucesso, o `deploy.yml` entra na VPS por SSH com a chave de deploy e
envia só o SHA do commit. Na VPS, o `bootstrap.sh` baixa a imagem `backoffice:<sha>`, extrai
dela o `compose.yaml` e o `deploy.sh` do mesmo commit e troca a versão. Merge só de
documentação não gera imagem, então não gera deploy nem aviso.

A troca roda em duas fases. Primeiro sobem o `backoffice-migrate`, que aplica as migrações, e o
resto do Backoffice. Depois sobem o `build-runner` e o `docker-socket-proxy`, que esperam o
build de site em andamento terminar. Só são tocados os serviços do projeto Compose `orakel` que
já existem, então os sites do Easypanel não são afetados.

A instalação é feita uma vez, depois da seção 11, com o Backoffice já no ar. Pré-requisitos:
o firewall com a porta 22 aberta a **Qualquer lugar** (passo 2.9), o `orakel` no grupo `docker`
(passo 2.7) e o login do GHCR feito com o usuário `orakel` (passo 7.2).

### 13.1 Chave de deploy

1. Na sua máquina, gere um par só para o deploy, sem senha (o runner não tem como digitá-la) e
   diferente da chave administrativa do passo 2.4:

   ```sh
   ssh-keygen -t ed25519 -N '' -C orakel-deploy -f ~/.ssh/orakel_deploy
   ```

2. A chave privada vai para o GitHub no passo 13.4 e depois sai da sua máquina. Não a use para
   mais nada.

### 13.2 Bootstrap na VPS

O `bootstrap.sh` é o único script do deploy instalado na VPS. O resto vem da imagem de cada
versão. Fica fora do `/opt/orakel` e pertence ao root, para que nada que o deploy extrai possa
alterá-lo.

1. Na sua máquina, com o checkout da `main` atualizado, envie o script:

   ```sh
   git -C <pasta-do-platform> pull --ff-only origin main
   scp <pasta-do-platform>/infra/vps/deploy/bootstrap.sh orakel-vps:/tmp/orakel-deploy
   ```

2. Na VPS, instale-o:

   ```sh
   sudo install -m 755 -o root -g root /tmp/orakel-deploy /usr/local/bin/orakel-deploy
   rm /tmp/orakel-deploy
   ```

Se o `infra/vps/deploy/bootstrap.sh` mudar no repositório, repita os dois comandos. O
`deploy.sh` e o `compose.yaml` não precisam disso, porque vêm sempre da imagem.

### 13.3 Chave restrita no `authorized_keys`

1. Na sua máquina, acrescente a chave pública ao `authorized_keys` do `orakel`, presa ao
   bootstrap:

   ```sh
   printf 'restrict,command="/usr/local/bin/orakel-deploy" %s\n' "$(cat ~/.ssh/orakel_deploy.pub)" |
     ssh orakel-vps 'cat >> ~/.ssh/authorized_keys'
   ssh orakel-vps 'tail -n 1 ~/.ssh/authorized_keys'
   ```

   A última linha precisa começar com `restrict,command="/usr/local/bin/orakel-deploy"`, seguida
   da chave `ssh-ed25519`. O `restrict` corta shell, PTY e encaminhamento de porta, de agente e
   de X11. O `command=` faz todo login com essa chave rodar o bootstrap, que só aceita um SHA de
   40 caracteres hexadecimais.

2. Confira que a chave não abre shell. Os dois comandos precisam falhar com
   `deploy: pedido recusado: envie só o SHA do commit (40 caracteres de 0-9a-f)`:

   ```sh
   ssh -i ~/.ssh/orakel_deploy -o IdentitiesOnly=yes orakel@<ipv4-da-vps>
   ssh -i ~/.ssh/orakel_deploy -o IdentitiesOnly=yes orakel@<ipv4-da-vps> 'id'
   ```

3. Teste a cadeia inteira com o SHA da imagem mais recente (passo 7.3). Isso já faz um deploy
   de verdade, então use uma versão que você aceita no ar:

   ```sh
   ssh -i ~/.ssh/orakel_deploy -o IdentitiesOnly=yes orakel@<ipv4-da-vps> '<sha>'
   ```

   A saída termina com o `docker compose ps -a` e `deploy: <sha> no ar`. A imagem precisa ser
   de um commit que já tem o `infra/vps/deploy/`. Uma imagem anterior falha com
   `a imagem ... não tem o deploy/deploy.sh (anterior ao deploy automático)` e não muda nada.

### 13.4 Environment `production` e secrets

Os secrets ficam no Environment `production`, visível só para o job do `deploy.yml`. Nenhum
outro workflow tem segredo (`.claude/rules/ci.md`).

1. GitHub → repositório `platform` → **Settings** → **Environments** → **New environment** →
   nome `production` → **Configure environment**:
   - **Deployment branches and tags**: **Selected branches and tags** → **Add deployment branch
     or tag rule** → `main`. Assim só jobs da `main` leem os secrets;
   - sem **Required reviewers** e sem **Wait timer**: qualquer um dos dois trava o deploy
     automático esperando alguém.
2. Monte o `known_hosts` a partir da chave do servidor, lida pela sua sessão administrativa, que
   já é confiável. Assim o runner não confia no primeiro acesso:

   ```sh
   ssh orakel-vps 'cat /etc/ssh/ssh_host_ed25519_key.pub' |
     awk '{print "<ipv4-da-vps>", $1, $2}' > /tmp/orakel_known_hosts
   cat /tmp/orakel_known_hosts    # <ipv4-da-vps> ssh-ed25519 AAAA...
   ```

3. Grave os três secrets que o `deploy.yml` usa, com os nomes exatos:

   | Secret               | Valor                                 |
   | -------------------- | ------------------------------------- |
   | `DEPLOY_SSH_KEY`     | Conteúdo de `~/.ssh/orakel_deploy`    |
   | `DEPLOY_HOST`        | `<ipv4-da-vps>`                       |
   | `DEPLOY_KNOWN_HOSTS` | Conteúdo de `/tmp/orakel_known_hosts` |

   Pela interface, em **Environment secrets** → **Add environment secret**, ou pelo terminal:

   ```sh
   repo=Orakel-AI-Content/platform
   gh secret set DEPLOY_SSH_KEY --repo "$repo" --env production < ~/.ssh/orakel_deploy
   gh secret set DEPLOY_HOST --repo "$repo" --env production --body '<ipv4-da-vps>'
   gh secret set DEPLOY_KNOWN_HOSTS --repo "$repo" --env production < /tmp/orakel_known_hosts
   gh secret list --repo "$repo" --env production    # os três nomes
   ```

   O `DEPLOY_HOST` é o IPv4, e não um hostname: o `known_hosts` acima foi gerado para ele.

4. Apague a chave privada e o arquivo temporário. Fica só a pública:

   ```sh
   rm ~/.ssh/orakel_deploy /tmp/orakel_known_hosts
   ```

**Trocar a chave** (rotação, ou suspeita de vazamento): gere um par novo (13.1), troque a linha
no `authorized_keys` do `orakel` (13.3) e o secret `DEPLOY_SSH_KEY` (13.4). Quem tem a chave
vazada só consegue implantar uma versão que o CI já publicou: ela não dá shell, não lê o `.env`
e não altera o compose (ADR 0030).

### 13.5 Aviso a cada deploy

O aviso é a notificação nativa do GitHub sobre o run do `deploy.yml`. Ela chega a quem fez o
merge, então o merge na `main` precisa ser feito pelo dono. Por padrão, o GitHub só avisa das
falhas.

1. GitHub → foto do perfil → **Settings** → **Notifications** → **System** → **Actions**.
2. Marque **Email** (e, se quiser, **On GitHub**).
3. Desmarque **Only notify for failed workflows**. Agora todo run avisa, inclusive os que dão
   certo.

O e-mail traz o nome do workflow (`Deploy`), o commit e o resultado. O resumo do run (a página
do run, bloco **Deploy do Backoffice**) mostra a versão com o link do commit e um destes
resultados:

| Resultado no resumo                                                 | Run      | O que significa                                    |
| ------------------------------------------------------------------- | -------- | -------------------------------------------------- |
| `no ar`                                                             | verde    | A versão nova está no ar                           |
| `barrada no ensaio do perfil production; nada foi trocado na VPS`   | vermelho | O compose da versão não sobe nem no runner (13.7)  |
| `barrada: nada foi trocado na VPS`                                  | vermelho | A versão não fecha com os valores cifrados (13.7)  |
| `revertida: a versão subiu, não ficou saudável e a anterior voltou` | vermelho | A anterior está no ar de novo, sem ação sua (13.7) |
| `falhou (...)`                                                      | vermelho | Outra falha, inclusive a da própria volta (13.7)   |
| `não executado (falha antes da conexão)`                            | vermelho | O job não chegou a entrar na VPS                   |

Barrada e revertida trazem também a linha **Motivo**. A revertida traz ainda a **Versão que
voltou**.

### 13.6 Conferência do primeiro deploy

Cada item corresponde a um critério de aceite da workspace#131. Faça no primeiro merge que muda
o Backoffice depois do passo 13.5.

Antes do merge, anote a versão em uso e deixe dois laços rodando na sua máquina, um para o
Backoffice e um para cada outro site da VPS, se houver:

```sh
ssh orakel-vps "grep '^BACKOFFICE_TAG=' /opt/orakel/.env"
cloudflared access login https://backoffice.<dominio>
while sleep 5; do
  printf '%s ' "$(date +%T)"
  cloudflared access curl https://backoffice.<dominio>/api/health -s -o /dev/null -m 5 \
    -w '%{http_code}\n'
done
```

```sh
while sleep 5; do
  printf '%s ' "$(date +%T)"
  curl -s -o /dev/null -m 5 -w '%{http_code}\n' https://<outro-site>/
done
```

**A versão chega ao ar sem ação manual** (critério 1). Faça o merge e não faça mais nada. Em
até 15 minutos depois de o `Images` terminar, o run do `Deploy` termina com sucesso:

```sh
gh run list --repo Orakel-AI-Content/platform --workflow deploy.yml --limit 1 \
  --json headSha,conclusion,createdAt,updatedAt
ssh orakel-vps "grep '^BACKOFFICE_TAG=' /opt/orakel/.env && docker compose -f /opt/orakel/compose.yaml ps -a"
```

O `headSha` do run é o `BACKOFFICE_TAG` da VPS, e o `ps -a` fica como na seção 10.

**O aviso chega** (critério 7). O e-mail do run chega com o resultado, e o resumo do run mostra
a versão e `no ar`.

**Fora do ar por no máximo 1 minuto** (critério 5). No laço do Backoffice, as respostas
diferentes de `200` somam no máximo 1 minuto (12 linhas seguidas).

**Os outros sites seguem no ar** (critério 6). No laço de cada outro site, nenhuma resposta muda
durante o deploy.

**Os dados continuam e a versão nova aparece** (critério 8). Abra o Backoffice: o que existia
antes continua lá, e a mudança do merge aparece.

**Mudança só na configuração de produção** (critério 2). No primeiro merge que muda só
`infra/vps/**`, o `Images` e o `Deploy` rodam, e o `/opt/orakel/compose.yaml` da VPS passa a
ser o do commit.

**Merge só de documentação** (critério 3). No primeiro merge que muda só `docs/`, nem o
`Images` nem o `Deploy` rodam, e nenhum aviso chega:

```sh
gh run list --repo Orakel-AI-Content/platform --commit <sha-do-merge>    # vazio
```

**Build de site em andamento** (critério 4). Só se aplica depois que o `build-runner` estiver
instalado (seção reservada, workspace#108). Faça o merge com um build em andamento: o build
termina com sucesso, e o `build-runner` troca de versão logo depois. O Backoffice troca antes,
sem esperar.

### 13.7 Versão barrada ou revertida

Uma versão com problema não fica no ar à espera do dono: ou ela é barrada antes da troca, ou
ela é revertida e a anterior volta sozinha. A exceção é a própria volta falhar (recuperação, no
fim desta seção). Nos dois casos, o run do `Deploy` fica vermelho e o aviso chega (13.5). O
motivo está no resumo do run. O log completo sai assim:

```sh
gh run list --repo Orakel-AI-Content/platform --workflow deploy.yml --limit 3
gh run view <id-do-run> --repo Orakel-AI-Content/platform --log-failed
```

**Barrada.** A versão não chegou a subir. O `.env`, o `/opt/orakel/compose.yaml` e os serviços
seguem como estavam, e a versão anterior continua no ar. A barrada acontece em dois pontos:

- **No ensaio** (job `Ensaiar o perfil production`, no runner, antes do SSH): o Compose recusou
  criar ou iniciar algum serviço do perfil `production` do commit. O motivo é a última linha
  `rehearse:`, e o resumo traz as últimas linhas do ensaio. O problema está no
  `infra/vps/compose.yaml` do commit, e não na VPS;
- **Na VPS** (job `Implantar na VPS`, antes da troca): o arquivo cifrado da versão não decifra,
  ou a versão pede algo que o `.env` gerado dele não tem, ou tem com valor inválido. O deploy
  monta esse `.env` num temporário e confere tudo contra ele, e o `.env` da VPS só muda depois.
  O motivo diz qual passo barrou:

  | Motivo                                                           | O que houve                                                                                                                                                        |
  | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
  | `production.env ausente em <sha>`                                | A imagem do commit não traz o `infra/vps/production.env` (9.5 ou 9.6 não chegou à `main`)                                                                          |
  | `/opt/orakel/age.key ausente`                                    | A chave da VPS não está no lugar (9.3)                                                                                                                             |
  | `não consegui decifrar o production.env de <sha> ...`            | O `sops` não decifrou o arquivo: chave errada, arquivo não cifrado para a chave pública da VPS (9.4) ou imagem do `sops` que não baixou. A mensagem dele vem antes |
  | `compose inválido com o production.env de <sha> ...`             | O `compose.yaml` da versão usa uma variável que o arquivo cifrado não define. O nome está na mensagem do Compose logo acima, no log                                |
  | `o production.env de <sha> não atende ao ambiente de <serviços>` | A conferência do ambiente de cada serviço achou variáveis ausentes ou inválidas. O log lista, por serviço, o nome e o problema de cada uma, nunca o valor          |

**Revertida.** A versão subiu, mas não ficou saudável dentro do prazo, e o `deploy.sh` voltou à
anterior sem ação sua: devolveu o `.env` anterior inteiro (valores e `BACKOFFICE_TAG`) e subiu os serviços com o
`/opt/orakel/compose.yaml`, que ainda é o da anterior. Os dados ficam: a volta só roda `up`, e as
migrações que a versão nova aplicou são só aditivas, então a anterior funciona com o banco já
migrado. Da troca até a anterior de volta são no máximo 5 minutos. O começo do motivo diz o que
falhou:

| Motivo começa com | O que falhou                                                                                  |
| ----------------- | --------------------------------------------------------------------------------------------- |
| `up:`             | Os serviços do Backoffice (ou o `build-runner`) não ficaram prontos no prazo                  |
| `sonda:`          | O `backoffice-worker` não processou a sonda do processamento em segundo plano                 |
| `reinício:`       | Na janela de 60 s depois da subida, um container reiniciou, saiu ou deixou de estar `healthy` |

Os containers da versão nova já foram trocados pelos da anterior, então o `docker compose logs`
da VPS mostra a anterior. A saída da versão nova (o `up`, a sonda, o retrato dos containers) está
no log do run. A versão revertida não é tentada de novo sozinha.

**Tentar de novo.** O `deploy.yml` nunca repete sozinho. Há dois caminhos, o novo merge e o
push do arquivo cifrado:

| Caso                                                             | Como tentar de novo                                                                                                         |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Barrada no ensaio                                                | Corrija o `infra/vps/compose.yaml` e faça um **novo merge**. O mesmo commit seria barrado de novo                           |
| Barrada na VPS por variável faltando ou inválida                 | Acrescente (ou corrija) no arquivo cifrado as variáveis listadas no log e faça **push** (9.7, `.env.example`)               |
| Barrada na VPS porque o arquivo cifrado não decifra              | Chave da VPS ausente ou errada: corrija a 9.3 e use o **Re-run**. Arquivo sem a chave da VPS: corrija a 9.4 e faça **push** |
| Revertida por um defeito no código ou no compose                 | Corrija e faça um **novo merge**                                                                                            |
| Revertida por um valor que passa na conferência mas não funciona | Corrija o valor no arquivo cifrado e faça **push** (9.7). Credencial recusada, por exemplo                                  |

O push do arquivo cifrado é um commit na `main` que muda `infra/vps/**`, então gera imagem e um
deploy novo, sem novo merge de código. Esse deploy leva o código da versão barrada ou revertida
(que já está na `main`) com o valor novo, e é ele que entra no ar. Não use o **Re-run** para
isso: ele implanta de novo o mesmo SHA, com o arquivo cifrado daquele commit, e falharia do
mesmo jeito. Não
edite o `.env` da VPS: o próximo deploy o refaz a partir do arquivo cifrado.

Nas outras falhas (abaixo), o **Re-run** implanta de novo o mesmo SHA, sem novo merge: na
página do run, **Re-run jobs** → **Re-run failed jobs**, ou pelo terminal:

```sh
gh run rerun <id-do-run> --repo Orakel-AI-Content/platform --failed
```

Só use o Re-run num run da versão mais recente. Num run antigo, ele implantaria uma versão que
já foi substituída.

**Outras falhas.** O resumo diz `falhou (...)` ou `não executado (...)`. As mensagens do
bootstrap e do `deploy.sh` começam com `deploy:`:

| Mensagem                                 | O que houve                                                                     | O que fazer                                                            |
| ---------------------------------------- | ------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Falha no `ssh`, sem linha `deploy:`      | Secret errado, porta 22 fechada ou chave do servidor diferente do `known_hosts` | Confira os passos 2.9 e 13.4. Reinstalou a VPS? Refaça o `known_hosts` |
| `não consegui baixar ...`                | Login do GHCR vencido ou imagem inexistente                                     | Refaça o passo 7.2 com um PAT novo e use o Re-run                      |
| `... a volta a <sha> também falhou ...`  | A versão nova não ficou saudável, e a anterior também não subiu                 | Recuperação (abaixo)                                                   |
| `... não há versão anterior para voltar` | Não havia versão anterior registrada no `.env`                                  | Recuperação (abaixo)                                                   |
| `... da versão anterior está ausente`    | Falta o `/opt/orakel/compose.yaml` da anterior                                  | Recuperação (abaixo)                                                   |

**Recuperação: quando a própria volta automática falha.** Só nesses casos, volte à mão pela
versão do último deploy que deu certo. Em qualquer outro, a volta automática já fez isso. Na sua
máquina, descubra o SHA dela (é também o `<sha>` da mensagem `a volta a <sha> também falhou`):

```sh
gh run list --repo Orakel-AI-Content/platform --workflow deploy.yml --status success \
  --limit 1 --json headSha --jq '.[0].headSha'
```

Na VPS, rode o bootstrap com esse SHA. É o mesmo caminho do deploy, com o compose daquela
versão:

```sh
SSH_ORIGINAL_COMMAND=<sha-anterior> /usr/local/bin/orakel-deploy
```

Se o bootstrap não serve (a versão anterior é de antes do deploy automático, e a mensagem diz
`anterior ao deploy automático`, ou o próprio bootstrap está quebrado), troque a versão
diretamente. O `/opt/orakel/compose.yaml` continua o do último deploy que deu certo, porque o
`deploy.sh` só o troca no fim. Na VPS:

```sh
cd /opt/orakel
sed -i 's/^BACKOFFICE_TAG=.*/BACKOFFICE_TAG=<sha-anterior>/' .env
docker compose --profile production config --quiet
docker compose --profile production up -d --wait postgres backoffice-migrate backoffice-web \
  backoffice-worker cloudflared
docker compose ps -a
```

Se o `compose.yaml` também precisar voltar, ele sai do Git, na sua máquina:
`git -C <pasta-do-platform> show <sha-anterior>:infra/vps/compose.yaml`, enviado por `scp` para
`orakel-vps:/opt/orakel/compose.yaml`.

**Disco.** Cada versão implantada deixa uma pasta pequena em `/opt/orakel/releases/<sha>/`.
Pode apagar as antigas. As imagens antigas saem pelo **Docker Cleanup** do Easypanel (passo
2.8).

## build-runner e prévia (na #108)

Reservada. A #108 acrescenta aqui:

- o `build-runner`, o `docker-socket-proxy` e a prévia (`blog-preview`);
- os buckets `build-cache`, `backups` e `tofu-state`;
- os tokens de deploy, de leitura de zona e de infra (`CLOUDFLARE_*`, `TOFU_STATE_*`, `INFRA_*`);
- o `GITHUB_RELEASE_TOKEN` e o `DOCKER_SOCKET_GID` (gid do grupo `docker` na VPS);
- a conferência deles.
