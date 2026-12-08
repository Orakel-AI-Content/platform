// Armazenamento da configuração em memória, só para os testes unitários (pnpm test roda sem
// Postgres). O do Postgres é testado em test/contract/settings.contract.test.ts.
import type { SavedSettings, SettingsStore } from '../settings.ts';

export type MemorySettingsStore = SettingsStore & {
  /** O que está gravado; `null` enquanto ninguém salvou. */
  readonly saved: SavedSettings | null;
  /** Quantas vezes `save` foi chamado. */
  readonly saves: number;
};

export function memorySettingsStore(initial: SavedSettings | null = null): MemorySettingsStore {
  let saved = initial === null ? null : structuredClone(initial);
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
    save(next) {
      saves += 1;
      saved = structuredClone(next);
      return Promise.resolve(structuredClone(saved));
    },
  };
}
