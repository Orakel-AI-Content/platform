# Calendário de rotação de segredos

Consulte para saber o que trocar, quando e por onde. Este arquivo guarda só nomes e datas:
nenhum valor de segredo entra aqui, nem em issue, PR ou commit.

- **Quem executa:** o dono. Toda rotação pede um painel (Cloudflare, GitHub, Hostinger,
  Anthropic, OpenAI, OpenRouter) ou a VPS.
- **Como trocar:** [`deploy.md`](deploy.md), "Rotacionar um segredo". O valor novo vai para o
  `infra/vps/production.env` pelo `sops`; o antigo só é revogado depois do deploy verde.
- **Período coberto:** 300 dias a partir de 2026-11-30, ou seja, até 2027-09-26. O que vence logo
  depois está na seção "Fora dos 300 dias".

As datas de criação abaixo foram tiradas do histórico do repositório e das issues, não dos
painéis. **A validade real de cada token é a que o painel mostra.** Confira uma vez, pelos
caminhos da coluna "Onde ver a validade", e corrija este arquivo se alguma data divergir.

## Resumo

| Quando             | O que fazer                                                    |
| ------------------ | -------------------------------------------------------------- |
| até **2027-02-15** | 1ª rodada: os sete itens de 90 dias                            |
| até **2027-05-10** | 2ª rodada: os mesmos sete                                      |
| até **2027-08-02** | 3ª rodada: os mesmos sete                                      |
| até **2027-11-15** | Fora dos 300 dias: a 4ª rodada e os itens anuais e de 12 meses |

As rodadas ficam a cada 12 semanas, e não a cada 90 dias, para sobrar uma semana de folga. Um
token vencido não avisa: a falha aparece no deploy, na criação de infra ou na publicação.

## Itens de 90 dias

Trocar todos no mesmo dia mantém as datas alinhadas. A primeira validade é a mais curta entre
eles: o `orakel-media`, criado por volta de 2026-11-23, vence por volta de **2027-02-21**.

