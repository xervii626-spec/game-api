import { Module } from '@nestjs/common';
import { StorageService } from './storage.service';
import { AdminUploadsController } from './admin-uploads.controller';

@Module({
  controllers: [AdminUploadsController],
  providers: [StorageService],
  exports: [StorageService],
})
export class StorageModule {}
