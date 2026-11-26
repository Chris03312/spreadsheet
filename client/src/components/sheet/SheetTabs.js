import React, { useEffect, useRef, useState } from 'react';
import { Plus, XCircle } from 'lucide-react';
import { useConfirm } from '../ConfirmDialog';

// Tabs along the bottom of the grid, like Google Sheets: + adds "Sheet N" at once,
// double-click renames in place (Enter or click away saves, Esc cancels), × deletes.
export default function SheetTabs({ spreadsheetId, headers, sheets, setSheets, activeSheetId, setActiveSheetId, canEdit, showError }) {
  const confirm = useConfirm();
  const [editingId, setEditingId] = useState(null);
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
    const sheet = await request(base, { method: 'POST', body: JSON.stringify({ name: `Sheet ${n}` }) }, 'Failed to add sheet.');
    if (sheet) {
      setSheets((prev) => [...prev, sheet]);
      setActiveSheetId(sheet.id);
    }
  };

  const renameSheet = async (sheet, name) => {
    setEditingId(null);
    if (!name || !name.trim() || name.trim() === sheet.name) return;
    const updated = await request(`${base}/${sheet.id}`, { method: 'PUT', body: JSON.stringify({ name: name.trim() }) }, 'Failed to rename sheet.');
    if (updated) setSheets((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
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
    if (activeSheetId === sheet.id && remaining.length > 0) setActiveSheetId(remaining[0].id);
  };

  // Keep the active tab (e.g. one just added) in view when the tabs scroll.
  const scrollRef = useRef(null);
  useEffect(() => {
    const el = scrollRef.current && scrollRef.current.querySelector('.sheet-tab.active');
    if (el) el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeSheetId, sheets.length]);

  return (
    <div className="sheet-tabs">
      <div className="sheet-tabs-scroll" ref={scrollRef}>
        {sheets.length === 0 && <span className="sheet-tabs-empty">No sheets</span>}
        {sheets.map((s) => (
          <div
            key={s.id}
            className={`sheet-tab${s.id === activeSheetId ? ' active' : ''}`}
            onClick={() => setActiveSheetId(s.id)}
            onDoubleClick={() => canEdit && setEditingId(s.id)}
            title={canEdit ? 'Double-click to rename' : s.name}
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
                className="sheet-tab-close"
                onClick={(e) => {
                  e.stopPropagation();
                  deleteSheet(s);
                }}
                title="Delete sheet"
              >
                <XCircle size={14} />
              </button>
            )}
          </div>
        ))}
      </div>
      {canEdit && (
        <button className="sheet-tab-add" onClick={addSheet} title="Add sheet">
          <Plus size={15} />
        </button>
      )}
    </div>
  );
}
