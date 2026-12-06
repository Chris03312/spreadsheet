import React, { forwardRef, useImperativeHandle, useState } from 'react';

// Row 1 pinned under the column letters once the grid scrolls down, like a frozen
// row in Google Sheets. The grid (Glide) cannot freeze top rows, so SheetView
// measures the visible columns and hands them over with set(); null hides it.
// band: { top, height, marker, right, cells: [{ col, x, w, text, bold, wrap }] }
const FrozenHeaderRow = forwardRef(function FrozenHeaderRow({ onPick }, ref) {
  const [band, setBand] = useState(null);
  useImperativeHandle(ref, () => ({ set: setBand }), []);
  if (!band) return null;
  return (
    <div className="frozen-row" style={{ top: band.top, height: band.height, right: band.right, fontSize: band.fontSize }}>
      <div className="frozen-row-num" style={{ width: band.marker }}>1</div>
      <div className="frozen-row-cells" style={{ left: band.marker }}>
        {band.cells.map((c) => (
          <button
            key={c.col}
            type="button"
            className={`frozen-row-cell${c.wrap ? ' wrap' : ''}`}
            style={{ left: c.x, width: c.w, fontWeight: c.bold ? 700 : 400 }}
            onClick={() => onPick(c.col)}
            title={c.text ? `${c.text} (go to the header row)` : 'Go to the header row'}
          >
            {c.text}
          </button>
        ))}
      </div>
    </div>
  );
});

export default FrozenHeaderRow;
