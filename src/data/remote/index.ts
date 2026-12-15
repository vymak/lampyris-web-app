/*
 * The 'server' data source: every repository over the Firefly III REST API v1 through one ApiClient, with one shared
 * ChangeEmitter that every successful write of any repository emits on. Only FireflyError (or an abort) escapes.
 */
import type { ApiClient } from '@/data/api/http';
import { ChangeEmitter, type DataSource } from '@/domain/repository';
import { RemoteAttachmentRepository } from './remoteAttachments';
import { RemoteExtrasRepository } from './remoteExtras';
import { RemoteFireflyRepository } from './remoteFirefly';
import { RemoteManagementRepository } from './remoteManagement';
import { Rest, guarded } from './rest';

export { testConnection } from './connectionTester';

export function createRemoteDataSource(client: ApiClient): DataSource {
  const changes = new ChangeEmitter();
  const rest = new Rest(client);
  return {
    mode: 'server',
    firefly: guarded(new RemoteFireflyRepository(rest, changes)),
    management: guarded(new RemoteManagementRepository(rest, changes)),
    extras: guarded(new RemoteExtrasRepository(rest, changes)),
    attachments: guarded(new RemoteAttachmentRepository(rest, changes)),
    changes,
  };
}
