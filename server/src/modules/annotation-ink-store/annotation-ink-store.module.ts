import { Module } from '@nestjs/common';

import { UserModule } from '../user/user.module';
import { AnnotationInkStoreRepository } from './annotation-ink-store.repository';
import { AnnotationInkStore } from './annotation-ink-store.service';

@Module({
  imports: [UserModule],
  providers: [AnnotationInkStoreRepository, AnnotationInkStore],
  exports: [AnnotationInkStore],
})
export class AnnotationInkStoreModule {}
