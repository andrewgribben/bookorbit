import { Module } from '@nestjs/common';

import { AnnotationInkStoreModule } from '../annotation-ink-store/annotation-ink-store.module';
import { BookModule } from '../book/book.module';
import { AchievementModule } from '../achievement/achievement.module';
import { LibraryModule } from '../library/library.module';
import { PositionConverterModule } from '../position-converter/position-converter.module';
import { AnnotationController } from './annotation.controller';
import { AnnotationInkController } from './annotation-ink.controller';
import { AnnotationInkService } from './annotation-ink.service';
import { AnnotationExportService } from './annotation-export.service';
import { AnnotationHubController } from './annotation-hub.controller';
import { AnnotationHubService } from './annotation-hub.service';
import { AnnotationConversionService } from './annotation-conversion.service';
import { AnnotationPositionRepository } from './annotation-position.repository';
import { AnnotationRepository } from './annotation.repository';
import { AnnotationService } from './annotation.service';
import { AnnotationSyncRepository } from './annotation-sync.repository';
import { AnnotationSyncService } from './annotation-sync.service';
import { DevicePositionRebuilderRegistry } from './device-position-rebuilder';

@Module({
  imports: [BookModule, AchievementModule, PositionConverterModule, LibraryModule, AnnotationInkStoreModule],
  controllers: [AnnotationController, AnnotationHubController, AnnotationInkController],
  providers: [
    AnnotationService,
    AnnotationInkService,
    AnnotationRepository,
    AnnotationPositionRepository,
    AnnotationSyncRepository,
    AnnotationSyncService,
    AnnotationConversionService,
    AnnotationExportService,
    AnnotationHubService,
    DevicePositionRebuilderRegistry,
  ],
  exports: [AnnotationSyncService, AnnotationHubService, AnnotationConversionService, DevicePositionRebuilderRegistry],
})
export class AnnotationModule {}
