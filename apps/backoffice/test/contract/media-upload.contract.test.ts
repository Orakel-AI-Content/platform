import type { JobHelpers } from 'graphile-worker';
import { eq, sql } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { readFixture } from '../../src/bin/seed.ts';
import type { Db } from '../../src/db/client.ts';
import { media, mediaUploads } from '../../src/db/schema/index.ts';
import { GENERATOR_ACTOR, SYSTEM_ACTOR, type Actor } from '../../src/domain/access/rbac.ts';
import { memoryStore } from '../../src/domain/media/store.ts';
import { getUploads, receiveUpload, registerUpload } from '../../src/domain/media/upload.ts';
import { createIngestMediaTask } from '../../src/jobs/tasks/ingest-media.ts';
import { createMediaVariantsTask } from '../../src/jobs/tasks/media-variants.ts';
import { createSite } from '../../src/domain/sites/sites.ts';
import { resetDatabase, setupDatabase } from './helpers.ts';

let db: Db;
let close: () => Promise<void>;

beforeAll(async () => {
  ({ db, close } = await setupDatabase());
});
afterAll(() => close());
beforeEach(async () => {
  await resetDatabase(db);
  const line = (await readFixture('exemplo-a')).find((l) => l.type === 'config');
  if (line?.type !== 'config') throw new Error('fixture sem config');
  await db.transaction((tx) => createSite(tx, SYSTEM_ACTOR, line.data));
});

const editor: Actor = { email: 'editor@orakel.local', roles: ['editor'] };
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 2, 3]);

function send(
  siteId: string,
  store = memoryStore(),
  {
    fileName = encodeURIComponent('foto.jpg'),
    contentLength = String(JPEG.byteLength),
    bytes = JPEG,
  }: { fileName?: string | null; contentLength?: string; bytes?: Uint8Array } = {},
) {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
  return receiveUpload({ db, store, newId: () => 'envio' }, editor, siteId, {
    contentLength,
    fileName,
    body,
  });
}

type IngestJob = { task_identifier: string; payload: unknown; max_attempts: number };

async function ingestJobs(): Promise<IngestJob[]> {
  // A view `jobs` não expõe o payload; a tabela privada sim. Criar o site agenda um build.
  const result = await db.execute(sql`
    select t.identifier as task_identifier, j.payload, j.max_attempts
    from graphile_worker._private_jobs j
    join graphile_worker._private_tasks t on t.id = j.task_id
    where t.identifier = 'ingest-media'`);
  return result.rows as IngestJob[];
}

const uploads = () => db.select().from(mediaUploads);

describe('envio de imagem', () => {
  it('grava o envio cru e enfileira a ingestão no backoffice-worker', async () => {
    const store = memoryStore();
    const result = await send('exemplo-a', store);

    expect(result).toEqual({
      ok: true,
      value: { uploadKey: 'uploads/exemplo-a/envio.jpg', format: 'jpeg' },
    });
    expect(store.objects.get('media-originals/uploads/exemplo-a/envio.jpg')).toEqual(JPEG);
    expect(await ingestJobs()).toEqual([
      {
        task_identifier: 'ingest-media',
        payload: { siteId: 'exemplo-a', uploadKey: 'uploads/exemplo-a/envio.jpg' },
        max_attempts: 5,
      },
    ]);
  });

  it('registra o envio com o nome original, o site, a data e o estado processando (#184)', async () => {
    const before = new Date();
    const result = await send('exemplo-a', memoryStore(), {
      fileName: encodeURIComponent('Praia ação 01.jpg'),
    });

    expect(result.ok).toBe(true);
    const rows = await uploads();
    expect(rows.map((row) => ({ ...row, uploadedAt: row.uploadedAt instanceof Date }))).toEqual([
      {
        uploadKey: 'uploads/exemplo-a/envio.jpg',
        siteId: 'exemplo-a',
        originalName: 'Praia ação 01.jpg',
        status: 'processando',
        reason: null,
        mediaId: null,
        uploadedAt: true,
      },
    ]);
    expect(rows[0]?.uploadedAt.getTime()).toBeGreaterThanOrEqual(before.getTime() - 1000);
  });

  it.each([
    ['sem nome', { fileName: null }, 'media.name_required'],
    ['nome vazio', { fileName: '' }, 'media.name_invalid'],
    ['nome com mais de 255 caracteres', { fileName: 'a'.repeat(256) }, 'media.name_invalid'],
    ['tamanho acima do limite', { contentLength: String(26 * 1024 * 1024) }, 'media.too_large'],
    [
      'tipo que não é imagem',
      { bytes: Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0, 0, 0, 0, 0]) },
      'media.unsupported_type',
    ],
  ] as const)('%s: recusa sem registrar o envio', async (_, options, code) => {
    const store = memoryStore();
    const result = await send('exemplo-a', store, {
      ...options,
      ...('bytes' in options ? { contentLength: String(options.bytes.byteLength) } : {}),
    });

    expect(result).toMatchObject({ ok: false, issues: [{ code }] });
    expect(store.objects.size).toBe(0);
    expect(await uploads()).toEqual([]);
    expect(await ingestJobs()).toEqual([]);
  });

  it('site que não existe: recusa, sem gravar nem enfileirar', async () => {
    const store = memoryStore();
    const result = await send('nao-existe', store);
    expect(result).toMatchObject({ ok: false, issues: [{ code: 'site.not_found' }] });
    expect(store.objects.size).toBe(0);
    expect(await ingestJobs()).toEqual([]);
    expect(
      await db.select().from(mediaUploads).where(eq(mediaUploads.siteId, 'nao-existe')),
    ).toEqual([]);
  });
});

