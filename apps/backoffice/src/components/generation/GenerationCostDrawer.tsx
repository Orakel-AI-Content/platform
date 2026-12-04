'use client';

import type { ArticleProductionCost, Run, SiteGeneration } from '@orakel/generator-contract';
import { useEffect, useState } from 'react';

import { StageCostList } from '@/components/review/ReviewCost';
import { UNKNOWN_COST, formatCostTotals, formatUsd } from '@/components/shared/cost.ts';
import { InfoField, InfoList } from '@/components/shared/InfoList';
import { formatDateTime } from '@/components/shared/siteLabels.ts';
import { StateTag } from '@/components/sites/SiteStatus';
import Alert from '@/components/ui/Alert';
import { Drawer } from '@/components/ui/Drawer';
import Spinner from '@/components/ui/Spinner';
import type { GenerationDetail, GenerationRef } from '@/domain/generation/generation-detail.ts';

import type { GenerationCostRow } from './GenerationCostTable.tsx';
import { generationState } from './generationCost.ts';

// Detalhe de uma geração da tela "Custo da geração" (#1127, workspace#167 e #166): o `Drawer`
// do Ecme à direita, no molde do `SiteExecutionDrawer`. Ao abrir, pede ao Backoffice só a linha
// aberta (`load`, a Server Action com o site). Geração assistida: receita e versão, modelo,
// tokens, custo, duração, desfecho e a instrução extra que valia. Artigo: estado, a instrução
// extra do pedido, o total e as etapas com o custo de cada uma. O artigo ainda sem conteúdo
// entregue não tem consulta por etapa no motor: o painel mostra o que a linha traz e avisa, sem
// chamar o motor. Perfil, prompt e saída nunca aparecem. Datas em UTC, como a tabela. O foco
// volta ao botão que abriu pelo `react-modal`.

/** Leitura do detalhe (`generationDetailAction` com o site); `null` sem sessão ou permissão. */
export type LoadGenerationDetail = (ref: GenerationRef) => Promise<GenerationDetail | null>;

type Shown = { state: 'loading' } | GenerationDetail;

const UNAVAILABLE =
  'Detalhe indisponível: o motor de geração não respondeu ou não está configurado neste ambiente. Tente de novo em alguns minutos.';
const NOT_FOUND = 'Esta geração não foi encontrada neste site.';
const NOT_DELIVERED =
  'O detalhe por etapa só fica disponível depois que o artigo é entregue para revisão.';
const NO_EXTRA = 'Nenhuma instrução extra valia nesta geração.';

const integer = new Intl.NumberFormat('pt-BR');
const seconds = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 });

/** `4200` → "4,2 s". */
export function formatDuration(ms: number): string {
  return `${seconds.format(ms / 1000)} s`;
}

/** Linha → o que o motor consulta; nulo no artigo sem conteúdo entregue. */
export function generationRef(line: SiteGeneration): GenerationRef | null {
  if (line.kind === 'recipe_run') return { kind: 'recipe_run', runId: line.runId };
  if (line.contentId === null) return null;
  return {
    kind: 'article_production',
    productionId: line.productionId,
    contentId: line.contentId,
  };
}

function ExtraInstructions({ text }: { text: string | undefined }) {
  return (
    <InfoField label="Instrução extra">
      {text === undefined ? (
        <span className="font-normal">{NO_EXTRA}</span>
      ) : (
        <p className="font-normal whitespace-pre-wrap">{text}</p>
      )}
    </InfoField>
  );
}

function State({ line }: { line: SiteGeneration }) {
  const state = generationState(line);
  return (
    <InfoField label="Estado">
      <StateTag color={state.color}>{state.label}</StateTag>
      {state.reason !== undefined && <span className="block font-normal">{state.reason}</span>}
    </InfoField>
  );
}

