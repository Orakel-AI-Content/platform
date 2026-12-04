import { ExtraInstructionsForm } from '@/components/generation/ExtraInstructionsForm';
import { noRead } from '@/components/shared/ForbiddenScreen';
import { PageHeader } from '@/components/shared/PageHeader';
import { siteTrail } from '@/components/shared/trail.ts';
import {
  EXTRA_INSTRUCTION_KINDS,
  getExtraInstructions,
  type ExtraInstructionKind,
} from '@/domain/generation/extra-instructions.ts';

import { saveExtraInstructionsAction } from '../editorial-actions.ts';
import { noWrite, sitePageContext } from '../editorial-page.tsx';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Instruções extras' };

/**
 * Instruções extras do site por tipo de texto (workspace#166, R1). Só com content.write; tipo
 * sem instrução abre vazio. Salvar grava os cinco tipos de uma vez (domínio); elas não vão para
 * o site, então não há mudança pendente.
 */
export default async function ExtraInstructionsPage({
  params,
}: {
  params: Promise<{ site: string }>;
}) {
  const { site: siteId } = await params;
  const context = await sitePageContext(siteId);
  if (!context.ok) return context.render;
  const { actor, db, site, canWrite } = context.value;
  if (!canWrite) return noWrite(site);
  const saved = await getExtraInstructions(db, actor, site.id);
  if (!saved.ok) return noRead;
  const defaultValues = Object.fromEntries(
    EXTRA_INSTRUCTION_KINDS.map((kind) => [kind, saved.value[kind]?.body ?? '']),
  ) as Record<ExtraInstructionKind, string>;

  return (
    <section aria-labelledby="extra-instructions-title" className="space-y-4">
      {/* A largura fica na coluna do formulário: a barra de ações encosta nas bordas do main. */}
      <div className="form-width space-y-4">
        <PageHeader
          id="extra-instructions-title"
          trail={siteTrail(site, 'Instruções extras')}
          title="Instruções extras"
        />
        <p className="text-sm">
          Orientações próprias deste site para cada tipo de texto. Elas se somam às instruções de
          base da geração e valem a partir da próxima geração.
        </p>
      </div>
      <ExtraInstructionsForm
        defaultValues={defaultValues}
        backHref={`/sites/${site.id}`}
        contentClassName="form-width"
        action={saveExtraInstructionsAction.bind(null, site.id)}
      />
    </section>
  );
}
