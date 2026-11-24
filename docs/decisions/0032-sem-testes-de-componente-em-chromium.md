# 0032 – Backoffice sem testes de componente em Chromium

- Status: aceito (substitui o 0020; substitui em parte o 0016, o 0017 e o 0019 no que eles
  atribuíam aos testes de componente em Chromium)
- Data: 2026-11-24

## Contexto

O 0020 reduziu os testes de componente do Backoffice em Chromium (Vitest Browser Mode, tarefa
`test:browser`) a 52 arquivos / 166 testes / ~75 s, com axe, foco e tema só nos componentes de
base. A suíte voltou a crescer: no run 45414013799 do `ci.yml`, eram 65 arquivos e 223 testes
em 152,67 s, com "worker 98%, tests 2%" — o tempo é de subir navegador e worker, não de
asserção.

Nos runs 45414013799, 45319781853, 45318090803 e 45319760603, o run de PR levou de 10 a 13 min,
ditado pelo job `quality` (598 a 768 s). Nele, os passos do navegador e dos testes em Chromium
somavam 3 a 3,8 min. 52 dos 65 arquivos tinham um gêmeo `*.test.tsx` em happy-dom que já
exercitava a lógica do mesmo componente.

## Decisão

1. **Sai a camada inteira:** os `*.browser.test.tsx`, o `vitest.browser.config.ts`, o
   `test/browser/`, a tarefa `test:browser` do Turbo, os passos do job `quality` e as
   dependências que só ela usava (`@vitest/browser-playwright`, `vitest-browser-react`,
   `playwright` e `axe-core`).
2. **O Backoffice fica com duas camadas de teste de interface:** componente em happy-dom
   (`*.test.tsx`) e E2E em Playwright (telas e pilha, ADR 0017 e 0019). Nenhuma delas ganha o
   que saiu.
3. **A definição de pronto** volta a ser `lint`, `typecheck`, `test` e, se tocar o domínio,
   `test:contract`.

## Alternativas consideradas

- Reduzir de novo aos componentes de base: o 0020 já fez isso, e a suíte voltou a crescer com
  cada tela; o custo fixo de subir o navegador continuaria no job `quality`.
- Rodar a camada fora do PR (como o E2E completo): ninguém olharia a falha a tempo, e o custo
  de manutenção dos testes continuaria.
- Portar o axe para happy-dom ou para o E2E: happy-dom não calcula estilo nem contraste, e o
  0019 tirou o axe do E2E de propósito.

## Consequências

Deixa de ter verificação automática no Backoffice:

- **axe / WCAG 2.2 AA** dos componentes de base e da moldura, nos dois temas (contraste,
  nomes acessíveis, papéis);
- **teclado:** navegação por `Tab`, Enter, Espaço, setas e Esc nos componentes;
- **foco:** foco preso e devolvido nos diálogos, gavetas e menus, `inert` do fundo, contorno de
  2px e alvo de 24 px;
- **tema:** a aparência no tema escuro e o movimento reduzido;
- a cobertura dos 13 componentes que só tinham teste em Chromium.

Essas regressões passam a depender da revisão humana. O contraste dos tokens continua conferido
por `globals-contrast.test.ts`. O job `quality` não instala mais o Chromium; os jobs
`e2e-telas` e `sites` continuam usando a action `playwright-chromium`.
