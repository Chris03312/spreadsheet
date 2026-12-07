import React from 'react';

const WIDTHS = [88, 64, 76, 52, 82, 60]; // %, so the lines don't look like a block
const Line = ({ w, className = '' }) => <span className={`skeleton-line ${className}`} style={w ? { width: w } : undefined} />;

const SHAPES = {
  lines: (i) => <Line key={i} w={`${WIDTHS[i % WIDTHS.length]}%`} />,
  // A row of a table or feed.
  table: (i) => <span key={i} className="skeleton-row">{[0, 1, 2, 3].map((c) => <Line key={c} w={`${WIDTHS[(i + c) % WIDTHS.length]}%`} />)}</span>,
  // A picture or letter with two lines of text.
  list: (i) => <span key={i} className="skeleton-item"><Line className="skeleton-avatar" /><span><Line w={`${WIDTHS[i % WIDTHS.length]}%`} /><Line w="40%" /></span></span>,
  tiles: (i) => <span key={i} className="skeleton-tile"><Line w="60%" /><Line w="45%" /><Line w="85%" /></span>,
  // A label over its box.
  form: (i) => <span key={i} className="skeleton-field"><Line w="30%" /><Line className="skeleton-box" /></span>,
};

/** Grey shapes where content is still loading. kind: lines | table | list | tiles | form; rows: how many. */
export default function Skeleton({ kind = 'lines', rows = 5 }) {
  return (
    <div className={`skeleton skeleton-${kind}`} role="status" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => SHAPES[kind](i))}
    </div>
  );
}

/** One number or word still loading, inside a line of text. */
export const SkeletonText = ({ width = 40 }) => <span className="skeleton-line skeleton-text" style={{ width }} role="status" aria-label="Loading" />;

/** A whole page while the session, or the sheet screen, is still loading. */
export function PageSkeleton({ sheet = false }) {
  return (
    <div className="skeleton-page">
      <div className="skeleton-topbar"><Line w="130px" /><Line w="90px" /></div>
      <div className={sheet ? 'skeleton-page-sheet' : 'skeleton-page-body'}>
        {!sheet && <Line w="180px" className="skeleton-title" />}
        <Skeleton kind="table" rows={sheet ? 18 : 8} />
      </div>
    </div>
  );
}
