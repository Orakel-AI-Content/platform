import { readFile } from 'node:fs/promises';
import { ContentSchema } from '@orakel/content-model/v1';
import { ProduceArticleRequestSchema } from '@orakel/generator-contract';
import { describe, expect, it, vi } from 'vitest';
import { exampleRecipe } from '../recipes/example.ts';
import { buildRecipePrompt } from '../recipes/prompt.ts';
import { createPublishedReader } from '../backoffice/published.ts';
import { exampleArticle, examplePipeline } from './example.ts';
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
    productionId: 7,
    request,
    previous: {},
    bodyImagesMax: 2,
    callRecipe: vi.fn(() => Promise.reject(new Error('chamada paga inesperada'))),
    callRecipeWithWeb: vi.fn(() => Promise.reject(new Error('leitura externa inesperada'))),
    generateImage: vi.fn(() => Promise.reject(new Error('imagem inesperada'))),
    readPublished: vi.fn(() => Promise.reject(new Error('leitura do publicado inesperada'))),
    deliver: vi.fn(() => Promise.reject(new Error('entrega inesperada'))),
    deliverVersion: vi.fn(() => Promise.reject(new Error('entrega de versão inesperada'))),
    storeImage: vi.fn(() => Promise.reject(new Error('guarda de imagem inesperada'))),
    ...overrides,
  };
}

describe('pipeline de exemplo', () => {
  it('roda brief, published, intro, assemble e deliver, nessa ordem', () => {
    expect(examplePipeline.stages.map((s) => s.id)).toEqual([
      'brief',
      'published',
      'intro',
      'assemble',
      'deliver',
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

  const assembled: StageResult = { brief: 'Como podar roseiras.', intro: 'Apresentação.' };

  it('deliver entrega o artigo de exemplo e devolve o id do conteúdo, sem chamada paga', async () => {
    const deliver = vi.fn(() => Promise.resolve({ id: 42 }));
    const ctx = context({ previous: { assemble: assembled }, deliver });

    expect(await stage('deliver').run(ctx)).toEqual({ contentId: 42 });
    expect(deliver).toHaveBeenCalledOnce();
    const [article] = deliver.mock.calls[0] as unknown as [Record<string, unknown>];
    expect(article).toMatchObject({ kind: 'article', slug: 'exemplo-producao-7', authorIds: [] });
    expect(ctx.callRecipe).not.toHaveBeenCalled();
  });

  it('deliver entrega o artigo com o autor do pedido', async () => {
    const deliver = vi.fn(() => Promise.resolve({ id: 42 }));
    const ctx = context({
      request: { ...request, authorId: 7 },
      previous: { assemble: assembled },
      deliver,
    });

    await stage('deliver').run(ctx);
    const [article] = deliver.mock.calls[0] as unknown as [Record<string, unknown>];
    expect(article).toMatchObject({ authorIds: [7] });
  });

  it('o artigo de exemplo passa no ContentSchema (com o id que o Backoffice aloca)', () => {
    const article = exampleArticle(7, assembled, new Date('2026-12-01T12:00:00Z'));
    const parsed = ContentSchema.safeParse({ ...article, id: 1 });
    expect(parsed.error?.issues).toBeUndefined();
    expect(article).toMatchObject({
      title: 'Como podar roseiras.',
      authorIds: [],
      taxonomyIds: [],
      publishedAt: '2026-12-01T12:00:00.000Z',
    });
  });

  it('o artigo de exemplo com autor passa no ContentSchema', () => {
    const article = exampleArticle(7, assembled, new Date('2026-12-01T12:00:00Z'), 3);
    expect(article.authorIds).toEqual([3]);
    expect(ContentSchema.safeParse({ ...article, id: 1 }).error?.issues).toBeUndefined();
  });

  it('o título do artigo de exemplo é cortado quando a pauta é longa', () => {
    const article = exampleArticle(7, { ...assembled, brief: 'a'.repeat(500) }, new Date());
    expect((article.title as string).length).toBeLessThanOrEqual(120);
    expect(ContentSchema.safeParse({ ...article, id: 1 }).success).toBe(true);
  });

  it('deliver falha a etapa quando a entrega falha', async () => {
    const deliver = vi.fn(() => Promise.reject(new StageError('Entrega recusada (422)')));
    const ctx = context({ previous: { assemble: assembled }, deliver });
    await expect(stage('deliver').run(ctx)).rejects.toThrow(StageError);
  });

  it('deliver falha sem o resultado de assemble, sem entregar', async () => {
    const ctx = context();
    await expect(stage('deliver').run(ctx)).rejects.toThrow(StageError);
    expect(ctx.deliver).not.toHaveBeenCalled();
  });
});
