import { ProductionProgressSchema } from '@orakel/generator-contract';
import { describe, expect, it } from 'vitest';
import type { productions } from '../db/schema.ts';
import { matchProductionRoute, produceArticle, toProgress } from './productions.ts';
import type { Db } from '../db/client.ts';

describe('matchProductionRoute', () => {
  it('reconhece o pedido e a consulta, cada um no seu método', () => {
    expect(matchProductionRoute('POST', '/v1/productions')).toEqual({ kind: 'produce' });
    expect(matchProductionRoute('GET', '/v1/productions/12')).toEqual({
      kind: 'progress',
      id: '12',
    });
    expect(matchProductionRoute('GET', '/v1/productions/a%20b')).toEqual({
      kind: 'progress',
      id: 'a b',
    });
  });

  it('não reconhece outro método, caminho mais longo ou id vazio', () => {
    expect(matchProductionRoute('GET', '/v1/productions')).toBeNull();
    expect(matchProductionRoute('POST', '/v1/productions/12')).toBeNull();
    expect(matchProductionRoute('GET', '/v1/productions/')).toBeNull();
    expect(matchProductionRoute('GET', '/v1/productions/12/steps')).toBeNull();
    expect(matchProductionRoute('GET', '/v1/runs/12')).toBeNull();
  });

  it('codificação inválida no id é bad_request', () => {
    expect(matchProductionRoute('GET', '/v1/productions/%E0%A4%A')).toBe('bad_request');
  });
});

describe('produceArticle', () => {
  // Um Db que falha a qualquer uso: prova que o pedido recusado não chega ao banco.
  const untouchable = new Proxy({} as Db, {
    get() {
      throw new Error('o banco não devia ser usado');
    },
  });
  const valid = {
    siteId: 'jardim',
    pipelineId: 'example',
    brief: 'Como podar roseiras.',
    profile: { theme_audience: 'Quem cuida de jardim' },
  };

  it('pedido fora do contrato é bad_request, antes do banco', async () => {
    expect(
      await produceArticle(untouchable, { ...valid, brief: '' }, { maxRunning: 2, maxAttempts: 3 }),
    ).toMatchObject({
      ok: false,
      code: 'bad_request',
    });
    expect(
      await produceArticle(untouchable, null, { maxRunning: 2, maxAttempts: 3 }),
    ).toMatchObject({
      ok: false,
      code: 'bad_request',
    });
  });

  it('pipeline desconhecido é bad_request, antes do banco', async () => {
    expect(
      await produceArticle(
        untouchable,
        { ...valid, pipelineId: 'nao-existe' },
        { maxRunning: 2, maxAttempts: 3 },
      ),
    ).toEqual({
      ok: false,
      code: 'bad_request',
      message: 'Pipeline desconhecido: nao-existe',
    });
  });

  it('perfil sem as seções do pipeline é missing_profile_sections com a lista, antes do banco', async () => {
    expect(
      await produceArticle(
        untouchable,
        { ...valid, pipelineId: 'article' },
        { maxRunning: 2, maxAttempts: 3 },
      ),
    ).toEqual({
      ok: false,
      code: 'missing_profile_sections',
      message: 'O perfil não tem as seções exigidas pelo pipeline',
      missingSections: ['editorial_style', 'visual_style'],
    });
  });
});

describe('toProgress', () => {
  const stages = ['brief', 'intro', 'assemble'];
  const row = {
    id: 7,
    siteId: 'jardim',
    pipeline: 'example',
    request: {},
    state: 'running',
    stopReason: null,
    contentId: null,
    createdAt: new Date('2026-12-01T10:00:00Z'),
    progressedAt: new Date('2026-12-01T10:00:00Z'),
    finishedAt: null,
  } satisfies typeof productions.$inferSelect;
  const at = (minute: number) => new Date(`2026-12-01T10:0${String(minute)}:00Z`);

  it('em curso, sem etapa aberta ainda: a atual é a primeira do pipeline', () => {
    expect(toProgress(row, [], stages)).toEqual({
      status: 'running',
      productionId: '7',
      siteId: 'jardim',
      pipelineId: 'example',
      stages,
      completedStages: [],
      contentId: null,
      currentStage: 'brief',
    });
  });

  it('em curso: concluídas na ordem de término e a atual é a primeira pendente', () => {
    const progress = toProgress(
      row,
      [
        { step: 'intro', finishedAt: at(2) },
        { step: 'brief', finishedAt: at(1) },
        { step: 'assemble', finishedAt: null },
      ],
      stages,
    );
    expect(progress).toMatchObject({
      status: 'running',
      stages,
      completedStages: ['brief', 'intro'],
      currentStage: 'assemble',
    });
  });

  it('concluída: sem etapa atual, com o conteúdo entregue', () => {
    const progress = toProgress(
      { ...row, state: 'completed', contentId: 42, finishedAt: at(3) },
      stages.map((step, index) => ({ step, finishedAt: at(index + 1) })),
      stages,
    );
    expect(ProductionProgressSchema.parse(progress)).toEqual(progress);
    expect(progress).toMatchObject({
      status: 'completed',
      stages,
      completedStages: stages,
      currentStage: null,
      contentId: 42,
    });
  });

  it('parada: o motivo e a etapa em que parou', () => {
    const progress = toProgress(
      { ...row, state: 'stopped', stopReason: 'attempts_exhausted', finishedAt: at(3) },
      [
        { step: 'brief', finishedAt: at(1) },
        { step: 'intro', finishedAt: null },
      ],
      stages,
    );
    expect(progress).toEqual({
      status: 'stopped',
      productionId: '7',
      siteId: 'jardim',
      pipelineId: 'example',
      stages,
      completedStages: ['brief'],
      contentId: null,
      currentStage: null,
      stopReason: 'attempts_exhausted',
      stoppedAtStage: 'intro',
    });
  });

  it('na espera por vaga: sem etapa atual', () => {
    expect(toProgress({ ...row, state: 'queued' }, [], stages)).toMatchObject({
      status: 'queued',
      stages,
      currentStage: null,
      completedStages: [],
    });
  });

  it('em curso sem etapa pendente lança: o contrato não representa esse estado', () => {
    expect(() =>
      toProgress(
        row,
        stages.map((step, index) => ({ step, finishedAt: at(index + 1) })),
        stages,
      ),
    ).toThrow(/sem etapa pendente/);
  });
});
