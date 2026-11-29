import React, { useState, useEffect, useRef } from 'react';
import {
  Bold, Italic, Underline, Strikethrough, AlignLeft, AlignCenter, AlignRight, WrapText,
  Baseline, PaintBucket, Highlighter, RemoveFormatting,
} from 'lucide-react';
import { isOn, NUMBER_FORMATS, BASE_FONT_PX } from '../../lib/sheetStyles';

const SIZES = [8, 9, 10, 11, 12, 13, 14, 16, 18, 20, 24, 28, 36];

// Google Sheets' color palette: grays, bright colors, then six rows of shades.
const PALETTE = [
  ['#000000', '#434343', '#666666', '#999999', '#b7b7b7', '#cccccc', '#d9d9d9', '#efefef', '#f3f3f3', '#ffffff'],
  ['#980000', '#ff0000', '#ff9900', '#ffff00', '#00ff00', '#00ffff', '#4a86e8', '#0000ff', '#9900ff', '#ff00ff'],
  ['#e6b8af', '#f4cccc', '#fce5cd', '#fff2cc', '#d9ead3', '#d0e0e3', '#c9daf8', '#cfe2f3', '#d9d2e9', '#ead1dc'],
  ['#dd7e6b', '#ea9999', '#f9cb9c', '#ffe599', '#b6d7a8', '#a2c4c9', '#a4c2f4', '#9fc5e8', '#b4a7d6', '#d5a6bd'],
  ['#cc4125', '#e06666', '#f6b26b', '#ffd966', '#93c47d', '#76a5af', '#6d9eeb', '#6fa8dc', '#8e7cc3', '#c27ba0'],
  ['#a61c00', '#cc0000', '#e69138', '#f1c232', '#6aa84f', '#45818e', '#3c78d8', '#3d85c6', '#674ea7', '#a64d79'],
  ['#85200c', '#990000', '#b45f06', '#bf9000', '#38761d', '#134f5c', '#1155cc', '#0b5394', '#351c75', '#741b47'],
  ['#5b0f00', '#660000', '#783f04', '#7f6000', '#274e13', '#0c343d', '#1c4587', '#073763', '#20124d', '#4c1130'],
];

