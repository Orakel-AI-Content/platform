// Armazenamento da configuração em memória, só para os testes unitários (pnpm test roda sem
// Postgres). O do Postgres é testado em test/contract/settings.contract.test.ts.
import type { SavedSettings, SettingsStore, SettingsToSave } from '../settings.ts';

export type MemorySettingsStore = SettingsStore & {
  /** O que está gravado; `null` enquanto ninguém salvou. */
  readonly saved: SavedSettings | null;
  /** Quantas vezes `save` foi chamado. */
  readonly saves: number;
};

/** `initial` sem `image` é a linha gravada sem escolha de imagem. */
export function memorySettingsStore(initial: SettingsToSave | null = null): MemorySettingsStore {
  let saved: SavedSettings | null =
    initial === null ? null : structuredClone({ ...initial, image: initial.image ?? null });
  let saves = 0;
  return {
    get saved() {
      return saved;
    },
    get saves() {
      return saves;
    },
    read() {
      return Promise.resolve(saved === null ? null : structuredClone(saved));
    },
    save({ image, ...text }) {
      saves += 1;
      // Como no Postgres: sem `image`, a escolha de imagem já salva continua como está.
      saved = structuredClone({ ...text, image: image ?? saved?.image ?? null });
      return Promise.resolve(structuredClone(saved));
    },
  };
}
