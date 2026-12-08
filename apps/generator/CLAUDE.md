# generator

Motor de geração (ADR 0034 da raiz): serviço HTTP próprio, o único lugar da plataforma que fala
com o LLM, chamado só pelo Backoffice pela rede interna. Processo Node rodando direto do `.ts`
(`node src/bin/serve.ts`), servidor `node:http` sem framework. Parte do monorepo — regras
gerais no `CLAUDE.md` da raiz.

## Comandos (rodar nesta pasta)

- Subir: `pnpm start` (exige `GENERATOR_SERVICE_TOKEN`, `BACKOFFICE_URL`, `GENERATOR_TOKEN`, `DATABASE_URL`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, fora de `LLM_MODEL=fixture`, `LLM_API_KEY`, com `IMAGE_MODEL=google:…`, `IMAGE_API_KEY` e, com `IMAGE_MODEL=openrouter:…`, `OPENROUTER_API_KEY`; ver `.env.example` da raiz)
- Conferir o ambiente (o que o deploy roda): `node src/bin/check-env.ts generator`
- Imagem (pela raiz): `docker buildx bake --file docker/docker-bake.hcl generator`
- Testar: `pnpm test` · lint / tipos: `pnpm lint` · `pnpm typecheck`
- Banco: `pnpm db:generate` (migração nova) · `pnpm db:migrate` · `pnpm test:contract` (exige `DATABASE_URL`)
- Avaliar uma receita com o modelo real: `pnpm eval <receita>` (à mão, com `LLM_MODEL=anthropic:<modelo>` e `LLM_API_KEY`, `LLM_MODEL=openai:<modelo>` e `OPENAI_API_KEY`, ou `LLM_MODEL=openrouter:<fornecedor>/<modelo>` e `OPENROUTER_API_KEY`, de quem roda; nunca no CI)

## Regras invioláveis

- Toda resposta, inclusive a de erro, segue o `@orakel/generator-contract`; rota nova muda o
  contrato primeiro (aditivo), com o Backoffice no mesmo PR quando ele consome.
- Só `GET /health` é público; toda outra rota passa pelo Bearer (`hasBearer`, tempo constante).
- `GENERATOR_SERVICE_TOKEN` (Backoffice → motor) nunca é o `GENERATOR_TOKEN` (motor →
  Backoffice); nenhum dos dois aparece em log, erro, resposta ou linha do banco.
- Acesso ao Backoffice só em `src/backoffice/`, com `BACKOFFICE_URL` e `GENERATOR_TOKEN`; a
  leitura do publicado é pelo `@orakel/content-client/v1`, nunca cliente próprio. A etapa o usa
  pelo `readPublished` do contexto, já preso ao site do pedido. As escritas são a entrega do
  artigo "em revisão" (`POST /api/internal/v1/contents`, pelo `deliver` do contexto), a entrega
  da versão corrigida, também "em revisão" (`POST /api/internal/v1/contents/<id>/versions`, pelo
  `deliverVersion` do contexto, preso ao conteúdo e à versão-base do pedido de correção), e o
  registro de envio de mídia já gravado (`POST /api/internal/v1/media-uploads`, com a consulta pelo `GET`
  da mesma rota, pelo `storeImage` do contexto; a rota de outra imagem só grava e registra,
  pelo `createImageUploader` do mesmo módulo, sem a consulta); o motor nunca chama rota de
  aprovação ou publicação.
- A única outra escrita (ADR 0036 da raiz) é gravar envio novo no armazenamento de mídia, só pelo
  `UploadStore` de `src/storage/`: `PutObject` em `media-originals/uploads/<site>/<uuid>.<ext>`,
  com a chave montada e conferida ali antes da chamada. Nunca receba chave pronta, nunca
  acrescente leitura, listagem, remoção ou outro bucket: o token do R2 alcança o bucket inteiro, e
  a restrição a `uploads/` é só a do cliente. Registrar o envio e ingerir é do Backoffice; o
  registro leva sempre a chave devolvida pelo `putUpload`, nunca uma montada de novo. A
  credencial (`S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`) nunca vai para log, erro, resposta
  nem banco: erro do S3 vira `UploadStoreError`, sem a mensagem nem o `cause`.
