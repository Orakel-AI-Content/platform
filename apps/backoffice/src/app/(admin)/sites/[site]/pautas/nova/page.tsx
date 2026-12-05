import { BriefForm } from '@/components/briefs/BriefForm';
import { noRead } from '@/components/shared/ForbiddenScreen';
import { PageHeader } from '@/components/shared/PageHeader';
import { siteTrail } from '@/components/shared/trail.ts';

import { noWrite, readAuthors, sitePageContext } from '../../editorial-page.tsx';
import { createBriefAction } from '../actions.ts';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Nova pauta' };

/** Cadastro de pauta (workspace#169, R1), só com content.write; entra no fim da fila. */
export default async function NewBriefPage({ params }: { params: Promise<{ site: string }> }) {
  const { site: siteId } = await params;
  const context = await sitePageContext(siteId);
  if (!context.ok) return context.render;
  const { site, canWrite } = context.value;
  if (!canWrite) return noWrite(site);
  const authors = await readAuthors(site.id);
  if (!authors?.ok) return noRead;

  return (
    <section aria-labelledby="new-brief-title" className="space-y-4">
      {/* A largura fica na coluna do formulário: a barra de ações encosta nas bordas do main. */}
      <div className="form-width space-y-4">
        <PageHeader
          id="new-brief-title"
          trail={siteTrail(site, { label: 'Pautas', segment: 'pautas' }, [{ label: 'Nova pauta' }])}
          title="Nova pauta"
        />
      </div>
      <BriefForm
        mode="create"
        siteId={site.id}
        authors={authors.value.map((author) => ({ id: author.id, label: author.name }))}
        defaultValues={{ topic: '', authorId: undefined }}
        contentClassName="form-width"
        action={createBriefAction.bind(null, site.id)}
      />
    </section>
  );
}
