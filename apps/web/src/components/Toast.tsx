import { type ReactNode, createContext, useCallback, useContext, useRef, useState } from 'react';

// Short confirmations after an action ("Reading saved"), shown for a few seconds in one place
// and read out by screen readers (D-087). Errors that need the person to act stay on the page
// as a Notice instead; a toast never holds the only copy of something important.

export type ToastTone = 'success' | 'info' | 'error';

interface ToastItem {
  id: number;
  tone: ToastTone;
  message: string;
}

const ToastContext = createContext<(tone: ToastTone, message: string) => void>(() => undefined);

const SHOWN_MS = 5_000;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const next = useRef(1);
  const dismiss = useCallback((id: number) => {
    setItems((all) => all.filter((t) => t.id !== id));
  }, []);
  const show = useCallback(
    (tone: ToastTone, message: string) => {
      const id = next.current++;
      setItems((all) => [...all.slice(-2), { id, tone, message }]);
      setTimeout(() => dismiss(id), SHOWN_MS);
    },
    [dismiss],
  );
  return (
    <ToastContext.Provider value={show}>
      {children}
      {/* A live region without a role: screen readers read new messages; it is not a page notice. */}
      <div className="mc-toasts" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className="mc-toast" data-tone={t.tone}>
            <span className="mc-toast-dot" aria-hidden="true" />
            <span className="mc-toast-text">{t.message}</span>
            <button
              type="button"
              className="mc-toast-close"
              onClick={() => dismiss(t.id)}
              aria-label="Dismiss message"
            >
              <span aria-hidden="true">×</span>
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

/** `toast('success', 'Reading saved.')` */
export function useToast() {
  return useContext(ToastContext);
}
