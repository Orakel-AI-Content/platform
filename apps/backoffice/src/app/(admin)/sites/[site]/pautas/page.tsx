import { TbPlus } from 'react-icons/tb';

import { DailyGenerationCard } from '@/components/briefs/DailyGenerationCard';
import { BriefSuggestions } from '@/components/briefs/BriefSuggestions';
import { ProduceNewBrief } from '@/components/briefs/ProduceNewBrief';
import { BriefsTable } from '@/components/briefs/BriefsTable';
import AdaptiveCard from '@/components/shared/AdaptiveCard';
import { noRead } from '@/components/shared/ForbiddenScreen';
import { ListHeader, PageTrail } from '@/components/shared/PageHeader';
import { siteTrail } from '@/components/shared/trail.ts';
import Alert from '@/components/ui/Alert';
import ButtonLink from '@/components/ui/Button/ButtonLink';
import { listBriefQueue, type ProgressReader } from '@/domain/briefs/brief-state.ts';
import { isWaiting } from '@/domain/briefs/briefs.ts';
import { getLastRound } from '@/domain/briefs/daily-round.ts';
import { getPace } from '@/domain/briefs/pace.ts';
import { countReviewQueues } from '@/domain/content/contents.ts';
import { getProductionProgress } from '@/domain/generator/client.ts';
import { getEnv } from '@/env.ts';

import { readAuthors, sitePageContext } from '../editorial-page.tsx';
import {
  deleteBriefAction,
  discardBriefAction,
  produceBriefAction,
  produceNewBriefAction,
  reorderBriefsAction,
  retryBriefAction,
} from './actions.ts';
import { savePaceAction, setGenerationPausedAction } from './pace-actions.ts';
import { approveBriefSuggestionsAction, suggestBriefsAction } from './suggestion-actions.ts';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Pautas' };

/** Leitor do andamento no motor, ou nulo quando ele não está configurado neste ambiente. */
function progressReader(): ProgressReader | null {
  const { GENERATOR_SERVICE_URL: baseUrl, GENERATOR_SERVICE_TOKEN: token } = getEnv();
  if (baseUrl === undefined || token === undefined) return null;
  return (productionId) => getProductionProgress({ baseUrl, token }, productionId);
}

/**
 * Fila de pautas do site (workspace#169, R1, R2 e R4), no padrão de lista: a trilha acima do
 * cartão, o título com "Sugerir pautas" e "Nova pauta" e a fila na ordem definida pela pessoa,
 * com a situação de cada pauta (o andamento das que estão em produção vem do motor; sem ele, o
 * aviso). "Produzir tema novo" no cabeçalho e "Produzir agora" em cada pauta que aguarda
 * disparam fora da rodada diária (workspace#170, R4); com a fila de revisão no teto do ritmo, a
 * confirmação avisa. Acima da fila, o cartão "Geração diária" (workspace#170, R1 e R3): o ritmo,
 * pausar ou retomar e o desfecho da última rodada. Ver exige site.read; sugerir, cadastrar, editar, excluir, arrastar e
 * produzir, mudar o ritmo e pausar, content.write (as ações só aparecem com ela, e a ação e o domínio conferem de novo). A fila não vai para o site:
 * nada aqui gera mudança pendente.
 */
export default async function BriefsPage({ params }: { params: Promise<{ site: string }> }) {
  const { site: siteId } = await params;
  const context = await sitePageContext(siteId);
  if (!context.ok) return context.render;
  const { actor, db, site, canWrite } = context.value;
  const [briefs, authors, pace, reviewQueues, lastRound] = await Promise.all([
    listBriefQueue(db, actor, site.id, progressReader()),
    readAuthors(site.id),
    getPace(db, actor, site.id),
    countReviewQueues(db, actor),
    getLastRound(db, actor, site.id),
  ]);
  if (!briefs.ok || !authors?.ok || !pace.ok || !reviewQueues.ok || !lastRound.ok) return noRead;
  // O avulso não respeita o teto: a tela só avisa quando a fila de revisão já chegou nele.
  const atCeiling = (reviewQueues.value[site.id] ?? 0) >= pace.value.reviewQueueLimit;
  const authorOptions = authors.value.map((author) => ({ id: author.id, label: author.name }));

  const authorName = new Map(authors.value.map((author) => [author.id, author.name]));
  const { briefs: queue, progressUnavailable } = briefs.value;
  const rows = queue.map((brief) => ({
    id: brief.id,
    topic: brief.topic,
    authorName: authorName.get(brief.authorId) ?? '',
    waiting: isWaiting(brief),
    situation: brief.situation,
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
        authors={authorOptions}
        actions={{
          suggest: suggestBriefsAction.bind(null, site.id),
          approve: approveBriefSuggestionsAction.bind(null, site.id),
        }}
      />
      <ProduceNewBrief
        siteId={site.id}
        authors={authorOptions}
        atCeiling={atCeiling}
        action={produceNewBriefAction.bind(null, site.id)}
      />
      {create}
    </div>
  ) : undefined;

  return (
    <section aria-labelledby="briefs-title" className="list-width space-y-4">
      <PageTrail items={siteTrail(site, 'Pautas')} />
      <DailyGenerationCard
        pace={pace.value}
        lastRound={lastRound.value}
        canWrite={canWrite}
        actions={
          canWrite
            ? {
                save: savePaceAction.bind(null, site.id),
                setPaused: setGenerationPausedAction.bind(null, site.id),
              }
            : undefined
        }
      />
      <AdaptiveCard>
        <div className="flex flex-col gap-4">
          <ListHeader id="briefs-title" title="Pautas" action={actions} />
          {progressUnavailable && (
            <Alert type="warning" showIcon duration={0} title="Andamento indisponível">
              O motor de geração não respondeu, então o andamento das pautas em produção não pôde
              ser lido. Tente de novo em alguns minutos.
            </Alert>
          )}
          <BriefsTable
            siteId={site.id}
            rows={rows}
            canWrite={canWrite}
            reorder={reorderBriefsAction.bind(null, site.id)}
            remove={deleteBriefAction.bind(null, site.id)}
            produce={produceBriefAction.bind(null, site.id)}
            retry={retryBriefAction.bind(null, site.id)}
            discard={discardBriefAction.bind(null, site.id)}
            atCeiling={atCeiling}
            emptyAction={create}
            labelledBy="briefs-title"
          />
        </div>
      </AdaptiveCard>
    </section>
  );
}
