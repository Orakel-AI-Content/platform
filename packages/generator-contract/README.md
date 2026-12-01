# @orakel/generator-contract

Contrato HTTP entre o Backoffice e o motor de geração (`apps/generator`), que conversam pela
rede interna. Só Zod: um app não importa o outro, e os dois validam pelo mesmo schema.

```ts
import { ErrorResponseSchema, TestCallResponseSchema } from '@orakel/generator-contract';

const body: unknown = await response.json();
if (!response.ok) throw new Error(ErrorResponseSchema.parse(body).error.code);
const { text, model, usage } = TestCallResponseSchema.parse(body);
```

| Schema                   | Sentido            | Conteúdo                                                        |
| ------------------------ | ------------------ | --------------------------------------------------------------- |
| `HealthSchema`           | motor → Backoffice | `status: 'ok'`, versão do motor e `contractVersion`             |
| `TestCallRequestSchema`  | Backoffice → motor | `prompt` (1 a 4000 caracteres, sem espaços nas pontas)          |
| `TestCallResponseSchema` | motor → Backoffice | `text`, `model` usado e `usage` (`inputTokens`, `outputTokens`) |
| `ErrorResponseSchema`    | motor → Backoffice | `error.code` (um de `ERROR_CODES`) e `error.message`            |

O uso vem separado por tipo de token para o custo ser calculado depois. "Executar receita",
execuções e custo entram de forma aditiva. Comandos (nesta pasta): `pnpm test` · `pnpm lint` ·
`pnpm typecheck`.
