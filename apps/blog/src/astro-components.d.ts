// Componentes .astro importados de arquivos .ts (testes com o container do Astro): o `tsc`
// não conhece o formato, então o import vale como o componente que o container renderiza.
declare module '*.astro' {
  import type { experimental_AstroContainer } from 'astro/container';

  const component: Parameters<experimental_AstroContainer['renderToString']>[0];
  export default component;
}
