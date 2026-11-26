import React, { useEffect, useRef } from 'react';

// Right-click menu for the new grid. items: [{ label, onClick, danger?, disabled? } | 'sep'].
// Closes on outside click, Escape, scroll or after a choice.
export default function GridContextMenu({ x, y, items, onClose }) {
  const ref = useRef(null);

  useEffect(() => {
    const close = (e) => { if (!ref.current || !ref.current.contains(e.target)) onClose(); };
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('mousedown', close, true);
    window.addEventListener('wheel', onClose, true);
    window.addEventListener('keydown', onKey, true);
    if (ref.current) {
      const first = ref.current.querySelector('button:not(:disabled)');
      if (first) first.focus();
    }
    return () => {
      window.removeEventListener('mousedown', close, true);
      window.removeEventListener('wheel', onClose, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [onClose]);

  // Keep the menu on screen.
  const left = Math.min(x, window.innerWidth - 240);
  const top = Math.min(y, window.innerHeight - 40 - items.length * 30);

  return (
    <div ref={ref} className="grid-context-menu" role="menu" style={{ left, top }}>
      {items.map((item, i) => (item === 'sep'
        ? <div key={`sep-${i}`} className="grid-context-sep" role="separator" />
        : (
          <button
            key={item.label}
            type="button"
            role="menuitem"
            className={`grid-context-item${item.danger ? ' danger' : ''}`}
            disabled={item.disabled}
            onClick={() => { onClose(); item.onClick(); }}
          >
            {item.label}
          </button>
        )))}
    </div>
  );
}