function RunDetail({ run }: { run: Run }) {
  const { inputTokens, outputTokens } = run.usage;
  return (
    <InfoList>
      <InfoField label="Receita">
        {run.recipe.id} · versão {run.recipe.version}
      </InfoField>
      <InfoField label="Modelo">{run.model}</InfoField>
      <InfoField label="Tokens" className="tabular-nums">
        {integer.format(inputTokens)} de entrada · {integer.format(outputTokens)} de saída
      </InfoField>
      <InfoField label="Custo" className="tabular-nums">
        {run.costUsd === null ? UNKNOWN_COST : formatUsd(run.costUsd)}
      </InfoField>
      <InfoField label="Duração" className="tabular-nums">
        {formatDuration(run.durationMs)}
      </InfoField>
      <InfoField label="Desfecho">
        {run.outcome.status === 'succeeded' ? (
          <StateTag color="bg-success">Concluída</StateTag>
        ) : (
          <>
            <StateTag color="bg-error">Falhou</StateTag>
            <span className="block font-normal">{run.outcome.reason}</span>
          </>
        )}
      </InfoField>
      <ExtraInstructions text={run.inputs.extraInstructions} />
    </InfoList>
  );
}

function ArticleDetail({
  line,
  production,
}: {
  line: SiteGeneration;
  production: ArticleProductionCost;
}) {
  return (
    <div className="space-y-4">
      <InfoList>
        <State line={line} />
        <InfoField label="Pedida em">
          {formatDateTime(new Date(production.requestedAt), 'UTC')}
        </InfoField>
        <ExtraInstructions text={production.extraInstructions} />
        <InfoField label="Total" className="tabular-nums">
          {formatCostTotals(production)}
        </InfoField>
      </InfoList>
      <StageCostList stages={production.stages} label="Etapas" />
    </div>
  );
}

/** Artigo sem conteúdo entregue: só o que a linha traz, e o aviso de que não há etapas. */
function UndeliveredArticle({
  line,
}: {
  line: Extract<SiteGeneration, { kind: 'article_production' }>;
}) {
  return (
    <div className="space-y-4">
      <InfoList>
        <State line={line} />
        <InfoField label="Custo já gasto" className="tabular-nums">
          {formatCostTotals(line)}
        </InfoField>
      </InfoList>
      <p className="text-sm">{NOT_DELIVERED}</p>
    </div>
  );
}

function Body({ line, shown }: { line: SiteGeneration; shown: Shown }) {
  if (line.kind === 'article_production' && line.contentId === null) {
    return <UndeliveredArticle line={line} />;
  }
  if (shown.state === 'loading') {
    return (
      <div role="status" className="flex items-center gap-2 text-sm">
        <Spinner size={20} />
        Carregando o detalhe…
      </div>
    );
  }
  switch (shown.state) {
    case 'run':
      return <RunDetail run={shown.run} />;
    case 'article':
      return <ArticleDetail line={line} production={shown.production} />;
    case 'not_found':
      return <p className="text-sm">{NOT_FOUND}</p>;
    case 'unavailable':
      return (
        <Alert type="warning" showIcon duration={0}>
          <p className="text-sm">{UNAVAILABLE}</p>
        </Alert>
      );
  }
}

export function GenerationCostDrawer({
  row,
  load,
  onClose,
}: {
  row: GenerationCostRow | null;
  load: LoadGenerationDetail;
  onClose: () => void;
}) {
  // O detalhe guarda a linha a que pertence: ao abrir outra, mostra "carregando" até a resposta
  // dela, nunca o detalhe da anterior.
  const [loaded, setLoaded] = useState<{ line: SiteGeneration; detail: GenerationDetail } | null>(
    null,
  );
  const line = row?.generation ?? null;
  const shown: Shown =
    loaded !== null && loaded.line === line ? loaded.detail : { state: 'loading' };

  useEffect(() => {
    const ref = line === null ? null : generationRef(line);
    if (line === null || ref === null) return;
    let current = true;
    const show = (detail: GenerationDetail) => {
      if (current) setLoaded({ line, detail });
    };
    load(ref).then(
      (detail) => show(detail ?? { state: 'unavailable' }),
      () => show({ state: 'unavailable' }),
    );
    return () => {
      current = false;
    };
  }, [line, load]);

  return (
    <Drawer
      isOpen={row !== null}
      title={
        row ? `${row.kind} · ${formatDateTime(new Date(row.generation.startedAt), 'UTC')}` : ''
      }
      onClose={onClose}
      width={480}
    >
      {line && <Body line={line} shown={shown} />}
    </Drawer>
  );
}
