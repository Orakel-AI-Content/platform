'use client';

import {
  EXTRA_INSTRUCTIONS_MAX_LENGTH,
  PROFILE_SECTION_MAX_LENGTH,
  ProfileSectionIdSchema,
  type ExampleRecipeOutput,
  type Profile,
  type ProfileSectionId,
} from '@orakel/generator-contract';
import { useState } from 'react';

import { GenerationDrawer } from '@/components/generation/GenerationDrawer.tsx';
import { PROFILE_SECTION_LABEL } from '@/components/generation/generationResult.ts';
import { Button } from '@/components/ui/Button';
import { FormItem } from '@/components/ui/Form';
import Input from '@/components/ui/Input';

import { adjustExampleAction, generateExampleAction, type ExampleInputs } from './actions.ts';

// Formulário de exemplo da geração assistida (#1028): o perfil por seção e a instrução extra
// são digitados aqui e vão em cada pedido; o painel comum pede, ajusta e, ao aceitar, põe o
// texto no campo. Antes de aceitar, o campo fica como estava. Nada é gravado.

const SECTIONS = ProfileSectionIdSchema.options;

type Sections = Record<ProfileSectionId, string>;

const emptySections = (): Sections =>
  Object.fromEntries(SECTIONS.map((id) => [id, ''])) as Sections;

/** Só as seções preenchidas vão no perfil; a receita decide quais faltam. */
function toProfile(sections: Sections): Profile {
  return Object.fromEntries(
    SECTIONS.filter((id) => sections[id].trim() !== '').map((id) => [id, sections[id]]),
  );
}

export function GenerationExample() {
  const [sections, setSections] = useState<Sections>(emptySections);
  const [extraInstructions, setExtraInstructions] = useState('');
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);

  const inputs = (): ExampleInputs => ({ profile: toProfile(sections), extraInstructions });

  return (
    <div className="grid gap-8 lg:grid-cols-2">
      <section aria-labelledby="perfil-de-exemplo" className="flex flex-col gap-2">
        <h2 id="perfil-de-exemplo" className="text-lg font-semibold">
          Perfil do site
        </h2>
        {SECTIONS.map((id) => (
          <FormItem key={id} label={PROFILE_SECTION_LABEL[id]}>
            <Input
              textArea
              rows={2}
              maxLength={PROFILE_SECTION_MAX_LENGTH}
              value={sections[id]}
              onChange={(event) => {
                const { value } = event.target;
                setSections((current) => ({ ...current, [id]: value }));
              }}
            />
          </FormItem>
        ))}
        <FormItem label="Instrução extra">
          <Input
            textArea
            rows={2}
            maxLength={EXTRA_INSTRUCTIONS_MAX_LENGTH}
            value={extraInstructions}
            onChange={(event) => setExtraInstructions(event.target.value)}
          />
        </FormItem>
      </section>

      <section aria-labelledby="formulario-de-exemplo" className="flex flex-col gap-2">
        <h2 id="formulario-de-exemplo" className="text-lg font-semibold">
          Formulário de exemplo
        </h2>
        <FormItem label="Apresentação do site">
          <Input textArea rows={5} value={text} onChange={(event) => setText(event.target.value)} />
        </FormItem>
        <div>
          <Button type="button" variant="solid" onClick={() => setOpen(true)}>
            Gerar com IA
          </Button>
        </div>
      </section>

      <GenerationDrawer<ExampleRecipeOutput>
        isOpen={open}
        title="Gerar apresentação do site"
        generate={() => generateExampleAction(inputs())}
        adjust={(request) => adjustExampleAction(inputs(), request)}
        onAccept={(output) => setText(output.text)}
        onClose={() => setOpen(false)}
        renderOutput={(output) => <p className="whitespace-pre-wrap">{output.text}</p>}
      />
    </div>
  );
}
