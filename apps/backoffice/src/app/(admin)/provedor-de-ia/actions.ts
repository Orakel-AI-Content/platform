'use server';

import {
  ImageChoiceSchema,
  SettingsModelSchema,
  SettingsProviderSchema,
} from '@orakel/generator-contract';
import { revalidatePath } from 'next/cache';
import * as z from 'zod';

import { currentActor } from '@/auth/request-actor.ts';
import type { ActionResult } from '@/components/shared/actionResult.ts';
import {
  PROVIDER_LABEL,
  saveProviderSettings,
  testProviderChoice,
  type ProviderChoiceTest,
} from '@/domain/generation/provider-settings.ts';
import { getEnv } from '@/env.ts';

// Ações da tela do provedor de IA (workspace#200): exigem sessão, conferem o formato do que chega
// do navegador e delegam ao domínio, que confere a permissão (`generation.configure`) antes de
// chamar o motor. Os textos são daqui: a mensagem do cliente do motor e a do provedor não chegam
// à tela, e quem salvou é o e-mail da sessão, que o domínio envia.

const NO_SESSION = 'Sessão inválida; entre de novo.';
const FORBIDDEN = 'Só o administrador pode configurar o provedor de IA.';
const UNAVAILABLE = 'O motor de geração não respondeu. Tente de novo em alguns minutos.';
const INVALID_CHOICE = 'Escolha um provedor com chave e modelos da lista dele.';

/**
 * A escolha como o formulário a envia; receita sem modelo vem ausente ou vazia, e a escolha de
 * imagem (workspace#205) vem ausente quando a pessoa não escolheu um provedor de imagem.
 */
const SaveInputSchema = z.object({
  provider: SettingsProviderSchema,
  defaultModel: SettingsModelSchema,
  recipeModels: z.record(z.string().min(1).max(100), z.string().max(200).optional()),
  image: ImageChoiceSchema.optional(),
});

const TestInputSchema = z.object({ provider: SettingsProviderSchema, model: SettingsModelSchema });

/** Cliente do motor, ou nulo quando ele não está configurado neste ambiente. */
function generatorOptions() {
  const { GENERATOR_SERVICE_URL: baseUrl, GENERATOR_SERVICE_TOKEN: token } = getEnv();
  return baseUrl === undefined || token === undefined ? null : { baseUrl, token };
}

/**
 * "Salvar": grava no motor a escolha de texto e, se veio, a de imagem, numa chamada só, e
 * revalida a tela, que passa a mostrá-las como em vigor, com quem salvou e a hora. A recusa do
 * motor (provedor sem chave, modelo fora da lista) não grava nada.
 */
export async function saveProviderSettingsAction(input: unknown): Promise<ActionResult> {
  const actor = await currentActor();
  if (!actor.ok) return { ok: false, message: NO_SESSION };
  const choice = SaveInputSchema.safeParse(input);
  if (!choice.success) return { ok: false, message: INVALID_CHOICE };
  const result = await saveProviderSettings(actor.value, generatorOptions(), choice.data);
  switch (result.status) {
    case 'forbidden':
      return { ok: false, message: FORBIDDEN };
    case 'unavailable':
      return { ok: false, message: UNAVAILABLE };
    case 'refused':
      return { ok: false, message: `Nada foi salvo. ${INVALID_CHOICE}` };
    case 'ok':
      revalidatePath('/provedor-de-ia');
      return { ok: true, message: 'Configuração do provedor de IA salva.' };
  }
}

function testMessage(result: Exclude<ProviderChoiceTest, { status: 'ok' }>, provider: string) {
  switch (result.status) {
    case 'forbidden':
      return FORBIDDEN;
    case 'unavailable':
      return UNAVAILABLE;
    case 'invalid':
      return INVALID_CHOICE;
    case 'not_available':
      return `O teste falhou: ${provider} está sem chave nesta instalação.`;
    case 'timeout':
      return `O teste falhou: ${provider} não respondeu no prazo.`;
    case 'rejected':
      return result.providerStatus === null
        ? `O teste falhou: ${provider} recusou a chamada.`
        : `O teste falhou: ${provider} recusou a chamada (HTTP ${String(result.providerStatus)}).`;
  }
}

/**
 * "Testar": chamada real com o provedor e o modelo do formulário, ainda não salvos. Nada é
 * gravado. A falha diz a razão (sem chave, provedor recusou, sem resposta), nunca a mensagem do
 * provedor.
 */
export async function testProviderChoiceAction(input: unknown): Promise<ActionResult> {
  const actor = await currentActor();
  if (!actor.ok) return { ok: false, message: NO_SESSION };
  const choice = TestInputSchema.safeParse(input);
  if (!choice.success) return { ok: false, message: INVALID_CHOICE };
  const result = await testProviderChoice(actor.value, generatorOptions(), choice.data);
  if (result.status === 'ok') {
    return { ok: true, message: `Teste concluído: ${result.model} respondeu.` };
  }
  return { ok: false, message: testMessage(result, PROVIDER_LABEL[choice.data.provider]) };
}
