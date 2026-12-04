// No molde do `AudienceHeader` (#548, do `AnalyticHeader` do Ecme v1.3.10): título `h1` da tela
// e o seletor ao lado, com o valor na URL (`?mes=AAAA-MM`; sem ele, o mês atual), para o Server
// Component ler de novo e o endereço ficar compartilhável.
'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';

import Select from '@/components/ui/Select';
import type { CostMonth } from '@/domain/generation/generation-kinds.ts';

import { formatCostMonth } from './generationCost.ts';

export const MONTH_PARAM = 'mes';

type MonthOption = { value: CostMonth; label: string };

export function GenerationCostHeader({
  titleId,
  months,
  selectedMonth,
  currentMonth,
}: {
  titleId: string;
  /** Meses do seletor, do mais recente ao mais antigo. */
  months: CostMonth[];
  selectedMonth: CostMonth;
  /** Mês atual em UTC: escolhê-lo tira o `?mes=` da URL. */
  currentMonth: CostMonth;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const options: MonthOption[] = months.map((value) => ({ value, label: formatCostMonth(value) }));

  const onChange = (value: CostMonth) => {
    const next = new URLSearchParams(params);
    if (value === currentMonth) next.delete(MONTH_PARAM);
    else next.set(MONTH_PARAM, value);
    const query = next.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  };

  return (
    <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
      <div>
        <h1 id={titleId} className="mb-1 text-2xl font-bold text-gray-900 dark:text-gray-100">
          Custo da geração
        </h1>
        <p>Gerações do mês e o custo em dólares (mês e datas em UTC).</p>
      </div>
      <div className="flex items-center gap-2">
        <label htmlFor="generation-cost-month">Mês:</label>
        <Select<MonthOption>
          inputId="generation-cost-month"
          instanceId="generation-cost-month"
          className="w-[200px]"
          size="sm"
          value={options.filter((option) => option.value === selectedMonth)}
          options={options}
          isSearchable={false}
          onChange={(option) => {
            if (option?.value) onChange(option.value);
          }}
        />
      </div>
    </div>
  );
}
