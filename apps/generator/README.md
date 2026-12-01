# @orakel/generator

Motor de geração de conteúdo: serviço HTTP interno, chamado pelo Backoffice, único lugar da
plataforma que fala com o LLM (ADR 0034). Nesta versão só tem a base: saúde, credencial,
ambiente validado no boot e encerramento limpo. A chamada ao LLM, a imagem e o deploy vêm nas
Tasks seguintes.

## Rotas

| Rota           | Credencial | Resposta                                                                 |
| -------------- | ---------- | ------------------------------------------------------------------------ |
| `GET /health`  | nenhuma    | 200, `HealthSchema` (`status`, `version`, `contractVersion`)             |
| qualquer outra | Bearer     | sem Bearer válido: 401 `unauthorized`; rota inexistente: 404 `not_found` |

Os erros seguem o `ErrorResponseSchema` do `@orakel/generator-contract`; quem chama decide pelo
`error.code`, nunca pela mensagem.

## Variáveis

| Variável                  | Padrão  | Uso                                                        |
| ------------------------- | ------- | ---------------------------------------------------------- |
| `GENERATOR_SERVICE_TOKEN` | —       | Bearer que o Backoffice manda ao motor (32+ caracteres)    |
| `GENERATOR_PORT`          | `3100`  | Porta do servidor                                          |
| `GENERATOR_VERSION`       | `local` | Versão devolvida pela saúde (em produção, a tag da imagem) |
| `LOG_LEVEL`               | `info`  | Nível do pino                                              |

Ambiente inválido: o processo sai com código 1 e uma linha `fatal` que cita cada variável com
problema, nunca o valor.

## Encerramento

No `SIGTERM` (o `docker stop`) ou `SIGINT`, o servidor para de aceitar conexões, espera as
respostas em andamento terminarem e o processo sai com 0.
