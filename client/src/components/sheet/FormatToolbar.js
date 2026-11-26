import React from 'react';
import {
  Bold, Italic, Underline, Strikethrough, AlignLeft, AlignCenter, AlignRight, WrapText,
  Baseline, PaintBucket, Highlighter, RemoveFormatting,
} from 'lucide-react';
import { isOn, NUMBER_FORMATS, BASE_FONT_PX } from '../../lib/sheetStyles';

const SIZES = [8, 9, 10, 11, 12, 13, 14, 16, 18, 20, 24, 28, 36];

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
      <label className={`proto-fmt-btn color${disabled ? ' disabled' : ''}`} title="Text color">
        <Baseline size={15} />
        <span className="proto-fmt-swatch" style={{ background: (style && style.color) || '#1f1f1f' }} />
        <input type="color" value={(style && style.color) || '#1f1f1f'} onChange={(e) => onPatch({ color: e.target.value })} disabled={disabled} />
      </label>
      <label className={`proto-fmt-btn color${disabled ? ' disabled' : ''}`} title="Fill color">
        <PaintBucket size={15} />
        <span className="proto-fmt-swatch" style={{ background: (style && style.background) || '#ffffff' }} />
        <input type="color" value={(style && style.background) || '#ffffff'} onChange={(e) => onPatch({ background: e.target.value })} disabled={disabled} />
      </label>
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
