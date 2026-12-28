/**
 * Ink annotations end to end: an ordinary annotations row with style "ink", whose drawing bytes
 * live in a hidden `.bookorbit-ink` folder beside the book and are only ever served by the API.
 *
 * Covers the PUT/GET/DELETE ink routes (owner only, 1 MB limit, missing file, read-only folder),
 * the default exclusion of ink from text lists and device sync, and the file lifecycle when the
 * annotation, the book or the user is deleted, when the book moves, and in the maintenance sweep.
 */
import { randomUUID } from 'crypto';
import { chmod, mkdir, readFile, stat, writeFile } from 'fs/promises';
import { dirname, join } from 'path';

import { eq } from 'drizzle-orm';

import { Permission } from '@bookorbit/types';

import * as schema from '../src/db/schema';
import { AnnotationSyncService } from '../src/modules/annotation/annotation-sync.service';

import { createEpubFixture, createPdfFixture } from './e2e/reader-state-isolation/reader-state-isolation-fixture-builder';
import {
  authHeader,
  closeReaderStateIsolationE2EContext,
  createLibraryWithFolder,
  createReaderStateIsolationE2EContext,
  createUserAndLogin,
  grantLibraryAccess,
  locateBookByAbsolutePath,
  triggerAndWaitForLibraryScan,
  type CreatedLibrary,
  type LocatedBookFile,
  type ReaderStateIsolationE2EContext,
  type TestUserSession,
} from './e2e/reader-state-isolation/reader-state-isolation-harness';

const CFI = 'epubcfi(/6/2!/4/2,/1:0,/1:7)';
const MB = 1024 * 1024;

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

function multipart(parts: { name: string; bytes: Buffer; contentType?: string }[]): { payload: Buffer; contentType: string } {
  const boundary = `ink-${randomUUID()}`;
  const chunks = parts.flatMap((part) => [
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${part.name}"; filename="${part.name}"\r\nContent-Type: ${part.contentType ?? 'application/octet-stream'}\r\n\r\n`,
    ),
    part.bytes,
    Buffer.from('\r\n'),
  ]);
  return { payload: Buffer.concat([...chunks, Buffer.from(`--${boundary}--\r\n`)]), contentType: `multipart/form-data; boundary=${boundary}` };
}

