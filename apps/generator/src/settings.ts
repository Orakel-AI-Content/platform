// Armazenamento da configuração do provedor de IA (workspace#200): a linha única de
// generator.settings. Ler devolve a escolha salva ou `null` (ninguém salvou); salvar substitui a
// linha por upsert, sem histórico. Chave de provedor nunca chega aqui.
//
// A escolha de imagem (workspace#205) é a exceção ao "substitui": gravar sem ela não toca as
// colunas de imagem, então o pedido antigo do Backoffice não apaga a escolha já salva.
import type { ImageChoice, SettingsProvider } from '@orakel/generator-contract';
import type { Db } from './db/client.ts';
import { settings } from './db/schema.ts';

export type SavedSettings = {
  provider: SettingsProvider;
  defaultModel: string;
  /** Mapa receita → modelo; a receita fora dele usa o padrão. */
  recipeModels: Record<string, string>;
  /** A escolha de imagem; `null` enquanto ninguém a salvou (vale o IMAGE_MODEL). */
  image: ImageChoice | null;
  /** E-mail de quem salvou, vindo do Backoffice. */
  savedBy: string;
  savedAt: Date;
};

/** O que se grava: sem `image`, a escolha de imagem já salva continua como está. */
export type SettingsToSave = Omit<SavedSettings, 'image'> & { image?: ImageChoice | undefined };

export interface SettingsStore {
  /** A configuração salva, ou `null` enquanto ninguém salvou. */
  read(): Promise<SavedSettings | null>;
  /** Grava a configuração no lugar da anterior e devolve o que ficou gravado. */
  save(toSave: SettingsToSave): Promise<SavedSettings>;
}

/** A chave da linha única; o CHECK da tabela recusa qualquer outra. */
const SINGLE_ROW_ID = 1;

type Row = Omit<SavedSettings, 'image'> & {
  imageProvider: ImageChoice['provider'] | null;
  imageModel: string | null;
};

/** As duas colunas de imagem são nulas ou preenchidas juntas, pelo CHECK da tabela. */
function fromRow({ imageProvider, imageModel, ...row }: Row): SavedSettings {
  const image =
    imageProvider === null || imageModel === null
      ? null
      : { provider: imageProvider, model: imageModel };
  return { ...row, image };
}

export function createSettingsStore(db: Db): SettingsStore {
  const columns = {
    provider: settings.provider,
    defaultModel: settings.defaultModel,
    recipeModels: settings.recipeModels,
    imageProvider: settings.imageProvider,
    imageModel: settings.imageModel,
    savedBy: settings.savedBy,
    savedAt: settings.savedAt,
  };
  return {
    async read() {
      const [row] = await db.select(columns).from(settings).limit(1);
      return row === undefined ? null : fromRow(row);
    },
    async save({ image, ...text }) {
      // Sem `image`, as colunas dela ficam fora do SET: o upsert mantém o que a linha já tem.
      const values =
        image === undefined
          ? text
          : { ...text, imageProvider: image.provider, imageModel: image.model };
      const [row] = await db
        .insert(settings)
        .values({ id: SINGLE_ROW_ID, ...values })
        .onConflictDoUpdate({ target: settings.id, set: values })
        .returning(columns);
      if (row === undefined) throw new Error('A configuração não foi gravada');
      return fromRow(row);
    },
  };
}
