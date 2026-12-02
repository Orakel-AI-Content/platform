import { readFile } from 'node:fs/promises';
import { ProduceArticleRequestSchema } from '@orakel/generator-contract';
import { describe, expect, it, vi } from 'vitest';
import { exampleRecipe } from '../recipes/example.ts';
import { buildRecipePrompt } from '../recipes/prompt.ts';
import { createPublishedReader } from '../backoffice/published.ts';
import { examplePipeline } from './example.ts';
import { StageError, type StageContext, type StageResult } from './pipeline.ts';

const request = ProduceArticleRequestSchema.parse({
  siteId: 'jardim',
  pipelineId: 'example',
  brief: 'Como podar roseiras no inverno.',
  attachments: ['Ficha da roseira.'],
  profile: { theme_audience: 'Quem cuida de jardim', editorial_style: 'Didático' },
  extraInstructions: 'Tom leve.',
});

function stage(id: string) {
  const found = examplePipeline.stages.find((candidate) => candidate.id === id);
  if (found === undefined) throw new Error(`etapa ${id} ausente`);
  return found;
}

function context(overrides: Partial<StageContext> = {}): StageContext {
  return {
    request,
    previous: {},
    callRecipe: vi.fn(() => Promise.reject(new Error('chamada paga inesperada'))),
    readPublished: vi.fn(() => Promise.reject(new Error('leitura do publicado inesperada'))),
    ...overrides,
  };
}

describe('pipeline de exemplo', () => {
  it('roda brief, published, intro e assemble, nessa ordem', () => {
    expect(examplePipeline.stages.map((s) => s.id)).toEqual([
      'brief',
      'published',
      'intro',
      'assemble',
    ]);
  });

  it('published grava as contagens do snapshot publicado, sem o conteúdo nem chamada paga', async () => {
    const body = await readFile(
      new URL(import.meta.resolve('@orakel/content-model/fixtures/v1/exemplo-a.ndjson')),
      'utf8',
    );
    const readPublished = createPublishedReader({
      baseUrl: 'http://backoffice-web:3000',
      token: 'token-do-motor-para-o-backoffice-0001',
      fetch: () => Promise.resolve(new Response(body)),
    });
    const ctx = context({ readPublished: () => readPublished('exemplo-a') });
    const snapshot = await readPublished('exemplo-a');

    expect(await stage('published').run(ctx)).toEqual({
      site: 'exemplo-a',
      counts: snapshot.end.counts,
    });
    expect(ctx.callRecipe).not.toHaveBeenCalled();
  });

  it('published falha a etapa quando a leitura falha', async () => {
    const readPublished = vi.fn(() => Promise.reject(new StageError('Leitura falhou: network')));
    await expect(stage('published').run(context({ readPublished }))).rejects.toThrow(StageError);
  });

  it('brief lê a pauta do pedido, sem chamada paga', async () => {
    const ctx = context();
    expect(await stage('brief').run(ctx)).toEqual({ brief: request.brief, attachments: 1 });
    expect(ctx.callRecipe).not.toHaveBeenCalled();
  });

  it('intro chama a receita de exemplo com o perfil e as instruções extras do pedido', async () => {
    const callRecipe = vi.fn(() => Promise.resolve({ text: 'Apresentação.' }));
    const result = await stage('intro').run(context({ callRecipe } as Partial<StageContext>));
    expect(result).toEqual({ text: 'Apresentação.' });
    expect(callRecipe).toHaveBeenCalledWith(
      exampleRecipe,
      buildRecipePrompt(exampleRecipe, request.profile, request.extraInstructions),
    );
  });

  it('intro recusa perfil sem as seções da receita, sem chamada paga', async () => {
    const ctx = context({ request: { ...request, profile: { theme_audience: 'Jardim' } } });
    await expect(stage('intro').run(ctx)).rejects.toThrow(StageError);
    expect(ctx.callRecipe).not.toHaveBeenCalled();
  });

  it('assemble junta os resultados das etapas anteriores', async () => {
    const previous: Record<string, StageResult> = {
      brief: { brief: 'Pauta.', attachments: 0 },
      intro: { text: 'Apresentação.' },
    };
    expect(await stage('assemble').run(context({ previous }))).toEqual({
      brief: 'Pauta.',
      intro: 'Apresentação.',
    });
  });

  it('assemble falha sem o resultado de uma etapa anterior', async () => {
    await expect(stage('assemble').run(context())).rejects.toThrow(StageError);
  });
});
