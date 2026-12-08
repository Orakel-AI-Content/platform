// Configuração do provedor de IA em vigor (workspace#200), só leitura: a escolha e a origem, o
// modelo de cada tipo de texto e a disponibilidade de cada provedor, nos cartões e na lista de
// dados (`InfoList`) já portados do Ecme. Sem estado: serve ao Server Component da página. A
// resposta do motor nunca leva chave de provedor; aqui só aparecem nomes e modelos.
import { InfoField, InfoList } from '@/components/shared/InfoList';
import { formatDateTime } from '@/components/shared/siteLabels.ts';
import { StateTag } from '@/components/sites/SiteStatus';
import Card from '@/components/ui/Card';
import { PROVIDER_LABEL, recipeLabel } from '@/domain/generation/provider-settings.ts';
import type { SettingsResponse } from '@orakel/generator-contract';

/**
 * Fuso de "alterado em": a configuração é da instalação, não de um site, então a data aparece no
 * fuso da operação, como a das releases.
 */
export const PROVIDER_SETTINGS_TIME_ZONE = 'America/Sao_Paulo';

export function ProviderSettingsView({ settings }: { settings: SettingsResponse }) {
  const { current, providers } = settings;
  const recipes = Object.entries(current.recipeModels).sort(([a], [b]) => a.localeCompare(b));
  return (
    <div className="flex flex-col gap-4">
      <Card>
        <h2 id="provider-settings-current" className="mb-4 text-lg font-semibold">
          Configuração em vigor
        </h2>
        <InfoList className="sm:grid-cols-2">
          <InfoField label="Origem">
            {current.origin === 'saved' ? 'Configuração salva' : 'Configuração da instalação'}
          </InfoField>
          <InfoField label="Provedor">{PROVIDER_LABEL[current.provider]}</InfoField>
          <InfoField label="Modelo padrão">{current.defaultModel}</InfoField>
          {current.origin === 'saved' && (
            <InfoField label="Alterado por último">
              {current.savedBy} em{' '}
              {formatDateTime(new Date(current.savedAt), PROVIDER_SETTINGS_TIME_ZONE)}
            </InfoField>
          )}
        </InfoList>
        {current.origin === 'installation' && (
          <p className="mt-4 text-sm">
            Ninguém salvou uma configuração ainda: valem o provedor e os modelos definidos na
            instalação do motor.
          </p>
        )}
      </Card>
      <Card>
        <h2 id="provider-settings-recipes" className="mb-4 text-lg font-semibold">
          Modelo por tipo de texto
        </h2>
        {recipes.length === 0 ? (
          <p>Todos os tipos de texto usam o modelo padrão.</p>
        ) : (
          <>
            <InfoList className="sm:grid-cols-2">
              {recipes.map(([recipeId, model]) => (
                <InfoField key={recipeId} label={recipeLabel(recipeId)}>
                  {model}
                </InfoField>
              ))}
            </InfoList>
            <p className="mt-4 text-sm">Os demais tipos de texto usam o modelo padrão.</p>
          </>
        )}
      </Card>
      <Card>
        <h2 id="provider-settings-providers" className="mb-4 text-lg font-semibold">
          Provedores
        </h2>
        <ul aria-labelledby="provider-settings-providers" className="space-y-2">
          {providers.map((provider) => (
            <li key={provider.id} className="flex flex-wrap items-center justify-between gap-2">
              <span>{PROVIDER_LABEL[provider.id]}</span>
              <StateTag color={provider.available ? 'bg-success' : 'bg-gray-400'}>
                {provider.available ? 'Disponível' : 'Sem chave'}
              </StateTag>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
