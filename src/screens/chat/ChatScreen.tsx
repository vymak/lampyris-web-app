/*
 * The AI chat (Android: ui/chat/ChatScreen.kt): a conversation with the AI about the user's own data, read through
 * read-only tools over the current data source (server or demo). It opens from the dashboard's top bar, which offers
 * it only while an AI key and model are set. The conversation lives in a ChatSession that outlasts the screen (as the
 * Android ViewModel on the dashboard's back stack entry) and is kept in memory only.
 */
import { useLayoutEffect, useMemo, useRef, useSyncExternalStore, type KeyboardEvent } from 'react';
import { useNavigate, type NavigateFunction } from 'react-router';
import { useAi, useAiSettings } from '@/app/ai';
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
import { ChatSession, MAX_MESSAGE_LENGTH, chatSessionFor, type ChatMessage, type ChatState } from './chatSession';
import { CHAT_SUGGESTIONS, chatProgressText, chatToolsUsedText } from './chatTools';
import './chat.css';

export default function ChatScreen() {
  const navigate = useNavigate();
  const ai = useAi();
  const settings = useAiSettings();
  const source = useData();
  const ready = isAiReady(settings);
  const session = useMemo(() => chatSessionFor(source, () => createSession(ai, source)), [ai, source]);
  const state = useSyncExternalStore(session.subscribe, session.getState, session.getState);
  const modelName = settings.modelDisplayName?.trim() || settings.modelId;
  const canSend = ready && !state.sending;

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
          {!ready ? (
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
          ) : state.messages.length === 0 && !state.sending && state.error == null ? (
            <ChatIntro modelName={modelName} canSend={canSend} onSuggestion={(text) => session.send(text)} />
          ) : (
            <ChatMessages state={state} onCancel={() => session.cancel()} onRetry={() => session.retry()} />
          )}
        </div>
        {ready ? <ChatInputBar session={session} input={state.input} canSend={canSend} /> : null}
      </div>
      {state.showConsent ? (
        <ConfirmDialog
          icon="Chat"
          title={t('ai_chat_consent_title')}
          text={t('ai_chat_consent_text')}
          confirmLabel={t('ai_consent_agree')}
          onConfirm={() => session.agreeConsent()}
          onDismiss={() => session.dismissConsent()}
        />
      ) : null}
    </Screen>
  );
}

/** A session for [source]: its toolbox, and the context of every question (today, primary currency, demo). */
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
      return { today: today(), currencyCode: currencyCode ?? null, demo: source.mode === 'demo' };
    },
  });
}

/** Back to the previous screen, or to [fallback] when the app was opened on this URL. */
function goBack(navigate: NavigateFunction, fallback: string): void {
  const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
  if (idx > 0) void navigate(-1);
  else void navigate(fallback, { replace: true });
}

function ChatIntro({ modelName, canSend, onSuggestion }: { modelName: string | null; canSend: boolean; onSuggestion: (text: string) => void }) {
  return (
    <div className="chat-intro">
      <CircleIcon icon="AutoAwesome" size={80} background="var(--primary-container)" color="var(--on-primary-container)" />
      <h2 className="title-large chat-intro-title">{t('chat_empty_title')}</h2>
      <p className="body-medium chat-intro-text">{t('chat_empty_text')}</p>
      {modelName ? <p className="body-small chat-intro-model">{t('chat_empty_model', modelName)}</p> : null}
      <h3 className="label-large chat-intro-suggestions-label">{t('chat_suggestions')}</h3>
      <div className="chat-suggestions">
        {CHAT_SUGGESTIONS.map((key) => {
          const text = t(key);
          // The sparkle marks a question that is sent on click (a bare outline reads as a passive tag).
          return <Chip key={key} assist icon="AutoAwesome" label={text} disabled={!canSend} onClick={() => onSuggestion(text)} />;
        })}
      </div>
    </div>
  );
}

function ChatMessages({ state, onCancel, onRetry }: { state: ChatState; onCancel: () => void; onRetry: () => void }) {
  const first = useRef(true);
  // Keep the newest message in view, as the Android list does.
  useLayoutEffect(() => {
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: first.current ? 'auto' : 'smooth' });
    first.current = false;
  }, [state.messages.length, state.sending, state.error != null]);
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

function ChatInputBar({ session, input, canSend }: { session: ChatSession; input: string; canSend: boolean }) {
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
