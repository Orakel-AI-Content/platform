import type { ReactNode } from 'react';

// Grade das telas de detalhe (site e conteúdo, #370, #371; #460): o resumo e o corpo do
// `CustomerDetails` do Ecme, um sobre o outro até `xl` e lado a lado a partir dele. A coluna de
// resumo leva `DETAIL_SUMMARY_CLASS` (`detailSummary.ts`); a ordem dos dois é a de quem usa. A
// revisão saiu da grade quando perdeu a visualização embutida (#880). Sem estado próprio: serve
// aos Server Components das páginas.

export function DetailLayout({ children }: { children: ReactNode }) {
  return <div className="flex flex-col gap-4 xl:flex-row">{children}</div>;
}
