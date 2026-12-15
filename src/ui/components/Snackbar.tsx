/*
 * Snackbars: useSnackbar().show(text, { actionLabel, onAction }) from anywhere inside <SnackbarProvider>.
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from './Buttons';

interface SnackbarMessage {
  id: number;
  text: string;
  actionLabel?: string;
  onAction?: () => void;
  durationMs: number;
}

interface SnackbarApi {
  show: (text: string, options?: { actionLabel?: string; onAction?: () => void; durationMs?: number }) => void;
}

const SnackbarContext = createContext<SnackbarApi>({ show: () => undefined });

export function SnackbarProvider({ children }: { children: ReactNode }) {
  const [message, setMessage] = useState<SnackbarMessage | null>(null);
  const counter = useRef(0);
  const show = useCallback<SnackbarApi['show']>((text, options) => {
    counter.current += 1;
    setMessage({ id: counter.current, text, actionLabel: options?.actionLabel, onAction: options?.onAction, durationMs: options?.durationMs ?? (options?.actionLabel ? 8000 : 4000) });
  }, []);

  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage((m) => (m?.id === message.id ? null : m)), message.durationMs);
    return () => window.clearTimeout(timer);
  }, [message]);

  return (
    <SnackbarContext.Provider value={{ show }}>
      {children}
      <div className="lp-snackbar-host" aria-live="polite">
        {message ? (
          <div className="lp-snackbar" key={message.id} role="status">
            <span className="lp-snackbar-text">{message.text}</span>
            {message.actionLabel ? (
              <Button
                variant="text"
                onClick={() => {
                  message.onAction?.();
                  setMessage(null);
                }}
              >
                {message.actionLabel}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </SnackbarContext.Provider>
  );
}

export function useSnackbar(): SnackbarApi {
  return useContext(SnackbarContext);
}
