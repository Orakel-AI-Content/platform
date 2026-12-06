import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { ContentEditor } from '@/components/contents/ContentEditor';
import { noRead } from '@/components/shared/ForbiddenScreen';
import type { VersionReferences } from '@/components/contents/ContentVersionView';
import { ReviewChanges } from '@/components/review/ReviewChanges';
import { ReviewChecks } from '@/components/review/ReviewChecks';
import { ReviewCost } from '@/components/review/ReviewCost';
import { ReviewOpinion } from '@/components/review/ReviewOpinion';
import { ReviewPanel } from '@/components/review/ReviewPanel';
import { ReviewSources } from '@/components/review/ReviewSources';
import {
  ReviewSuggestions,
  type ReviewSuggestionsState,
} from '@/components/review/ReviewSuggestions';
import { hasError, reviewCheckItems } from '@/components/review/reviewCheckItems.ts';
import { CONTENT_STATUS_LABEL, CONTENT_STATUS_TAG } from '@/components/shared/siteLabels.ts';
import { StateTag } from '@/components/sites/SiteStatus';
import { can } from '@/domain/access/rbac.ts';
import { listTaxonomies } from '@/domain/content/taxonomies.ts';
import { assessmentFor } from '@/domain/reviews/assessments.ts';
import { reviewConfirmations } from '@/domain/reviews/confirmations.ts';
import { linkCheckFor } from '@/domain/reviews/link-checks.ts';
import { OPINION_POINTS } from '@/domain/reviews/opinion.ts';
import { opinionFor } from '@/domain/reviews/opinions.ts';
import { REVIEW_CHECKLIST, reviewChanges, reviewChecks } from '@/domain/reviews/reviews.ts';
import { PageHeader } from '@/components/shared/PageHeader';
import { PageMeta } from '@/components/shared/PageMeta';
import { siteTrail } from '@/components/shared/trail.ts';
import { Button } from '@/components/ui/Button';

import { itemTitle } from '../../item-title.ts';
import { previewUrl } from '../../conteudos/content-urls.ts';
import { readContentVersions } from '../../conteudos/content-versions.ts';
import { editorOptions } from '../../conteudos/editor-options.ts';
import { readVersionReferences } from '../../conteudos/version-references.ts';
import { positiveInt } from '../../conteudos/params.ts';
import { sitePageContext } from '../../editorial-page.tsx';
import {
  acceptSuggestionAction,
  approveAction,
  approvePublishAction,
  approveScheduleAction,
  amendAction,
  confirmAction,
  confirmAllAction,
  returnAction,
} from '../actions.ts';

import { readArticleCost } from './article-cost.ts';
import { pendingSuggestions, readContentResearch, sourcesState } from './content-research.ts';

export const dynamic = 'force-dynamic';

/** Nomes e mídias de duas versões juntos: a base e a atual de "O que mudou". */
const mergeReferences = (a: VersionReferences, b: VersionReferences): VersionReferences => ({
  authors: new Map([...a.authors, ...b.authors]),
  taxonomies: new Map([...a.taxonomies, ...b.taxonomies]),
  media: new Map([...a.media, ...b.media]),
});

type Params = { params: Promise<{ site: string; id: string }> };
type SearchParams = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** "<título> · Revisão"; sem o conteúdo, só a área. */
export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { site: siteId, id } = await params;
  const contentId = positiveInt(id);
  const read = contentId === undefined ? undefined : await readContentVersions(siteId, contentId);
  const latest = read?.versions.ok ? read.versions.value.at(-1) : undefined;
  return { title: itemTitle(latest?.data.title, 'Revisão') };
}

