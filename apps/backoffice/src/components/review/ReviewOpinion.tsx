import {
  ASSESSMENT_CRITERIA,
  type AssessmentCriterion,
  type OpinionPoint,
} from '@orakel/generator-contract';
import { useId } from 'react';

import { SECTION_HINT_CLASS, SECTION_TITLE_CLASS } from '@/components/shared/sectionText.ts';
import type { StateTagColor } from '@/components/shared/siteLabels.ts';
import { StateTag } from '@/components/sites/SiteStatus';
import Alert from '@/components/ui/Alert';
import Card from '@/components/ui/Card';
import type { StoredAssessment } from '@/domain/reviews/assessments.ts';
import type { OpinionPointKey, OpinionVerdict } from '@/domain/reviews/opinion.ts';
import type { OpinionState } from '@/domain/reviews/opinions.ts';

// Parecer automático da revisão (workspace#94): o que o modelo achou dos pontos subjetivos, no
// passo Leitura, acima do checklist. Só informa: fica fora de `blocked`, e o revisor confirma ou
// discorda pelo checklist e pela decisão. No padrão do `ReviewChecks` (Card do Ecme, `h2` de
// seção, lista com divisórias), sem `'use client'`. Os rótulos dos pontos vêm da página
// (`OPINION_POINTS`): `opinion.ts` importa o SDK do modelo e não entra no bundle do cliente.
// Com a avaliação do motor (workspace#172), o cartão vira "Avaliação automática": a nota, o
// motivo de cada critério, os mesmos três pontos e os sinais de manipulação em destaque; a
// herdada de uma correção feita à mão diz de qual versão veio. Sem ela, o parecer antigo, como
// antes. As cores da nota e da manipulação são as da coluna da fila (`ReviewQueueTable`).

/** Ponto avaliado, com o rótulo lido de `OPINION_POINTS` pela página. */
export type OpinionPointLabel = { key: OpinionPointKey; label: string };

const VERDICT: Record<OpinionVerdict, { text: string; color: StateTagColor }> = {
  atende: { text: 'Atende', color: 'bg-success' },
  nao_atende: { text: 'Não atende', color: 'bg-error' },
  inconclusivo: { text: 'Inconclusivo', color: 'bg-warning' },
  nao_avaliado: { text: 'Não avaliado', color: 'bg-gray-400' },
};

/** Aviso no lugar dos pontos, quando o parecer não está pronto. */
const NOTICE: Record<Exclude<OpinionState['state'], 'pronto'>, string> = {
  pendente: 'Parecer em preparação. Recarregue a página em instantes para vê-lo.',
  falha: 'Não foi possível fazer o parecer desta versão.',
  ausente: 'Esta versão não tem parecer: foi enviada antes de ele existir.',
};

const NOT_EVALUATED = 'O site não tem contexto editorial para comparar.';

/** Rótulo de cada critério da nota, na ordem do contrato. */
const CRITERION_LABEL: Record<AssessmentCriterion, string> = {
  estrutura_blocos: 'Estrutura de blocos',
  tamanho: 'Tamanho',
  valor_original: 'Valor original',
  trechos_repetidos: 'Trechos repetidos de outras páginas do site',
  links_internos: 'Links internos',
};

/** Nota a partir da qual o artigo entra no lote; abaixo dela, marcada como baixa, como na fila. */
const LOW_SCORE_BELOW = 4;

const SUBSECTION_TITLE_CLASS = 'text-base font-semibold text-gray-900 dark:text-gray-100';

/** Trechos copiados do artigo, citados. */
function Excerpts({ excerpts, label }: { excerpts: readonly string[]; label: string }) {
  return (
    <ul aria-label={label} className="list-disc space-y-1 pl-5">
      {excerpts.map((excerpt, index) => (
        <li key={index}>
          <q>{excerpt}</q>
        </li>
      ))}
    </ul>
  );
}

