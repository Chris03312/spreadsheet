import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, Menu, Plus } from 'lucide-react';
import { useConfirm } from '../ConfirmDialog';
import GridContextMenu from './GridContextMenu';
import { PALETTE } from './FormatToolbar';

// Tabs along the bottom of the grid, like Google Sheets: + adds "Sheet N" at once,
// double-click renames in place (Enter or click away saves, Esc cancels), × deletes,
// right-click: duplicate, rename, colour, hide, delete. Hidden tabs come back from the eye button.
export default function SheetTabs({ spreadsheetId, headers, sheets, setSheets, activeSheetId, setActiveSheetId, canEdit, showError }) {
  const confirm = useConfirm();
  const [editingId, setEditingId] = useState(null);
  const [menu, setMenu] = useState(null); // { x, y, items }
  const colorInput = useRef(null);
  const colorFor = useRef(null); // the tab the colour picker is changing
  const [palette, setPalette] = useState(null); // { x, y, sheet }: the Google-style colour menu
  const paletteRef = useRef(null);
  const cancelled = useRef(false); // Esc: the blur that follows must not save
  const base = `/api/spreadsheets/${spreadsheetId}/sheets`;

  const request = async (url, options, failMsg) => {
    const res = await fetch(url, { headers, ...options });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      showError(data.error || failMsg);
      return null;
    }
    return data;
  };

  const addSheet = async () => {
    const taken = new Set(sheets.map((t) => t.name.toLowerCase()));
    let n = sheets.length + 1;
    while (taken.has(`sheet ${n}`)) n += 1;
    // Right after the open tab, like Google Sheets (the server shifts the ones after it).
    const sheet = await request(base, { method: 'POST', body: JSON.stringify({ name: `Sheet ${n}`, after_sheet_id: activeSheetId }) }, 'Failed to add sheet.');
    if (sheet) {
      setSheets((prev) => [...prev.map((s) => (s.id !== sheet.id && s.position >= sheet.position ? { ...s, position: s.position + 1 } : s)), sheet]
        .sort((a, b) => a.position - b.position || a.id - b.id));
      setActiveSheetId(sheet.id);
    }
  };

  const renameSheet = async (sheet, name) => {
    setEditingId(null);
    if (!name || !name.trim() || name.trim() === sheet.name) return;
    await updateSheet(sheet, { name: name.trim() }, 'Failed to rename sheet.');
  };

  const updateSheet = async (sheet, patch, failMsg) => {
    const updated = await request(`${base}/${sheet.id}`, { method: 'PUT', body: JSON.stringify(patch) }, failMsg);
    if (updated) setSheets((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
    return updated;
  };

  const duplicateSheet = async (sheet) => {
    const copy = await request(`${base}/${sheet.id}/duplicate`, { method: 'POST' }, 'Failed to duplicate sheet.');
    if (!copy) return;
    setSheets((prev) => [...prev.map((s) => (s.position > sheet.position ? { ...s, position: s.position + 1 } : s)), copy]
      .sort((a, b) => a.position - b.position || a.id - b.id));
    setActiveSheetId(copy.id);
  };

  const hideSheet = async (sheet) => {
    if (!(await updateSheet(sheet, { hidden: true }, 'Failed to hide sheet.'))) return;
    if (activeSheetId === sheet.id) {
      const next = sheets.find((s) => !s.hidden && s.id !== sheet.id);
      if (next) setActiveSheetId(next.id);
    }
  };

  const unhideSheet = async (sheet) => {
    if (await updateSheet(sheet, { hidden: false }, 'Failed to unhide sheet.')) setActiveSheetId(sheet.id);
  };

  // Custom colour: the browser's own picker, like Google Sheets' "+" under Custom.
  const pickCustom = (sheet) => {
    setPalette(null);
    colorFor.current = sheet;
    colorInput.current.value = sheet.color || '#1a73e8';
    colorInput.current.click();
  };

  const setColor = (sheet, color) => {
    setPalette(null);
    if ((sheet.color || null) !== color) updateSheet(sheet, { color }, 'Failed to change colour.');
  };

  useEffect(() => {
    if (!palette) return undefined;
    const close = (e) => {
      if (e.type === 'keydown' ? e.key === 'Escape' : !(paletteRef.current && paletteRef.current.contains(e.target))) setPalette(null);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', close); };
  }, [palette]);

  const openTabMenu = (e, sheet) => {
    if (!canEdit) return;
    e.preventDefault();
    setMenu({
      x: e.clientX,
      y: e.clientY, // GridContextMenu lifts it to fit on screen
      items: [
        { label: 'Duplicate', onClick: () => duplicateSheet(sheet) },
        { label: 'Rename', onClick: () => setEditingId(sheet.id) },
        { label: 'Change colour', onClick: () => setPalette({ x: e.clientX, y: e.clientY, sheet }) },
        'sep',
        { label: 'Hide sheet', onClick: () => hideSheet(sheet), disabled: visible.length <= 1 },
        { label: 'Delete', onClick: () => deleteSheet(sheet), danger: true, disabled: visible.length <= 1 },
      ],
    });
  };

  // "All sheets": jump to any tab; editors also unhide hidden ones here.
  const openAllMenu = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    const items = sheets.filter((s) => !s.hidden).map((s) => ({ label: s.name, check: s.id === activeSheetId, onClick: () => setActiveSheetId(s.id) }));
    const unhide = canEdit ? sheets.filter((s) => s.hidden).map((s) => ({ label: `Unhide “${s.name}”`, onClick: () => unhideSheet(s) })) : [];
    setMenu({ x: r.left, y: r.top, className: 'sheet-list-menu', items: unhide.length ? [...items, 'sep', ...unhide.map((u) => ({ ...u, check: false }))] : items });
  };

  const deleteSheet = async (sheet) => {
    const ok = await confirm({
      title: 'Delete sheet?',
      message: `Delete the sheet “${sheet.name}” and its data? This cannot be undone.`,
      confirmLabel: 'Delete sheet',
      danger: true,
    });
    if (!ok) return;
    if (!(await request(`${base}/${sheet.id}`, { method: 'DELETE' }, 'Failed to delete sheet.'))) return;
    const remaining = sheets.filter((s) => s.id !== sheet.id);
    setSheets(remaining);
    const next = remaining.find((s) => !s.hidden);
    if (activeSheetId === sheet.id && next) setActiveSheetId(next.id);
  };

  // Keep the active tab (e.g. one just added) in view when the tabs scroll.
  const scrollRef = useRef(null);
  useEffect(() => {
    const el = scrollRef.current && scrollRef.current.querySelector('.sheet-tab.active');
    if (el) el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeSheetId, sheets.length]);

  const visible = sheets.filter((s) => !s.hidden);

  return (
    <div className="sheet-tabs">
      <input
        ref={colorInput}
        type="color"
        className="sheet-tab-color-input"
        aria-label="Sheet colour"
        tabIndex={-1}
        onChange={(e) => colorFor.current && updateSheet(colorFor.current, { color: e.target.value }, 'Failed to change colour.')}
      />
      {canEdit && (
        <button className="sheet-tab-add" onClick={addSheet} title="Add sheet" aria-label="Add sheet">
          <Plus size={17} />
        </button>
      )}
      <button className="sheet-tab-add" onClick={openAllMenu} title="All sheets" aria-label="All sheets" aria-haspopup="menu">
        <Menu size={17} />
      </button>
      <div className="sheet-tabs-scroll" ref={scrollRef}>
        {visible.length === 0 && <span className="sheet-tabs-empty">No sheets</span>}
        {visible.map((s) => (
          <div
            key={s.id}
            className={`sheet-tab${s.id === activeSheetId ? ' active' : ''}`}
            style={s.color ? { boxShadow: `inset 0 -3px 0 ${s.color}` } : undefined}
            onClick={() => setActiveSheetId(s.id)}
            onContextMenu={(e) => openTabMenu(e, s)}
            onDoubleClick={() => canEdit && setEditingId(s.id)}
            title={canEdit ? 'Double-click to rename, right-click for more' : s.name}
          >
            {editingId === s.id ? (
              <input
                className="sheet-tab-input"
                defaultValue={s.name}
                aria-label="Sheet name"
                autoFocus
                onFocus={(e) => e.target.select()}
                size={Math.max(4, s.name.length)}
                maxLength={255}
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.target.blur();
                  if (e.key === 'Escape') { cancelled.current = true; setEditingId(null); }
                }}
                onBlur={(e) => {
                  if (cancelled.current) { cancelled.current = false; return; }
                  renameSheet(s, e.target.value);
                }}
              />
            ) : (
              <span className="sheet-tab-name">{s.name}</span>
            )}
            {canEdit && (
              <button
                className="sheet-tab-caret"
                onClick={(e) => { e.stopPropagation(); openTabMenu(e, s); }}
                title="Sheet options"
                aria-label={`Options for ${s.name}`}
                aria-haspopup="menu"
              >
                <ChevronDown size={13} />
              </button>
            )}
          </div>
        ))}
      </div>
      <span className="sheet-tabs-gap" />
      <button className="sheet-tab-add" onClick={() => scrollRef.current && scrollRef.current.scrollBy({ left: -240, behavior: 'smooth' })} title="Scroll tabs left" aria-label="Scroll tabs left">
        <ChevronLeft size={16} />
      </button>
      <button className="sheet-tab-add" onClick={() => scrollRef.current && scrollRef.current.scrollBy({ left: 240, behavior: 'smooth' })} title="Scroll tabs right" aria-label="Scroll tabs right">
        <ChevronRight size={16} />
      </button>
      {palette && (() => {
        const current = String(palette.sheet.color || '').toLowerCase();
        return (
          <div
            ref={paletteRef}
            className="proto-color-menu"
            role="dialog"
            aria-label="Sheet colour"
            // 236 × 300: the menu's size, kept on screen (the tabs sit at the bottom)
            style={{ left: Math.max(4, Math.min(palette.x, window.innerWidth - 236)), top: Math.max(4, Math.min(palette.y, window.innerHeight - 300)) }}
          >
            <button type="button" className="proto-color-reset" onClick={() => setColor(palette.sheet, null)}>Reset</button>
            {PALETTE.map((row, r) => (
              <div key={r} className={`proto-color-row${r === 2 ? ' gap' : ''}`}>
                {row.map((c) => (
                  <button key={c} type="button" className={`proto-color-cell${current === c ? ' on' : ''}`} style={{ background: c }} onClick={() => setColor(palette.sheet, c)} title={c} aria-label={c} />
                ))}
              </div>
            ))}
            <div className="proto-color-custom-label">CUSTOM</div>
            <div className="proto-color-row">
              {current && !PALETTE.some((row) => row.includes(current)) && (
                <button type="button" className="proto-color-cell on" style={{ background: current }} title={current} aria-label={current} onClick={() => setPalette(null)} />
              )}
              <button type="button" className="proto-color-cell proto-color-add" onClick={() => pickCustom(palette.sheet)} title="Custom colour" aria-label="Custom colour">
                <Plus size={12} />
              </button>
            </div>
          </div>
        );
      })()}
      {menu && <GridContextMenu x={menu.x} y={menu.y} items={menu.items} className={menu.className} onClose={() => setMenu(null)} />}
    </div>
  );
}
