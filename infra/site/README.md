# infra/site

A raiz OpenTofu de **um site** cria a zona, as configurações, o DNS, o e-mail, as regras da
zona e o bucket de mídia desse site (ADR 0027). Ela usa o módulo `../modules/site`. Cada site tem o seu próprio estado,
`sites/<SITE_ID>.tfstate`, no bucket `tofu-state` do R2. O estado e o plano são cifrados.

Quem roda o `plan` e o `apply` é o build-runner, na VPS, pela imagem `infra-runner`
(`docker/infra-runner`). Ela traz esta raiz, o módulo e o provider espelhado, e grava os
resultados no volume `/infra` (contrato em `@orakel/build-contract`). Os comandos abaixo servem
também para rodar à mão, a partir de uma máquina com o IP liberado no token.

## Passos manuais (uma vez por conta)

1. **Bucket `tofu-state`.** No R2, crie um bucket privado `tofu-state`. Depois, em R2 →
   **Manage API Tokens → Create API token**, crie um token com permissão **Object Read & Write**
   só nesse bucket. Guarde o _Access Key ID_ e o _Secret Access Key_.
2. **Token de infra da Cloudflare.** Em **My Profile → API Tokens → Create Token → Custom
   token**, crie o token com:
   - recurso **Include → All zones from an account**, na conta da rede de sites;
   - **Client IP Address Filtering** só com o IP da VPS;
   - validade definida (renove antes de vencer);
   - as permissões abaixo.

   | Grupo   | Permissão                     | Acesso |
   | ------- | ----------------------------- | ------ |
   | Account | Account Settings              | Read   |
   | Zone    | Zone                          | Edit   |
   | Zone    | Zone Settings                 | Edit   |
   | Zone    | DNS                           | Edit   |
   | Zone    | Email Routing Rules           | Edit   |
   | Zone    | Cache Settings (Tiered Cache) | Edit   |
   | Zone    | Cache Rules                   | Edit   |
   | Zone    | Dynamic URL Redirects         | Edit   |
   | Zone    | Zone WAF                      | Edit   |
   | Zone    | Bot Management                | Edit   |
   | Account | Workers R2 Storage            | Edit   |

   As regras da zona (redirect do `www`, rate limiting, WAF e cache da mídia) são _rulesets_,
   um por fase. O R2 é recurso da conta: o token cria o bucket `media-<SITE_ID>` e o domínio
   `media.<domínio>`.

   A criação de zona também exige **Account → Zone → Edit**. Se o painel separar as duas,
   dê as duas. A mesma **Zone → Zone → Edit** cobre a leitura que a adoção da zona usa
   (seção "Zona já existente na conta"); não há permissão a mais.

3. **Senha do estado.** Gere uma senha com pelo menos 16 caracteres, por exemplo com
   `openssl rand -base64 32`. Guarde-a no ambiente da VPS e numa cópia offline, junto da chave
   dos backups. Sem ela, o estado não abre e precisa ser reconstruído por importação.
4. **Destino do e-mail.** Em **Email → Email Routing → Destination addresses**, cadastre a
   caixa central uma única vez e confirme o e-mail de verificação. O endereço é da conta, não
   da zona, por isso não fica no módulo: com um estado por site, ele seria criado de novo a
   cada site.

No ambiente da VPS, o build-runner recebe o token do passo 2 em `CLOUDFLARE_INFRA_TOKEN`, as
credenciais do passo 1 em `TOFU_STATE_ACCESS_KEY_ID` e `TOFU_STATE_SECRET_ACCESS_KEY`, a senha
do passo 3 em `TOFU_STATE_PASSPHRASE` e a caixa do passo 4 em `INFRA_EMAIL_FORWARD_TO`, além do
`CLOUDFLARE_ACCOUNT_ID`. A tag da imagem é a do `BACKOFFICE_TAG` (`.env.example`).

## Passos manuais (por site)

1. **Nameservers.** Depois do `apply`, troque no registrador os nameservers do domínio pelos
   da saída `name_servers`.
