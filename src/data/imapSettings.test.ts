/* The local list of processed e-mails (used when the mail server keeps no custom keywords). */
import { beforeEach, describe, expect, it } from 'vitest';
import { mailboxKey, processedIds, rememberProcessed, sameMailbox, type ImapMailbox } from './imapSettings';

class MemoryStorage {
  private items = new Map<string, string>();
  get length() {
    return this.items.size;
  }
  clear() {
    this.items.clear();
  }
  getItem(key: string) {
    return this.items.get(key) ?? null;
  }
  key(i: number) {
    return [...this.items.keys()][i] ?? null;
  }
  removeItem(key: string) {
    this.items.delete(key);
  }
  setItem(key: string, value: string) {
    this.items.set(key, String(value));
  }
}

const mailbox = (user: string): ImapMailbox => ({ preset: 'custom', host: 'IMAP.Example.test', port: 993, security: 'tls', user, markSeen: false, moveTo: null, sinceDays: 90 });

beforeEach(() => {
  (globalThis as { localStorage?: unknown }).localStorage = new MemoryStorage();
});

describe('processed e-mails without keywords', () => {
  it('keeps the ids per mailbox, in order, without repeats', () => {
    const a = mailbox('Me@Example.test');
    rememberProcessed(a, ['<1@x>', '<2@x>']);
    rememberProcessed(a, ['<1@x>', '<3@x>']);
    expect(processedIds(a)).toEqual(['<2@x>', '<1@x>', '<3@x>']);
    expect(processedIds(mailbox('other@example.test'))).toEqual([]);
    expect(mailboxKey(a)).toBe('me@example.test@imap.example.test:993');
  });

  it('keeps only the newest 2000', () => {
    const a = mailbox('me@example.test');
    rememberProcessed(a, Array.from({ length: 2100 }, (_, i) => `<${i}@x>`));
    const ids = processedIds(a);
    expect(ids).toHaveLength(2000);
    expect(ids[0]).toBe('<100@x>');
    expect(ids.at(-1)).toBe('<2099@x>');
  });
});

describe('sameMailbox', () => {
  it('keeps a stored password to its own server and user', () => {
    const a = mailbox('me@example.test');
    expect(sameMailbox(a, { ...a, markSeen: true } as ImapMailbox)).toBe(true);
    expect(sameMailbox(a, { ...a, host: 'imap.seznam.cz' })).toBe(false);
    expect(sameMailbox(a, { ...a, port: 143 })).toBe(false);
    expect(sameMailbox(a, { ...a, user: 'other@example.test' })).toBe(false);
    expect(sameMailbox(null, a)).toBe(false);
  });
});
