import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';

import { baseConfig } from '@orakel/vitest-config';
import { defineConfig } from 'vitest/config';

// Unitários, sem banco (ADR 0005 da unidade). Sem meta de cobertura (só os pacotes de
// contrato). O ambiente vem do arquivo: componentes declaram `// @vitest-environment happy-dom`;
// os demais rodam em node.
//
// Tempo no CI (#956, runner de 2 vCPUs): o padrão do Vitest é `availableParallelism() - 1`
// workers, ou seja, um só; aqui são no mínimo dois. Os `.tsx` rodam em `vmForks`, que
// reaproveita o processo e isola cada arquivo num contexto de VM: metade da CPU do `forks`.
// Os `.ts` ficam em `forks`: no contexto de VM, o `instanceof` falha com erros e respostas do
// `fetch` do Node. `isolate: false` não serve: vaza `vi.mock` entre arquivos.
export default defineConfig({
  ...baseConfig,
  // O alias `@/` da interface (tsconfig), para testar rotas e telas.
  resolve: { alias: { '@': fileURLToPath(new URL('src', import.meta.url)) } },
  test: {
    ...baseConfig.test,
    // Vazio: com `extends: true`, cada projeto somaria o `include` da raiz ao seu.
    include: [],
    maxWorkers: Math.max(2, availableParallelism() - 1),
    projects: [
      {
        extends: true,
        test: { name: 'unit', include: ['src/**/*.test.ts'], pool: 'forks' },
      },
      {
        extends: true,
        test: { name: 'component', include: ['src/**/*.test.tsx'], pool: 'vmForks' },
      },
    ],
  },
});