/** Pontos do parecer com veredito, justificativa e trechos: os mesmos no parecer e na avaliação. */
function OpinionPoints({
  points,
  pointOf,
}: {
  points: readonly OpinionPointLabel[];
  pointOf: (key: OpinionPointKey) => OpinionPoint;
}) {
  return (
    <ul className="divide-y divide-gray-200 dark:divide-gray-700">
      {points.map(({ key, label }) => {
        const point = pointOf(key);
        const verdict = VERDICT[point.verdict];
        return (
          <li key={key} className="space-y-1 py-2 text-sm first:pt-0 last:pb-0">
            <div className="flex items-start gap-2">
              <span className="flex-1 font-semibold text-gray-900 dark:text-gray-100">{label}</span>
              <StateTag color={verdict.color} className="shrink-0">
                {verdict.text}
              </StateTag>
            </div>
            {'justification' in point ? (
              <>
                <p>{point.justification}</p>
                <Excerpts excerpts={point.excerpts} label="Trechos citados" />
              </>
            ) : (
              <p>{NOT_EVALUATED}</p>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** Avaliação do motor: nota, critérios, parecer e sinais de manipulação. */
function Assessment({
  stored,
  points,
}: {
  stored: StoredAssessment;
  points: readonly OpinionPointLabel[];
}) {
  const id = useId();
  const { assessment, copiedFromVersion } = stored;
  const low = assessment.score < LOW_SCORE_BELOW;
  const signals = assessment.manipulationSignals;
  return (
    <section aria-labelledby={`${id}-title`} className="space-y-4">
      <div className="space-y-3">
        <h2 id={`${id}-title`} className={SECTION_TITLE_CLASS}>
          Avaliação automática
        </h2>
        <p className={SECTION_HINT_CLASS}>
          Nota, motivos e parecer do modelo. Só informa: não aprova, não devolve e não impede
          aprovar.
        </p>
        <p className="flex flex-wrap items-center gap-2 text-sm">
          <StateTag color={low ? 'bg-warning' : 'bg-success'}>
            Nota {assessment.score} de 5{low && ' (baixa)'}
          </StateTag>
          {copiedFromVersion !== null && (
            <span>
              Avaliação herdada da versão {copiedFromVersion}: a correção feita à mão não foi
              avaliada de novo.
            </span>
          )}
        </p>
      </div>
      {signals.length > 0 ? (
        <Alert type="danger" showIcon title="Sinais de manipulação">
          <ul aria-label="Sinais de manipulação" className="mt-2 space-y-2">
            {signals.map((signal, index) => (
              <li key={index} className="space-y-1">
                <p>{signal.description}</p>
                <Excerpts excerpts={signal.excerpts} label="Trechos do sinal" />
              </li>
            ))}
          </ul>
        </Alert>
      ) : (
        <p className="text-sm">Nenhum sinal de manipulação encontrado.</p>
      )}
      <section aria-labelledby={`${id}-criteria`} className="space-y-2">
        <h3 id={`${id}-criteria`} className={SUBSECTION_TITLE_CLASS}>
          Motivos por critério
        </h3>
        <dl className="divide-y divide-gray-200 text-sm dark:divide-gray-700">
          {ASSESSMENT_CRITERIA.map((criterion) => (
            <div key={criterion} className="space-y-1 py-2 first:pt-0 last:pb-0">
              <dt className="font-semibold text-gray-900 dark:text-gray-100">
                {CRITERION_LABEL[criterion]}
              </dt>
              <dd>{assessment.criteria[criterion]}</dd>
            </div>
          ))}
        </dl>
      </section>
      <section aria-labelledby={`${id}-opinion`} className="space-y-2">
        <h3 id={`${id}-opinion`} className={SUBSECTION_TITLE_CLASS}>
          Parecer
        </h3>
        <OpinionPoints points={points} pointOf={(key) => assessment.opinion[key]} />
      </section>
    </section>
  );
}

export function ReviewOpinion({
  state,
  points,
  assessment = null,
}: {
  state: OpinionState;
  points: readonly OpinionPointLabel[];
  /** Avaliação do motor da versão; com ela, o parecer antigo (`state`) não é mostrado. */
  assessment?: StoredAssessment | null;
}) {
  const id = useId();
  if (assessment !== null) {
    return (
      <Card>
        <Assessment stored={assessment} points={points} />
      </Card>
    );
  }
  return (
    <Card>
      <section aria-labelledby={`${id}-title`} className="space-y-3">
        <h2 id={`${id}-title`} className={SECTION_TITLE_CLASS}>
          Parecer automático
        </h2>
        <p className={SECTION_HINT_CLASS}>
          Avaliação do modelo sobre os pontos subjetivos. Só informa: não aprova, não devolve e não
          impede aprovar.
        </p>
        {state.state === 'pronto' ? (
          <OpinionPoints points={points} pointOf={(key) => state.opinion[key]} />
        ) : (
          <p className="text-sm">{NOTICE[state.state]}</p>
        )}
      </section>
    </Card>
  );
}
