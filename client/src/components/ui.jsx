import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FiAlertTriangle, FiCheckCircle, FiInfo, FiSearch, FiX, FiXCircle } from 'react-icons/fi';
import { initials } from '../lib/format.js';

/* ---------- Status badge ---------- */
const BADGES = {
  confirmed: ['Confirmed', 'success'], unconfirmed: ['Unconfirmed', 'warning'], verify: ['Verify', 'danger'],
  open: ['Open', 'warning'], closed: ['Closed', 'success'],
  active: ['In progress', 'accent'], completed: ['Completed', 'success'], abandoned: ['Abandoned', 'neutral'],
  planned: ['Planned', 'neutral'], on_track: ['On track', 'success'], at_risk: ['At risk', 'danger'], delayed: ['Delayed', 'danger'],
  in_progress: ['In progress', 'accent'], not_started: ['Not started', 'neutral'], on_hold: ['On hold', 'warning'],
  inactive: ['Inactive', 'neutral'], escalate: ['Escalate', 'danger'], overdue: ['Overdue', 'danger'],
  // communication status of an AI conversation
  pending: ['Pending', 'neutral'], initiated: ['Calling', 'accent'], ringing: ['Ringing', 'accent'], no_answer: ['No answer', 'danger'],
  busy: ['Line busy', 'warning'], failed: ['Failed', 'danger'], interrupted: ['Interrupted', 'warning'],
  behind: ['Behind plan', 'danger'], ahead: ['Ahead of plan', 'success'], ready: ['Ready', 'success'],
};
export function Badge({ value, label, tone }) {
  const [l, t] = BADGES[value] || [label || value, 'neutral'];
  return <span className={`badge badge-${tone || t}`}>{label || l}</span>;
}

/* ---------- Layout helpers ---------- */
export function PageHeader({ title, subtitle, actions, eyebrow }) {
  return (
    <div className="page-header">
      <div>
        {eyebrow && <div className="page-eyebrow">{eyebrow}</div>}
        <h1>{title}</h1>
        {subtitle && <p className="page-subtitle">{subtitle}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </div>
  );
}

export function Card({ title, actions, children, className = '', padded = true }) {
  return (
    <section className={`card ${className}`}>
      {(title || actions) && (
        <header className="card-header">
          {title && <h2>{title}</h2>}
          {actions && <div className="card-actions">{actions}</div>}
        </header>
      )}
      <div className={padded ? 'card-body' : ''}>{children}</div>
    </section>
  );
}

export function StatCard({ icon: Icon, value, label, hint, tone = 'neutral' }) {
  return (
    <div className={`stat stat-${tone}`}>
      <div className="stat-icon">{Icon && <Icon />}</div>
      <div>
        <div className="stat-value">{value}</div>
        <div className="stat-label">{label}</div>
        {hint && <div className="stat-hint">{hint}</div>}
      </div>
    </div>
  );
}

export function ProgressBar({ value = 0, size = 'md', showLabel = true }) {
  const v = Math.max(0, Math.min(100, Math.round(value)));
  return (
    <div className={`progress progress-${size}`} role="progressbar" aria-valuenow={v} aria-valuemin="0" aria-valuemax="100">
      <div className="progress-track"><div className={`progress-fill ${v >= 100 ? 'done' : ''}`} style={{ width: `${v}%` }} /></div>
      {showLabel && <span className="progress-label">{v}%</span>}
    </div>
  );
}

const AVATAR_TONES = ['#e0762b', '#2f7d5b', '#3d6fb4', '#8a4fb5', '#b8456b', '#5b6b7c', '#a8741a'];
export function Avatar({ name, size = 36, online }) {
  const tone = AVATAR_TONES[[...String(name || '')].reduce((a, c) => a + c.charCodeAt(0), 0) % AVATAR_TONES.length];
  return (
    <span className="avatar" style={{ width: size, height: size, fontSize: size * 0.38, background: tone }}>
      {initials(name)}
      {online && <span className="avatar-online" />}
    </span>
  );
}

export function Spinner({ label }) {
  return <div className="spinner-wrap"><span className="spinner" />{label && <span>{label}</span>}</div>;
}

export function EmptyState({ icon: Icon = FiInfo, title, text, action }) {
  return (
    <div className="empty">
      <div className="empty-icon"><Icon /></div>
      <div className="empty-title">{title}</div>
      {text && <div className="empty-text">{text}</div>}
      {action}
    </div>
  );
}

export function ErrorBanner({ error, onRetry }) {
  if (!error) return null;
  return (
    <div className="alert alert-danger" role="alert">
      <FiAlertTriangle />
      <span>{error.message || String(error)}</span>
      {onRetry && <button className="btn btn-ghost btn-sm" onClick={() => onRetry()}>Retry</button>}
    </div>
  );
}

export function SearchInput({ value, onChange, placeholder = 'Search…' }) {
  return (
    <label className="search">
      <FiSearch />
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} aria-label={placeholder} />
    </label>
  );
}

