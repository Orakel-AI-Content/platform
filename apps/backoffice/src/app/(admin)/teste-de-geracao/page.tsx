import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { getEnv } from '@/env.ts';

import { GenerationExample } from './generation-example.tsx';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: 'Teste de geração' };

// Tela de exemplo da geração assistida (#1028, workspace#184): prova de ponta a ponta o pedir,
// ajustar e aceitar com o painel comum e a receita de exemplo, antes das telas reais. Mesmo gate
// do teste-de-componentes: só com E2E_ERROR_ROUTE (compose local); sem a variável, que é o
// padrão, a página não existe, e nenhuma navegação aponta para ela. O perfil e a instrução extra
// são digitados aqui porque ainda não existem no banco (workspace#165 e #166).
export default function GenerationExamplePage() {
  if (!getEnv().E2E_ERROR_ROUTE) notFound();
  return (
    <div className="space-y-8">
      <h1 className="text-2xl font-bold">Teste de geração</h1>
      <GenerationExample />
    </div>
  );
}
