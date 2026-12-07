import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  Bold, Italic, Strikethrough, AlignLeft, AlignCenter, AlignRight, WrapText,
  Baseline, PaintBucket, Highlighter, RemoveFormatting, TableCellsMerge, ChevronDown, Filter, Undo2, Redo2, Minus, Plus,
  Paintbrush, MessageSquarePlus, Check, Printer, Grid2x2, ArrowDownToLine, RotateCw, Link, ChartColumn,
  ListFilter, Sigma, ChevronUp, Pencil, ArrowRightFromLine, Scissors,
} from 'lucide-react';
import { isOn, NUMBER_FORMATS, CUSTOM_FORMATS, formatSample, BASE_FONT_PX, DEFAULT_FONT, stepDecimals } from '../../lib/sheetStyles';

const SIZES = [8, 9, 10, 11, 12, 13, 14, 16, 18, 20, 24, 28, 36];
// Fonts offered (Windows has them all); none set = the grid's default, Calibri.
const FONTS = ['Arial', 'Calibri', 'Cambria', 'Comic Sans MS', 'Courier New', 'Georgia', 'Inter', 'Tahoma', 'Times New Roman', 'Trebuchet MS', 'Verdana'];

// A toolbar button with a drop-down list, like Google Sheets' "123 ▾" and font menus.
// items: [{ label, on, onClick, style, sample }]; sample: an example at the right; 'sep': a line
function ToolbarMenu({ label, title, items, disabled, wide, icon }) {
  const [open, setOpen] = useState(null); // { left, top } or null
  const boxRef = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (e.type === 'keydown' ? e.key === 'Escape' : !boxRef.current.contains(e.target)) setOpen(null); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', close); };
  }, [open]);
  return (
    <div className="proto-color" ref={boxRef}>
      <button
        type="button"
        className={`proto-fmt-btn proto-fmt-menu${wide ? ' wide' : ''}${icon ? ' icon' : ''}${open ? ' on' : ''}`}
        onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setOpen(open ? null : { left: Math.min(r.left, window.innerWidth - 290), top: r.bottom + 4 }); }}
        disabled={disabled}
        title={title}
        aria-label={title}
        aria-haspopup="menu"
        aria-expanded={!!open}
      >
        {icon || <span className="proto-fmt-menu-label">{label}</span>}<ChevronDown size={12} />
      </button>
      {open && (
        <div className="grid-context-menu proto-fmt-dropdown" role="menu" style={{ left: Math.max(4, open.left), top: open.top, maxHeight: window.innerHeight - open.top - 8 }}>
          {items.map((it, i) => (it === 'sep' ? <div key={`sep${i}`} className="grid-context-sep" role="separator" /> : (
            <button key={it.label} type="button" role="menuitemradio" aria-checked={!!it.on} className="grid-context-item" style={it.style} onClick={() => { setOpen(null); it.onClick(); }}>
              <span className="proto-fmt-check">{it.on && <Check size={13} />}</span>{it.label}
              {it.sample && <span className="proto-fmt-sample">{it.sample}</span>}
            </button>
          )))}
        </div>
      )}
    </div>
  );
}

// The last custom formats used in this browser, offered again in the 123 menu.
const recentFormats = () => {
  try { const list = JSON.parse(localStorage.getItem('recentFormats')); return Array.isArray(list) ? list.filter((f) => typeof f === 'string') : []; } catch { return []; }
};
const rememberFormat = (fa) => {
  try { localStorage.setItem('recentFormats', JSON.stringify([fa, ...recentFormats().filter((f) => f !== fa)].slice(0, 3))); } catch { /* storage off: not remembered */ }
};

