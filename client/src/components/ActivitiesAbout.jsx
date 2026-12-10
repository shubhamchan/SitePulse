import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { aboutActivities } from '../lib/format.js';

const WIDTH = 320;

/**
 * The activities of a conversation or a report in a few words ("8 activities · Hospital 1A (5 floors)"). Pointing at
 * it (or tabbing to it) shows every activity, floor by floor. The box is drawn over the page, so a table that
 * scrolls never cuts it off.
 */
export default function ActivitiesAbout({ activities, fallback = '—' }) {
  const about = aboutActivities(activities);
  const ref = useRef(null);
  const popRef = useRef(null);
  const timer = useRef(null);
  const [pos, setPos] = useState(null);

  const open = () => {
    clearTimeout(timer.current);
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    const left = Math.max(8, Math.min(r.left, window.innerWidth - WIDTH - 8));
    const below = window.innerHeight - r.bottom > Math.min(320, r.top);
    setPos(below ? { left, top: r.bottom + 6 } : { left, bottom: window.innerHeight - r.top + 6 });
  };
  const close = () => { clearTimeout(timer.current); timer.current = setTimeout(() => setPos(null), 150); };
  const keep = () => clearTimeout(timer.current);

  // the page scrolls: the box would float away from its row
  useEffect(() => {
    if (!pos) return undefined;
    const onScroll = (e) => { if (!popRef.current?.contains(e.target)) setPos(null); };
    window.addEventListener('scroll', onScroll, true);
    return () => window.removeEventListener('scroll', onScroll, true);
  }, [pos]);
  useEffect(() => () => clearTimeout(timer.current), []);

  if (!about.count) return <span>{fallback}</span>;
  return (
    <span ref={ref} className="about-acts" tabIndex={0} onMouseEnter={open} onMouseLeave={close} onFocus={open} onBlur={close} aria-label={`${about.short}: ${about.full}`}>
      {about.short}
      {pos && createPortal(
        <div ref={popRef} className="about-pop" role="tooltip" style={{ ...pos, width: WIDTH }} onMouseEnter={keep} onMouseLeave={close}>
          <div className="about-pop-title">{about.count} activit{about.count === 1 ? 'y' : 'ies'}, floor by floor</div>
          {about.groups.map((g, i) => (
            <div key={i} className="about-pop-group">
              {g.place && <div className="about-pop-floor">{g.place}</div>}
              <ul>{g.activities.map((a, j) => <li key={j}>{a}</li>)}</ul>
            </div>
          ))}
        </div>,
        document.body,
      )}
    </span>
  );
}
