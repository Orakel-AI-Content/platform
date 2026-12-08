# Backoffice na VPS Hostinger: instalação

Consulte para instalar ou reinstalar o Backoffice de produção na VPS da Hostinger, atrás do
Cloudflare Tunnel e do Access. A instalação é feita uma vez, à mão, na ordem das seções. Depois
dela, as versões novas chegam sozinhas, e a operação do dia a dia está no
[`deploy.md`](deploy.md): publicar, mudar um valor de produção, versão barrada ou revertida e
rollback.

Divergiu do que está aqui? Corrija este guia por PR.

## Como ler este guia

- **Quem executa:** o dono. Todos os passos pedem painéis, chaves privadas ou `sudo` na VPS.
- **Onde rodar cada comando:** todo bloco de código vem depois de uma frase que diz se é **na
  sua máquina** ou **na VPS**.
- **Ordem:** as seções dependem das anteriores. A seção 13 só funciona depois da 9 e da 10.
- **Nomes de menu:** o hPanel, o Easypanel e a Cloudflare mudam os rótulos com o tempo. Se um
  caminho não bater, procure pelo nome em negrito.

**Marcadores nos comandos.** Nenhum valor real vai para o Git:

| Marcador                         | Valor                                           |
| -------------------------------- | ----------------------------------------------- |
| `<dominio>`                      | domínio do control plane                        |
| `<ipv4-da-vps>`, `<ipv6-da-vps>` | IPs públicos da VPS, que também são os de saída |
| `<email-do-dono>`                | e-mail de quem usa o Backoffice                 |
| `<time>`                         | nome do time no Zero Trust                      |
| `<usuario-github>`               | seu usuário no GitHub                           |
| `<platform>`                     | pasta do checkout deste repositório             |
| `<sha>`                          | SHA completo de um commit (40 caracteres)       |

**O que sobe:** `postgres`, `backoffice-migrate`, `backoffice-web`, `backoffice-worker` e
`cloudflared` (`infra/vps/compose.yaml`). O `build-runner`, o `docker-socket-proxy` e a prévia
sobem na seção 15, e o motor de geração (`generator`), na seção 16.

**Regras de exposição** (`05-infra-e-operacao.md` do workspace, §9.1 e §9.2):

- nenhuma porta de entrada além do SSH (e de 80 e 443, se a VPS também hospedar outros sites
  pelo Easypanel);
- todo hostname atrás do Access;
- todo token restrito ao IP da VPS e com expiração.

## 0. Mapa dos recursos

| Recurso                                    | Onde                           | Para quê                                            | Seção   |
| ------------------------------------------ | ------------------------------ | --------------------------------------------------- | ------- |
| VPS (Ubuntu 24.04 + Easypanel)             | Hostinger (hPanel)             | Roda o compose                                      | 2       |
| Chave SSH e usuário `orakel`               | Sua máquina e VPS              | Acesso administrativo, sem senha                    | 2.4–2.5 |
| Usuário admin do Easypanel                 | Easypanel, pelo túnel SSH      | Acompanhar a VPS e limpar o Docker                  | 2.8     |
| Firewall da VPS                            | hPanel                         | Só entram o SSH e, se houver outros sites, 80 e 443 | 2.9     |
| Zona `<dominio>`                           | Cloudflare + Registro.br       | DNS de `backoffice.*` e `preview.*`                 | 3.1     |
| Token de leitura de zona                   | Cloudflare                     | O worker confere a zona dos sites                   | 3.3     |
| Tunnel `orakel-control-plane`              | Cloudflare                     | Liga a VPS à Cloudflare sem porta aberta            | 4       |
| Time do Zero Trust, login e MFA            | Cloudflare Zero Trust + GitHub | Quem entra e como                                   | 5       |
| Bucket `media-originals` e token R2        | Cloudflare R2                  | Originais das imagens                               | 6       |
| PAT `read:packages`                        | GitHub                         | Baixar a imagem do Backoffice                       | 7       |
| Chave da Anthropic                         | Console da Anthropic           | Geração com LLM                                     | 8       |
| Valores de produção cifrados e chaves age  | Repositório e VPS              | Fonte única das variáveis e dos segredos            | 9       |
| Chave de deploy e Environment `production` | VPS e GitHub                   | Entrega por disparo manual                          | 13      |
| Buckets `tofu-state` e `build-cache`       | Cloudflare R2                  | Estado da infra dos sites e saída dos builds        | 15.2    |
| Token de deploy `orakel-sites-deploy`      | Cloudflare                     | Publicar, voltar e remover o Worker de cada site    | 15.4    |
| Token de infra, senha do estado e e-mail   | Cloudflare + gestor de senhas  | Criar a infra de cada site                          | 15.5    |
| PAT `orakel-release`                       | GitHub                         | Botão "Gerar nova versão"                           | 15.6    |
| `build-runner` e `docker-socket-proxy`     | VPS                            | Versões, infra, builds e prévia                     | 15.9    |
| Credencial e chave do motor de geração     | Sua máquina + Anthropic        | O Backoffice chama o motor; o motor chama o LLM     | 16.1    |
| Serviço `generator`                        | VPS                            | Motor de geração, só na rede interna                | 16.4    |

## 1. Pré-requisitos

**Contas e providências:**

