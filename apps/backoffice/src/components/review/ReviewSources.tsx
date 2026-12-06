import type { ResearchSource } from '@orakel/generator-contract';
import { useId } from 'react';

import { SECTION_HINT_CLASS, SECTION_TITLE_CLASS } from '@/components/shared/sectionText.ts';
import Alert from '@/components/ui/Alert';
import Card from '@/components/ui/Card';

// Fontes do artigo na revisão (#1177, workspace#171): as páginas que as ferramentas de busca e
// leitura do motor de fato consultaram, cada uma com título e endereço, abrindo em nova aba. Só
// quem revisa as vê; o leitor do site não. O endereço vem da web: só `http(s)` vira link, o resto
// aparece como texto. O motor fora do ar ou não configurado só tira este bloco: ele avisa, e o
// resto da revisão segue. No padrão do `ReviewCost` (Card do Ecme, `h2` de seção, lista com
// divisórias), sem `'use client'`.

/** O que a página leu do motor (ver `revisao/[id]/content-research.ts`). */
export type ReviewSourcesState =
  | { state: 'unavailable' }
  /** O motor não tem fontes registradas para este conteúdo (sem produção `article`). */
  | { state: 'none' }
  | { state: 'sources'; sources: ResearchSource[] };

const UNAVAILABLE =
  'Fontes indisponíveis: o motor de geração não respondeu ou não está configurado neste ambiente. O resto da revisão funciona normalmente.';
const NONE = 'Não há fontes registradas: este conteúdo não foi pesquisado pelo motor.';

/** Só `http:` e `https:` viram link; `javascript:` e afins ficam como texto. */
const isWebUrl = (url: string) => {
  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
};

function SourceItem({ source }: { source: ResearchSource }) {
  return (
    <li className="space-y-0.5 py-2 text-sm">
      <p className="font-semibold text-gray-900 wrap-anywhere dark:text-gray-100">{source.title}</p>
      {isWebUrl(source.url) ? (
        <a
          href={source.url}
          target="_blank"
          rel="noopener noreferrer"
          className="text-primary wrap-anywhere underline"
        >
          {source.url}
          <span className="sr-only"> (abre em nova aba)</span>
        </a>
      ) : (
        <p className="wrap-anywhere">{source.url}</p>
      )}
    </li>
  );
}

export function ReviewSources({ sources }: { sources: ReviewSourcesState }) {
  const id = useId();
  return (
    <Card>
      <section aria-labelledby={`${id}-title`} className="space-y-3">
        <h2 id={`${id}-title`} className={SECTION_TITLE_CLASS}>
          Fontes
        </h2>
        {sources.state === 'unavailable' ? (
          <Alert type="warning" showIcon duration={0}>
            <p className="text-sm">{UNAVAILABLE}</p>
          </Alert>
        ) : sources.state === 'none' ? (
          <p className={SECTION_HINT_CLASS}>{NONE}</p>
        ) : (
          <>
            <p className={SECTION_HINT_CLASS}>
              As páginas que o motor consultou na pesquisa deste artigo.
            </p>
            <ul
              aria-label="Fontes consultadas"
              className="divide-y divide-gray-200 dark:divide-gray-700"
            >
              {sources.sources.map((source, index) => (
                <SourceItem key={`${String(index)}-${source.url}`} source={source} />
              ))}
            </ul>
          </>
        )}
      </section>
    </Card>
  );
}
