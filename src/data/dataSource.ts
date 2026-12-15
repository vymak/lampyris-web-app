/*
 * Creates the data source for the connection mode (Android: RoutingFireflyRepository and friends). The remote and
 * demo layers are loaded only when needed, so a server user never downloads the demo data and vice versa.
 */
import type { DataSource } from '@/domain/repository';
import type { ServerInfo } from '@/domain/models';
import { ApiClient, type ApiConfig } from './api/http';
import type { Credentials } from './settings';

export async function serverDataSource(credentials: Credentials, config: ApiConfig): Promise<DataSource> {
  const { createRemoteDataSource } = await import('./remote');
  return createRemoteDataSource(new ApiClient(credentials, config));
}

export async function demoDataSource(): Promise<DataSource> {
  const { createDemoDataSource } = await import('./demo');
  return createDemoDataSource();
}

/** Checks the address and token before they are saved (onboarding, custom headers). */
export async function testServerConnection(credentials: Credentials, config: ApiConfig): Promise<ServerInfo> {
  const { testConnection } = await import('./remote');
  return testConnection(new ApiClient(credentials, config));
}
