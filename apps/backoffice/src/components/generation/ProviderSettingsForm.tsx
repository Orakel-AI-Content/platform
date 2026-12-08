'use client';

import {
  IMAGE_SETTINGS_PROVIDERS,
  SETTINGS_PROVIDERS,
  type CatalogModel,
  type ImageCatalogModel,
  type ImageChoice,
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
import type { ProviderFormOptions } from '@/domain/generation/provider-settings.ts';

import { formatUsd } from './generationCost.ts';

// Formulário da configuração do provedor de IA (workspace#200), no `SchemaForm` em cartão, abaixo
// da configuração em vigor: provedor, modelo padrão e uma linha por receita, em listas fechadas
// que vêm do motor. As listas de modelo são as do provedor escolhido, e trocá-lo esvazia os
// modelos. As Server Actions só delegam ao domínio; a regra da escolha é do motor, e a recusa
// dele volta no resumo. "Testar" usa o provedor e o modelo padrão do formulário, ainda não salvos.
// O grupo "Imagem" (workspace#205) tem provedor e modelo próprios, com os mesmos dois campos, e é
// opcional: sem provedor de imagem, salvar envia só o texto e o motor mantém a imagem como está.
// Trocar o provedor de texto não mexe no modelo de imagem, nem o contrário.

/**
 * A escolha enviada: receita sem modelo fica fora do mapa (usa o padrão), e `image` só vai
 * quando a pessoa escolheu o provedor e o modelo de imagem.
 */
export type ProviderFormChoice = {
  provider: SettingsProvider;
  defaultModel: string;
  recipeModels: Record<string, string>;
  image?: ImageChoice;
};

export const NO_PRICE = 'sem preço cadastrado';
export const UNKNOWN_COST_WARNING =
  'Sem preço cadastrado: o custo das gerações com este modelo ficará como desconhecido.';
const IMAGE_NEEDS_MODEL = 'Escolha o modelo de imagem';
const TEST_NEEDS_CHOICE = 'Escolha o provedor e o modelo padrão antes de testar.';

/** "entrada US$ 3,00 · saída US$ 15,00 por milhão de tokens", ou "sem preço cadastrado". */
export function priceText(price: CatalogModel['price']): string {
  if (price === null) return NO_PRICE;
  return `entrada ${formatUsd(price.inputUsdPerMillion)} · saída ${formatUsd(price.outputUsdPerMillion)} por milhão de tokens`;
}

/** "US$ 0,04 por imagem", ou "sem preço cadastrado". */
export function imagePriceText(price: ImageCatalogModel['price']): string {
  return price === null ? NO_PRICE : `${formatUsd(price.usdPerImage)} por imagem`;
}

type Choice = { value: string; label: string; isDisabled?: boolean };

/** O que os dois campos leem de um provedor, de texto ou de imagem. */
type ProviderOption = { id: string; label: string; available: boolean };
type ProviderModels<Price> = {
  id: string;
  models: readonly { id: string; price: Price | null }[];
};

/** Provedor: o sem chave aparece desabilitado, com o motivo; trocar esvazia os modelos. */
function ProviderSelect({
  name,
  value,
  onChange,
  required,
  ref,
  providers,
  modelPaths,
}: FieldProps & { providers: readonly ProviderOption[]; modelPaths: readonly string[] }) {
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

/**
 * Modelo, na lista do provedor escolhido em `providerPath`, com o preço ao lado; sem preço, o
 * aviso de custo. Campo opcional do schema pode ser limpo e cai no modelo padrão, a não ser com
 * `mustChoose` (o modelo de imagem, que não tem padrão).
 */
function ModelSelect<Price>({
  name,
  value,
  onChange,
  required,
  ref,
  providers,
  providerPath,
  price: text,
  mustChoose = false,
}: FieldProps & {
  providers: readonly ProviderModels<Price>[];
  providerPath: string;
  price: (price: Price | null) => string;
  mustChoose?: boolean;
}) {
  const provider: unknown = useWatch({ name: providerPath });
  const models = providers.find(({ id }) => id === provider)?.models ?? [];
  const choices: Choice[] = models.map(({ id, price }) => ({
    value: id,
    label: `${id} (${text(price)})`,
  }));
  const choose = required || mustChoose;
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
        isClearable={!choose}
        placeholder={choose ? 'Escolha' : 'Usar o modelo padrão'}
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
  const { recipes, providers, imageProviders, defaults } = options;
  const form = useMemo(() => {
    const recipePaths = recipes.map(({ id }) => `recipeModels.${id}`);
    const model: FieldRenderer = (props) => (
      <ModelSelect {...props} providers={providers} providerPath="provider" price={priceText} />
    );
    const provider: FieldRenderer = (props) => (
      <ProviderSelect
        {...props}
        providers={providers}
        modelPaths={['defaultModel', ...recipePaths]}
      />
    );
    const imageProvider: FieldRenderer = (props) => (
      <ProviderSelect {...props} providers={imageProviders} modelPaths={['image.model']} />
    );
    const imageModel: FieldRenderer = (props) => (
      <ModelSelect
        {...props}
        providers={imageProviders}
        providerPath="image.provider"
        price={imagePriceText}
        mustChoose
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
        // Opcional como par: sem provedor, a imagem fica como está; com provedor, exige o modelo.
        image: z
          .object({
            provider: z.enum(IMAGE_SETTINGS_PROVIDERS).nullable(),
            model: z.string().optional(),
          })
          .superRefine(({ provider, model }, ctx) => {
            if (provider !== null && (model === undefined || model === '')) {
              ctx.addIssue({ code: 'custom', path: ['model'], message: IMAGE_NEEDS_MODEL });
            }
          }),
      }),
      labels: {
        provider: 'Provedor',
        defaultModel: 'Modelo padrão',
        recipeModels: 'Modelo por tipo de texto',
        ...Object.fromEntries(recipes.map(({ id, label }) => [`recipeModels.${id}`, label])),
        image: 'Imagem',
        'image.provider': 'Provedor de imagem',
        'image.model': 'Modelo de imagem',
      },
      fields: {
        provider,
        defaultModel: model,
        ...Object.fromEntries(recipePaths.map((path) => [path, model])),
        'image.provider': imageProvider,
        'image.model': imageModel,
      },
      sideBySide: [['provider', 'defaultModel'], ...pairs, ['image.provider', 'image.model']],
    };
  }, [recipes, providers, imageProviders]);

  return (
    <SchemaForm
      schema={form.schema}
      defaultValues={defaults}
      labels={form.labels}
      hints={{
        defaultModel: 'Vale para todo tipo de texto sem modelo próprio.',
        'image.provider': 'Sem escolha, a imagem continua como está em vigor.',
      }}
      fields={form.fields}
      sideBySide={form.sideBySide}
      card={{
        intro: (
          <div>
            <h2 className="mb-1 text-lg font-semibold">Alterar a configuração</h2>
            <p>
              A escolha salva vale para as próximas gerações de todos os sites. Tipo de texto sem
              modelo usa o modelo padrão. A imagem tem provedor e modelo próprios.
            </p>
          </div>
        ),
        actions: ({ pending, run }) => <TestButton pending={pending} run={run} test={test} />,
      }}
      submitLabel="Salvar"
      onSubmit={async ({ provider, defaultModel, recipeModels, image }) => {
        const chosen: Record<string, string> = {};
        for (const [id, model] of Object.entries(recipeModels)) {
          if (model !== undefined && model !== '') chosen[id] = model;
        }
        const result = await save({
          provider,
          defaultModel,
          recipeModels: chosen,
          ...(image.provider !== null && image.model !== undefined && image.model !== ''
            ? { image: { provider: image.provider, model: image.model } }
            : {}),
        });
        return result.ok ? { success: result.message } : [{ path: [], message: result.message }];
      }}
    />
  );
}
