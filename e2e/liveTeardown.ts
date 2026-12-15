/*
 * Playwright global teardown: after a LIVE run (FIREFLY_LIVE_TESTS=1) nothing named TEST_MARK may be left on the
 * Firefly III test user. Does nothing in Demo runs.
 */
import { findLeftovers, TEST_MARK } from '../src/test/leftovers';
import { LIVE, liveEnv } from './helpers';

export default async function liveTeardown(): Promise<void> {
  if (!LIVE) return;
  const { url, token } = liveEnv();
  const left = await findLeftovers(url.replace(/\/+$/, ''), token);
  if (left.length > 0) throw new Error(`The live specs left data behind:\n${left.join('\n')}`);
  console.log(`Leftover check: nothing named "${TEST_MARK}" is left on the test user.`);
}
