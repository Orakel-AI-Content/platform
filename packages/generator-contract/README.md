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

O uso vem separado por tipo de token para o custo ser calculado depois. Execuções e custo
entram de forma aditiva.

## Executar receita

Uma chamada só para gerar e ajustar um texto. O Backoffice manda no pedido o perfil do site e
as instruções extras; o motor devolve a saída da receita e o resumo dos ajustes, que a tela
guarda enquanto a proposta está aberta e reenvia no ajuste seguinte (o motor não o grava).

```ts
import {
  EXAMPLE_RECIPE_ID,
  ExampleRecipeOutputSchema,
  RunRecipeErrorResponseSchema,
  RunRecipeResponseSchema,
} from '@orakel/generator-contract';

if (!response.ok) {
  const { error } = RunRecipeErrorResponseSchema.parse(body);
  if (error.code === 'missing_profile_sections') showMissing(error.missingSections);
}
const { output, recipe, summary } = RunRecipeResponseSchema.parse(body);
const { text } = ExampleRecipeOutputSchema.parse(output); // recipe.id === EXAMPLE_RECIPE_ID
```

| Schema                         | Sentido            | Conteúdo                                                                                                                                                     |
| ------------------------------ | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `RunRecipeRequestSchema`       | Backoffice → motor | `mode` (`generate` ou `adjust`), `recipeId`, `profile`, `extraInstructions` opcional; no ajuste, também `currentOutput`, `comment` (obrigatório) e `summary` |
| `RunRecipeResponseSchema`      | motor → Backoffice | `output`, `recipe` (`id`, `version`), `model`, `usage` e `summary` (pode vir vazio numa geração)                                                             |
| `RunRecipeErrorResponseSchema` | motor → Backoffice | um erro do `ErrorResponseSchema` ou o `MissingSectionsErrorSchema`                                                                                           |
| `MissingSectionsErrorSchema`   | motor → Backoffice | `error.code: 'missing_profile_sections'`, `error.message` e `error.missingSections` (ao menos uma seção)                                                     |
| `ProfileSchema`                | dentro do pedido   | mapa seção → texto; seção ausente ou vazia não é erro de contrato, id fora de `PROFILE_SECTION_IDS` é                                                        |
| `ExampleRecipeOutputSchema`    | saída da receita   | `text` não vazio, para a receita `EXAMPLE_RECIPE_ID`                                                                                                         |

Seções do perfil (`PROFILE_SECTION_IDS`): `theme_audience` (tema e público), `editorial_style`
(linha editorial e estilo), `seo`, `monetization`, `visual_style` e `fact_sheet` (ficha de
fatos, como texto). `output` e `currentOutput` não têm formato no envelope: cada receita
exporta o seu schema de saída aqui, e o motor e o Backoffice validam por ele. Os tetos de
tamanho são constantes: `PROFILE_SECTION_MAX_LENGTH`, `EXTRA_INSTRUCTIONS_MAX_LENGTH`,
`COMMENT_MAX_LENGTH` e `SUMMARY_MAX_LENGTH`. O erro de seção ausente fica fora de `ERROR_CODES`
para o erro comum seguir sem a lista.

Comandos (nesta pasta): `pnpm test` · `pnpm lint` · `pnpm typecheck`.
