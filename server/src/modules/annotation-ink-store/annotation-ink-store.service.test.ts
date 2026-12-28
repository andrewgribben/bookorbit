import { ConflictException, Logger } from '@nestjs/common';
import { EventEmitter } from 'events';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { USER_DELETING, type UserDeletingEvent } from '../user/user-events.service';
import type { BookInkLocation } from './annotation-ink-store.repository';
import { AnnotationInkStore, INK_STORAGE_UNWRITABLE, inkRootFor } from './annotation-ink-store.service';

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

describe('AnnotationInkStore', () => {
  vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

  let root: string;
  let locations: Map<number, BookInkLocation>;
  let liveInk: { id: number; userId: number; bookId: number }[];
  let userInkBooks: number[];
  let events: EventEmitter;
  let store: AnnotationInkStore;

  const repo = {
    findLocations: vi.fn((ids: readonly number[]) => Promise.resolve(ids.flatMap((id) => (locations.has(id) ? [locations.get(id)!] : [])))),
    findLocationPage: vi.fn((_libraryIds: readonly number[], afterId: number) =>
      Promise.resolve([...locations.values()].filter((l) => l.bookId > afterId).sort((a, b) => a.bookId - b.bookId)),
    ),
    findExistingBookIds: vi.fn((ids: readonly number[]) => Promise.resolve(ids.filter((id) => locations.has(id)))),
    findInkBookIdsForUser: vi.fn(() => Promise.resolve(userInkBooks)),
    findLiveInkIds: vi.fn((bookId: number, ids: readonly number[]) =>
      Promise.resolve(liveInk.filter((row) => row.bookId === bookId && ids.includes(row.id)).map(({ id, userId }) => ({ id, userId }))),
    ),
  };

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'ink-store-'));
    await mkdir(join(root, 'lib', 'Folder Book'), { recursive: true });
    await writeFile(join(root, 'lib', 'Folder Book', 'book.epub'), 'epub');
    await writeFile(join(root, 'lib', 'loose.pdf'), 'pdf');
    locations = new Map([
      [1, { bookId: 1, folderPath: join(root, 'lib', 'Folder Book'), loose: false }],
      [2, { bookId: 2, folderPath: join(root, 'lib', 'loose.pdf'), loose: true }],
    ]);
    liveInk = [];
    userInkBooks = [];
    events = new EventEmitter();
    store = new AnnotationInkStore(repo as never, events as never);
  });

  afterEach(async () => {
    await chmod(join(root, 'lib', 'Folder Book'), 0o755).catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  });

  it('keeps a folder book ink in a hidden folder inside the book folder', async () => {
    await store.write(1, 7, 100, { pkdrawing: Buffer.from('drawing'), svg: Buffer.from('<svg/>') });

    const dir = join(root, 'lib', 'Folder Book', '.bookorbit-ink', '7');
    expect(await readFile(join(dir, '100.pkdrawing'), 'utf8')).toBe('drawing');
    expect(await readFile(join(dir, '100.svg'), 'utf8')).toBe('<svg/>');
    expect((await readdir(dir)).sort()).toEqual(['100.pkdrawing', '100.svg']);
  });

  it('keeps a loose book ink in a per-book folder beside the file', async () => {
    await store.write(2, 7, 200, { pkdrawing: Buffer.from('drawing') });

    expect(await exists(join(root, 'lib', '.bookorbit-ink', 'book-2', '7', '200.pkdrawing'))).toBe(true);
    expect(await store.findFile(2, 7, 200, 'pkdrawing')).toBe(join(root, 'lib', '.bookorbit-ink', 'book-2', '7', '200.pkdrawing'));
  });

  it('drops an old svg when a new drawing arrives without one', async () => {
    await store.write(1, 7, 100, { pkdrawing: Buffer.from('v1'), svg: Buffer.from('<svg/>') });
    await store.write(1, 7, 100, { pkdrawing: Buffer.from('v2') });

    expect(await store.findFile(1, 7, 100, 'svg')).toBeNull();
    expect(await readFile((await store.findFile(1, 7, 100, 'pkdrawing'))!, 'utf8')).toBe('v2');
  });

  it.skipIf(process.getuid?.() === 0)('answers a clear conflict when the book folder is read-only', async () => {
    await chmod(join(root, 'lib', 'Folder Book'), 0o555);

    await expect(store.assertWritable(1)).rejects.toThrow(ConflictException);
    const error = await store.write(1, 7, 100, { pkdrawing: Buffer.from('x') }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({ errorCode: INK_STORAGE_UNWRITABLE });
  });

  it('never recreates a missing book folder', async () => {
    await rm(join(root, 'lib', 'Folder Book'), { recursive: true });

    await expect(store.write(1, 7, 100, { pkdrawing: Buffer.from('x') })).rejects.toThrow(ConflictException);
    expect(await exists(join(root, 'lib', 'Folder Book'))).toBe(false);
  });

  it('removes one annotation and the empty folders it leaves, not the book folder', async () => {
    await store.write(1, 7, 100, { pkdrawing: Buffer.from('x') });
    await store.remove(1, 7, 100);

    expect(await exists(join(root, 'lib', 'Folder Book', '.bookorbit-ink'))).toBe(false);
    expect(await exists(join(root, 'lib', 'Folder Book', 'book.epub'))).toBe(true);
  });

  it('moves the ink with a book that moved, merging into ink already at the destination', async () => {
    await store.write(1, 7, 100, { pkdrawing: Buffer.from('mine') });
    const before = await store.rootFor(1);
    await mkdir(join(root, 'lib2', 'Moved', '.bookorbit-ink', '8'), { recursive: true });
    await writeFile(join(root, 'lib2', 'Moved', '.bookorbit-ink', '8', '5.pkdrawing'), 'other');
    locations.set(1, { bookId: 1, folderPath: join(root, 'lib2', 'Moved'), loose: false });

    await store.relocate(1, before, await store.rootFor(1));

    expect(await readFile(join(root, 'lib2', 'Moved', '.bookorbit-ink', '7', '100.pkdrawing'), 'utf8')).toBe('mine');
    expect(await exists(join(root, 'lib2', 'Moved', '.bookorbit-ink', '8', '5.pkdrawing'))).toBe(true);
    expect(await exists(before!)).toBe(false);
  });

  it('moves a loose book ink when the book becomes a folder book', async () => {
    await store.write(2, 7, 200, { pkdrawing: Buffer.from('loose') });
    const before = await store.rootFor(2);
    locations.set(2, { bookId: 2, folderPath: join(root, 'lib', 'Now A Folder'), loose: false });

    await store.relocate(2, before, await store.rootFor(2));

    expect(await exists(join(root, 'lib', 'Now A Folder', '.bookorbit-ink', '7', '200.pkdrawing'))).toBe(true);
    expect(await exists(join(root, 'lib', '.bookorbit-ink'))).toBe(false);
  });

  it('deletes the whole ink folder of deleted books', async () => {
    await store.write(1, 7, 100, { pkdrawing: Buffer.from('x') });
    await store.write(2, 7, 200, { pkdrawing: Buffer.from('y') });

    await store.removeRoots(await store.rootsFor([1, 2]));

    expect(await exists(join(root, 'lib', 'Folder Book', '.bookorbit-ink'))).toBe(false);
    expect(await exists(join(root, 'lib', '.bookorbit-ink'))).toBe(false);
  });

  it('deletes only the deleted user ink, when the account deletion is announced', async () => {
    await store.write(1, 7, 100, { pkdrawing: Buffer.from('x') });
    await store.write(1, 8, 101, { pkdrawing: Buffer.from('y') });
    userInkBooks = [1];
    store.onModuleInit();

    const pending: Promise<void>[] = [];
    events.emit(USER_DELETING, { userId: 7, waitFor: (work) => pending.push(work) } satisfies UserDeletingEvent);
    await Promise.all(pending);

    expect(await exists(join(root, 'lib', 'Folder Book', '.bookorbit-ink', '7'))).toBe(false);
    expect(await exists(join(root, 'lib', 'Folder Book', '.bookorbit-ink', '8', '101.pkdrawing'))).toBe(true);
  });

  it('sweeps ink with no live row, stale temp files and the ink of loose books that are gone', async () => {
    await store.write(1, 7, 100, { pkdrawing: Buffer.from('live'), svg: Buffer.from('<svg/>') });
    await store.write(1, 7, 101, { pkdrawing: Buffer.from('orphan') });
    liveInk = [{ id: 100, userId: 7, bookId: 1 }];
    const temp = join(root, 'lib', 'Folder Book', '.bookorbit-ink', '7', '.102.pkdrawing.0b0e9d1c-1111-4222-8333-944455556666.tmp');
    await writeFile(temp, 'partial');
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    await utimes(temp, old, old);
    await mkdir(join(root, 'lib', '.bookorbit-ink', 'book-99', '7'), { recursive: true });
    await writeFile(join(root, 'lib', '.bookorbit-ink', 'book-99', '7', '1.pkdrawing'), 'deleted book');
    await mkdir(join(root, 'lib', 'Folder Book', '.bookorbit-ink', '7', '103.pkdrawing'));

    const result = await store.sweepOrphans([1]);

    expect(result.removedFiles).toBe(3);
    expect((await readdir(join(root, 'lib', 'Folder Book', '.bookorbit-ink', '7'))).sort()).toEqual(['100.pkdrawing', '100.svg', '103.pkdrawing']);
    expect(await exists(join(root, 'lib', '.bookorbit-ink'))).toBe(false);
  });

  it('builds paths from ids and the stored folder only', () => {
    expect(inkRootFor({ bookId: 3, folderPath: '/books/A/B', loose: false })).toBe('/books/A/B/.bookorbit-ink');
    expect(inkRootFor({ bookId: 3, folderPath: '/books/A/b.pdf', loose: true })).toBe('/books/A/.bookorbit-ink/book-3');
  });
});
