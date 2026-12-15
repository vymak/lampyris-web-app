/*
 * The AI chat conversation (Android: ui/chat/ChatViewModel.kt). Keeps the conversation in memory only (gone with a
 * page reload or "Nová konverzace"), asks once for the chat consent (AiRepository.setChatConsent) and sends each
 * message with the read-only tools of the toolbox over the app's data (server or demo).
 *
 * Plain TypeScript with a subscribe/getState pair for useSyncExternalStore, so it can outlive the screen like the
 * Android ViewModel that lives on the dashboard's back stack entry: leaving the chat and coming back keeps the
 * conversation (see chatSessionFor).
 */
import { isAbort } from '@/domain/errors';
import { EMPTY_CHAT_HISTORY, isAiReady, type AiRepository, type ChatContext, type ChatHistory, type ChatToolbox } from '@/domain/ai';

/** Longest message the user can type (Android: ChatRequests.MAX_MESSAGE_LENGTH). */
export const MAX_MESSAGE_LENGTH = 2000;

/** One bubble of the chat. toolsUsed: tool names the AI called for this answer (shown under it). */
export interface ChatMessage {
  id: number;
  fromUser: boolean;
  text: string;
  toolsUsed: string[];
}

export interface ChatState {
  messages: ChatMessage[];
  /** An answer is being prepared. */
  sending: boolean;
  /** The tool the AI is running right now (progress text), or null. */
  activeTool: string | null;
  /** The last message got no answer; retry() sends it again. */
  error: unknown;
  /** Ask for the chat consent before the first message. */
  showConsent: boolean;
  /** The message being typed; kept here so it survives leaving the screen. */
  input: string;
}

export const INITIAL_CHAT_STATE: ChatState = {
  messages: [],
  sending: false,
  activeTool: null,
  error: null,
  showConsent: false,
  input: '',
};

export interface ChatSessionDeps {
  ai: AiRepository;
  /** The read-only tools for the current data source; created once, on the first question. */
  toolbox: () => ChatToolbox;
  /** Today, the primary currency and the demo flag for each question. Must not throw. */
  context: () => Promise<ChatContext>;
}

export class ChatSession {
  private state: ChatState = INITIAL_CHAT_STATE;
  private readonly listeners = new Set<() => void>();
  private history: ChatHistory = EMPTY_CHAT_HISTORY;
  private consentGiven: boolean;
  /** The stored chat consent as last read; a change from true to false is a revocation. */
  private storedConsent: boolean;
  private nextId = 0;
  /** Text of the last user message without an answer (failed or waiting for consent). */
  private pendingText: string | null = null;
  private request: AbortController | null = null;
  /** Bumped with every request; answers of an older one are dropped. */
  private seq = 0;
  private toolboxInstance: ChatToolbox | null = null;
  private readonly unsubscribeAi: () => void;

  constructor(private readonly deps: ChatSessionDeps) {
    const settings = deps.ai.getSettings();
    this.consentGiven = settings.chatConsentGiven;
    this.storedConsent = settings.chatConsentGiven;
    this.unsubscribeAi = deps.ai.subscribe(() => this.onSettingsChanged());
  }

  readonly getState = (): ChatState => this.state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Questions can be sent: the AI is set up and no answer is being prepared. */
  canSend(): boolean {
    return isAiReady(this.deps.ai.getSettings()) && !this.state.sending;
  }

  setInput(text: string): void {
    this.update({ input: text.slice(0, MAX_MESSAGE_LENGTH) });
  }

  /** Sends what is typed in the input. */
  sendInput(): void {
    if (this.send(this.state.input)) this.update({ input: '' });
  }

  /** Sends [text] (a suggestion or the typed message). Returns false when nothing was sent (busy, not ready). */
  send(text: string): boolean {
    const message = text.trim().slice(0, MAX_MESSAGE_LENGTH);
    if (message === '' || !this.canSend()) return false;
    // A new message after a failed one replaces the unanswered message.
    const messages = this.state.error != null ? dropLastUnanswered(this.state.messages) : this.state.messages;
    this.update({ messages: [...messages, { id: this.nextId++, fromUser: true, text: message, toolsUsed: [] }], error: null });
    this.pendingText = message;
    if (this.consentGiven) this.ask(message);
    else this.update({ showConsent: true });
    return true;
  }

