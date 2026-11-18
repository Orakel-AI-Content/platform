# Backoffice na VPS

Consulte para instalar ou reinstalar o Backoffice de produção na VPS, atrás do Cloudflare
Tunnel e do Access. Os recursos compartilhados (zona, Tunnel, Access, R2 e tokens) são criados
à mão no painel, na ordem abaixo. Divergiu do que está aqui? Corrija este guia por PR.

Sobem `postgres`, `backoffice-migrate`, `backoffice-web`, `backoffice-worker` e `cloudflared`
(`infra/vps/compose.yaml`). O `build-runner`, a prévia e a infra dos sites ficam para a seção
reservada no fim. Exposição e credenciais seguem o `05-infra-e-operacao.md` do workspace (§9.1
e §9.2): nenhuma porta de entrada, todo hostname atrás do Access, todo token da Cloudflare
restrito ao IP da VPS e com expiração.

Nos comandos, `<dominio>` é o domínio do control plane, `<ip-da-vps>` o IP público (e de saída)
da VPS e `<email-do-dono>` o e-mail de quem usa o Backoffice. Nenhum valor real vai para o Git.

## 1. Pré-requisitos

- **Conta da Cloudflare protegida** (workspace#123): MFA no login e e-mail de recuperação
  próprio.
- **Domínio do control plane** registrado no Registro.br (workspace#124).
- **VPS** com Docker Engine e Compose v2, acesso SSH só por chave e o IP público anotado.
- Na máquina de quem opera: `cloudflared` (para criar o Tunnel e conferir o acesso) e `openssl`.

## 2. Zona do control plane

1. Cloudflare → **Add a domain** → `<dominio>`, plano Free. Não importe registros que apontem
   para a VPS.
2. Anote os dois nameservers que a Cloudflare indicar.
3. Registro.br → domínio → **DNS** → **Alterar servidores DNS** → os dois nameservers acima.
4. Espere a zona ficar **Active** (o painel avisa; pode levar horas).
5. Anote o **Account ID** (página da zona, coluna da direita): ele monta o endpoint do R2.

## 3. Tunnel gerenciado localmente

O Tunnel é gerenciado localmente: o ingress fica versionado no `compose.yaml`
(`configs.cloudflared`), não no painel. Rode na máquina de quem opera, não na VPS — o `cert.pem`
do login administra todos os Tunnels da conta e não deve ficar na VPS.

```sh
cloudflared tunnel login                     # abre o navegador; escolha a zona <dominio>
cloudflared tunnel create orakel-control-plane
# imprime o ID (UUID) e grava ~/.cloudflared/<ID>.json, a credencial do Tunnel
cloudflared tunnel route dns orakel-control-plane admin.<dominio>
cloudflared tunnel route dns orakel-control-plane preview.<dominio>
```

- `CLOUDFLARED_TUNNEL_ID` = o UUID impresso pelo `create`.
- A credencial vai para a VPS, legível pelo usuário da imagem do `cloudflared` (uid 65532):

  ```sh
  scp ~/.cloudflared/<ID>.json <vps>:/tmp/cloudflared-credentials.json
  ssh <vps> 'sudo install -D -o 65532 -g 65532 -m 400 /tmp/cloudflared-credentials.json \
    /etc/orakel/cloudflared-credentials.json && rm /tmp/cloudflared-credentials.json'
  ```

- `CLOUDFLARED_CREDENTIALS_FILE` = `/etc/orakel/cloudflared-credentials.json`.
- Os dois `route dns` criam CNAMEs para `<ID>.cfargotunnel.com`. Confira em DNS → Records.

## 4. Access para `admin.*` e `preview.*`

1. Zero Trust (primeiro acesso: escolha o nome do time e o plano Free).
   - `ACCESS_TEAM_DOMAIN` = `<time>.cloudflareaccess.com` (Settings → Custom pages → Team
     domain), sem `https://`: o Backoffice monta o emissor do JWT como `https://<time>…`.
   - `ACCESS_JWKS_URL` = `https://<time>.cloudflareaccess.com/cdn-cgi/access/certs`.
2. Settings → Authentication → **Login methods**: um provedor que exija MFA (ex.: GitHub ou
   Google com verificação em duas etapas). Desligue o One-time PIN, que não tem MFA.
3. Access → Applications → **Add an application** → Self-hosted:
   - destinos `admin.<dominio>` e `preview.<dominio>` (uma aplicação, um AUD);
   - política **Allow** com Include → Emails → `<email-do-dono>` e Require → Authentication
     method → `mfa`;
   - só o login method do passo 2.
4. `ACCESS_AUD` = **Application Audience (AUD) Tag** da aplicação (Overview da aplicação).

## 5. Bucket R2 e token de mídia

1. R2 → **Create bucket** → `media-originals`. Em Settings, deixe **Public Development URL
   (`r2.dev`)** desativado e sem domínio personalizado: o bucket é privado.
2. R2 → **Manage API tokens** → Create API token:
   - permissão **Object Read & Write**, aplicada só a `media-originals` por enquanto;
   - **TTL** de 90 dias (rotação do §9.2) — anote a data;
   - **Client IP Address Filtering**: `<ip-da-vps>`.
3. Copie o par na hora (o segredo não aparece de novo):
   - `S3_ACCESS_KEY_ID` = Access Key ID;
   - `S3_SECRET_ACCESS_KEY` = Secret Access Key;
   - `S3_ENDPOINT` = `https://<account-id>.r2.cloudflarestorage.com`.

Os buckets `media-<site>` nascem com a infra de cada site (`infra/modules/site/media.tf`).
Quando o primeiro existir, inclua-o neste token (ou crie outro com os dois buckets e troque o
par no `.env`).

## 6. Leitura do GHCR

1. GitHub → Settings → Developer settings → **Personal access tokens (classic)** → só o escopo
   `read:packages`, expiração de 12 meses (§9.2).
2. Na VPS:

   ```sh
   echo '<token>' | docker login ghcr.io -u <usuario-github> --password-stdin
   ```

3. `BACKOFFICE_TAG` = o SHA (completo) do commit da `main` cuja imagem o CI publicou em
   `ghcr.io/orakel-ai-content/backoffice`. Sem ela, o compose pede a tag `local`, que só existe
   no ambiente local. Confira: `docker pull ghcr.io/orakel-ai-content/backoffice:<sha>`.

## 7. `.env` de produção

Na VPS, numa pasta só para a instalação (o Compose lê o `.env` da pasta do `compose.yaml`):

```sh
sudo install -d -m 700 -o "$USER" /opt/orakel
curl -fsSL -o /opt/orakel/compose.yaml \
  https://raw.githubusercontent.com/Orakel-AI-Content/platform/<sha>/infra/vps/compose.yaml
install -m 600 /dev/null /opt/orakel/.env    # edite com os valores abaixo
```

(`<sha>` = o mesmo do `BACKOFFICE_TAG`; repositório privado: copie o arquivo com `scp` de um
checkout nesse commit.)

Gere os segredos com caracteres seguros em URL: a senha do Postgres entra sem escape no
`DATABASE_URL`, e cada token interno precisa de 32 caracteres ou mais.

```sh
openssl rand -hex 32    # um valor novo para cada: POSTGRES_PASSWORD, EXPORT_BUILD_TOKEN,
                        # EXPORT_PREVIEW_TOKEN e GENERATOR_TOKEN
```

| Variável                       | Valor ou origem                                                       |
| ------------------------------ | --------------------------------------------------------------------- |
| `POSTGRES_USER`                | `orakel`                                                              |
| `POSTGRES_PASSWORD`            | `openssl rand -hex 32`                                                |
| `ACCESS_TEAM_DOMAIN`           | Passo 4.1: `<time>.cloudflareaccess.com`                              |
| `ACCESS_JWKS_URL`              | Passo 4.1: `https://<time>.cloudflareaccess.com/cdn-cgi/access/certs` |
| `ACCESS_AUD`                   | Passo 4.4: AUD da aplicação                                           |
| `EXPORT_BUILD_TOKEN`           | `openssl rand -hex 32` (12 meses)                                     |
| `EXPORT_PREVIEW_TOKEN`         | `openssl rand -hex 32` (12 meses)                                     |
| `GENERATOR_TOKEN`              | `openssl rand -hex 32` (12 meses)                                     |
| `S3_ENDPOINT`                  | Passo 5.3: `https://<account-id>.r2.cloudflarestorage.com`            |
| `S3_ACCESS_KEY_ID`             | Passo 5.3                                                             |
| `S3_SECRET_ACCESS_KEY`         | Passo 5.3                                                             |
| `PREVIEW_BASE_URL`             | `https://preview.<dominio>`                                           |
| `DEPLOY_TARGET`                | `cloudflare`                                                          |
| `CONTROL_PLANE_DOMAIN`         | `<dominio>`                                                           |
| `CLOUDFLARED_TUNNEL_ID`        | Passo 3: UUID do `cloudflared tunnel create`                          |
| `CLOUDFLARED_CREDENTIALS_FILE` | Passo 3: `/etc/orakel/cloudflared-credentials.json`                   |
| `BACKOFFICE_TAG`               | Passo 6.3: SHA do commit                                              |
| `LLM_API_KEY`                  | Painel do provedor de LLM, com limite de gasto (90 dias)              |

- As 16 primeiras são obrigatórias no `compose.yaml` (`:?`): sem uma delas, o Compose não sobe
  nada, porque interpola o arquivo inteiro, inclusive o `build-runner`.
- `BACKOFFICE_TAG` e `LLM_API_KEY` não são `:?`, mas o Backoffice não sobe sem elas: a primeira
  escolhe a imagem; sem a segunda, o `env.ts` recusa o boot, salvo com `LLM_MODEL=fixture` (gera
  sem LLM, só para testar a instalação).
- `CLOUDFLARE_ZONE_READ_TOKEN` e `CLOUDFLARE_ACCOUNT_ID` ficam vazias por ora: com
  `DEPLOY_TARGET=cloudflare`, o `backoffice-worker` só as exige ao conferir a zona de um site, o
  que começa com a infra dos sites (seção reservada).
- Opcionais com padrão de produção certo: `POSTGRES_DB` (`orakel`), `IMAGE_REGISTRY`,
  `BUILD_WINDOW_SECONDS` (60), `PUBLISH_DAILY_LIMIT` (10), `LLM_MODEL`. `SENTRY_DSN` e
  `HEARTBEAT_BASE_URL` vazias desligam erros e heartbeats.
- Guarde uma cópia dos segredos fora da VPS (gestor de senhas de quem opera). O gestor de
  segredos na VPS ainda não foi definido (§9.2).

## 8. Subida

```sh
cd /opt/orakel
docker compose --profile production config --quiet    # falha e nomeia a variável que falta
docker compose --profile production pull postgres backoffice-migrate backoffice-web \
  backoffice-worker cloudflared
docker compose --profile production up -d postgres backoffice-migrate backoffice-web \
  backoffice-worker cloudflared
docker compose ps -a
```

Os serviços são nomeados de propósito: sem a lista, o `up` também sobe o `build-runner` e o
`docker-socket-proxy`, que ficam para a seção reservada. Esperado no `ps -a`: `postgres` e
`backoffice-web` `healthy`, `backoffice-migrate` `Exited (0)`, `backoffice-worker` e
`cloudflared` `Up`. Falhou? `docker compose logs <serviço>`: o `env.ts` lista as variáveis
inválidas, sem os valores. No log do `cloudflared`, procure `Registered tunnel connection`.

## 9. Firewall

Nenhuma porta de entrada além do acesso administrativo (§9.1). O `compose.yaml` não publica
portas; o firewall fecha o resto do host.

```sh
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow <porta-ssh>/tcp      # só o SSH; restrinja à origem de quem opera, se fixa
sudo ufw enable
sudo ufw status verbose
```

No painel da Hostinger, deixe o firewall da VPS com a mesma regra (só o SSH). Em
`/etc/ssh/sshd_config`: `PasswordAuthentication no` e `PermitRootLogin no`. Contingência sem
SSH: o console da Hostinger.

## 10. Conferência

Cada item corresponde a um critério de aceite da workspace#107.

**Sem login, o navegador cai no Access** (critério 1). Numa janela anônima, abra
`https://admin.<dominio>`: aparece a tela de login do Access. Pelo terminal:

```sh
curl -sI https://admin.<dominio>/ | grep -i '^location'
# location: https://<time>.cloudflareaccess.com/cdn-cgi/access/login/...
```

**Outro e-mail é negado** (critério 2). Numa janela anônima, entre com outra conta do mesmo
login method: o Access mostra "That account does not have access" e o Backoffice não aparece.
Em Zero Trust → Logs → Access, a tentativa aparece como bloqueada.

**Nenhum endereço contorna a autenticação** (critério 3):

1. Rotas internas respondem 404 pelo hostname público. Sem sessão, o Access responde antes do
   ingress (o `curl` só veria o redirecionamento acima); por isso, autentique-se primeiro:

   ```sh
   cloudflared access login https://admin.<dominio>     # login no navegador, com o dono
   for p in /api/internal/x /api/export/x /api/health; do
     printf '%s ' "$p"
     cloudflared access curl "https://admin.<dominio>$p" -s -o /dev/null -w '%{http_code}\n'
   done
   # /api/internal/x 404 · /api/export/x 404 · /api/health 200
   ```

2. Nenhuma porta da VPS responde ao Backoffice. De fora da VPS:

   ```sh
   nmap -Pn -p- <ip-da-vps>              # só a porta do SSH aberta
   curl -m 5 -k https://<ip-da-vps>/     # sem resposta (timeout ou conexão recusada)
   curl -m 5 http://<ip-da-vps>:3000/    # idem
   ```

   E na VPS, nenhum container escutando no host:

   ```sh
   sudo ss -tlnp | grep -v sshd          # nada de docker-proxy nem de porta 3000
   docker compose ps --format '{{.Name}} {{.Ports}}'   # coluna de portas vazia
   ```

3. `preview.<dominio>` passa pelo mesmo Access: repita o `curl -sI` do critério 1 com ele. Até
   a seção reservada, depois do login ele responde erro do Tunnel: a prévia ainda não existe.

Usar o Backoffice depois do login depende do usuário do dono, criado na #110.

## build-runner e prévia (na #108)

Reservada. A #108 acrescenta aqui o `build-runner`, o `docker-socket-proxy` e a prévia
(`blog-preview`), os buckets `build-cache`, `backups` e `tofu-state`, os tokens de deploy, de
leitura de zona e de infra (`CLOUDFLARE_*`, `TOFU_STATE_*`, `INFRA_*`), o `GITHUB_RELEASE_TOKEN`
e a conferência deles.
