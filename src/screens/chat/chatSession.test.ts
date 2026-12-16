import { describe, expect, it } from 'vitest';
import { AiError, EMPTY_CHAT_HISTORY, type AiRepository, type AiSettings, type ChatAnswer, type ChatContext, type ChatHistory, type ChatToolbox } from '@/domain/ai';
import { ChatSession, MAX_MESSAGE_LENGTH, chatSessionFor } from './chatSession';

interface Call {
  message: string;
  history: ChatHistory;
  context: ChatContext;
  onToolCall?: (name: string) => void;
  signal?: AbortSignal;
  resolve: (a: ChatAnswer) => void;
  reject: (e: unknown) => void;
}

/** A fake AI: settings in memory, chat() answers only when the test says so. Never calls Gemini. */
class FakeAi {
  settings: AiSettings = { hasKey: true, modelId: 'gemini-test', modelDisplayName: 'Gemini Test', consentGiven: false, textEntryConsentGiven: false, chatConsentGiven: false, mailConsentGiven: false, importConsentGiven: false };
  listeners = new Set<() => void>();
  calls: Call[] = [];

  constructor(consent: boolean, ready = true) {
    this.settings = { ...this.settings, chatConsentGiven: consent, hasKey: ready };
  }

  set(patch: Partial<AiSettings>) {
    this.settings = { ...this.settings, ...patch };
    this.listeners.forEach((l) => l());
  }

  repo(): AiRepository {
    const unused = () => Promise.reject(new Error('not used'));
    return {
      getSettings: () => this.settings,
      subscribe: (l) => {
        this.listeners.add(l);
        return () => this.listeners.delete(l);
      },
      setChatConsent: async (given) => this.set({ chatConsentGiven: given }),
      chat: (history, message, context, _toolbox, onToolCall, signal) =>
        new Promise<ChatAnswer>((resolve, reject) => {
          signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
          this.calls.push({ message, history, context, onToolCall, signal, resolve, reject });
        }),
      listModels: unused,
      listModelsWithSavedKey: unused,
      saveKey: unused,
      setModel: unused,
      removeKey: unused,
      setConsent: unused,
      setTextEntryConsent: unused,
      scanReceipt: unused,
      parseTransaction: unused,
      suggestRules: unused,
      setMailConsent: unused,
      setImportConsent: unused,
      suggestCategories: unused,
      readMailPayments: unused,
    };
  }

  answer(text: string, toolsUsed: string[] = []) {
    const call = this.calls.at(-1)!;
    call.resolve({ text, history: { contents: [{ role: 'model', text }] }, toolsUsed });
  }
}

const TODAY = '2026-12-15';
const toolbox: ChatToolbox = { tools: [], call: async () => ({}) };

