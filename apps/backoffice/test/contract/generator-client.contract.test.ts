import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  ArticleCostSchema,
  ContentResearchSchema,
  ContentRunsSchema,
  ErrorResponseSchema,
  ProduceArticleRequestSchema,
  ProduceArticleResponseSchema,
  MissingSectionsErrorSchema,
  ProductionProgressSchema,
  RegenerateImageRequestSchema,
  RegenerateImageResponseSchema,
  RunSchema,
  SiteCostSchema,
  SiteGenerationsSchema,
  TestCallRequestSchema,
  TestCallResponseSchema,
  type ArticleCost,
  type ContentResearch,
  type ContentRuns,
  type ErrorResponse,
  type ProduceArticleRequest,
  type ProductionProgress,
  type RegenerateImageRequest,
  type Run,
  type SiteCost,
  type SiteGenerations,
  type TestCallResponse,
} from '@orakel/generator-contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  ARTICLE_COST_SEGMENT,
  CONTENT_RESEARCH_SEGMENT,
  PRODUCTIONS_PATH,
  REGENERATE_IMAGE_PATH,
  SITES_PATH,
  SITE_GENERATIONS_SEGMENT,
  TEST_CALL_PATH,
  getArticleCost,
  getContentResearch,
  getContentRuns,
  getProductionProgress,
  getRun,
  getSiteCost,
  getSiteGenerations,
  produceArticle,
  regenerateImage,
  testCall,
} from '../../src/domain/generator/client.ts';

// Cliente do motor contra um servidor HTTP de verdade que responde pelo
// @orakel/generator-contract: o servidor valida o pedido e a própria resposta com os mesmos
// schemas que o motor usa, então um desvio de qualquer um dos lados quebra este teste. Sem banco.

const TOKEN = 'b'.repeat(32);

/** Como o motor deve se comportar em cada rodada. */
type Mode = 'ok' | 'slow' | 'off-contract';
let mode: Mode = 'ok';

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

function sendError(res: ServerResponse, status: number, error: ErrorResponse['error']): void {
  send(res, status, ErrorResponseSchema.parse({ error }));
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  let raw = '';
  for await (const chunk of req) raw += String(chunk);
  return JSON.parse(raw) as unknown;
}

const run: Run = {
  id: '42',
  source: { siteId: 'jardim', contentId: 7 },
  recipe: { id: 'example', version: 1 },
  inputs: { mode: 'generate', profile: { theme_audience: 'Jardinagem.' } },
  model: 'fixture',
  usage: { inputTokens: 10, outputTokens: 4 },
  costUsd: null,
  durationMs: 1200,
  startedAt: '2026-11-30T12:00:00.000Z',
  outcome: { status: 'succeeded' },
};

const stopped: ProductionProgress = {
  status: 'stopped',
  productionId: '9',
  siteId: 'jardim',
  pipelineId: 'example',
  stages: ['brief', 'published', 'intro', 'assemble', 'deliver'],
  completedStages: ['brief', 'published'],
  currentStage: null,
  contentId: null,
  stopReason: 'cost_ceiling',
  stoppedAtStage: 'intro',
};

/** Artigo produzido em duas etapas, a segunda com uma execução de custo desconhecido. */
const articleCost: ArticleCost = {
  siteId: 'jardim',
  contentId: 7,
  productions: [
    {
      productionId: '9',
      status: 'completed',
      requestedAt: '2026-11-30T12:00:00.000Z',
      extraInstructions: 'Tom acolhedor.',
      stages: [
        { stageId: 'brief', attempts: 1, knownCostUsd: 0.004, runCount: 1, unknownCostRunCount: 0 },
        { stageId: 'intro', attempts: 2, knownCostUsd: 0.006, runCount: 2, unknownCostRunCount: 1 },
      ],
      knownCostUsd: 0.01,
      runCount: 3,
      unknownCostRunCount: 1,
    },
  ],
  knownCostUsd: 0.01,
  runCount: 3,
  unknownCostRunCount: 1,
};