/** Helpers do Graphile Worker para rodar as tasks na mão, guardando o job encadeado. */
function jobHelpers(attempts = 1, maxAttempts = 5) {
  const queued: unknown[] = [];
  const value = {
    addJob: (_task: string, payload: unknown) => {
      queued.push(payload);
      return Promise.resolve();
    },
    logger: { info: () => undefined, warn: () => undefined },
    job: { attempts, max_attempts: maxAttempts },
  } as unknown as JobHelpers;
  return { queued, value };
}

async function sendBytes(bytes: Uint8Array, store = memoryStore(), name = 'foto.jpg') {
  const result = await send('exemplo-a', store, {
    fileName: encodeURIComponent(name),
    contentLength: String(bytes.byteLength),
    bytes,
  });
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return { store, uploadKey: result.value.uploadKey };
}

const uploadRow = async (uploadKey: string) =>
  (await db.select().from(mediaUploads).where(eq(mediaUploads.uploadKey, uploadKey)))[0];

describe('fechamento do envio pelos jobs (#185)', () => {
  it('ingestão e variantes terminam com o envio pronto e o id da mídia criada', async () => {
    const jpeg = await sharp({
      create: { width: 800, height: 600, channels: 3, background: '#336699' },
    })
      .jpeg()
      .toBuffer();
    const { store, uploadKey } = await sendBytes(jpeg);

    const ingest = jobHelpers();
    await createIngestMediaTask({ db, store })({ siteId: 'exemplo-a', uploadKey }, ingest.value);
    expect(ingest.queued).toEqual([expect.objectContaining({ uploadKey })]);
    await createMediaVariantsTask({ db, store })(ingest.queued[0], jobHelpers().value);

    const row = await uploadRow(uploadKey);
    const created = await db
      .select({ id: media.id })
      .from(media)
      .where(eq(media.siteId, 'exemplo-a'));
    expect(row).toMatchObject({ status: 'pronta', reason: null });
    expect(created.map((item) => item.id)).toContain(row?.mediaId);
  });

  it('assinatura válida com corpo corrompido termina recusada numa tentativa só', async () => {
    const corrupted = Uint8Array.from([
      0xff,
      0xd8,
      0xff,
      0xe0,
      0,
      0x10,
      0x4a,
      0x46,
      0x49,
      0x46,
      0,
      1,
      ...Array<number>(300).fill(7),
    ]);
    const { store, uploadKey } = await sendBytes(corrupted);

    const ingest = jobHelpers(1, 5);
    await createIngestMediaTask({ db, store })({ siteId: 'exemplo-a', uploadKey }, ingest.value);

    expect(ingest.queued).toEqual([]);
    expect(await uploadRow(uploadKey)).toMatchObject({
      status: 'recusada',
      reason: 'A imagem está corrompida ou não pôde ser lida',
      mediaId: null,
    });
  });

  it('falha que esgota as tentativas termina recusada com "Falha no processamento"', async () => {
    const { store, uploadKey } = await sendBytes(JPEG);
    store.get = () => Promise.reject(new Error('armazenamento fora do ar'));

    await expect(
      createIngestMediaTask({ db, store })(
        { siteId: 'exemplo-a', uploadKey },
        jobHelpers(5, 5).value,
      ),
    ).rejects.toThrow('armazenamento fora do ar');

    expect(await uploadRow(uploadKey)).toMatchObject({
      status: 'recusada',
      reason: 'Falha no processamento',
    });
  });

  it('envio já fechado não muda com um job repetido', async () => {
    const { store, uploadKey } = await sendBytes(JPEG);
    store.get = () => Promise.reject(new Error('fora do ar'));
    await expect(
      createIngestMediaTask({ db, store })(
        { siteId: 'exemplo-a', uploadKey },
        jobHelpers(5, 5).value,
      ),
    ).rejects.toThrow();
    await db
      .update(mediaUploads)
      .set({ status: 'pronta', mediaId: 1, reason: null })
      .where(eq(mediaUploads.uploadKey, uploadKey));

    await expect(
      createIngestMediaTask({ db, store })(
        { siteId: 'exemplo-a', uploadKey },
        jobHelpers(5, 5).value,
      ),
    ).rejects.toThrow();
    expect(await uploadRow(uploadKey)).toMatchObject({ status: 'pronta', mediaId: 1 });
  });

  it('payload antigo das variantes, sem a chave do envio, processa sem erro', async () => {
    const jpeg = await sharp({
      create: { width: 640, height: 480, channels: 3, background: '#000' },
    })
      .jpeg()
      .toBuffer();
    const { store, uploadKey } = await sendBytes(jpeg);
    const ingest = jobHelpers();
    await createIngestMediaTask({ db, store })({ siteId: 'exemplo-a', uploadKey }, ingest.value);
    const oldPayload = { ...(ingest.queued[0] as Record<string, unknown>) };
    delete oldPayload.uploadKey;

    await createMediaVariantsTask({ db, store })(oldPayload, jobHelpers().value);

    // A mídia é registrada; o envio fica como estava (o job antigo não sabe de qual veio).
    expect(await uploadRow(uploadKey)).toMatchObject({ status: 'processando', mediaId: null });
  });
});

