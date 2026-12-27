import { IsIn, IsOptional } from 'class-validator';

import { INK_FORMATS, type InkFormat } from '../../annotation-ink-store/annotation-ink-store.service';

export class AnnotationInkQueryDto {
  @IsOptional()
  @IsIn(INK_FORMATS)
  format?: InkFormat;
}
