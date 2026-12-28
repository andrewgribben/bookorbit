import {
  BadRequestException,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  PayloadTooLargeException,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { Permission } from '@bookorbit/types';
import type { FastifyReply } from 'fastify';
import { createReadStream } from 'fs';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ForbidPermission } from '../../common/decorators/forbid-permission.decorator';
import type { MultipartRequest } from '../../common/types/multipart-request';
import type { RequestUser } from '../../common/types/request-user';
import { INK_FORMATS, MAX_INK_FILE_BYTES, type InkFormat } from '../annotation-ink-store/annotation-ink-store.service';
import { AnnotationInkService } from './annotation-ink.service';
import { AnnotationInkQueryDto } from './dto/annotation-ink.dto';

const CONTENT_TYPES: Record<InkFormat, string> = {
  pkdrawing: 'application/octet-stream',
  svg: 'image/svg+xml; charset=utf-8',
};

@Controller('books/:bookId/annotations/:annotationId/ink')
export class AnnotationInkController {
  constructor(private readonly inkService: AnnotationInkService) {}

  /** Multipart: a required `pkdrawing` file part and an optional `svg` part, each at most 1 MB. */
  @Put()
  @ForbidPermission(Permission.DemoRestricted, 'Demo-restricted account cannot save ink')
  async putInk(
    @Param('bookId', ParseIntPipe) bookId: number,
    @Param('annotationId', ParseIntPipe) annotationId: number,
    @CurrentUser() user: RequestUser,
    @Req() req: MultipartRequest,
  ) {
    const files = await readInkParts(req);
    if (!files.pkdrawing) throw new BadRequestException('A pkdrawing file part is required');
    return this.inkService.putInk(bookId, annotationId, user, { pkdrawing: files.pkdrawing, svg: files.svg });
  }

  @Get()
  async getInk(
    @Param('bookId', ParseIntPipe) bookId: number,
    @Param('annotationId', ParseIntPipe) annotationId: number,
    @CurrentUser() user: RequestUser,
    @Query() query: AnnotationInkQueryDto,
    @Res() reply: FastifyReply,
  ) {
    const format = query.format ?? 'pkdrawing';
    const path = await this.inkService.getInkPath(bookId, annotationId, user, format);
    reply.header('Content-Type', CONTENT_TYPES[format]);
    reply.header('Cache-Control', 'private, no-cache');
    reply.header('X-Content-Type-Options', 'nosniff');
    // A drawing is served from the API origin, so an svg must never run script there.
    if (format === 'svg') reply.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    reply.send(createReadStream(path));
  }

  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ForbidPermission(Permission.DemoRestricted, 'Demo-restricted account cannot delete ink')
  async deleteInk(
    @Param('bookId', ParseIntPipe) bookId: number,
    @Param('annotationId', ParseIntPipe) annotationId: number,
    @CurrentUser() user: RequestUser,
  ) {
    await this.inkService.deleteInk(bookId, annotationId, user);
  }
}

async function readInkParts(req: MultipartRequest): Promise<Partial<Record<InkFormat, Buffer>>> {
  const files: Partial<Record<InkFormat, Buffer>> = {};
  try {
    for await (const part of req.parts({ limits: { files: INK_FORMATS.length, fileSize: MAX_INK_FILE_BYTES } })) {
      if (part.type !== 'file') continue;
      if (!(INK_FORMATS as readonly string[]).includes(part.fieldname)) {
        throw new BadRequestException(`Unknown file part "${part.fieldname}", expected pkdrawing or svg`);
      }
      files[part.fieldname as InkFormat] = await part.toBuffer();
    }
  } catch (error) {
    if (isMultipartFileTooLargeError(error)) throw new PayloadTooLargeException('Each ink file must be at most 1 MB');
    if (error instanceof BadRequestException) throw error;
    throw new BadRequestException('Expected a multipart body with a pkdrawing file part');
  }
  return files;
}

function isMultipartFileTooLargeError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const value = error as { code?: unknown; statusCode?: unknown; message?: unknown };
  if (value.code === 'FST_REQ_FILE_TOO_LARGE') {
    return true;
  }
  return value.statusCode === 413 && typeof value.message === 'string' && value.message.toLowerCase().includes('file too large');
}
