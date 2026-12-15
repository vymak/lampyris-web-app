/*
 * "Vytěžit" in the transaction detail opens the edit of the transaction with the attachment to read in the
 * navigation state (Android reads attachments only inside the editor; the web lets the detail start it). Kept apart
 * from the editor screen so the detail does not load the editor's code.
 */

/** An attachment that already exists on the server, read with "Vytěžit" from the transaction detail. */
export interface StoredAttachmentRef {
  id: string;
  name: string;
  mime: string | null;
}

const EXTRACT_STATE_KEY = 'extractAttachment';

/** The navigation state that asks the editor to read [attachment] once it has loaded the transaction. */
export const extractNavigationState = (attachment: StoredAttachmentRef) => ({ [EXTRACT_STATE_KEY]: attachment });

/** The attachment a navigation state asks to read, or null. */
export function extractRequestOf(state: unknown): StoredAttachmentRef | null {
  if (state === null || typeof state !== 'object') return null;
  const value = (state as Record<string, unknown>)[EXTRACT_STATE_KEY] as Partial<StoredAttachmentRef> | null | undefined;
  if (!value || typeof value !== 'object' || typeof value.id !== 'string' || !value.id) return null;
  return { id: value.id, name: typeof value.name === 'string' ? value.name : '', mime: typeof value.mime === 'string' ? value.mime : null };
}