2. **Crawler Hints.** O provider v5 não o declara. O `apply` do `infra-runner` o liga pela rota
   de flags da zona (`POST /zones/{zone_id}/flags/products/cache/changes`, com
   `crawlhints_enabled`), que a Cloudflare não documenta. Por isso, uma falha não derruba o
   `apply`: o `infra-apply.json` traz `crawlerHints: "falhou"`. Nesse caso, ou no `apply` à mão,
   ligue em **Caching → Configuration → Crawler Hints**, na zona do site.

## Execução

As credenciais entram só pelo ambiente:

```sh
export CLOUDFLARE_API_TOKEN=...        # token de infra (passo 2)
export AWS_ACCESS_KEY_ID=...           # token S3 do tofu-state (passo 1)
export AWS_SECRET_ACCESS_KEY=...
export TF_VAR_state_passphrase=...     # senha do estado (passo 3)
```

As variáveis do site entram por `-var`. O `SITE_ID` define a chave do estado, por isso ele vai
também no `init`:

```sh
cd infra/site
vars="-var site_id=<SITE_ID> -var cloudflare_account_id=<conta> -var domain=<domínio> -var email_forward_to=<caixa central>"
tofu init -reconfigure $vars
tofu plan $vars -out=site.tfplan     # leia o plano
tofu apply site.tfplan
tofu output name_servers
```

No `apply` à mão, o Crawler Hints não é ligado: siga o passo 2 acima.

Por padrão, só `contato@<domínio>` é encaminhado. Para outros endereços, passe
`-var 'email_aliases=["contato","imprensa"]'`. Qualquer outro endereço é descartado.

## Zona já existente na conta

A zona do domínio pode já existir na conta, criada por fora do `infra-runner`, sem estar no
estado do site. Nesse caso o plano a adota em vez de criá-la, e a Cloudflare não recusa o nome
repetido (erro 1061). O bloco `import` de `import.tf` importa `module.site.cloudflare_zone.site`
pelo ID da variável `zone_import_id`:

- no `infra-runner`, o `plan` em modo de criação (criar, reaplicar e a conferência) consulta a
  zona por nome e conta (`GET /zones?name=<domínio>&account.id=<conta>`, pelo
  `docker/infra-runner/zone-id.sh`, com o token de infra) e preenche `TF_VAR_zone_import_id`.
  Sem zona, a variável fica vazia e o plano cria a zona. O plano de destruição nunca consulta
  nem importa;
- a importação fica no plano salvo: o estado só muda no `apply`, depois da confirmação. A zona
  adotada sem diferença não aparece no resumo do plano, e a etapa "Endereço" sai vazia;
- com a zona já no estado, sob o mesmo ID, o bloco não faz nada.

À mão, passe `-var zone_import_id=<ID da zona>` no `plan`. Os registros, regras e bucket criados
à mão na zona adotada não são adotados: se um deles conflitar com o do módulo (SPF, `_dmarc`,
`www`), o `apply` falha na etapa do recurso, e a saída é apagar o registro feito à mão.

## O que o módulo cria além da zona e do e-mail

- **`www`**: um registro `AAAA 100::` com proxy e uma regra que redireciona (301) para o
  domínio raiz, com caminho e query. O domínio raiz é do `wrangler`.
- **Rate limiting** em `/_e/*`: a única regra do plano Free, 10 s por IP e por data center.
  O limiar é `events_rate_limit_requests` (padrão 200).
- **WAF**: uma regra que bloqueia os user-agents de `training_crawler_user_agents`, os crawlers
  de treinamento de `packages/core/src/crawlers.ts` sem os tokens `-Extended`. Revise as duas
  listas juntas a cada trimestre.
- **Bot management**: Bot Fight Mode e `robots.txt` gerenciado desligados, bloqueio de
  crawlers de IA da Cloudflare ligado (ADR-026).
- **Mídia**: bucket `media-<SITE_ID>`, domínio `media.<domínio>` (TLS 1.2), `r2.dev`
  desligado e cache de borda de um ano para esse host.

