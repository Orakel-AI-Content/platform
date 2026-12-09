import Link from 'next/link';

import { STOP_REASON_LABEL } from '@/components/generation/generationCost.ts';
import { ROW_LINK_CLASS } from '@/components/shared/rowLink';
import {
  BRIEF_STATE_LABEL,
  BRIEF_STATE_TAG,
  briefProgressText,
} from '@/components/shared/siteLabels.ts';
import { StateTag } from '@/components/sites/SiteStatus';
import type { BriefSituation as Situation } from '@/domain/briefs/brief-state.ts';

// Situação de uma pauta na fila (workspace#169, R4): a tag da situação e, abaixo, a etapa atual
// da produção (workspace#174, R1), o motivo da parada ou o link para o artigo entregue na revisão
// do site, no molde da coluna "Estado" do custo da geração.

export function BriefSituation({
  siteId,
  topic,
  situation,
}: {
  siteId: string;
  /** Tema da pauta, para o nome acessível do link. */
  topic: string;
  situation: Situation;
}) {
  return (
    <div className="flex flex-col items-start gap-1">
      <StateTag color={BRIEF_STATE_TAG[situation.state]}>
        {BRIEF_STATE_LABEL[situation.state]}
      </StateTag>
      {situation.state === 'em_producao' && situation.progress !== null && (
        <span className="text-xs">{briefProgressText(situation.progress)}</span>
      )}
      {situation.state === 'parada' && (
        <span className="text-xs">{STOP_REASON_LABEL[situation.stopReason]}</span>
      )}
      {situation.state === 'entregue' && situation.contentId !== null && (
        <Link
          href={`/sites/${encodeURIComponent(siteId)}/revisao/${situation.contentId}`}
          className={`text-xs ${ROW_LINK_CLASS}`}
        >
          Ver artigo<span className="sr-only"> da pauta {topic}</span>
        </Link>
      )}
    </div>
  );
}
