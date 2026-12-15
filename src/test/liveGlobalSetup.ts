/*
 * Vitest global setup of the live tests (only with FIREFLY_LIVE_TESTS=1, see vite.config.ts): after every live test
 * file has run, nothing named TEST_MARK may be left on the test user (accounts, transactions, budgets, categories,
 * tags, piggy banks, subscriptions, rules, rule groups, recurrences, attachments, links, object groups).
 */
import { findLeftovers, TEST_MARK } from './leftovers';
import { liveEnv } from './live';

export default async function setup() {
  const { url, token } = liveEnv();
  const before = await findLeftovers(url, token);
  if (before.length > 0) console.warn(`Leftovers of an earlier run (named "${TEST_MARK}"):\n${before.join('\n')}`);
  return async () => {
    const left = await findLeftovers(url, token);
    if (left.length > 0) throw new Error(`The live tests left data behind:\n${left.join('\n')}`);
    console.log(`Leftover check: nothing named "${TEST_MARK}" is left on the test user.`);
  };
}
