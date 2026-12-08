'use client';

import {
  SETTINGS_PROVIDERS,
  type CatalogModel,
  type SettingsProvider,
} from '@orakel/generator-contract';
import { useMemo } from 'react';
import { useFormContext, useWatch } from 'react-hook-form';
import type { SelectInstance } from 'react-select';
import * as z from 'zod';

import {
  SchemaForm,
  selectInFormItem,
  type FieldProps,
  type FieldRenderer,
  type SubmitOutcome,
} from '@/components/forms/SchemaForm';
import type { ActionResult } from '@/components/shared/actionResult.ts';
import Button from '@/components/ui/Button';
import Select from '@/components/ui/Select';
import type {
  ProviderFormOptions,
  ProviderFormProvider,
} from '@/domain/generation/provider-settings.ts';

import { formatUsd } from './generationCost.ts';

// Formulário da configuração do provedor de IA (workspace#200), no `SchemaForm` em cartão, abaixo
// da configuração em vigor: provedor, modelo padrão e uma linha por receita, em listas fechadas
// que vêm do motor. As listas de modelo são as do provedor escolhido, e trocá-lo esvazia os
// modelos. As Server Actions só delegam ao domínio; a regra da escolha é do motor, e a recusa
// dele volta no resumo. "Testar" usa o provedor e o modelo padrão do formulário, ainda não salvos.

/** A escolha enviada: receita sem modelo fica fora do mapa (usa o padrão). */
export type ProviderFormChoice = {
  provider: SettingsProvider;
  defaultModel: string;
  recipeModels: Record<string, string>;
};

export const NO_PRICE = 'sem preço cadastrado';
export const UNKNOWN_COST_WARNING =
  'Sem preço cadastrado: o custo das gerações com este modelo ficará como desconhecido.';
const TEST_NEEDS_CHOICE = 'Escolha o provedor e o modelo padrão antes de testar.';

/** "entrada US$ 3,00 · saída US$ 15,00 por milhão de tokens", ou "sem preço cadastrado". */
export function priceText(price: CatalogModel['price']): string {
  if (price === null) return NO_PRICE;
  return `entrada ${formatUsd(price.inputUsdPerMillion)} · saída ${formatUsd(price.outputUsdPerMillion)} por milhão de tokens`;
}

type Choice = { value: string; label: string; isDisabled?: boolean };

/** Provedor: o sem chave aparece desabilitado, com o motivo; trocar esvazia os modelos. */
function ProviderSelect({
  name,
  value,
  onChange,
  required,
  ref,
  providers,
  modelPaths,
}: FieldProps & { providers: readonly ProviderFormProvider[]; modelPaths: readonly string[] }) {
  const { setValue, clearErrors } = useFormContext();
  const choices: Choice[] = providers.map(({ id, label, available }) => ({
    value: id,
    label: available ? label : `${label} (sem chave)`,
    isDisabled: !available,
  }));
  return (
    <Select<Choice>
      // O foco do erro (inclusive do servidor) cai no campo de texto do combobox.
      field={{ ref: (select: SelectInstance | null) => ref(select?.inputRef ?? null) }}
      name={name}
      options={choices}
      value={choices.find((choice) => choice.value === value) ?? null}
      onChange={(choice) => {
        if (choice?.value === value) return;
        onChange(choice?.value ?? null);
        // Os modelos são sempre do provedor escolhido: os do anterior não valem mais.
        for (const path of modelPaths) setValue(path, '', { shouldDirty: true });
        clearErrors([...modelPaths]);
      }}
      required={required}
      placeholder="Escolha"
      components={selectInFormItem}
    />
  );
}

/** Modelo, na lista do provedor escolhido, com o preço ao lado; sem preço, o aviso de custo. */
function ModelSelect({
  name,
  value,
  onChange,
  required,
  ref,
  providers,
}: FieldProps & { providers: readonly ProviderFormProvider[] }) {
  const provider: unknown = useWatch({ name: 'provider' });
  const models = providers.find(({ id }) => id === provider)?.models ?? [];
  const choices: Choice[] = models.map(({ id, price }) => ({
    value: id,
    label: `${id} (${priceText(price)})`,
  }));
  const selected = models.find(({ id }) => id === value);
  return (
    <>
      <Select<Choice>
        // O foco do erro (inclusive do servidor) cai no campo de texto do combobox.
        field={{ ref: (select: SelectInstance | null) => ref(select?.inputRef ?? null) }}
        name={name}
        options={choices}
        value={choices.find((choice) => choice.value === value) ?? null}
        onChange={(choice) => onChange(choice?.value ?? '')}
        required={required}
        isClearable={!required}
        placeholder={required ? 'Escolha' : 'Usar o modelo padrão'}
        noOptionsMessage={() => 'Escolha um provedor com modelos'}
        components={selectInFormItem}
      />
      {selected?.price === null && <p className="mt-2 text-sm">{UNKNOWN_COST_WARNING}</p>}
    </>
  );
}

