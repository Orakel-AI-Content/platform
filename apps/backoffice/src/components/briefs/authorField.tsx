'use client';

import type { SelectInstance } from 'react-select';

import type { PickerOption } from '@/components/forms/PickerFields';
import { selectInFormItem, type FieldProps } from '@/components/forms/SchemaForm';
import Select from '@/components/ui/Select';

/** Autor da pauta no `Select` do Ecme (um só), como o enum do `SchemaForm`. */
export function authorField(options: readonly PickerOption[]) {
  function AuthorField({ name, value, onChange, required, ref }: FieldProps) {
    return (
      <Select<PickerOption>
        // O foco do erro (inclusive do servidor) cai no campo de texto do combobox.
        field={{
          ref: (select: SelectInstance<PickerOption> | null) => ref(select?.inputRef ?? null),
        }}
        name={name}
        options={options}
        getOptionValue={(option) => String(option.id)}
        value={options.find((option) => option.id === value) ?? null}
        onChange={(option) => onChange(option?.id)}
        required={required}
        placeholder="Escolha"
        noOptionsMessage={() => 'Nenhuma opção'}
        components={selectInFormItem}
      />
    );
  }
  return AuthorField;
}