- `process` só no `src/bin/`; o servidor recebe o ambiente já validado e os modelos como um
  `ModelSet`. O modelo de texto de uma geração nunca é guardado: peça-o ao `forRecipe` a cada
  chamada paga, antes de abrir a execução (ele lê a configuração do provedor de IA em vigor, sem
  cache); se ele rejeitar, responda o erro e não chame o provedor. Use o `modelOrMissingKey`: o
  provedor em vigor sem chave não rejeita, vira um `ProviderKeyMissingError` que o `generateLogged`
  registra como execução falha (`provider_key_missing`), sem chamar o provedor. As chaves dos
  provedores de texto (`LLM_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`) ficam na função de
  resolução criada no `bin/serve.ts`, fora do contexto das rotas; o `resolveModel` escolhe a do
  provedor do modelo.
- Id de modelo: separe só no primeiro `:` (`openrouter:<fornecedor>/<modelo>:<variante>` tem `/`
  e um segundo `:`); nunca `split(':', 2)`. Provedor de texto novo entra como ramo do
  `resolveModel`, no `IMPLEMENTED` e no `MODEL_CATALOG` de `llm/catalog.ts`, no formato de
  `LLM_MODEL` do `env.ts` e no `searchFor` de `llm/search.ts`, com a busca dele. Os três
  provedores têm busca; o "sem busca" (`undefined`, pesquisa sem fontes com `searched: false`) é
  resto provisório da platform#1259 e sai na platform#1264: não devolva "sem busca" para
  provedor novo nem reaproveite esse caminho.
- Variável nova no `env.ts`: o `check-env.ts` a confere sozinho (mesmo schema); acrescente-a ao
  serviço `generator` do `infra/vps/compose.yaml` e à tabela 9.6 do `vps-setup.md`.
- Chamada ao LLM com `maxRetries: 0`; a chave e a mensagem do provedor nunca vão para log nem resposta.
- Custo de texto pela tabela de `src/pricing.ts`, menos no OpenRouter, que grava o custo informado
  na resposta (`reportedCostUsd` do modelo resolvido, `src/llm/model.ts`) e deixa a tabela de
  reserva. Nunca some o preço de tabela da busca ao valor informado, nem use soma parcial dos
  passos. Provedor novo com custo informado implementa o mesmo leitor; os demais ficam sem ele.
- Geração (toda chamada paga fora da `/v1/test-call`) passa pelo registro de `src/executions.ts`:
  abre a linha antes de chamar o LLM, não chama se não abrir, e fecha em todo caminho. Vale para
  a imagem: só pelo `generateImageLogged` (`src/llm/generate-image.ts`), e na etapa só pelo
  `generateImage` do contexto, com o modelo em vigor lido a cada imagem
  (`settingsImageModel`; nunca um modelo de imagem fixado no boot); provedor de imagem novo
  implementa `ResolvedImageModel`
  (`src/llm/image.ts`) e entra com o preço por imagem em `IMAGE_PRICE_USD`. O do Google
  (`src/llm/image-google.ts`, ADR 0037 da raiz) recebe a `IMAGE_API_KEY` só por parâmetro e chama
  com `maxRetries: 0`; modelo ou preço novo do Google muda a tabela e, se mudar a forma de
  cobrar, a ADR. O do OpenRouter (`src/llm/image-openrouter.ts`, ADR 0042 da raiz) recebe a
  `OPENROUTER_API_KEY` dos textos só por parâmetro, chama o endpoint de imagens por `fetch`, uma
  vez, e devolve o custo informado (`usage.cost`) em `costUsd`: a chamada registrada grava esse
  valor e só cai no preço de tabela quando ele não vem. Não leia o corpo de uma recusa: só o
  status sai do provedor.
