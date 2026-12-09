import { notFound } from 'next/navigation';

import { BriefAttachments } from '@/components/briefs/BriefAttachments';
import { BriefForm } from '@/components/briefs/BriefForm';
import { BriefProgress } from '@/components/briefs/BriefProgress';
import { noRead } from '@/components/shared/ForbiddenScreen';
import { InfoField, InfoList } from '@/components/shared/InfoList';
import { PageHeader } from '@/components/shared/PageHeader';
import { siteTrail } from '@/components/shared/trail.ts';
import Card from '@/components/ui/Card';
import { listBriefAttachments } from '@/domain/briefs/attachments.ts';
import { readBriefProgress } from '@/domain/briefs/brief-state.ts';
import { isWaiting, listBriefs } from '@/domain/briefs/briefs.ts';

import { positiveInt } from '../../conteudos/params.ts';
import { readAuthors, sitePageContext } from '../../editorial-page.tsx';
import {
  addBriefAttachmentAction,
  removeBriefAttachmentAction,
  updateBriefAction,
} from '../actions.ts';
import { progressReader } from '../progress-reader.ts';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Pauta' };

/**
 * Página da pauta (workspace#169, R2), aberta com site.read em qualquer situação. Na pauta que
 * aguarda, com content.write, os anexos com acrescentar e remover e o formulário de tema e autor
 * (por último: a barra de ações dele fica no rodapé); nos demais casos (pauta em produção ou
 * descartada, ou só site.read), tema, autor e anexos só para leitura. Com produção, o cartão
 * "Andamento" (workspace#174, R1 e R3): as etapas lidas no motor a cada abertura, mesmo com o
 * desfecho gravado; sem resposta dele, o aviso e o motivo da parada gravado. Pauta que não existe
 * ou de outro site é 404.
 */
export default async function BriefPage({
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
  const [briefs, authors] = await Promise.all([
    listBriefs(db, actor, site.id),
    readAuthors(site.id),
  ]);
  if (!briefs.ok || !authors?.ok) return noRead;
  const brief = briefs.value.find((entry) => entry.id === briefId);
  if (brief === undefined) notFound();
  const [attachments, reading] = await Promise.all([
    listBriefAttachments(db, actor, site.id, brief.id),
    readBriefProgress(db, brief, progressReader()),
  ]);
  if (!attachments.ok) return noRead;

  const editable = canWrite && isWaiting(brief);
  const authorName = authors.value.find((author) => author.id === brief.authorId)?.name ?? '';

  return (
    <section aria-labelledby="brief-title" className="space-y-4">
      {/* A largura fica na coluna do formulário: a barra de ações encosta nas bordas do main. */}
      <div className="form-width space-y-4">
        <PageHeader
          id="brief-title"
          trail={siteTrail(site, { label: 'Pautas', segment: 'pautas' }, [{ label: brief.topic }])}
          title={editable ? `Editar “${brief.topic}”` : brief.topic}
        />
        {!editable && (
          <Card>
            <InfoList>
              <InfoField label="Tema">{brief.topic}</InfoField>
              <InfoField label="Autor">{authorName}</InfoField>
            </InfoList>
          </Card>
        )}
        {reading !== null && (
          <BriefProgress progress={reading.progress} stopReason={brief.stopReason} />
        )}
        <BriefAttachments
          attachments={attachments.value.map(({ id, kind, value, fileName }) => ({
            id,
            kind,
            value,
            fileName,
          }))}
          canEdit={editable}
          add={addBriefAttachmentAction.bind(null, site.id, brief.id)}
          remove={removeBriefAttachmentAction.bind(null, site.id, brief.id)}
        />
      </div>
      {editable && (
        <BriefForm
          mode="edit"
          siteId={site.id}
          authors={authors.value.map((author) => ({ id: author.id, label: author.name }))}
          defaultValues={{ topic: brief.topic, authorId: brief.authorId }}
          contentClassName="form-width"
          action={updateBriefAction.bind(null, site.id, brief.id)}
        />
      )}
    </section>
  );
}
