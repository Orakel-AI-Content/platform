# Design system do Backoffice

O Backoffice usa o template **Ecme** (`Orakel-AI-Content/design-reference`, ADR 0016) como
design system. **Toda tela nova ou alterada parte deste guia e do template Ecme:** ache no
template a peça equivalente e porte-a pelas regras de porte de `docs/migration/ecme.md`
(origem anotada no topo do arquivo, `'use client'`, `next/link`, sem `window` no render). Aquele
documento é o registro do porte; o padrão vigente é este.

Os temas dos sites são do `@orakel/tokens`; este guia é só da ferramenta interna. Meta de
acessibilidade: `docs/design/accessibility.md` da raiz (WCAG 2.2 AA).

## Fundação

- **Componentes:** as primitivas do Ecme em `src/components/ui/` (uma pasta por componente,
  como no template: Alert, Avatar, Badge, Button, Card, Checkbox, Dialog, Drawer, Dropdown,
  Form, Input, InputGroup, Menu, Notification, Pagination, Progress (linha e círculo, como
  `role="progressbar"`), Radio, Segment, Select, Skeleton, Spinner, Steps (`<ol>` com o estado
  de cada etapa em texto e `aria-current="step"` na atual), Switcher, Table, Tabs, Tag,
  TimeInput, Timeline (`<ul>` de eventos, marcador e conector `aria-hidden`), toast, Tooltip, e o Calendar e o DateTimepicker, em `DatePicker/` como no template, com a prop `timeZone` para mostrar os dias e
  a hora de parede no fuso do site e devolver o instante; na troca de horário, a hora repetida
  vale a primeira ocorrência e a inexistente avança pelo salto) e as peças compostas em
  `src/components/shared/` (AdaptiveCard,
  ConfirmDialog, Container, DataTable, EllipsisButton, Loading, StickyFooter e o `IconButton`,
  que não tem equivalente no template) e `src/components/template/` (BottomStickyBar). Componente que a tela precisa e ainda não foi portado: copie a fonte do Ecme,
  mantendo a API e a aparência, e mude só o que Next, acessibilidade e tipos pedem. Porte sob
  demanda, não o catálogo inteiro. Exceção: o subcomponente que a API do componente portado
  expõe vem junto, mesmo sem tela que o use, para a API ficar a do Ecme — `Avatar.Group`
  (`AvatarGroup`) e `Dropdown.Menu` (o submenu, `DropdownSub` e `DropdownSubItem`, que o
  `DropdownMenu` usa para o item que abre o submenu), auditados na vitrine e nos testes de componente. Utilitário
  sem import não fica. As classes de cada componente ficam numa folha por componente
  em `src/app/styles/`, em `@layer components`, importada por `src/app/globals.css`. Junte
  classes sempre com o `classNames` de `src/components/ui/utils/` (`twMerge` sobre `classnames`).
  Ícones do `react-icons`, sempre `aria-hidden`: a moldura e a navegação usam `react-icons/pi`
  (ver "Moldura"), e as telas usam `react-icons/tb`, como as páginas do template.
- **Botões (ADR 0026):** o estilo segue a função. Principal em `solid` (azul), uma por área:
  o próximo passo do trabalho. Secundária no `default`: branco com borda no claro; no escuro,
  contorno `gray-600` sem preenchimento, para não se confundir com o campo. Terciária no
  `plain`. Todo fundo azul com texto ou ícone tem texto branco nos dois temas: no escuro, o
  fundo passa ao `primary-deep` (`solid`, com halo no hover; página atual da paginação; aba em
  pílula; dia, mês e ano selecionados; etapa concluída; Switcher ligado; indicador de
  navegação; contador do menu). O vermelho sólido ("Confirmar" de remoção e o selo do Badge)
  segue a mesma regra, com o fundo `error-deep` no escuro. Gatilho que leva ao ar em `successButtonClass` e que volta ou interrompe em
  `warningButtonClass` (`shared/ConfirmDialog.tsx`): borda de 1px, texto na cor e, no hover, a
  borda inteira e um halo; tinta de 10% só no escuro. Gatilho que remove ou aborta em
  `dangerButtonClass`: vermelho sólido com texto branco (`error` no claro, `error-deep` no
  escuro) e halo no hover. Confirmação de remoção no `solid` em `bg-error`. Rótulo em
  `font-semibold`; a transição (cor, borda, sombra e escala) some com movimento reduzido.
- **Cores:** Tailwind 4, só com os tokens do `@theme inline` de `src/app/globals.css`; nada de
  cor solta. Os nomes são os do Ecme: `primary` (com `-deep`, `-mild` e `-subtle`), `error`,
  `success`, `info` e `warning` (com `-subtle`), `neutral` (o branco) e a escala `gray-50` a
  `gray-950`. Próprios do Backoffice: `ring` (o foco), `error-deep` (fundo vermelho com texto branco nos
  dois temas, ADR 0026) e o raio de `rounded-md`. No claro,
  `primary`, `info`, `error`, `success` e `warning` são escurecidos no mesmo tom até 4,5:1 com
  branco; o `.dark` devolve os valores originais do Ecme. A escala `gray`, o `neutral` e os
  `-subtle` são iguais nos dois temas: o escuro sai das variantes `dark:`, como no template
  (fundo da página `bg-neutral dark:bg-gray-950`, texto do body `text-gray-600 dark:text-gray-400`,
  títulos `text-gray-900 dark:text-gray-100`).
- **Pares de contraste:** todo par de texto chega a 4,5:1 e o foco a 3:1, nos dois temas. O
  `src/app/globals-contrast.test.ts` lê os tokens do `globals.css` e reprova o par que não
  chegar: `PAIRS` com os tokens e `ECME_PAIRS` com as classes como os componentes os combinam.
  Onde a classe do Ecme não chega ao AA, o port usa a substituta:

  | Uso                                       | No Ecme                              | No port                                    |
  | ----------------------------------------- | ------------------------------------ | ------------------------------------------ |
  | Texto do body, claro                      | `text-gray-500` (4,35:1)             | `text-gray-600` (7,17:1)                   |
  | Placeholder do campo, claro               | `placeholder:text-gray-400` (2,31:1) | `placeholder:text-gray-600`                |
  | Placeholder do campo, escuro              | `placeholder:text-gray-400` (4,11:1) | `dark:placeholder:text-gray-300`           |
  | `primary` como texto no cartão, escuro    | `text-primary` (4,25:1)              | `dark:text-primary-mild`                   |
  | Texto do Badge, escuro                    | `text-white` (2,82:1)                | `dark:bg-error-deep` com branco (4,94:1)   |
  | Fundo das iniciais do Avatar, claro       | `bg-gray-400` (2,31:1)               | `bg-gray-600` (7,17:1)                     |
  | Item ativo do Menu na barra, escuro       | `text-primary` (4,25:1)              | `dark:text-primary-mild`                   |
  | Texto do Switcher desligado, claro        | `text-white` (1,26:1)                | `text-gray-900`                            |
  | Texto do Switcher ligado, escuro          | `text-white` (3,56:1)                | `dark:bg-primary-deep` com branco (4,83:1) |
  | Item do Segment, claro                    | `text-gray-500` (4,35:1)             | `text-gray-600`                            |
  | Item do Segment, escuro                   | `dark:text-gray-400` (4,11:1)        | `dark:text-gray-200`                       |
  | Foco no Segment, escuro                   | `outline-ring` (2,91:1)              | `dark:outline-primary-mild` (3,50:1)       |
  | Foco no campo do TimeInput, escuro        | `outline-none` (ring: 2,91:1)        | `dark:outline-primary-mild` (3,50:1)       |
  | Dia de outro mês no Calendar, claro       | `text-gray-400` (2,52:1)             | `text-gray-600` (7,81:1), sem negrito      |
  | Dia de outro mês no Calendar, escuro      | `dark:text-gray-600` (1,94:1)        | `dark:text-gray-400` (6,00:1), sem negrito |
  | Dia, mês e ano ativos no Calendar, escuro | `text-white` (3,56:1)                | `dark:bg-primary-deep` com branco (4,83:1) |
  | Mês e ano do cabeçalho no hover, escuro   | `hover:text-primary` (4,25:1)        | `dark:hover:text-primary-mild` (5,11:1)    |
  | Mês e ano da grade no hover, escuro       | `hover:bg-gray-100` (1,00:1)         | `dark:hover:bg-gray-600` (7,17:1)          |
  | Tamanho do arquivo no Upload, claro       | `text-gray-500` (4,35:1)             | `text-gray-600` (7,17:1)                   |
  | Tamanho do arquivo no Upload, escuro      | `dark:text-gray-400` (4,11:1)        | `dark:text-gray-300` (6,99:1)              |
  | Foco no remover arquivo do Upload, escuro | `outline-ring` (2,91:1)              | `dark:outline-primary-mild` (3,50:1)       |
  | Hover do Button `plain`, claro            | `hover:text-primary-mild` (4,14:1)   | `hover:text-primary-deep` (6,21:1)         |
  | Fundo do Button `solid`, escuro           | `bg-primary` com branco (3,56:1)     | `dark:bg-primary-deep` (4,83:1)            |

  Par novo de texto ou foco sobre fundo, com ou sem `dark:`, entra em `ECME_PAIRS`, no tema em
  que aparece.

- **Tema:** claro, escuro e sistema, por classe no `<html>` (`light` ou `dark`) e
  `@custom-variant dark` por classe, como no Ecme. A escolha fica no cookie de
  `src/configs/theme.config.ts` (`orakel-theme`), lido no layout raiz (`src/app/layout.tsx`),
  que já põe a classe no HTML do servidor. Sem cookie, vale o sistema: um script inline no
  `<head>` aplica a preferência antes da primeira pintura. A troca é o `ThemeSwitcher` do
  cabeçalho (`src/components/template/ThemeSwitcher.tsx`), que grava ou apaga o cookie e troca a
  classe na hora. Sem zustand nem localStorage para o tema. Os testes de componente do `ThemeSwitcher` conferem a troca.
- **Camada base:** a `@layer base` do `globals.css`, portada do `tailwind/index.css` do
  template, estiliza o que não tem classe própria: o body em `text-sm font-medium
leading-normal`, antialiased, com o texto em `text-gray-600 dark:text-gray-400` (a substituta
  AA do `gray-500` do Ecme); `h1`–`h6` e `.h1`–`.h6` na escala abaixo; `button` e
  `[role=button]` com `cursor: pointer`; `hr` em `border-gray-200 dark:border-gray-600`. A
  `.heading-text` (`@layer components`) dá a cor de título a texto que não é título. Por estar
  em layer, uma utility da tela sempre vence a base. O `globals-tokens.test.ts` compila o
  `globals.css` e confere a camada.
