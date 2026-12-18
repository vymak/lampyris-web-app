/*
 * The AI chat as a side panel on every page (web only, desktop width): docked at the right edge beside the screen,
 * not over it, and open across navigation (below 1400 px the side menu narrows to a rail meanwhile). The same conversation as the chat page (ChatScreen.tsx). Each question
 * carries a description of the screen beside it (chatScreenContext.ts), and the empty panel offers questions about
 * that screen.
 */
import { useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { paths } from '@/app/paths';
import { t } from '@/i18n/i18n';
import { IconButton } from '@/ui/components/Buttons';
import { Icon } from '@/ui/Icon';
import { useHotkeys } from '@/ui/useHotkeys';
import { isTypingTarget } from '@/ui/hotkeys';
import { ChatBody, ChatConsent, ChatInputBar, useChatSession } from './ChatScreen';
import { screenKindOf, screenSuggestions } from './chatScreenContext';
import { setChatPanelOpen } from './chatPanelStore';
import './chat.css';

export function ChatPanel() {
  const navigate = useNavigate();
  const location = useLocation();
  const { session, state, ready, modelName, canSend } = useChatSession();
  const rootRef = useRef<HTMLElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const here = screenSuggestions(screenKindOf(location.pathname));

  // Opening the panel puts the cursor into its input.
  useEffect(() => {
    rootRef.current?.querySelector<HTMLTextAreaElement>('.chat-input')?.focus();
  }, []);

  const close = () => setChatPanelOpen(false);
  // Esc inside the panel closes it (a text field is left first, like a pane).
  useHotkeys(
    [
      {
        keys: 'escape',
        allowInInputs: true,
        scope: () => rootRef.current,
        when: (e) => !e.defaultPrevented && !!rootRef.current?.contains(e.target as Node),
        handler: (e) => {
          const target = e.target as HTMLTextAreaElement | null;
          if (target && isTypingTarget(target) && target.value) target.blur();
          else close();
        },
      },
    ],
    [],
  );

  return (
    <aside ref={rootRef} className="lp-chat-panel" aria-label={t('web_chat_panel')}>
      <header className="lp-chat-panel-head">
        <Icon icon="AutoAwesome" size={20} style={{ color: 'var(--primary)' }} />
        <h2 className="title-medium grow">{t('chat_title')}</h2>
        {state.messages.length > 0 || state.sending ? (
          <IconButton icon="AddComment" label={t('chat_new')} tone="on-surface" onClick={() => session.newConversation()} />
        ) : null}
        <IconButton
          icon="OpenInNew"
          label={t('web_chat_full_page')}
          tone="on-surface"
          onClick={() => {
            close();
            void navigate(paths.chat());
          }}
        />
        <IconButton icon="Close" label={t('web_chat_panel_close')} tone="on-surface" onClick={close} />
      </header>
      <div ref={scrollRef} className="lp-chat-panel-scroll">
        <div className="chat-body">
          <ChatBody
            session={session}
            state={state}
            ready={ready}
            modelName={modelName}
            canSend={canSend}
            scroller={scrollRef}
            extraSuggestions={{ title: t('web_chat_suggestions_here'), keys: here }}
          />
        </div>
      </div>
      {ready ? (
        <div className="lp-chat-panel-input">
          <ChatInputBar session={session} input={state.input} canSend={canSend} />
          <p className="label-small lp-chat-panel-note">{t('web_chat_screen_aware')}</p>
        </div>
      ) : null}
      <ChatConsent session={session} state={state} />
    </aside>
  );
}
