import { LIVE_STATUSES } from './contents.ts';

type Versioned = { version: number; status: string };

const isLiveStatus = (status: string) => (LIVE_STATUSES as readonly string[]).includes(status);

/**
 * A versão que decide o que está no site entre as lidas (da primeira à mais recente): a mais
 * recente entre `LIVE_STATUSES`, `publicado` ou `despublicado`.
 */
function deciding<V extends Versioned>(versions: readonly V[]): V | undefined {
  return versions.findLast((version) => isLiveStatus(version.status));
}

/** A versão no ar entre as lidas: a que decide (`deciding`), se `publicado`. */
export function liveOf<V extends Versioned>(versions: readonly V[]): V | undefined {
  const last = deciding(versions);
  return last?.status === 'publicado' ? last : undefined;
}

/**
 * As versões que a tela do conteúdo mostra, na ordem lida: a que decide o que está no site
 * (publicada ou despublicada) e, se for mais recente que ela, a última versão (o trabalho em
 * andamento: rascunho, em revisão, aprovada ou agendada). As intermediárias e as substituídas
 * ficam de fora; sem publicação, só a última.
 */
export function relevantVersions<V extends Versioned>(versions: readonly V[]): V[] {
  const latest = versions.at(-1);
  if (latest === undefined) return [];
  const site = deciding(versions);
  return site === undefined || site === latest ? [latest] : [site, latest];
}