- [ ] Conta da Cloudflare protegida, com chave de segurança e Workers Paid (workspace#123).
- [ ] Domínio do control plane registrado no Registro.br (workspace#124).
- [ ] Chave da Anthropic com limite de gasto (workspace#126). Sem ela, suba com
      `LLM_MODEL=fixture` (seção 8).
- [ ] VPS contratada na Hostinger, com acesso ao hPanel (https://hpanel.hostinger.com).
- [ ] Acesso de leitura aos pacotes da organização `Orakel-AI-Content` no GitHub.
- [ ] Um gestor de senhas, para as chaves privadas e as datas de rotação.

**Ferramentas, na sua máquina:**

```sh
# macOS
brew install cloudflared openssl nmap sops age gh

# Debian/Ubuntu
#   cloudflared: https://pkg.cloudflare.com/index.html
#   sops:        https://github.com/getsops/sops/releases
sudo apt-get install -y openssl nmap age gh
```

Confira as versões:

```sh
cloudflared --version
sops --version    # 3.9 ou mais nova
age --version
```

## 2. VPS na Hostinger

### 2.1 Anotar os dados da VPS

1. hPanel → **VPS** → **Gerenciar** na VPS do projeto.
2. Na **Visão geral**, anote o **IPv4** (`<ipv4-da-vps>`), o **IPv6** (`<ipv6-da-vps>`) e a
   **localização**, que deve ser o data center do Brasil.

A VPS sai para a internet por esses mesmos IPs. São eles que restringem os tokens das seções 3
e 6.

### 2.2 Snapshot antes de mexer

hPanel → VPS → **Gerenciar** → **Backups e Monitoramento** → **Snapshots e Backups** → **Criar
Snapshot**.

- A Hostinger guarda um snapshot por vez e o apaga sozinha em pouco tempo.
- Trocar ou reinstalar o sistema operacional apaga o snapshot. Se for reinstalar no passo 2.3,
  tire o snapshot depois dele.
- Ele não substitui o backup do Postgres (workspace#111).

### 2.3 Sistema operacional

Use o modelo **Ubuntu 24.04 with Easypanel**, que traz Docker e Easypanel instalados.

1. hPanel → VPS → **Gerenciar** → **SO e painel** → **Sistema operacional**. Confira o sistema
   instalado.
2. Para trocar: procure **Easypanel** sobre Ubuntu 24.04 e clique em **Mudar SO**. Sem esse
   modelo, escolha **Ubuntu 24.04** puro, e o Easypanel entra no passo 2.7.
3. Na instalação, o hPanel pede a senha de root. Gere uma senha longa e guarde no gestor de
   senhas. Ela só serve ao terminal do navegador do hPanel, em emergência.

**Reinstalar apaga a VPS inteira.** Se ela já hospeda outros sites, não reinstale: siga do
passo 2.4.

**Com esse modelo, o painel do Easypanel sobe aberto para a internet**, na porta 3000, e quem
fizer a primeira visita cria o administrador. Faça os passos 2.4 e 2.5 e aplique o firewall
(2.9) logo em seguida, antes do 2.6.

### 2.4 Chave SSH

1. Na sua máquina, gere uma chave só para esta VPS:

   ```sh
   ssh-keygen -t ed25519 -C orakel-vps -f ~/.ssh/orakel_vps
   cat ~/.ssh/orakel_vps.pub
   ```

2. hPanel → VPS → **Configurações** → **Chaves SSH** → **Adicionar chave SSH**. Cole o conteúdo
   do `.pub` e dê o nome `orakel-vps`.
3. Na sua máquina, teste o acesso como root:

   ```sh
   ssh -i ~/.ssh/orakel_vps root@<ipv4-da-vps>
   ```

4. Na sua máquina, crie o atalho no `~/.ssh/config`. Ele passa a valer depois do passo 2.5:

   ```text
   Host orakel-vps
     HostName <ipv4-da-vps>
     User orakel
     IdentityFile ~/.ssh/orakel_vps
     IdentitiesOnly yes
   ```

5. Se a chave tem senha, carregue-a no agente antes de cada sessão de trabalho. Sem isso, os
   comandos deste guia que usam `ssh` dentro de um _pipe_ ou de `<( ... )` travam sem pedir a
   senha:

   ```sh
   ssh-add ~/.ssh/orakel_vps
   ```

### 2.5 Usuário de operação e SSH só por chave

1. Na VPS, como root, crie o usuário `orakel`:

   ```sh
   adduser --disabled-password --gecos '' orakel
   usermod -aG sudo orakel
   install -d -m 700 -o orakel -g orakel /home/orakel/.ssh
   install -m 600 -o orakel -g orakel /root/.ssh/authorized_keys /home/orakel/.ssh/authorized_keys
   passwd orakel    # senha do sudo; guarde no gestor de senhas
   ```

2. **Sem fechar a sessão de root**, abra outro terminal na sua máquina e teste:

   ```sh
   ssh -t orakel-vps 'sudo -v && echo ok'
   ```

3. Funcionou? Na VPS, feche o login por senha e o de root:

   ```sh
   sudo tee /etc/ssh/sshd_config.d/00-orakel.conf >/dev/null <<'EOF'
   PasswordAuthentication no
   KbdInteractiveAuthentication no
   PermitRootLogin no
   EOF
   sudo sshd -t && sudo systemctl restart ssh
   sudo sshd -T | grep -Ei '^(passwordauthentication|kbdinteractiveauthentication|permitrootlogin) '
   ```

   As três linhas precisam sair com `no`. O nome do arquivo começa com `00-` porque o sshd usa
   o primeiro valor que lê, em ordem alfabética. Se alguma sair diferente, ache quem a define:

   ```sh
   sudo grep -ri -E 'passwordauthentication|permitrootlogin' /etc/ssh/sshd_config.d/
   ```

4. Na sua máquina, confira de fora. A resposta precisa ser `Permission denied (publickey)`, sem
   `password` na lista:

   ```sh
   ssh -o PreferredAuthentications=none -o IdentitiesOnly=yes orakel-vps true
   ```

Mantenha a porta 22. Agora aplique o firewall (2.9) e volte para o 2.6.

### 2.6 Atualizações automáticas de segurança

Na VPS:

```sh
sudo apt-get update && sudo apt-get -y upgrade
sudo apt-get install -y unattended-upgrades
sudo dpkg-reconfigure -plow unattended-upgrades    # responda "Yes"
```

### 2.7 Docker e Easypanel

1. Na VPS, com o modelo "Ubuntu 24.04 with Easypanel", só confira:

   ```sh
   docker version && docker compose version            # Compose v2
   docker ps --format '{{.Names}}' | grep easypanel    # o Easypanel está rodando
   ```

   Com o Ubuntu puro, instale o Easypanel pelo script oficial, que também instala o Docker
   (exige as portas 80 e 443 livres):

   ```sh
   curl -sSL https://get.easypanel.io | sudo sh
   ```

2. Na VPS, dê ao `orakel` acesso ao Docker e entre de novo para valer:

   ```sh
   sudo usermod -aG docker orakel
   exit
   ```

Quem está no grupo `docker` tem poder de root na máquina. Só o `orakel` entra nele.

O Easypanel roda o Docker em modo Swarm e publica no host as portas 80 e 443 (Traefik), 3000
(painel), 2377 e 7946 (Swarm). O firewall fecha de fora as que não precisam de entrada. O
`compose.yaml` do Backoffice sobe com `docker compose`, fora dos projetos do Easypanel.

### 2.8 Acesso ao Easypanel

O painel não ganha porta de entrada nem hostname público. Ele é aberto por um túnel SSH.

1. Na sua máquina, abra o túnel e deixe o terminal aberto enquanto usar o painel:

   ```sh
   ssh -N -L 3000:localhost:3000 orakel-vps
   ```

2. Abra http://localhost:3000 e crie o usuário administrador, com `<email-do-dono>` e uma senha
   longa, guardada no gestor de senhas.
3. Ligue a **autenticação em dois fatores** (2FA) no seu usuário.
4. Não configure domínio para o painel (**Settings** → **General**). Com domínio, ele passaria
   a responder pelo Traefik nas portas 80 e 443.

**O painel pediu login em vez de cadastro?** Já existe um administrador. Na VPS, redefina a
senha:

```sh
sudo docker run --rm -it \
  -v /etc/easypanel:/etc/easypanel \
  -v /var/run/docker.sock:/var/run/docker.sock:ro \
  easypanel/easypanel reset-password
```

Depois confira o e-mail do administrador em **Settings** → **Server** → **Users**. Numa VPS
nova, se o e-mail não for o seu, alguém chegou antes pela porta 3000: reinstale o sistema (2.3)
e aplique o firewall antes de qualquer outro passo.

O Easypanel serve para acompanhar a VPS (**Monitor**) e limpar imagens antigas (**Settings** →
**Server** → **General** → **Docker Cleanup**). A limpeza também pode remover redes sem
container: as do Orakel ficam protegidas enquanto a pilha está no ar, porque cada uma tem um
serviço ligado (ADR 0033).

### 2.9 Firewall da VPS (hPanel)

O firewall do hPanel fica fora da VPS e descarta toda entrada que não tenha regra. É ele que
esconde o painel do Easypanel (3000) e as portas do Swarm (2377 e 7946).

1. hPanel → VPS → **Segurança** → **Firewall** → **Adicionar Firewall** → nome `orakel` →
   **Criar**.
2. Na configuração criada, **⋯** → **Editar** → **Adicionar regra de firewall**:

   | Campo     | Valor              |
   | --------- | ------------------ |
   | Ação      | **Aceitar**        |
   | Protocolo | **TCP**            |
   | Porta     | **22**             |
   | Fonte     | **Qualquer lugar** |

   A fonte não pode ser restrita ao seu IP: o deploy automático (seção 13) entra por esta porta
   a partir dos runners do GitHub, que não têm IP fixo (ADR 0030). A proteção fica no SSH só
   por chave (2.5) e na chave de deploy restrita.

3. Só se a VPS hospedar outros sites pelo Easypanel: mais duas regras iguais, com as portas
   **80** e **443**. Sem elas, esses sites saem do ar quando o firewall é ativado.
4. Nunca crie regra para 3000, 2377 nem 7946.
5. Ative a configuração na VPS. A mudança leva até 2 minutos e só vale para conexões novas.
6. Na sua máquina, teste em terminais novos. O SSH precisa entrar, e o painel precisa parar de
   responder:

   ```sh
   ssh orakel-vps true && echo ssh-ok
   nc -vz -w 5 <ipv4-da-vps> 3000    # timeout
   ```

**Ficou trancado do lado de fora?** Use o **Terminal do navegador** do hPanel. Se ele também
não abrir, desative o firewall no hPanel, corrija a regra do SSH e ative de novo.

O `ufw` dentro da VPS é opcional e não protege nada a mais aqui, porque o Docker contorna o
`ufw` nas portas publicadas.

## 3. Cloudflare: zona, Account ID e token de zona

### 3.1 Zona do control plane

1. Cloudflare (https://dash.cloudflare.com) → **Domains** → **Onboard a domain**:
   - informe `<dominio>`;
   - escolha inserir os registros DNS manualmente (**Manually enter DNS records**);
   - escolha o plano **Free**.
2. Na revisão dos registros, apague qualquer um que aponte para a VPS. Nada aponta para o IP
   dela.
3. Anote os dois **nameservers** que a Cloudflare indicar (`*.ns.cloudflare.com`).
4. Registro.br (https://registro.br) → domínio `<dominio>` → **DNS** → **Alterar servidores
   DNS** → os dois nameservers → salve.
   - Se o domínio tiver DNSSEC ativo (registro DS), remova-o antes da troca.
   - Se o Registro.br recusar a troca, espere alguns minutos e tente de novo: ele só aceita
     quando os nameservers já respondem pelo domínio.
5. Espere a zona ficar **Active**. A Cloudflare manda e-mail; leva de minutos a 24 horas. Na
   sua máquina, confira:

   ```sh
   dig +short NS <dominio>
   ```

### 3.2 Account ID

Na **Overview** do domínio, seção **API**, perto do fim da página, copie o **Account ID** (ou
`Cmd/Ctrl+K` → "Copy account ID"). São 32 caracteres hexadecimais.

Ele é o `CLOUDFLARE_ACCOUNT_ID` da seção 9 e monta o endpoint do R2 (seção 6).

### 3.3 Token de leitura de zona

O `backoffice-worker` confere com este token se a zona de cada site existe e está ativa. Sem
ele, o deploy barra a versão. É o `CLOUDFLARE_ZONE_READ_TOKEN` da seção 9.

1. Ícone do perfil → **My Profile** → **API Tokens**
   (https://dash.cloudflare.com/profile/api-tokens) → **Create Token**.
2. Dê o nome `orakel-zone-read` e comece do zero, sem template.
3. Crie uma política:

   | Campo     | Valor                                          |
   | --------- | ---------------------------------------------- |
   | Tipo      | **Zone**                                       |
   | Recursos  | todas as zonas da conta do projeto             |
   | Permissão | **Zone**, com acesso **Read**, e nenhuma outra |

   As zonas dos sites ainda não existem, então não dá para listar uma a uma.

4. Em **Client IP Address Filtering**, crie uma regra **Is in** com `<ipv4-da-vps>` e
   `<ipv6-da-vps>`. Se o campo recusar o IP puro, use `<ipv4-da-vps>/32` e
   `<ipv6-da-vps>/128`.
5. Em **Token expiration**, ponha a data de daqui a 90 dias.
6. **Continue to summary** → **Create Token**. Copie o token na hora, porque ele só aparece uma
   vez.
7. Na sua máquina, confira que ele está ativo. Este endereço não aplica o filtro de IP:

   ```sh
   curl -s https://api.cloudflare.com/client/v4/user/tokens/verify \
     -H 'Authorization: Bearer <token>'
   ```

   A resposta precisa trazer `"status":"active"`.

Não cole o token em chat, issue ou commit. Ele vai direto para o arquivo cifrado (seção 9).

## 4. Tunnel gerenciado localmente

O ingress do Tunnel fica versionado no `compose.yaml` (`configs.cloudflared`), e não no painel.

1. Na sua máquina, crie o Tunnel e as rotas de DNS. O `cert.pem` que o login grava administra
   todos os Tunnels da conta e nunca vai para a VPS:

   ```sh
   cloudflared tunnel login    # abre o navegador; autorize a zona <dominio>
   cloudflared tunnel create orakel-control-plane
   cloudflared tunnel route dns orakel-control-plane backoffice.<dominio>
   cloudflared tunnel route dns orakel-control-plane preview.<dominio>
   ```

   O `create` imprime o ID do Tunnel (um UUID) e grava a credencial em
   `~/.cloudflared/<ID>.json`.

2. Na sua máquina, envie a credencial para a VPS, legível só pelo usuário da imagem do
   `cloudflared` (uid 65532):

   ```sh
   scp ~/.cloudflared/<ID>.json orakel-vps:/tmp/cloudflared-credentials.json
   ssh -t orakel-vps 'sudo install -D -o 65532 -g 65532 -m 400 \
     /tmp/cloudflared-credentials.json /etc/orakel/cloudflared-credentials.json &&
     rm -f /tmp/cloudflared-credentials.json'
   ```

   Se o `scp` responder `Permission denied`, sobrou uma cópia de uma tentativa anterior em
   `/tmp`: rode só o segundo comando.

3. Anote os dois valores da seção 9:

   | Variável                       | Valor                                      |
   | ------------------------------ | ------------------------------------------ |
   | `CLOUDFLARED_TUNNEL_ID`        | o UUID impresso pelo `create`              |
   | `CLOUDFLARED_CREDENTIALS_FILE` | `/etc/orakel/cloudflared-credentials.json` |

4. Guarde o `~/.cloudflared/cert.pem` e o `<ID>.json` no gestor de senhas e apague-os da sua
   máquina. O `cert.pem` só volta a ser preciso para criar ou apagar Tunnels e rotas de DNS.

Os dois `route dns` criam CNAMEs **Proxied** para `<ID>.cfargotunnel.com`. Os hostnames não
ficam expostos antes do Access: o `cloudflared` só sobe na seção 10.

## 5. Access para `backoffice.*` e `preview.*`

### 5.1 Time do Zero Trust

1. No painel da Cloudflare, abra **Zero Trust**.
2. No primeiro acesso, escolha o **nome do time** (`<time>`) e o plano **Free**. O painel pede
   um meio de pagamento mesmo no Free, sem cobrança.
3. Anote os dois valores da seção 9:

   | Variável             | Valor                                                      |
   | -------------------- | ---------------------------------------------------------- |
   | `ACCESS_TEAM_DOMAIN` | `<time>.cloudflareaccess.com`, sem `https://`              |
   | `ACCESS_JWKS_URL`    | `https://<time>.cloudflareaccess.com/cdn-cgi/access/certs` |

### 5.2 Login pelo GitHub

1. GitHub → **Settings** → **Developer settings** → **OAuth Apps** → **New OAuth App**:

   | Campo                      | Valor                                                         |
   | -------------------------- | ------------------------------------------------------------- |
   | Application name           | `Orakel Access`                                               |
   | Homepage URL               | `https://<time>.cloudflareaccess.com`                         |
   | Authorization callback URL | `https://<time>.cloudflareaccess.com/cdn-cgi/access/callback` |

2. Gere um **Client secret** e copie o **Client ID** e o segredo.
3. Zero Trust → **Integrations** → **Identity providers** → **Add new identity provider** →
   **GitHub**. Cole o Client ID em **App ID** e o segredo em **Client secret** → **Save** →
   **Finish setup** → **Authorize** no GitHub.
4. Na lista de Identity providers, clique em **Test** ao lado do GitHub. O login precisa voltar
   com o seu e-mail.
5. Na sua conta do GitHub, deixe o 2FA ligado.
6. Se houver **One-time PIN** na lista, remova-o: ele aceita qualquer e-mail que receba o
   código. O provedor **Cloudflare** pode ficar, porque a aplicação do passo 5.5 aceita só o
   GitHub.

### 5.3 MFA no próprio Access

Use a MFA do próprio Access (**Independent MFA**):

1. Zero Trust → **Access controls** → **Access settings** → **Allow multi-factor authentication
   (MFA)**.
2. Marque **Security key**. Use a mesma chave WebAuthn da conta Cloudflare e cadastre também a
   reserva.
3. **Authentication duration**: `24h`.
4. Deixe **Use identity provider MFA** desligado.
5. Marque **Apply global MFA settings by default** → **Save**.
6. Cadastre as suas chaves em `https://<time>.cloudflareaccess.com` → **Account** → **MFA
   devices** → **Add an MFA device**.

Não use a regra **Authentication method → mfa** na política. Ela depende de o provedor
informar o método de login, o que o GitHub não faz: com ele, a regra barra todo mundo,
inclusive você.

Se a MFA independente não aparecer no seu plano, siga só com o GitHub com 2FA obrigatório e
registre isso num PR de correção deste guia.

### 5.4 Duração da sessão

Zero Trust → **Access controls** → **Access settings** → **Set your global session duration** →
**Edit** → **24 hours** → **Save**. É o padrão da Cloudflare, então este passo costuma ser só
uma conferência.

| Prazo               | O que controla                                               | Onde fica  | Valor      |
| ------------------- | ------------------------------------------------------------ | ---------- | ---------- |
| Sessão global       | De quanto em quanto tempo o Access exige o login no GitHub   | Este passo | `24 hours` |
| Sessão da aplicação | Validade do cookie em `backoffice.*` e `preview.*`           | Passo 5.5  | `24 hours` |
| MFA                 | De quanto em quanto tempo o Access pede a chave de segurança | Passo 5.3  | `24h`      |

Para derrubar as sessões abertas antes do prazo (um computador perdido, por exemplo): Zero
Trust → **Access controls** → **Applications** → a aplicação → **Edit** → **Revoke existing
tokens**.

### 5.5 Aplicação do Access

1. Crie a política: Zero Trust → **Access controls** → **Policies** → **Add a policy**:

   | Campo       | Valor                          |
   | ----------- | ------------------------------ |
   | Policy name | `owner`                        |
   | Action      | **Allow**                      |
   | Include     | **Emails** → `<email-do-dono>` |

2. Zero Trust → **Access controls** → **Applications** → **Create new application** →
   **Self-hosted and private**. Se o formulário pedir um nome, use `orakel-control-plane`.
3. **Add public hostname**, duas vezes: `backoffice.<dominio>` e `preview.<dominio>`. É uma
   aplicação só, com um AUD.
4. Em **Access policies**, adicione a política `owner`.
5. Nos provedores de login, deixe só o **GitHub** e ligue **Apply instant authentication**.
6. Mantenha a MFA no padrão global e o **Session Duration** em `24 hours` → **Create**.
7. Anote o `ACCESS_AUD` da seção 9: na lista de Applications → **Edit** → **Additional
   settings** → **Application Audience (AUD) Tag**.

## 6. R2: bucket e token de mídia

1. Cloudflare → **Storage & databases** → **R2** → **Overview**. No primeiro uso, conclua o
   checkout que adiciona o R2 à conta. A franquia gratuita cobre 10 GB por mês.
2. **Create bucket**:

   | Campo                 | Valor                         |
   | --------------------- | ----------------------------- |
   | Nome                  | `media-originals`             |
   | Location              | **Automatic**, sem jurisdição |
   | Default storage class | **Standard**                  |

3. No bucket → **Settings**, confira que ele é privado: **Public Development URL** (`r2.dev`)
   desativada e nenhum domínio em **Custom Domains**.
4. R2 → **Overview** → **Account Details** → **API Tokens** → **Manage** → **Create Account API
   token**:

   | Campo                       | Valor                                               |
   | --------------------------- | --------------------------------------------------- |
   | Nome                        | `orakel-media`                                      |
   | Permissão                   | **Object Read & Write** no bucket `media-originals` |
   | TTL                         | 90 dias                                             |
   | Client IP Address Filtering | `<ipv4-da-vps>` **e** `<ipv6-da-vps>`               |

   A VPS pode sair pelo IPv6. Sem ele no filtro, o token falha de forma intermitente.

5. Copie o par na hora, porque o segredo não aparece de novo. São três valores da seção 9:

   | Variável               | Valor                                           |
   | ---------------------- | ----------------------------------------------- |
   | `S3_ACCESS_KEY_ID`     | Access Key ID                                   |
   | `S3_SECRET_ACCESS_KEY` | Secret Access Key                               |
   | `S3_ENDPOINT`          | `https://<account-id>.r2.cloudflarestorage.com` |

Este token é a credencial S3 única do Backoffice e não fica só no `media-originals`. A seção
15.3 acrescenta o bucket `build-cache`, onde o publish grava. Os buckets `media-<site>` nascem
com a infra de cada site (`infra/modules/site/media.tf`): quando o primeiro existir, inclua-o
neste token, ou crie outro token com todos os buckets e troque o par no arquivo cifrado
(`deploy.md`, "Mudar um valor que já existe"). O passo a passo está no fluxo 3 do
[`sites.md`](sites.md#3-criar-a-infraestrutura-do-site).

6. Crie outro token, só para o motor de geração, que grava as imagens geradas como envios em
   `media-originals/uploads/` (ADR 0036). Mesmo caminho do passo 4:

   | Campo                       | Valor                                                  |
   | --------------------------- | ------------------------------------------------------ |
   | Nome                        | `orakel-motor-media`                                   |
   | Permissão                   | **Object Read & Write** só no bucket `media-originals` |
   | TTL                         | 90 dias                                                |
   | Client IP Address Filtering | `<ipv4-da-vps>` **e** `<ipv6-da-vps>`                  |

   O R2 não restringe o token por prefixo: ele alcança o bucket inteiro, e quem limita o motor a
   `uploads/` é o cliente dele. Nunca inclua outro bucket neste token. Copie o par na hora:

   | Variável                         | Valor             |
   | -------------------------------- | ----------------- |
   | `GENERATOR_S3_ACCESS_KEY_ID`     | Access Key ID     |
   | `GENERATOR_S3_SECRET_ACCESS_KEY` | Secret Access Key |

## 7. Leitura do GHCR

### 7.1 Token de leitura

GitHub → **Settings** → **Developer settings** → **Personal access tokens** → **Tokens
(classic)** → **Generate new token (classic)**:

| Campo     | Valor              |
| --------- | ------------------ |
| Nome      | `orakel-vps-ghcr`  |
| Expiração | 12 meses           |
| Escopo    | só `read:packages` |

O token fine-grained não serve, porque não lê o GHCR.

### 7.2 Login na VPS

Na VPS, com o usuário `orakel`:

```sh
echo '<token>' | docker login ghcr.io -u <usuario-github> --password-stdin
```

O deploy automático usa esse login para baixar cada versão. Quando o token vencer, repita este
passo com um token novo.

### 7.3 SHA da imagem mais recente

A tag de cada imagem é o SHA completo do commit da `main` que a gerou. Nem todo commit gera
imagem: só a entrega (workflow `Deploy`, disparado à mão) publica imagens.

1. Na sua máquina, descubra o SHA da última entrega verde:

   ```sh
   gh run list --repo Orakel-AI-Content/platform --workflow deploy.yml --branch main \
     --status success --limit 1 --json headSha --jq '.[0].headSha'
   ```

2. Na VPS, confira que a imagem baixa:

   ```sh
   docker pull ghcr.io/orakel-ai-content/backoffice:<sha>
   ```

Esse SHA é o `BACKOFFICE_TAG` da primeira subida (9.8). Depois da seção 13, o deploy o grava
sozinho.

## 8. Chave do LLM

A chave da Anthropic vem da workspace#126: workspace `producao`, com limite de gasto. Ela é o
`LLM_API_KEY` da seção 9.

Para testar a instalação sem gastar, suba com `LLM_MODEL=fixture` e sem a chave. Quando a chave
existir, acrescente-a e remova o `LLM_MODEL` (`deploy.md`, "Mudar um valor que já existe").

## 9. Valores de produção cifrados

As variáveis e os segredos de produção do Backoffice moram num único lugar: o
`infra/vps/production.env`, versionado e cifrado com SOPS + age (ADR 0031). Quem lê o
repositório vê os nomes das variáveis, e os valores aparecem cifrados.

| Peça                        | Onde fica                                | Para quê                             |
| --------------------------- | ---------------------------------------- | ------------------------------------ |
| `infra/vps/production.env`  | Repositório, cifrado                     | Fonte única dos valores              |
| `.sops.yaml`                | Raiz do repositório                      | Chaves públicas que cifram o arquivo |
| Chave age do dono (privada) | Sua máquina e gestor de senhas           | Editar o arquivo                     |
| Chave age da VPS (privada)  | `/opt/orakel/age.key` e gestor de senhas | O deploy decifra o arquivo           |
| `/opt/orakel/.env`          | VPS, gerado a cada deploy                | O que o Compose lê. Ninguém o edita  |

Três arquivos ficam fora do arquivo cifrado, porque o deploy precisa deles antes de decifrar
qualquer coisa: a chave age da VPS (9.3), o login do GHCR (7.2) e a credencial do Tunnel
(seção 4).

**Reinstalando uma VPS com o arquivo cifrado já na `main`?** Faça só a 9.3, com a chave
restaurada do gestor de senhas, e a 9.8.

### 9.1 Ferramentas

O `sops` e o `age` ficam só na sua máquina (seção 1). Na VPS não se instala nada: lá, o `sops`
roda pela imagem oficial.

### 9.2 Chaves age

1. Na sua máquina, gere as duas chaves. Use o mesmo terminal até o fim da 9.3, por causa do
   `$tmp`:

   ```sh
   mkdir -m 700 -p ~/.config/orakel
   age-keygen -o ~/.config/orakel/age-dono.key
   tmp=$(mktemp -d)
   age-keygen -o "$tmp/age-vps.key"
   ```

2. Mostre as duas chaves públicas (`age1...`) e anote-as para a 9.4:

   ```sh
   age-keygen -y ~/.config/orakel/age-dono.key    # pública do dono
   age-keygen -y "$tmp/age-vps.key"               # pública da VPS
   ```

3. Guarde as duas chaves privadas no gestor de senhas, como notas seguras. Cada uma é um
   arquivo de três linhas, e as três entram na nota:

   | Item no gestor    | Arquivo                         | Comando para copiar (macOS)              |
   | ----------------- | ------------------------------- | ---------------------------------------- |
   | `orakel age dono` | `~/.config/orakel/age-dono.key` | `pbcopy < ~/.config/orakel/age-dono.key` |
   | `orakel age VPS`  | `$tmp/age-vps.key`              | `pbcopy < "$tmp/age-vps.key"`            |

   Essa é a única cópia offline. Sem a sua máquina, sem a VPS e sem ela, o arquivo cifrado fica
   ilegível, e todos os valores precisam ser gerados de novo.

4. Aponte o `sops` para a chave do dono. Acrescente ao `~/.zshrc` (ou `~/.bashrc`) e carregue:

   ```sh
   echo 'export SOPS_AGE_KEY_FILE="$HOME/.config/orakel/age-dono.key"' >> ~/.zshrc
   source ~/.zshrc
   ```

### 9.3 Chave da VPS em `/opt/orakel/age.key`

1. Na VPS, crie a pasta da instalação:

   ```sh
   sudo install -d -m 700 -o orakel -g orakel /opt/orakel
   ```

2. Na sua máquina, envie a chave pelo SSH, sem arquivo temporário na VPS, e apague a cópia
   local:

   ```sh
   ssh orakel-vps 'umask 077 && cat > /opt/orakel/age.key' < "$tmp/age-vps.key"
   ssh orakel-vps 'chmod 600 /opt/orakel/age.key && ls -l /opt/orakel/age.key'
   rm -r "$tmp"
   ```

   O `ls` precisa mostrar `-rw-------` e o dono `orakel`.

Numa reinstalação, cole a chave do item `orakel age VPS` num arquivo temporário e use os mesmos
comandos.

### 9.4 `.sops.yaml`

Na sua máquina, na raiz do checkout, crie o arquivo com as duas chaves públicas da 9.2:

```sh
cd <platform>
cat > .sops.yaml <<'EOF'
creation_rules:
  - path_regex: infra/vps/production\.env$
    age: >-
      <chave-publica-da-vps>,
      <chave-publica-do-dono>
EOF
```

Só as chaves públicas (`age1...`) entram aqui, nunca a linha `AGE-SECRET-KEY-...`.

### 9.5 Criar o `infra/vps/production.env`

1. Na sua máquina, gere os quatro segredos internos, um valor para cada:

   ```sh
   openssl rand -hex 32    # POSTGRES_PASSWORD
   openssl rand -hex 32    # EXPORT_BUILD_TOKEN
   openssl rand -hex 32    # EXPORT_PREVIEW_TOKEN
   openssl rand -hex 32    # GENERATOR_TOKEN
   ```

2. Abra o arquivo novo pelo `sops`, da raiz do checkout:

   ```sh
   cd <platform>
   EDITOR=nano sops infra/vps/production.env
   ```

3. Apague o exemplo que aparece e preencha as variáveis da tabela 9.6, uma por linha, no
   formato `NOME=valor`, sem aspas e sem espaços em volta do `=`. Salve e feche.
4. Confira que tudo ficou cifrado e que os nomes estão certos:

   ```sh
   grep -c 'ENC\[' infra/vps/production.env    # uma linha por variável preenchida
   cut -d= -f1 infra/vps/production.env | grep -v -e '^#' -e '^sops_'
   ```

5. Faça o commit numa branch, abra o PR e faça o merge (a `main` não aceita push direto):

   ```sh
   git switch main && git pull --ff-only origin main
   git switch -c chore/valores-de-producao
   git add .sops.yaml infra/vps/production.env
   git commit -m 'chore(infra): cria os valores de produção cifrados'
   git push -u origin chore/valores-de-producao
   gh pr create --fill
   gh pr merge --squash
   ```

**Sempre abra o arquivo pelo `sops`.** Dentro do editor os valores aparecem em claro, e o
`sops` cifra ao salvar. Editado por outro editor, o arquivo fica com o valor em claro e deixa de
decifrar no deploy.

### 9.6 Variáveis

O arquivo cifrado precisa ter estas variáveis. O `BACKOFFICE_TAG` não entra: o deploy o grava.

| Variável                            | Valor ou origem              | Rotação  |
| ----------------------------------- | ---------------------------- | -------- |
| `POSTGRES_USER`                     | `orakel`                     | —        |
| `POSTGRES_PASSWORD`                 | 9.5, `openssl rand -hex 32`  | 12 meses |
| `ACCESS_TEAM_DOMAIN`                | 5.1                          | —        |
| `ACCESS_JWKS_URL`                   | 5.1                          | —        |
| `ACCESS_AUD`                        | 5.5                          | —        |
| `EXPORT_BUILD_TOKEN`                | 9.5, `openssl rand -hex 32`  | 12 meses |
| `EXPORT_PREVIEW_TOKEN`              | 9.5, `openssl rand -hex 32`  | 12 meses |
| `GENERATOR_TOKEN`                   | 9.5, `openssl rand -hex 32`  | 12 meses |
| `GENERATOR_SERVICE_TOKEN`           | 16.1, `openssl rand -hex 32` | 12 meses |
| `GENERATOR_ARTICLE_PIPELINE`        | Opcional, padrão `article`   | —        |
| `GENERATION_ROUND_CRON`             | Opcional, padrão `0 9 * * *` | —        |
| `S3_ENDPOINT`                       | Seção 6                      | —        |
| `S3_ACCESS_KEY_ID`                  | Seção 6                      | 90 dias  |
| `S3_SECRET_ACCESS_KEY`              | Seção 6                      | 90 dias  |
| `GENERATOR_S3_ACCESS_KEY_ID`        | Seção 6, passo 6             | 90 dias  |
| `GENERATOR_S3_SECRET_ACCESS_KEY`    | Seção 6, passo 6             | 90 dias  |
| `PREVIEW_BASE_URL`                  | `https://preview.<dominio>`  | —        |
| `DEPLOY_TARGET`                     | `cloudflare`                 | —        |
| `CONTROL_PLANE_DOMAIN`              | `<dominio>`                  | —        |
| `CLOUDFLARED_TUNNEL_ID`             | Seção 4                      | —        |
| `CLOUDFLARED_CREDENTIALS_FILE`      | Seção 4                      | —        |
| `CLOUDFLARE_ACCOUNT_ID`             | 3.2                          | —        |
| `CLOUDFLARE_ZONE_READ_TOKEN`        | 3.3                          | 90 dias  |
| `LLM_API_KEY`                       | Seção 8                      | 12 meses |
| `GENERATOR_LLM_API_KEY`             | 16.1                         | 12 meses |
| `GENERATOR_OPENAI_API_KEY`          | Opcional, painel da OpenAI   | 90 dias  |
| `GENERATOR_OPENROUTER_API_KEY`      | Opcional, painel OpenRouter  | 90 dias  |
| `GENERATOR_IMAGE_API_KEY`           | Google AI Studio (motor)     | 12 meses |
| `CLOUDFLARE_API_TOKEN`              | 15.4                         | 90 dias  |
| `GITHUB_RELEASE_TOKEN`              | 15.6                         | 12 meses |
| `CLOUDFLARE_INFRA_TOKEN`            | 15.5                         | 90 dias  |
| `TOFU_STATE_ACCESS_KEY_ID`          | 15.5                         | 90 dias  |
| `TOFU_STATE_SECRET_ACCESS_KEY`      | 15.5                         | 90 dias  |
| `TOFU_STATE_PASSPHRASE`             | 15.5                         | —        |
| `INFRA_EMAIL_FORWARD_TO`            | 15.5                         | —        |
| `DOCKER_SOCKET_GID`                 | 15.7                         | —        |
| `SENTRY_API_TOKEN`                  | Sentry, token de leitura     | 12 meses |
| `SENTRY_ORG`                        | Sentry, slug da organização  | —        |
| `SENTRY_PROJECT`                    | `backoffice,generator`       | —        |
| `SLACK_WEBHOOK_URL`                 | Slack, Incoming Webhook      | —        |
| `SENTRY_API_URL`                    | Vazio, ou `de.sentry.io`     | —        |
| `GENERATOR_SENTRY_DSN`              | Sentry, DSN do motor         | —        |
| `HEARTBEAT_BASE_URL`                | Healthchecks.io, ping key    | —        |
| `LLM_RECIPE_MODELS`                 | Vazio, ou JSON (motor)       | —        |
| `IMAGE_MODEL`                       | Vazio, ou modelo (motor)     | —        |
| `PRODUCTION_STALL_MINUTES`          | Vazio, ou minutos (motor)    | —        |
| `PRODUCTION_COST_CEILING_USD`       | Vazio, ou dólares (motor)    | —        |
| `GENERATOR_MAX_RUNNING_PRODUCTIONS` | Vazio, ou inteiro (motor)    | —        |
| `PRODUCTION_STAGE_MAX_ATTEMPTS`     | Vazio, ou inteiro (motor)    | —        |
| `ARTICLE_BODY_IMAGES_MAX`           | Vazio, ou inteiro (motor)    | —        |

O que cada grupo exige:

- **As 19 primeiras** são obrigatórias no `compose.yaml` (`:?`). Sem uma delas, o Compose não
  sobe nada. O `GENERATOR_SERVICE_TOKEN` é a credencial com que o Backoffice chama o motor
  (seção 16), diferente do `GENERATOR_TOKEN`, que é a do sentido contrário. Ele chega ao motor,
  ao `backoffice-web` (tela de geração assistida) e ao `backoffice-worker` (jobs), e a nenhum
  outro serviço. O `GENERATOR_TOKEN` chega também ao motor, que lê o publicado pela API de
  exportação; o motor não sobe sem ele. O `GENERATOR_S3_ACCESS_KEY_ID` e o
  `GENERATOR_S3_SECRET_ACCESS_KEY` são a credencial própria do motor no armazenamento (seção 6,
  passo 6) e chegam só ao motor; o `S3_ENDPOINT` é o mesmo do Backoffice.
- **`BACKOFFICE_URL` não entra no arquivo:** o `compose.yaml` a fixa no motor em
  `http://backoffice-web:3000`, a rede interna. O motor não sobe sem ela.
- **`DATABASE_URL` não entra no arquivo:** o `compose.yaml` a monta de `POSTGRES_USER` e
  `POSTGRES_PASSWORD` para o Backoffice e para o motor (`generator` e `generator-migrate`), que
  usam o mesmo usuário do Postgres; os dados do motor ficam no schema `generator`. O motor não
  sobe sem ela, e o deploy a confere nos dois serviços do motor.
- **`CLOUDFLARE_ACCOUNT_ID` e `CLOUDFLARE_ZONE_READ_TOKEN`:** com `DEPLOY_TARGET=cloudflare`, o
  `backoffice-worker` não sobe sem as duas preenchidas. Uma delas vazia barra o deploy.
- **`LLM_API_KEY`:** sem ela, o Backoffice só sobe com `LLM_MODEL=fixture`, que gera sem LLM.
- **`GENERATOR_LLM_API_KEY`:** a chave do provedor do motor, separada da `LLM_API_KEY` do
  Backoffice (seção 16). Sem ela, o motor só sobe com `LLM_MODEL=fixture`. O deploy só a
  confere depois que o motor está instalado (16.4).
- **`GENERATOR_OPENAI_API_KEY` e `GENERATOR_OPENROUTER_API_KEY` (motor):** as chaves dos outros
  provedores de texto, uma por provedor; o compose as passa como `OPENAI_API_KEY` e
  `OPENROUTER_API_KEY` do serviço `generator`. São opcionais: vazias, o motor sobe e o
  `check-env` passa. Com um desses provedores em vigor e sem a chave dele, a geração falha com
  um erro que nomeia o provedor e a execução fica registrada como falha, sem custo.
- **Do `build-runner` (seção 15):** com `DEPLOY_TARGET=cloudflare` e os padrões
  `RELEASE_DRIVER=github` e `INFRA_DRIVER=tofu`, o `build-runner` não sobe sem as sete
  primeiras, nem sem o `CLOUDFLARE_ACCOUNT_ID`. O deploy só as confere depois que o
  `build-runner` está instalado (15.9). O `INFRA_RUNNER_TAG` não entra: o compose o tira do
  `BACKOFFICE_TAG`. A `TOFU_STATE_PASSPHRASE` tem 16 caracteres ou mais e não é rotacionada:
  trocá-la deixa o estado de cada site sem abrir.
- **`DOCKER_SOCKET_GID`:** o padrão `0` do compose é errado na VPS. Sem o gid certo, o
  `docker-socket-proxy` não abre o socket e todo build falha.
- **Aviso de erros no Slack (`backoffice-worker`):** `SENTRY_API_TOKEN` (token de leitura, com
  `event:read` e `project:read`), `SENTRY_ORG`, `SENTRY_PROJECT` e `SLACK_WEBHOOK_URL` (Incoming
  Webhook do canal). Qualquer uma delas vazia desliga o aviso, sem barrar o deploy. O
  `SENTRY_PROJECT` é a lista dos projetos lidos, separados por vírgula e com o do Backoffice
  primeiro (`backoffice,generator`): todos na mesma organização e lidos com o mesmo token, cada
  um com a sua marca do que já foi avisado; um projeto que entra na lista começa a ser avisado
  dali em diante, sem o passado. O `SENTRY_API_URL` fica vazio na região dos EUA e vale
  `https://de.sentry.io` na UE.
- **`GENERATOR_SENTRY_DSN` (motor):** o DSN do projeto do motor no Sentry, separado do
  `SENTRY_DSN` do Backoffice (Client Keys do projeto do motor, na mesma organização e região).
  O compose o passa como `SENTRY_DSN` do serviço `generator`. Vazia desliga o envio dos erros do
  motor, sem barrar o deploy; DSN que não é URL barra o deploy no `check-env`.
- **Aviso de produção parada (motor):** o `SLACK_WEBHOOK_URL` chega também ao `generator`, que
  publica no mesmo canal toda produção parada (tentativas esgotadas, teto de custo ou falta de
  progresso). Vazio, o motor sobe e não avisa; fora de `https`, o deploy barra a versão.
- **Opcionais, com padrão de produção certo:** `POSTGRES_DB` (`orakel`), `IMAGE_REGISTRY`,
  `BUILD_WINDOW_SECONDS` (60), `PUBLISH_DAILY_LIMIT` (10), `LLM_MODEL`, `RELEASE_DRIVER`,
  `INFRA_DRIVER` e `GITHUB_RELEASE_REPOSITORY`. `SENTRY_DSN` e
  `HEARTBEAT_BASE_URL` vazias desligam os erros e os heartbeats.
- **`LLM_RECIPE_MODELS` (motor):** vazia, toda receita usa o `LLM_MODEL`. Para dar a uma receita
  um modelo próprio, use JSON com o id da receita e o modelo, no formato do `LLM_MODEL`:
  `{"example":"anthropic:claude-haiku-5-5"}`. Receita inexistente ou modelo inválido barra o
  deploy no `check-env`, que cita só o nome da variável. Modelo fora de `fixture` exige a
  `GENERATOR_LLM_API_KEY`.
- **`IMAGE_MODEL` (motor):** vazia, `fixture`: a geração de imagem devolve um PNG fixo, sem
  provedor e sem custo. Para gerar com o Google, use `google:gemini-<modelo>` (ADR 0037), com o
  id do modelo como está na documentação da API do Gemini (`google:gemini-nano-banana-2.1`). Para
  gerar pelo OpenRouter, use `openrouter:<fornecedor>/<modelo>` (ADR 0042), com o identificador
  como está na página do modelo (`openrouter:google/gemini-nano-banana-2.1` ou
  `openrouter:black-forest-labs/flux-3-1-image`); ele usa a `GENERATOR_OPENROUTER_API_KEY`, a
  mesma dos textos, e sem ela o `check-env` barra o deploy citando `OPENROUTER_API_KEY`. Valor
  fora do formato barra o deploy no `check-env`. Pelo Google, só o modelo que está em
  `IMAGE_PRICE_USD` (`apps/generator/src/pricing.ts`) tem custo registrado: com outro, a imagem
  sai, mas o custo fica desconhecido e não conta no teto por artigo. Pelo OpenRouter, o custo
  registrado é o que ele informa na resposta, e a tabela só vale quando ele não informa.
- **`GENERATOR_IMAGE_API_KEY` (motor):** a chave do Google para imagem, só do motor e separada
  das duas chaves da Anthropic; com `IMAGE_MODEL=openrouter:…` ela não é usada nem exigida. É uma chave da API do Gemini: [Google AI Studio](https://aistudio.google.com)
  → **API keys** → **Create API key**, num projeto com faturamento e orçamento com alerta, e
  restrita à **Generative Language API** (Google Cloud Console → **APIs & Services** →
  **Credentials**). O compose a passa como `IMAGE_API_KEY` do serviço `generator`. Vazia, o
  motor só sobe com `IMAGE_MODEL` vazio, `fixture` ou `openrouter:…`: com `google:gemini-<modelo>` e sem a chave, o
  `check-env` barra o deploy citando `IMAGE_API_KEY`. Grave a chave antes de preencher o
  `IMAGE_MODEL`.
- **`PRODUCTION_STALL_MINUTES` (motor):** vazia, 60. Minutos sem etapa concluída até o motor
  parar a produção com o motivo `stalled`. Valor provisório, até a rodada real; inteiro a partir
  de 1, senão o `check-env` barra o deploy.
- **`PRODUCTION_COST_CEILING_USD` (motor):** teto de custo por artigo, em dólares; vazia, vale
  `1.00` (provisório, até a rodada real). A produção cujo custo conhecido passa dele para antes
  da etapa seguinte, com o motivo do teto; execução de modelo sem preço não conta. Zero,
  negativo ou não numérico barra o deploy no `check-env`. Não substitui o limite de gasto no
  painel do provedor.
- **`GENERATOR_MAX_RUNNING_PRODUCTIONS` (motor):** teto de artigos em produção ao mesmo tempo.
  Vazia, vale o padrão provisório `2`; o definitivo sai de uma rodada real. A produção pedida
  além do teto espera e entra, na ordem de chegada, quando outra termina. Valor que não é
  inteiro de 1 para cima barra o deploy no `check-env`, que cita só o nome da variável.
- **`PRODUCTION_STAGE_MAX_ATTEMPTS` (motor):** vazia, cada etapa de uma produção de artigo é
  tentada até 3 vezes, a primeira inclusa; esgotadas, a produção para com o motivo
  `attempts_exhausted`. Aceita um inteiro de 1 a 25; outro valor barra o deploy no `check-env`,
  que cita só o nome da variável. O padrão é provisório até a primeira rodada real.
- **`ARTICLE_BODY_IMAGES_MAX` (motor):** máximo de imagens no corpo de um artigo, o mesmo para
  todos os sites; vazia, vale `2`. Com `0`, o artigo sai só com a capa. Aceita um inteiro de 0 a
  10; outro valor barra o deploy no `check-env`, que cita só o nome da variável.
- **Sinais no vigia (`HEARTBEAT_BASE_URL`):** além do `backoffice-worker` (a cada 5 minutos), o
  worker confere a cada minuto a página inicial de cada site publicado e, se ela responde 2xx,
  envia o sinal `site-<id do site>` (ex.: `site-exemplo-a`); quem avisa no Slack é o vigia, pela
  ausência do sinal. No Healthchecks.io, crie um sinal por site com esse nome (slug), período de
  1 minuto e tolerância de 3 minutos. Site novo publicado precisa do sinal criado lá: sem ele, a
  conferência roda, mas ninguém é avisado. O pedido usa o user-agent `orakel-site-up-check`.
  `INFRA_DRIVER` e `GITHUB_RELEASE_REPOSITORY`. `SENTRY_DSN` vazia desliga os erros.
- **Sinal de vida (`HEARTBEAT_BASE_URL`):** o endereço do projeto no Healthchecks.io, no
  formato `https://hc-ping.com/<ping key>`, sem o nome do sinal no fim: o processo acrescenta
  `/<nome>` a cada envio. O sinal `backoffice-worker` está configurado lá com período de 5
  minutos e tolerância de 9; sem envio nesse prazo, o Healthchecks.io avisa. O motor
  (`generator`) envia o sinal `generator`, que deve ser criado lá com o mesmo período de 5 minutos
  e tolerância de 9: o envio sai pelo cron da fila do motor, então com a fila parada o sinal para
  e o aviso chega em até 14 minutos, mesmo com o HTTP do motor respondendo. Vazia desliga o
  envio, sem barrar o deploy; valor que não é URL barra o deploy no `check-env` do motor, que
  cita só o nome da variável. Em produção, enviam sinal o `backoffice-worker` e o motor: o
  agregador de audiência (`aggregate-audience`) só envia quando as `AE_SQL_*` existem, e o
  `build-runner` não envia.

Nenhum desses valores é guardado em outro lugar, nem no gestor de senhas. Perdeu um? Decifre
com a chave do dono: `sops decrypt infra/vps/production.env`.

### 9.7 Mudar um valor depois

Depois da instalação, mudar, acrescentar ou remover um valor não usa SSH: é um commit do
arquivo cifrado, que vira um deploy. O passo a passo está no `deploy.md`, seções "Mudar um
valor que já existe" e "Criar uma variável nova".

### 9.8 `.env` da instalação

Só na primeira subida e numa reinstalação, o `.env` é gerado à mão, do mesmo jeito que o deploy
faz depois.

1. Na sua máquina, envie o compose e o arquivo cifrado. Nenhum dos dois tem valor em claro:

   ```sh
   git -C <platform> switch main && git -C <platform> pull --ff-only origin main
   scp <platform>/infra/vps/compose.yaml orakel-vps:/opt/orakel/compose.yaml
   scp <platform>/infra/vps/production.env orakel-vps:/opt/orakel/production.env
   ```

2. Na VPS, decifre com a imagem oficial do `sops` e acrescente o SHA do passo 7.3:

   ```sh
   cd /opt/orakel
   umask 077
   docker run --rm \
     -v /opt/orakel/age.key:/age.key:ro \
     -e SOPS_AGE_KEY_FILE=/age.key \
     -v /opt/orakel/production.env:/production.env:ro \
     ghcr.io/getsops/sops:v3.13.3@sha256:857f5a151ac0b2bfc55c1e4e5581d66fb8e268e4d106b38e74191f3bac9d58ea \
     decrypt /production.env > .env
   echo 'BACKOFFICE_TAG=<sha>' >> .env
   rm production.env
   ls -l .env    # -rw------- orakel
   ```

Depois da seção 13, o deploy refaz o `.env` e troca o `compose.yaml` a cada versão. Este passo
não se repete.

## 10. Subida

Na VPS:

```sh
cd /opt/orakel
docker compose --profile production config --quiet    # falha e nomeia a variável que falta

docker compose --profile production pull \
  postgres backoffice-migrate backoffice-web backoffice-worker cloudflared

docker compose --profile production up -d \
  postgres backoffice-migrate backoffice-web backoffice-worker cloudflared

docker compose ps -a
```

Os serviços são nomeados de propósito. Sem a lista, o `up` também sobe o `build-runner` e o
`docker-socket-proxy`, que sobem na seção 15, depois dos tokens e buckets deles.

Esperado no `ps -a`:

| Serviço                            | Estado       |
| ---------------------------------- | ------------ |
| `postgres`, `backoffice-web`       | `healthy`    |
| `backoffice-migrate`               | `Exited (0)` |
| `backoffice-worker`, `cloudflared` | `Up`         |

**Falhou?** Rode `docker compose logs <serviço>`. O Backoffice lista as variáveis inválidas,
sem os valores. No log do `cloudflared`, procure `Registered tunnel connection`. No painel da
Cloudflare, o Tunnel aparece como **Healthy** em **Networking** → **Tunnels**.

Os containers voltam sozinhos depois de um reboot. Confira uma vez com `sudo reboot`, seguido
de `docker compose ps` quando a VPS voltar.

### 10.1 Conta do dono no Backoffice

O Backoffice só libera quem está na tabela `users` com um papel. Num banco novo não há ninguém,
e a tela mostra "Sem acesso" depois do login. Até a workspace#110 trazer um comando próprio,
crie a conta direto no Postgres.

Na VPS, troque `<email-do-dono>` pelo e-mail da política `owner` (5.5), em minúsculas:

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

- **Saída esperada:** `INSERT 0 1` e uma linha com o e-mail e o papel `admin`. Recarregue
  `https://backoffice.<dominio>`.
- **O `-T` é obrigatório.** Sem ele, o `exec` falha com `cannot attach stdin to a TTY-enabled
container`, e nada é gravado.
- **Continua "Sem acesso"?** O e-mail gravado não é o que o Access envia. O GitHub repassa o
  e-mail primário da conta. Confira qual apareceu em Zero Trust → **Insights** → **Logs** →
  **Access authentication logs** e repita o comando com ele.

O comando pode ser repetido sem duplicar a conta.

## 11. Conferência

### 11.1 Sem login, o navegador cai no Access

Numa janela anônima, abra `https://backoffice.<dominio>`: aparece a tela de login do Access.
Na sua máquina:

```sh
curl -sI https://backoffice.<dominio>/ | grep -i '^location'
# location: https://<time>.cloudflareaccess.com/cdn-cgi/access/login/...
```

Repita com `preview.<dominio>`. Depois do login, ele responde erro do Tunnel até a prévia
existir (15.11).

### 11.2 Outro e-mail é negado

Numa janela anônima, entre com outra conta do GitHub. O Access mostra "That account does not
have access", e a tentativa aparece como negada em Zero Trust → **Insights** → **Logs** →
**Access authentication logs**.

### 11.3 Nenhum endereço contorna a autenticação

1. Na sua máquina, autentique-se e confira que as rotas internas respondem 404 pelo hostname
   público:

   ```sh
   cloudflared access login https://backoffice.<dominio>
   for p in /api/internal/x /api/export/x /api/health; do
     printf '%s ' "$p"
     cloudflared access curl "https://backoffice.<dominio>$p" -s -o /dev/null -w '%{http_code}\n'
   done
   # /api/internal/x 404 · /api/export/x 404 · /api/health 200
   ```

2. Na sua máquina, confira que nenhuma porta da VPS responde ao Backoffice:

   ```sh
   nmap -Pn -p- <ipv4-da-vps>             # só a 22 aberta (e 80 e 443, com outros sites)
   nmap -6 -Pn -p- <ipv6-da-vps>          # idem
   curl -m 5 http://<ipv4-da-vps>:3000/   # timeout: painel do Easypanel bloqueado
   ```

3. Só com 80 e 443 abertas: confira que o Traefik não entrega o Backoffice nem a prévia pelo
   IP. As duas respostas precisam ser 404:

   ```sh
   curl -m 5 -skI https://<ipv4-da-vps>/ -H 'Host: backoffice.<dominio>' | head -1
   curl -m 5 -skI https://<ipv4-da-vps>/ -H 'Host: preview.<dominio>' | head -1
   ```

4. Na VPS, confira que nenhum container do compose escuta no host:

   ```sh
   sudo ss -tlnp | grep -v sshd                         # só as portas do Easypanel e do Swarm
   docker compose ps --format '{{.Name}} {{.Ports}}'    # coluna de portas vazia
   ```

## 12. Registro do que foi criado

Anote no gestor de senhas a data de criação e a de rotação de cada item. Os valores do R2, da
Cloudflare, da Anthropic, dos tokens internos e do Postgres ficam só no arquivo cifrado: deles,
o gestor guarda só as datas. As chaves age são a única cópia offline de segredo.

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
| Chave da Anthropic                         | 12 meses            |
| Tokens internos e senha do Postgres        | 12 meses            |
| Token `orakel-sites-deploy` (15.4)         | 90 dias             |
| Token `orakel-sites-infra` (15.5)          | 90 dias             |
| Token R2 `orakel-tofu-state` (15.5)        | 90 dias             |
| PAT `orakel-release` (15.6)                | 12 meses            |
| Senha do estado do OpenTofu (15.5)         | sem rotação         |

As datas de criação e de vencimento de cada item, com as rodadas de rotação, estão no
[`rotation.md`](rotation.md). Ele substitui o gestor de senhas só para as datas, nunca para os
valores.

## 13. Deploy automático

Depois desta seção, um disparo do workflow `Deploy` leva a ponta da `main` à VPS (ADR 0030,
com o gatilho do ADR 0039). O `deploy.md` explica como o deploy funciona e como operá-lo. Aqui
fica só a instalação, feita uma vez.

**Pré-requisitos:**

- o Backoffice no ar (seções 10 e 11);
- o arquivo cifrado na `main` e a chave age na VPS (seção 9);
- a porta 22 aberta a **Qualquer lugar** (2.9);
- o `orakel` no grupo `docker` (2.7) e o login do GHCR feito (7.2).

### 13.1 Chave de deploy

Na sua máquina, gere um par só para o deploy, sem senha e diferente da chave administrativa:

```sh
ssh-keygen -t ed25519 -N '' -C orakel-deploy -f ~/.ssh/orakel_deploy
```

A chave privada vai para o GitHub no passo 13.4 e depois sai da sua máquina.

### 13.2 Bootstrap na VPS

O `bootstrap.sh` é o único script do deploy instalado na VPS. O resto vem da imagem de cada
versão. Ele pertence ao root, para que nada que o deploy extrai possa alterá-lo.

Na sua máquina:

```sh
git -C <platform> switch main && git -C <platform> pull --ff-only origin main
scp <platform>/infra/vps/deploy/bootstrap.sh orakel-vps:/tmp/orakel-deploy
ssh -t orakel-vps 'sudo install -m 755 -o root -g root /tmp/orakel-deploy \
  /usr/local/bin/orakel-deploy && rm /tmp/orakel-deploy && ls -l /usr/local/bin/orakel-deploy'
```

O `ls` precisa mostrar `-rwxr-xr-x` e o dono `root`. Se o `infra/vps/deploy/bootstrap.sh` mudar
no repositório, repita este passo.

### 13.3 Chave restrita no `authorized_keys`

1. Na sua máquina, acrescente a chave pública ao `authorized_keys` do `orakel`, presa ao
   bootstrap:

   ```sh
   printf 'restrict,command="/usr/local/bin/orakel-deploy" %s\n' \
     "$(cat ~/.ssh/orakel_deploy.pub)" |
     ssh orakel-vps 'cat >> ~/.ssh/authorized_keys'
   ssh orakel-vps 'tail -n 1 ~/.ssh/authorized_keys'
   ```

   A última linha precisa começar com `restrict,command="/usr/local/bin/orakel-deploy"`. O
   `restrict` corta shell, terminal e encaminhamentos. O `command=` faz todo login com essa
   chave rodar o bootstrap, que só aceita um SHA.

2. Na sua máquina, confira que a chave não abre shell. Os dois comandos precisam falhar com
   `deploy: pedido recusado: envie só o SHA do commit`:

   ```sh
   ssh -i ~/.ssh/orakel_deploy -o IdentitiesOnly=yes orakel@<ipv4-da-vps>
   ssh -i ~/.ssh/orakel_deploy -o IdentitiesOnly=yes orakel@<ipv4-da-vps> 'id'
   ```

   O `PTY allocation request failed` no primeiro é esperado.

### 13.4 Environment `production` e secrets

Os secrets ficam no Environment `production`, visível só para o job do `deploy.yml`. Nenhum
outro workflow tem segredo.

1. GitHub → repositório `platform` → **Settings** → **Environments** → `production` (crie com
   **New environment**, se não existir):
   - **Deployment branches and tags** → **Selected branches and tags** → regra `main`;
   - sem **Required reviewers** e sem **Wait timer**, porque qualquer um dos dois trava o
     deploy esperando alguém.
2. Na sua máquina, monte o `known_hosts` a partir da chave do servidor:

   ```sh
   ssh orakel-vps 'cat /etc/ssh/ssh_host_ed25519_key.pub' |
     awk '{print "<ipv4-da-vps>", $1, $2}' > /tmp/orakel_known_hosts
   cat /tmp/orakel_known_hosts    # <ipv4-da-vps> ssh-ed25519 AAAA...
   ```

3. Na sua máquina, grave os três secrets, com os nomes exatos:

   ```sh
   repo=Orakel-AI-Content/platform
   gh secret set DEPLOY_SSH_KEY --repo "$repo" --env production < ~/.ssh/orakel_deploy
   gh secret set DEPLOY_HOST --repo "$repo" --env production --body '<ipv4-da-vps>'
   gh secret set DEPLOY_KNOWN_HOSTS --repo "$repo" --env production < /tmp/orakel_known_hosts
   gh secret list --repo "$repo" --env production    # os três nomes
   ```

   | Secret               | Valor                                 |
   | -------------------- | ------------------------------------- |
   | `DEPLOY_SSH_KEY`     | Conteúdo de `~/.ssh/orakel_deploy`    |
   | `DEPLOY_HOST`        | `<ipv4-da-vps>`, e não um hostname    |
   | `DEPLOY_KNOWN_HOSTS` | Conteúdo de `/tmp/orakel_known_hosts` |

4. Só depois do primeiro deploy verde (13.6), apague a chave privada e o arquivo temporário.
   Fica só a pública:

   ```sh
   rm ~/.ssh/orakel_deploy /tmp/orakel_known_hosts
   ```

**Trocar a chave** (rotação, ou suspeita de vazamento): gere um par novo (13.1), troque a linha
no `authorized_keys` (13.3) e o secret `DEPLOY_SSH_KEY`. Quem tem a chave vazada só consegue
implantar uma versão que o CI já publicou: ela não dá shell, não lê o `.env` e não altera o
compose.

### 13.5 Aviso a cada deploy

O aviso é a notificação do GitHub sobre o run do `Deploy`. Ela chega a quem fez o merge, então
o merge na `main` é feito pelo dono. Por padrão, o GitHub só avisa das falhas.

1. GitHub → foto do perfil → **Settings** → **Notifications** → **System** → **Actions**.
2. Marque **Email** (e, se quiser, **On GitHub**).
3. Desmarque **Only notify for failed workflows**.

### 13.6 Conferência do primeiro deploy

Faça no primeiro merge que muda o Backoffice ou `infra/vps/**` depois do passo 13.5.

1. Na sua máquina, anote a versão em uso antes do merge:

   ```sh
   ssh orakel-vps "grep '^BACKOFFICE_TAG=' /opt/orakel/.env"
   ```

2. Faça o merge, dispare a entrega e acompanhe o run:

   ```sh
   gh workflow run deploy.yml --repo Orakel-AI-Content/platform
   gh run list --repo Orakel-AI-Content/platform --workflow deploy.yml --limit 1
   gh run watch <id-do-run> --repo Orakel-AI-Content/platform
   ```

3. Confira o resultado:

   | O que conferir               | Como                                                                  |
   | ---------------------------- | --------------------------------------------------------------------- |
   | O run terminou verde         | O resumo do run diz `no ar` e mostra a versão                         |
   | A VPS está na versão nova    | O `BACKOFFICE_TAG` do passo 1 mudou para o SHA do resumo              |
   | Os serviços estão saudáveis  | `ssh orakel-vps 'cd /opt/orakel && docker compose ps -a'`, como na 10 |
   | O aviso chegou               | E-mail do GitHub sobre o run `Deploy`                                 |
   | Os dados continuam           | O Backoffice abre com o que existia antes                             |
   | Os outros sites seguem no ar | Só se a VPS hospedar outros sites pelo Easypanel                      |

4. Com o run verde, apague a chave privada de deploy (13.4, passo 4).

O run saiu vermelho? O resumo diz o motivo, e o `deploy.md` diz o que fazer em cada caso.

### 13.7 Operação do dia a dia

Publicar, mudar um valor, criar uma variável, versão barrada ou revertida, rollback e
recuperação estão no [`deploy.md`](deploy.md).

## 14. Primeira versão do site-builder (`0.0.1`)

A imagem `site-builder` é o motor que gera os sites. Cada versão sai pelo `release.yml` (ADR
0018): ele publica `ghcr.io/orakel-ai-content/site-builder:X.Y.Z` e só depois cria a tag Git
`site-builder-vX.Y.Z`. Ninguém cria essa tag à mão. A primeira versão é lançada uma vez, à mão,
porque o botão do Backoffice ainda não funciona em produção (14.5).

### 14.1 E2E completo verde na `main`

O `release.yml` só sai se o último E2E completo da `main` estiver verde (job `e2e-main`). O E2E
completo não roda sozinho: na sua máquina, dispare, espere terminar e confira antes de lançar:

```bash
gh workflow run e2e.yml --repo Orakel-AI-Content/platform --ref main
gh run list --repo Orakel-AI-Content/platform --workflow e2e.yml --branch main \
  --status completed --limit 5
```

A primeira linha de `workflow_dispatch` tem de estar com `success`. Se estiver com `failure`,
não dispare: o release vai falhar no job `e2e-main` sem gastar o número.

### 14.2 Disparo

Na sua máquina:

```bash
gh workflow run release.yml --repo Orakel-AI-Content/platform --ref main -f version=0.0.1
```

Pelo painel: **Actions** → **Release** → **Run workflow** → branch `main`, versão `0.0.1`.

O número é `0.0.1` de propósito: o botão calcula `0.1.0` como primeira versão, e o
`release.yml` recusa uma tag que já existe. Assim, a `0.1.0` fica livre para o primeiro
lançamento pelo botão.

### 14.3 Acompanhamento

Na sua máquina:

```bash
gh run list --repo Orakel-AI-Content/platform --workflow release.yml --limit 1
gh run watch <id-do-run> --repo Orakel-AI-Content/platform
```

Os jobs rodam em ordem: `Versão válida e livre`, `E2E completo verde na main`,
`Imagem site-builder` e `Tag Git`. Se algum falhar, a tag não é criada e o mesmo número pode
ser disparado de novo depois da correção.

### 14.4 Pacote público

O pacote `site-builder` só passa a existir no GHCR depois do primeiro run verde. Ele é público
(ADR 0022): o pull não usa credencial. No GitHub: organização `Orakel-AI-Content` →
**Packages** → `site-builder` → **Package settings** → **Danger Zone** → **Change visibility**
→ **Public**.

Se a opção **Public** aparecer com "Setting is disabled by organization administrators.", a
organização ainda não permite pacote público. Libere antes, como dono da organização:
`https://github.com/organizations/Orakel-AI-Content/settings/packages` (organização →
**Settings** → **Packages**) → **Package creation** → marque **Public** → **Save**. Isso só
permite a mudança: cada pacote continua privado até alguém trocar a visibilidade dele. Torne
público só o `site-builder`; o `backoffice` e o `infra-runner` ficam privados.

Confira na sua máquina:

| O que conferir                 | Como                                                                                                       |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| O run terminou verde           | `gh run list --repo Orakel-AI-Content/platform --workflow release.yml --limit 1` mostra `success`          |
| A tag foi criada pelo workflow | `gh api repos/Orakel-AI-Content/platform/git/ref/tags/site-builder-v0.0.1` devolve o SHA do commit do run  |
| A imagem baixa sem credencial  | `docker logout ghcr.io && docker pull --platform linux/amd64 ghcr.io/orakel-ai-content/site-builder:0.0.1` |

A imagem só existe para `linux/amd64`, a plataforma da VPS. Sem o `--platform`, um Mac com Apple
Silicon responde `no matching manifest for linux/arm64/v8`: esse erro já prova que o pacote é
público (o manifesto foi lido sem credencial), mas não baixa a imagem.

Depois do `docker logout`, refaça o login do GHCR na sua máquina se você o usava.

### 14.5 O botão "Gerar nova versão"

O caminho normal das versões é o botão do Backoffice, que dispara o mesmo `release.yml`. Ele
não foi usado na `0.0.1` porque o `build-runner`, o único serviço com o
`GITHUB_RELEASE_TOKEN`, ainda não estava instalado em produção: ele entra na seção 15.

Consequências:

- a `0.1.0` fica reservada para o primeiro lançamento pelo botão;
- a `0.0.1` existe no GHCR e no Git, mas não na tabela `releases` do Backoffice, que só recebe
  linha pelo botão. O Backoffice de produção só passa a listar versões a partir da `0.1.0`.

## 15. build-runner e prévia

O `build-runner` é o processo que lança versão do site-builder (14.5), cria a infra de cada site
e faz o render e o publish. Ele fala com o Docker só pelo `docker-socket-proxy` (ADR 0011) e
cria a prévia (`blog-preview`), servida em `preview.<dominio>` pelo Tunnel e pelo Access das
seções 4 e 5.

Faça esta seção depois da 14, com o deploy automático (13) funcionando. Ela usa os mesmos
marcadores do começo do guia e cria os valores da tabela 9.6 marcados com 15.

### 15.1 Capacidade do host

O render roda com 3 vCPUs e 6 GB (`RENDER_LIMITS`, `apps/backoffice/src/domain/builds/plan.ts`).
Num host com menos de 3 vCPUs, o Docker recusa criar o container, e todo build falha.

Na VPS, com o Backoffice no ar:

```sh
nproc       # 3 ou mais
free -g     # 6 ou mais na coluna available, linha Mem
```

Se faltar, aumente o plano da VPS no hPanel antes de seguir.

### 15.2 Buckets `tofu-state` e `build-cache`

O `tofu-state` guarda o estado da infra de cada site (`infra/site/README.md`). O `build-cache`
guarda a saída compactada de cada build, que o publish grava e o rollback reaproveita.

1. Cloudflare → **Storage & databases** → **R2** → **Overview** → **Create bucket**, duas vezes,
   com as mesmas opções do `media-originals` (seção 6):

   | Campo                 | Valor                              |
   | --------------------- | ---------------------------------- |
   | Nome                  | `tofu-state`, depois `build-cache` |
   | Location              | **Automatic**, sem jurisdição      |
   | Default storage class | **Standard**                       |

2. Em cada bucket → **Settings**, confira que ele é privado: **Public Development URL**
   (`r2.dev`) desativada e nenhum domínio em **Custom Domains**.

**Conferência:** R2 → **Overview** lista `media-originals`, `tofu-state` e `build-cache`, os
três sem acesso público.

### 15.3 Credencial S3 do Backoffice no `build-cache`

O publish grava no `build-cache` com as mesmas `S3_*` do Backoffice. A credencial continua uma
só: o token `orakel-media` da seção 6 passa a alcançar também o `build-cache`.

1. R2 → **Overview** → **Account Details** → **API Tokens** → **Manage** → token
   `orakel-media` → **Edit**. Em **Permissions**, mantenha **Object Read & Write** e acrescente
   o bucket `build-cache` ao `media-originals`. Salve. O par não muda.
2. Se o painel não deixar editar os buckets do token, crie outro `orakel-media` com os dois
   buckets, o mesmo filtro de IP (`<ipv4-da-vps>` **e** `<ipv6-da-vps>`) e TTL de 90 dias.
   Anote o par novo: ele troca o `S3_ACCESS_KEY_ID` e o `S3_SECRET_ACCESS_KEY` em 15.8. Apague
   o token antigo só depois do deploy verde de 15.8.

**Conferência:** na lista de tokens, o `orakel-media` mostra os dois buckets. A gravação de
verdade é conferida na VPS em 15.9.

### 15.4 Token de deploy

O `build-runner` entrega este token só ao container do publish. Ele é o `CLOUDFLARE_API_TOKEN`
da tabela 9.6 e serve a três operações: o `wrangler deploy` do Worker de cada site com domínio
personalizado (`tooling/build-site/src/wrangler/targets.ts`), o `wrangler rollback` e a remoção
do Worker (ADR 0028).

1. Ícone do perfil → **My Profile** → **API Tokens** → **Create Token** → **Create Custom
   Token**.
2. Dê o nome `orakel-sites-deploy` e crie as políticas:

   | Tipo    | Permissão           | Acesso   | Recursos                                    |
   | ------- | ------------------- | -------- | ------------------------------------------- |
   | Account | **Workers Scripts** | **Edit** | a conta do projeto                          |
   | Zone    | **Workers Routes**  | **Edit** | **Include** → **All zones from an account** |
   | Zone    | **Zone**            | **Read** | **Include** → **All zones from an account** |

   As zonas dos sites nascem pelo botão "Criar infraestrutura", depois desta seção. Com **All
   zones**, um site novo não exige editar o token. O filtro de IP limita o alcance.

3. Em **Client IP Address Filtering**, crie uma regra **Is in** com `<ipv4-da-vps>` e
   `<ipv6-da-vps>`, como na 3.3.
4. Em **Token expiration**, ponha a data de daqui a 90 dias.
5. **Continue to summary** → **Create Token**. Copie o token na hora.
6. Na sua máquina, confira que ele está ativo:

   ```sh
   curl -s https://api.cloudflare.com/client/v4/user/tokens/verify \
     -H 'Authorization: Bearer <token>'
   ```

   A resposta precisa trazer `"status":"active"`.

O token de deploy não é o de infra (15.5) nem o de leitura de zona (3.3). Cada um tem seu
processo.

### 15.5 Infra dos sites: token, estado e e-mail

Os passos estão em [`infra/site/README.md`](../../infra/site/README.md), "Passos manuais (uma
vez por conta)". Siga-os de lá, sem repetir aqui:

| Passo do README                 | O que sai                                                                  |
| ------------------------------- | -------------------------------------------------------------------------- |
| 1. Bucket `tofu-state`          | O token S3 do bucket (o bucket já existe, 15.2). Nome: `orakel-tofu-state` |
| 2. Token de infra da Cloudflare | `CLOUDFLARE_INFRA_TOKEN`. Nome: `orakel-sites-infra`                       |
| 3. Senha do estado              | `TOFU_STATE_PASSPHRASE`, com 16 caracteres ou mais                         |
| 4. Destino do e-mail            | `INFRA_EMAIL_FORWARD_TO`                                                   |

Os dois tokens seguem as regras de exposição do começo do guia: filtro com `<ipv4-da-vps>` **e**
`<ipv6-da-vps>` e validade de 90 dias. Do token S3 saem o `TOFU_STATE_ACCESS_KEY_ID` e o
`TOFU_STATE_SECRET_ACCESS_KEY`.

**Conferências:** o token de infra responde `"status":"active"` no mesmo `curl` de 15.4; em
**Email** → **Email Routing** → **Destination addresses**, a caixa aparece como **Verified**; a
senha está no gestor de senhas e na cópia offline, porque sem ela o estado não abre.

### 15.6 PAT de versões

O botão "Gerar nova versão" dispara o `release.yml` com um PAT fine-grained, o
`GITHUB_RELEASE_TOKEN` (ADR 0022). Crie-o pelo passo 2 dos "Passos manuais" do
[ADR 0022](../decisions/0022-credencial-do-github.md): dono `Orakel-AI-Content`, só o
repositório `platform`, **Actions: Read and write** e **Contents: Read-only**. Dê o nome
`orakel-release` e validade de 12 meses.

**Conferência:** o valor começa com `github_pat_`. Um PAT clássico (`ghp_…`) é recusado, e o
`build-runner` não sobe.

O passo 1 do ADR, o pacote `site-builder` público, já foi feito na 14.4.

### 15.7 gid do grupo `docker`

O `docker-socket-proxy` lê o socket do Docker com o grupo do `DOCKER_SOCKET_GID`. O padrão do
compose é `0`, que só serve ao Docker Desktop: na VPS, o proxy não abre o socket, e todo build
falha.

Na VPS:

```sh
getent group docker | cut -d: -f3
```

O número impresso é o `DOCKER_SOCKET_GID` de 15.8. Ele não é segredo.

### 15.8 Valores no arquivo cifrado

Na sua máquina, acrescente as linhas pelo passo a passo do `deploy.md`, "Mudar um valor que já
existe" (abrir pelo `sops`, conferir a cifragem, commit numa branch, PR e merge):

| Variável                                    | De onde                          |
| ------------------------------------------- | -------------------------------- |
| `CLOUDFLARE_API_TOKEN`                      | 15.4                             |
| `GITHUB_RELEASE_TOKEN`                      | 15.6                             |
| `CLOUDFLARE_INFRA_TOKEN`                    | 15.5                             |
| `TOFU_STATE_ACCESS_KEY_ID`                  | 15.5                             |
| `TOFU_STATE_SECRET_ACCESS_KEY`              | 15.5                             |
| `TOFU_STATE_PASSPHRASE`                     | 15.5                             |
| `INFRA_EMAIL_FORWARD_TO`                    | 15.5                             |
| `DOCKER_SOCKET_GID`                         | 15.7                             |
| `S3_ACCESS_KEY_ID` e `S3_SECRET_ACCESS_KEY` | 15.3, só se o token foi recriado |

Use a mensagem `chore(infra): acrescenta as variáveis do build-runner`. Antes do push, confira
que nenhuma linha ficou em claro (a saída tem de ser vazia):

```sh
grep -v -e '^#' -e '^sops_' -e 'ENC\[' infra/vps/production.env | cut -d= -f1
```

**Conferência:** a entrega disparada depois do merge (`gh workflow run deploy.yml`) termina verde. O `build-runner` ainda não sobe: o
deploy só atualiza os serviços já instalados. Ele refaz o `/opt/orakel/.env` com os valores
novos.

### 15.9 Primeira subida

Na VPS, depois do deploy verde de 15.8:

1. Confira o ambiente do `build-runner`, como o deploy faz. Sem saída de erro e com código 0, o
   ambiente está completo. Senão, a lista nomeia as variáveis inválidas, sem os valores:

   ```sh
   cd /opt/orakel
   docker compose --profile production config --quiet
   docker compose run --rm --no-deps --no-TTY build-runner \
     node src/bin/check-env.ts build-runner; echo "código $?"
   ```

2. Confira que as credenciais S3 gravam nos dois buckets novos:

   ```sh
   docker compose run --rm --no-deps --no-TTY build-runner node --input-type=module -e '
   import { S3Client, PutObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
   const e = process.env;
   async function check(bucket, accessKeyId, secretAccessKey) {
     const s3 = new S3Client({ endpoint: e.S3_ENDPOINT, region: "auto", forcePathStyle: true,
       credentials: { accessKeyId, secretAccessKey } });
     await s3.send(new PutObjectCommand({ Bucket: bucket, Key: "conferencia.txt", Body: "ok" }));
     await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: "conferencia.txt" }));
     console.log(bucket + ": grava e apaga");
   }
   await check("build-cache", e.S3_ACCESS_KEY_ID, e.S3_SECRET_ACCESS_KEY);
   await check("tofu-state", e.TOFU_STATE_ACCESS_KEY_ID, e.TOFU_STATE_SECRET_ACCESS_KEY);
   '
   ```

   Esperado: `build-cache: grava e apaga` e `tofu-state: grava e apaga`. Um `AccessDenied`
   aponta o token do bucket que falhou (15.3 ou 15.5).

3. Baixe as imagens. A `infra-runner` não é serviço do compose: o `build-runner` só a encontra
   se ela já estiver no host, com a mesma tag do Backoffice. A partir do próximo deploy, ele a
   baixa sozinho:

   ```sh
   docker compose --profile production pull build-runner docker-socket-proxy
   docker pull ghcr.io/orakel-ai-content/infra-runner:"$(grep '^BACKOFFICE_TAG=' .env | cut -d= -f2)"
   ```

4. Suba os dois serviços, nomeados. O `up` também cria a rede `orakel-publish`, onde o
   `build-runner` põe o plano e o apply da infra, o `publish` dos builds e o rollback, e o liga a
   ela para a rede nunca ficar sem container:

   ```sh
   docker compose --profile production up -d build-runner docker-socket-proxy
   docker compose ps -a
   ```

**Conferência:**

| O que conferir                               | Como                                                                                                                     |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Os dois estão rodando                        | No `ps -a`, `build-runner` e `docker-socket-proxy` como `Up`, sem `Restarting`                                           |
| O `build-runner` aceitou o ambiente          | `docker compose logs build-runner` não traz `Variáveis do build-runner inválidas`                                        |
| O proxy abre o socket                        | `docker compose logs docker-socket-proxy` não traz `permission denied`                                                   |
| A `infra-runner` está no host                | `docker image ls ghcr.io/orakel-ai-content/infra-runner` mostra a tag do `BACKOFFICE_TAG`                                |
| A rede `orakel-publish` tem o `build-runner` | `docker network inspect orakel-publish --format '{{range .Containers}}{{.Name}} {{end}}'` mostra `orakel-build-runner-1` |

**Falhou?** `Variáveis do build-runner inválidas` lista os nomes: corrija pelo arquivo cifrado
(15.8) e repita a partir do passo 1. `permission denied` no proxy é o `DOCKER_SOCKET_GID` errado
(15.7).

### 15.10 Deploy seguinte

O deploy atualiza os serviços que já estão instalados. A partir de agora, ele inclui os dois e
confere o ambiente do `build-runner` antes de trocar a versão.

No próximo run do `Deploy` (um merge que muda o Backoffice, ou **Actions** → **Deploy** → o
último run → **Re-run all jobs**), confira no log do job `Implantar na VPS`:

- a linha `deploy: serviços:` lista `build-runner` e `docker-socket-proxy`;
- a linha `deploy: baixando ghcr.io/orakel-ai-content/infra-runner:<sha>` aparece;
- a linha `deploy: conferindo o ambiente de build-runner` não é seguida de erro;
- o run termina verde.

Os containers voltam sozinhos depois de um reboot, como os da seção 10.

### 15.11 Prévia

A prévia sobe na versão mais recente do site-builder com build ok. Antes da primeira versão
registrada no Backoffice, não há nenhuma, e ela fica `sem_versao`:

- Backoffice → **Releases** mostra o aviso "A prévia não tem versão: nenhuma release passou por
  um build ok.";
- `https://preview.<dominio>` passa pelo Access e responde com erro 502 do Tunnel, porque não
  há container `blog-preview`.

A `0.0.1` não conta: ela não está na tabela `releases` (14.5). A prévia sai de `sem_versao`
depois da primeira versão pelo botão "Gerar nova versão" e do primeiro build ok com ela. Para
conferir:

1. Backoffice → **Releases**: o aviso some (prévia no ar) ou mostra "Prévia atualizando para
   …". Se aparecer "A prévia não foi atualizada", o motivo vem junto.
2. Na VPS, o container da versão está de pé:

   ```sh
   docker ps --filter name=orakel-preview- --format '{{.Names}} {{.Status}}'
   ```

   Esperado: `orakel-preview-<versão>` com `(healthy)`.

3. Numa janela anônima, `https://preview.<dominio>/<site>/` cai primeiro no login do Access
   (11.1). Depois do login, abre a página do site.

Com o `build-runner` no ar, a operação dos sites pelo Backoffice segue o [`sites.md`](sites.md):
lançar a primeira versão pelo botão, cadastrar o site, criar a infra dele (nameservers, zona e
o bucket `media-<site>` na credencial S3), publicar, editar e voltar à publicação anterior. O
caminho à mão da infra continua no `infra/site/README.md`.

## 16. Motor de geração

O motor (`generator`, ADR 0034) é o único serviço que fala com o LLM. Só o Backoffice o chama,
pela rede `internal`: o `backoffice-web`, na tela de geração assistida, e o `backoffice-worker`,
nos jobs. Os dois recebem a mesma credencial. Ele não tem porta publicada nem hostname, e nenhum endereço público o
alcança. A imagem é publicada a cada entrega, com o mesmo SHA do Backoffice.

São quatro momentos, todos do dono, nesta ordem:

| Quando                          | Onde                    | Seção |
| ------------------------------- | ----------------------- | ----- |
| Antes do merge do PR do motor   | Sua máquina e Anthropic | 16.1  |
| Antes do merge do PR do motor   | Sua máquina             | 16.2  |
| Depois do merge                 | GitHub (só olhar)       | 16.3  |
| Depois do deploy verde do merge | VPS                     | 16.4  |
| No deploy seguinte              | GitHub (só olhar)       | 16.5  |

Por que há uma subida à mão: o deploy só atualiza os serviços que já estão instalados (seção
13). No primeiro deploy, o motor ainda não tem container, então o deploy não o cria. Foi assim
também com o `build-runner` (15.9). Depois da subida, todo deploy confere o ambiente do motor,
espera ele ficar saudável e volta à versão anterior se ele não ficar.

As chaves dos outros provedores de texto, `GENERATOR_OPENAI_API_KEY` e
`GENERATOR_OPENROUTER_API_KEY` (9.6), não fazem parte desta instalação: são opcionais e entram
quando o provedor for usado. O painel de cada uma, o limite de gasto, a troca a cada 90 dias e
a conferência depois dela estão no [calendário de rotação](rotation.md#itens-de-90-dias).

### 16.1 Gerar os dois valores

**O que fazer:** criar a credencial do Backoffice no motor e a chave da Anthropic do motor.

1. **Credencial (`GENERATOR_SERVICE_TOKEN`)**, na sua máquina. É o Bearer que o Backoffice
   manda ao motor. Precisa ser um valor novo, nunca o do `GENERATOR_TOKEN`:

   ```sh
   openssl rand -hex 32
   ```

   Copie a saída direto para o passo 16.2, sem salvar em arquivo nem no gestor de senhas. O
   arquivo cifrado é a fonte única (9.6).

2. **Chave do provedor (`GENERATOR_LLM_API_KEY`)**, no
   [Console da Anthropic](https://console.anthropic.com): **Settings** → **API keys** →
   **Create Key**, no mesmo workspace `producao` da seção 8, que já tem o limite de gasto. Dê o
   nome `orakel-motor`. A chave aparece uma vez só: copie-a para o passo 16.2.

   É uma chave separada da `LLM_API_KEY` do Backoffice: cada uma pode ser trocada ou revogada
   sem derrubar a outra. A do Backoffice sai quando a geração antiga for removida
   (workspace#188).

**Conferência:** no Console, **API keys** lista a `orakel-motor` como ativa, no workspace
`producao`.

### 16.2 Gravar os valores no arquivo cifrado

**O que fazer:** acrescentar as duas linhas no `infra/vps/production.env` e publicá-las antes
do merge do PR do motor. Na sua máquina, da raiz do checkout:

```sh
cd <platform>
git switch main && git pull --ff-only origin main
EDITOR=nano sops infra/vps/production.env
```

No editor, acrescente no fim (os valores aparecem em claro só aqui dentro), salve e feche:

```sh
GENERATOR_SERVICE_TOKEN=<saída do openssl do 16.1>
GENERATOR_LLM_API_KEY=<chave orakel-motor do 16.1>
```

Confira que as duas linhas ficaram cifradas. Cada uma precisa mostrar
`=ENC[AES256_GCM,data:`, e o segundo comando precisa sair vazio:

```sh
grep -e '^GENERATOR_SERVICE_TOKEN=' -e '^GENERATOR_LLM_API_KEY=' infra/vps/production.env | cut -c1-60
grep -v -e '^#' -e '^sops_' -e 'ENC\[' infra/vps/production.env | cut -d= -f1
```

Faça o commit numa branch, citando só os nomes, e leve à `main` por PR:

```sh
git switch -c chore/variaveis-do-motor
git commit -m 'chore(infra): acrescenta as variáveis do motor de geração' infra/vps/production.env
git push -u origin chore/variaveis-do-motor
gh pr create --fill
gh pr merge --squash
```

**Conferência:**

- o run do `Deploy` disparado depois desse push (`gh workflow run deploy.yml`) termina verde. Ele
  sobe o código atual, que ainda ignora as duas variáveis;
- os dois nomes aparecem na lista de variáveis do arquivo:

  ```sh
  cut -d= -f1 infra/vps/production.env | grep -e GENERATOR_SERVICE_TOKEN -e GENERATOR_LLM_API_KEY
  ```

Depois, avise no PR do motor que os valores estão gravados. O merge só acontece depois disso.

**Falhou?** Se o PR entrar antes dos valores, nada quebra: o deploy é barrado com
`defina GENERATOR_SERVICE_TOKEN` no log e a versão anterior segue no ar. Grave os valores e
leve-os à `main` por PR: a entrega seguinte leva o código novo.

### 16.3 Merge e deploy

**O que fazer:** fazer o merge do PR do motor e esperar o deploy dele.

**Conferência**, no GitHub:

- a entrega disparada depois do merge publica `generator:<sha>` junto com `backoffice:<sha>` (o
  log do passo "Publicar as imagens testadas" cita as duas imagens);
- o run do `Deploy` termina verde. A linha `deploy: serviços:` ainda **não** lista `generator`,
  porque ele não está instalado.

### 16.4 Primeira subida, na VPS

**O que fazer:** conferir o ambiente do motor, baixar a imagem e subir o serviço. Na VPS:

1. Confira o compose e o ambiente do motor, como o deploy faz. Esperado: `ambiente de
generator ok` e `código 0`. Senão, a lista nomeia as variáveis, sem os valores:

   ```sh
   cd /opt/orakel
   docker compose --profile production config --quiet
   docker compose --profile production pull generator
   docker compose --profile production run --rm --no-deps --no-TTY generator \
     node src/bin/check-env.ts generator; echo "código $?"
   docker compose --profile production run --rm --no-deps --no-TTY generator-migrate \
     node src/bin/check-env.ts generator-migrate; echo "código $?"
   ```

2. Suba o motor, nomeado. Antes dele, o `generator-migrate` (dependência no compose) aplica as
   migrações do motor e sai. O `--wait` espera o healthcheck:

   ```sh
   docker compose --profile production up -d --wait generator
   docker compose ps --all generator generator-migrate
   ```

3. Chame o motor a partir do Backoffice. O comando faz uma chamada curta e real ao LLM, de
   custo desprezível:

   ```sh
   docker compose exec -T backoffice-worker node src/bin/generator-test.ts
   ```

**Conferência:**

| O que conferir         | Como                                                                                                                                   |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| O motor está saudável  | No `ps`, `generator` como `Up ... (healthy)`                                                                                           |
| Migrações aplicadas    | No `ps`, `generator-migrate` como `Exited (0)`; `docker compose logs generator-migrate` traz `migrações do motor aplicadas`            |
| Ele aceitou o ambiente | `docker compose logs generator` traz `motor no ar` e não traz `Variáveis do motor inválidas`                                           |
| Só a rede interna      | `docker inspect orakel-generator-1 --format '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}'` mostra só `orakel-internal` |
| Sem porta publicada    | `docker port orakel-generator-1` não mostra nada                                                                                       |
| O Backoffice o chama   | O passo 3 mostra `o motor respondeu:` com `"model":"anthropic:...`                                                                     |

**Falhou?**

- `falha ao migrar o banco do motor` no `logs generator-migrate`: o motor não sobe. Confira se
  o `postgres` está `healthy` e repita o passo 2.
- `Variáveis de generator inválidas` no passo 1: corrija o valor nomeado pelo 16.2 e, depois
  do deploy verde, repita a partir do passo 1.
- O passo 3 mostra `o motor não respondeu em http://generator:3100`: veja
  `docker compose logs generator`. Sem `motor no ar`, o ambiente foi recusado (passo 1).
- O passo 3 mostra `o motor recusou a credencial do Backoffice (401)`: os containers foram
  criados com valores diferentes de `GENERATOR_SERVICE_TOKEN` (um deles é anterior a uma troca
  do valor). Recrie os três com o `.env` atual e repita o passo 3:
  `docker compose --profile production up -d --wait backoffice-web backoffice-worker generator`.
- O passo 3 mostra `o motor respondeu com erro provider_unavailable`: confira no Console da Anthropic se a chave
  `orakel-motor` está ativa e se o workspace tem saldo.

### 16.5 Deploy seguinte

A partir de agora, o deploy inclui o motor. No próximo run do `Deploy` (um merge que muda o
Backoffice ou o motor, ou **Actions** → **Deploy** → o último run → **Re-run all jobs**),
confira no log do job `Implantar na VPS`:

- a linha `deploy: serviços:` lista `generator` e `generator-migrate`;
- as linhas `deploy: conferindo o ambiente de generator` e `de generator-migrate` não são
  seguidas de erro;
- o run termina verde.

Os containers voltam sozinhos depois de um reboot, como os da seção 10.
