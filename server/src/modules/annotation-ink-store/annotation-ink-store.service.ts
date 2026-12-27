import { ConflictException, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { constants as fsConstants } from 'fs';
import { access, cp, mkdir, readdir, rename, rm, rmdir, stat, unlink, writeFile } from 'fs/promises';
import { basename, dirname, join } from 'path';

import { mapWithConcurrency } from '../../common/utils/batch.utils';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { USER_DELETING, UserEventsService, type UserDeletingEvent } from '../user/user-events.service';
import { AnnotationInkStoreRepository, type BookInkLocation } from './annotation-ink-store.repository';

/** Hidden, so the scanner walker and the file watcher never see it. */
export const INK_DIR_NAME = '.bookorbit-ink';
export const INK_FORMATS = ['pkdrawing', 'svg'] as const;
export type InkFormat = (typeof INK_FORMATS)[number];
export const MAX_INK_FILE_BYTES = 1024 * 1024;
export const INK_STORAGE_UNWRITABLE = 'INK_STORAGE_UNWRITABLE';

const DISK_CONCURRENCY = 8;
const SWEEP_PAGE_SIZE = 500;
const STALE_TEMP_MS = 60 * 60 * 1000;
const INK_FILE_PATTERN = /^(\d+)\.(pkdrawing|svg)$/;
const TEMP_FILE_PATTERN = /^\.\d+\.(pkdrawing|svg)\.[0-9a-f-]+\.tmp$/;
const LOOSE_BOOK_DIR_PATTERN = /^book-(\d+)$/;
const UNWRITABLE_CODES = new Set(['EACCES', 'EPERM', 'EROFS', 'ENOSPC', 'EDQUOT', 'ENOENT', 'ENOTDIR']);

/**
 * A folder book keeps `<folder>/.bookorbit-ink/`. A loose single-file book has no folder of its own,
 * so it gets `<parent>/.bookorbit-ink/book-<bookId>/` beside its file. Built from ids and the stored
 * folder path only, never from anything a client sent.
 */
export function inkRootFor(location: BookInkLocation): string {
  return location.loose ? join(dirname(location.folderPath), INK_DIR_NAME, `book-${location.bookId}`) : join(location.folderPath, INK_DIR_NAME);
}

export function inkFilePath(root: string, userId: number, annotationId: number, format: InkFormat): string {
  return join(root, String(userId), `${annotationId}.${format}`);
}

/** The folder the ink root lives in, which must already exist: a missing book folder is not recreated. */
function inkBaseFor(location: BookInkLocation): string {
  return location.loose ? dirname(location.folderPath) : location.folderPath;
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code;
}

function errorParts(error: unknown): { errorClass: string; message: string } {
  return {
    errorClass: error instanceof Error ? error.name : 'Error',
    message: sanitizeLogValue(error instanceof Error ? error.message : String(error)),
  };
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function listDir(path: string): Promise<string[]> {
  try {
    return await readdir(path);
  } catch (error) {
    if (errorCode(error) === 'ENOENT' || errorCode(error) === 'ENOTDIR') return [];
    throw error;
  }
}

/** Removes each directory that is empty, in order, so pass the deepest first. */
async function pruneEmptyDirs(...dirs: string[]): Promise<void> {
  for (const dir of dirs) {
    try {
      await rmdir(dir);
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') return;
    }
  }
}

/** The root, then for a loose book the shared `.bookorbit-ink` above it. Never the book folder itself. */
async function pruneRoot(root: string): Promise<void> {
  await pruneEmptyDirs(root, ...(basename(dirname(root)) === INK_DIR_NAME ? [dirname(root)] : []));
}

async function movePath(from: string, to: string): Promise<void> {
  try {
    await rename(from, to);
  } catch (error) {
    if (errorCode(error) !== 'EXDEV') throw error;
    await cp(from, to, { recursive: true, force: true });
    await rm(from, { recursive: true, force: true });
  }
}

function unwritable(): ConflictException {
  return new ConflictException({
    message: 'The library folder for this book cannot be written, so ink cannot be saved for it',
    errorCode: INK_STORAGE_UNWRITABLE,
  });
}

@Injectable()
export class AnnotationInkStore implements OnModuleInit {
  private readonly logger = new Logger(AnnotationInkStore.name);

  constructor(
    private readonly repo: AnnotationInkStoreRepository,
    private readonly userEvents: UserEventsService,
  ) {}

  onModuleInit(): void {
    this.userEvents.on(USER_DELETING, (event: UserDeletingEvent) => {
      event.waitFor(this.removeUser(event.userId));
    });
  }

  async rootFor(bookId: number): Promise<string | null> {
    const [location] = await this.repo.findLocations([bookId]);
    return location ? inkRootFor(location) : null;
  }

  /** Throws the unwritable conflict when ink could not be written for this book right now. */
  async assertWritable(bookId: number): Promise<void> {
    const [location] = await this.repo.findLocations([bookId]);
    if (!location) throw unwritable();
    try {
      await access(inkBaseFor(location), fsConstants.W_OK);
    } catch {
      throw unwritable();
    }
  }

  /** Replaces the annotation's ink. Each file goes through a temp file and a rename; a missing svg drops the old one. */
  async write(bookId: number, userId: number, annotationId: number, files: { pkdrawing: Buffer; svg?: Buffer }): Promise<void> {
    const [location] = await this.repo.findLocations([bookId]);
    if (!location) throw unwritable();
    const root = inkRootFor(location);
    const userDir = join(root, String(userId));
    try {
      if (!(await exists(inkBaseFor(location)))) throw unwritable();
      await mkdir(userDir, { recursive: true });
      for (const format of INK_FORMATS) {
        const bytes = files[format];
        const target = inkFilePath(root, userId, annotationId, format);
        if (!bytes) {
          await unlink(target).catch((error: unknown) => {
            if (errorCode(error) !== 'ENOENT') throw error;
          });
          continue;
        }
        const temp = join(userDir, `.${annotationId}.${format}.${randomUUID()}.tmp`);
        try {
          await writeFile(temp, bytes);
          await rename(temp, target);
        } catch (error) {
          await unlink(temp).catch(() => undefined);
          throw error;
        }
      }
    } catch (error) {
      if (error instanceof ConflictException) throw error;
      const { errorClass, message } = errorParts(error);
      this.logger.warn(
        `[annotation_ink.write] [fail] bookId=${bookId} userId=${userId} annotationId=${annotationId} errorClass=${errorClass} error="${message}" - ink write failed`,
      );
      if (UNWRITABLE_CODES.has(errorCode(error) ?? '')) throw unwritable();
      throw error;
    }
  }

  async findFile(bookId: number, userId: number, annotationId: number, format: InkFormat): Promise<string | null> {
    const root = await this.rootFor(bookId);
    if (!root) return null;
    const path = inkFilePath(root, userId, annotationId, format);
    return (await exists(path)) ? path : null;
  }

  /** Best effort: a leftover file has no row to reach it and the maintenance sweep removes it. */
  async remove(bookId: number, userId: number, annotationId: number): Promise<void> {
    const root = await this.rootFor(bookId);
    if (!root) return;
    try {
      for (const format of INK_FORMATS) await rm(inkFilePath(root, userId, annotationId, format), { force: true });
      await pruneEmptyDirs(join(root, String(userId)));
      await pruneRoot(root);
    } catch (error) {
      const { errorClass, message } = errorParts(error);
      this.logger.warn(
        `[annotation_ink.remove] [fail] bookId=${bookId} userId=${userId} annotationId=${annotationId} errorClass=${errorClass} error="${message}" - ink delete failed`,
      );
    }
  }

  /** Read before the book rows are deleted; pass the result to removeRoots afterwards. */
  async rootsFor(bookIds: readonly number[]): Promise<string[]> {
    return (await this.repo.findLocations(bookIds)).map(inkRootFor);
  }

  async removeRoots(roots: readonly string[]): Promise<void> {
    if (roots.length === 0) return;
    const event = 'annotation_ink.remove_books';
    const startedAt = Date.now();
    this.logger.log(`[${event}] [start] count=${roots.length} - book ink removal started`);
    const results = await mapWithConcurrency(roots, DISK_CONCURRENCY, async (root) => {
      try {
        await rm(root, { recursive: true, force: true });
        await pruneRoot(root);
        return true;
      } catch (error) {
        const { errorClass, message } = errorParts(error);
        this.logger.warn(
          `[${event}] [fail] path="${sanitizeLogValue(root)}" durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${message}" - book ink removal failed`,
        );
        return false;
      }
    });
    this.logger.log(
      `[${event}] [end] count=${roots.length} durationMs=${Date.now() - startedAt} failed=${results.filter((ok) => !ok).length} - book ink removal completed`,
    );
  }

  /**
   * Moves a book's ink after the book itself moved. Never throws: the book move has already happened,
   * and ink left behind is logged and later swept rather than undoing it.
   */
  async relocate(bookId: number, fromRoot: string | null, toRoot: string | null): Promise<void> {
    if (!fromRoot || !toRoot || fromRoot === toRoot || !(await exists(fromRoot))) return;
    const event = 'annotation_ink.relocate';
    const startedAt = Date.now();
    this.logger.log(`[${event}] [start] bookId=${bookId} - book ink relocation started`);
    try {
      await mkdir(dirname(toRoot), { recursive: true });
      if (!(await exists(toRoot))) {
        await movePath(fromRoot, toRoot);
      } else {
        for (const userEntry of await listDir(fromRoot)) {
          const fromUser = join(fromRoot, userEntry);
          const toUser = join(toRoot, userEntry);
          if (!(await exists(toUser))) {
            await movePath(fromUser, toUser);
            continue;
          }
          for (const file of await listDir(fromUser)) await movePath(join(fromUser, file), join(toUser, file));
        }
        await rm(fromRoot, { recursive: true, force: true });
      }
      await pruneRoot(fromRoot);
      this.logger.log(`[${event}] [end] bookId=${bookId} durationMs=${Date.now() - startedAt} - book ink relocation completed`);
    } catch (error) {
      const { errorClass, message } = errorParts(error);
      this.logger.warn(
        `[${event}] [fail] bookId=${bookId} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${message}" - book ink relocation failed`,
      );
    }
  }

  async removeUser(userId: number): Promise<void> {
    const event = 'annotation_ink.remove_user';
    const startedAt = Date.now();
    try {
      const roots = await this.rootsFor(await this.repo.findInkBookIdsForUser(userId));
      this.logger.log(`[${event}] [start] userId=${userId} bookCount=${roots.length} - user ink removal started`);
      await mapWithConcurrency(roots, DISK_CONCURRENCY, async (root) => {
        await rm(join(root, String(userId)), { recursive: true, force: true });
        await pruneRoot(root);
      });
      this.logger.log(
        `[${event}] [end] userId=${userId} bookCount=${roots.length} durationMs=${Date.now() - startedAt} - user ink removal completed`,
      );
    } catch (error) {
      const { errorClass, message } = errorParts(error);
      this.logger.warn(
        `[${event}] [fail] userId=${userId} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${message}" - user ink removal failed`,
      );
    }
  }

  /**
   * Deletes ink files whose annotation row is gone or trashed, and the ink of loose books that no
   * longer exist, across the given libraries. One page of books at a time.
   */
  async sweepOrphans(libraryIds: readonly number[]): Promise<{ removedFiles: number; checkedBooks: number }> {
    const event = 'annotation_ink.sweep';
    const startedAt = Date.now();
    this.logger.log(`[${event}] [start] libraryCount=${libraryIds.length} - ink orphan sweep started`);
    let removedFiles = 0;
    let checkedBooks = 0;
    const scannedLooseParents = new Set<string>();
    try {
      let afterId = 0;
      for (;;) {
        const page = await this.repo.findLocationPage(libraryIds, afterId, SWEEP_PAGE_SIZE);
        if (page.length === 0) break;
        afterId = page[page.length - 1]!.bookId;
        checkedBooks += page.length;
        const counts = await mapWithConcurrency(page, DISK_CONCURRENCY, (location) => this.sweepBook(location));
        removedFiles += counts.reduce((sum, count) => sum + count, 0);

        const looseParents = [...new Set(page.filter((l) => l.loose).map((l) => dirname(inkRootFor(l))))].filter(
          (parent) => !scannedLooseParents.has(parent),
        );
        for (const parent of looseParents) {
          scannedLooseParents.add(parent);
          removedFiles += await this.sweepLooseParent(parent);
        }
      }
      this.logger.log(
        `[${event}] [end] libraryCount=${libraryIds.length} checkedBooks=${checkedBooks} removedFiles=${removedFiles} durationMs=${Date.now() - startedAt} - ink orphan sweep completed`,
      );
    } catch (error) {
      const { errorClass, message } = errorParts(error);
      this.logger.warn(
        `[${event}] [fail] libraryCount=${libraryIds.length} checkedBooks=${checkedBooks} removedFiles=${removedFiles} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${message}" - ink orphan sweep failed`,
      );
    }
    return { removedFiles, checkedBooks };
  }

  private async sweepBook(location: BookInkLocation): Promise<number> {
    const root = inkRootFor(location);
    const files: { path: string; userId: number; annotationId: number }[] = [];
    let removed = 0;
    for (const userEntry of await listDir(root)) {
      if (!/^\d+$/.test(userEntry)) continue;
      const userDir = join(root, userEntry);
      for (const name of await listDir(userDir)) {
        const match = INK_FILE_PATTERN.exec(name);
        if (
          match &&
          !(await stat(join(userDir, name)).then(
            (info) => info.isFile(),
            () => false,
          ))
        )
          continue;
        if (match) {
          files.push({ path: join(userDir, name), userId: Number(userEntry), annotationId: Number(match[1]) });
        } else if (TEMP_FILE_PATTERN.test(name)) {
          const info = await stat(join(userDir, name)).catch(() => null);
          if (info && Date.now() - info.mtimeMs > STALE_TEMP_MS) {
            await rm(join(userDir, name), { force: true });
            removed++;
          }
        }
      }
    }
    if (files.length === 0 && removed === 0) return 0;
    const live = new Set(
      (await this.repo.findLiveInkIds(location.bookId, [...new Set(files.map((f) => f.annotationId))])).map((row) => `${row.userId}:${row.id}`),
    );
    for (const file of files) {
      if (live.has(`${file.userId}:${file.annotationId}`)) continue;
      await rm(file.path, { force: true });
      removed++;
    }
    for (const userEntry of await listDir(root)) await pruneEmptyDirs(join(root, userEntry));
    await pruneRoot(root);
    return removed;
  }

  private async sweepLooseParent(parent: string): Promise<number> {
    const entries = (await listDir(parent))
      .map((name) => ({ name, bookId: Number(LOOSE_BOOK_DIR_PATTERN.exec(name)?.[1] ?? NaN) }))
      .filter((entry) => Number.isInteger(entry.bookId));
    if (entries.length === 0) return 0;
    const existing = new Set(await this.repo.findExistingBookIds(entries.map((entry) => entry.bookId)));
    let removed = 0;
    for (const entry of entries) {
      if (existing.has(entry.bookId)) continue;
      const dir = join(parent, entry.name);
      for (const userEntry of await listDir(dir)) removed += (await listDir(join(dir, userEntry))).length;
      await rm(dir, { recursive: true, force: true });
    }
    await pruneEmptyDirs(parent);
    return removed;
  }
}