- **Tipografia:** Inter do Ecme, auto-hospedada por `next/font/local` (`src/app/fonts/`), no
  `--font-sans`. Escala dos títulos do template, pela base, todos em
  `text-gray-900 dark:text-gray-100`:

  | Título      | Classes                   | Onde                             |
  | ----------- | ------------------------- | -------------------------------- |
  | `h1`, `.h1` | `text-4xl font-bold`      | —                                |
  | `h2`, `.h2` | `text-3xl font-bold`      | —                                |
  | `h3`, `.h3` | `text-2xl font-bold`      | título da página                 |
  | `h4`, `.h4` | `text-xl font-bold`       | Drawer, Card e diálogos de mídia |
  | `h5`, `.h5` | `text-lg font-bold`       | Dialog e ConfirmDialog           |
  | `h6`, `.h6` | `text-base font-semibold` | —                                |

  Nas telas: o título da página é um `h1` (um por página) com o tamanho do `h3` do template,
  `text-2xl font-bold`, como no `PageHeader`; seção (`h2`) em `text-lg font-semibold`; corpo
  em `text-sm`, o da base, inclusive rótulos, dicas e erros de campo e mensagens de status de
  uma ação; auxiliar em `text-xs`, só para tags e legendas (data sob uma tag, legenda de
  imagem). Os títulos de Dialog, ConfirmDialog, Drawer e Card não levam classe de tamanho: vêm
  da base. Texto de campo nunca fica menor que o corpo. Contagens e páginas usam números
  tabulares (`tabular-nums`).

- **Foco:** uma regra global `:focus-visible` (`@layer base` do `globals.css`) desenha o
  contorno `ring` de 2px, afastado 2px, em todo elemento focável: links, botões, campos e o
  editor de rich text. Componentes não repetem classes de foco (`focus-visible:outline-*`);
  uma tela só sobrescreve o contorno por motivo explícito. Nenhum teste automático confere o
  contorno (ADR 0032 da raiz).

## Moldura

- **Moldura e barra lateral:** o `(admin)/layout.tsx` usa o `CollapsibleSide` do Ecme
  (`src/components/layouts/CollapsibleSide.tsx`), o único layout do template que entra.
  `SideNav` à esquerda (290px, 80px recolhida pelo `SideNavToggle`; medidas em
  `src/components/template/constants.ts`) com a marca "Orakel Backoffice", `nav "Principal"`
  com os itens globais e, dentro de um site que a pessoa vê, o seletor de site e
  `nav "Áreas do site"`. Abaixo de `lg`, a barra some e o `MobileNav` abre a mesma navegação
  num Drawer. O `Header` (`banner`) traz o toggle à esquerda e, à direita, o `ThemeSwitcher` e
  o `UserProfileDropdown`, com o e-mail e os papéis no nome do gatilho e "Sair" no menu. O
  `main` (`#conteudo`) tem o fundo do body do Ecme (`bg-gray-100 dark:bg-gray-950`) e os
  gutters do `PageContainer`.
- **Ícones e marca:** os gatilhos do cabeçalho (toggle da barra, menu móvel, tema e perfil)
  levam o tamanho e o cinza das classes `header-action-item` de `src/app/styles/header.css`:
  `text-2xl` e o texto secundário (`text-gray-600 dark:text-gray-400`), escurecido no hover pelo
  `header-action-item-hoverable`. Os ícones herdam pelo `1em` do `react-icons`, sem `text-*` por
  componente. Exceção: o perfil mostra o `Avatar` de 32 px do template, com o tamanho e a cor
  do próprio `Avatar` (`avatar.css`). Os ícones dos itens dos menus do cabeçalho (tema e "Sair")
  ficam em `text-xl`, como no Ecme. Os ícones da moldura são do conjunto `react-icons/pi`, em
  Duotone (o seletor de site usa o `PiCaretUpDownDuotone`), exceto o `NavToggle`, peça do Ecme
  com os ícones originais. A marca "Orakel Backoffice" fica em `text-lg font-bold`, o tamanho de
  seção da escala tipográfica.
- **Navegação:** os itens vêm de `src/configs/navigation.config.ts` (`NavigationTree` do Ecme,
  com `authority` como lista de permissões de `rbac.ts`), filtrados no servidor pelo RBAC
  (`filterNavigation`, com `can()`; Configuração do site só com `site.configure`, Textos
  institucionais só com `content.write`). As áreas do site ficam em cinco grupos com título
  (nós `title`, desenhados pelo `MenuGroup`, cada um uma lista nomeada pelo título), todos no
  mesmo `nav "Áreas do site"`: **Site** (Visão geral, Configuração do site, Mudanças
  pendentes), **Conteúdo** (Conteúdos, Revisão, Mídia), **Estrutura** (Autores, Taxonomias,
  Menus, Textos institucionais), **Geração** (Perfil do site, Instruções extras, Pautas, Custo
  da geração) e **Análise** (Audiência). Grupo sem item visível para o papel não aparece; recolhida, a barra esconde os
  títulos e fica só com os ícones. A barra marca o item pelo endereço (`activeNavigationKey`,
  pelo primeiro segmento depois do site, com `usePathname`), com `aria-current="page"`, também
  nas telas de item. O seletor
  (`SiteSwitcher`, `src/components/template/SiteSwitcher.tsx`) é o `Dropdown` do Ecme com o nome do site,
  listando os sites visíveis (`readVisibleSites`, uma leitura por requisição), cada um levando à
  mesma área (`sameAreaIn`: item, criar e editar caem na lista); o atual com
  `aria-current="true"`. Recolhida, a barra mostra as iniciais, com o nome na dica.
- **Selo da fila de revisão:** o item Revisão mostra, à direita do título, o `Badge` do Ecme com
  o número de conteúdos da fila do site do endereço (`countReviewQueues`, uma consulta para
  todos os sites no layout `(admin)`; o `SideNavContent` escolhe o site). Fila vazia, sem selo.
  O selo usa `bg-primary` (par "selo da barra lateral" em `ECME_PAIRS`), não o `bg-error`
  padrão: contagem é informação, não erro. Ele é `aria-hidden`; o link diz a contagem no
  `aria-label`, começando pelo título ("Revisão, 2 aguardando"), e a barra recolhida, sem o
  selo, a mantém na dica. A contagem só chega com a navegação, sem atualização em tempo real.
- **Cabeçalho de página:** `PageHeader` (`src/components/shared/PageHeader.tsx`), nas telas
  de detalhe e de formulário: trilha (`nav` "Trilha de navegação", com `aria-current="page"` no
  item atual; opcional, Sites é a raiz), título (`h1`) à esquerda e a ação principal à direita
  (`action`), que quebra para baixo em tela estreita. Nas listas, a trilha (`PageTrail`) fica
  sozinha acima do cartão e o título e a ação vão para o `ListHeader`, dentro dele (ver
  "Lista"). A página monta a ação no servidor e só a passa com permissão; sem ela, o cabeçalho
  é só o título. Ação principal em `ButtonLink` (`src/components/ui/Button/ButtonLink.tsx`, o
  `Button` sobre `next/link` para Server Components) com `variant="solid"`. No `PageHeader`
  (detalhe e formulário) ela fica em `size="sm"`, já que o template não tem equivalente. Na
  lista, a ação do `ListHeader` segue o `CustomerListActionTools` do Ecme. O botão fica no
  tamanho padrão, com o ícone de `react-icons/tb` na prop `icon`, em `text-xl` e `aria-hidden`
  (`TbPlus` para criar, `TbCloudDownload` para baixar, `TbCloudUpload` para enviar). A
  secundária vem antes, no `Button` padrão, e a principal fica na
  ponta direita. O ícone vai como elemento JSX, que atravessa a fronteira para o
  `ButtonLink`, nunca como componente. O `EmptyState` recebe o mesmo nó. A tabela nunca desenha
  o link de criar.
