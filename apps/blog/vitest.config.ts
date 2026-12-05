import { baseConfig } from '@orakel/vitest-config';
import { getViteConfig } from 'astro/config';

// Unidades do app (rotas, fontes de dados, orçamento, env) e render de presets com o
// container do Astro (por isso o plugin do Astro via getViteConfig). As páginas inteiras são
// verificadas no build dos sites de exemplo (axe e paridade, Playwright). Sem meta de cobertura.
export default getViteConfig({
  ...baseConfig,
  test: { ...baseConfig.test, include: ['src/**/*.test.ts', 'scripts/**/*.test.ts'] },
});