function session(ai: FakeAi, demo = false) {
  let toolboxes = 0;
  const s = new ChatSession({
    ai: ai.repo(),
    toolbox: () => {
      toolboxes++;
      return toolbox;
    },
    context: async () => ({ today: TODAY, currencyCode: 'CZK', demo }),
  });
  return { s, toolboxes: () => toolboxes };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('ChatSession', () => {
  it('asks for consent once, then sends the typed message with the context', async () => {
    const ai = new FakeAi(false);
    const { s, toolboxes } = session(ai, true);
    s.setInput('Kolik jsem utratil?');
    s.sendInput();

    expect(s.getState().showConsent).toBe(true);
    expect(ai.calls).toHaveLength(0);
    expect(s.getState().input).toBe('');

    s.agreeConsent();
    await flush();
    expect(ai.settings.chatConsentGiven).toBe(true);
    expect(s.getState().sending).toBe(true);
    expect(ai.calls).toHaveLength(1);
    expect(ai.calls[0]?.message).toBe('Kolik jsem utratil?');
    expect(ai.calls[0]?.history).toBe(EMPTY_CHAT_HISTORY);
    expect(ai.calls[0]?.context).toEqual({ today: TODAY, currencyCode: 'CZK', demo: true });

    ai.answer('Odpověď', ['get_summary']);
    await flush();
    const messages = s.getState().messages;
    expect(messages.map((m) => m.fromUser)).toEqual([true, false]);
    expect(messages[1]).toMatchObject({ text: 'Odpověď', toolsUsed: ['get_summary'] });
    expect(s.getState().sending).toBe(false);

    // The next message continues the returned history, without asking again.
    expect(s.send('A loni?')).toBe(true);
    await flush();
    expect(s.getState().showConsent).toBe(false);
    expect(ai.calls[1]?.history.contents).toEqual([{ role: 'model', text: 'Odpověď' }]);
    expect(toolboxes()).toBe(1);
  });

  it('declining the consent puts the message back into the input', () => {
    const ai = new FakeAi(false);
    const { s } = session(ai);
    s.send('Otázka');
    s.dismissConsent();
    expect(s.getState()).toMatchObject({ showConsent: false, messages: [], input: 'Otázka' });
    expect(ai.calls).toHaveLength(0);
    expect(ai.settings.chatConsentGiven).toBe(false);
  });

  it('shows the running tool, and a failure can be retried', async () => {
    const ai = new FakeAi(true);
    const { s } = session(ai);
    s.send('Rozpočty?');
    await flush();
    ai.calls[0]?.onToolCall?.('list_budgets');
    expect(s.getState().activeTool).toBe('list_budgets');

    const error = new AiError('quotaExceeded', 'quota', { code: 429 });
    ai.calls[0]?.reject(error);
    await flush();
    expect(s.getState()).toMatchObject({ sending: false, activeTool: null, error });
    expect(s.getState().messages).toHaveLength(1);

    s.retry();
    await flush();
    expect(s.getState().error).toBeNull();
    expect(ai.calls).toHaveLength(2);
    expect(ai.calls[1]?.message).toBe('Rozpočty?');
    ai.answer('Dobře');
    await flush();
    expect(s.getState().messages.map((m) => m.text)).toEqual(['Rozpočty?', 'Dobře']);
  });

  it('retry asks for the consent again when it was withdrawn after the failure', async () => {
    const ai = new FakeAi(true);
    const { s } = session(ai);
    s.send('Otázka');
    await flush();
    ai.calls[0]?.reject(new Error('boom'));
    await flush();
    ai.set({ chatConsentGiven: false });
    s.retry();
    expect(s.getState()).toMatchObject({ showConsent: true, error: null });
    expect(ai.calls).toHaveLength(1);
    s.agreeConsent();
    await flush();
    expect(ai.calls).toHaveLength(2);
  });

  it('withdrawing the consent while an answer is coming stops it', async () => {
    const ai = new FakeAi(true);
    const { s } = session(ai);
    s.send('Otázka');
    await flush();
    const signal = ai.calls[0]?.signal;
    ai.set({ chatConsentGiven: false });
    expect(signal?.aborted).toBe(true);
    await flush();
    expect(s.getState()).toMatchObject({ sending: false, messages: [], input: 'Otázka', error: null });
  });

  it('removing the key while an answer is coming stops it', async () => {
    const ai = new FakeAi(true);
    const { s } = session(ai);
    s.send('Otázka');
    await flush();
    ai.set({ hasKey: false, modelId: null });
    expect(ai.calls[0]?.signal?.aborted).toBe(true);
    expect(s.getState().sending).toBe(false);
    expect(s.canSend()).toBe(false);
  });

  it('a new message after a failure replaces the unanswered one', async () => {
    const ai = new FakeAi(true);
    const { s } = session(ai);
    s.send('První');
    await flush();
    ai.calls[0]?.reject(new Error('boom'));
    await flush();
    s.send('Druhá');
    await flush();
    expect(s.getState().messages.map((m) => m.text)).toEqual(['Druhá']);
    expect(s.getState().error).toBeNull();
  });

  it('stop takes the message back, and a new conversation forgets everything', async () => {
    const ai = new FakeAi(true);
    const { s } = session(ai);
    s.send('Otázka');
    await flush();
    s.cancel();
    expect(ai.calls[0]?.signal?.aborted).toBe(true);
    await flush();
    expect(s.getState()).toMatchObject({ sending: false, messages: [], input: 'Otázka', error: null });

    s.setInput('');
    s.send('Znovu');
    await flush();
    ai.answer('Odpověď');
    await flush();
    s.send('Další');
    await flush();
    s.newConversation();
    expect(s.getState()).toMatchObject({ sending: false, messages: [], error: null, showConsent: false });
    // A late answer of the cancelled request is dropped, and the next question starts a new history.
    ai.calls[2]?.resolve({ text: 'pozdě', history: { contents: [] }, toolsUsed: [] });
    await flush();
    expect(s.getState().messages).toEqual([]);
    s.send('Nová');
    await flush();
    expect(ai.calls[3]?.history).toBe(EMPTY_CHAT_HISTORY);
  });

  it('nothing is sent while the AI is not set up or an answer is coming', async () => {
    const ai = new FakeAi(true, false);
    const { s } = session(ai);
    expect(s.send('Otázka')).toBe(false);
    expect(s.getState().messages).toEqual([]);

    ai.set({ hasKey: true });
    expect(s.send('   ')).toBe(false);
    expect(s.send('Otázka')).toBe(true);
    expect(s.send('Další')).toBe(false);
  });

  it('limits the message length', () => {
    const { s } = session(new FakeAi(true));
    s.setInput('x'.repeat(MAX_MESSAGE_LENGTH + 10));
    expect(s.getState().input).toHaveLength(MAX_MESSAGE_LENGTH);
  });

  it('keeps one session per data source', async () => {
    const ai = new FakeAi(true);
    const a = {};
    const first = chatSessionFor(a, () => session(ai).s);
    expect(chatSessionFor(a, () => session(ai).s)).toBe(first);
    first.send('Otázka');
    await flush();
    const second = chatSessionFor({}, () => session(ai).s);
    expect(second).not.toBe(first);
    expect(ai.calls[0]?.signal?.aborted).toBe(true);
  });
});