// A toolbar button that opens the palette; Reset (null) removes the color.
function ColorMenu({ icon: Icon, title, value, fallback, disabled, onPick }) {
  const [open, setOpen] = useState(null); // { left, top } on screen, or null
  const boxRef = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (e.type === 'keydown' ? e.key === 'Escape' : !boxRef.current.contains(e.target)) setOpen(null); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', close); };
  }, [open]);
  const pick = (color) => { onPick(color); setOpen(null); };
  const current = String(value || '').toLowerCase();
  return (
    <div className="proto-color" ref={boxRef}>
      <button type="button" className={`proto-fmt-btn color${open ? ' on' : ''}`} onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setOpen(open ? null : { left: Math.min(r.left, window.innerWidth - 236), top: r.bottom + 4 }); }} disabled={disabled} title={title} aria-label={title} aria-haspopup="true" aria-expanded={!!open}>
        <Icon size={15} />
        <span className="proto-fmt-swatch" style={{ background: value || fallback }} />
      </button>
      {open && (
        <div className="proto-color-menu" role="dialog" aria-label={title} style={{ left: Math.max(4, open.left), top: open.top }}>
          <button type="button" className="proto-color-reset" onClick={() => pick(null)}>Reset</button>
          {PALETTE.map((row, r) => (
            <div key={r} className={`proto-color-row${r === 2 ? ' gap' : ''}`}>
              {row.map((c) => (
                <button key={c} type="button" className={`proto-color-cell${current === c ? ' on' : ''}`} style={{ background: c }} onClick={() => pick(c)} title={c} aria-label={c} />
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// Formatting toolbar for the new grid. `style` is the selected cell's style;
// changes go to onPatch / onHighlight / onClear, which apply them to the
// whole selection (pages/SheetView.js).
export default function FormatToolbar({ style, disabled, onPatch, onHighlight, onClear, progress }) {
  const x = (style && style.extra) || {};
  const toggle = (key, on) => {
    if (key === 'bold' || key === 'italic') onPatch({ [key]: !on });
    else onPatch({ extra: { [key]: on ? null : 1 } });
  };
  const Toggle = ({ k, icon: Icon, title }) => {
    const on = isOn(style, k);
    return (
      <button type="button" className={`proto-fmt-btn${on ? ' on' : ''}`} onClick={() => toggle(k, on)} disabled={disabled} title={title} aria-pressed={on}>
        <Icon size={15} />
      </button>
    );
  };
  const align = (ht) => (
    <button
      type="button"
      className={`proto-fmt-btn${x.ht === ht ? ' on' : ''}`}
      onClick={() => onPatch({ extra: { ht: x.ht === ht ? null : ht } })}
      disabled={disabled}
      title={{ 1: 'Align left', 0: 'Align center', 2: 'Align right' }[ht]}
      aria-pressed={x.ht === ht}
    >
      {ht === 1 ? <AlignLeft size={15} /> : ht === 0 ? <AlignCenter size={15} /> : <AlignRight size={15} />}
    </button>
  );

  return (
    <div className="proto-formatbar" role="toolbar" aria-label="Formatting">
      <select
        className="proto-fmt-select"
        value={(x.ct && x.ct.fa) || 'General'}
        onChange={(e) => onPatch({ extra: { ct: e.target.value === 'General' ? null : { fa: e.target.value, t: e.target.value === '@' ? 's' : 'n' } } })}
        disabled={disabled}
        title="Number format"
      >
        {NUMBER_FORMATS.map((f) => <option key={f.fa} value={f.fa}>{f.label}</option>)}
      </select>
      <span className="proto-fmt-sep" />
      <select
        className="proto-fmt-select narrow"
        value={x.fs || BASE_FONT_PX}
        onChange={(e) => onPatch({ extra: { fs: Number(e.target.value) === BASE_FONT_PX ? null : Number(e.target.value) } })}
        disabled={disabled}
        title="Font size"
      >
        {SIZES.map((s) => <option key={s} value={s}>{s}</option>)}
      </select>
      <span className="proto-fmt-sep" />
      <Toggle k="bold" icon={Bold} title="Bold (Ctrl+B)" />
      <Toggle k="italic" icon={Italic} title="Italic (Ctrl+I)" />
      <Toggle k="un" icon={Underline} title="Underline (Ctrl+U)" />
      <Toggle k="cl" icon={Strikethrough} title="Strikethrough" />
      <ColorMenu icon={Baseline} title="Text color" value={style && style.color} fallback="#1f1f1f" disabled={disabled} onPick={(c) => onPatch({ color: c })} />
      <ColorMenu icon={PaintBucket} title="Fill color" value={style && style.background} fallback="#ffffff" disabled={disabled} onPick={(c) => onPatch({ background: c })} />
      <button
        type="button"
        className={`proto-fmt-btn${style && style.highlighted ? ' on' : ''}`}
        onClick={() => onHighlight(!(style && style.highlighted))}
        disabled={disabled}
        title="Highlight as done"
        aria-pressed={!!(style && style.highlighted)}
      >
        <Highlighter size={15} />
      </button>
      <span className="proto-fmt-sep" />
      {align(1)}
      {align(0)}
      {align(2)}
      <button
        type="button"
        className={`proto-fmt-btn${x.tb === 2 ? ' on' : ''}`}
        onClick={() => onPatch({ extra: { tb: x.tb === 2 ? null : 2 } })}
        disabled={disabled}
        title="Wrap text"
        aria-pressed={x.tb === 2}
      >
        <WrapText size={15} />
      </button>
      <span className="proto-fmt-sep" />
      <button type="button" className="proto-fmt-btn" onClick={onClear} disabled={disabled} title="Clear formatting">
        <RemoveFormatting size={15} />
      </button>
      {progress && (
        <div className="proto-load" role="status" title="The rest of the sheet is loading in the background">
          <span className="proto-load-text">Loading rows {progress.loaded.toLocaleString()} / {progress.total.toLocaleString()}</span>
          <span className="proto-load-bar" aria-hidden="true"><span style={{ width: `${Math.round((progress.loaded / progress.total) * 100)}%` }} /></span>
        </div>
      )}
    </div>
  );
}
