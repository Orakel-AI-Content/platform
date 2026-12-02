import {
  RunSourceSchema,
  type ProduceArticleRequest,
  type ProductionProgress,
  type ProductionStopReason,
} from '@orakel/generator-contract';

import {
  getProductionProgress,
  produceArticle,
  type GeneratorFailure,
} from '../domain/generator/client.ts';
import { getEnv, type Env } from '../env.ts';
import { runProcess } from './run-process.ts';

export type GeneratorArticleEnv = Pick<Env, 'GENERATOR_SERVICE_URL' | 'GENERATOR_SERVICE_TOKEN'>;

/** As duas chamadas e a espera, injetáveis para o teste; o padrão é o cliente do motor. */
export type GeneratorArticleDeps = {
  produceArticle: typeof produceArticle;
  getProductionProgress: typeof getProductionProgress;
  sleep: (ms: number) => Promise<void>;
};

const defaultDeps: GeneratorArticleDeps = {
  produceArticle,
  getProductionProgress,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

export const USAGE = 'uso: node src/bin/generator-article.ts <siteId>';

/** Pipeline de exemplo do motor (apps/generator/src/pipelines/example.ts). */
export const EXAMPLE_PIPELINE_ID = 'example';

/** Intervalo entre consultas de andamento e quantas, no máximo, antes de desistir (10 min). */
export const POLL_INTERVAL_MS = 2000;
export const MAX_POLLS = 300;

/**
 * Pauta e perfil fixos: o comando prova a produção em etapas de ponta a ponta, não a qualidade do
 * texto. O perfil traz as duas seções que a receita de exemplo exige; o Backoffice ainda não
 * guarda perfil por site.
 */
export function exampleRequest(siteId: string): ProduceArticleRequest {
  return {
    siteId,
    pipelineId: EXAMPLE_PIPELINE_ID,
    brief: 'Artigo de exemplo da produção em etapas',
    profile: {
      theme_audience: 'Site de exemplo para leitores interessados no tema do site.',
      editorial_style: 'Texto claro e direto, em português do Brasil.',
    },
  };
}

const SiteIdSchema = RunSourceSchema.shape.siteId;

/** Lê o site dos argumentos; `null` quando eles não formam um pedido válido. */
export function parseSiteId(args: readonly string[]): string | null {
  if (args.length !== 1) return null;
  const siteId = SiteIdSchema.safeParse(args[0]);
  return siteId.success ? siteId.data : null;
}

const STOP_REASONS: Record<ProductionStopReason, string> = {
  attempts_exhausted: 'tentativas da etapa esgotadas',
  cost_ceiling: 'teto de custo atingido',
  stalled: 'sem progresso no prazo',
};

const list = (stages: readonly string[]) => (stages.length === 0 ? 'nenhuma' : stages.join(', '));

/** Uma linha do andamento: status, etapa atual e concluídas; na parada, o motivo e a etapa. */
export function formatProgress(progress: ProductionProgress): string {
  const done = `concluídas: ${list(progress.completedStages)}`;
  switch (progress.status) {
    case 'queued':
      return `andamento: na fila, esperando vaga; ${done}`;
    case 'running':
      return `andamento: em produção; etapa atual: ${progress.currentStage}; ${done}`;
    case 'completed': {
      const content =
        progress.contentId === null
          ? 'sem conteúdo entregue'
          : `conteúdo ${String(progress.contentId)} entregue "em revisão"`;
      return `andamento: concluída; ${done}; ${content}`;
    }
    case 'stopped':
      return `andamento: parada na etapa ${progress.stoppedAtStage}: ${STOP_REASONS[progress.stopReason]} (${progress.stopReason}); ${done}`;
  }
}

export type GeneratorArticleOutcome = { ok: true } | { ok: false; message: string };

/** Motor fora do ar é aviso próprio; as outras falhas repassam a mensagem tipada do cliente. */
function failureMessage(error: GeneratorFailure): string {
  return error.kind === 'unreachable' ? `o motor não respondeu (${error.message})` : error.message;
}

/**
 * Pede ao motor a produção do artigo de exemplo no site dos argumentos e acompanha o andamento até
 * o fim, entregando cada linha a `print` (o id e cada mudança). Concluída é sucesso; parada, falha
 * do cliente ou prazo esgotado devolvem só a mensagem, sem o token.
 */
export async function runGeneratorArticle(
  args: readonly string[],
  env: GeneratorArticleEnv,
  print: (line: string) => void,
  deps: GeneratorArticleDeps = defaultDeps,
): Promise<GeneratorArticleOutcome> {
  const siteId = parseSiteId(args);
  if (siteId === null) return { ok: false, message: `pedido inválido\n${USAGE}` };

  const { GENERATOR_SERVICE_URL: baseUrl, GENERATOR_SERVICE_TOKEN: token } = env;
  if (baseUrl === undefined || token === undefined) {
    const missing = [
      baseUrl === undefined ? 'GENERATOR_SERVICE_URL' : undefined,
      token === undefined ? 'GENERATOR_SERVICE_TOKEN' : undefined,
    ].filter((name) => name !== undefined);
    return { ok: false, message: `defina ${missing.join(' e ')} para chamar o motor` };
  }

  const options = { baseUrl, token };
  const produced = await deps.produceArticle(options, exampleRequest(siteId));
  if (!produced.ok) return { ok: false, message: failureMessage(produced.error) };
  const { productionId } = produced.value;
  print(`produção ${productionId} pedida (pipeline ${EXAMPLE_PIPELINE_ID}, site ${siteId})`);

  let last: string | undefined;
  for (let poll = 0; poll < MAX_POLLS; poll += 1) {
    if (poll > 0) await deps.sleep(POLL_INTERVAL_MS);
    const result = await deps.getProductionProgress(options, productionId);
    if (!result.ok) return { ok: false, message: failureMessage(result.error) };
    const line = formatProgress(result.value);
    if (line !== last) print(line);
    last = line;
    if (result.value.status === 'completed') return { ok: true };
    if (result.value.status === 'stopped') {
      return { ok: false, message: `a produção ${productionId} parou sem entregar o artigo` };
    }
  }
  const minutes = String((MAX_POLLS * POLL_INTERVAL_MS) / 60_000);
  return {
    ok: false,
    message: `a produção ${productionId} não terminou em ${minutes} min; ela segue no motor`,
  };
}

// Comando de diagnóstico (workspace#186), rodado no container do Backoffice: pede ao motor a
// produção do artigo de exemplo num site, imprime o id e acompanha as etapas até o fim; o artigo
// pronto chega ao Backoffice "em revisão". Sai com 1, sem imprimir o token, se o site é inválido,
// o motor não respondeu, recusou a credencial, respondeu fora do contrato, a produção parou ou não
// terminou no prazo.
//
//   node src/bin/generator-article.ts <siteId>
if (import.meta.main) {
  await runProcess('backoffice-generator-article', async () => {
    const outcome = await runGeneratorArticle(process.argv.slice(2), getEnv(), (line) => {
      console.log(line);
    });
    if (!outcome.ok) throw new Error(`produção do artigo falhou: ${outcome.message}`);
  });
  // Mesmo motivo do generator-test.ts: o socket que ainda conectava seguraria o processo.
  process.exit();
}
