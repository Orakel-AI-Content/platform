// Temporário (#956): tempo por pasta a partir do reporter JSON do Vitest.
import { readFileSync } from 'node:fs';

const [file, label] = process.argv.slice(2);
const d = JSON.parse(readFileSync(file, 'utf8'));
const agg = new Map();
for (const t of d.testResults) {
  const p = t.name.split('apps/backoffice/')[1].split('/');
  const key =
    p[1] === 'components' && p.length > 3 ? `components/${p[2]}` : p.length > 2 ? p[1] : p[1];
  const a = agg.get(key) ?? { files: 0, s: 0 };
  a.files += 1;
  a.s += (t.endTime - t.startTime) / 1000;
  agg.set(key, a);
}
const total = [...agg.values()].reduce((n, a) => n + a.s, 0);
const out = [
  `### ${label}`,
  '',
  `arquivos ${d.testResults.length} · testes passando ${d.numPassedTests} · pulados ${d.numPendingTests} · falhas ${d.numFailedTests} · soma dos testes ${total.toFixed(1)} s`,
  '',
  '| Pasta | Arquivos | Testes (s) | % |',
  '| --- | ---: | ---: | ---: |',
  ...[...agg.entries()]
    .sort((x, y) => y[1].s - x[1].s)
    .map(
      ([k, a]) =>
        `| ${k} | ${a.files} | ${a.s.toFixed(1)} | ${((100 * a.s) / total).toFixed(0)}% |`,
    ),
  '',
];
console.log(out.join('\n'));
