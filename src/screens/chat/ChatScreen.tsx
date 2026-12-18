/*
 * The AI chat (Android: ui/chat/ChatScreen.kt): a conversation with the AI about the user's own data, read through
 * read-only tools over the current data source (server or demo). It opens from the dashboard's top bar, which offers
 * it only while an AI key and model are set. The conversation lives in a ChatSession that outlasts the screen (as the
 * Android ViewModel on the dashboard's back stack entry) and is kept in memory only.
 *
 * The parts below (intro, messages, input bar, consent) also make the desktop side panel (ChatPanel.tsx), which
 * shares the same conversation; each question then carries a description of the screen beside it.
 */
import { useLayoutEffect, useMemo, useRef, useSyncExternalStore, type KeyboardEvent, type RefObject } from 'react';
import { useNavigate, type NavigateFunction } from 'react-router';
import { useAi, useAiSettings } from '@/app/ai';
import { shownScreens } from '@/ui/screenContext';
import { useData } from '@/app/data';
import { paths } from '@/app/paths';
import { aiErrorMessage, createChatToolbox } from '@/data/ai';
import { isAiReady, type AiRepository } from '@/domain/ai';
import type { DataSource } from '@/domain/repository';
import { t } from '@/i18n/i18n';
import { today } from '@/lib/dates';
import { Button, IconButton } from '@/ui/components/Buttons';
import { CircleIcon } from '@/ui/components/Cards';
import { ConfirmDialog } from '@/ui/components/Dialogs';
import { Chip } from '@/ui/components/Fields';
import { Screen } from '@/ui/components/Screen';
import { EmptyState } from '@/ui/components/States';
import { ChatMarkdown } from './ChatMarkdown';
import { describeScreen } from './chatScreenContext';
import { ChatSession, MAX_MESSAGE_LENGTH, chatSessionFor, type ChatMessage, type ChatState } from './chatSession';
import { CHAT_SUGGESTIONS, chatProgressText, chatToolsUsedText } from './chatTools';
import './chat.css';

/** The conversation of the current data source, its state and whether the AI is set up. */
export function useChatSession() {
  const ai = useAi();
  const settings = useAiSettings();
  const source = useData();
  const ready = isAiReady(settings);
  const session = useMemo(() => chatSessionFor(source, () => createSession(ai, source)), [ai, source]);
  const state = useSyncExternalStore(session.subscribe, session.getState, session.getState);
  const modelName = settings.modelDisplayName?.trim() || settings.modelId;
  return { session, state, ready, modelName, canSend: ready && !state.sending };
}

export default function ChatScreen() {
  const navigate = useNavigate();
  const { session, state, ready, modelName, canSend } = useChatSession();

  return (
    <Screen
      title={t('chat_title')}
      onBack={() => goBack(navigate, paths.dashboard())}
      actions={
        state.messages.length > 0 || state.sending ? (
          <IconButton icon="AddComment" label={t('chat_new')} tone="on-surface" onClick={() => session.newConversation()} />
        ) : null
      }
    >
      <div className="chat-page">
        <div className="chat-body">
          <ChatBody session={session} state={state} ready={ready} modelName={modelName} canSend={canSend} />
        </div>
        {ready ? <ChatInputBar session={session} input={state.input} canSend={canSend} /> : null}
      </div>
      <ChatConsent session={session} state={state} />
    </Screen>
  );
}

/** The not-set-up state, the intro with suggestions, or the messages. */
export function ChatBody({
  session, state, ready, modelName, canSend, scroller, extraSuggestions,
}: {
  session: ChatSession;
  state: ChatState;
  ready: boolean;
  modelName: string | null;
  canSend: boolean;
  /** The panel's own scroll container (else the window). */
  scroller?: RefObject<HTMLElement | null>;
  /** Questions about the screen beside the panel, offered first. */
  extraSuggestions?: { title: string; keys: string[] };
}) {
  const navigate = useNavigate();
  if (!ready) {
    return (
      <EmptyState
        icon="KeyOff"
        title={t('chat_title')}
        message={t('chat_not_ready')}
        action={
          <Button variant="tonal" icon="Settings" onClick={() => void navigate(paths.settings())}>
            {t('common_settings')}
          </Button>
        }
      />
    );
  }
  if (state.messages.length === 0 && !state.sending && state.error == null) {
    return <ChatIntro modelName={modelName} canSend={canSend} onSuggestion={(text) => session.send(text)} extra={extraSuggestions} />;
  }
  return <ChatMessages state={state} scroller={scroller} onCancel={() => session.cancel()} onRetry={() => session.retry()} />;
}

/** The one-time chat consent before the first question. */
export function ChatConsent({ session, state }: { session: ChatSession; state: ChatState }) {
  return state.showConsent ? (
    <ConfirmDialog
      icon="Chat"
      title={t('ai_chat_consent_title')}
      // Web: the side panel also sends what is open beside it (chatScreenContext.ts).
      text={`${t('ai_chat_consent_text')}\n\n${t('web_chat_consent_screen')}`}
      confirmLabel={t('ai_consent_agree')}
      onConfirm={() => session.agreeConsent()}
      onDismiss={() => session.dismissConsent()}
    />
  ) : null;
}

