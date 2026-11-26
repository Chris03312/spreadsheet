import { useState, useEffect, useRef } from 'react';

// Drag a fixed-position panel by its header; position is remembered in
// localStorage under `storageKey` and kept on-screen when the window resizes.
export default function useDraggablePanel(storageKey, width, minHeight) {
  const panelRef = useRef(null);
  // Keeps the whole panel on screen, using its real size once it's rendered.
  const clamp = (x, y) => {
    const el = panelRef.current;
    const w = el ? el.offsetWidth : width;
    const h = el ? el.offsetHeight : minHeight;
    return {
      x: Math.max(4, Math.min(x, window.innerWidth - w - 4)),
      y: Math.max(4, Math.min(y, window.innerHeight - h - 4)),
    };
  };

  const [position, setPosition] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey));
      if (saved && typeof saved.x === 'number' && typeof saved.y === 'number') return clamp(saved.x, saved.y);
    } catch { /* no saved position */ }
    return { x: window.innerWidth - width - 16, y: window.innerHeight - 200 }; // bottom-right
  });
  const [dragging, setDragging] = useState(false);
  const offset = useRef({ x: 0, y: 0 });

  // Re-fit when the panel grows (expanded, dialpad shown, drawer opened). The
  // panel element changes when it's minimized and expanded, so this re-attaches
  // after every render.
  useEffect(() => {
    const el = panelRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(() => setPosition((p) => {
      const c = clamp(p.x, p.y);
      return c.x === p.x && c.y === p.y ? p : c;
    }));
    ro.observe(el);
    return () => ro.disconnect();
  });

  const onDragStart = (e) => {
    if (e.target.closest('button') || !panelRef.current) return; // buttons in the header stay clickable
    e.preventDefault();
    const rect = panelRef.current.getBoundingClientRect();
    offset.current = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    setDragging(true);
  };

  useEffect(() => {
    if (!dragging) return;
    const move = (e) => setPosition(clamp(e.clientX - offset.current.x, e.clientY - offset.current.y));
    const up = () => setDragging(false);
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
    return () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
    };
  }, [dragging]);

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(position));
    } catch { /* storage unavailable */ }
  }, [storageKey, position]);

  useEffect(() => {
    const onResize = () => setPosition((p) => clamp(p.x, p.y));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  return { panelRef, position, dragging, onDragStart };
}
