// 轻提示（沿用定稿原型 Toast 外观），以 Context 形式供各游戏舞台与语音胶囊调用。
import { AnimatePresence, motion } from 'motion/react';
import { Undo2 } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

export interface ToastInput {
  readonly icon?: ReactNode;
  readonly text: string;
  readonly tone?: 'info' | 'error';
  readonly undo?: () => void;
}

interface ToastMsg extends ToastInput {
  readonly id: number;
}

const ToastContext = createContext<(msg: ToastInput) => void>(() => undefined);

export function useToast(): (msg: ToastInput) => void {
  return useContext(ToastContext);
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [msg, setMsg] = useState<ToastMsg | null>(null);
  const seq = useRef(1);
  const say = useCallback((m: ToastInput) => setMsg({ ...m, id: seq.current++ }), []);
  const close = useCallback(() => setMsg(null), []);

  useEffect(() => {
    if (!msg) return;
    const t = setTimeout(close, msg.undo ? 4_500 : 3_200);
    return () => clearTimeout(t);
  }, [msg, close]);

  const value = useMemo(() => say, [say]);
  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="pointer-events-none fixed inset-x-0 top-[112px] z-[60] flex justify-center px-3 md:top-[80px]">
        <AnimatePresence>
          {msg && (
            <motion.div
              key={msg.id}
              role="status"
              initial={{ y: 16, opacity: 0, scale: 0.96 }}
              animate={{ y: 0, opacity: 1, scale: 1 }}
              exit={{ y: 10, opacity: 0 }}
              transition={{ type: 'spring', stiffness: 380, damping: 28 }}
              className={
                'glass pointer-events-auto flex min-h-10 max-w-full items-center gap-2 rounded-full py-1.5 pl-3 pr-1.5 text-[13px] font-medium shadow-[var(--shadow-float)] ' +
                (msg.tone === 'error' ? 'text-bad ring-1 ring-bad/40' : 'text-ivory-50')
              }
            >
              {msg.icon}
              <span className="min-w-0">{msg.text}</span>
              {msg.undo ? (
                <button
                  type="button"
                  onClick={() => {
                    msg.undo?.();
                    close();
                  }}
                  className="ml-1 flex h-7 shrink-0 items-center gap-1 rounded-full bg-ivory-50 px-2.5 text-[12px] font-bold text-base-950"
                >
                  <Undo2 className="size-3.5" />
                  撤销
                </button>
              ) : (
                <span className="w-1.5" />
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </ToastContext.Provider>
  );
}
