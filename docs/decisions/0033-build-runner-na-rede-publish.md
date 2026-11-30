# 0033 – build-runner na rede publish

- Status: aceito (revisa o 0010: o `build-runner` entra na `orakel-publish` em produção)
- Data: 2026-11-30

## Contexto

Em produção, nenhum serviço do compose usava a `orakel-publish`: só os containers efêmeros que o
`build-runner` cria nela pelo nome (`publish`, `infra-runner` e rollback). O Compose não cria
rede sem serviço, e a correção da platform#976 passou a criá-la no deploy. Entre um deploy e
outro, porém, ela ficava sem container quase o tempo todo, e o Docker a trata como rede sem uso:
a limpeza diária do Docker do Easypanel, ligada na VPS, a removeu, e toda publicação passou a
falhar (platform#986). O `build-runner` não consegue recriá-la, porque o `docker-socket-proxy`
não libera rotas de rede (ADRs 0011 e 0021 do backoffice).

## Decisão

- O `build-runner` passa a `networks: [internal, docker, publish]` no `infra/vps/compose.yaml`,
  como o override local já fazia. O Compose cria a rede no `up` e ela fica com um container de
  longa duração enquanto a pilha está no ar; nenhuma poda de redes sem uso a remove.
- Na tabela do 0010, a linha `orakel-publish` passa a ter também o `build-runner`, que não usa a
  rede: ele só a segura.
- O passo de redes do `deploy.sh` (`UNUSED_NETWORKS`) sai: não há mais rede declarada sem
  serviço.
- O ensaio do deploy (`rehearse.sh`) poda as redes sem uso do projeto depois de iniciar e falha
  se alguma rede das `BUILD_*_NETWORK` sumir.

## Segurança

- O `build-runner` não escuta porta nenhuma: só roda o Graphile Worker, cliente do Postgres. Os
  containers da `publish` ganham um vizinho sem serviço para atacar.
- Ele já sai para a internet pela `internal` (API da Cloudflare, GitHub): nenhuma saída nova.
- Container não roteia entre redes: `publish`, `infra-runner` e rollback continuam sem alcançar
  `backoffice-web`, `postgres` e o `docker-socket-proxy`; "nunca a API interna" segue valendo.
- Os efêmeros rodam sem capabilities e com `no-new-privileges` (ADR 0008 do backoffice), sem
  `NET_RAW` para falsificar ARP na bridge.
- O que piora: o processo que guarda todos os segredos de deploy e de infra passa a dividir a
  bridge com containers que rodam código do site. Risco aceito; é a configuração que o local já
  usa.

## Alternativas consideradas

- Manter a criação no deploy: não protege entre deploys.
- Liberar `/networks/*` no proxy para o `build-runner` criar a rede: amplia o que o Backoffice
  pode fazer no Docker, o que o 0011 do backoffice recusa.
- Serviço novo só para segurar a rede: mais um container e uma imagem a manter para o mesmo
  efeito.
- Outro serviço existente: o `backoffice-worker` daria à `publish` um vizinho com outro conjunto
  de segredos sem motivo; `backoffice-web`, `postgres`, `cloudflared` e o proxy são exatamente o
  que a `publish` não pode alcançar. O `build-runner` é o único que usa a rede, e ela só precisa
  existir quando ele está instalado.

## Consequências

- Rede removida com a pilha parada volta no próximo `up` do Compose.
- Uma `orakel-publish` criada à mão (o contorno da platform#986) é adotada pelo Compose no
  primeiro deploy com esta decisão, sem ser recriada.
- A volta automática a uma versão anterior a esta recria o `build-runner` sem a rede: ela segue
  existindo, mas volta a ser removível até o próximo deploy.
