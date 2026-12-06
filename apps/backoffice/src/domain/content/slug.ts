/**
 * Slug a partir de um texto (#590), na regra do `SlugSchema`: sem acentos (NFD sem as marcas),
 * minúsculas, cada trecho fora de `a-z0-9` vira um hífen e as pontas ficam sem hífen. Texto sem
 * nenhuma letra ou número dá slug vazio, que o schema recusa.
 */
export const slugFrom = (value: string): string =>
  value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
