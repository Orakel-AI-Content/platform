'use client';

import { REQUEST_MAX_LENGTH, type BriefSuggestionsRecipeOutput } from '@orakel/generator-contract';
import Link from 'next/link';
import { useId, useState } from 'react';

import type { PickerOption } from '@/components/forms/PickerFields';
import { GenerationDrawer, type AcceptResult } from '@/components/generation/GenerationDrawer.tsx';
import type { GenerationResult } from '@/components/generation/generationResult.ts';
import { pushSuccess } from '@/components/shared/ActionFeedback.tsx';
import type { ActionResult } from '@/components/shared/actionResult.ts';
import Alert from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import Checkbox from '@/components/ui/Checkbox';
import Input from '@/components/ui/Input';
import { Radio } from '@/components/ui/Radio';
import Select from '@/components/ui/Select';
import {
  DEFAULT_SUGGESTION_QUANTITY,
  SUGGESTION_QUANTITIES,
  isSuggestionQuantity,
  type SuggestionQuantity,
} from '@/domain/briefs/suggestions.ts';

// "Sugerir pautas" da tela Pautas (workspace#169, R3): o `GenerationDrawer` comum, com a
// quantidade (5, 10 ou 20) e a orientação antes de pedir, sem ajuste por comentário. O lote
// volta como lista marcável; a pessoa escolhe o autor das marcadas e as adiciona ao fim da fila.
// As não marcadas não vão para lugar nenhum. As ações chegam ligadas ao site pela página.

type Output = BriefSuggestionsRecipeOutput;

export type BriefSuggestionsActions = {
  suggest: (value: { quantity: number; request: string }) => Promise<GenerationResult<Output>>;
  approve: (value: { topics: string[]; authorId: number }) => Promise<ActionResult>;
};

export function BriefSuggestions({
  siteId,
  authors,
  actions,
}: {
  siteId: string;
  /** Autores do site (`readAuthors`): o autor das sugestões aprovadas. */
  authors: readonly PickerOption[];
  actions: BriefSuggestionsActions;
}) {
  const quantityLabelId = useId();
  const guidanceId = useId();
  const authorId = useId();
  const [open, setOpen] = useState(false);
  const [quantity, setQuantity] = useState<SuggestionQuantity>(DEFAULT_SUGGESTION_QUANTITY);
  const [guidance, setGuidance] = useState('');
  /** Índices das sugestões marcadas no lote aberto. */
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());
  const [author, setAuthor] = useState<number | undefined>();

  const openDrawer = () => {
    setQuantity(DEFAULT_SUGGESTION_QUANTITY);
    setGuidance('');
    setSelected(new Set());
    setAuthor(authors.length === 1 ? authors[0]?.id : undefined);
    setOpen(true);
  };

  const toggle = (index: number, checked: boolean) => {
    setSelected((current) => {
      const next = new Set(current);
      if (checked) next.add(index);
      else next.delete(index);
      return next;
    });
  };

  const accept = async (output: Output): Promise<AcceptResult> => {
    if (author === undefined) return { ok: false, message: 'Escolha o autor' };
    const topics = output.topics.filter((_, index) => selected.has(index));
    const result = await actions.approve({ topics, authorId: author });
    if (result.ok) pushSuccess(result.message);
    return result;
  };

  const inputs = (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <span id={quantityLabelId} className="font-semibold">
          Quantidade de sugestões
        </span>
        <Radio.Group
          aria-labelledby={quantityLabelId}
          value={quantity}
          onChange={(value) => {
            if (isSuggestionQuantity(value)) setQuantity(value);
          }}
        >
          {SUGGESTION_QUANTITIES.map((option) => (
            <Radio key={option} value={option} className="min-h-11">
              {option}
            </Radio>
          ))}
        </Radio.Group>
      </div>
      <div className="flex flex-col gap-2">
        <label htmlFor={guidanceId} className="font-semibold">
          Orientação (opcional)
        </label>
        <Input
          textArea
          id={guidanceId}
          rows={3}
          maxLength={REQUEST_MAX_LENGTH}
          placeholder="Ex.: temas para o outono, guias para iniciantes"
          value={guidance}
          onChange={(event) => setGuidance(event.target.value)}
        />
      </div>
    </div>
  );

  const renderOutput = (output: Output) => {
    if (output.topics.length === 0) {
      return (
        <Alert type="info" showIcon duration={0}>
          Todas as sugestões repetiam temas de pautas do site. Feche o painel e peça de novo, se
          quiser outra orientação.
        </Alert>
      );
    }
    return (
      <div className="flex flex-col gap-4">
        <p>Marque as sugestões que entram no fim da fila.</p>
        <ul className="flex flex-col gap-2" aria-label="Sugestões">
          {output.topics.map((topic, index) => (
            <li key={index}>
              <Checkbox
                checked={selected.has(index)}
                onChange={(checked) => toggle(index, checked)}
              >
                {topic}
              </Checkbox>
            </li>
          ))}
        </ul>
        {authors.length === 0 ? (
          <Alert type="warning" showIcon duration={0}>
            <p className="text-sm">
              Cadastre um autor no site antes de aprovar sugestões:{' '}
              <Link
                href={`/sites/${siteId}/autores`}
                className="font-semibold underline underline-offset-4 hover:text-primary"
              >
                Autores
              </Link>
              .
            </p>
          </Alert>
        ) : (
          <div className="flex flex-col gap-2">
            <label htmlFor={authorId} className="font-semibold">
              Autor das pautas
            </label>
            <Select<PickerOption>
              inputId={authorId}
              instanceId={authorId}
              options={authors}
              getOptionValue={(option) => String(option.id)}
              value={authors.find((option) => option.id === author) ?? null}
              onChange={(option) => setAuthor(option?.id)}
              placeholder="Escolha"
              noOptionsMessage={() => 'Nenhuma opção'}
            />
          </div>
        )}
      </div>
    );
  };

  return (
    <div>
      <Button type="button" onClick={openDrawer}>
        Sugerir pautas
      </Button>
      <GenerationDrawer<Output>
        isOpen={open}
        title="Sugerir pautas com IA"
        inputs={inputs}
        generateLabel="Pedir sugestões"
        generate={async () => {
          setSelected(new Set());
          return actions.suggest({ quantity, request: guidance });
        }}
        acceptLabel="Adicionar à fila"
        acceptDisabled={selected.size === 0 || author === undefined}
        onAccept={accept}
        onClose={() => setOpen(false)}
        renderOutput={renderOutput}
        profileHref={`/sites/${siteId}/perfil`}
      />
    </div>
  );
}