export function Segmented({ options, value, onChange }) {
  return (
    <div className="segmented" role="tablist">
      {options.map((o) => (
        <button key={o.value} role="tab" aria-selected={o.value === value} className={o.value === value ? 'active' : ''} onClick={() => onChange(o.value)}>
          {o.label}{o.count != null && <span className="seg-count">{o.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function Field({ label, hint, error, children, full }) {
  return (
    <label className={`field ${full ? 'field-full' : ''}`}>
      <span className="field-label">{label}</span>
      {children}
      {hint && !error && <span className="field-hint">{hint}</span>}
      {error && <span className="field-error">{error}</span>}
    </label>
  );
}

/* ---------- Modal ---------- */
export function Modal({ open, title, onClose, children, footer, width = 560 }) {
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => e.key === 'Escape' && onClose?.();
    document.addEventListener('keydown', onKey);
    const first = ref.current?.querySelector('input, select, textarea, button:not(.modal-close)');
    first?.focus();
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title} style={{ maxWidth: width }} ref={ref}>
        <header className="modal-header">
          <h3>{title}</h3>
          <button className="icon-btn modal-close" onClick={onClose} aria-label="Close"><FiX /></button>
        </header>
        <div className="modal-body">{children}</div>
        {footer && <footer className="modal-footer">{footer}</footer>}
      </div>
    </div>,
    document.body
  );
}

export function ConfirmDialog({ open, title, message, confirmLabel = 'Confirm', danger, busy, onConfirm, onClose }) {
  return (
    <Modal open={open} title={title} onClose={onClose} width={440}
      footer={<>
        <button className="btn btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
        <button className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`} onClick={onConfirm} disabled={busy}>{busy ? 'Please wait…' : confirmLabel}</button>
      </>}>
      <p className="confirm-text">{message}</p>
    </Modal>
  );
}

/* ---------- Toasts ---------- */
const ToastContext = createContext(() => {});
const TOAST_ICON = { success: FiCheckCircle, error: FiXCircle, info: FiInfo };

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const dismiss = useCallback((id) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const push = useCallback((message, { type = 'success', action, duration = 4000 } = {}) => {
    const id = Math.random().toString(36).slice(2);
    setToasts((t) => [...t.slice(-3), { id, message, type, action }]);
    setTimeout(() => dismiss(id), duration);
  }, [dismiss]);
  return (
    <ToastContext.Provider value={push}>
      {children}
      {createPortal(
        <div className="toasts" aria-live="polite">
          {toasts.map((t) => {
            const Icon = TOAST_ICON[t.type] || FiInfo;
            return (
              <div key={t.id} className={`toast toast-${t.type}`}>
                <Icon />
                <span>{t.message}</span>
                {t.action && <button className="toast-action" onClick={() => { t.action.onClick(); dismiss(t.id); }}>{t.action.label}</button>}
                <button className="icon-btn" onClick={() => dismiss(t.id)} aria-label="Dismiss"><FiX /></button>
              </div>
            );
          })}
        </div>,
        document.body
      )}
    </ToastContext.Provider>
  );
}
export const useToast = () => useContext(ToastContext);
