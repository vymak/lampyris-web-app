/*
 * The offline demo mode: realistic sample data in memory, writable, never persisted and never sent anywhere (Android:
 * data/demo, DemoExtrasRepository and DemoAttachmentRepository).
 */
import type { DataSource } from '@/domain/repository';
import { createDemoDataSourceWith } from './dataSource';

/** A new demo data source: the sample data is generated once (on first use) and lives as long as the source. */
export function createDemoDataSource(): DataSource {
  return createDemoDataSourceWith();
}
