import React, { useEffect, useRef, useState } from 'react';
import { Icon } from './Icon';
import { copyText } from '../utils';

export function OdDialog({
  open,
  onClose,
  title,
  subtitle,
  children,
  footer,
  kind = 'modal',
}: {
  open: boolean;
  onClose: () => void;
  title?: React.ReactNode;
  subtitle?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
  kind?: 'modal' | 'modal-lg' | 'drawer';
}) {
  const titleId = React.useId();
  const ref = useRef<HTMLDialogElement | null>(null);
  const prevFocus = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      prevFocus.current = document.activeElement as HTMLElement;
      try { dlg.showModal(); } catch { /* ignore */ }
    } else if (!open && dlg.open) {
      dlg.close();
    }
  }, [open]);

  const restoreFocus = () => {
    const el = prevFocus.current;
    if (el && document.contains(el)) {
      try { el.focus(); } catch { /* ignore */ }
    }
  };

  const handleBackdropClick = (e: React.MouseEvent<HTMLDialogElement>) => {
    const dlg = ref.current;
    if (!dlg || e.target !== dlg) return;
    const inner = dlg.querySelector('.modal-inner, .drawer-inner') as HTMLElement | null;
    const rect = inner ? inner.getBoundingClientRect() : dlg.getBoundingClientRect();
    const x = e.clientX, y = e.clientY;
    if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) {
      onCloseRef.current();
    }
  };

  const body = (
    <div
      className={kind === 'drawer' ? 'drawer-inner' : 'modal-inner'}
      style={kind === 'drawer' ? { display: 'flex', flexDirection: 'column', height: '100%', background: 'var(--surface)', color: 'var(--text)' } : undefined}
    >
      {title !== undefined && (
        <div className="modal-head">
          <div>
            <h2 id={titleId} className="modal-title">{title}</h2>
            {subtitle && <p className="panel-sub">{subtitle}</p>}
          </div>
          <button type="button" className="btn btn-ghost btn-sm btn-icon" onClick={() => onCloseRef.current()} aria-label="关闭">
            <Icon name="x" size={16} />
          </button>
        </div>
      )}
      <div className={kind === 'drawer' ? 'od-scroll' : 'modal-body'} style={kind === 'drawer' ? { flex: 1, padding: 18 } : undefined}>{children}</div>
      {footer && <div className="modal-foot">{footer}</div>}
    </div>
  );

  return (
    <dialog
      ref={ref}
      aria-labelledby={title !== undefined ? titleId : undefined}
      className={kind === 'drawer' ? 'drawer' : `modal ${kind === 'modal-lg' ? 'modal-lg' : ''}`}
      onCancel={(e) => {
        e.preventDefault();
        onCloseRef.current();
      }}
      onClose={restoreFocus}
      onClick={handleBackdropClick}
    >
      {body}
    </dialog>
  );
}

export function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" className="switch" role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)} />
  );
}

export function CopyBtn({ text, label = '复制', small = true }: { text: string; label?: string; small?: boolean }) {
  const [feedback, setFeedback] = useState('');
  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => setFeedback(''), 1800);
    return () => clearTimeout(timer);
  }, [feedback]);
  useEffect(() => setFeedback(''), [text]);
  return (
    <button
      type="button"
      className={`btn ${small ? 'btn-sm ' : ''}btn-outline`}
      aria-live="polite"
      onClick={async () => setFeedback(await copyText(text) ? '已复制' : '复制失败')}
    >
      <Icon name={feedback === '已复制' ? 'check' : feedback ? 'alert' : 'copy'} size={12} /> {feedback || label}
    </button>
  );
}