/** Fontes da pesquisa e sugestões do SEO do conteúdo 7; o 8 não tem produção. */
const contentResearch: ContentResearch = {
  siteId: 'jardim',
  contentId: 7,
  sources: [
    { title: 'Guia de compostagem', url: 'https://exemplo.com/compostagem' },
    { title: 'Hortas em varanda', url: 'https://exemplo.com/varanda' },
  ],
  suggestions: [
    { kind: 'category', name: 'Hortas urbanas' },
    { kind: 'tag', name: 'Compostagem' },
  ],
};

/** Uma produção interrompida pelo teto e uma geração assistida, com os totais por grupo. */
function siteGenerations(from: string, to: string): SiteGenerations {
  return {
    siteId: 'jardim',
    from,
    to,
    generations: [
      {
        kind: 'article_production',
        status: 'stopped',
        stopReason: 'cost_ceiling',
        productionId: '9',
        pipelineId: 'example',
        contentId: null,
        startedAt: '2026-11-30T12:00:00.000Z',
        knownCostUsd: 0.01,
        runCount: 3,
        unknownCostRunCount: 1,
      },
      {
        kind: 'recipe_run',
        runId: '43',
        recipe: { id: 'example', version: 1 },
        outcome: { status: 'succeeded' },
        costUsd: 0.002,
        startedAt: '2026-11-30T13:00:00.000Z',
      },
    ],
    groups: [
      {
        group: { kind: 'article_production' },
        knownCostUsd: 0.01,
        runCount: 3,
        unknownCostRunCount: 1,
      },
      {
        group: { kind: 'recipe', recipeId: 'example' },
        knownCostUsd: 0.002,
        runCount: 1,
        unknownCostRunCount: 0,
      },
    ],
    knownCostUsd: 0.012,
    runCount: 4,
    unknownCostRunCount: 1,
  };
}

/** As consultas do motor (routes/runs.ts e routes/productions.ts), validadas pelo contrato. */
function handleQuery(url: URL, res: ServerResponse): boolean {
  const { pathname, searchParams } = url;
  if (pathname === '/v1/runs/42') {
    send(res, 200, RunSchema.parse(run));
  } else if (pathname.startsWith('/v1/runs/')) {
    sendError(res, 404, { code: 'not_found', message: 'Execução inexistente' });
  } else if (pathname === '/v1/sites/jardim/contents/7/runs') {
    const body: ContentRuns = {
      siteId: 'jardim',
      contentId: 7,
      runs: [run, { ...run, id: '43', costUsd: 0.002 }],
      knownCostUsd: 0.002,
      runCount: 2,
      unknownCostRunCount: 1,
    };
    send(res, 200, ContentRunsSchema.parse(body));
  } else if (pathname === '/v1/sites/jardim/cost') {
    const body: SiteCost = {
      siteId: 'jardim',
      from: searchParams.get('from') ?? '',
      to: searchParams.get('to') ?? '',
      knownCostUsd: 0.0123,
      runCount: 3,
      unknownCostRunCount: 1,
    };
    send(res, 200, SiteCostSchema.parse(body));
  } else if (pathname === `${SITES_PATH}/jardim/contents/7/${ARTICLE_COST_SEGMENT}`) {
    send(res, 200, ArticleCostSchema.parse(articleCost));
  } else if (pathname === `${SITES_PATH}/jardim/contents/7/${CONTENT_RESEARCH_SEGMENT}`) {
    send(res, 200, ContentResearchSchema.parse(contentResearch));
  } else if (pathname === `${SITES_PATH}/jardim/contents/8/${CONTENT_RESEARCH_SEGMENT}`) {
    const empty = { siteId: 'jardim', contentId: 8, sources: [], suggestions: [] };
    send(res, 200, ContentResearchSchema.parse(empty));
  } else if (pathname === `${SITES_PATH}/jardim/${SITE_GENERATIONS_SEGMENT}`) {
    const body = siteGenerations(searchParams.get('from') ?? '', searchParams.get('to') ?? '');
    send(res, 200, SiteGenerationsSchema.parse(body));
  } else if (pathname === `${PRODUCTIONS_PATH}/9`) {
    send(res, 200, ProductionProgressSchema.parse(stopped));
  } else if (pathname.startsWith(`${PRODUCTIONS_PATH}/`)) {
    sendError(res, 404, { code: 'not_found', message: 'Produção inexistente' });
  } else {
    return false;
  }
  return true;
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method === 'GET') {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      sendError(res, 401, { code: 'unauthorized', message: 'credencial inválida' });
      return;
    }
    if (mode === 'slow') return;
    if (mode === 'off-contract') {
      send(res, 200, { id: '42' });
      return;
    }
    if (handleQuery(new URL(req.url ?? '/', 'http://generator'), res)) return;
  }
  if (req.method === 'POST' && req.url === PRODUCTIONS_PATH) {
    await handleProduce(req, res);
    return;
  }
  if (req.method === 'POST' && req.url === REGENERATE_IMAGE_PATH) {
    await handleRegenerateImage(req, res);
    return;
  }
  if (req.method !== 'POST' || req.url !== TEST_CALL_PATH) {
    sendError(res, 404, { code: 'not_found', message: 'rota desconhecida' });
    return;
  }
  if (req.headers.authorization !== `Bearer ${TOKEN}`) {
    sendError(res, 401, { code: 'unauthorized', message: 'credencial inválida' });
    return;
  }
  const request = TestCallRequestSchema.safeParse(await readBody(req));
  if (!request.success) {
    sendError(res, 400, { code: 'bad_request', message: 'pedido fora do contrato' });
    return;
  }
  if (mode === 'slow') return; // nunca responde: o cliente desiste pelo prazo
  if (mode === 'off-contract') {
    send(res, 200, { text: 'sem modelo nem uso' });
    return;
  }
  const response: TestCallResponse = {
    text: `eco: ${request.data.prompt}`,
    model: 'fixture',
    usage: { inputTokens: 4, outputTokens: 2 },
  };
  send(res, 200, TestCallResponseSchema.parse(response));
}

