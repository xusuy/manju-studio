import React, { createContext, useCallback, useContext, useState } from 'react';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import { cn } from '../utils/format';

export type ToastTone = 'info' | 'success' | 'warn' | 'error';

interface ToastItem {
  id: number;
  tone: ToastTone;
  title: string;
  description?: string;
}

interface ToastContextValue {
  pushToast: (toast: Omit<ToastItem, 'id'>) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

let nextToastId = 1;

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [items, setItems] = useState<ToastItem[]>([]);

  const remove = useCallback((id: number) => {
    setItems((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const pushToast = useCallback(
    (toast: Omit<ToastItem, 'id'>) => {
      const id = nextToastId++;
      setItems((prev) => [...prev.slice(-4), { ...toast, id }]);
      window.setTimeout(() => remove(id), toast.tone === 'error' ? 5200 : 3400);
    },
    [remove]
  );

  return (
    <ToastContext.Provider value={{ pushToast }}>
      {children}
      <div
        className="pointer-events-none fixed bottom-5 right-5 z-[120] flex w-[340px] max-w-[calc(100vw-2rem)] flex-col gap-2.5"
        aria-live="polite"
      >
        {items.map((item) => {
          const Icon =
            item.tone === 'success'
              ? CheckCircle2
              : item.tone === 'error' || item.tone === 'warn'
              ? AlertCircle
              : Info;
          return (
            <div
              key={item.id}
              className={cn(
                'pointer-events-auto animate-cinema-in flex items-start gap-2.5 rounded-lg border px-3.5 py-2.5 shadow-cinema-card backdrop-blur-md',
                item.tone === 'success' && 'border-[#22C55E]/30 bg-[#111714]/95 text-zinc-100',
                item.tone === 'warn' && 'border-[#E5A93C]/35 bg-[#191610]/95 text-zinc-100',
                item.tone === 'error' && 'border-[#EF4444]/40 bg-[#1B1112]/95 text-zinc-100',
                item.tone === 'info' && 'border-white/12 bg-[#181920]/95 text-zinc-100'
              )}
            >
              <Icon
                className={cn(
                  'mt-0.5 h-4 w-4 shrink-0',
                  item.tone === 'success' && 'text-[#22C55E]',
                  item.tone === 'warn' && 'text-[#E5A93C]',
                  item.tone === 'error' && 'text-[#EF4444]',
                  item.tone === 'info' && 'text-[#38BDF8]'
                )}
              />
              <div className="min-w-0 flex-1">
                <p className="text-[13px] font-medium leading-snug">{item.title}</p>
                {item.description && (
                  <p className="mt-0.5 break-words text-[12px] leading-relaxed text-zinc-400">
                    {item.description}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => remove(item.id)}
                className="rounded p-0.5 text-zinc-500 transition hover:bg-white/10 hover:text-zinc-200"
                aria-label="关闭通知"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
};

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error('useToast must be used within ToastProvider');
  }
  return ctx;
}
