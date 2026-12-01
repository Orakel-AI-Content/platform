import { beforeEach, describe, expect, it, vi } from 'vitest';

// Tela de exemplo da geração assistida (#1028): desligada por padrão (404), só existe com a
// variável, como a vitrine de componentes.

const env = vi.hoisted(() => ({ E2E_ERROR_ROUTE: false }));
vi.mock('@/env.ts', () => ({ getEnv: () => env }));
vi.mock('./generation-example.tsx', () => ({ GenerationExample: () => null }));

const { default: GenerationExamplePage } = await import('./page.tsx');

describe('página /teste-de-geracao', () => {
  beforeEach(() => {
    env.E2E_ERROR_ROUTE = false;
  });

  it('sem E2E_ERROR_ROUTE, não existe (notFound → 404)', () => {
    let thrown: unknown;
    try {
      GenerationExamplePage();
    } catch (error) {
      thrown = error;
    }
    expect((thrown as { digest?: string } | undefined)?.digest).toMatch(/;404$/);
  });

  it('com E2E_ERROR_ROUTE, renderiza a tela de exemplo', () => {
    env.E2E_ERROR_ROUTE = true;
    expect(GenerationExamplePage()).toBeTruthy();
  });
});