  agreeConsent(): void {
    if (!this.state.showConsent) return;
    this.consentGiven = true;
    this.update({ showConsent: false });
    // Best effort: without it the dialog comes again next time.
    this.deps.ai.setChatConsent(true).catch((e: unknown) => console.warn(e));
    if (this.pendingText != null) this.ask(this.pendingText);
  }

  /** No consent: the message is taken back into the input field. */
  dismissConsent(): void {
    if (!this.state.showConsent) return;
    const text = this.pendingText;
    this.pendingText = null;
    this.update({ showConsent: false, messages: dropLastUnanswered(this.state.messages) });
    this.restoreInput(text);
  }

  /** Sends the unanswered message again; asks for the consent first when it was withdrawn meanwhile. */
  retry(): void {
    const text = this.pendingText;
    if (text == null || this.state.error == null || this.state.sending) return;
    if (!this.consentGiven) {
      this.update({ error: null, showConsent: true });
      return;
    }
    this.update({ error: null });
    this.ask(text);
  }

  /** Stops waiting for the answer; the message goes back into the input field. */
  cancel(): void {
    if (!this.state.sending) return;
    this.abortRequest();
    const text = this.pendingText;
    this.pendingText = null;
    this.update({ sending: false, activeTool: null, messages: dropLastUnanswered(this.state.messages) });
    this.restoreInput(text);
  }

  /** "Nová konverzace": forgets everything said so far (the typed text stays). */
  newConversation(): void {
    this.abortRequest();
    this.pendingText = null;
    this.history = EMPTY_CHAT_HISTORY;
    this.update({ messages: [], sending: false, activeTool: null, error: null, showConsent: false });
  }

  /** Stops a running request and the settings subscription; the session is not used afterwards. */
  dispose(): void {
    this.abortRequest();
    this.unsubscribeAi();
    this.listeners.clear();
  }

  private onSettingsChanged(): void {
    const settings = this.deps.ai.getSettings();
    const revoked = this.storedConsent && !settings.chatConsentGiven;
    this.storedConsent = settings.chatConsentGiven;
    this.consentGiven = settings.chatConsentGiven;
    // Consent withdrawn, or the key or model removed, while an answer is coming: stop sending data.
    if (revoked || !isAiReady(settings)) this.cancel();
  }

  private ask(text: string): void {
    this.abortRequest();
    const n = ++this.seq;
    const controller = new AbortController();
    this.request = controller;
    this.update({ sending: true, activeTool: null, error: null });
    void (async () => {
      try {
        const context = await this.deps.context();
        if (n !== this.seq) return;
        this.toolboxInstance ??= this.deps.toolbox();
        const answer = await this.deps.ai.chat(
          this.history,
          text,
          context,
          this.toolboxInstance,
          (name) => {
            if (n === this.seq) this.update({ activeTool: name });
          },
          controller.signal,
        );
        if (n !== this.seq) return;
        this.request = null;
        this.history = answer.history;
        this.pendingText = null;
        this.update({
          messages: [...this.state.messages, { id: this.nextId++, fromUser: false, text: answer.text, toolsUsed: answer.toolsUsed }],
          sending: false,
          activeTool: null,
        });
      } catch (e) {
        if (n !== this.seq || controller.signal.aborted || isAbort(e)) return;
        this.request = null;
        this.update({ sending: false, activeTool: null, error: e });
      }
    })();
  }

  private abortRequest(): void {
    this.seq++;
    this.request?.abort();
    this.request = null;
  }

  private restoreInput(text: string | null): void {
    if (text != null && this.state.input === '') this.update({ input: text });
  }

  private update(patch: Partial<ChatState>): void {
    this.state = { ...this.state, ...patch };
    for (const l of [...this.listeners]) l();
  }
}

/** Without the last message when it is the user's own (it got no answer). */
function dropLastUnanswered(messages: ChatMessage[]): ChatMessage[] {
  return messages.at(-1)?.fromUser === true ? messages.slice(0, -1) : messages;
}

let current: { key: object; session: ChatSession } | null = null;

/**
 * The conversation of the data source [key]: the same session while the source stays (leaving and reopening the chat
 * keeps it), a fresh one after the source changed (sign out, demo ↔ server).
 */
export function chatSessionFor(key: object, create: () => ChatSession): ChatSession {
  if (current?.key !== key) {
    current?.session.dispose();
    current = { key, session: create() };
  }
  return current.session;
}