/** "Testar": chamada real com o provedor e o modelo padrão do formulário, sem salvar. */
function TestButton({
  pending,
  run,
  test,
}: {
  pending: boolean;
  run: (action: () => Promise<SubmitOutcome>) => void;
  test: (choice: { provider: SettingsProvider; model: string }) => Promise<ActionResult>;
}) {
  const { getValues } = useFormContext();
  return (
    <Button
      type="button"
      disabled={pending}
      onClick={() =>
        run(async () => {
          const provider = SETTINGS_PROVIDERS.find((id) => id === getValues('provider'));
          const model: unknown = getValues('defaultModel');
          if (provider === undefined || typeof model !== 'string' || model === '') {
            return [{ path: [], message: TEST_NEEDS_CHOICE }];
          }
          const result = await test({ provider, model });
          return result.ok ? { success: result.message } : [{ path: [], message: result.message }];
        })
      }
    >
      Testar
    </Button>
  );
}

export function ProviderSettingsForm({
  options,
  save,
  test,
}: {
  options: ProviderFormOptions;
  save: (choice: ProviderFormChoice) => Promise<ActionResult>;
  test: (choice: { provider: SettingsProvider; model: string }) => Promise<ActionResult>;
}) {
  const { recipes, providers, defaults } = options;
  const form = useMemo(() => {
    const recipePaths = recipes.map(({ id }) => `recipeModels.${id}`);
    const model: FieldRenderer = (props) => <ModelSelect {...props} providers={providers} />;
    const provider: FieldRenderer = (props) => (
      <ProviderSelect
        {...props}
        providers={providers}
        modelPaths={['defaultModel', ...recipePaths]}
      />
    );
    const pairs: string[][] = [];
    for (let i = 0; i < recipePaths.length; i += 2) pairs.push(recipePaths.slice(i, i + 2));
    return {
      schema: z.object({
        provider: z.enum(SETTINGS_PROVIDERS, { error: 'Escolha o provedor' }),
        defaultModel: z
          .string({ error: 'Escolha o modelo padrão' })
          .min(1, 'Escolha o modelo padrão'),
        recipeModels: z.object(
          Object.fromEntries(recipes.map(({ id }) => [id, z.string().optional()])),
        ),
      }),
      labels: {
        provider: 'Provedor',
        defaultModel: 'Modelo padrão',
        recipeModels: 'Modelo por tipo de texto',
        ...Object.fromEntries(recipes.map(({ id, label }) => [`recipeModels.${id}`, label])),
      },
      fields: {
        provider,
        defaultModel: model,
        ...Object.fromEntries(recipePaths.map((path) => [path, model])),
      },
      sideBySide: [['provider', 'defaultModel'], ...pairs],
    };
  }, [recipes, providers]);

  return (
    <SchemaForm
      schema={form.schema}
      defaultValues={defaults}
      labels={form.labels}
      hints={{
        defaultModel: 'Vale para todo tipo de texto sem modelo próprio.',
      }}
      fields={form.fields}
      sideBySide={form.sideBySide}
      card={{
        intro: (
          <div>
            <h2 className="mb-1 text-lg font-semibold">Alterar a configuração</h2>
            <p>
              A escolha salva vale para as próximas gerações de todos os sites. Tipo de texto sem
              modelo usa o modelo padrão.
            </p>
          </div>
        ),
        actions: ({ pending, run }) => <TestButton pending={pending} run={run} test={test} />,
      }}
      submitLabel="Salvar"
      onSubmit={async ({ provider, defaultModel, recipeModels }) => {
        const chosen: Record<string, string> = {};
        for (const [id, model] of Object.entries(recipeModels)) {
          if (model !== undefined && model !== '') chosen[id] = model;
        }
        const result = await save({ provider, defaultModel, recipeModels: chosen });
        return result.ok ? { success: result.message } : [{ path: [], message: result.message }];
      }}
    />
  );
}