/** A session for [source]: its toolbox, and the context of every question (today, primary currency, demo, screen). */
function createSession(ai: AiRepository, source: DataSource): ChatSession {
  // Read once; a failure is retried with the next question (the context then goes without a currency).
  let currencyCode: string | undefined;
  return new ChatSession({
    ai,
    toolbox: () => createChatToolbox(source),
    context: async () => {
      if (currencyCode === undefined) {
        try {
          currencyCode = (await source.firefly.primaryCurrency()).code;
        } catch (e) {
          console.warn(e);
        }
      }
      // What is open beside the side panel when the question is sent (null on the chat's own page).
      const screen = describeScreen(window.location.pathname, window.location.search, shownScreens());
      return { today: today(), currencyCode: currencyCode ?? null, demo: source.mode === 'demo', screen };
    },
  });
}

/** Back to the previous screen, or to [fallback] when the app was opened on this URL. */
function goBack(navigate: NavigateFunction, fallback: string): void {
  const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
  if (idx > 0) void navigate(-1);
  else void navigate(fallback, { replace: true });
}

function ChatIntro({
  modelName, canSend, onSuggestion, extra,
}: { modelName: string | null; canSend: boolean; onSuggestion: (text: string) => void; extra?: { title: string; keys: string[] } }) {
  const chip = (key: string) => {
    const text = t(key);
    // The sparkle marks a question that is sent on click (a bare outline reads as a passive tag).
    return <Chip key={key} assist icon="AutoAwesome" label={text} disabled={!canSend} onClick={() => onSuggestion(text)} />;
  };
  const here = extra?.keys ?? [];
  return (
    <div className="chat-intro">
      <CircleIcon icon="AutoAwesome" size={80} background="var(--primary-container)" color="var(--on-primary-container)" />
      <h2 className="title-large chat-intro-title">{t('chat_empty_title')}</h2>
      <p className="body-medium chat-intro-text">{t('chat_empty_text')}</p>
      {modelName ? <p className="body-small chat-intro-model">{t('chat_empty_model', modelName)}</p> : null}
      {here.length > 0 ? (
        <>
          <h3 className="label-large chat-intro-suggestions-label">{extra!.title}</h3>
          <div className="chat-suggestions">{here.map(chip)}</div>
        </>
      ) : null}
      <h3 className="label-large chat-intro-suggestions-label">{t('chat_suggestions')}</h3>
      <div className="chat-suggestions">{(here.length > 0 ? CHAT_SUGGESTIONS.slice(0, 2) : CHAT_SUGGESTIONS).map(chip)}</div>
    </div>
  );
}

function ChatMessages({ state, scroller, onCancel, onRetry }: { state: ChatState; scroller?: RefObject<HTMLElement | null>; onCancel: () => void; onRetry: () => void }) {
  const first = useRef(true);
  // Keep the newest message in view, as the Android list does.
  useLayoutEffect(() => {
    const behavior = first.current ? 'auto' : 'smooth';
    const el = scroller?.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior });
    else window.scrollTo({ top: document.documentElement.scrollHeight, behavior });
    first.current = false;
  }, [state.messages.length, state.sending, state.error != null, scroller]);
  return (
    <div className="chat-messages">
      {state.messages.map((m) => (
        <MessageBubble key={m.id} message={m} />
      ))}
      {state.sending ? (
        <div className="chat-pending" aria-live="polite">
          <span className="lp-spinner small" aria-hidden />
          <span className="body-medium chat-pending-text">{chatProgressText(state.activeTool)}</span>
          <Button variant="text" onClick={onCancel}>
            {t('chat_stop')}
          </Button>
        </div>
      ) : state.error != null ? (
        <div className="chat-error" role="alert">
          <p className="body-medium">{aiErrorMessage(state.error)}</p>
          <Button variant="text" onClick={onRetry}>
            {t('chat_retry')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function MessageBubble({ message }: { message: ChatMessage }) {
  const used = message.fromUser ? null : chatToolsUsedText(message.toolsUsed);
  return (
    <div className={`chat-row ${message.fromUser ? 'user' : 'ai'}`}>
      <div className="chat-bubble body-large">
        {message.fromUser ? message.text : <ChatMarkdown text={message.text} />}
        {used ? <div className="label-small chat-used">{used}</div> : null}
      </div>
    </div>
  );
}

export function ChatInputBar({ session, input, canSend }: { session: ChatSession; input: string; canSend: boolean }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  // Grows with the text up to five lines (max-height in chat.css), then scrolls.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [input]);

  const send = () => {
    session.sendInput();
    ref.current?.focus();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter sends, Shift+Enter adds a line (not while an IME composes a word).
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (canSend) send();
    }
  };

  return (
    <div className="chat-input-bar">
      <textarea
        ref={ref}
        className="chat-input"
        rows={1}
        value={input}
        maxLength={MAX_MESSAGE_LENGTH}
        placeholder={t('chat_input_hint')}
        aria-label={t('chat_input_hint')}
        onChange={(e) => session.setInput(e.target.value)}
        onKeyDown={onKeyDown}
      />
      <IconButton className="chat-send" icon="Send" label={t('chat_send')} disabled={!canSend || input.trim() === ''} onClick={send} />
    </div>
  );
}
