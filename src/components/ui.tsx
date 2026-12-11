import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Ban,
  CalendarCheck,
  CircleCheck,
  CircleExclamationPoint,
  Minus,
  Plus,
  UserCheck,
  UserX,
  Utensils,
  X,
} from 'lucide-react';
import { STATUS_LABEL } from '../domain/rules';
import type { ReservationStatus } from '../domain/types';

const STATUS_ICON: Record<ReservationStatus, typeof CalendarCheck> = {
  booked: CalendarCheck,
  arrived: UserCheck,
  seated: Utensils,
  completed: CircleCheck,
  cancelled: Ban,
  no_show: UserX,
};

export function StatusBadge({ status }: { status: ReservationStatus }) {
  const Icon = STATUS_ICON[status];
  return (
    <span className={`badge badge-${status}`}>
      <Icon size={13} aria-hidden="true" />
      {STATUS_LABEL[status]}
    </span>
  );
}

/** Native <dialog> as a modal: focus trap, Escape to close, focus restored on close. */
export function Modal({
  labelledBy,
  className = '',
  onClose,
  children,
}: {
  labelledBy: string;
  className?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    if (dialog && !dialog.open) dialog.showModal();
    return () => {
      if (dialog?.open) dialog.close();
      previouslyFocused?.focus?.();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={`modal ${className}`}
      aria-labelledby={labelledBy}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onMouseDown={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      {children}
    </dialog>
  );
}

export function ModalHeader({ id, title, subtitle, onClose }: { id: string; title: string; subtitle?: string; onClose: () => void }) {
  return (
    <div className="modal-head">
      <div>
        <h2 id={id}>{title}</h2>
        {subtitle && <p className="modal-sub">{subtitle}</p>}
      </div>
      <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
        <X size={18} aria-hidden="true" />
      </button>
    </div>
  );
}

export function Field({
  id,
  label,
  error,
  hint,
  children,
}: {
  id: string;
  label: string;
  error?: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className={`field ${error ? 'has-error' : ''}`}>
      <label htmlFor={id}>{label}</label>
      {children}
      {error ? (
        <p className="field-error" id={`${id}-error`}>
          <CircleExclamationPoint size={14} aria-hidden="true" /> {error}
        </p>
      ) : (
        hint && (
          <p className="hint" id={`${id}-hint`}>
            {hint}
          </p>
        )
      )}
    </div>
  );
}

export const describedBy = (id: string, error?: string, hint?: string) =>
  error ? `${id}-error` : hint ? `${id}-hint` : undefined;

export function PartyStepper({
  id,
  value,
  onChange,
  invalid,
  ariaDescribedBy,
  max = 20,
}: {
  id: string;
  value: number;
  onChange: (n: number) => void;
  invalid?: boolean;
  ariaDescribedBy?: string;
  max?: number;
}) {
  const safe = Number.isFinite(value) ? value : 0;
  return (
    <div className="stepper">
      <button
        type="button"
        className="stepper-btn"
        aria-label="Decrease party size"
        onClick={() => onChange(Math.max(1, safe - 1))}
        disabled={safe <= 1}
      >
        <Minus size={16} aria-hidden="true" />
      </button>
      <input
        id={id}
        type="number"
        inputMode="numeric"
        min={1}
        max={max}
        value={Number.isFinite(value) ? value : ''}
        onChange={(e) => onChange(e.target.value === '' ? NaN : Number(e.target.value))}
        aria-invalid={invalid || undefined}
        aria-describedby={ariaDescribedBy}
      />
      <button
        type="button"
        className="stepper-btn"
        aria-label="Increase party size"
        onClick={() => onChange(Math.min(max, safe + 1))}
        disabled={safe >= max}
      >
        <Plus size={16} aria-hidden="true" />
      </button>
    </div>
  );
}

export interface Toast {
  id: number;
  kind: 'success' | 'error';
  text: string;
  leaving?: boolean;
}

export function useToasts() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const dismiss = useCallback((id: number) => {
    // Play the exit animation, then remove the toast.
    setToasts((t) => t.map((x) => (x.id === id ? { ...x, leaving: true } : x)));
    window.setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 200);
  }, []);
  const push = useCallback(
    (kind: Toast['kind'], text: string) => {
      const id = Date.now() + Math.random();
      setToasts((t) => [...t.slice(-2), { id, kind, text }]);
      window.setTimeout(() => dismiss(id), kind === 'error' ? 6500 : 4000);
    },
    [dismiss],
  );
  return { toasts, push, dismiss };
}

export function ToastRegion({ toasts, dismiss }: { toasts: Toast[]; dismiss: (id: number) => void }) {
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.kind} ${t.leaving ? 'is-leaving' : ''}`} role={t.kind === 'error' ? 'alert' : 'status'}>
          {t.kind === 'error' ? (
            <CircleExclamationPoint size={18} aria-hidden="true" />
          ) : (
            <CircleCheck size={18} aria-hidden="true" />
          )}
          <span>{t.text}</span>
          <button type="button" className="toast-close" onClick={() => dismiss(t.id)} aria-label="Dismiss message">
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      ))}
    </div>
  );
}

export function SeatFlowLogo({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <rect width="32" height="32" rx="9" fill="#185C45" />
      <circle cx="16" cy="16" r="6.5" fill="none" stroke="#F7F6F2" strokeWidth="2.2" />
      <rect x="14" y="4.5" width="4" height="3" rx="1.2" fill="#F7F6F2" />
      <rect x="14" y="24.5" width="4" height="3" rx="1.2" fill="#F7F6F2" />
      <rect x="4.5" y="14" width="3" height="4" rx="1.2" fill="#F7F6F2" />
      <rect x="24.5" y="14" width="3" height="4" rx="1.2" fill="#F7F6F2" />
    </svg>
  );
}
