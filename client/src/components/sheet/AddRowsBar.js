import React, { forwardRef, useImperativeHandle, useState } from 'react';

const MAX_ADD = 50000;

// "Add [1000] more rows at the bottom", like Google Sheets: drawn as the row after the
// last row, in the scroll room the grid adds after the last row (overscrollY).
// SheetView places it with set({ top, right }) as the grid scrolls; null hides it.
const AddRowsBar = forwardRef(function AddRowsBar({ onAdd }, ref) {
  const [pos, setPos] = useState(null);
  const [count, setCount] = useState('1000');
  useImperativeHandle(ref, () => ({ set: setPos }), []);
  if (!pos) return null;
  const n = Math.floor(Number(count));
  const valid = Number.isFinite(n) && n >= 1 && n <= MAX_ADD;
  const add = () => { if (valid) onAdd(n); };
  return (
    <div className="add-rows-bar" style={{ top: pos.top, right: pos.right }}>
      <button type="button" className="add-rows-link" onClick={add} disabled={!valid}>Add</button>
      <input
        type="number"
        min="1"
        max={MAX_ADD}
        value={count}
        onChange={(e) => setCount(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') add(); }}
        aria-label="How many rows to add"
      />
      <span>more rows at the bottom</span>
    </div>
  );
});

export default AddRowsBar;
