import { describe, expect, it } from 'vitest';

import type { BuildTarget } from './builds.ts';
import {
  RENDER_LIMITS,
  planBuild,
  renderLimits,
  planRollback,
  SITE_WITHOUT_RELEASE,
  type BuildSettings,
} from './plan.ts';

const target: BuildTarget = {
  siteId: 'exemplo-a',
  state: 'ativo',
  pausedReason: null,
  release: null,
  domain: 'exemplo-a.localhost',
  activePages: undefined,
  massUnpublishDeclaredAt: null,
};

const settings: BuildSettings = {
  image: 'ghcr.io/orakel-ai-content/site-builder',
  defaultTag: 'local',
  exportNetwork: 'orakel-export',
  publishNetwork: 'orakel-publish',
  exportApiUrl: 'http://backoffice-web:3000',
  exportBuildToken: 'b'.repeat(32),
  pageDropTolerance: 0.2,
  hostCpus: 4,
  deploy: { target: 'cloudflare', apiToken: 't'.repeat(40), accountId: 'a'.repeat(32) },
  s3: { endpoint: 'http://s3:8333', accessKeyId: 'k', secretAccessKey: 's' },
};

/** Como na VPS: sem SITE_BUILDER_TAG. */
const withoutTag: BuildSettings = { ...settings };
delete withoutTag.defaultTag;

describe('planBuild', () => {
  it('sem release registrada, usa a tag padrão; com release, a do site', () => {
    expect(planBuild(target, settings, 'r').image).toBe(
      'ghcr.io/orakel-ai-content/site-builder:local',
    );
    expect(planBuild({ ...target, release: '1.2.0' }, settings, 'r')).toMatchObject({
      release: '1.2.0',
      image: 'ghcr.io/orakel-ai-content/site-builder:1.2.0',
    });
  });

  it('sem release e sem tag padrão, o plano sai sem versão nem imagem (recusa na etapa image)', () => {
    expect(planBuild(target, withoutTag, 'r')).toMatchObject({ release: null, image: null });
    expect(planBuild({ ...target, release: '1.2.0' }, withoutTag, 'r')).toMatchObject({
      release: '1.2.0',
      image: 'ghcr.io/orakel-ai-content/site-builder:1.2.0',
    });
    expect(SITE_WITHOUT_RELEASE).toBe('site sem versão: use Atualizar para a mais recente');
  });

  it('o token de deploy só vai para o publish; o do build, só para o render', () => {
    const plan = planBuild(target, settings, 'r');
    expect(plan.render.env).not.toHaveProperty('CLOUDFLARE_API_TOKEN');
    expect(plan.render.env).not.toHaveProperty('S3_SECRET_ACCESS_KEY');
    expect(plan.publish.env).toHaveProperty('CLOUDFLARE_API_TOKEN');
    expect(plan.publish.env).not.toHaveProperty('EXPORT_BUILD_TOKEN');
    expect(plan.render).toMatchObject({ network: 'orakel-export', limits: RENDER_LIMITS });
    expect(plan.publish.network).toBe('orakel-publish');
  });

  it('o render pede 3 vCPUs, ou as CPUs do host quando ele tem menos', () => {
    expect(planBuild(target, settings, 'r').render.limits).toEqual({
      cpus: 3,
      memoryBytes: 6 * 1024 ** 3,
      cpuShares: 256,
    });
    expect(planBuild(target, { ...settings, hostCpus: 3 }, 'r').render.limits?.cpus).toBe(3);
    expect(planBuild(target, { ...settings, hostCpus: 2 }, 'r').render.limits).toEqual({
      ...RENDER_LIMITS,
      cpus: 2,
    });
    expect(renderLimits(1).cpus).toBe(1);
  });

  it('a trava recebe as páginas da versão ativa, quando houver', () => {
    expect(planBuild(target, settings, 'r').render.env).not.toHaveProperty('ACTIVE_PAGE_COUNT');
    expect(planBuild({ ...target, activePages: 120 }, settings, 'r').render.env).toMatchObject({
      ACTIVE_PAGE_COUNT: '120',
      PAGE_DROP_TOLERANCE: '0.2',
    });
  });

  it('a despublicação em massa declarada libera a trava; sem declaração, não', () => {
    expect(planBuild(target, settings, 'r').render.env).toMatchObject({
      ALLOW_MASS_UNPUBLISH: 'false',
    });
    const declared = { ...target, massUnpublishDeclaredAt: new Date('2026-10-31T12:00:00Z') };
    expect(planBuild(declared, settings, 'r').render.env).toMatchObject({
      ALLOW_MASS_UNPUBLISH: 'true',
    });
  });
});

describe('planRollback', () => {
  const version = '20261001T120000Z-abcdef12';

  it('a imagem é a da release do site, como no build', () => {
    expect(planRollback(target, settings, version, 'r').image).toBe(
      'ghcr.io/orakel-ai-content/site-builder:local',
    );
    expect(planRollback({ ...target, release: '1.2.0' }, settings, version, 'r')).toMatchObject({
      release: '1.2.0',
      image: 'ghcr.io/orakel-ai-content/site-builder:1.2.0',
    });
  });

  it('sem release e sem tag padrão, o rollback sai sem versão nem imagem', () => {
    expect(planRollback(target, withoutTag, version, 'r')).toMatchObject({
      release: null,
      image: null,
    });
  });

  it('recebe o site, a versão e o env de deploy do publish, na rede publish, sem S3 nem exportação', () => {
    const plan = planRollback(target, settings, version, 'r');
    const publish = planBuild(target, settings, 'r').publish.env;
    expect(plan.network).toBe('orakel-publish');
    expect(plan.env).toEqual({
      SITE_ID: 'exemplo-a',
      VERSION_ID: version,
      DEPLOY_TARGET: publish.DEPLOY_TARGET,
      CLOUDFLARE_API_TOKEN: publish.CLOUDFLARE_API_TOKEN,
      CLOUDFLARE_ACCOUNT_ID: publish.CLOUDFLARE_ACCOUNT_ID,
    });
    expect(Object.keys(plan.env).filter((k) => /^(S3_|EXPORT_)/.test(k))).toEqual([]);
  });

  it('no alvo local, o mesmo env de deploy do publish', () => {
    const local: BuildSettings = {
      ...settings,
      deploy: { target: 'local', edgeLocalUrl: 'http://edge-local:8081' },
    };
    expect(planRollback(target, local, version, 'r').env).toMatchObject({
      DEPLOY_TARGET: 'local',
      EDGE_LOCAL_URL: 'http://edge-local:8081',
    });
    expect(planBuild(target, local, 'r').publish.env).toMatchObject({
      DEPLOY_TARGET: 'local',
      EDGE_LOCAL_URL: 'http://edge-local:8081',
    });
  });
});