describe('leitura dos envios por chave (#185)', () => {
  const revisor: Actor = { email: 'revisor@orakel.local', roles: ['revisor'] };

  it('devolve estado, motivo e mídia só dos envios do site; sem site.read, recusa', async () => {
    const own = await sendBytes(JPEG);
    const line = (await readFixture('exemplo-b')).find((l) => l.type === 'config');
    if (line?.type !== 'config') throw new Error('fixture sem config');
    await db.transaction((tx) => createSite(tx, SYSTEM_ACTOR, line.data));
    await db.insert(mediaUploads).values({
      uploadKey: 'uploads/exemplo-b/outro.jpg',
      siteId: 'exemplo-b',
      originalName: 'outro.jpg',
    });

    expect(
      await getUploads(db, revisor, 'exemplo-a', [
        own.uploadKey,
        'uploads/exemplo-b/outro.jpg',
        'uploads/exemplo-a/nao-existe.jpg',
      ]),
    ).toEqual({
      ok: true,
      value: [{ uploadKey: own.uploadKey, status: 'processando', reason: null, mediaId: null }],
    });
    expect(
      await getUploads(db, { email: 'x@orakel.local', roles: [] }, 'exemplo-a', [own.uploadKey]),
    ).toMatchObject({ ok: false, issues: [{ code: 'forbidden' }] });
  });
});

describe('registro do envio gravado pelo motor (#1198)', () => {
  const ID = '0b5f2c1e-7d3a-4f6b-9c8e-1a2b3c4d5e6f';
  const KEY = `uploads/exemplo-a/${ID}.jpg`;

  /** Armazenamento com o arquivo já gravado pelo motor na chave dada. */
  function storeWith(key: string) {
    const store = memoryStore();
    store.objects.set(`media-originals/${key}`, JPEG);
    return store;
  }

  const register = (siteId: string, uploadKey: string, store = storeWith(uploadKey)) =>
    registerUpload({ db, store }, GENERATOR_ACTOR, siteId, {
      uploadKey,
      originalName: 'Capa do artigo.jpg',
    });

  it('cria o envio processando e enfileira a mesma ingestão do envio manual', async () => {
    const result = await register('exemplo-a', KEY);

    expect(result).toEqual({ ok: true, value: { uploadKey: KEY, created: true } });
    expect(await uploads()).toMatchObject([
      {
        uploadKey: KEY,
        siteId: 'exemplo-a',
        originalName: 'Capa do artigo.jpg',
        status: 'processando',
        reason: null,
        mediaId: null,
      },
    ]);
    expect(await ingestJobs()).toEqual([
      {
        task_identifier: 'ingest-media',
        payload: { siteId: 'exemplo-a', uploadKey: KEY },
        max_attempts: 5,
      },
    ]);
  });

  it('repetir a chave não cria um segundo envio nem um segundo job', async () => {
    const store = storeWith(KEY);
    await register('exemplo-a', KEY, store);
    const again = await register('exemplo-a', KEY, store);

    expect(again).toEqual({ ok: true, value: { uploadKey: KEY, created: false } });
    expect(await uploads()).toHaveLength(1);
    expect(await ingestJobs()).toHaveLength(1);
  });

  it('chave sem o arquivo no armazenamento: recusa, sem gravar nem enfileirar', async () => {
    const result = await register('exemplo-a', KEY, memoryStore());

    expect(result).toMatchObject({ ok: false, issues: [{ code: 'media.upload_not_found' }] });
    expect(await uploads()).toEqual([]);
    expect(await ingestJobs()).toEqual([]);
  });

  it('site que não existe: recusa, sem gravar nem enfileirar', async () => {
    const result = await register('nao-existe', `uploads/nao-existe/${ID}.jpg`);

    expect(result).toMatchObject({ ok: false, issues: [{ code: 'site.not_found' }] });
    expect(await uploads()).toEqual([]);
    expect(await ingestJobs()).toEqual([]);
  });
});