- Modelo novo na configuração do provedor de IA: só no `MODEL_CATALOG` de `src/llm/catalog.ts`
  (lista fechada, no formato do `LLM_MODEL`); o preço continua só no `PRICING`. As rotas de
  configuração (`src/routes/settings.ts`) recebem do boot a disponibilidade como booleano, nunca
  a chave, e a mensagem de recusa não repete o valor recebido. Modelo de imagem novo na
  configuração: só no `IMAGE_MODEL_CATALOG` do mesmo arquivo (no formato do `IMAGE_MODEL`, de um
  provedor que o `resolveImageModel` saiba chamar), com o preço só no `IMAGE_PRICE_USD`. Gravar
  sem `image` nunca apaga a escolha de imagem já salva.
- Receita nova: módulo em `src/recipes/`, acrescentado a `RECIPES` no `registry.ts`; o schema
  de saída e o id ficam no `@orakel/generator-contract` (o Backoffice também valida a saída).
  Mudou instruções ou formato → suba a `version`. A montagem do pedido continua pura.
- Receita nova ou `version` nova: casos em `evals/<receita>/cases.json` e o `result.json` de uma
  rodada com `pnpm eval` no mesmo PR. Sem a chave (é do dono), pare e entregue a ele o comando.
- Nunca importe `apps/backoffice`: o que os dois compartilham vira pacote.
- Toda tabela do motor fica no schema `generator` (`generator.table`), com o controle das
  migrações em `generator.__drizzle_migrations`; nada no `public` nem chave estrangeira para o
  Backoffice. Migrações só aditivas. Exceção: a fila do Graphile, no schema `generator_worker`
  (`QUEUE_SCHEMA`), nunca no `graphile_worker` do Backoffice.
- Task nova da fila: fábrica em `src/jobs/tasks/`, acrescentada a `generatorTasks` no
  `src/jobs/task-list.ts`. O runner roda no processo do `serve.ts`; nada de serviço à parte.
- Pipeline novo: módulo em `src/pipelines/`, acrescentado a `PIPELINES` no `registry.ts`. A etapa
  só devolve um objeto JSON; a chamada paga dela passa pelo `callRecipe` do contexto (execução
  ligada à etapa). Concluir a etapa e enfileirar a seguinte ficam na mesma transação.
- Leitura da web só pelo `callRecipeWithWeb` do contexto, com as ferramentas fechadas em
  `src/llm/search.ts`, por provedor: a busca, com ou sem a leitura de página, e nada mais (ADR
  0035 da raiz). Nunca acrescente ferramenta a uma chamada nem passe ferramenta por parâmetro;
  outro provedor de busca ou outra versão das ferramentas muda a ADR.
  O que a busca exige da chamada (o teto da OpenAI, `max_tool_calls`) também fica na busca
  (`WebSearch.providerOptions`); as fontes vêm sempre do que a ferramenta devolveu, nunca das
  citações do texto. No OpenRouter, a busca roda no servidor e o que ela devolve são as anotações
  `url_citation` (`sources` do passo) e a contagem no corpo da resposta
  (`WebSearch.readsResponseBody`); o `maxUses` vai fora do tipo do pacote, e subir a versão dele
  pede conferir o teste do corpo do pedido (`max_uses: 5`).
- Conteúdo de fora (página lida na web, anexo) só entra no pedido ao LLM como material de
  consulta, pelo parâmetro `references` do `buildRecipePrompt`: nunca no `system`, nunca como
  instrução extra, nunca concatenado à mão. Não mude o bloco nem a regra dele sem rodar
  `pnpm eval reference-test`.
- Teste de contrato só toca banco descartável próprio (`test/contract/helpers.ts`): o CI roda o
  do Backoffice no mesmo Postgres, ao mesmo tempo.

## Documentação (leia sob demanda)

- `README.md` – rotas, variáveis, banco e encerramento
- `docs/decisions/0034-motor-de-geracao-como-servico-proprio.md` (raiz) – por que é assim
- `docs/decisions/0035-leitura-externa-do-motor-so-busca-e-le.md` (raiz) – leitura da web, preço e limites da busca
- `docs/decisions/0036-motor-grava-envios-no-armazenamento-de-midia.md` (raiz) – gravação de envios e limites da credencial
- `docs/decisions/0037-provedor-de-imagem-do-google.md` (raiz) – provedor de imagem, preço por imagem e limites
- `packages/generator-contract/README.md` – os schemas