describe('Ink annotations (e2e)', { timeout: 120_000 }, () => {
  let ctx!: ReaderStateIsolationE2EContext;
  let library!: CreatedLibrary;
  let owner!: TestUserSession;
  let coReader!: TestUserSession;
  let outsider!: TestUserSession;

  async function seedFolderBook(target: CreatedLibrary): Promise<{ book: LocatedBookFile; folder: string }> {
    const folder = `Ink Book ${randomUUID().slice(0, 8)}`;
    const path = await createEpubFixture(target.folderPath, `${folder}/book.epub`, { title: `Ink ${randomUUID()}`, uid: `urn:uuid:${randomUUID()}` });
    await triggerAndWaitForLibraryScan(ctx, target.libraryId);
    return { book: await locateBookByAbsolutePath(ctx, path), folder: join(target.folderPath, folder) };
  }

  function createInk(bookId: number, token = owner.accessToken) {
    return ctx.app.inject({
      method: 'POST',
      url: `/api/v1/books/${bookId}/annotations`,
      headers: authHeader(token),
      payload: { cfi: CFI, text: '', style: 'ink', color: '#000000' },
    });
  }

  function putInk(bookId: number, annotationId: number, parts: { name: string; bytes: Buffer }[], token = owner.accessToken) {
    const body = multipart(parts);
    return ctx.app.inject({
      method: 'PUT',
      url: `/api/v1/books/${bookId}/annotations/${annotationId}/ink`,
      headers: { ...authHeader(token), 'content-type': body.contentType },
      payload: body.payload,
    });
  }

  function getInk(bookId: number, annotationId: number, query = '', token = owner.accessToken) {
    return ctx.app.inject({ method: 'GET', url: `/api/v1/books/${bookId}/annotations/${annotationId}/ink${query}`, headers: authHeader(token) });
  }

  async function newInkAnnotation(bookId: number): Promise<number> {
    const created = await createInk(bookId);
    expect(created.statusCode).toBe(201);
    return (created.json() as { id: number }).id;
  }

  beforeAll(async () => {
    ctx = await createReaderStateIsolationE2EContext({ multipart: true });
    library = await createLibraryWithFolder(ctx, { name: `ink-${randomUUID()}`, mode: 'book_per_folder' });
    owner = await createUserAndLogin(ctx);
    coReader = await createUserAndLogin(ctx);
    outsider = await createUserAndLogin(ctx);
    await grantLibraryAccess(ctx, owner.userId, library.libraryId, 'viewer');
    await grantLibraryAccess(ctx, coReader.userId, library.libraryId, 'viewer');
  }, 120_000);

  afterAll(async () => {
    if (ctx) await closeReaderStateIsolationE2EContext(ctx);
  });

  it('stores, serves and replaces the drawing beside the book for its owner', async () => {
    const { book, folder } = await seedFolderBook(library);
    const id = await newInkAnnotation(book.bookId);

    const missing = await getInk(book.bookId, id);
    expect(missing.statusCode).toBe(404);

    const put = await putInk(book.bookId, id, [
      { name: 'pkdrawing', bytes: Buffer.from('pk-v1') },
      { name: 'svg', bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>') },
    ]);
    expect(put.statusCode).toBe(200);
    expect(put.json()).toMatchObject({ id, style: 'ink', text: '' });

    const dir = join(folder, '.bookorbit-ink', String(owner.userId));
    expect(await readFile(join(dir, `${id}.pkdrawing`), 'utf8')).toBe('pk-v1');

    const pk = await getInk(book.bookId, id);
    expect(pk.statusCode).toBe(200);
    expect(pk.headers['content-type']).toBe('application/octet-stream');
    expect(pk.body).toBe('pk-v1');

    const svg = await getInk(book.bookId, id, '?format=svg');
    expect(svg.statusCode).toBe(200);
    expect(svg.headers['content-type']).toContain('image/svg+xml');
    expect(svg.headers['content-security-policy']).toContain('sandbox');

    const replaced = await putInk(book.bookId, id, [{ name: 'pkdrawing', bytes: Buffer.from('pk-v2') }]);
    expect(replaced.statusCode).toBe(200);
    expect((await getInk(book.bookId, id)).body).toBe('pk-v2');
    expect((await getInk(book.bookId, id, '?format=svg')).statusCode).toBe(404);

    const [row] = await ctx.db.select({ version: schema.annotations.version }).from(schema.annotations).where(eq(schema.annotations.id, id));
    expect(row.version).toBeGreaterThan(1);
  });

  it('answers 404 to anyone but the owner, with or without access to the library', async () => {
    const { book } = await seedFolderBook(library);
    const id = await newInkAnnotation(book.bookId);
    expect((await putInk(book.bookId, id, [{ name: 'pkdrawing', bytes: Buffer.from('mine') }])).statusCode).toBe(200);

    expect((await getInk(book.bookId, id, '', coReader.accessToken)).statusCode).toBe(404);
    expect((await putInk(book.bookId, id, [{ name: 'pkdrawing', bytes: Buffer.from('theirs') }], coReader.accessToken)).statusCode).toBe(404);
    const coDelete = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/books/${book.bookId}/annotations/${id}/ink`,
      headers: authHeader(coReader.accessToken),
    });
    expect(coDelete.statusCode).toBe(404);
    expect((await getInk(book.bookId, id, '', outsider.accessToken)).statusCode).toBe(404);
    expect((await getInk(book.bookId, id)).body).toBe('mine');

    const highlight = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/books/${book.bookId}/annotations`,
      headers: authHeader(owner.accessToken),
      payload: { cfi: CFI, text: 'words', style: 'highlight' },
    });
    const highlightId = (highlight.json() as { id: number }).id;
    expect((await putInk(book.bookId, highlightId, [{ name: 'pkdrawing', bytes: Buffer.from('x') }])).statusCode).toBe(404);
  });

  it('refuses a file over 1 MB, a missing pkdrawing part and an unknown part', async () => {
    const { book } = await seedFolderBook(library);
    const id = await newInkAnnotation(book.bookId);

    const tooLarge = await putInk(book.bookId, id, [{ name: 'pkdrawing', bytes: Buffer.alloc(MB + 1, 1) }]);
    expect(tooLarge.statusCode).toBe(413);
    const atLimit = await putInk(book.bookId, id, [{ name: 'pkdrawing', bytes: Buffer.alloc(MB, 1) }]);
    expect(atLimit.statusCode).toBe(200);

    expect((await putInk(book.bookId, id, [{ name: 'svg', bytes: Buffer.from('<svg/>') }])).statusCode).toBe(400);
    expect((await putInk(book.bookId, id, [{ name: '../../etc', bytes: Buffer.from('x') }])).statusCode).toBe(400);
  });

  it('keeps ink out of the default lists and device sync, and in the list a client asks for', async () => {
    const { book } = await seedFolderBook(library);
    const id = await newInkAnnotation(book.bookId);

    const plain = await ctx.app.inject({ method: 'GET', url: `/api/v1/books/${book.bookId}/annotations`, headers: authHeader(owner.accessToken) });
    expect((plain.json() as { id: number }[]).map((a) => a.id)).not.toContain(id);
    const paged = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/books/${book.bookId}/annotations?page=1&pageSize=100`,
      headers: authHeader(owner.accessToken),
    });
    expect((paged.json() as { items: { id: number }[] }).items.map((a) => a.id)).not.toContain(id);
    const hub = await ctx.app.inject({ method: 'GET', url: `/api/v1/annotations?status=active`, headers: authHeader(owner.accessToken) });
    expect((hub.json() as { items: { id: number }[] }).items.map((a) => a.id)).not.toContain(id);

    const withInk = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/books/${book.bookId}/annotations?includeInk=true`,
      headers: authHeader(owner.accessToken),
    });
    expect((withInk.json() as { id: number; style: string }[]).find((a) => a.id === id)).toMatchObject({ style: 'ink' });

    const sync = ctx.app.get(AnnotationSyncService);
    expect((await sync.listActiveForBook(owner.userId, book.bookId)).map((a) => a.id)).not.toContain(id);
    const koreader = await sync.computePushDown(owner.userId, 'koreader', 'device-1', book.bookId, 100);
    expect(koreader.adds.map((a) => a.id)).not.toContain(id);

    const restyle = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/books/${book.bookId}/annotations/${id}`,
      headers: authHeader(owner.accessToken),
      payload: { style: 'highlight' },
    });
    expect(restyle.statusCode).toBe(400);
  });

  it('deletes the drawing with the ink route, with the annotation, and with the user', async () => {
    const { book, folder } = await seedFolderBook(library);
    const first = await newInkAnnotation(book.bookId);
    const second = await newInkAnnotation(book.bookId);
    for (const id of [first, second]) await putInk(book.bookId, id, [{ name: 'pkdrawing', bytes: Buffer.from('x') }]);
    const userDir = join(folder, '.bookorbit-ink', String(owner.userId));

    const inkDelete = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/books/${book.bookId}/annotations/${first}/ink`,
      headers: authHeader(owner.accessToken),
    });
    expect(inkDelete.statusCode).toBe(204);
    expect(await exists(join(userDir, `${first}.pkdrawing`))).toBe(false);

    const rowDelete = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/books/${book.bookId}/annotations/${second}`,
      headers: authHeader(owner.accessToken),
    });
    expect(rowDelete.statusCode).toBe(204);
    expect(await exists(join(folder, '.bookorbit-ink'))).toBe(false);

    const doomed = await createUserAndLogin(ctx);
    await grantLibraryAccess(ctx, doomed.userId, library.libraryId, 'viewer');
    const theirs = (await createInk(book.bookId, doomed.accessToken).then((r) => r.json())) as { id: number };
    await putInk(book.bookId, theirs.id, [{ name: 'pkdrawing', bytes: Buffer.from('x') }], doomed.accessToken);
    expect(await exists(join(folder, '.bookorbit-ink', String(doomed.userId)))).toBe(true);

    const removed = await ctx.app.inject({ method: 'DELETE', url: `/api/v1/users/${doomed.userId}`, headers: authHeader(ctx.adminToken) });
    expect(removed.statusCode).toBeLessThan(300);
    expect(await exists(join(folder, '.bookorbit-ink', String(doomed.userId)))).toBe(false);
  });

  it('moves the ink folder with a moved book and removes it with a deleted book', async () => {
    const { book, folder } = await seedFolderBook(library);
    const id = await newInkAnnotation(book.bookId);
    await putInk(book.bookId, id, [{ name: 'pkdrawing', bytes: Buffer.from('travels') }]);
    const target = await createLibraryWithFolder(ctx, { name: `ink-target-${randomUUID()}`, mode: 'book_per_folder' });
    await grantLibraryAccess(ctx, owner.userId, target.libraryId, 'viewer');

    const move = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/books/move',
      headers: authHeader(ctx.adminToken),
      payload: {
        selection: { bookIds: [book.bookId] },
        targetLibraryId: target.libraryId,
        targetFolderId: target.libraryFolderId,
        collisionPolicy: 'suggested',
      },
    });
    expect(move.statusCode).toBe(200);
    expect(move.body).toContain('"succeeded":1');

    const [moved] = await ctx.db.select({ folderPath: schema.books.folderPath }).from(schema.books).where(eq(schema.books.id, book.bookId));
    expect(moved.folderPath.startsWith(target.folderPath)).toBe(true);
    expect(await readFile(join(moved.folderPath, '.bookorbit-ink', String(owner.userId), `${id}.pkdrawing`), 'utf8')).toBe('travels');
    expect(await exists(folder)).toBe(false);
    expect((await getInk(book.bookId, id)).body).toBe('travels');

    const deleted = await ctx.app.inject({
      method: 'DELETE',
      url: '/api/v1/books',
      headers: authHeader(ctx.adminToken),
      payload: { bookIds: [book.bookId] },
    });
    expect(deleted.statusCode).toBe(204);
    expect(await exists(join(moved.folderPath, '.bookorbit-ink'))).toBe(false);
  });

  it('removes ink with no live row in the maintenance sweep', async () => {
    const { book, folder } = await seedFolderBook(library);
    const id = await newInkAnnotation(book.bookId);
    await putInk(book.bookId, id, [{ name: 'pkdrawing', bytes: Buffer.from('keep') }]);
    const orphan = join(folder, '.bookorbit-ink', String(owner.userId), '999999.pkdrawing');
    await writeFile(orphan, 'orphan');
    const looseOrphan = join(library.folderPath, '.bookorbit-ink', 'book-999999', '1', '5.pkdrawing');
    await mkdir(join(looseOrphan, '..'), { recursive: true });
    await writeFile(looseOrphan, 'orphan');

    const start = await ctx.app.inject({ method: 'POST', url: '/api/v1/maintenance/missing-resources/sweep', headers: authHeader(ctx.adminToken) });
    expect(start.statusCode).toBeLessThan(300);
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const sweep = await ctx.app.inject({ method: 'GET', url: '/api/v1/maintenance/missing-resources/sweep', headers: authHeader(ctx.adminToken) });
      if ((sweep.json() as { status?: string } | null)?.status === 'completed') break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }

    expect(await exists(orphan)).toBe(false);
    expect(await exists(join(folder, '.bookorbit-ink', String(owner.userId), `${id}.pkdrawing`))).toBe(true);
    // A loose-book orphan is only found beside a loose book of the same folder, and this library has none.
    expect(await exists(looseOrphan)).toBe(true);
  });

  it('keeps a loose book ink beside its file through PUT, GET, move, sweep and delete', async () => {
    // A two-file book first, so book_files ids stop lining up with book ids and a wrongly bound subquery shows.
    const twoFile = `Two Files ${randomUUID().slice(0, 8)}`;
    await createEpubFixture(library.folderPath, `${twoFile}/book.epub`, { title: twoFile, uid: `urn:uuid:${randomUUID()}` });
    await createPdfFixture(library.folderPath, `${twoFile}/book.pdf`, twoFile);
    await triggerAndWaitForLibraryScan(ctx, library.libraryId);
    const source = await createLibraryWithFolder(ctx, { name: `ink-loose-${randomUUID()}`, mode: 'book_per_file' });
    const target = await createLibraryWithFolder(ctx, { name: `ink-loose-target-${randomUUID()}`, mode: 'book_per_file' });
    for (const lib of [source, target]) await grantLibraryAccess(ctx, owner.userId, lib.libraryId, 'viewer');
    const movingPath = await createEpubFixture(source.folderPath, 'moving.epub', { title: `Loose ${randomUUID()}`, uid: `urn:uuid:${randomUUID()}` });
    const stayingPath = await createEpubFixture(source.folderPath, 'staying.epub', {
      title: `Loose ${randomUUID()}`,
      uid: `urn:uuid:${randomUUID()}`,
    });
    await triggerAndWaitForLibraryScan(ctx, source.libraryId);
    const moving = await locateBookByAbsolutePath(ctx, movingPath);
    const staying = await locateBookByAbsolutePath(ctx, stayingPath);

    const id = await newInkAnnotation(moving.bookId);
    expect((await putInk(moving.bookId, id, [{ name: 'pkdrawing', bytes: Buffer.from('loose') }])).statusCode).toBe(200);
    const sourceFile = join(source.folderPath, '.bookorbit-ink', `book-${moving.bookId}`, String(owner.userId), `${id}.pkdrawing`);
    expect(await readFile(sourceFile, 'utf8')).toBe('loose');
    expect((await getInk(moving.bookId, id)).body).toBe('loose');

    const move = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/books/move',
      headers: authHeader(ctx.adminToken),
      payload: {
        selection: { bookIds: [moving.bookId] },
        targetLibraryId: target.libraryId,
        targetFolderId: target.libraryFolderId,
        collisionPolicy: 'suggested',
      },
    });
    expect(move.body).toContain('"succeeded":1');
    const [movedRow] = await ctx.db.select({ folderPath: schema.books.folderPath }).from(schema.books).where(eq(schema.books.id, moving.bookId));
    expect(movedRow.folderPath.startsWith(target.folderPath)).toBe(true);
    const targetFile = join(dirname(movedRow.folderPath), '.bookorbit-ink', `book-${moving.bookId}`, String(owner.userId), `${id}.pkdrawing`);
    expect(await readFile(targetFile, 'utf8')).toBe('loose');
    expect(await exists(join(source.folderPath, '.bookorbit-ink'))).toBe(false);
    expect((await getInk(moving.bookId, id)).body).toBe('loose');

    const stayingId = await newInkAnnotation(staying.bookId);
    await putInk(staying.bookId, stayingId, [{ name: 'pkdrawing', bytes: Buffer.from('kept') }]);
    const stayingDir = join(source.folderPath, '.bookorbit-ink', `book-${staying.bookId}`, String(owner.userId));
    await writeFile(join(stayingDir, '999999.pkdrawing'), 'orphan');
    const goneBook = join(source.folderPath, '.bookorbit-ink', 'book-999999', '1');
    await mkdir(goneBook, { recursive: true });
    await writeFile(join(goneBook, '5.pkdrawing'), 'orphan');
    await ctx.app.inject({ method: 'POST', url: '/api/v1/maintenance/missing-resources/sweep', headers: authHeader(ctx.adminToken) });
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const sweep = await ctx.app.inject({ method: 'GET', url: '/api/v1/maintenance/missing-resources/sweep', headers: authHeader(ctx.adminToken) });
      if ((sweep.json() as { status?: string } | null)?.status === 'completed') break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(await exists(join(stayingDir, '999999.pkdrawing'))).toBe(false);
    expect(await exists(join(source.folderPath, '.bookorbit-ink', 'book-999999'))).toBe(false);
    expect(await readFile(join(stayingDir, `${stayingId}.pkdrawing`), 'utf8')).toBe('kept');

    const deleted = await ctx.app.inject({
      method: 'DELETE',
      url: '/api/v1/books',
      headers: authHeader(ctx.adminToken),
      payload: { bookIds: [moving.bookId, staying.bookId] },
    });
    expect(deleted.statusCode).toBe(204);
    expect(await exists(join(dirname(movedRow.folderPath), '.bookorbit-ink'))).toBe(false);
    expect(await exists(join(source.folderPath, '.bookorbit-ink'))).toBe(false);
  });

  it('refuses an ink row to a demo account', async () => {
    const demo = await createUserAndLogin(ctx, { permissions: [Permission.DemoRestricted] });
    await grantLibraryAccess(ctx, demo.userId, library.libraryId, 'viewer');
    const { book } = await seedFolderBook(library);
    expect((await createInk(book.bookId, demo.accessToken)).statusCode).toBe(403);
  });

  it.skipIf(process.getuid?.() === 0)('answers 409 for a read-only library folder and leaves no ink row without ink', async () => {
    const { book, folder } = await seedFolderBook(library);
    const id = await newInkAnnotation(book.bookId);
    await chmod(folder, 0o555);
    try {
      const create = await createInk(book.bookId);
      expect(create.statusCode).toBe(409);
      expect(create.json()).toMatchObject({ errorCode: 'INK_STORAGE_UNWRITABLE' });

      const put = await putInk(book.bookId, id, [{ name: 'pkdrawing', bytes: Buffer.from('x') }]);
      expect(put.statusCode).toBe(409);
      expect(put.json()).toMatchObject({ errorCode: 'INK_STORAGE_UNWRITABLE' });
      const [row] = await ctx.db.select({ deletedAt: schema.annotations.deletedAt }).from(schema.annotations).where(eq(schema.annotations.id, id));
      expect(row.deletedAt).not.toBeNull();
    } finally {
      await chmod(folder, 0o755);
    }
  });
});
