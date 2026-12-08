// Armazenamento da configuração do provedor de IA (workspace#200): a linha única de
// generator.settings. Ler devolve a escolha salva ou `null` (ninguém salvou); salvar substitui a
// linha por upsert, sem histórico. Chave de provedor nunca chega aqui.
import type { SettingsProvider } from '@orakel/generator-contract';
import type { Db } from './db/client.ts';
import { settings } from './db/schema.ts';

export type SavedSettings = {
  provider: SettingsProvider;
  defaultModel: string;
  /** Mapa receita → modelo; a receita fora dele usa o padrão. */
  recipeModels: Record<string, string>;
  /** E-mail de quem salvou, vindo do Backoffice. */
  savedBy: string;
  savedAt: Date;
};

export interface SettingsStore {
  /** A configuração salva, ou `null` enquanto ninguém salvou. */
  read(): Promise<SavedSettings | null>;
  /** Grava a configuração no lugar da anterior e devolve o que ficou gravado. */
  save(saved: SavedSettings): Promise<SavedSettings>;
}

/** A chave da linha única; o CHECK da tabela recusa qualquer outra. */
const SINGLE_ROW_ID = 1;

export function createSettingsStore(db: Db): SettingsStore {
  const columns = {
    provider: settings.provider,
    defaultModel: settings.defaultModel,
    recipeModels: settings.recipeModels,
    savedBy: settings.savedBy,
    savedAt: settings.savedAt,
  };
  return {
    async read() {
      const [row] = await db.select(columns).from(settings).limit(1);
      return row ?? null;
    },
    async save(saved) {
      const [row] = await db
        .insert(settings)
        .values({ id: SINGLE_ROW_ID, ...saved })
        .onConflictDoUpdate({ target: settings.id, set: saved })
        .returning(columns);
      if (row === undefined) throw new Error('A configuração não foi gravada');
      return row;
    },
  };
}