| Item                                        | Variáveis no `production.env`                                  | Criado em (aprox.)      | Vence (aprox.) | Onde ver a validade e recriar                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Seção do `vps-setup.md` |
| ------------------------------------------- | -------------------------------------------------------------- | ----------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------- |
| Token R2 `orakel-media`                     | `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`                     | 2026-11-23              | 2027-02-21     | Cloudflare → **R2 object storage** → **Account Details** → **Manage** (ao lado de API Tokens)                                                                                                                                                                                                                                                                                                                                                                                                                      | 6 e 15.3                |
| Token R2 `orakel-motor-media`               | `GENERATOR_S3_ACCESS_KEY_ID`, `GENERATOR_S3_SECRET_ACCESS_KEY` | a criar (workspace#192) | 90 dias depois | Cloudflare → **R2 object storage** → **Account Details** → **Manage** (ao lado de API Tokens)                                                                                                                                                                                                                                                                                                                                                                                                                      | 6                       |
| Token `orakel-zone-read`                    | `CLOUDFLARE_ZONE_READ_TOKEN`                                   | 2026-11-24              | 2027-02-22     | Cloudflare → **My Profile** → **API Tokens**                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | 3.3                     |
| Token `orakel-sites-deploy`                 | `CLOUDFLARE_API_TOKEN`                                         | 2026-11-25              | 2027-02-23     | Cloudflare → **My Profile** → **API Tokens**                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | 15.4                    |
| Token `orakel-sites-infra`                  | `CLOUDFLARE_INFRA_TOKEN`                                       | 2026-11-25              | 2027-02-23     | Cloudflare → **My Profile** → **API Tokens**                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | 15.5                    |
| Token R2 `orakel-tofu-state`                | `TOFU_STATE_ACCESS_KEY_ID`, `TOFU_STATE_SECRET_ACCESS_KEY`     | 2026-11-25              | 2027-02-23     | Cloudflare → **R2 object storage** → **Account Details** → **Manage** (ao lado de API Tokens)                                                                                                                                                                                                                                                                                                                                                                                                                      | 15.5                    |
| Chave da OpenAI do motor `orakel-motor`     | `GENERATOR_OPENAI_API_KEY`                                     | a criar (workspace#207) | 90 dias depois | Painel da OpenAI → **Settings** → **API keys** → **Create new secret key**, no projeto do motor, com o nome `orakel-motor`; depois do deploy verde, revogue a antiga na mesma lista. Limite de gasto: **Settings** → **Limits**, orçamento mensal do projeto. Troca: [`deploy.md`](deploy.md#rotacionar-um-segredo), "Rotacionar um segredo". Conferência, sem mostrar a chave: no Backoffice, **Provedor de IA** lista a OpenAI como **Disponível**, e **Testar** com a OpenAI no formulário responde             | 9.6                     |
| Chave do OpenRouter do motor `orakel-motor` | `GENERATOR_OPENROUTER_API_KEY`                                 | a criar (workspace#207) | 90 dias depois | OpenRouter → **Settings** → **API Keys** → **Create Key**, com o nome `orakel-motor` e o **Credit limit** da antiga; depois do deploy verde, apague a antiga na mesma lista. Limite de gasto: o **Credit limit** da chave, além do saldo pré-pago em **Credits**. Troca: [`deploy.md`](deploy.md#rotacionar-um-segredo), "Rotacionar um segredo". Conferência, sem mostrar a chave: no Backoffice, **Provedor de IA** lista a OpenRouter como **Disponível**, e **Testar** com a OpenRouter no formulário responde | 9.6                     |

Ao recriar um token, repita o que o original tinha:

- o **mesmo nome**, as **mesmas permissões** e, no R2, os **mesmos buckets**. O `orakel-media`
  alcança três: `media-originals`, `build-cache` e o `media-<site>` de cada site;
- o **filtro de IP** com o IPv4 **e** o IPv6 da VPS;
- a **validade** de 90 dias.

As chaves da OpenAI e do OpenRouter não têm filtro de IP nem validade no painel: os 90 dias são
a regra deste calendário (RN-SEG-04). Ao recriar, repita o **nome** e o **limite de gasto**
(RN-GEN-07). Elas são opcionais: se o provedor não estiver em uso e a variável estiver vazia no
`production.env`, não há o que trocar, e a linha fica para quando a chave for criada.

### 1ª rodada — até 2027-02-15

- [ ] `orakel-media` recriado, par novo no `production.env`, deploy verde, token antigo apagado
- [ ] `orakel-zone-read` recriado, valor novo no `production.env`, deploy verde, antigo revogado
- [ ] `orakel-sites-deploy` recriado, valor novo no `production.env`, deploy verde, antigo revogado
- [ ] `orakel-sites-infra` recriado, valor novo no `production.env`, deploy verde, antigo revogado
- [ ] `orakel-tofu-state` recriado, par novo no `production.env`, deploy verde, token antigo apagado
- [ ] `GENERATOR_OPENAI_API_KEY`: chave nova com o mesmo limite de gasto, valor novo no
      `production.env`, deploy verde, OpenAI **Disponível** e **Testar** respondendo em
      **Provedor de IA**, antiga revogada
- [ ] `GENERATOR_OPENROUTER_API_KEY`: chave nova com o mesmo **Credit limit**, valor novo no
      `production.env`, deploy verde, OpenRouter **Disponível** e **Testar** respondendo em
      **Provedor de IA**, antiga apagada
- [ ] Conferência: o script do passo 2 da seção 15.9 do `vps-setup.md` imprime `grava e apaga`
      para `build-cache` e `tofu-state`, e uma publicação de teste conclui no Backoffice
- [ ] Datas da tabela acima atualizadas neste arquivo, por PR

### 2ª rodada — até 2027-05-10

- [ ] `orakel-media`
- [ ] `orakel-zone-read`
- [ ] `orakel-sites-deploy`
- [ ] `orakel-sites-infra`
- [ ] `orakel-tofu-state`
- [ ] `GENERATOR_OPENAI_API_KEY`, com a conferência em **Provedor de IA**
- [ ] `GENERATOR_OPENROUTER_API_KEY`, com a conferência em **Provedor de IA**
- [ ] Conferência da seção 15.9 e publicação de teste
- [ ] Datas atualizadas neste arquivo

### 3ª rodada — até 2027-08-02

- [ ] `orakel-media`
- [ ] `orakel-zone-read`
- [ ] `orakel-sites-deploy`
- [ ] `orakel-sites-infra`
- [ ] `orakel-tofu-state`
- [ ] `GENERATOR_OPENAI_API_KEY`, com a conferência em **Provedor de IA**
- [ ] `GENERATOR_OPENROUTER_API_KEY`, com a conferência em **Provedor de IA**
- [ ] Conferência da seção 15.9 e publicação de teste
- [ ] Datas atualizadas neste arquivo

## Fora dos 300 dias

Vencem entre novembro e dezembro de 2027, dois meses ou mais depois do período pedido. Estão
aqui para não se perderem: faça junto da 4ª rodada dos itens de 90 dias, **até 2027-11-15**.

| Item                                             | Variáveis ou local                                                      | Criado em (aprox.) | Vence (aprox.)             | Onde trocar                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Seção do `vps-setup.md` |
| ------------------------------------------------ | ----------------------------------------------------------------------- | ------------------ | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| PAT `orakel-vps-ghcr` (leitura do GHCR)          | `docker login` na VPS; não fica no `production.env`                     | 2026-11-23         | 2027-11-23                 | GitHub → **Settings** → **Developer settings** → **Tokens (classic)**; depois refaça o login na VPS                                                                                                                                                                                                                                                                                                                                                                              | 7.1 e 7.2               |
| PAT `orakel-release` (botão "Gerar nova versão") | `GITHUB_RELEASE_TOKEN`                                                  | 2026-11-25         | 2027-11-25                 | GitHub → **Settings** → **Developer settings** → **Fine-grained tokens**                                                                                                                                                                                                                                                                                                                                                                                                         | 15.6                    |
| Tokens internos                                  | `EXPORT_BUILD_TOKEN`, `EXPORT_PREVIEW_TOKEN`, `GENERATOR_TOKEN`         | 2026-11-23         | 2027-11-23                 | `openssl rand -hex 32`, um para cada                                                                                                                                                                                                                                                                                                                                                                                                                                             | 9.5                     |
| Credencial do Backoffice no motor                | `GENERATOR_SERVICE_TOKEN`                                               | 2026-12-01         | 2027-12-01                 | `openssl rand -hex 32`. Um valor só: o Backoffice e o motor leem a mesma variável, e o deploy recria os dois                                                                                                                                                                                                                                                                                                                                                                     | 16.1                    |
| Chave da Anthropic                               | `LLM_API_KEY`                                                           | 2026-12-01         | 2027-12-15                 | Console da Anthropic → **API keys**. A validade de 2027-12-15 é a do painel                                                                                                                                                                                                                                                                                                                                                                                                      | 8                       |
| Chave da Anthropic do motor `orakel-motor`       | `GENERATOR_LLM_API_KEY`                                                 | 2026-12-01         | 2027-12-15                 | Console da Anthropic → **API keys**, workspace `producao`. Separada da `LLM_API_KEY`: troque uma sem a outra. Troca: [`deploy.md`](deploy.md#rotacionar-um-segredo), "Rotacionar um segredo". Conferência: `generator-test.ts` (16.4, passo 3) responde                                                                                                                                                                                                                          | 16.1                    |
| Chave do Google do motor (imagem)                | `GENERATOR_IMAGE_API_KEY`                                               | não criada         | 12 meses depois da criação | Só existe se o Google for escolhido para imagem: hoje as imagens saem pelo OpenRouter, com a `GENERATOR_OPENROUTER_API_KEY`. Google AI Studio → **API keys**: crie a nova, restrinja à **Generative Language API** (Google Cloud Console → **APIs & Services** → **Credentials**) e apague a antiga depois do deploy verde. A chave não expira sozinha: os 12 meses são a regra deste calendário. Troca: [`deploy.md`](deploy.md#rotacionar-um-segredo), "Rotacionar um segredo" | 9.6                     |
| Senha do Postgres                                | `POSTGRES_PASSWORD`                                                     | 2026-11-23         | 2027-11-23                 | `openssl rand -hex 32`. Troque antes a senha dentro do Postgres, na VPS (`deploy.md`)                                                                                                                                                                                                                                                                                                                                                                                            | 9.5                     |
| Chave de deploy `orakel_deploy`                  | Secret do Environment `production` no GitHub e `authorized_keys` da VPS | 2026-11-24         | 2027-11-24                 | Par novo na sua máquina; troque o secret e a linha do `authorized_keys`                                                                                                                                                                                                                                                                                                                                                                                                          | 13.1, 13.3 e 13.4       |
| OAuth App do GitHub (login do Access)            | Client secret, no Zero Trust da Cloudflare                              | 2026-11-23         | 2027-11-23                 | GitHub → OAuth App → **Generate a new client secret**; cole no provedor de login do Zero Trust                                                                                                                                                                                                                                                                                                                                                                                   | 5.2                     |
| Senha de root (hPanel) e senha do `orakel`       | hPanel da Hostinger e a VPS                                             | 2026-11-23         | 2027-11-23                 | hPanel → VPS → senha de root; na VPS, `passwd` para o `orakel`                                                                                                                                                                                                                                                                                                                                                                                                                   | 2.5                     |
| Admin do Easypanel (senha e 2FA)                 | Easypanel                                                               | 2026-11-23         | 2027-11-23                 | Easypanel → **Settings** → **Server** → **Users**                                                                                                                                                                                                                                                                                                                                                                                                                                | 2.8                     |
| Token de leitura do Sentry (aviso no Slack)      | `SENTRY_API_TOKEN`                                                      | 2026-12-01         | 2027-12-01                 | Sentry → **Settings** → **Developer Settings** → **Personal Tokens** ou **Organization Tokens**; permissões `event:read` e `project:read`                                                                                                                                                                                                                                                                                                                                        | 9.6                     |

## Sem data de rotação

Só são trocados numa troca de máquina ou diante de suspeita de vazamento:

- chave SSH `orakel_vps`;
- chaves age da VPS e do dono (9.2);
- `cert.pem` e credencial do Tunnel (seção 4);
- URL do Incoming Webhook do Slack (`SLACK_WEBHOOK_URL`, 9.6): não expira. O `backoffice-worker` e o
  motor (`generator`, aviso de produção parada) usam o mesmo valor: trocá-lo recria no deploy também
  o serviço `generator`. Diante de suspeita de vazamento, gere um webhook novo no app do Slack,
  grave no `production.env` e remova o antigo;
- endereço do Healthchecks.io (`HEARTBEAT_BASE_URL`, 9.6): leva a ping key e não expira. O
  Backoffice e o motor (`generator`, sinal `generator`) usam o mesmo valor: trocá-lo recria no
  deploy também o serviço `generator`. Diante de suspeita de vazamento, gere uma ping key nova em
  Healthchecks.io → projeto → **Settings** → **Ping key**, grave no `production.env` e confira que
  os sinais voltam a chegar;
- DSN do Sentry do motor (`GENERATOR_SENTRY_DSN`, 9.6): não expira e é separado do `SENTRY_DSN` do
  Backoffice. Diante de suspeita de vazamento, crie uma chave nova em Sentry → **Settings** →
  **Projects** → projeto do motor → **Client Keys (DSN)**, grave no `production.env` (o deploy
  recria o serviço `generator`), confirme pelo erro de teste do motor (`apps/generator/README.md`,
  "Provocar um erro de teste") e desative a chave antiga;
- **senha do estado do OpenTofu** (`TOFU_STATE_PASSPHRASE`, 15.5): não tem rotação e não pode ser
  recuperada. Sem ela, o estado dos sites não abre.

## O que este arquivo não guarda

Este arquivo substitui o gestor de senhas só para as **datas**. Continuam precisando de um lugar
seguro fora do repositório, com uma cópia offline:

- as duas chaves age privadas (a da VPS e a do dono): sem a do dono, o `production.env` não é
  mais editável;
- a senha do estado do OpenTofu;
- as chaves SSH privadas (`orakel_vps` e `orakel_deploy`);
- a senha de root, a do `orakel` e a do admin do Easypanel, com o 2FA.

Os demais valores não precisam de cópia: estão cifrados no `infra/vps/production.env`, e a chave
age do dono os decifra (`sops decrypt infra/vps/production.env`).

Também ficam fora daqui, porque não são segredos do projeto: a renovação anual dos dois
domínios no Registro.br e a cobrança da VPS e do Workers Paid.
