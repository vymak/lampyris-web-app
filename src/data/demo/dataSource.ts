/*
 * Assembles the demo repositories on one DemoStore (one ledger, one ChangeEmitter). Tests pass a fixed today and no
 * latency; the app uses createDemoDataSource() from index.ts.
 */
import type { DataSource } from '@/domain/repository';
import { createDemoAttachments } from './attachments';
import { createDemoExtras } from './extras';
import { createDemoFirefly, createDemoManagement } from './repositories';
import { type DemoOptions, DemoStore } from './store';

export function createDemoDataSourceWith(options: DemoOptions = {}): DataSource {
  const store = new DemoStore(options);
  return {
    mode: 'demo',
    firefly: createDemoFirefly(store),
    management: createDemoManagement(store),
    extras: createDemoExtras(store),
    attachments: createDemoAttachments(store),
    changes: store.changes,
  };
}
