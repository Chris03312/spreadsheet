import React from 'react';

// The page switch at the top right of Live Floor, Reports and Activity. pages: [[key, label, Icon]].
export default function PageTabs({ label, pages, value, onChange }) {
  return (
    <div className="live-pages" role="tablist" aria-label={label}>
      {pages.map(([key, text, Icon]) => (
        <button key={key} type="button" role="tab" aria-selected={value === key} className={value === key ? 'active' : ''} onClick={() => onChange(key)}>
          {Icon && <Icon size={13} />} {text}
        </button>
      ))}
    </div>
  );
}

