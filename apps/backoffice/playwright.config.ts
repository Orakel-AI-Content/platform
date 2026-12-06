import path from 'node:path';
import { fileURLToPath } from 'node:url';

import nextEnv from '@next/env';
import { defineConfig, devices } from '@playwright/test';

// Variáveis do .env.local da raiz (como no next.config.ts): o E2E da mídia (#53) lê o banco
// e o S3 pelo domínio, e o turbo não repassa essas variáveis ao test:e2e.
// @next/env é CommonJS: fora do Next, só o import padrão funciona.
nextEnv.loadEnvConfig(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'));

// Só fluxos críticos (ADR 0019 da raiz): aparência, teclado e acessibilidade das telas ficam sem
// verificação automática (ADR 0032 da raiz). Uma camada só, contra o ambiente local
// (pnpm local:up && pnpm local:seed): Caddy + access-mock + backoffice-web, com o certificado da
// CA interna do Caddy. Todo teste tem a tag `@stack`. O projeto `stack` é o que o E2E completo
// (e2e.yml) roda (#475); o `chromium` é o do local:e2e:area.
// Sessões em paralelo dividem a máquina: 2 workers por padrão (E2E_WORKERS muda). A consulta
// com volume é medida no contrato, não no navegador.
const chromium = { ...devices['Desktop Chrome'] };

export default defineConfig({
  testDir: './test/e2e',
  fullyParallel: false,
  workers: Number(process.env.E2E_WORKERS ?? 2),
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : [['list']],
  // No runner Linux, cada build de site cria interfaces de rede no host e o Chromium aborta a
  // navegação em curso (net::ERR_NETWORK_CHANGED); no CI, o teste repete (ADR 0016 da raiz).
  retries: process.env.CI ? 2 : 0,
  projects: [
    { name: 'chromium', use: chromium },
    { name: 'stack', grep: /@stack/, use: chromium },
  ],
  use: {
    baseURL: 'https://admin.orakel.localhost',
    ignoreHTTPSErrors: true,
    trace: 'retain-on-failure',
  },
});