/**
 * Tela de revisão (#75): as checagens automáticas (workspace#87: as calculadas na leitura e a
 * dos links externos, gravada pelo job), o que mudou desde a última revisão (#768, só quando há
 * uma de versão mais antiga), o parecer automático da versão (workspace#94, só informa) ou, com
 * a avaliação do motor, a avaliação no lugar dele (workspace#172, também só informa), o
 * checklist com as confirmações gravadas na versão (#752), as decisões (só aprovar, aprovar e
 * publicar agora ou agendar, workspace#89) e a devolução ao editor (#598). Ler exige site.read;
 * aprovar só aparece com content.publish, e o domínio confere tudo de novo. A versão não é
 * mostrada na tela (#880): a conferência visual é pela prévia, no "Abrir prévia" do cabeçalho, em
 * nova aba. O painel ocupa a largura toda, abaixo do cabeçalho. É um wizard de quatro passos
 * (#766), com o atual em `?passo=`: a página o lê e o devolve ao painel, que assim volta ao mesmo
 * passo quando remonta numa versão nova. No passo Ajustes (#767), com `content.amend` e a versão
 * em revisão, o editor no modo `amend` (#751, ADR 0022 da unidade): salvar grava a N+1 em revisão
 * e volta para cá em `?passo=ajustes`, com a prévia nova. Entre o cabeçalho e o painel, fora do
 * wizard, o custo do artigo por etapa (#1125) e as fontes consultadas pela pesquisa (#1177), lidos
 * do motor: com ele fora do ar, só os blocos avisam. Logo abaixo, as categorias e tags sugeridas pela produção (#1178), também do motor, sem as já
 * aplicadas à versão; aceitar exige o mesmo que a correção (`content.amend` e versão em revisão).
 */
