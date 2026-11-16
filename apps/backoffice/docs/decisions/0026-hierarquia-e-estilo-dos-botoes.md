# 0026 – Hierarquia e estilo dos botões

- Status: aceito (adapta o `Button` do Ecme, ADR 0016)
- Data: 2026-11-16

## Contexto

Na revisão dos botões, sobretudo no tema escuro, apareceram quatro problemas:

- **Secundário igual a campo:** no escuro, o `default` do Ecme é um bloco `gray-700` sem
  borda, o mesmo preenchimento dos campos. Botão secundário e campo de texto se confundem, e o
  hover troca o fundo cheio por transparente com contorno branco, um salto brusco.
- **Gatilhos pesados:** os gatilhos coloridos da aba Publicação (#873) usam borda e `ring-1`,
  ou seja, 2px saturados. Lado a lado, verde, âmbar e vermelho competem com a ação principal.
- **Hierarquia achatada:** na página do conteúdo, "Editar", "Enviar para revisão" e "Publicar"
  podem aparecer juntos, todos `solid`.
- **Peso e movimento:** o `font-bold` deixa o rótulo pesado, e só a escala do clique é animada.

## Decisão

A função do botão decide o estilo:

| Papel               | Estilo                                                                     | Exemplos                                             |
| ------------------- | -------------------------------------------------------------------------- | ---------------------------------------------------- |
| Principal           | `solid` (azul), uma por área: o próximo passo do trabalho                  | Salvar, Criar, Editar, Enviar para revisão, Gerar    |
| Secundária          | `default`: branco com borda no claro; contorno sem preenchimento no escuro | Ver prévia, Agendar, Editar configuração             |
| Terciária           | `plain`                                                                    | Cancelar em diálogo, ações de ícone                  |
| Leva ao ar          | `successButtonClass` (verde)                                               | Publicar, Salvar e publicar, Publicar agora, Retomar |
| Volta ou interrompe | `warningButtonClass` (âmbar)                                               | Voltar à versão anterior, Pausar, Reaplicar          |
| Remove ou aborta    | `dangerButtonClass` (vermelho sólido, texto branco)                        | Despublicar, Remover, Cancelar build                 |
| Confirma a remoção  | `solid` em `bg-error` (`dangerConfirmButtonProps`)                         | "Remover" do diálogo                                 |

- **`default`:** fica com `text-gray-700`, borda `gray-300` e sombra curta no claro. No
  escuro, é transparente, com borda `gray-600` e `text-gray-100`. No hover, fundo e borda sobem
  um degrau (`gray-50` e `gray-400` no claro; `gray-700` e `gray-500` no escuro), sem o
  contorno azul do Ecme.
- **`solid`:** ganha um brilho de 1px no topo e uma sombra curta. O texto fica branco também
  no escuro: o fundo passa ao `primary-deep` (4,83:1 com branco), porque o `primary` do escuro
  dá 3,56:1. No hover do escuro, o fundo não muda e entra um halo `ring-4` em `primary` a 25%,
  como nos gatilhos: clarear o azul derrubaria o contraste, e um filtro de brilho escureceria o
  texto junto. O vermelho sólido ("Confirmar" de remoção e o selo do Badge) segue a mesma
  regra com um token novo, `error-deep` (`#cd3b29`, o `error` do claro, que o `.dark` não troca):
  4,94:1 com branco, onde o `error` do escuro dá 2,82:1.
- **Texto branco em todo azul:** a mesma troca vale para toda peça com texto ou ícone sobre o
  azul: página atual da paginação, aba em pílula, dia, mês e ano selecionados no calendário,
  ícone da etapa concluída, Switcher ligado, indicador de navegação e contador do menu. No
  escuro, o fundo passa ao `primary-deep` e o texto fica branco, com `dark:text-*` explícito
  para vencer a cor de texto que a peça já tem no escuro.
- **Gatilho de remoção sólido:** o `dangerButtonClass` é vermelho sólido com texto branco,
  como o "Confirmar" (`error` no claro e `error-deep` no escuro, 4,94:1), com o brilho do
  `solid` e o halo vermelho no hover, sem clarear o fundo. Destruir é a consequência mais séria,
  e o peso visual acompanha.
- **Gatilhos pela consequência (verde e âmbar):** borda de 1px na cor a 50% (40% no escuro), texto na cor e,
  no hover, a borda inteira e um halo `ring-4` a 15%. No claro, o fundo fica branco, porque os
  tokens do claro chegam a 4,5:1 só sobre o branco e qualquer tinta os derruba. No escuro, a
  tinta é de 10%, e o pior caso, `success` sobre o cartão `gray-800`, dá 5,11:1. O
  `globals-contrast.test.ts` confere esses pares com o alfa mesclado ao fundo.
- **Uma principal por área:** na página do conteúdo, "Editar" fica `default` enquanto
  "Enviar para revisão" está disponível. "Publicar" passa ao verde.
- **Rótulo e movimento:** `font-semibold`, e a transição de 150 ms cobre cor, borda, sombra
  e escala. Com movimento reduzido, nada anima.

## Alternativas consideradas

- **Manter o `default` do Ecme no escuro:** é a regra do porte, mas é justamente o defeito
  apontado, já que o botão se confunde com o campo.
- **Tinta também no claro, com texto mais escuro:** exigiria tokens fora da paleta do Ecme
  (ADR 0016), e a paleta é só a do template.
- **Gatilhos sólidos coloridos:** três cores cheias numa mesma aba competem com a ação
  principal azul e entre si.

## Consequências

- O `Button` e as classes de `ConfirmDialog.tsx` divergem do Ecme no que está acima. As
  adaptações ficam anotadas no topo do `Button.tsx` e do `button.css`.
- Botão novo escolhe o estilo pela tabela acima. A cor do gatilho continua dizendo a função,
  como na #873.
