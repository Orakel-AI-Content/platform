import type { ProduceArticleRequest } from '@orakel/generator-contract';
import { describe, expect, it } from 'vitest';
import type { Db } from '../db/client.ts';
import { ARTICLE_PIPELINE_ID, ARTICLE_REQUIRED_SECTIONS } from '../pipelines/article.ts';
import { CORRECTION_PIPELINE_ID } from '../pipelines/correction.ts';
import { startProduction } from './start.ts';

// Um Db que falha a qualquer uso: o pedido recusado não grava produção, e o aceito só é visto
// aqui chegando ao banco (a gravação é dos testes de contrato).
const DB_USED = 'o banco foi usado';
const untouchable = new Proxy({} as Db, {
  get() {
    throw new Error(DB_USED);
  },
});
const options = { maxRunning: 2, maxAttempts: 3 };

const profile = {
  theme_audience: 'Quem cuida de jardim',
  editorial_style: 'Didático',
  visual_style: 'Fotos claras, com luz natural.',
};
const article = (sections: ProduceArticleRequest['profile']): ProduceArticleRequest => ({
  siteId: 'jardim',
  pipelineId: ARTICLE_PIPELINE_ID,
  brief: 'Como podar roseiras.',
  profile: sections,
});

describe('startProduction: seções do perfil exigidas pelo pipeline (platform#1305)', () => {
  it('o pipeline article exige as seções das receitas das etapas', () => {
    expect(ARTICLE_REQUIRED_SECTIONS).toEqual([
      'theme_audience',
      'editorial_style',
      'visual_style',
    ]);
  });

  it.each(['theme_audience', 'editorial_style', 'visual_style'] as const)(
    'article sem %s é recusado com a seção na lista, sem gravar produção',
    async (section) => {
      expect(
        await startProduction(untouchable, article({ ...profile, [section]: '' }), options),
      ).toEqual({
        ok: false,
        code: 'missing_profile_sections',
        missingSections: [section],
      });
    },
  );

  it('seção só com espaços conta como ausente, e a lista traz todas as que faltam', async () => {
    expect(
      await startProduction(
        untouchable,
        article({ editorial_style: 'Didático', theme_audience: '  ' }),
        options,
      ),
    ).toEqual({
      ok: false,
      code: 'missing_profile_sections',
      missingSections: ['theme_audience', 'visual_style'],
    });
  });

  it('article com todas as seções passa da conferência e vai gravar a produção', async () => {
    await expect(startProduction(untouchable, article(profile), options)).rejects.toThrow(DB_USED);
  });

  it('o pipeline correction não declara seções: sem visual_style, inicia como antes', async () => {
    await expect(
      startProduction(
        untouchable,
        {
          ...article({ theme_audience: 'Quem cuida de jardim', editorial_style: 'Didático' }),
          pipelineId: CORRECTION_PIPELINE_ID,
        },
        options,
      ),
    ).rejects.toThrow(DB_USED);
  });
});