export default async function ReviewPage({ params, searchParams }: Params & SearchParams) {
  const { site: siteId, id } = await params;
  const { passo } = await searchParams;
  const contentId = positiveInt(id);
  if (contentId === undefined) notFound();
  const context = await sitePageContext(siteId);
  if (!context.ok) return context.render;
  const { actor, db, site } = context.value;

  // A mesma leitura do título da aba (`cache`): as versões não são buscadas duas vezes.
  const read = await readContentVersions(siteId, contentId);
  if (read === undefined) return null;
  const { versions, timeZone } = read;
  if (!versions.ok) {
    if (versions.issues.some((issue) => issue.code === 'content.not_found')) notFound();
    return noRead;
  }
  const latest = versions.value.at(-1)!;
  const target = { siteId, contentId, version: latest.version };
  // O custo (#1125), as fontes (#1177) e as sugestões (#1178) vêm do motor, junto das demais
  // leituras; a falha dele fica nos blocos. Fontes e sugestões saem da mesma resposta.
  const [checks, links, opinion, assessment, confirmations, changes, cost, research] =
    await Promise.all([
      reviewChecks(db, actor, siteId, contentId),
      linkCheckFor(db, actor, target),
      opinionFor(db, actor, target),
      assessmentFor(db, actor, target),
      reviewConfirmations(db, actor, siteId, contentId, latest.version),
      reviewChanges(db, actor, siteId, contentId),
      readArticleCost(siteId, contentId),
      readContentResearch(siteId, contentId),
    ]);
  if (
    !checks.ok ||
    !links.ok ||
    !opinion.ok ||
    !assessment.ok ||
    !confirmations.ok ||
    !changes.ok
  ) {
    return noRead;
  }
  // "O que mudou" só com base (#768): na primeira revisão, nenhuma leitura a mais.
  const diff = changes.value;
  const references =
    diff === null
      ? undefined
      : await Promise.all([
          readVersionReferences(db, actor, siteId, diff.base),
          readVersionReferences(db, actor, siteId, latest.data),
        ]);
  if (references?.some((item) => item === undefined)) return noRead;
  const items = reviewCheckItems(checks.value.checks, links.value, latest.data.blocks);
  const preview = previewUrl(site.id, latest.data);
  // As opções do editor só são lidas quando a correção está disponível.
  const canAmend = can(actor, 'content.amend');
  // As sugestões já aplicadas saem: as taxonomias do site só são lidas quando há sugestão.
  async function suggestionsFor(
    state: Awaited<ReturnType<typeof readContentResearch>>,
  ): Promise<ReviewSuggestionsState | undefined> {
    if (state.state === 'unavailable') return state;
    const proposed = state.research.suggestions;
    if (proposed.length === 0) return { state: 'suggestions', suggestions: [] };
    const listed = await listTaxonomies(db, actor, siteId);
    if (!listed.ok) return undefined;
    const applied = listed.value.filter((taxonomy) =>
      latest.data.taxonomyIds.includes(taxonomy.id),
    );
    return { state: 'suggestions', suggestions: pendingSuggestions(proposed, applied) };
  }
  const amendable = canAmend && latest.status === 'em_revisao';
  const options = amendable ? await editorOptions(db, actor, siteId, contentId) : undefined;
  const suggestions = await suggestionsFor(research);

  return (
    <section aria-labelledby="review-title" className="list-width space-y-4">
      <PageHeader
        id="review-title"
        trail={siteTrail(site, { label: 'Revisão', segment: 'revisao' }, [
          { label: latest.data.title },
        ])}
        title={<>Revisão de “{latest.data.title}”</>}
        action={
          // O mesmo `Button` e variante do "Ver prévia" do editor, em `sm` como as ações de
          // cabeçalho do guia.
          <Button asElement="a" href={preview} target="_blank" rel="noopener noreferrer" size="sm">
            Abrir prévia<span className="sr-only"> (abre em nova aba)</span>
          </Button>
        }
      />
      <PageMeta
        items={[
          <StateTag key="status" color={CONTENT_STATUS_TAG[latest.status]}>
            {CONTENT_STATUS_LABEL[latest.status]}
          </StateTag>,
          `Versão ${latest.version}`,
          `/${latest.data.slug}`,
        ]}
      />
      <ReviewCost cost={cost} timeZone={timeZone} />
      <ReviewSources sources={sourcesState(research)} />
      {suggestions !== undefined && (
        <ReviewSuggestions
          suggestions={suggestions}
          accept={
            amendable
              ? acceptSuggestionAction.bind(null, site.id, contentId, latest.version)
              : undefined
          }
        />
      )}
      <ReviewPanel
        // Outra versão (depois de uma correção) começa do que está gravado nela.
        key={latest.version}
        version={latest.version}
        status={latest.status}
        step={typeof passo === 'string' ? passo : undefined}
        checks={<ReviewChecks items={items} />}
        changes={
          diff !== null &&
          references !== undefined && (
            <ReviewChanges
              changes={diff}
              references={mergeReferences(references[0]!, references[1]!)}
              timeZone={timeZone}
            />
          )
        }
        canAmend={canAmend}
        opinion={
          // Só informa (workspace#94 e #172): fica fora de `blocked`, que só olha as checagens.
          // Com a avaliação do motor, ela toma o lugar do parecer antigo.
          <ReviewOpinion
            state={opinion.value}
            assessment={assessment.value}
            points={OPINION_POINTS.map(({ key, label }) => ({ key, label }))}
          />
        }
        amend={
          options && (
            <ContentEditor
              mode="amend"
              siteId={site.id}
              backHref={`/sites/${site.id}/revisao/${contentId}?passo=ajustes`}
              timeZone={timeZone}
              defaultValues={latest.data}
              options={options}
              action={amendAction.bind(null, site.id, contentId, latest.version)}
              previewUrl={preview}
            />
          )
        }
        blocked={hasError(items)}
        checklist={REVIEW_CHECKLIST.map(({ key, label }) => ({ key, label }))}
        confirmed={confirmations.value.map((confirmation) => confirmation.key)}
        canApprove={can(actor, 'content.publish')}
        confirm={confirmAction.bind(null, site.id, contentId, latest.version)}
        confirmAll={confirmAllAction.bind(null, site.id, contentId, latest.version)}
        approve={approveAction.bind(null, site.id, contentId, latest.version)}
        approvePublish={approvePublishAction.bind(null, site.id, contentId, latest.version)}
        approveSchedule={approveScheduleAction.bind(null, site.id, contentId, latest.version)}
        giveBack={returnAction.bind(null, site.id, contentId, latest.version)}
      />
    </section>
  );
}
