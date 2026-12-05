import { TbPlus } from 'react-icons/tb';

import { BriefSuggestions } from '@/components/briefs/BriefSuggestions';
import { BriefsTable } from '@/components/briefs/BriefsTable';
import AdaptiveCard from '@/components/shared/AdaptiveCard';
import { noRead } from '@/components/shared/ForbiddenScreen';
import { ListHeader, PageTrail } from '@/components/shared/PageHeader';
import { siteTrail } from '@/components/shared/trail.ts';
import ButtonLink from '@/components/ui/Button/ButtonLink';
import { isWaiting, listBriefs } from '@/domain/briefs/briefs.ts';

import { readAuthors, sitePageContext } from '../editorial-page.tsx';
import { deleteBriefAction, reorderBriefsAction } from './actions.ts';
import { approveBriefSuggestionsAction, suggestBriefsAction } from './suggestion-actions.ts';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Pautas' };

/**
 * Fila de pautas do site (workspace#169, R1 e R2), no padrão de lista: a trilha acima do cartão,
 * o título com "Sugerir pautas" e "Nova pauta" e a fila na ordem definida pela pessoa. Ver
 * exige site.read; sugerir, cadastrar, editar, excluir e arrastar, content.write (as ações só
 * aparecem com ela, e a ação e o domínio conferem de novo). A fila não vai para o site: nada aqui gera mudança pendente.
 */
export default async function BriefsPage({ params }: { params: Promise<{ site: string }> }) {
  const { site: siteId } = await params;
  const context = await sitePageContext(siteId);
  if (!context.ok) return context.render;
  const { actor, db, site, canWrite } = context.value;
  const [briefs, authors] = await Promise.all([
    listBriefs(db, actor, site.id),
    readAuthors(site.id),
  ]);
  if (!briefs.ok || !authors?.ok) return noRead;

  const authorName = new Map(authors.value.map((author) => [author.id, author.name]));
  const rows = briefs.value.map((brief) => ({
    id: brief.id,
    topic: brief.topic,
    authorName: authorName.get(brief.authorId) ?? '',
    waiting: isWaiting(brief),
  }));

  const create = canWrite ? (
    <ButtonLink
      href={`/sites/${site.id}/pautas/nova`}
      variant="solid"
      icon={<TbPlus className="text-xl" aria-hidden />}
    >
      Nova pauta
    </ButtonLink>
  ) : undefined;

  const actions = canWrite ? (
    <div className="flex flex-wrap items-center gap-2">
      <BriefSuggestions
        siteId={site.id}
        authors={authors.value.map((author) => ({ id: author.id, label: author.name }))}
        actions={{
          suggest: suggestBriefsAction.bind(null, site.id),
          approve: approveBriefSuggestionsAction.bind(null, site.id),
        }}
      />
      {create}
    </div>
  ) : undefined;

  return (
    <section aria-labelledby="briefs-title" className="list-width space-y-4">
      <PageTrail items={siteTrail(site, 'Pautas')} />
      <AdaptiveCard>
        <div className="flex flex-col gap-4">
          <ListHeader id="briefs-title" title="Pautas" action={actions} />
          <BriefsTable
            siteId={site.id}
            rows={rows}
            canWrite={canWrite}
            reorder={reorderBriefsAction.bind(null, site.id)}
            remove={deleteBriefAction.bind(null, site.id)}
            emptyAction={create}
            labelledBy="briefs-title"
          />
        </div>
      </AdaptiveCard>
    </section>
  );
}
