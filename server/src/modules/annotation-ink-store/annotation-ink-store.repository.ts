import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';

import { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { DB } from '../../db';
import * as schema from '../../db/schema';
import { annotations, books } from '../../db/schema';

type Db = NodePgDatabase<typeof schema>;

export interface BookInkLocation {
  bookId: number;
  folderPath: string;
  /** The book is a single file whose own path is `folderPath` rather than a folder of its own. */
  loose: boolean;
}

@Injectable()
export class AnnotationInkStoreRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  private readonly locationColumns = {
    bookId: books.id,
    folderPath: books.folderPath,
    // Qualified by hand: drizzle renders columns of a single-table select unqualified, and inside
    // the subquery a bare "id" would bind to book_files.id.
    loose: sql<boolean>`exists (select 1 from book_files bf where bf.book_id = "books"."id" and bf.absolute_path = "books"."folder_path")`,
  };

  async findLocations(bookIds: readonly number[]): Promise<BookInkLocation[]> {
    if (bookIds.length === 0) return [];
    return this.db
      .select(this.locationColumns)
      .from(books)
      .where(inArray(books.id, [...bookIds]));
  }

  async findLocationPage(libraryIds: readonly number[], afterId: number, limit: number): Promise<BookInkLocation[]> {
    if (libraryIds.length === 0) return [];
    return this.db
      .select(this.locationColumns)
      .from(books)
      .where(and(inArray(books.libraryId, [...libraryIds]), gt(books.id, afterId)))
      .orderBy(asc(books.id))
      .limit(limit);
  }

  async findExistingBookIds(bookIds: readonly number[]): Promise<number[]> {
    if (bookIds.length === 0) return [];
    const rows = await this.db
      .select({ id: books.id })
      .from(books)
      .where(inArray(books.id, [...bookIds]));
    return rows.map((row) => row.id);
  }

  /** Books holding any ink row of this user, trashed ones included, since their files may still be on disk. */
  async findInkBookIdsForUser(userId: number): Promise<number[]> {
    const rows = await this.db
      .selectDistinct({ bookId: annotations.bookId })
      .from(annotations)
      .where(and(eq(annotations.userId, userId), eq(annotations.style, 'ink')));
    return rows.map((row) => row.bookId);
  }

  async findLiveInkIds(bookId: number, annotationIds: readonly number[]): Promise<{ id: number; userId: number }[]> {
    if (annotationIds.length === 0) return [];
    return this.db
      .select({ id: annotations.id, userId: annotations.userId })
      .from(annotations)
      .where(
        and(eq(annotations.bookId, bookId), inArray(annotations.id, [...annotationIds]), eq(annotations.style, 'ink'), isNull(annotations.deletedAt)),
      );
  }
}
