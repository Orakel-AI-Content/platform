# @orakel/generator

Motor de geração de conteúdo: serviço HTTP interno, chamado pelo Backoffice, único lugar da
plataforma que fala com o LLM (ADR 0034). Nesta versão tem saúde, credencial, ambiente
validado no boot, encerramento limpo e a chamada de teste ao LLM, com o modo `fixture`.

## Rotas

| Rota                 | Credencial | Resposta                                                                                                                                                                  |
| -------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /health`        | nenhuma    | 200, `HealthSchema` (`status`, `version`, `contractVersion`)                                                                                                              |
| `POST /v1/test-call` | Bearer     | 200, `TestCallResponseSchema` (`text`, `model`, `usage`); corpo fora do `TestCallRequestSchema`: 400 `bad_request`; erro ou prazo do provedor: 503 `provider_unavailable` |
| qualquer outra       | Bearer     | sem Bearer válido: 401 `unauthorized`; rota inexistente: 404 `not_found`                                                                                                  |

Os erros seguem o `ErrorResponseSchema` do `@orakel/generator-contract`; quem chama decide pelo
`error.code`, nunca pela mensagem.

## Variáveis

| Variável                  | Padrão                       | Uso                                                        |
| ------------------------- | ---------------------------- | ---------------------------------------------------------- |
| `GENERATOR_SERVICE_TOKEN` | —                            | Bearer que o Backoffice manda ao motor (32+ caracteres)    |
| `GENERATOR_PORT`          | `3100`                       | Porta do servidor                                          |
| `GENERATOR_VERSION`       | `local`                      | Versão devolvida pela saúde (em produção, a tag da imagem) |
| `LLM_MODEL`               | `anthropic:claude-haiku-5-5` | `fixture` (sem rede) ou `anthropic:<modelo>`               |
| `LLM_API_KEY`             | —                            | Chave do provedor; obrigatória fora de `fixture`           |
| `LOG_LEVEL`               | `info`                       | Nível do pino                                              |

Ambiente inválido: o processo sai com código 1 e uma linha `fatal` que cita cada variável com
problema, nunca o valor.

## Preços

A tabela de preços por modelo fica em `src/pricing.ts`, versionada no código: preço novo ou
alterado entra por PR, nunca por variável de ambiente. Os valores são dólares por milhão de
tokens de entrada e de saída, na chave do `LLM_MODEL`. Um modelo pode ter a faixa de prompt
longo (`longPrompt`): acima do limite de tokens de entrada, a chamada inteira usa os preços
dela. `costUsd(modelo, uso)` devolve o custo em dólares, ou `null` (desconhecido, nunca zero)
para modelo fora da tabela. O `fixture` custa zero.

## Chamada de teste ao LLM

Uma tentativa só (`maxRetries: 0`), até 200 tokens de saída e prazo de 3 s, abaixo dos 4 s
do cliente do Backoffice: com o provedor lento, o motor responde `provider_unavailable` antes
de o cliente desistir. A mensagem do provedor não é repassada nem logada; o log leva só o
status HTTP. Em `fixture`, a resposta sai do modelo simulado do AI SDK, sem rede, com texto e
uso fixos (`src/llm/fixture.ts`).

## Imagem e deploy

Imagem `generator` (`apps/generator/Dockerfile`), no grupo `images` do bake, com a mesma tag do
Backoffice. No compose da VPS, o serviço `generator` fica só na rede `internal`, sem porta
publicada, com healthcheck no `GET /health` e limite de CPU e memória. Lá, o `LLM_API_KEY` do
motor vem da `GENERATOR_LLM_API_KEY`, separada da chave do Backoffice.

Antes da troca de versão, o `deploy.sh` roda a conferência do ambiente com a imagem nova:

```sh
node src/bin/check-env.ts generator   # 0 ok · 1 ambiente inválido · 2 serviço desconhecido
```

A primeira subida em produção é feita pelo dono (`docs/guides/vps-setup.md`, seção 16). Antes
dela, o deploy não cria o motor.

## Encerramento

No `SIGTERM` (o `docker stop`) ou `SIGINT`, o servidor para de aceitar conexões, espera as
respostas em andamento terminarem e o processo sai com 0.
