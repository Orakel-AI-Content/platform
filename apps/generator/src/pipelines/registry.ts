// Registro dos pipelines por id, no molde de recipes/registry.ts. Pipeline novo: crie o módulo
// ao lado e acrescente-o a PIPELINES. Id desconhecido volta como resultado, não como exceção.
import { articlePipeline } from './article.ts';
import { correctionPipeline } from './correction.ts';
import { examplePipeline } from './example.ts';
import type { Pipeline } from './pipeline.ts';

export const PIPELINES: readonly Pipeline[] = [
  examplePipeline,
  articlePipeline,
  correctionPipeline,
];

const byId = new Map<string, Pipeline>(PIPELINES.map((pipeline) => [pipeline.id, pipeline]));

export type GetPipelineResult =
  { ok: true; pipeline: Pipeline } | { ok: false; pipelineId: string };

export function getPipeline(pipelineId: string): GetPipelineResult {
  const pipeline = byId.get(pipelineId);
  return pipeline === undefined ? { ok: false, pipelineId } : { ok: true, pipeline };
}
