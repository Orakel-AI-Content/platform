import { PipelineIdSchema, StageIdSchema } from '@orakel/generator-contract';
import { describe, expect, it } from 'vitest';
import { EXAMPLE_PIPELINE_ID, examplePipeline } from './example.ts';
import { PIPELINES, getPipeline } from './registry.ts';

describe('getPipeline', () => {
  it('devolve o pipeline pelo id', () => {
    expect(getPipeline(EXAMPLE_PIPELINE_ID)).toEqual({ ok: true, pipeline: examplePipeline });
  });

  it('sinaliza id desconhecido sem lançar', () => {
    expect(getPipeline('nao-existe')).toEqual({ ok: false, pipelineId: 'nao-existe' });
  });
});

describe('PIPELINES', () => {
  it('não tem ids repetidos', () => {
    const ids = PIPELINES.map((pipeline) => pipeline.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it.each(PIPELINES.map((pipeline) => [pipeline.id, pipeline] as const))(
    '%s: ids válidos pelo contrato, ao menos uma etapa e etapas sem repetição',
    (_id, pipeline) => {
      expect(PipelineIdSchema.safeParse(pipeline.id).success).toBe(true);
      expect(pipeline.stages.length).toBeGreaterThan(0);
      const stages = pipeline.stages.map((stage) => stage.id);
      expect(new Set(stages).size).toBe(stages.length);
      for (const stage of stages) expect(StageIdSchema.safeParse(stage).success).toBe(true);
    },
  );
});
