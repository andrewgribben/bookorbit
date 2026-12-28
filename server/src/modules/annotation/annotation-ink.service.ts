import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';

import type { RequestUser } from '../../common/types/request-user';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { AnnotationInkStore, type InkFormat } from '../annotation-ink-store/annotation-ink-store.service';
import { BookService } from '../book/book.service';
import { INK_ANNOTATION_STYLE } from './annotation.constants';
import { AnnotationRepository } from './annotation.repository';
import { AnnotationResponseDto } from './dto/annotation-response.dto';

@Injectable()
export class AnnotationInkService {
  private readonly logger = new Logger(AnnotationInkService.name);

  constructor(
    private readonly annotationRepo: AnnotationRepository,
    private readonly bookService: BookService,
    private readonly inkStore: AnnotationInkStore,
  ) {}

  /**
   * Replaces the drawing. When the library folder cannot be written and the annotation has no
   * drawing yet, the row is trashed too, so no client is left with an ink annotation that has no ink.
   */
  async putInk(bookId: number, annotationId: number, user: RequestUser, files: { pkdrawing: Buffer; svg?: Buffer }): Promise<AnnotationResponseDto> {
    await this.requireOwnInk(bookId, annotationId, user);
    const event = 'annotation.put_ink';
    const startedAt = Date.now();
    try {
      await this.inkStore.write(bookId, user.id, annotationId, files);
    } catch (error) {
      if (error instanceof ConflictException && !(await this.inkStore.findFile(bookId, user.id, annotationId, 'pkdrawing'))) {
        await this.annotationRepo.softDelete(bookId, annotationId, user.id);
      }
      const errorClass = error instanceof Error ? error.name : 'Error';
      this.logger.warn(
        `[${event}] [fail] bookId=${bookId} userId=${user.id} annotationId=${annotationId} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - ink upload failed`,
      );
      throw error;
    }
    // Bumps the version so other clients of this user pull the new drawing.
    const row = await this.annotationRepo.update(bookId, annotationId, user.id, {});
    if (!row) throw new NotFoundException(this.notFoundMessage(bookId, annotationId));
    return AnnotationResponseDto.from(row);
  }

  async getInkPath(bookId: number, annotationId: number, user: RequestUser, format: InkFormat): Promise<string> {
    await this.requireOwnInk(bookId, annotationId, user);
    const path = await this.inkStore.findFile(bookId, user.id, annotationId, format);
    if (!path) throw new NotFoundException(`No ${format} ink stored for annotation ${annotationId}`);
    return path;
  }

  async deleteInk(bookId: number, annotationId: number, user: RequestUser): Promise<void> {
    await this.requireOwnInk(bookId, annotationId, user);
    await this.inkStore.remove(bookId, user.id, annotationId);
    await this.annotationRepo.update(bookId, annotationId, user.id, {});
  }

  /** Another user's annotation, a trashed one and a non-ink one all answer 404, so ids reveal nothing. */
  private async requireOwnInk(bookId: number, annotationId: number, user: RequestUser): Promise<void> {
    await this.bookService.verifyBookAccess(bookId, user);
    const row = await this.annotationRepo.findById(bookId, annotationId, user.id);
    if (!row || row.style !== INK_ANNOTATION_STYLE) throw new NotFoundException(this.notFoundMessage(bookId, annotationId));
  }

  private notFoundMessage(bookId: number, annotationId: number): string {
    return `Ink annotation ${annotationId} not found for book ${bookId}`;
  }
}
