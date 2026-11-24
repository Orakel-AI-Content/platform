# 0030 – Deploy do Backoffice por push, com chave restrita

- Status: aceito
- Data: 2026-11-23

## Contexto

O deploy do Backoffice é manual: o dono descobre a imagem mais recente, copia o compose para a
VPS, edita a versão por SSH e sobe os serviços (`docs/guides/vps-setup.md`, seção 13). A imagem e
o compose podem sair de commits diferentes: o `images.yml` não dispara com mudança só em
`infra/vps/**`, e a primeira instalação subiu com um compose sem o `cloudflared` porque a imagem
mais recente era anterior a ele (workspace#131).

A Story workspace#131 pede que todo merge na `main` que altere o Backoffice ou a configuração de
produção chegue sozinho à VPS, com aplicação e configuração da mesma versão. Duas regras em vigor
impedem que o GitHub Actions faça isso:

- **"Nenhuma máquina chama a VPS"**: a VPS não tem porta de entrada além do SSH administrativo, e
  o Backoffice só é alcançado pelo Tunnel, que é conexão de saída (`05-infra-e-operacao.md` do
  workspace, §9.1; `docs/guides/vps-setup.md`).
- **"CI sem segredos / nenhum segredo de produção no GitHub"**: os workflows só usam o
  `GITHUB_TOKEN` (ADR 0001, ADR 0008, `.claude/rules/ci.md`).

O ADR 0008 deixava o deploy para "OpenTofu e Ansible no primeiro deploy". A instalação do servidor
segue manual (gatilho de automação em workspace#99); o que falta automatizar é só a troca de
versão.

## Decisão

- **Push por SSH.** Um workflow `deploy.yml`, disparado quando o `images.yml` termina com sucesso
  na `main`, entra na VPS por SSH e pede a troca para o SHA do commit.
- **Chave de deploy dedicada e restrita.** Um par de chaves só para o deploy, diferente da chave
  administrativa. No `authorized_keys` do usuário de operação, a chave pública vem com
  `restrict,command="<script de deploy>"`: sem shell, sem encaminhamento de porta, de agente ou de
  X11, sem PTY. O script lê o pedido de `SSH_ORIGINAL_COMMAND` e aceita só um SHA (40 caracteres
  hexadecimais); qualquer outra entrada é recusada sem efeito.
- **Segredos no Environment `production`.** A chave privada, o host da VPS e o `known_hosts`
  (fixa a chave do servidor, sem confiar no primeiro acesso) ficam como secrets do GitHub
  Environment `production`, visíveis só para jobs que declaram esse Environment.
- **Compose e scripts dentro da imagem.** O `infra/vps/compose.yaml` e os scripts de deploy viajam
  dentro da imagem `backoffice` do SHA. O script na VPS baixa a imagem do GHCR pelo SHA e extrai
  dela o compose; nada de configuração sai do runner. Aplicação e configuração vêm sempre do
  mesmo commit (R2 da Story).
- **`infra/vps/**` dispara o `images.yml`.** Mudança só no compose de produção também gera
  imagem e, portanto, deploy (R1 da Story).

### Regras revistas e a fronteira da exceção

- "Nenhuma máquina chama a VPS" passa a ser "nenhuma máquina chama a VPS, exceto o `deploy.yml`
  pela chave de deploy restrita". O Backoffice continua sem porta de entrada: só o Tunnel o expõe.
- "CI sem segredos / nenhum segredo de produção no GitHub" passa a valer para todos os workflows,
  exceto o `deploy.yml` no Environment `production`, e o único segredo admitido lá é a chave de
  deploy restrita (com o host e o `known_hosts`, que não dão acesso sozinhos). Os segredos da
  aplicação continuam fora do GitHub (ADR-020 do workspace, Story workspace#133).

## Alternativas consideradas

- **Pull por um agente na VPS** (timer ou serviço que consulta o GHCR e troca a versão): mantém as
  duas regras intactas, mas põe na VPS um processo com credencial de leitura do registro, polling
  e lógica de detecção de versão nova, e o aviso ao dono teria de sair da VPS por outro canal. O
  resultado do deploy ficaria fora do GitHub, onde a Story pede a notificação.
- **Push pelo Tunnel** (SSH ou endpoint de deploy publicado no `cloudflared`, atrás do Access com
  service token): evita abrir a porta 22 para o mundo, mas cria um hostname e uma rota de entrada
  novos para um serviço administrativo e põe no GitHub um service token do Access, um segredo mais
  amplo que a chave restrita. O SSH já existe e já é a superfície administrativa.
- **Workflow enviando o compose** (`scp` do `infra/vps/compose.yaml` e depois `docker compose up`):
  a chave precisaria de shell ou de escrita em arquivo, e quem a vazasse poderia subir um compose
  arbitrário. Com o compose dentro da imagem, a chave só escolhe entre versões que o CI publicou.

## Consequências

- **Raio de dano da chave:** vazar a chave de deploy só permite implantar uma versão que o CI já
  publicou no GHCR, inclusive uma antiga. Não dá shell, não lê os segredos da aplicação nem altera
  o compose. Trocar a chave é gerar um par novo, trocar a linha no `authorized_keys` e o secret do
  Environment.
- **Firewall do hPanel (passo 2.9 do runbook):** a regra da porta 22 precisa aceitar os runners do
  GitHub, cujos IPs mudam, ou seja, fonte **Qualquer lugar**. A proteção fica no SSH só por chave
  (passo 2.5, sem senha e sem root) e na chave de deploy restrita. O runbook muda nas Tasks que
  implementam o deploy.
- **CI:** `.claude/rules/ci.md` abre a exceção para o `deploy.yml`; os demais workflows seguem só
  com o `GITHUB_TOKEN`. O Environment `production` é criado à mão no GitHub.
- **Imagem `backoffice`:** passa a carregar o compose de produção e os scripts de deploy, e é
  reconstruída a cada mudança em `infra/vps/**`.
- **ADR 0008:** o item "Deploy" deixa de prever Ansible e aponta para este ADR; OpenTofu continua
  nos sites (ADR 0027).
- Barrar versão quebrada e voltar sozinho (workspace#132), gestão dos valores de produção
  (workspace#133) e a automação da instalação do servidor (workspace#99) ficam fora deste ADR.
