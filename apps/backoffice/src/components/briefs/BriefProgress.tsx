import type { ProductionProgress, ProductionStopReason } from '@orakel/generator-contract';

import { STOP_REASON_LABEL } from '@/components/generation/generationCost.ts';
import { SECTION_HINT_CLASS, SECTION_TITLE_CLASS } from '@/components/shared/sectionText.ts';
import { articleStageLabel } from '@/components/shared/siteLabels.ts';
import type { StepStatus } from '@/components/ui/@types/common';
import Alert from '@/components/ui/Alert';
import Card from '@/components/ui/Card';
import { Steps } from '@/components/ui/Steps';

// Cartão "Andamento" da página da pauta (workspace#174, R1 e R3): todas as etapas do pipeline, na
// ordem que o motor informa, no `Steps` vertical do Ecme, no molde do `SitePublicationSteps`. As
// concluídas, a atual e as que faltam têm o `status` próprio; na parada, a etapa em que a
// produção parou fica em erro, com o motivo. O `StepItem` diz o estado de cada etapa em `sr-only`
// ("concluída", "atual", "pendente", "com erro"); a atual e a da parada o dizem também em texto
// visível. O Backoffice não guarda etapas: sem o andamento (motor fora do ar, não configurado ou
// sem a produção), o cartão avisa e, na parada, mostra o motivo gravado na pauta.

type Step = { stage: string; status: StepStatus; text?: string };

/** O estado de cada etapa; a pertença a `completedStages` decide, não a posição. */
function steps(progress: ProductionProgress): Step[] {
  return progress.stages.map((stage): Step => {
    if (progress.status === 'completed' || progress.completedStages.includes(stage)) {
      return { stage, status: 'complete' };
    }
    if (progress.status === 'running' && stage === progress.currentStage) {
      return { stage, status: 'in-progress', text: 'Em andamento' };
    }
    if (progress.status === 'stopped' && stage === progress.stoppedAtStage) {
      return {
        stage,
        status: 'error',
        text: `Parou aqui: ${STOP_REASON_LABEL[progress.stopReason]}`,
      };
    }
    return { stage, status: 'pending' };
  });
}

export function BriefProgress({
  progress,
  stopReason,
}: {
  /** O andamento lido no motor; nulo quando não pôde ser lido. */
  progress: ProductionProgress | null;
  /** O motivo da parada gravado na pauta, mostrado quando o andamento não pôde ser lido. */
  stopReason: ProductionStopReason | null;
}) {
  return (
    <Card>
      <section aria-labelledby="brief-progress-title" className="flex flex-col gap-4">
        <h2 id="brief-progress-title" className={SECTION_TITLE_CLASS}>
          Andamento
        </h2>
        {progress === null ? (
          <Alert type="warning" showIcon duration={0} title="Andamento indisponível">
            O motor de geração não respondeu, então as etapas desta pauta não puderam ser lidas.
            Tente de novo em alguns minutos.
            {stopReason !== null && (
              <span className="mt-1 block">Motivo da parada: {STOP_REASON_LABEL[stopReason]}.</span>
            )}
          </Alert>
        ) : (
          <>
            {progress.status === 'queued' && (
              <p className={SECTION_HINT_CLASS}>
                A produção está na fila do motor e ainda não começou.
              </p>
            )}
            <Steps
              vertical
              aria-label="Etapas da produção"
              current={
                progress.status === 'running' ? progress.stages.indexOf(progress.currentStage) : -1
              }
            >
              {steps(progress).map(({ stage, status, text }) => (
                <Steps.Item
                  key={stage}
                  status={status}
                  title={articleStageLabel(stage)}
                  description={text && <span className="block text-sm">{text}</span>}
                />
              ))}
            </Steps>
          </>
        )}
      </section>
    </Card>
  );
}