## Remoção

O módulo não tem trava contra remoção no código: a trava é o Backoffice, que só deixa
o admin remover um site pausado, depois de ver o resumo do plano real e digitar o domínio (ADR
0027). No `infra-runner`, o `plan` com `INFRA_MODE=destroy` gera o plano de destruição
(`tofu plan -destroy -out`), e o `apply` desse plano grava `status: "destroyed"`, sem saídas e
sem Crawler Hints.

O destroy pressupõe o bucket `media-<SITE_ID>` vazio: o R2 recusa apagar um bucket com objetos.
O objeto de estado `sites/<SITE_ID>.tfstate` fica no `tofu-state`, vazio e reaproveitável para
criar o site de novo. À mão, com as mesmas variáveis da execução:

```sh
tofu plan $vars -destroy -out=site.tfplan   # leia o plano
tofu apply site.tfplan
```

## Resultado do primeiro `apply` real

O primeiro site (`minhahorta.net`) teve a infra aplicada em produção em 2026-11-26, pelo botão
do Backoffice (workspace#144). O que foi conferido, de fora, em 2026-11-26 e 2026-11-30:

| Item                                           | Resultado                                                                                                                                                                                                         |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SPF ao lado do Email Routing                   | Confirmado: um único TXT, o do módulo. Ligar o Email Routing não acrescentou um segundo SPF.                                                                                                                      |
| MX do Email Routing                            | Criados ao ligar o Email Routing (`cloudflare_email_routing_settings`): `route1`, `route2` e `route3.mx.cloudflare.net`. O módulo não os declara.                                                                 |
| Regras de rate limiting e do WAF no plano Free | Aceitas: o apply concluiu a etapa "Regras", e um pedido com user-agent de crawler de treinamento (`GPTBot`, `ClaudeBot`, `CCBot`) recebe 403.                                                                     |
| Bots de busca por IA                           | Um pedido com user-agent `PerplexityBot` ou `OAI-SearchBot` recebe 200. O teste usou só o user-agent, de um IP comum: não prova o comportamento com o bot verdadeiro, que a Cloudflare identifica também pelo IP. |
| Cookie `__cf_bm`                               | Não é gravado na resposta do site.                                                                                                                                                                                |
| HTTPS, HSTS e TLS mínimo                       | `http://` redireciona (301), o HSTS vem com `includeSubDomains` e o TLS 1.1 é recusado.                                                                                                                           |
| `www` e mídia                                  | `www` redireciona (301) para o domínio raiz com caminho e query; `media.<domínio>` resolve.                                                                                                                       |
| Travamento do estado no R2 (`use_lockfile`)    | Os planos e os applies de 2026-11-26 gravaram o estado sem erro de trava. Duas execuções simultâneas no mesmo site não foram testadas.                                                                            |

Ainda sem conferir:

- O Crawler Hints pela rota de flags com o token de infra: o resultado (`ligado` ou `falhou`)
  está na execução concluída, no histórico do site. Se falhou, falta permissão ao token ou a
  rota mudou, e vale o passo manual acima.
- Que o rate limiting de `/_e/*` não atinge leitores reais: só dá para medir com audiência.
- O encaminhamento de `contato@<domínio>` e o descarte do resto: envie um e-mail de teste.

Três defeitos apareceram nesse primeiro apply e foram corrigidos no módulo:

- A zona já existia na conta, e o apply falhava com o erro 1061 da API. O plano passou a
  adotar a zona existente (platform#977).
- O recurso `cloudflare_email_routing_dns` enviava o domínio raiz num campo que só aceita
  subdomínio (erro 2007). Saiu do módulo: os MX vêm de ligar o Email Routing (platform#982).
- A reaplicação acusava "inconsistent result" em `support_subaddress`, defeito do provider
  5.28.1 corrigido na 5.29.0. O módulo declara o valor (platform#984).

## CI

O CI roda `tofu fmt -check -recursive infra` e `tofu validate` nesta raiz, com
`init -backend=false`, sem nenhuma credencial.
