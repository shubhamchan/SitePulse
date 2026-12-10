import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

const WIDTH = 380;

/**
 * Long text kept short (one line, or `lines` lines, with "…"). Pointing at it, or tabbing to it, shows the whole text
 * in a box drawn over the page (a scrolling table never cuts it off). Short text that fits shows no box.
 */
export default function HoverText({ text, lines = 1, className = '', style }) {
  const ref = useRef(null);
  const timer = useRef(null);
  const [pos, setPos] = useState(null);

  const open = () => {
    clearTimeout(timer.current);
    const el = ref.current;
    if (!el) return;
    const cut = el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1;
    if (!cut) return;
    const r = el.getBoundingClientRect();
    const width = Math.min(WIDTH, window.innerWidth - 16);
    const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
    const below = window.innerHeight - r.bottom > Math.min(220, r.top);
    setPos(below ? { left, top: r.bottom + 6, width } : { left, bottom: window.innerHeight - r.top + 6, width });
  };
  const close = () => { clearTimeout(timer.current); timer.current = setTimeout(() => setPos(null), 120); };
  const keep = () => clearTimeout(timer.current);

  useEffect(() => {
    if (!pos) return undefined;
    const onScroll = () => setPos(null);
    window.addEventListener('scroll', onScroll, true);
    return () => window.removeEventListener('scroll', onScroll, true);
  }, [pos]);
  useEffect(() => () => clearTimeout(timer.current), []);

  if (!text) return null;
  return (
    <>
      <span ref={ref} className={`hover-text ${lines > 1 ? 'hover-lines' : 'hover-line'} ${className}`} style={{ ...(lines > 1 ? { WebkitLineClamp: lines } : {}), ...style }}
        tabIndex={0} onMouseEnter={open} onMouseLeave={close} onFocus={open} onBlur={close}>
        {text}
      </span>
      {pos && createPortal(
        <div className="about-pop hover-pop" role="tooltip" style={pos} onMouseEnter={keep} onMouseLeave={close}>{text}</div>,
        document.body,
      )}
    </>
  );
}
