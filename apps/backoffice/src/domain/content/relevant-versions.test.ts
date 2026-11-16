import { describe, expect, it } from 'vitest';

import { liveOf, relevantVersions } from './relevant-versions.ts';

const v = (version: number, status: string) => ({ version, status });
const numbers = (versions: { version: number }[]) => versions.map((version) => version.version);

describe('relevantVersions', () => {
  it('sem versões, nada', () => {
    expect(relevantVersions([])).toEqual([]);
  });

  it('sem publicação, só a última', () => {
    expect(
      numbers(relevantVersions([v(1, 'rascunho'), v(2, 'rascunho'), v(3, 'em_revisao')])),
    ).toEqual([3]);
  });

  it('publicada como última, só ela', () => {
    expect(numbers(relevantVersions([v(1, 'substituido'), v(2, 'publicado')]))).toEqual([2]);
  });

  it('publicada e a última mais recente, sem as intermediárias nem as substituídas', () => {
    const versions = [
      v(1, 'substituido'),
      v(2, 'publicado'),
      v(3, 'rascunho'),
      v(4, 'substituido'),
      v(5, 'em_revisao'),
    ];
    expect(numbers(relevantVersions(versions))).toEqual([2, 5]);
  });

  it('despublicada conta como referência do site', () => {
    expect(numbers(relevantVersions([v(1, 'despublicado'), v(2, 'rascunho')]))).toEqual([1, 2]);
  });

  it('a despublicada mais recente vence uma publicada anterior', () => {
    expect(numbers(relevantVersions([v(1, 'publicado'), v(2, 'despublicado')]))).toEqual([2]);
  });
});

describe('liveOf', () => {
  it('a publicada mais recente entre as que decidem o site', () => {
    expect(liveOf([v(1, 'publicado'), v(2, 'rascunho')])?.version).toBe(1);
  });

  it('nada se a que decide foi despublicada', () => {
    expect(liveOf([v(1, 'publicado'), v(2, 'despublicado')])).toBeUndefined();
  });
});
