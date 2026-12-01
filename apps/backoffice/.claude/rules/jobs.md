---
paths:
  - 'src/jobs/**'
  - 'src/bin/**'
---

# Jobs e processos

- Task nova em `src/jobs/tasks/`, registrada em `WORKER_TASKS` (e no `WORKER_CRONTAB` se periódica); o `build-runner` só tem `build`.
- Enfileire na transação da gravação (`graphile_worker.add_job`, como `scheduleBuild`), com `job_key` e fila nomeada quando precisar serializar.
- Job crítico pinga `pingHeartbeat(HEARTBEAT_BASE_URL, <nome>)` ao terminar.
- Processos começam por `runProcess` (env validado, Sentry, falha fatal logada) e encerram o pool.
- Falha definitiva de job vai ao Sentry pelo `reportJobFailures(runner.events)` do bin, nunca por `captureException` na task. Task que trata a própria falha sem lançar (como o `build`) relata ela mesma pelo `report` das deps, só quando não há nova tentativa.
  Detalhes: `docs/architecture/overview.md`