- **Larguras:** duas utilities de `globals.css`, na `section` (ou `article`) de topo da página,
  nunca um `max-w-*` solto. `form-width` (`max-w-3xl`) para criar e editar, configuração,
  textos institucionais e telas que leem um item (versão de um conteúdo): uma coluna legível. Nos formulários de tela (#328), o `form-width` sai da `section` e vai
  para o cabeçalho e para a coluna de cartões e o conteúdo da barra (`contentClassName` do
  `SchemaForm`), para o `BottomStickyBar` encostar nas bordas do `main`. `list-width` (largura
  cheia do `main`) para as listas e tabelas: sites, conteúdos, versões, autores, taxonomias,
  menus e mídia; para as telas de detalhe com resumo ao lado (página do site, #370); e para o
  editor de conteúdo (#591), com os blocos e os dados lado a lado. Os dois precisam da
  largura para pôr duas colunas lado a lado a partir de `xl`. O componente de formulário não define largura; quem define é a página.
- **Espaçamento:** a `section` (ou `article`) de topo de toda página usa `space-y-4` entre os
  blocos (cabeçalho, cartões, tabelas), o mesmo passo do `gap-4` das colunas e grades; nenhuma
  tela usa outro. Vale também para a coluna `form-width` dos formulários de tela. Fica de fora
  o espaçamento interno dos cartões (`bodyClass`), que é de cada cartão.
- **Carregamento:** `NavigationIndicator` no layout `(admin)`. Acende "Carregando…" numa região
  `role="status"` persistente no clique de um link interno e apaga quando o endereço muda. Não
  use `loading.tsx` nem `Suspense` acima das páginas: o fallback só aparece quando muda o
  segmento logo abaixo dele, e a resposta enviada em streaming faria o `notFound()` (o 404 do
  site inexistente, no layout do site) responder 200. No E2E, leia o status da tela pelo `main`
  (`getByRole('main').getByRole('status')`).

## Acessibilidade

Não negociável, em toda tela e todo componente portado:

- **Landmarks:** `banner` com o e-mail e os papéis, `main#conteudo`, `nav "Principal"`,
  `nav "Áreas do site"`, `nav "Trilha de navegação"`, `nav "Paginação"`.
- **Skip link:** "Pular para o conteúdo" é a primeira parada do Tab, visível só com foco;
  Enter leva o foco ao `main` (`tabIndex={-1}`).
- **`aria-current`:** no item ativo da navegação (`page`), da trilha (`page`) e do seletor de
  site (`true`).
- **Foco e alvos:** foco visível de 2px na cor `ring` nos dois temas (regra global acima);
  alvos de pelo menos 24×24 px.
- **Movimento:** `prefers-reduced-motion` desliga as animações do `motion`, pelo
  `MotionConfig reducedMotion="user"` do `MotionProvider` (`src/components/ui/MotionProvider/`)
  no layout raiz.
- **`react-modal`** (Dialog, Drawer): o contêiner da app é o `appElement`
  (`ModalAppElement`, `src/components/ui/ModalAppElement/`) e fica inerte com um diálogo
  aberto; título ligado por `aria-labelledby`; foco preso no diálogo e devolvido ao botão de
  origem ao fechar. Os toasts ficam fora do contêiner, para continuarem anunciados.
- **`react-select`** (Select): rótulo associado pelo `inputId` dentro de um `FormItem`.
  Múltiplo (`isMulti`, #319): cada valor tem o botão "Remover <opção>"; pelo teclado, Enter
  adiciona, Backspace remove o último e as setas para a esquerda e a direita focam um valor
  (com anel primary) para o Backspace remover; a região viva anuncia seleção, remoção e guias
  em pt-BR (`ariaLiveMessages` e `screenReaderStatus` do chamador vencem).
  Dropdown e Tooltip acessíveis por teclado (setas, Esc com o foco de volta).
- **Auditoria:** a vitrine `/teste-de-componentes` (`src/app/(admin)/teste-de-componentes/`,
  só com `E2E_ERROR_ROUTE`, no compose local) é onde se audita cada componente: todo componente
  de base (`ui/`, `shared/`, `template/`, `layouts/`) novo ou portado ganha uma seção ali, para
  a revisão conferir axe (WCAG 2.2 AA) e teclado nos dois temas: nenhum teste automático faz
  isso (ADR 0032 da raiz), e o E2E não audita a vitrine nem as telas (ADR 0019 da raiz).
  Corrija no componente, não na tela.

## Padrões de tela

Um padrão por tipo de tela; a tela nova parte do padrão do seu tipo. As peças usadas em mais de
um padrão (datas, estados, botões de ícone) ficam em "Peças comuns", no fim.

### Lista

O padrão do `CustomerList` do Ecme (#361), em todas as listas (conteúdos, autores, taxonomias,
menus, sites, revisão, pendências, versões; a mídia é uma grade no mesmo cartão, ver "Mídia"):

- **Moldura:** a trilha (`PageTrail`) acima do cartão; no `AdaptiveCard`, um
  `div.flex.flex-col.gap-4` com o `ListHeader` (`src/components/shared/PageHeader.tsx`: título
  e a ação principal, só com permissão), a `ListToolbar` e o `DataTable`
  (`conteudos/page.tsx`).
- **Toolbar:** `ListToolbar` (`src/components/shared/ListControls.tsx`), em coluna abaixo de `md`
  e em linha a partir dele: a busca no `Input` com rótulo visível do que procura e a lupa
  (`TbSearch`, `text-lg`, `aria-hidden`) como `suffix`, como no `CustomerListSearch`; um `Select`
  por filtro com "Todos", e "Limpar filtros" só com algo ativo, que devolve o foco à busca.
  Busca em toda lista que pode crescer; filtro só onde o dado tem estado ou categoria.
- **Tabela:** a `Table` do Ecme (`src/components/ui/Table/`) com TanStack Table 9 (colunas com
  `createColumnHelper` e `tableFeatures`); a biblioteca traz skills em
  `node_modules/@tanstack/react-table/skills/`. As tabelas de lista são todas cliente, pelo
  `DataTable`; a página continua Server Component e passa as linhas já carregadas.
- **Linhas:** `useListTable` (`src/components/shared/useListTable.ts`) recebe as colunas, a
  `ListConfig` e as linhas carregadas, e aplica a busca, os filtros e a ordem do
  `useListState` e corta a página; devolve `list` (para a toolbar), `found` e `tableProps`. O
  `DataTable` (`src/components/shared/DataTable.tsx`) fica manual, como no Ecme: desenha a
  página recebida, o cabeçalho ordenável (botão no `Th`, com `aria-sort`) e o rodapé com a
  `Pagination`, a contagem "N resultados" em `role="status"` (`resultCount`) e o seletor de
  tamanho (`pageSizes` da `ListConfig`).
- **Estado na URL:** `useListState` (`src/components/shared/useListState.ts`) lê e grava `q`
  (busca), um parâmetro por filtro, `ordem` (id da coluna, com `-` na frente se decrescente),
  `pagina` e `por-pagina` (padrão 25) com `router.replace` (sem entrada no histórico por tecla);
  valor padrão não aparece na URL e parâmetro inválido cai no padrão. A busca ignora maiúsculas
  e acentos (`normalizeText`) e só olha as colunas com `enableGlobalFilter`; mudar a busca, um
  filtro ou o tamanho volta à página 1, e página além da última mostra a última. Recarregar
  mantém a mesma visão.
- **Estado vazio:** dois casos, de `src/components/shared/EmptyState.tsx`, nunca uma tabela só
  com cabeçalho:
  - lista vazia (nada cadastrado): `EmptyState` no lugar da toolbar e da tabela (ou da grade da
    mídia), com a mensagem ("Nenhum autor cadastrado.") e, com permissão, a mesma ação
    principal do cabeçalho (`emptyAction` das tabelas). A ação aparece duas vezes; no E2E,
    clique na primeira (a do cabeçalho);
  - busca ou filtro sem resultado: a tabela fica, com "0 resultados", e o `NoResults`
    ("Nenhum autor encontrado.") vai no `customNoDataIcon` do `DataTable`. Só a mensagem: a
    única ação de limpar é a "Limpar filtros" da toolbar.
- **Células:** no máximo duas linhas por célula, `TwoLines` (`src/components/shared/TwoLines.tsx`)
  com a principal e a secundária em `text-xs` (ex.: nome com `id · domínio` embaixo; na
  tabela de versões do conteúdo, o título sob "Versão N" e `revisor · data` da aprovação sob a
  tag do status, em vez de colunas próprias, #588); texto
  longo é cortado pelo `Truncated` com o inteiro em `title`, em vez de quebrar. A coluna
  principal (título, nome) é fluida: `meta: { fluid: true }` na `ColumnDef` dá `w-full max-w-0`
  à célula, ela ocupa a largura que sobra e o `Truncated` sem `className` só corta quando falta
  espaço (#585). Nas outras colunas, o corte usa um `max-w-*` de quem usa. Datas ficam numa
  linha (`NoWrap`, `src/components/shared/NoWrap.tsx`). O link principal da linha usa
  `ROW_LINK_CLASS` (`src/components/shared/rowLink.ts`). Nenhuma lista rola na horizontal a
  1280px, nem no contêiner da tabela. Texto cortado com `sr-only` dentro leva `relative` junto
  do `truncate`: o `sr-only` é absoluto e, sem um ancestral posicionado, escapa do corte e
  estica a página em tela estreita (#589).
- **Tela estreita (abaixo de `md`):** cada lista mostra, sem rolar, a coluna principal, o status
  e a ação da linha; as demais levam `meta: { hideBelow: 'md' }` na `ColumnDef`, e o `DataTable`
  dá `hidden md:table-cell` ao cabeçalho e às células (por classe, não por `columnVisibility`:
  o HTML é o mesmo em toda largura). Abaixo de `md`, as células têm `max-md:px-2` (a partir
  dele, o respiro da Table, inclusive o do `compact`) e a largura do `getSize()` só vale a partir de `md` (#589). Conteúdos: caixa, Título,
  Status e editar; sites: Site, Status e Mais ações; revisão, que não tem status: Título e
  Enviado em. Não há teste de layout por largura (ADR 0032 da raiz): confira a 390 px na revisão. A partir
  de `md`, nada muda.
- **Ações da linha:** a principal fica visível; editar é o botão de ícone do `CustomerListTable`
  (#441): `IconButton` como link (`asElement={Link}`, `href`) com `TbPencil` e o nome com o
  item ("Editar Guia de uso"), numa coluna `actions` de cabeçalho `sr-only` ("Ações") e
  `size: 1`, só com permissão (`ContentsTable`, `EntityTable`). O link do título continua sendo
  o da leitura (versões). As secundárias, quando não cabem sem aumentar a altura da linha, vão
  para o menu "Mais ações": o `Dropdown` do Ecme
  (`src/components/ui/Dropdown/`), cujo nome acessível leva o item ("Mais ações: exemplo-a"),
  com os itens em `Dropdown.Item` (links por `asElement={Link}`) e o item da linha em `sr-only`
  quando o texto visível não o diz. O Dropdown abre, fecha (clique fora e Esc), navega por
  setas e devolve o foco ao gatilho. Ação que muda o site no ar não é botão na linha: fica por
  último no menu, depois de um divisor ("Publicar agora" da lista de sites, #586), com a
  confirmação montada uma vez na tabela (o menu fecha ao escolher o item) e o foco devolvido ao
  gatilho no `onAfterClose`; enquanto a ação roda, o item fica desabilitado com o texto de
  espera ("Enfileirando…"). O domínio de um site, na lista, é link para o site no ar em nova
  aba (`target="_blank"`, `rel="noopener noreferrer"` e "(abre em nova aba)" em `sr-only`).
  O sucesso de uma ação vai para o toast e o erro para um `ActionAlert` acima da tabela, nunca
  para a linha (ver "Retorno das ações").

### Formulário

Todo formulário é gerado do schema; nenhum é escrito à mão (o da configuração do site também
usa o gerador, #47).

- **Gerador:** `SchemaForm` (`src/components/forms/`), sobre react-hook-form + zodResolver; a
  validação é só a do schema. Visual do Ecme: cada campo num `FormItem` (rótulo e erro ligados
  ao controle), texto e número no `Input`, booleano no `Checkbox`, enum no `Select`, botões no
  `Button` e as seções em `Card`. O gerador desenha texto, número, booleano, enum, objeto
  (`fieldset`) e lista de objetos (adicionar, mover e remover). Cada item da lista tem no
  cabeçalho, como os blocos do editor, os `IconButton` "Mover <item> N para cima", "Mover
  <item> N para baixo" e "Remover <item> N" (#592): mover usa o `move` do `useFieldArray`
  (valores e erros vão junto), nas pontas o botão fica `aria-disabled` e o foco fica nele;
  remover confirma no `ConfirmDialog`. Rótulos e dicas por caminho
  (`items.*.question`); `hidden` para o que é do servidor (`n`, `type`). O que o schema sozinho
  não descreve (rich text, seletor de mídia ou de entidade) entra por `fields`, um campo
  registrado por caminho, com `*` no lugar dos índices, que recebe `id`, `label`, `value`,
  `onChange`, `invalid` e `describedBy` (ligue esses dois ao controle), `required` (ponha
  `aria-required` se o papel do controle admitir: campo de texto, `select`, `radiogroup`;
  `group` não), `ref` (ligue ao controle focável, para o foco do erro chegar) e `readOnly`
  (caminhos em `readOnly`). Nó sem desenho e sem campo registrado aparece como aviso, num
  `Alert type="warning"` do Ecme.
- **Controles:** **lista de opções é sempre o `Select` do Ecme** (#330), nunca `<select>`
  nativo nem grade de caixas: uma opção no simples, várias no `isMulti`. Dentro de um
  `FormItem`, passe `components={selectInFormItem}` (de `SchemaForm.tsx`) para a dica e o erro
  entrarem no `aria-describedby` do combobox, que o react-select não aceita como prop; num
  campo registrado, ligue o `ref` ao `inputRef` da instância, para o foco do erro chegar.
  Campos registrados (#331): liga/desliga no `Switcher` (`switchField` e os recursos do site,
  em `SiteFields`), escolha visual entre poucas opções no `Radio.Group` (o tema) e data e hora
  no `DateTimepicker` com o `timeZone` do site (`zonedDateTimeField`); a caixa de seleção fica
  para marcar itens (checklist da revisão e os booleanos do gerador). Referências do site, em
  `src/components/forms/PickerFields.tsx`: `mediaField(source)` (miniatura do valor atual lida
  por ID, "Escolher imagem"/"Trocar" pelo `MediaPicker` e, com `{ optional: true }` para capa e
  avatar, "Remover"; `source` são as actions da leitura paginada e por IDs ligadas ao site pela
  página; com `{ request }`, "Pedir outra imagem", só no editor de conteúdo) e `entityField(opções, aviso)` (`Select` múltiplo para `authorIds` e `taxonomyIds`,
  com os IDs na ordem das opções). Para listas de texto, feature flags e opções de `RESOURCES`:
  `linesField`, `flagsField` e `choiceField` (`src/components/forms/SiteFields.tsx`).
- **Rich text:** TipTap só com o que o `RichTextSchema` aceita (`src/components/forms/`).
  Registre `richTextField('richText')` para texto e textos institucionais, e
  `richTextField('inlines')` (um parágrafo, sem intertítulo nem lista) para citação, resposta
  de FAQ e legenda. O valor é sempre a árvore do content-model; colar HTML descarta o que o
  schema não aceita, e link com endereço inválido vira texto.
- **Erro, dica e obrigatório só no `FormItem`** (#329), em todo formulário: a dica é a prop
  `hint` (`.form-hint`, no fluxo sob o controle), o erro é a mensagem `.form-explain`, e os
  dois entram no `aria-describedby` do campo pelo contexto do `FormItem` (o `Input` os soma
  sozinho; os outros controles os recebem em `describedBy`). Nunca `<p>` de dica ou de erro à
  mão. Caixa de seleção fica num `FormItem` sem rótulo (o rótulo é o do `Checkbox`); lista (do
  `SchemaForm` e os blocos do editor) fica no `FieldGroup`, um `FormItem` sem rótulo cujo erro
  vai ao `aria-describedby` do `fieldset` ou da `section`. Campo não opcional no schema
  (`optional` do `schemaWalk`) leva o asterisco do `FormItem` (oculto do leitor de tela) e
  `aria-required`; booleano (caixa de seleção ou `Switcher` registrado) e lista não levam
  (`false` e lista vazia são valores do campo, e a regra mínima aparece no erro).
- **Recusa do servidor e resumo de erros:** o `onSubmit` pode devolver a recusa do servidor
  (`{ path, message }[]`): com `path`, vira erro do campo; sem, vai para o resumo. Lista vazia
  em campo opcional (rich text apagado) é enviada como ausente. O resumo é o `ErrorSummary`
  (`src/components/shared/`): um `Alert` do Ecme (`type="danger"`) dentro de um contêiner
  `role="alert"` sempre montado, como o `ActionAlert`. Sai de `formState.errors`: um item por
  campo inválido, "<rótulo>: <mensagem>", com a posição em cada lista ("Pergunta (pergunta
  2)"), na ordem do schema, e acompanha a correção. Cada item é um botão que leva o foco ao
  campo (`setFocus`; campo registrado precisa ligar o `ref`); o erro da lista inteira vem sem
  botão. A recusa do servidor sem `path` aparece acima da lista. Os resultados das Server
  Actions de formulário (`EntityFormResult`, `SiteFormResult`, `ApproveResult`) são
  `FormActionResult<issue>`: o `ActionResult` com as `issues` da recusa no erro.
- **Formulário de tela** (#328), como o `CustomerForm` do Ecme: cadastro e configuração de
  site, autores, taxonomias, menus e textos institucionais passam `actionBar`
  (`{ kind, href }`). O `SchemaForm` monta o `Form` (com `FormContainer`), uma coluna de
  `Card`s com `gap-4` (um por seção, com o título no visual do `h4 mb-6` do Ecme e `h2` na
  estrutura; sem seções, um `Card` só) e a barra de ações. Na criação (`kind: 'create'`),
  "Descartar" (cor de erro) abre um `ConfirmDialog type="danger"` e, confirmado, vai para
  `href` sem enviar, como o `CustomerCreate`; na edição, "Voltar" (`plain`, seta) é um link
  para `href`, como o `CustomerEdit`. `href` é o nível anterior da trilha (a lista, a página do
  site), nunca `history.back()`. Campos curtos relacionados ficam lado a lado a partir de `md`
  por `sideBySide` (grupos de caminhos com `*`, em `grid md:grid-cols-2 gap-4`): ID e nome,
  idioma e fuso, nome e slug, rótulo e link do item de menu. A largura e o espaçamento seguem
  a Moldura (`form-width` no cabeçalho e na coluna, `space-y-4`).
- **Barra de ações:** `BottomStickyBar` (`src/components/template/BottomStickyBar.tsx`), só das
  telas que são um formulário inteiro, sempre `sticky` no fim da janela, com fundo e borda do
  cartão, encostada nas bordas do `main` (margem negativa igual aos gutters de
  `PAGE_CONTAINER_GUTTER_X`). Por dentro, como no Ecme, um `Container`
  (`src/components/shared/Container.tsx`, `container mx-auto`, com `asElement`) e os mesmos
  gutters, com "Descartar" ou "Voltar" e a ação principal à direita.
- **Formulário dentro de outra tela** (#333: registro do G1 e janela de agrupamento na página
  do site, checklist da revisão) passa `card` em vez de `actionBar`, sem barra fixa: o
  `SchemaForm` monta um `Card` só com `card.intro` (título, dica e estado da seção) e os campos
  no corpo, e os botões no rodapé (`footer` com borda), à direita, todos do mesmo tamanho e a
  ação principal `solid`. A ação secundária (`card.extra`, ex.: "Usar padrão" da janela) fica à
  esquerda do envio, não passa pelo schema e tem o mesmo retorno do envio (toast, erro de campo
  ou resumo). Quando uma ação não basta (várias decisões, uma delas por um Dialog: "Aprovar e
  publicar agora" e "Aprovar e agendar" no checklist da revisão), `card.actions` desenha as ações
  próprias no mesmo lugar e as roda por `run`, com a mesma pendência e o mesmo retorno; cada uma
  tem o seu rótulo no gerúndio ("Publicando…", "Agendando…"). O cartão é o da seção inteira: sem permissão para o formulário, a página mostra a
  mesma introdução num `Card` só de leitura; na revisão, o checklist tem o seu próprio cartão,
  separado do da validação.
- **Formulário longo** (a configuração do site) passa `sections` (`{ id, title, paths }`,
  chaves de topo): cada seção vira `<section>` com `h2` (`#secao-<id>`), todas na mesma página,
  sem abas, com um índice de âncoras no topo (`nav` "Seções do formulário"). Chave de topo fora
  de todas as seções aparece depois delas; sem `sections`, uma coluna só.
- **Envio e pendência** (#334), em todo formulário: o formulário de tela envia com "Criar" na
  criação e "Salvar" na edição, sem complemento, como o "Create"/"Save" do
  `CustomerCreate`/`CustomerEdit` do Ecme; o objeto já está no título da tela ("Criar site",
  "Criar conteúdo"), que não muda. O formulário em cartão e a ação de domínio usam o verbo do
  que acontece: "Registrar G1", "Aprovar", "Usar padrão", "Enviar para revisão", "Conferir
  agora"; a janela de agrupamento, que só grava um valor, envia com "Salvar". Durante o envio o
  botão fica desabilitado e mostra `pendingLabel`, sem segundo envio: sempre o rótulo inteiro no
  gerúndio, com reticências ("Criando…", "Salvando…", "Registrando G1…", "Aprovando…", "Usando
  padrão…", "Enviando para revisão…", "Conferindo…"). Todo botão que roda uma ação tem
  pendência, inclusive a ação secundária do cartão (`card.extra.pendingLabel`).
- **Confirmação do envio:** quem fica na tela devolve `{ success: mensagem }`, que vai para o
  toast do retorno padrão (`pushSuccess`, ver "Retorno das ações"), como a aprovação na
  revisão. Quem sai da tela também confirma no toast, que vive no layout raiz: criar autor,
  taxonomia ou menu chama `pushSuccess` antes de voltar para a lista. O cadastro de site
  confirma no destino: vai para `/sites?cadastrado=<id>`, e a tabela anuncia no toast depois de
  montar e tira a marca da URL (como o `?criado=1` do conteúdo).
- **Editor de conteúdo** (#332): dentro de um formulário maior (`FormProvider`),
  `SchemaFields` desenha um schema sob um prefixo (`blocks.2`), com os caminhos completos no
  registro (`blocks.*.content`): é como o editor monta cada bloco. O editor tem formulário
  próprio (lista de blocos, ação com `pending`) e o mesmo esqueleto do formulário de tela:
  metadados num `Card` com título ("Dados do conteúdo"), cada bloco num `Card`, e a barra pelo
  `FormActionBar` exportado do `SchemaForm`, com "Ver prévia" em `extra` (entre "Descartar" e
  o envio) e a nota da prévia e o resumo de erros em `children` (abaixo dos botões);
  "Criando…" na criação, "Salvando…" na edição. "Voltar" passa pelo aviso de saída
  (`useLeaveGuard`); "Descartar" já confirma no diálogo e não pergunta de novo. Os controles de
  cada bloco são `IconButton` (ver "Peças comuns"), e remover bloco se desfaz no toast (ver
  "Retorno das ações").
  - **Layout** (#591): o do `ProductForm` do Ecme, em `list-width`. A partir de `xl`, duas
    colunas (`flex-col xl:flex-row-reverse gap-4`): os blocos na coluna larga (`flex-auto`) à
    esquerda; "Dados do conteúdo" e o cartão "SEO" na coluna de 440 px (500 px a partir de
    `2xl`) à direita. Abaixo de `xl`, empilha com os dados primeiro. Os dados vêm primeiro no
    DOM e o `flex-row-reverse` os põe à direita: a ordem de leitura e de Tab é a mesma em
    todas as larguras.
  - **Capa e texto alternativo** (#1193): em "Dados do conteúdo", o campo "Texto alternativo
    da capa" vem logo depois da capa (`mediaField` com "Remover"). É texto simples desenhado
    pelo `SchemaFields`, como o "Texto alternativo" do bloco de imagem, sempre visível e
    opcional. Sem capa, o envio descarta o texto (`ContentEditorSchema`): remover a capa e
    salvar grava a versão sem ele.
  - **Pedir outra imagem** (#1204): na capa e em cada bloco de imagem com imagem, só na edição
    e na correção da revisão de um conteúdo salvo (`imageRequest` nas opções; a criação e o
    avatar do autor não têm). O botão abre o `ConfirmDialog` `info` "Pedir outra imagem para
    <campo>?" com o "Comentário" obrigatório (`Input textArea`), no molde do
    `PauseSiteDialog`. Confirmado, o diálogo fecha, o foco volta ao botão, que fica
    `aria-disabled` com "Pedindo imagem…", e a espera é anunciada no `role="status"` do campo
    ("Gerando outra imagem…", "Preparando a imagem nova…"), lendo o envio por chave no padrão
    do `UploadQueue` (mesmo intervalo e prazo). Pronta, a imagem e o texto alternativo do
    campo (`coverAlt` ou `blocks.N.alt`; o bloco deixa de ser decorativo) mudam no formulário,
    como alteração: nada é gravado até salvar. Falha do motor, recusa da imagem ou prazo
    esgotado ficam no mesmo `role="status"`, em `text-error`, com "A imagem atual continua."
  - **SEO recolhível:** cartão próprio, fechado ao abrir a tela. Abre e fecha pelo
    `IconButton` "Campos de SEO" (`aria-expanded`, `aria-controls`) ao lado do título. Abre
    sozinho quando a validação ou o servidor recusa um campo dele, antes de o foco ir ao
    primeiro campo inválido. Fechado, só fica oculto (`hidden`): os campos seguem registrados.
  - **Inserir bloco:** um "+" (`Dropdown` do Ecme com os tipos da release) antes de cada
    bloco e outro no fim da lista, o único quando não há blocos. Escolher um tipo insere o
    bloco naquela posição e leva o foco ao primeiro campo dele. Não há outro caminho (o select
    de tipo no fim da página saiu).

### Detalhe

O layout do `CustomerDetails` do Ecme (`views/concepts/customers/CustomerDetails`) para a
página de uma coisa só (site, conteúdo, versão, revisão), definido na #368:

- **Cabeçalho:** `PageHeader` (`src/components/shared/PageHeader.tsx`) com a trilha, o título e
  as ações principais em `size="sm"`, a principal `variant="solid"` e o "Voltar" `plain` com
  seta, como no `CustomerEdit`; só as ações que quem pede pode usar.
- **Metadados:** abaixo do título, `PageMeta` (`src/components/shared/PageMeta.tsx`): texto de
  apoio em `text-sm` no cinza do body, itens separados por " · " (o separador é `aria-hidden`)
  e espaço para a `StateTag` do estado. Itens vazios ficam de fora. Nunca uma linha cinza
  escrita à mão.
- **Corpo:** `flex flex-col xl:flex-row gap-4`, com o resumo à esquerda, num `Card`, e o
  conteúdo à direita num `Card className="w-full"`, ou num `Card` com `Tabs` quando há mais de
  uma seção (na página do site, o `SiteTabs`: Publicação, G1, Janela e Limite; o
  nome da aba é o título da seção, e um formulário dentro dela é o `SchemaForm` com `card`, de
  botões `size: 'sm'`; acima dele, na mesma coluna, os cartões de conteúdo, ver "Métricas").
  Abaixo de `xl`, empilha. Largura `list-width` (a versão, sem resumo ao lado, fica em
  `form-width`) e espaçamento da Moldura. Uma tabela no cartão da direita, mais
  estreito que a largura de lista, pode rolar na horizontal dentro do próprio contêiner (o
  `overflow-x-auto` do `Table`), como no `CustomerDetails`; a página nunca rola (#371).
- **Coluna de resumo:** a mesma largura no site, no conteúdo e no painel da revisão (#445):
  `DETAIL_SUMMARY_CLASS` (`src/components/shared/detailSummary.ts`), a do cartão de perfil do
  `CustomerDetails`: `min-w-[330px] xl:max-w-[330px] 2xl:min-w-[400px] 2xl:max-w-[400px]`.
  Nunca a largura escrita à mão.
- **Dados de rótulo e valor:** `InfoList` e `InfoField` (`src/components/shared/InfoList.tsx`),
  o `CustomerInfoField` do `ProfileSection`: um `<dl>` em `text-sm`, cada campo com o rótulo
  (`dt`, `font-semibold`, cinza do body) em cima e o valor (`dd`, `font-bold`, cor dos títulos)
  embaixo. O valor quebra em qualquer ponto (`wrap-anywhere`, com `min-w-0` no item), então
  slug e URL longos não rolam a página no celular. As colunas e o espaçamento ficam com quem
  usa: no resumo, `DETAIL_SUMMARY_LIST_CLASS`, a grade e o espaçamento do `ProfileSection`
  (`grid-cols-1 sm:grid-cols-2 xl:grid-cols-1 gap-y-7 gap-x-4`); no diálogo da mídia (uma
  coluna) e nos "Dados" da versão, o padrão do `InfoList` (`gap-4`). Nunca a grade
  `grid-cols-[auto_1fr]`, que estoura a 375 px.
- **Página do site** (#595): no cabeçalho, só "Editar configuração" (site.configure). As ações
  de operação (`src/components/sites/SiteOperations.tsx`, só com operations.run) ficam nas
  etapas da aba "Publicação" (#648), cada uma abaixo do estado da sua etapa (ver "Sequência de
  etapas"). O `SiteOperationsScope`, em volta da aba, guarda o estado comum e monta uma vez o
  diálogo de confirmação de cada ação, separado do botão
  (`isOpen`/`onCancel`/`onConfirm`/`onAfterClose`, como o `PublishNowDialog`); cada etapa recebe
  só o seu `SiteOperationButton` (`sm`, `dangerButtonClass`, o `siteId` em `sr-only` no nome), e
  o foco volta a ele ao fechar. Uma ação de cada vez: enquanto uma está na fila, ela diz
  ("Enfileirando…") e todos os botões ficam `aria-disabled`. O sucesso vai ao toast e a recusa
  de qualquer uma ao `SiteOperationsAlert`, um `ActionAlert` só, logo abaixo do painel. O resumo
  (`SiteSummaryCard`) tem só o estado atual, sem botões: o domínio é link para
  `https://<domínio>` em nova aba, e "Mudanças pendentes" leva à tela de pendências quando
  passa de zero, com a divisão por origem embaixo, em duas colunas. Com os cartões de conteúdo
  na coluna da direita, a 1440 × 900 o resumo inteiro cabe na primeira tela. A atividade do
  site fica na aba "Publicação" (#647; juntou "Ciclo de vida" e "Histórico", #637, que era a
  "Builds"), abaixo do painel de etapas e do título "Histórico", para todos os perfis, no
  `SiteBuildsTable` (`src/components/sites/SiteBuildsTable.tsx`): o `Timeline` do Ecme (#651;
  era a `Table`, #637), um item por acontecimento (até 50 de `siteActivity`, do mais recente ao
  mais antigo, sem busca nem paginação). Cada item tem o título com o tipo (publicação,
  reversão, troca de versão, pausa, retomada) e o que o status não diz ("Publicação
  cancelada", "Publicação · falhou na etapa Renderização", "Pausa: <motivo>"), o status na
  `StateTag` (só nas execuções) e, embaixo, quem (no cancelamento, quem cancelou), quando no
  fuso do site e a versão, quando há. O marcador é decorativo, na cor do status (cinza nos
  eventos). Sem itens, o `EmptyState` "Nenhuma atividade ainda.". O item de uma falha tem o
  `IconButton` "Ver detalhe", que abre o `Drawer` à direita (`SiteExecutionDrawer`) com
  quando, quem pediu, etapa, mensagem e o fim do log num `<pre>` rolável e focável; o foco
  volta ao botão do item. O item em si não é clicável nem focável. Acima da tabela, a faixa de status ao vivo (#638,
  `SiteLiveActivity`): um `Alert` do Ecme (`info`) com a execução aberta, "na fila" com o
  horário previsto no fuso do site ou "em andamento" com a etapa, e, quando ela termina, o
  resultado (`success`, `danger` ou `warning` para concluída, falhou ou cancelada). O `Alert`
  fica dentro de um contêiner `role="status"` sempre montado, que anuncia cada mudança. Enquanto
  há execução aberta, a aba relê painel, faixa e histórico pela `siteActivityAction` a cada 3 s
  (`usePolling`), uma consulta só para os três (`SitePublicationTab`); sem execução aberta,
  não consulta e não mostra faixa.
- **Eventos em ordem cronológica:** `Timeline` (`src/components/ui/Timeline`) para uma lista
  de acontecimentos que cresce com o tempo (o histórico de publicações do site), um
  `Timeline.Item` por evento. Para etapas de ordem fixa, com estado e atual, é o `Steps`
  (abaixo). O marcador é decorativo: o que ele indicar (falha, reversão) vai em texto no
  conteúdo do item, com a cor de estado do `StateTag`; item clicável não, o detalhe abre por
  um botão no conteúdo.
- **Sequência de etapas:** `SitePublicationSteps` (`src/components/sites/SitePublicationSteps.tsx`,
  #647), o painel no topo da aba "Publicação": Infra e zona, Versão, Build, No ar e Site, nessa
  ordem (`PUBLICATION_STEPS` em `siteLabels.ts`), não tag. Usa o `Steps` vertical
  (`src/components/ui/Steps`), sem marcador próprio: um `Steps.Item` por etapa, com o rótulo no
  `title` e o estado de domínio em texto visível na `description` ("X em uso" ou "Nenhuma
  versão", com a `Tag` "Y disponível" ao lado quando a release `disponivel` mais recente difere
  da do site, #690; "na fila" com o
  horário previsto ou a etapa em andamento, ou o resultado do último build; a versão no ar com
  páginas, quando e por quem; "Ativo" ou "Pausado: <motivo>"). As etapas são independentes:
  cada item recebe o `status` próprio (`complete`, `in-progress`, `pending`, `error`), e o
  `StepItem` diz o estado genérico ("concluída", "atual", "pendente", "com erro") em `sr-only`,
  sem repetir o texto visível. `aria-current="step"` vai na Build durante uma execução; senão,
  na primeira etapa não concluída; tudo concluído, em nenhuma. A etapa Build lê a mesma
  atividade relida pelo polling da aba e muda sem recarregar; Infra e zona segue a conferência
  automática da infra, relida por um polling próprio só enquanto há conferência na fila
  (`useInfraCheck`, workspace#85): o texto do ciclo, a situação da conferência num `role="status"`
  ("Conferindo…", "Detectado sozinho (conferido há X)", "Ainda não conferido") e, com a última
  em falha, "Não foi possível consultar o provedor" com a mensagem e o estado "com erro" no
  lugar de pendente; as outras mudam na revalidação. As ações do ciclo de vida ("Conferir
  agora", "Desmarcar") ficam na `description` de Infra e zona (`LifecycleSteps`); "Conferir
  agora" fica `aria-disabled` com "Conferindo…" enquanto há conferência na fila, com o foco
  nele; sem `onChange`, as etapas não viram botões; o sucesso vai para o toast e o erro para o
  `ActionAlert` abaixo do painel (`LifecycleActionScope`), que sobrevive à revalidação que troca
  o botão. As ações de
  operação (#648) vêm prontas da página em `actions`, uma por etapa, abaixo do estado, como o
  "Conferir agora": na Versão, "Atualizar para a mais recente" (só quando há a Tag "disponível", #690),
  "Voltar à versão anterior (X)" (só quando a troca de versão mais recente veio de uma release
  ainda `disponivel`, #691) e "Escolher outra versão do motor" (o antigo "Reconstruir na
  release", só com a lista de releases, que lista só as `disponivel`; o nome não repete o
  "Escolher outra versão" da No ar), "Publicar agora"
  na Build (fora da pausa), "Escolher outra versão" na No ar (o "Reverter", só com a lista de
  versões) e, na linha Site, "Pausar" (só ativo, com motivo obrigatório no diálogo, #650) ou
  "Retomar" (só pausado). "Cancelar" entra na Build com publicação (não
  reversão) aberta (#649), pela mesma atividade relida: na fila, ao lado de "Publicar agora" (que
  pula a janela); em andamento, no lugar dele. Cancelar na fila leva o foco ao "Publicar agora",
  que fica; em andamento, o "Cancelar" e o "Publicar agora" ocupam a mesma posição, então, quando
  a execução fecha, o React troca só o texto e o foco fica no botão. "Desfazer última
  publicação" fica ao lado de "Escolher outra versão", só quando há versão anterior, e a
  confirmação diz para qual versão o site volta. Sem operations.run, o painel não tem botões
  de operação e mostra os mesmos estados.

### Mídia

- **Biblioteca:** `MediaLibrary` (`src/components/media/MediaLibrary.tsx`) no padrão de lista
  (#377, `CustomerList` do Ecme): a trilha (`PageTrail`) acima do cartão; no `AdaptiveCard`
  (`flex flex-col gap-4`), o `ListHeader` com "Mídia" e "Enviar imagens" (o `MediaUpload`, só
  com content.write), a fila de envio, a `ListToolbar`, a grade e o rodapé do `DataTable`
  copiado: a `Pagination` do Ecme (`ui/Pagination`) e "N resultados" em `role="status"` com
  `tabular-nums` (`resultCount`). O cabeçalho fica no componente cliente porque o botão
  alimenta a fila dele. Sem `DataTable` nem `useListTable`: é grade paginada no servidor (`q`
  e `pagina` na URL), com tamanho fixo (`MEDIA_PAGE_SIZE`), sem seletor. Biblioteca vazia
  (total zero sem busca): só o `EmptyState` "Nenhuma imagem na biblioteca.", com "Enviar
  imagens" quando há permissão, sem toolbar, grade nem contagem. Busca sem resultado: o
  `NoResults` "Nenhuma imagem encontrada." no lugar da grade, com "0 resultados".
- **Grade e miniatura:** `MediaGrid` (`src/components/media/MediaGrid.tsx`) é a `<ul>` das
  miniaturas, com o nome de quem usa (`label`) e um tamanho só,
  `grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-4`: três colunas na largura padrão do
  `Dialog` (520 px), a mesma grade na biblioteca e no seletor; os `<li>` vêm de quem usa.
  `MediaTile` (`src/components/media/MediaTile.tsx`) é a miniatura clicável: um `<button>`
  (`type="button"` fixo, porque o seletor fica dentro do formulário do editor; aceita as props
  de botão, como `aria-haspopup` e `onClick`) com a `MediaThumbnail`
  (`src/components/media/MediaLibrary.tsx`, `alt=""`) e a legenda em `text-xs` cinza, que é o
  nome do botão. Só o texto da legenda vem de quem usa.
- **Seletor de imagem:** `MediaPicker` (`src/components/media/MediaPicker.tsx`), no `Dialog` do
  Ecme. Um `Button` (`type="button"`, porque fica dentro de formulários, com
  `aria-haspopup="dialog"`) abre o diálogo controlado, na largura padrão do `Dialog`. O
  cabeçalho é o nativo do `Dialog`, como o `UploadFile` do FileManager do Ecme: o X do
  `CloseButton` ("Fechar", o primeiro controle do diálogo) e o título "Escolher imagem" num
  `h4` no corpo, ligado por `aria-labelledby` (não o `title` do `Dialog`, que gera `h5`).
  Abaixo vêm "Página X de Y · N imagens" em `role="status"` (também carregando, erro e vazio) e
  a página de miniaturas vinda de `load(page)` (a Server Action da leitura paginada), na
  `MediaGrid` ("Imagens da biblioteca"), cada uma uma `MediaTile` "Mídia N · L×A". Depois, a
  `Pagination` (`nav "Paginação"`, pontas desabilitadas, `aria-current="page"`), que só aparece
  depois da primeira página lida. Enquanto a próxima carrega, a grade anterior continua na
  tela, para o foco não se perder, e só a resposta mais recente vale. Escolher chama
  `onSelect(id)` e fecha; Esc, o fundo e o X fecham sem escolher.
- **Detalhes da imagem:** `MediaDetails` (`src/components/media/MediaDetails.tsx`): na
  biblioteca (`MediaGrid` "Imagens do site"), cada imagem é uma `MediaTile`
  (`aria-haspopup="dialog"`) com a legenda "<nome> · <data>", que abre o `Dialog` do Ecme com o
  mesmo cabeçalho nativo do `MediaPicker`: o X "Fechar" e o nome num `h4` no corpo
  (`break-all`, com recuo à direita para não passar sob o X), depois a miniatura e a lista de
  dados (`InfoList`, numa coluna; ver "Detalhe") com dimensões, formatos disponíveis,
  identificador e data de envio. "Copiar identificador" usa `navigator.clipboard.writeText` no
  retorno padrão (ver "Retorno das ações"): o sucesso vai para o toast ("Identificador
  copiado."), anunciado com o diálogo aberto, e a falha (sem contexto seguro, permissão
  negada) mostra o identificador num `ActionAlert` dentro do diálogo, limpo ao fechar. Esc, o
  fundo ou o X fecham, e o foco volta à imagem.

### Métricas

O padrão do `AnalyticDashboard` do Ecme (#548), na audiência do site
(`sites/[site]/audiencia/page.tsx`):

- **Cabeçalho:** `AudienceHeader` (`src/components/audience/`, do `AnalyticHeader`): o `h1`
  com a descrição à esquerda e o `Select` do período à direita, com `<label>` próprio. O
  período fica na URL (`?periodo=`), lido pelo Server Component; trocá-lo usa
  `router.replace` e volta a tabela à primeira página.
- **Cartões:** `AudienceMetrics` (do `Metrics`): um `Card` por número, com o título, o valor
  (`p.h3`, `tabular-nums`, `Intl.NumberFormat('pt-BR')`), a linha do período e o ícone num
  círculo `*-subtle` (`aria-hidden`), lado a lado a partir de `md`. Sem `GrowShrinkValue`
  enquanto não houver comparação com o período anterior.
- **Gráfico:** `AudienceChart` (do `AnalyticChart`, #599), entre os cartões e a tabela: um
  `Card` com o título em `h2` (`.h4`), a legenda em texto à direita e o `Chart` de
  `src/components/shared/` (porte do Ecme, ApexCharts, só `line`). O `Chart` entra só por
  `next/dynamic` com `ssr: false` num componente cliente: o `react-apexcharts` lê `window` ao
  ser importado, e assim fica num chunk só da tela que o usa. Cada série tem cor
  (`primary`, `success`; não o `COLORS` do Ecme), marcador e traço próprios, repetidos na
  legenda, para não depender só da cor. O nome acessível resume o período e diz que os valores
  estão na tabela; o foco pelo teclado (setas, `Home`, `End`) e o hover mostram a dica do dia.
  As cores do eixo e da dica estão em `src/app/styles/apex-chart.css`, conferidas por
  `globals-contrast.test.ts`.
- **Tabela:** `DataTable` com `useListTable` no `AdaptiveCard`, sem toolbar (não há busca). É
  a alternativa em texto do gráfico e fica sempre na tela.
- **Vazio:** sem dados no período, só o `EmptyState`, no lugar de cartões, gráfico e tabela.

Na Visão geral do site (`sites/[site]/page.tsx`, #596), o mesmo cartão em
`SiteContentMetrics` (`src/components/sites/`), na coluna da direita do "Detalhe", acima do
`SiteTabs` (#595): acima do resumo, ele o empurrava para fora da primeira tela a 1440 × 900.

- **Cabeçalho:** o `h2` "Conteúdos" com os atalhos à direita: "Revisar" (a fila de revisão) e
  "Criar conteúdo" (`variant="solid"`, só com `content.write`), ambos `ButtonLink` `sm`.
- **Cartões:** um por status da versão mais recente (`countContentsByStatus`), na ordem do
  fluxo (rascunho, em revisão, aprovado, agendado, publicado), mais "Publicações hoje" com o
  limite do dia. Cada cartão de status é um link (`next/link` em volta do `Card`) para
  `conteudos?status=<status>`, e "Em revisão" para a fila; "Publicações hoje" não é link.
  Em grade: 1 coluna no celular, 2 a partir de `sm`, 3 a partir de `lg` (na coluna da direita,
  6 lado a lado ficariam estreitos demais).
- **Vazio:** site sem conteúdo mostra os cartões com zero, nunca um `EmptyState`: o "Criar
  conteúdo" continua ao alcance.

O mesmo padrão no "Custo da geração" do site (`sites/[site]/custos/page.tsx`, workspace#167),
em dólares, sem conversão, com o custo não calculado como "custo desconhecido", nunca zero:

- **Cabeçalho:** `GenerationCostHeader` (`src/components/generation/`, do `AudienceHeader`):
  o `h1` e o `Select` do mês (`?mes=AAAA-MM`, em UTC, como o motor soma).
- **Cartões:** `GenerationCostSummary`: o total do mês e um cartão por tipo de conteúdo, com
  as execuções que ficaram fora da soma por custo desconhecido.
- **Tabela:** `GenerationCostTable`, `DataTable` com `useListTable` no `AdaptiveCard`, sem
  toolbar: data em UTC, tipo, estado (`StateTag`, com o motivo da parada embaixo) e custo. O
  artigo é uma linha só, com a soma das etapas; a geração assistida, uma linha por execução.
- **Detalhe:** a última coluna de cada linha tem o `IconButton` "Ver detalhe", que abre o
  `GenerationCostDrawer` (#1127), o `Drawer` do Ecme à direita, no molde do
  `SiteExecutionDrawer`; a linha em si não é clicável, e o foco volta ao botão ao fechar. Ao
  abrir, o painel pede só a linha aberta pela Server Action `generationDetailAction` (o domínio
  confere `site.read` e o site da geração), com a espera numa região `role="status"`. Geração
  assistida: receita e versão, modelo, tokens de entrada e de saída, custo, duração, desfecho
  (com o motivo da falha) e a instrução extra que valia, ou "Nenhuma instrução extra valia
  nesta geração.". Artigo: estado, data do pedido, instrução extra do pedido, total e as etapas
  com tentativas e custo (`StageCostList`, a mesma lista do custo na revisão). O artigo ainda
  sem conteúdo entregue não tem detalhe por etapa no motor: o painel mostra estado, motivo e o
  custo já gasto da própria linha e avisa, sem chamar o motor. Perfil, prompt e saída nunca
  aparecem. Geração de outro site é "não encontrada"; motor fora do ar, o `Alert` `warning`.
- **Motor fora do ar:** trilha, título e seletor ficam; o `Alert` "Custo indisponível" ocupa o
  lugar dos cartões e da tabela. Sem gerações no mês, só o `EmptyState`.

### Retorno das ações

- **Retorno:** o resultado de uma ação é um `ActionResult` (`{ ok, message }`,
  `src/components/shared/actionResult.ts`, importável pela Server Action), e `useActionResult`
  (`src/components/shared/ActionFeedback.tsx`) o mostra num lugar só: o sucesso num toast
  `Notification type="success"` (`toast.push`, anunciado pela região `role="status"` do
  `ToastProvider`, também com diálogo aberto) e o erro num `Alert` do Ecme (`type="danger"`)
  junto da ação, pelo `ActionAlert`. O Alert não tem papel de região viva: o `ActionAlert` é um
  contêiner `role="alert"` sempre montado, que recebe o Alert quando há erro. `run(ação)` roda
  numa transição e limpa o erro anterior; `fail(mensagem)` mostra a validação local no mesmo
  Alert; `report(resultado)` serve a quem roda a ação com a própria transição (o "Publicar agora" do
  menu de cada linha). Nenhuma tela cria `role="status"` próprio para o retorno de uma ação.
- **Editor de conteúdo:** salvar e criar confirmam no toast, e o resumo de validação da barra
  do rodapé é o `ErrorSummary` do `SchemaForm` (o foco vai ao primeiro campo inválido).
  Remover bloco é imediato e se desfaz (#112): um toast `Notification type="info"` "Bloco N
  removido." com o botão "Desfazer" e `duration` de 10 s (`UNDO_MS`) devolve o bloco na mesma
  posição; só a remoção mais recente se desfaz, e salvar ou sair do editor tiram o toast.
- **Confirmação e ação destrutiva:** remover algo que não se desfaz e as ações que afetam o
  site publicado pedem confirmação num `ConfirmDialog type="danger"`
  (`src/components/shared/ConfirmDialog.tsx`), como o "Delete" do `CustomerEdit` do Ecme
  (#327). O estado (aberto e o alvo) fica no próprio componente, e a ação só roda no
  `onConfirm`; o título pergunta e nomeia o alvo ("Remover pergunta 2?", "Publicar exemplo-a
  agora?"), e o "Confirmar" diz o verbo ("Remover", "Publicar"). O botão que abre a
  confirmação usa o `dangerButtonClass` no `customColorClass` (vermelho sólido com texto
  branco; ver "Botões"), e o "Confirmar", o
  `dangerConfirmButtonProps` no `confirmButtonProps` (`bg-error`). Na aba Publicação da página
  do site (#873), o contorno do
  gatilho diz a função: `successButtonClass` (verde) no que avança ("Publicar agora",
  "Atualizar para a mais recente", "Retomar", "Criar infraestrutura"; fora da aba, também
  "Publicar" do conteúdo e "Salvar e publicar" do editor), `warningButtonClass`
  (âmbar) no que volta ou interrompe ("Voltar à versão anterior", "Escolher outra versão do
  motor", "Desfazer última publicação", "Escolher outra versão", "Pausar", "Reaplicar
  infraestrutura") e `dangerButtonClass` no que aborta ou destrói ("Cancelar", "Remover
  infraestrutura"); "Conferir agora" e "Desmarcar" ficam no `default`. "Cancelar", Esc e o fundo fecham sem efeito e o foco volta
  ao botão de origem; quando o botão some com a ação ("Remover" da mídia, "Remover link"), o
  foco vai ao controle que fica, no `onAfterClose`. Depois de confirmar, o retorno segue o
  padrão acima (toast ou `ActionAlert`). Confirmam hoje:
  - remover item de lista do `SchemaForm` ("Remover <item> N");
  - "Remover recurso N" da configuração do site;
  - "Remover" da mídia de um campo (capa, avatar);
  - "Remover link" do rich text: o popover fecha antes de abrir o diálogo;
  - "Descartar" do formulário de tela na criação (ver "Formulário");
  - "Excluir <tema>" da fila de pautas;
  - "Produzir agora <tema>" da fila de pautas (`type="info"`; `type="warning"` com o aviso do
    teto da fila de revisão);
  - **ações que afetam o site publicado:** "Publicar agora" (lista e etapa Build da página do
    site), que muda o site no ar sem esperar a janela de agrupamento; "Atualizar para a mais
    recente" (etapa Versão, #690), que diz a versão de destino e, pausado, que o site sai da
    pausa, e reconstrói nela sem escolher; "Voltar à versão anterior (X)" (etapa Versão, #691),
    que diz a versão de destino, volta à release de onde veio a última troca e enfileira um
    build; "Escolher outra versão do motor" (etapa Versão), que troca a release por uma
    disponível e enfileira um build; "Escolher outra versão" (etapa No
    ar), que reverte o site no ar para uma versão anterior; "Desfazer última publicação" (etapa
    No ar, #649), que volta o site à versão que estava no ar antes da atual e mostra qual na
    confirmação; "Cancelar" (etapa Build, #649), que tira da fila ou interrompe a publicação
    aberta (o diálogo usa "Voltar" no lugar do "Cancelar" padrão, para não repetir o rótulo);
    "Pausar" (linha Site), que para os builds do site até ser retomado e pede o motivo no diálogo
    (vazio, o erro fica no campo e o diálogo não confirma); e "Retomar" (linha Site), que tira o
    site da pausa e enfileira o próximo build. Salvar configuração ou conteúdo,
    aprovar na revisão, as etapas do ciclo de vida, o G1 e a janela não confirmam: passam pela
    janela ou não mudam o que está no ar.

  Remover bloco do editor não confirma (desfaz no toast, acima), nem o "Remover <arquivo>" da
  fila de envio e o "Remover <opção>" do `Select` múltiplo, que não apagam dado salvo.

### Telas de estado

`StatusScreen` (`src/components/shared/StatusScreen.tsx`), a tela vazia do template (o
`AccessDenied` e o "No user found" do `CustomerEdit`): coluna centrada, com a ilustração
decorativa em 280 × 280 por cima, o título (`h1`) na cor de heading, uma frase do que aconteceu
e o que fazer em `text-sm` no cinza do body e a ação de saída (link de volta ou "Tentar de
novo") centrada. Sem `max-w-*` nem `space-y-*`: o espaçamento é por margens, como no template.
A ilustração vem por prop (`illustration`), de `src/assets/svg/`, sempre `aria-hidden`, e cada
tela escolhe a sua:

- "Não encontrado" (`(admin)/not-found.tsx`, também para endereços sem rota, pelo catch-all
  `(admin)/[...rest]` e para o site inexistente, e `sites/[site]/not-found.tsx`) →
  `FileNotFound`;
- falta de permissão (`ForbiddenScreen`) → `SpaceSignBoard`;
- "Sem acesso" (`NoAccessScreen`, do layout de `(admin)` quando a identidade não tem cadastro
  nem papel) → `SpaceSignBoard`. Sem a moldura, o `<main>` do layout dá a altura
  (`min-h-screen`) e os gutters (`PAGE_CONTAINER_GUTTER_X`/`_Y`); a saída é "Sair", um `<a>`
  para o `LOGOUT_PATH` do Access (`Button asElement="a"`, nunca `ButtonLink`);
- erro (`(admin)/error.tsx` e `global-error.tsx`, pelo `ErrorScreen`) → `NoDataFound`. O
  `global-error` usa os gutters da moldura, sem `max-w-*`.

A saída de toda tela de estado (link de volta, "Sair" ou "Tentar de novo") usa a variante
padrão do `Button`, nunca `solid`. Fora a ilustração, as telas mudam só o conteúdo, sem
variante visual. A tela de erro nunca mostra a mensagem da exceção, só o `digest`. Não confunda
com o `EmptyState`, o vazio de lista com borda tracejada (ver "Lista").

### Vocabulário

Glossário dos rótulos da interface (#385, Story #62): a mesma coisa tem o mesmo nome em colunas,
títulos, trilhas, abas, botões, mensagens e textos ocultos (`sr-only`). Os pares decididos:

| Em vez de                                              | Use                                                                                         |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| "Estado" (lista de sites)                              | **"Status"**, como em conteúdos, versões e filtros                                          |
| "Pendências" (coluna da lista de sites)                | **"Mudanças pendentes"**, como no título, na trilha e na página do site                     |
| "Cadastrar site"                                       | **"Criar"** em todo título e ação: "Criar site", como "Criar conteúdo"                      |
| "Configuração" (`h1` e trilha da configuração do site) | **"Configuração do site"** no `h1`, na aba e na trilha; o botão segue "Editar configuração" |
| "(versões)" no texto oculto do link da linha           | **o verbo da ação**, como em "(revisar)": "(ver versões)"                                   |

Rótulos de envio e de pendência: ver "Envio e pendência" em "Formulário".

**Termo novo:** vale o que já predomina nas telas. Por esse critério ficam as mensagens e os
estados vazios com "cadastrado" ("Site X cadastrado.", "Nenhum conteúdo cadastrado."); a rota
`/sites/novo`, o parâmetro `?cadastrado=` e o estado `cadastrado` do ciclo de vida são do
domínio e não mudam com os rótulos.

### Peças comuns

- **Datas:** `formatDateTime(data, fuso)` de `src/components/shared/siteLabels.ts`, sempre com o
  fuso do site (`SiteSummary.timeZone`, da configuração corrente), nunca o do navegador nem um
  fixo: "01/10/2026, 09:00 BRT" (dia, mês, ano, hora e minuto, com a sigla ou o deslocamento,
  como "GMT+1" em Lisboa). Telas de um site usam `site.timeZone`; a lista de sites mostra cada
  linha no fuso do próprio site. Componente cliente recebe o fuso por prop, para o texto sair
  igual no servidor e no navegador.
- **Estados:** a `Tag` do Ecme com o texto do estado e um ponto na cor dele (`prefixClass`, pelo
  `StateTag` de `src/components/sites/SiteStatus.tsx`), sem ícone; o texto fica no cinza da Tag
  e é o que distingue os estados sem cor. O mapa fica ao lado dos rótulos, em
  `src/components/shared/siteLabels.ts` (`CONTENT_STATUS_TAG`, `SITE_STATE_VARIANT`,
  `BUILD_STATUS_VARIANT`, tipados por `StateTagColor`); nunca escreva a cor de um estado na
  tela. O `siteLabels.test.ts` reprova dois estados do mesmo grupo com a mesma cor.
  - Conteúdo: rascunho `bg-gray-400`, em revisão `bg-warning`, aprovado `bg-info`, agendado
    `bg-primary-mild`, publicado `bg-success`, despublicado `bg-error`.
  - Site: ativo `bg-success`, promovendo `bg-info`, pausado `bg-warning` (com o motivo no texto
    e no `title`, sempre visível na lista de sites).
  - Build: publicado `bg-success`, falhou `bg-error`.
  - Pauta: aguardando `bg-gray-400`, em produção `bg-info`, entregue à revisão `bg-warning` (a
    mesma de "Em revisão" do conteúdo), parada por falha `bg-error`, descartada `bg-gray-600`
    (`BRIEF_STATE_TAG`).
  - Parecer da fila de revisão (`ReviewQueueTable`): sem avaliação do motor, favorável
    `bg-success`, com ressalvas `bg-warning`, pendente `bg-info`, falhou `bg-error`, sem parecer
    `bg-gray-400`; com avaliação (workspace#172), "Nota N" em `bg-success` com 4 ou 5 e
    "Nota N (baixa)" em `bg-warning` abaixo de 4, mais "Manipulação" em `bg-error` ao lado
    quando há sinal de manipulação.
  - Avaliação automática na tela de revisão (`ReviewOpinion`, workspace#172): as mesmas cores
    da nota da fila ("Nota N de 5", com "(baixa)" abaixo de 4); os sinais de manipulação num
    `Alert` do Ecme `type="danger"`, e sem sinais uma linha de texto que diz que nenhum foi
    encontrado; os vereditos dos três pontos com as mesmas cores do parecer antigo.
- **Blocos do motor na revisão:** entre o cabeçalho e o painel, fora do wizard, um `Card` por
  leitura do motor, com `h2` de seção e lista com divisórias: "Custo da geração" (`ReviewCost`,
  #1125), "Fontes" (`ReviewSources`, #1177) e "Categorias e tags sugeridas"
  (`ReviewSuggestions`, #1178); fontes e sugestões saem de uma leitura só
  (`revisao/[id]/content-research.ts`). Motor fora do ar ou não configurado: `Alert`
  `type="warning"` no bloco, e o resto da revisão segue; sem dado, uma linha de texto. Cada
  fonte mostra o título em `font-semibold` e, embaixo, o endereço como link em nova aba
  (`rel="noopener noreferrer"`, "(abre em nova aba)" em `sr-only`, `wrap-anywhere`); endereço
  que não é `http(s)` aparece como texto, sem link. Cada sugestão mostra nome e tipo (`TAXONOMY_KIND_LABEL`) e, com
  `content.amend` e a versão em revisão, um `Button` `sm` "Aceitar" com o nome completo no
  `aria-label` ("Aceitar tag “Café”") e `loading` enquanto roda; o sucesso vai ao toast, a
  recusa ao `ActionAlert` do bloco, e a página remonta na N+1 sem a sugestão aceita.
- **Botão de ícone:** `IconButton` (`src/components/shared/IconButton.tsx`), sobre o `Button`
  (`plain`, `xs`: 32 px, acima do mínimo de 24 px) e o `Tooltip` do Ecme, para ações repetidas
  e compactas, como os controles de cada bloco do editor e a ação de editar de cada linha das
  listas. Para navegar, vira link com `asElement={Link}` e `href` (só em Client Component; o
  `Link` não atravessa a fronteira do servidor). O nome vem de `label` (`aria-label`, com a
  posição ou o item: "Mover bloco 3 para cima", "Editar principal"); a dica é só visual e repete o nome, então o botão
  descarta o `aria-describedby` do Tooltip; o ícone (16 px; nas telas, `react-icons/tb`) fica
  `aria-hidden`. Ação indisponível que deve continuar focável (o foco fica no botão depois de
  mover) usa `aria-disabled`, desenhado como indisponível (opacidade e cursor), e o `onClick`
  confere a condição; `disabled` só quando o foco não precisa ficar no botão.
- **Botão de "mais ações":** `EllipsisButton` (`src/components/shared/EllipsisButton.tsx`), o do
  Ecme: `Button` `plain`, `circle`, `xs` (32 px) com os três pontos do `react-icons/pi`,
  `aria-hidden`. O tipo exige o nome: `aria-label` quando é só o ícone ("Mais ações do
  formulário"), ou texto visível nos filhos. Sem dica; quando ela for necessária, `IconButton`.
- **Lista ordenável:** `DraggableTable` (`src/components/shared/DraggableTable.tsx`), o
  `DragAndDrop` do Ecme sobre o `Table` e o `@hello-pangea/dnd`, para listas cuja ordem a pessoa
  define (a fila de pautas). Recebe `data`, `columns` (`DraggableTableColumnDef`), `getRowId`,
  `getRowLabel` (o nome do item na alça e nos anúncios) e `onReorder`, que recebe a lista inteira
  na nova ordem; a peça não grava, quem a usa grava. A primeira coluna é a alça (ícone
  `MdDragIndicator`, 32 px), com o nome "Mover <item>, posição N de T": arrastar com o mouse, ou
  pelo teclado com espaço para pegar, setas para mover, espaço para soltar e Esc para cancelar.
  Instruções e anúncios ao leitor de tela em pt-BR. Sem `onReorder`, ou com `readOnly` (por
  exemplo, enquanto a nova ordem é gravada), a coluna da alça some e nada se move. Sem paginação
  nem ordenação por coluna: para isso, `DataTable`.
  Usada na tela Pautas (`sites/[site]/pautas/page.tsx`, workspace#169) pela `BriefsTable`
  (`src/components/briefs/`): no padrão de Lista (trilha, `ListHeader` com "Nova pauta",
  `EmptyState` "Nenhuma pauta na fila."), sem toolbar nem paginação, com tema (link de linha,
  `ROW_LINK_CLASS`, para a página da pauta, `pautas/<id>`, em qualquer situação), autor e
  situação (`BriefSituation`: a `StateTag` e, abaixo em `text-xs`, o motivo da parada ou o link
  "Ver artigo" para `revisao/<id>`, no molde da coluna "Estado" do custo da geração) e, com
  `content.write`, editar (`IconButton` como link para `pautas/<id>`) e excluir (`IconButton`
  que abre o `ConfirmDialog type="danger"`). A nova ordem aparece ao soltar e vai ao domínio com
  a fila inteira das que aguardam, com a alça desligada (`readOnly`) enquanto grava; recusada, a
  lista volta à ordem anterior e o motivo vai para o `ActionAlert` acima dela. Com o motor fora
  do ar, o `Alert type="warning"` "Andamento indisponível" fica entre o cabeçalho e a fila, como
  o "Custo indisponível" da tela de custo.
  Com `content.write`, o
  cabeçalho também traz "Sugerir pautas" (`BriefSuggestions`), que abre o `GenerationDrawer`
  com a quantidade (`Radio.Group` com 5, 10 ou 20; padrão 10) e a orientação opcional antes de
  pedir, sem ajuste por comentário. O lote volta como lista de `Checkbox` (nenhuma marcada), já
  sem os temas iguais aos de uma pauta do site, com o `Select` "Autor das pautas" (já escolhido
  quando o site tem um autor só; sem autores, o aviso com o link para Autores). "Adicionar à
  fila" fica desligado sem marcada ou sem autor; grava as marcadas no fim da fila, com o toast
  de sucesso, ou mantém o painel aberto com o motivo da recusa.
  Disparo avulso (workspace#170, R4), também com `content.write`: em cada pauta que aguarda,
  "Produzir agora <tema>" (`IconButton` `TbPlayerPlay`, antes de editar e excluir) abre o
  `ConfirmDialog` "Produzir agora a pauta “<tema>”?"; confirmar dispara, o foco vai à lista e a
  pauta deixa de aguardar (sem as ações e sem a alça). No cabeçalho, entre "Sugerir pautas" e
  "Nova pauta", "Produzir tema novo" (`ProduceNewBrief`) abre o `Dialog` do Ecme, no molde do
  `NewReleaseDialog`, com tema (`Input`) e autor (`Select`) em `FormItem` (sem autores, o aviso
  com o link para Autores); a pauta entra no fim da fila e é disparada. Recusa do cadastro fica
  no campo ou no `ActionAlert` do diálogo; recusa do disparo com a pauta já cadastrada fecha o
  diálogo e vai para o `ActionAlert` sob o botão. Com a fila de revisão do site no teto do
  ritmo, os dois diálogos trazem o `ReviewCeilingWarning` (`Alert type="warning"`): o avulso não
  respeita o teto nem a pausa da geração, só avisa.
  Ritmo (workspace#170, R1 e R3): entre a trilha e o cartão da fila, o cartão "Geração diária"
  (`DailyGenerationCard`, `src/components/briefs/`, uma `section` nomeada pelo `h2`), no molde
  dos cartões de configuração da página do site (limite diário de publicações). No `intro`: uma
  frase do que a rodada faz, o estado ("Ativa" ou "Pausada") e a última rodada ("Última rodada,
  em DD/MM/AAAA:" e o desfecho: "N pautas disparadas", "Nada gerado: fila de revisão no teto",
  "faltam pautas", "geração pausada" ou "o motor não respondeu", "Rodada em andamento"); sem
  rodada, "Nenhuma rodada aconteceu ainda.". Com `content.write`, é o `SchemaForm` em cartão
  (`card`) com "Artigos por dia" e "Teto da fila de revisão" lado a lado (números inteiros, zero
  ou mais; o erro fica no campo) e, no rodapé, "Pausar geração" ou "Retomar geração" (a `extra`)
  antes de "Salvar"; o resultado vai para o resumo do formulário e a tela relê. Só com
  `site.read`, o `AdaptiveCard` com o mesmo texto e os dois números, sem campos nem botões. Sem
  polling: a rodada é diária.
- **Página da pauta e anexos:** `sites/[site]/pautas/[id]/page.tsx` (workspace#169, R2), aberta
  com `site.read`, na coluna `form-width`. Na pauta que aguarda, com `content.write`: o título
  "Editar “<tema>”", a `BriefAttachments` (`src/components/briefs/`) e, por último, o formulário
  de tela `BriefForm` (também em `pautas/nova`), cuja barra fixa fica no rodapé. Na pauta em
  produção ou descartada, ou só com `site.read`: o tema como título, um `Card` com `InfoList`
  (tema e autor) e os anexos sem ações. A `BriefAttachments` é um `Card` "Anexos" (`h2`, contagem
  "N de 10") com a lista de anexos: `Tag` do tipo (Anotação, Link, Texto de referência), o nome
  do arquivo quando veio de um, e o conteúdo (link sublinhado que abre em outra aba; texto com
  quebras preservadas), e "Remover <anexo>" (`IconButton` com `ConfirmDialog type="danger"`; o
  foco volta à lista). Abaixo, o `SchemaForm` em cartão "Acrescentar anotação, link ou texto"
  (tipo no `Select`, conteúdo no `Input textArea`) e o cartão "Enviar arquivo" com o `Upload`
  arrastável (`.txt` ou `.md`): o arquivo é lido no navegador e vai como texto de referência com
  o nome dele. Extensão, arquivo vazio e teto de caracteres são recusados antes do envio, com o
  motivo no `ActionAlert` do cartão; a recusa do domínio vai para o mesmo lugar (ou para o campo,
  no formulário). No máximo de anexos, os dois cartões dão lugar a um `Alert type="info"` com o
  motivo. Sem anexos, o `EmptyState` "Nenhum anexo nesta pauta."
- **Geração assistida:** `GenerationDrawer` (`src/components/generation/GenerationDrawer.tsx`),
  o painel comum de toda tela que gera texto com a IA (workspace#184): o `Drawer` do Ecme à
  direita, sem design de referência próprio. A tela abre o painel por um botão seu (o foco volta
  a ele ao fechar) e passa `generate` e `adjust` (Server Actions que devolvem
  `GenerationResult`, de `generationResult.ts`), `renderOutput`, que desenha a proposta no
  formato da receita, e `onAccept`. Dentro: "Gerar proposta", a espera numa região
  `role="status"`, a proposta com a receita e a versão, o comentário com "Pedir ajuste" e, no
  rodapé, "Descartar" e "Aceitar". Seção do perfil ausente vira aviso com o nome de cada seção
  (`PROFILE_SECTION_LABEL`); com `profileHref` (o endereço `/sites/<site>/perfil`, passado pela
  tela de um site), cada nome é um link sublinhado para a âncora `#secao-<id>` da seção no
  perfil, e sem ele (tela que não pertence a site) fica só o nome; qualquer outra falha vai para o `ActionAlert`, com "Tentar de
  novo". O painel não grava: proposta e resumo dos ajustes vivem só enquanto ele está aberto, o
  resumo de cada resposta volta no ajuste seguinte, e a tela salva o texto aceito pelo próprio
  formulário. Opcionais, para quem escolhe do lote em vez de preencher um formulário: `inputs`
  (campos do pedido, mostrados antes de gerar), `generateLabel` e `acceptLabel` (os textos dos
  botões), `acceptDisabled`, `adjust` ausente (sem comentário nem "Pedir ajuste") e `onAccept`
  que devolve a promessa de um `AcceptResult`: o aceite espera (`loading`), fecha se der certo e,
  recusado, deixa o painel aberto com o motivo no `ActionAlert`.

## Testes

- **Testes de componente:** `*.test.tsx` com `// @vitest-environment happy-dom` e Testing
  Library (rótulos por `getByLabelText`, teclado por `user-event`). Seletor por role e nome;
  nada de `data-testid`. Asserção de classe só para cor de estado.
- **E2E:** Playwright só nos fluxos críticos (`test/e2e/`, ADR 0019 da raiz), sem axe e sem
  asserção de aparência. Tela nova ou alterada não ganha E2E.
- **Tela nova** (ADR 0029 da raiz): exige teste de contrato do domínio que ela usa; teste de
  componente só para comportamento não trivial; nenhuma camada de teste nova.
