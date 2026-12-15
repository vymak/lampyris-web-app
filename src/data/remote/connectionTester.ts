/*
 * Checks a server URL and token before they are saved (Android: RemoteConnectionTester.kt). The caller builds an
 * ApiClient with the candidate credentials; nothing here is cached.
 */
import { FireflyError } from '@/domain/errors';
import type { Currency, ServerInfo } from '@/domain/models';
import type { ApiClient } from '@/data/api/http';
import { int, isObj, obj, str, unexpected } from './dto';
import { readOrNull, toFireflyError } from './rest';

/**
 * At most this much text per answer: the URL is whatever the user typed, so the answer may come from anything, and
 * these three answers are a few kB. More than that is not Firefly III.
 */
const MAX_BODY_CHARS = 1024 * 1024;

async function getJson(client: ApiClient, path: string): Promise<Record<string, unknown>> {
  const response = await client.request('GET', path);
  const length = Number(response.headers.get('Content-Length') ?? 0);
  if (length > MAX_BODY_CHARS) throw new FireflyError('server', 'The response is too large', response.status);
  const text = await response.text();
  if (text.length > MAX_BODY_CHARS) throw new FireflyError('server', 'The response is too large', response.status);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    if (/^\s*</.test(text)) throw new FireflyError('notFireflyApi', 'HTML instead of JSON', response.status);
    throw unexpected((e as Error).message);
  }
  if (!isObj(parsed) || !isObj(parsed.data)) throw unexpected(`${path} has no data`);
  return parsed.data;
}

/** Verifies the URL and token (about/user needs a valid token, so it is the real authentication check). */
export async function testConnection(client: ApiClient): Promise<ServerInfo> {
  try {
    const user = await getJson(client, 'about/user');
    const about = await getJson(client, 'about');
    const currency = await readOrNull(async () => {
      const data = await getJson(client, 'currencies/primary');
      const a = obj(data.attributes);
      const code = str(a.code);
      const id = str(data.id);
      if (code === null || id === null) return null;
      const c: Currency = {
        id,
        code,
        symbol: str(a.symbol) ?? code,
        decimals: int(a.decimal_places) ?? 2,
        name: str(a.name) ?? code,
      };
      return c;
    });
    return {
      version: str(about.version) ?? '',
      apiVersion: str(about.api_version) ?? '',
      userEmail: str(obj(user.attributes).email),
      primaryCurrency: currency,
    };
  } catch (e) {
    throw toFireflyError(e);
  }
}
