import { notFound } from 'next/navigation';

import { BriefForm } from '@/components/briefs/BriefForm';
import { noRead } from '@/components/shared/ForbiddenScreen';
import { PageHeader } from '@/components/shared/PageHeader';
import { siteTrail } from '@/components/shared/trail.ts';
import { isWaiting, listBriefs } from '@/domain/briefs/briefs.ts';

import { positiveInt } from '../../conteudos/params.ts';
import { noWrite, readAuthors, sitePageContext } from '../../editorial-page.tsx';
import { updateBriefAction } from '../actions.ts';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Editar pauta' };

/**
 * Edição de tema e autor de uma pauta (workspace#169, R2), só com content.write. Pauta que não
 * existe, de outro site ou que já não aguarda (entrou em produção ou foi descartada) é 404: só a
 * que aguarda se edita.
 */
export default async function EditBriefPage({
  params,
}: {
  params: Promise<{ site: string; id: string }>;
}) {
  const { site: siteId, id } = await params;
  const briefId = positiveInt(id);
  if (briefId === undefined) notFound();
  const context = await sitePageContext(siteId);
  if (!context.ok) return context.render;
  const { actor, db, site, canWrite } = context.value;
  if (!canWrite) return noWrite(site);
  const [briefs, authors] = await Promise.all([
    listBriefs(db, actor, site.id),
    readAuthors(site.id),
  ]);
  if (!briefs.ok || !authors?.ok) return noRead;
  const brief = briefs.value.find((entry) => entry.id === briefId);
  if (brief === undefined || !isWaiting(brief)) notFound();

  return (
    <section aria-labelledby="edit-brief-title" className="space-y-4">
      {/* A largura fica na coluna do formulário: a barra de ações encosta nas bordas do main. */}
      <div className="form-width space-y-4">
        <PageHeader
          id="edit-brief-title"
          trail={siteTrail(site, { label: 'Pautas', segment: 'pautas' }, [{ label: brief.topic }])}
          title={`Editar “${brief.topic}”`}
        />
      </div>
      <BriefForm
        mode="edit"
        siteId={site.id}
        authors={authors.value.map((author) => ({ id: author.id, label: author.name }))}
        defaultValues={{ topic: brief.topic, authorId: brief.authorId }}
        contentClassName="form-width"
        action={updateBriefAction.bind(null, site.id, brief.id)}
      />
    </section>
  );
}