/** Produzir artigo (routes/productions.ts): valida o pedido e responde só o id da produção. */
async function handleProduce(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.headers.authorization !== `Bearer ${TOKEN}`) {
    sendError(res, 401, { code: 'unauthorized', message: 'credencial inválida' });
    return;
  }
  const request = ProduceArticleRequestSchema.safeParse(await readBody(req));
  if (!request.success) {
    sendError(res, 400, { code: 'bad_request', message: 'Pedido fora do contrato' });
    return;
  }
  if (mode === 'slow') return;
  if (mode === 'off-contract') {
    send(res, 200, { id: '9' });
    return;
  }
  if (request.data.pipelineId !== 'example') {
    sendError(res, 400, { code: 'bad_request', message: 'Pipeline desconhecido' });
    return;
  }
  send(res, 200, ProduceArticleResponseSchema.parse({ productionId: '9' }));
}

/**
 * Outra imagem (routes/regenerate-image.ts): valida o pedido, recusa o perfil sem as seções da
 * receita do plano e responde a chave do envio com o texto alternativo novo.
 */
async function handleRegenerateImage(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.headers.authorization !== `Bearer ${TOKEN}`) {
    sendError(res, 401, { code: 'unauthorized', message: 'credencial inválida' });
    return;
  }
  const request = RegenerateImageRequestSchema.safeParse(await readBody(req));
  if (!request.success) {
    sendError(res, 400, { code: 'bad_request', message: 'Pedido fora do contrato' });
    return;
  }
  if (mode === 'slow') return;
  if (mode === 'off-contract') {
    send(res, 200, { alt: 'sem a chave do envio' });
    return;
  }
  const { profile, source } = request.data;
  const missing = (['theme_audience', 'visual_style'] as const).filter(
    (id) => (profile[id] ?? '') === '',
  );
  if (missing.length > 0) {
    const error = { code: 'missing_profile_sections', message: 'x', missingSections: missing };
    send(res, 422, MissingSectionsErrorSchema.parse({ error }));
    return;
  }
  const response = {
    uploadKey: `uploads/${source.siteId}/3f0e8a52-6f0b-4c53-9a44-2f8f4b0a1c11.png`,
    alt: 'Tesoura de poda cortando um galho',
  };
  send(res, 200, RegenerateImageResponseSchema.parse(response));
}

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  server = createServer((req, res) => void handle(req, res));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('cliente do motor contra servidor no contrato', () => {
  it('chamada de teste devolve o texto, o modelo e o uso', async () => {
    mode = 'ok';
    expect(await testCall({ baseUrl, token: TOKEN }, 'Diga olá.')).toEqual({
      ok: true,
      value: {
        text: 'eco: Diga olá.',
        model: 'fixture',
        usage: { inputTokens: 4, outputTokens: 2 },
      },
    });
  });

  it('credencial errada: o motor a recusa e a falha não traz o valor', async () => {
    mode = 'ok';
    const wrong = 'x'.repeat(32);
    const result = await testCall({ baseUrl, token: wrong }, 'Diga olá.');
    expect(result).toEqual({
      ok: false,
      error: {
        kind: 'unauthorized',
        message: 'o motor recusou a credencial do Backoffice (HTTP 401)',
      },
    });
    expect(JSON.stringify(result)).not.toContain(wrong);
  });

  it('resposta fora do contrato vira falha, não é repassada', async () => {
    mode = 'off-contract';
    expect(await testCall({ baseUrl, token: TOKEN }, 'Diga olá.')).toMatchObject({
      ok: false,
      error: { kind: 'contract' },
    });
  });

  it('motor que não responde: falha dentro do prazo', async () => {
    mode = 'slow';
    const started = Date.now();
    const result = await testCall({ baseUrl, token: TOKEN, timeoutMs: 300 }, 'Diga olá.');
    expect(result).toMatchObject({ ok: false, error: { kind: 'unreachable' } });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('motor inalcançável (porta fechada): falha sem esperar o prazo', async () => {
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const { port } = closed.address() as AddressInfo;
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    const result = await testCall(
      { baseUrl: `http://127.0.0.1:${String(port)}`, token: TOKEN },
      'Diga olá.',
    );
    expect(result).toMatchObject({ ok: false, error: { kind: 'unreachable' } });
  });

  describe('consultas de execuções e de custo', () => {
    it('uma execução: receita, modelo, entradas, custo desconhecido e duração', async () => {
      mode = 'ok';
      expect(await getRun({ baseUrl, token: TOKEN }, '42')).toEqual({ ok: true, value: run });
    });

    it('execução inexistente: falha do motor com not_found', async () => {
      mode = 'ok';
      expect(await getRun({ baseUrl, token: TOKEN }, '99')).toMatchObject({
        ok: false,
        error: { kind: 'generator', message: expect.stringContaining('not_found') as string },
      });
    });

    it('execuções de um conteúdo, com o custo somado', async () => {
      mode = 'ok';
      const result = await getContentRuns({ baseUrl, token: TOKEN }, 'jardim', 7);
      expect(result).toMatchObject({
        ok: true,
        value: { runCount: 2, unknownCostRunCount: 1, knownCostUsd: 0.002 },
      });
    });

    it('total de um site num período', async () => {
      mode = 'ok';
      const period = { from: '2026-11-01', to: '2026-11-30' };
      expect(await getSiteCost({ baseUrl, token: TOKEN }, 'jardim', period)).toEqual({
        ok: true,
        value: {
          siteId: 'jardim',
          ...period,
          knownCostUsd: 0.0123,
          runCount: 3,
          unknownCostRunCount: 1,
        },
      });
    });

    it('credencial errada vira unauthorized, sem o valor', async () => {
      mode = 'ok';
      const wrong = 'x'.repeat(32);
      const result = await getRun({ baseUrl, token: wrong }, '42');
      expect(result).toMatchObject({ ok: false, error: { kind: 'unauthorized' } });
      expect(JSON.stringify(result)).not.toContain(wrong);
    });

    it('resposta fora do contrato vira contract', async () => {
      mode = 'off-contract';
      expect(await getRun({ baseUrl, token: TOKEN }, '42')).toMatchObject({
        ok: false,
        error: { kind: 'contract' },
      });
    });

    it('motor que não responde vira unreachable dentro do prazo', async () => {
      mode = 'slow';
      const period = { from: '2026-11-01', to: '2026-11-30' };
      const options = { baseUrl, token: TOKEN, timeoutMs: 300 };
      expect(await getSiteCost(options, 'jardim', period)).toMatchObject({
        ok: false,
        error: { kind: 'unreachable' },
      });
    });
  });

  describe('custo do artigo e gerações do site', () => {
    const period = { from: '2026-11-01', to: '2026-11-30' };

    it('custo de um artigo por produção e por etapa, com as tentativas', async () => {
      mode = 'ok';
      expect(await getArticleCost({ baseUrl, token: TOKEN }, 'jardim', 7)).toEqual({
        ok: true,
        value: articleCost,
      });
    });

    it('gerações de um site no período, com os totais por grupo', async () => {
      mode = 'ok';
      expect(await getSiteGenerations({ baseUrl, token: TOKEN }, 'jardim', period)).toEqual({
        ok: true,
        value: siteGenerations(period.from, period.to),
      });
    });

    it('credencial errada vira unauthorized nas duas consultas, sem o valor', async () => {
      mode = 'ok';
      const wrong = 'x'.repeat(32);
      for (const result of [
        await getArticleCost({ baseUrl, token: wrong }, 'jardim', 7),
        await getSiteGenerations({ baseUrl, token: wrong }, 'jardim', period),
      ]) {
        expect(result).toMatchObject({ ok: false, error: { kind: 'unauthorized' } });
        expect(JSON.stringify(result)).not.toContain(wrong);
      }
    });

    it('resposta fora do contrato vira contract nas duas consultas', async () => {
      mode = 'off-contract';
      for (const result of [
        await getArticleCost({ baseUrl, token: TOKEN }, 'jardim', 7),
        await getSiteGenerations({ baseUrl, token: TOKEN }, 'jardim', period),
      ]) {
        expect(result).toMatchObject({ ok: false, error: { kind: 'contract' } });
      }
    });

    it('motor que não responde vira unreachable dentro do prazo', async () => {
      mode = 'slow';
      const options = { baseUrl, token: TOKEN, timeoutMs: 300 };
      for (const result of [
        await getArticleCost(options, 'jardim', 7),
        await getSiteGenerations(options, 'jardim', period),
      ]) {
        expect(result).toMatchObject({ ok: false, error: { kind: 'unreachable' } });
      }
    });
  });

  describe('fontes e sugestões do conteúdo', () => {
    it('devolve as fontes consultadas e as taxonomias sugeridas', async () => {
      mode = 'ok';
      expect(await getContentResearch({ baseUrl, token: TOKEN }, 'jardim', 7)).toEqual({
        ok: true,
        value: contentResearch,
      });
    });

    it('conteúdo sem produção devolve as duas listas vazias', async () => {
      mode = 'ok';
      expect(await getContentResearch({ baseUrl, token: TOKEN }, 'jardim', 8)).toEqual({
        ok: true,
        value: { siteId: 'jardim', contentId: 8, sources: [], suggestions: [] },
      });
    });

    it('credencial errada vira unauthorized, sem o valor', async () => {
      mode = 'ok';
      const wrong = 'x'.repeat(32);
      const result = await getContentResearch({ baseUrl, token: wrong }, 'jardim', 7);
      expect(result).toMatchObject({ ok: false, error: { kind: 'unauthorized' } });
      expect(JSON.stringify(result)).not.toContain(wrong);
    });

    it('resposta fora do contrato vira contract', async () => {
      mode = 'off-contract';
      expect(await getContentResearch({ baseUrl, token: TOKEN }, 'jardim', 7)).toMatchObject({
        ok: false,
        error: { kind: 'contract' },
      });
    });

    it('motor que não responde vira unreachable dentro do prazo', async () => {
      mode = 'slow';
      const options = { baseUrl, token: TOKEN, timeoutMs: 300 };
      expect(await getContentResearch(options, 'jardim', 7)).toMatchObject({
        ok: false,
        error: { kind: 'unreachable' },
      });
    });
  });

  describe('produzir artigo e andamento', () => {
    const request: ProduceArticleRequest = {
      siteId: 'jardim',
      pipelineId: 'example',
      brief: 'Como podar roseiras.',
      profile: { theme_audience: 'Jardinagem.', editorial_style: 'Direto.' },
    };

    it('o pedido no contrato devolve o id da produção', async () => {
      mode = 'ok';
      expect(await produceArticle({ baseUrl, token: TOKEN }, request)).toEqual({
        ok: true,
        value: { productionId: '9' },
      });
    });

    it('pipeline desconhecido: falha do motor com bad_request', async () => {
      mode = 'ok';
      const result = await produceArticle(
        { baseUrl, token: TOKEN },
        { ...request, pipelineId: 'outro' },
      );
      expect(result).toMatchObject({
        ok: false,
        error: { kind: 'generator', message: expect.stringContaining('bad_request') as string },
      });
    });

    it('o andamento traz o motivo e a etapa da parada', async () => {
      mode = 'ok';
      expect(await getProductionProgress({ baseUrl, token: TOKEN }, '9')).toEqual({
        ok: true,
        value: stopped,
      });
    });

    it('produção inexistente: falha do motor com not_found', async () => {
      mode = 'ok';
      expect(await getProductionProgress({ baseUrl, token: TOKEN }, '99')).toMatchObject({
        ok: false,
        error: { kind: 'generator', message: expect.stringContaining('not_found') as string },
      });
    });

    it('credencial errada vira unauthorized nas duas chamadas, sem o valor', async () => {
      mode = 'ok';
      const wrong = 'x'.repeat(32);
      const results = [
        await produceArticle({ baseUrl, token: wrong }, request),
        await getProductionProgress({ baseUrl, token: wrong }, '9'),
      ];
      for (const result of results) {
        expect(result).toMatchObject({ ok: false, error: { kind: 'unauthorized' } });
        expect(JSON.stringify(result)).not.toContain(wrong);
      }
    });

    it('resposta fora do contrato vira contract nas duas chamadas', async () => {
      mode = 'off-contract';
      expect(await produceArticle({ baseUrl, token: TOKEN }, request)).toMatchObject({
        ok: false,
        error: { kind: 'contract' },
      });
      expect(await getProductionProgress({ baseUrl, token: TOKEN }, '9')).toMatchObject({
        ok: false,
        error: { kind: 'contract' },
      });
    });

    it('motor que não responde vira unreachable dentro do prazo', async () => {
      mode = 'slow';
      const options = { baseUrl, token: TOKEN, timeoutMs: 300 };
      expect(await produceArticle(options, request)).toMatchObject({
        ok: false,
        error: { kind: 'unreachable' },
      });
    });
  });

  describe('outra imagem por comentário', () => {
    const request: RegenerateImageRequest = {
      source: { siteId: 'jardim', contentId: 7 },
      profile: { theme_audience: 'Jardinagem.', visual_style: 'Fotos claras.' },
      title: 'Como podar roseiras',
      currentAlt: 'Roseira recém-podada',
      comment: 'Mostre a tesoura em primeiro plano.',
    };

    it('o pedido no contrato devolve a chave do envio e o texto alternativo novo', async () => {
      mode = 'ok';
      const result = await regenerateImage({ baseUrl, token: TOKEN }, request);
      expect(result).toEqual({
        ok: true,
        value: {
          uploadKey: 'uploads/jardim/3f0e8a52-6f0b-4c53-9a44-2f8f4b0a1c11.png',
          alt: 'Tesoura de poda cortando um galho',
        },
      });
    });

    it('perfil sem a seção de estilo visual: falha com as seções que faltam', async () => {
      mode = 'ok';
      const result = await regenerateImage(
        { baseUrl, token: TOKEN },
        { ...request, profile: { theme_audience: 'Jardinagem.' } },
      );
      expect(result).toMatchObject({
        ok: false,
        error: { kind: 'missing_sections', missingSections: ['visual_style'] },
      });
    });

    it('credencial errada vira unauthorized, sem o valor', async () => {
      mode = 'ok';
      const wrong = 'x'.repeat(32);
      const result = await regenerateImage({ baseUrl, token: wrong }, request);
      expect(result).toMatchObject({ ok: false, error: { kind: 'unauthorized' } });
      expect(JSON.stringify(result)).not.toContain(wrong);
    });

    it('resposta fora do contrato vira contract', async () => {
      mode = 'off-contract';
      const result = await regenerateImage({ baseUrl, token: TOKEN }, request);
      expect(result).toMatchObject({ ok: false, error: { kind: 'contract' } });
    });

    it('motor que não responde vira unreachable dentro do prazo', async () => {
      mode = 'slow';
      const result = await regenerateImage({ baseUrl, token: TOKEN, timeoutMs: 200 }, request);
      expect(result).toMatchObject({ ok: false, error: { kind: 'unreachable' } });
    });
  });
});
