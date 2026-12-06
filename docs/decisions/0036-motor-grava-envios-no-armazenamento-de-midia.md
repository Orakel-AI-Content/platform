# 0036 – Motor grava envios no armazenamento de mídia

- Status: aceito
- Data: 2026-12-05

## Contexto

A capa e as imagens do artigo (workspace#173) são geradas pelo motor e precisam virar mídia do
site. No refinamento, o dono escolheu que o motor grava o arquivo direto no armazenamento e só
avisa o Backoffice para ingerir, em vez de mandar o arquivo por uma rota interna ou dentro da
entrega do artigo. Até aqui o motor só escrevia no Backoffice pela rota interna de conteúdos
(ADR 0034), e não tinha credencial do armazenamento.

O envio manual do Backoffice já grava o arquivo cru em `media-originals/uploads/<site>/` e
enfileira a ingestão, que normaliza a imagem, grava o original e apaga o envio (ADR 0012 do
backoffice).

Permissões do R2 conferidas na documentação da Cloudflare em 2026-12-05
([API tokens](https://developers.cloudflare.com/r2/api/tokens/),
[credenciais temporárias](https://developers.cloudflare.com/r2/api/s3/temporary-credentials/)):
o token criado no painel só se restringe por bucket, nunca por prefixo. A menor permissão que
grava é **Object Read & Write**, que lê, grava e lista os objetos do bucket. Pelas categorias da
API de credenciais temporárias, apagar objeto também conta como gravação. Só as credenciais
temporárias, derivadas de um token pai por uma chamada à API, se restringem por prefixo.

## Decisão

- **Exceção à regra da ADR 0034:** além da entrega do artigo pela rota interna, o motor grava
  arquivos novos no bucket `media-originals`, só sob `uploads/<site>/<uuid>.<ext>`. O Backoffice
  continua dono do registro do envio, da ingestão, das variantes e da mídia.
- **Credencial própria do motor**, separada da do Backoffice (token R2 `orakel-motor-media`), para
  trocar ou revogar uma sem a outra: `GENERATOR_S3_ACCESS_KEY_ID` e
  `GENERATOR_S3_SECRET_ACCESS_KEY` no `production.env`, que chegam ao motor como
  `S3_ACCESS_KEY_ID` e `S3_SECRET_ACCESS_KEY`. O endpoint é o mesmo `S3_ENDPOINT` do Backoffice.
  As três são obrigatórias no boot e no `check-env`.
- **Restrição no R2: só o bucket.** O token é Object Read & Write no `media-originals` e em
  nenhum outro bucket, com validade de 90 dias e o filtro pelos IPs da VPS, como o do Backoffice.
  O R2 não oferece restrição por prefixo nesse token: em tese, a credencial lê, lista, grava e
  apaga qualquer objeto do bucket, inclusive os originais de todos os sites.
- **Restrição a `uploads/` no cliente do motor** (`apps/generator/src/storage/`): a chave é
  montada ali, nunca recebida pronta, com o site em kebab-case, um UUID novo e a extensão de uma
  lista fechada (jpg, png, webp, avif). O que sairia do prefixo é recusado antes de chamar o
  armazenamento. O cliente só tem `PutObject`.
- **Credencial fora de log, erro, resposta e banco:** a falha do armazenamento vira um erro com o
  tipo e o status HTTP, sem a mensagem do S3 nem o erro original, porque a resposta do S3 pode
  citar a chave de acesso.
- **Local:** o SeaweedFS ganha a identidade `generator`, só com `Write` no `media-originals`. No
  local a restrição é maior que no R2: o motor não lê nem lista.

O motor continua sem poder: ler, listar ou apagar objetos (o cliente não tem a operação), gravar
fora de `uploads/`, gravar nos buckets `media-<site>`, `build-cache` e `tofu-state` (o token não
os alcança), registrar a mídia, normalizar a imagem ou criar variantes, e chamar rota de
aprovação ou publicação do Backoffice.

## Alternativas consideradas

- **Rota interna do Backoffice que recebe o arquivo:** foi a suposição do refinamento, mas o
  dono escolheu a gravação direta.
- **Credenciais temporárias do R2 por prefixo:** derivam de um token pai. Com o pai no motor, a
  restrição não protege nada. Com o pai no Backoffice, ele precisaria de mais um token da API e
  de um fluxo para emitir a credencial ao motor, sem equivalente no SeaweedFS local.
- **Reaproveitar o token `orakel-media` do Backoffice:** alcança também o `build-cache` e os
  `media-<site>`, e não pode ser revogado sem parar o Backoffice.

## Consequências

- Um bug no cliente do motor, ou um motor comprometido, alcança o bucket `media-originals`
  inteiro. A defesa é a chave montada no cliente, coberta por teste, e o token separado, que pode
  ser revogado sozinho.
- A rotação do token do motor entra no calendário de 90 dias (`docs/guides/rotation.md`).
- Se o R2 passar a restringir o token por prefixo, o token do motor deve ficar só em `uploads/`, e
  esta ADR muda.
- O `UploadStore` tem dois chamadores, os dois pelo mesmo módulo
  (`apps/generator/src/backoffice/media-uploads.ts`): a etapa do pipeline, que espera a mídia
  ficar pronta, e a rota de outra imagem por comentário (platform#1203), que grava, registra e
  devolve a chave. Nenhum recebe chave pronta.
- Envios do motor que a ingestão não processa ficam em `uploads/`, como os do envio manual (ADR
  0012 do backoffice).
