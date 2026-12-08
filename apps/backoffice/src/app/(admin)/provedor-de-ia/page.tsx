import { currentActor } from '@/auth/request-actor.ts';
import { ProviderSettingsForm } from '@/components/generation/ProviderSettingsForm';
import { ProviderSettingsView } from '@/components/generation/ProviderSettingsView';
import { backToSites, ForbiddenScreen } from '@/components/shared/ForbiddenScreen';
import Alert from '@/components/ui/Alert';
import {
  providerFormOptions,
  readProviderSettings,
} from '@/domain/generation/provider-settings.ts';
import { getEnv } from '@/env.ts';

import { saveProviderSettingsAction, testProviderChoiceAction } from './actions.ts';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Provedor de IA' };

/** Cliente do motor, ou nulo quando ele não está configurado neste ambiente. */
function generatorOptions() {
  const { GENERATOR_SERVICE_URL: baseUrl, GENERATOR_SERVICE_TOKEN: token } = getEnv();
  return baseUrl === undefined || token === undefined ? null : { baseUrl, token };
}

/**
 * Configuração do provedor de IA (workspace#200): vale para todos os sites e só o `admin` a vê
 * (`generation.configure`, conferida no domínio antes de chamar o motor). Tela global, fora de
 * `/sites/[site]`, no padrão de `/releases`: a configuração em vigor em cima e, abaixo, o
 * formulário que escolhe, testa e salva. Salvar revalida a rota, e a parte de cima passa a
 * mostrar a escolha nova, com quem salvou e a hora. Com o motor fora do ar ou não configurado,
 * o título fica e o aviso ocupa o lugar dos dois, como na tela de custo.
 */
export default async function ProviderSettingsPage() {
  const actor = await currentActor();
  if (!actor.ok) return null;
  const read = await readProviderSettings(actor.value, generatorOptions());
  if (read.status === 'forbidden') {
    return <ForbiddenScreen action="generation.configure" back={backToSites} />;
  }
  return (
    <section aria-labelledby="provider-settings-title" className="list-width space-y-4">
      <div>
        <h1
          id="provider-settings-title"
          className="mb-1 text-2xl font-bold text-gray-900 dark:text-gray-100"
        >
          Provedor de IA
        </h1>
        <p>O provedor e os modelos que a geração usa em todos os sites.</p>
      </div>
      {read.status === 'unavailable' ? (
        <Alert type="warning" showIcon duration={0} title="Configuração indisponível">
          O motor de geração não respondeu, então a configuração do provedor de IA não pôde ser
          lida. Tente de novo em alguns minutos.
        </Alert>
      ) : (
        <>
          <ProviderSettingsView settings={read.settings} />
          <ProviderSettingsForm
            options={providerFormOptions(read.settings)}
            save={saveProviderSettingsAction}
            test={testProviderChoiceAction}
          />
        </>
      )}
    </section>
  );
}
