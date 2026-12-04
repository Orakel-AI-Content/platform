import { SiteProfileForm } from '@/components/generation/SiteProfileForm';
import { noRead } from '@/components/shared/ForbiddenScreen';
import { PageHeader } from '@/components/shared/PageHeader';
import { siteTrail } from '@/components/shared/trail.ts';
import { getSiteProfile, SITE_PROFILE_FIELDS } from '@/domain/generation/site-profile.ts';

import { saveSiteProfileAction } from '../editorial-actions.ts';
import { noWrite, sitePageContext } from '../editorial-page.tsx';
import { adjustSiteProfileAction, generateSiteProfileAction } from './actions.ts';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Perfil do site' };

/**
 * Perfil do site que a geração usa (workspace#165): descrição, as cinco seções e a ficha de
 * fatos. Só com content.write; site que nunca salvou abre com tudo vazio. Salvar grava o perfil
 * inteiro (domínio); ele não vai para o site, então não há mudança pendente. "Propor com IA"
 * recebe as ações já ligadas ao site, que vai como origem da execução (platform#1112).
 */
export default async function SiteProfilePage({ params }: { params: Promise<{ site: string }> }) {
  const { site: siteId } = await params;
  const context = await sitePageContext(siteId);
  if (!context.ok) return context.render;
  const { actor, db, site, canWrite } = context.value;
  if (!canWrite) return noWrite(site);
  const profile = await getSiteProfile(db, actor, site.id);
  if (!profile.ok) return noRead;
  const saved = profile.value;
  const defaultValues = Object.fromEntries(
    SITE_PROFILE_FIELDS.map((field) => [field, saved?.[field] ?? '']),
  ) as Record<(typeof SITE_PROFILE_FIELDS)[number], string>;

  return (
    <section aria-labelledby="site-profile-title" className="space-y-4">
      {/* A largura fica na coluna do formulário: a barra de ações encosta nas bordas do main. */}
      <div className="form-width space-y-4">
        <PageHeader
          id="site-profile-title"
          trail={siteTrail(site, 'Perfil do site')}
          title="Perfil do site"
        />
      </div>
      <SiteProfileForm
        defaultValues={defaultValues}
        backHref={`/sites/${site.id}`}
        contentClassName="form-width"
        action={saveSiteProfileAction.bind(null, site.id)}
        propose={{
          generate: generateSiteProfileAction.bind(null, site.id),
          adjust: adjustSiteProfileAction.bind(null, site.id),
        }}
      />
    </section>
  );
}
