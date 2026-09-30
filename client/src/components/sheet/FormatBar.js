import React from 'react';
import { Bold, Italic, Palette, PaintBucket, Eraser, X as XIcon } from 'lucide-react';

// Bold / italic / colors / highlight buttons. `style` is the first selected
// cell's formatting, used to show toggle state.
export default function FormatBar({ style, onBold, onItalic, onTextColor, onFill, onClear, onHighlight, onRemoveHighlight }) {
  const highlightColor = (style && style.highlighted && style.highlightColor) || '';
  return (
    <>
      <button className={`fmt-btn${style && style.bold ? ' active' : ''}`} onClick={onBold} title="Bold">
        <Bold size={15} />
      </button>
      <button className={`fmt-btn${style && style.italic ? ' active' : ''}`} onClick={onItalic} title="Italic">
        <Italic size={15} />
      </button>
      <label className="fmt-color" title="Text color">
        <Palette size={15} />
        <input type="color" value="#4f46e5" onChange={(e) => onTextColor(e.target.value)} />
      </label>
      <label className="fmt-color fmt-fill" title="Fill color">
        <PaintBucket size={15} />
        <input type="color" value="#ffffff" onChange={(e) => onFill(e.target.value)} />
      </label>
      <button className="fmt-btn" onClick={onClear} title="Clear formatting">
        <Eraser size={15} />
      </button>
      <span className="fmt-sep" />
      <label className={`fmt-color${highlightColor ? ' active' : ''}`} title="Highlight selected cells with a color">
        <span className="highlight-swatch" style={{ backgroundColor: highlightColor || 'var(--cell-highlight)' }} />
        <input type="color" value={highlightColor || '#d1fae5'} onChange={(e) => onHighlight(e.target.value)} />
      </label>
      <button className="fmt-btn" onClick={onRemoveHighlight} title="Remove highlight from selected cells">
        <XIcon size={15} />
      </button>
      <span className="fmt-sep" />
    </>
  );
}
