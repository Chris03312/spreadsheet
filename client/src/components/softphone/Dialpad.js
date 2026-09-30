import React from 'react';
import { Delete } from 'lucide-react';

const KEYS = [
  ['1', ''], ['2', 'ABC'], ['3', 'DEF'],
  ['4', 'GHI'], ['5', 'JKL'], ['6', 'MNO'],
  ['7', 'PQRS'], ['8', 'TUV'], ['9', 'WXYZ'],
  ['*', ''], ['0', '+'], ['#', ''],
];

export default function Dialpad({ onKey, onClear, canClear }) {
  return (
    <div className="softphone-dialpad-wrapper">
      <div className="softphone-dialpad">
        {KEYS.map(([key, sub]) => (
          <button key={key} className="softphone-dialpad-key" onClick={() => onKey(key)}>
            <span className="softphone-dialpad-digit">{key}</span>
            {sub && <span className="softphone-dialpad-sub">{sub}</span>}
          </button>
        ))}
      </div>
      <div className="softphone-dialpad-actions">
        <button className="softphone-clear-btn" onClick={onClear} title="Clear number" disabled={!canClear}>
          <Delete size={14} />
          Clear
        </button>
      </div>
    </div>
  );
}