// "Custom currency / date and time / number format": type a format or pick one, with an example.
function CustomFormatModal({ title, current, onApply, onClose }) {
  const [fa, setFa] = useState(current);
  const sample = fa.trim() ? formatSample(fa.trim()) : null;
  useEffect(() => {
    const close = (e) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [onClose]);
  return createPortal(
    <div className="modal-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <form className="modal" role="dialog" aria-modal="true" aria-label={title} onSubmit={(e) => { e.preventDefault(); if (sample !== null) onApply(fa.trim()); }}>
        <h2>{title}</h2>
        <div className="form-group">
          <label htmlFor="custom-format">Format</label>
          <input id="custom-format" type="text" value={fa} onChange={(e) => setFa(e.target.value)} maxLength={60} autoFocus autoComplete="off" spellCheck={false} />
        </div>
        <p className="proto-fmt-preview" aria-live="polite">{sample !== null ? `Example: ${sample}` : fa.trim() ? 'This format is not valid.' : 'Type a format or pick one below.'}</p>
        <div className="proto-fmt-presets">
          {CUSTOM_FORMATS[title].map((f) => (
            <button key={f} type="button" className={`grid-context-item${f === fa ? ' on' : ''}`} onClick={() => setFa(f)}>{f}<span className="proto-fmt-sample">{formatSample(f)}</span></button>
          ))}
        </div>
        <div className="modal-actions">
          <button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={sample === null}>Apply</button>
        </div>
      </form>
    </div>,
    document.body
  );
}

// Google Sheets' color palette: grays, bright colors, then six rows of shades.
export const PALETTE = [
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

// A button whose drop-down is a row of icons, like Google Sheets' align and wrap
// buttons. The button shows the current choice. options: [{ icon, label, on, onClick }]
function IconRowMenu({ title, options, disabled }) {
  const [open, setOpen] = useState(null); // { left, top } or null
  const boxRef = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (e.type === 'keydown' ? e.key === 'Escape' : !boxRef.current.contains(e.target)) setOpen(null); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', close); };
  }, [open]);
  const Current = (options.find((o) => o.on) || options[0]).icon;
  return (
    <div className="proto-color" ref={boxRef}>
      <button
        type="button"
        className={`proto-fmt-btn proto-fmt-menu icon${open ? ' on' : ''}`}
        onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setOpen(open ? null : { left: Math.min(r.left, window.innerWidth - 140), top: r.bottom + 4 }); }}
        disabled={disabled}
        title={title}
        aria-label={title}
        aria-haspopup="true"
        aria-expanded={!!open}
      >
        <Current size={15} /><ChevronDown size={12} />
      </button>
      {open && (
        <div className="proto-borders proto-icon-row" role="menu" aria-label={title} style={{ left: Math.max(4, open.left), top: open.top }}>
          {options.map(({ icon: Icon, label, on, onClick }) => (
            <button key={label} type="button" role="menuitemradio" aria-checked={!!on} className={`proto-borders-btn${on ? ' on' : ''}`} onClick={() => { setOpen(null); onClick(); }} title={label} aria-label={label}>
              <Icon size={16} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// Borders button with Google Sheets' panel: ten border buttons, then border color and style.
// onBorders(kind, [width, color, dashed]) applies them to the selection.
const BORDER_KINDS = [
  ['all', 'All borders'], ['inner', 'Inner borders'], ['horizontal', 'Horizontal borders'], ['vertical', 'Vertical borders'], ['outer', 'Outer borders'],
  ['left', 'Left border'], ['top', 'Top border'], ['right', 'Right border'], ['bottom', 'Bottom border'], ['clear', 'Clear borders'],
];
const BORDER_STYLES = [[1, 0, 'Thin'], [2, 0, 'Medium'], [3, 0, 'Thick'], [1, 1, 'Dashed']];
// A 16px icon: the edges `kind` sets drawn solid, the rest dotted grey.
function BorderIcon({ kind }) {
  const lines = { t: [1, 1, 15, 1], b: [1, 15, 15, 15], l: [1, 1, 1, 15], r: [15, 1, 15, 15], h: [1, 8, 15, 8], v: [8, 1, 8, 15] };
  const on = {
    all: 'tblrhv', inner: 'hv', horizontal: 'h', vertical: 'v', outer: 'tblr', left: 'l', top: 't', right: 'r', bottom: 'b', clear: '',
  }[kind];
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      {Object.entries(lines).map(([k, [x1, y1, x2, y2]]) => (
        <line key={k} x1={x1} y1={y1} x2={x2} y2={y2} stroke={on.includes(k) ? '#1f1f1f' : '#9aa0a6'} strokeWidth={on.includes(k) ? 1.6 : 1} strokeDasharray={on.includes(k) ? undefined : '1 2'} />
      ))}
    </svg>
  );
}
function BordersMenu({ disabled, onBorders }) {
  const [open, setOpen] = useState(null); // { left, top } or null
  const [sub, setSub] = useState(null); // 'color' | 'style' | null
  const [color, setColor] = useState('#000000');
  const [style, setStyle] = useState(BORDER_STYLES[0]);
  const boxRef = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (e.type === 'keydown' ? e.key === 'Escape' : !boxRef.current.contains(e.target)) { setOpen(null); setSub(null); } };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', close); };
  }, [open]);
  const apply = (kind) => { setOpen(null); setSub(null); onBorders(kind, [style[0], color, style[1]]); };
  return (
    <div className="proto-color" ref={boxRef}>
      <button
        type="button"
        className={`proto-fmt-btn proto-fmt-menu icon${open ? ' on' : ''}`}
        onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setSub(null); setOpen(open ? null : { left: Math.min(r.left, window.innerWidth - 250), top: r.bottom + 4 }); }}
        disabled={disabled}
        title="Borders"
        aria-label="Borders"
        aria-haspopup="true"
        aria-expanded={!!open}
      >
        <Grid2x2 size={15} /><ChevronDown size={12} />
      </button>
      {open && (
        <div className="proto-borders" role="dialog" aria-label="Borders" style={{ left: Math.max(4, open.left), top: open.top }}>
          <div className="proto-borders-grid">
            {BORDER_KINDS.map(([kind, label]) => (
              <button key={kind} type="button" className="proto-borders-btn" onClick={() => apply(kind)} title={label} aria-label={label}><BorderIcon kind={kind} /></button>
            ))}
          </div>
          <div className="proto-borders-side">
            <button type="button" className={`proto-borders-btn wide${sub === 'color' ? ' on' : ''}`} onClick={() => setSub(sub === 'color' ? null : 'color')} title="Border color" aria-label="Border color">
              <Pencil size={14} /><span className="proto-borders-swatch" style={{ background: color }} /><ChevronDown size={11} />
            </button>
            <button type="button" className={`proto-borders-btn wide${sub === 'style' ? ' on' : ''}`} onClick={() => setSub(sub === 'style' ? null : 'style')} title="Border style" aria-label="Border style">
              <svg width="18" height="14" viewBox="0 0 18 14" aria-hidden="true"><line x1="1" y1="3" x2="17" y2="3" stroke="#1f1f1f" strokeWidth="1" /><line x1="1" y1="7" x2="17" y2="7" stroke="#1f1f1f" strokeWidth="2" /><line x1="1" y1="11.5" x2="17" y2="11.5" stroke="#1f1f1f" strokeWidth="1" strokeDasharray="2 2" /></svg>
              <ChevronDown size={11} />
            </button>
          </div>
          {sub === 'color' && (
            <div className="proto-color-menu proto-borders-sub" role="dialog" aria-label="Border color">
              <button type="button" className="proto-color-reset" onClick={() => { setColor('#000000'); setSub(null); }}>Reset</button>
              {PALETTE.map((row, r) => (
                <div key={r} className={`proto-color-row${r === 2 ? ' gap' : ''}`}>
                  {row.map((c) => (
                    <button key={c} type="button" className={`proto-color-cell${color === c ? ' on' : ''}`} style={{ background: c }} onClick={() => { setColor(c); setSub(null); }} title={c} aria-label={c} />
                  ))}
                </div>
              ))}
            </div>
          )}
          {sub === 'style' && (
            <div className="grid-context-menu proto-borders-sub" role="menu" aria-label="Border style">
              {BORDER_STYLES.map((st) => (
                <button key={st[2]} type="button" role="menuitemradio" aria-checked={st === style} className="grid-context-item proto-borders-style" onClick={() => { setStyle(st); setSub(null); }} title={st[2]}>
                  <span className="proto-fmt-check">{st === style && <Check size={13} />}</span>
                  <svg width="60" height="8" viewBox="0 0 60 8" aria-label={st[2]}><line x1="0" y1="4" x2="60" y2="4" stroke="#1f1f1f" strokeWidth={st[0]} strokeDasharray={st[1] ? '4 3' : undefined} /></svg>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// Merge button with its menu, like Google Sheets: the button merges all,
// the arrow opens Merge all / horizontally / vertically / Unmerge.
function MergeMenu({ disabled, merged, onMerge }) {
  const [open, setOpen] = useState(null); // { left, top } or null
  const boxRef = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (e.type === 'keydown' ? e.key === 'Escape' : !boxRef.current.contains(e.target)) setOpen(null); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', close); };
  }, [open]);
  const pick = (kind) => { setOpen(null); onMerge(kind); };
  return (
    <div className="proto-color proto-merge" ref={boxRef}>
      <button type="button" className={`proto-fmt-btn${merged ? ' on' : ''}`} onClick={() => onMerge(merged ? 'unmerge' : 'all')} disabled={disabled} title={merged ? 'Unmerge cells' : 'Merge cells'} aria-pressed={merged}>
        <TableCellsMerge size={15} />
      </button>
      <button
        type="button"
        className={`proto-fmt-btn proto-fmt-caret${open ? ' on' : ''}`}
        onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setOpen(open ? null : { left: Math.min(r.left - 24, window.innerWidth - 200), top: r.bottom + 4 }); }}
        disabled={disabled}
        title="Merge options"
        aria-haspopup="menu"
        aria-expanded={!!open}
      >
        <ChevronDown size={12} />
      </button>
      {open && (
        <div className="grid-context-menu" role="menu" style={{ left: Math.max(4, open.left), top: open.top }}>
          <button type="button" role="menuitem" className="grid-context-item" onClick={() => pick('all')}>Merge all</button>
          <button type="button" role="menuitem" className="grid-context-item" onClick={() => pick('horizontal')}>Merge horizontally</button>
          <button type="button" role="menuitem" className="grid-context-item" onClick={() => pick('vertical')}>Merge vertically</button>
          <div className="grid-context-sep" role="separator" />
          <button type="button" role="menuitem" className="grid-context-item" onClick={() => pick('unmerge')}>Unmerge</button>
        </div>
      )}
    </div>
  );
}

// A Google Sheets button this app has no feature behind yet: shown greyed out, with a
// tooltip saying so (aria-disabled rather than disabled, so the tooltip still shows).
const NotYet = ({ icon: Icon, title, caret, children }) => (
  <button type="button" className="proto-fmt-btn off" aria-disabled="true" title={`${title}: not available in this app`} aria-label={title}>
    {children || <Icon size={15} />}{caret && <ChevronDown size={12} />}
  </button>
);

// Formatting toolbar for the new grid, in Google Sheets' order. `style` is the selected
// cell's style; changes go to onPatch / onBorders / onHighlight / onClear, which apply
// them to the whole selection (pages/SheetView.js).
export default function FormatToolbar({
  style, disabled, onPatch, onBorders, onHighlight, onClear, onMerge, merged, filterOn, filterDisabled, onFilter,
  onUndo, onRedo, onPaintFormat, painting, onComment, onCollapse, zoom = 1, onZoom,
}) {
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

  const fa = (x.ct && x.ct.fa) || 'General';
  const setFormat = (f) => onPatch({ extra: { ct: f === 'General' ? null : { fa: f, t: f === '@' ? 's' : 'n' } } });
  const [customTitle, setCustomTitle] = useState(null); // the open "Custom …" window
  const menuFormats = NUMBER_FORMATS.flat().map((f) => f.fa);
  const formatItem = (f) => ({ ...f, on: f.fa === fa, onClick: () => setFormat(f.fa) });
  const others = [...new Set([fa, ...recentFormats()])].filter((f) => !menuFormats.includes(f));
  const quick = (label, title, f, extraClass = '') => (
    <button type="button" className={`proto-fmt-btn proto-fmt-text${extraClass}${fa === f ? ' on' : ''}`} onClick={() => setFormat(fa === f ? 'General' : f)} disabled={disabled} title={title} aria-pressed={fa === f}>{label}</button>
  );
  const sizeNow = x.fs || BASE_FONT_PX;
  const setSize = (n) => onPatch({ extra: { fs: n === BASE_FONT_PX ? null : n } });

  return (
    <div className="proto-formatbar" role="toolbar" aria-label="Formatting">
      <button type="button" className="proto-fmt-btn" onClick={onUndo} title="Undo (Ctrl+Z)" aria-label="Undo"><Undo2 size={16} /></button>
      <button type="button" className="proto-fmt-btn" onClick={onRedo} title="Redo (Ctrl+Y)" aria-label="Redo"><Redo2 size={16} /></button>
      <button type="button" className="proto-fmt-btn" onClick={() => window.print()} title="Print (Ctrl+P): prints what is on screen" aria-label="Print"><Printer size={15} /></button>
      <button type="button" className={`proto-fmt-btn${painting ? ' on' : ''}`} onClick={onPaintFormat} disabled={disabled && !painting} title={painting ? 'Paint format: now select the cells to paint (Esc cancels)' : 'Paint format: copy this cell’s formatting to the cells you select next'} aria-pressed={!!painting}>
        <Paintbrush size={16} />
      </button>
      {onZoom && (
        <ToolbarMenu
          label={`${Math.round(zoom * 100)}%`}
          title="Zoom"
          items={[0.5, 0.75, 0.9, 1, 1.25, 1.5, 2].map((z) => ({ label: `${z * 100}%`, on: z === zoom, onClick: () => onZoom(z) }))}
        />
      )}
      <span className="proto-fmt-sep" />
      {quick('₱', 'Format as currency', '"₱"#,##0.00')}
      {quick('%', 'Format as percent', '0.00%')}
      <button type="button" className="proto-fmt-btn proto-fmt-text small" onClick={() => setFormat(stepDecimals(fa, -1))} disabled={disabled} title="Decrease decimal places" aria-label="Decrease decimal places">.0←</button>
      <button type="button" className="proto-fmt-btn proto-fmt-text small" onClick={() => setFormat(stepDecimals(fa, 1))} disabled={disabled} title="Increase decimal places" aria-label="Increase decimal places">.00→</button>
      <ToolbarMenu
        label="123"
        title="More formats"
        disabled={disabled}
        items={[
          ...NUMBER_FORMATS.flatMap((group) => [...group.map(formatItem), 'sep']),
          ...(others.length ? [...others.map((f) => formatItem({ label: f, fa: f, sample: formatSample(f) })), 'sep'] : []),
          ...Object.keys(CUSTOM_FORMATS).map((title) => ({ label: title, onClick: () => setCustomTitle(title) })),
        ]}
      />
      {customTitle && (
        <CustomFormatModal
          title={customTitle}
          current={fa === 'General' || fa === '@' ? CUSTOM_FORMATS[customTitle][0] : fa}
          onApply={(f) => { if (!menuFormats.includes(f)) rememberFormat(f); setFormat(f); setCustomTitle(null); }}
          onClose={() => setCustomTitle(null)}
        />
      )}
      <span className="proto-fmt-sep" />
      <ToolbarMenu
        label={x.ff || DEFAULT_FONT}
        title="Font"
        wide
        disabled={disabled}
        items={FONTS.map((f) => ({ label: f, on: (x.ff || DEFAULT_FONT) === f, style: { fontFamily: f }, onClick: () => onPatch({ extra: { ff: f === DEFAULT_FONT ? null : f } }) }))}
      />
      <span className="proto-fmt-sep" />
      <button type="button" className="proto-fmt-btn" onClick={() => setSize(SIZES[Math.max(0, SIZES.findIndex((s) => s >= sizeNow) - 1)])} disabled={disabled || sizeNow <= SIZES[0]} title="Decrease font size" aria-label="Decrease font size"><Minus size={15} /></button>
      <select
        className="proto-fmt-select narrow proto-fmt-size"
        value={sizeNow}
        onChange={(e) => setSize(Number(e.target.value))}
        disabled={disabled}
        title="Font size"
      >
        {!SIZES.includes(sizeNow) && <option value={sizeNow}>{sizeNow}</option>}
        {SIZES.map((s) => <option key={s} value={s}>{s}</option>)}
      </select>
      <button type="button" className="proto-fmt-btn" onClick={() => setSize(SIZES.find((s) => s > sizeNow) || sizeNow)} disabled={disabled || sizeNow >= SIZES[SIZES.length - 1]} title="Increase font size" aria-label="Increase font size"><Plus size={15} /></button>
      <span className="proto-fmt-sep" />
      <Toggle k="bold" icon={Bold} title="Bold (Ctrl+B)" />
      <Toggle k="italic" icon={Italic} title="Italic (Ctrl+I)" />
      <Toggle k="cl" icon={Strikethrough} title="Strikethrough" />
      <ColorMenu icon={Baseline} title="Text color" value={style && style.color} fallback="#1f1f1f" disabled={disabled} onPick={(c) => onPatch({ color: c })} />
      <span className="proto-fmt-sep" />
      <ColorMenu icon={PaintBucket} title="Fill color" value={style && style.background} fallback="#ffffff" disabled={disabled} onPick={(c) => onPatch({ background: c })} />
      <BordersMenu disabled={disabled} onBorders={onBorders} />
      {onMerge && <MergeMenu disabled={disabled} merged={merged} onMerge={onMerge} />}
      <span className="proto-fmt-sep" />
      <IconRowMenu
        title="Horizontal align"
        disabled={disabled}
        options={[[1, AlignLeft, 'Left'], [0, AlignCenter, 'Center'], [2, AlignRight, 'Right']].map(([ht, icon, label]) => ({ icon, label, on: x.ht === ht, onClick: () => onPatch({ extra: { ht } }) }))}
      />
      <NotYet icon={ArrowDownToLine} title="Vertical align" caret />
      <IconRowMenu
        title="Text wrapping"
        disabled={disabled}
        options={[
          { icon: ArrowRightFromLine, label: 'Overflow', on: x.tb !== 2 && x.tb !== 0, onClick: () => onPatch({ extra: { tb: null } }) },
          { icon: WrapText, label: 'Wrap', on: x.tb === 2, onClick: () => onPatch({ extra: { tb: 2 } }) },
          { icon: Scissors, label: 'Clip', on: x.tb === 0, onClick: () => onPatch({ extra: { tb: 0 } }) },
        ]}
      />
      <NotYet icon={RotateCw} title="Text rotation" caret />
      <span className="proto-fmt-sep" />
      <NotYet icon={Link} title="Insert link" />
      <button type="button" className="proto-fmt-btn" onClick={onComment} disabled={disabled} title="Insert comment" aria-label="Insert comment">
        <MessageSquarePlus size={15} />
      </button>
      <NotYet icon={ChartColumn} title="Insert chart" />
      <button
        type="button"
        className={`proto-fmt-btn${filterOn ? ' on' : ''}`}
        onClick={onFilter}
        disabled={filterDisabled}
        title={filterOn ? 'Remove filter (for everyone in this tab)' : 'Create a filter (everyone in this tab sees it)'}
        aria-pressed={!!filterOn}
      >
        <Filter size={15} />
      </button>
      <NotYet icon={ListFilter} title="Filter views" caret />
      <span className="proto-fmt-sep" />
      <NotYet icon={Sigma} title="Functions" />
      <span className="proto-fmt-sep" />
      {/* This app's own: mark rows done, and clear formatting (Google: Ctrl+\) */}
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
      <button type="button" className="proto-fmt-btn" onClick={onClear} disabled={disabled} title="Clear formatting (Ctrl+\)">
        <RemoveFormatting size={15} />
      </button>
      {onCollapse && (
        <button type="button" className="proto-fmt-btn proto-fmt-collapse" onClick={onCollapse.toggle} title={onCollapse.hidden ? 'Show the menus' : 'Hide the menus'} aria-label={onCollapse.hidden ? 'Show the menus' : 'Hide the menus'}>
          {onCollapse.hidden ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
        </button>
      )}
    </div>
  );
}
