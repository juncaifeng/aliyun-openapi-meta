import { useEffect, useState } from 'react';
import { CheckCircle2, AlertCircle, Info } from 'lucide-react';

interface Item {
  id: number;
  message: string;
  type: 'success' | 'error' | 'info';
}

export function ToastHost() {
  const [items, setItems] = useState<Item[]>([]);
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      const id = Date.now() + Math.random();
      setItems((prev) => [...prev.slice(-3), { id, message: detail.message, type: detail.type }]);
      setTimeout(() => setItems((prev) => prev.filter((x) => x.id !== id)), 3200);
    };
    window.addEventListener('app-toast', handler);
    return () => window.removeEventListener('app-toast', handler);
  }, []);

  return (
    <div className="fixed top-4 right-4 z-[100] flex flex-col gap-2">
      {items.map((it) => (
        <div
          key={it.id}
          className={`flex items-center gap-2 rounded-lg border px-4 py-2.5 text-sm shadow-lg bg-white ${
            it.type === 'error'
              ? 'border-rose-200 text-rose-700'
              : it.type === 'info'
                ? 'border-sky-200 text-sky-700'
                : 'border-emerald-200 text-emerald-700'
          }`}
        >
          {it.type === 'error' ? <AlertCircle className="w-4 h-4" /> : it.type === 'info' ? <Info className="w-4 h-4" /> : <CheckCircle2 className="w-4 h-4" />}
          <span className="max-w-md">{it.message}</span>
        </div>
      ))}
    </div>
  );
}