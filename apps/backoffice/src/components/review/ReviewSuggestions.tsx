'use client';

import type { TaxonomySuggestion } from '@orakel/generator-contract';
import { useId, useState } from 'react';

import { ActionAlert, useActionResult } from '@/components/shared/ActionFeedback.tsx';
import type { ActionResult } from '@/components/shared/actionResult.ts';
import { SECTION_HINT_CLASS, SECTION_TITLE_CLASS } from '@/components/shared/sectionText.ts';
import { TAXONOMY_KIND_LABEL } from '@/components/shared/siteLabels.ts';
import Alert from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import Card from '@/components/ui/Card';

// Categorias e tags sugeridas na revisão (#1178, workspace#171): a produção do artigo propõe
// taxonomias que o site ainda não tem, e nada é criado sem quem revisa aceitar. No molde do
// `ReviewCost` (Card do Ecme, `h2` de seção, lista com divisórias). Aceitar cria a taxonomia (ou
// aplica a existente de mesmo tipo e nome) e grava a correção em revisão; a página remonta na
// versão nova, sem a sugestão aceita. Sem `accept` (sem `content.amend` ou versão fora de
// revisão), a lista só informa. O motor fora do ar só tira este bloco: ele avisa.

/** O que a página leu do motor, já sem as sugestões aplicadas à versão. */
export type ReviewSuggestionsState =
  { state: 'unavailable' } | { state: 'suggestions'; suggestions: TaxonomySuggestion[] };

const UNAVAILABLE =
  'Sugestões indisponíveis: o motor de geração não respondeu ou não está configurado neste ambiente. O resto da revisão funciona normalmente.';
const NONE = 'Não há categoria nem tag sugerida pela produção para este artigo.';

const keyOf = (suggestion: TaxonomySuggestion) => `${suggestion.kind}:${suggestion.name}`;

export function ReviewSuggestions({
  suggestions,
  accept,
}: {
  suggestions: ReviewSuggestionsState;
  accept?: (suggestion: TaxonomySuggestion) => Promise<ActionResult>;
}) {
  const id = useId();
  const { pending, error, run } = useActionResult();
  const [accepting, setAccepting] = useState<string | null>(null);

  return (
    <Card>
      <section aria-labelledby={`${id}-title`} className="space-y-3">
        <h2 id={`${id}-title`} className={SECTION_TITLE_CLASS}>
          Categorias e tags sugeridas
        </h2>
        {suggestions.state === 'unavailable' ? (
          <Alert type="warning" showIcon duration={0}>
            <p className="text-sm">{UNAVAILABLE}</p>
          </Alert>
        ) : suggestions.suggestions.length === 0 ? (
          <p className={SECTION_HINT_CLASS}>{NONE}</p>
        ) : (
          <>
            <p className={SECTION_HINT_CLASS}>
              {accept === undefined
                ? 'A produção propôs estas taxonomias, que o site ainda não tem. Aceitar exige poder corrigir o artigo em revisão.'
                : 'A produção propôs estas taxonomias, que o site ainda não tem. Aceitar cria a taxonomia (ou usa a de mesmo nome) e a aplica ao artigo numa correção.'}
            </p>
            <ul aria-label="Sugestões" className="divide-y divide-gray-200 dark:divide-gray-700">
              {suggestions.suggestions.map((suggestion) => {
                const key = keyOf(suggestion);
                const kind = TAXONOMY_KIND_LABEL[suggestion.kind];
                return (
                  <li key={key} className="flex items-center gap-2 py-2 text-sm">
                    <span className="flex-1 font-semibold text-gray-900 wrap-anywhere dark:text-gray-100">
                      {suggestion.name}
                    </span>
                    <span className="shrink-0">{kind}</span>
                    {accept !== undefined && (
                      <Button
                        type="button"
                        size="sm"
                        loading={pending && accepting === key}
                        disabled={pending && accepting !== key}
                        aria-label={`Aceitar ${kind.toLowerCase()} “${suggestion.name}”`}
                        onClick={() => {
                          setAccepting(key);
                          run(() => accept(suggestion));
                        }}
                      >
                        Aceitar
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
            <ActionAlert error={error} />
          </>
        )}
      </section>
    </Card>
  );
}
