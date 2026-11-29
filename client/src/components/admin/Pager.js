import React, { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react';

const SIZES = [25, 50, 100];

/**
 * Client-side paging for an admin list or table.
 *   const { pageItems, pager } = usePaged(filtered, search + role);
 * `resetKey`: when it changes (a new search or filter) the list goes back to page 1.
 * `pager` is the bar to render under the list (nothing when it all fits on one page).
 */
export function usePaged(items, resetKey = '', initialSize = 25) {
  const [page, setPage] = useState(0);
  const [size, setSize] = useState(initialSize);
  useEffect(() => { setPage(0); }, [resetKey]);
  const total = items.length;
  const pageCount = Math.max(1, Math.ceil(total / size));
  const current = Math.min(page, pageCount - 1); // a delete can shrink the list under the page
  const pageItems = items.slice(current * size, (current + 1) * size);
  const pager = total > SIZES[0] ? (
    <nav className="admin-pager" aria-label="Pages">
      <span className="admin-pager-range">{current * size + 1}–{current * size + pageItems.length} of {total}</span>
      <label className="admin-pager-size">
        Rows
        <select value={size} onChange={(e) => { setSize(Number(e.target.value)); setPage(0); }}>
          {SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </label>
      <div className="admin-pager-buttons">
        <button type="button" className="btn btn-sm btn-secondary" disabled={current === 0} onClick={() => setPage(0)} aria-label="First page"><ChevronsLeft size={14} /></button>
        <button type="button" className="btn btn-sm btn-secondary" disabled={current === 0} onClick={() => setPage(current - 1)} aria-label="Previous page"><ChevronLeft size={14} /></button>
        <span className="admin-pager-page">Page {current + 1} of {pageCount}</span>
        <button type="button" className="btn btn-sm btn-secondary" disabled={current >= pageCount - 1} onClick={() => setPage(current + 1)} aria-label="Next page"><ChevronRight size={14} /></button>
        <button type="button" className="btn btn-sm btn-secondary" disabled={current >= pageCount - 1} onClick={() => setPage(pageCount - 1)} aria-label="Last page"><ChevronsRight size={14} /></button>
      </div>
    </nav>
  ) : null;
  return { pageItems, pager };
}
