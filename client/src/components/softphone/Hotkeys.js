import React, { useState, useEffect } from 'react';

// Softphone hotkeys the agent sets for themselves (saved in this browser):
//   paste – put the copied number straight into the softphone, from anywhere on the page
//   copy  – copy the softphone's number
export const HOTKEY_ACTIONS = [
  { id: 'paste', label: 'Paste number into softphone' },
  { id: 'copy', label: 'Copy softphone number' },
];

const STORAGE_KEY = 'softphone-hotkeys';
const MODIFIER_KEYS = ['Control', 'Shift', 'Alt', 'Meta'];

export function loadHotkeys() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY)) || {};
  } catch (e) {
    return {};
  }
}

function saveHotkeys(hotkeys) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(hotkeys)); } catch (e) { /* private window */ }
}

// "Ctrl+Shift+V" for a key press; null while only modifiers are held.
export function comboFromEvent(e) {
  if (MODIFIER_KEYS.includes(e.key)) return null;
  const key = e.key.length === 1 ? e.key.toUpperCase() : e.key;
  return [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Meta', key].filter(Boolean).join('+');
}

// Plain keys would fire while typing, so a hotkey needs Ctrl/Alt/Meta or an F-key.
const usable = (e, combo) => combo && (e.ctrlKey || e.altKey || e.metaKey || /^F\d+$/.test(e.key));

// Keeps what a dial box accepts: digits, * # and a leading +.
export function cleanNumber(text) {
  const s = String(text || '').trim();
  return (s.startsWith('+') ? '+' : '') + s.replace(/[^\d*#]/g, '');
}

export function HotkeySettings({ hotkeys, onChange }) {
  const [recording, setRecording] = useState(null); // action id waiting for a key press
  const [hint, setHint] = useState('');

  useEffect(() => {
    if (!recording) return undefined;
    const onKey = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') { setRecording(null); setHint(''); return; }
      const combo = comboFromEvent(e);
      if (!combo) return;
      if (!usable(e, combo)) { setHint('Use Ctrl, Alt or an F-key with it (e.g. Ctrl+Shift+V).'); return; }
      const next = { ...hotkeys };
      Object.keys(next).forEach((id) => { if (next[id] === combo) delete next[id]; }); // one action per key
      next[recording] = combo;
      saveHotkeys(next);
      onChange(next);
      setRecording(null);
      setHint(combo === 'Ctrl+V' || combo === 'Ctrl+C'
        ? `${combo} now works for the softphone only — it no longer copies/pastes spreadsheet cells.`
        : '');
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [recording, hotkeys, onChange]);

  const clear = (id) => {
    const next = { ...hotkeys };
    delete next[id];
    saveHotkeys(next);
    onChange(next);
  };

  return (
    <div className="softphone-hotkeys">
      {HOTKEY_ACTIONS.map((a) => (
        <div key={a.id} className="softphone-hotkey-row">
          <span className="softphone-hotkey-label">{a.label}</span>
          <button
            className={`softphone-hotkey-key${recording === a.id ? ' recording' : ''}`}
            onClick={() => { setRecording(a.id); setHint('Press the keys now… (Esc to cancel)'); }}
            title="Click, then press the keys you want"
          >
            {recording === a.id ? 'Press keys…' : hotkeys[a.id] || 'Set'}
          </button>
          {hotkeys[a.id] && recording !== a.id && (
            <button className="softphone-hotkey-clear" onClick={() => clear(a.id)} title="Remove hotkey">×</button>
          )}
        </div>
      ))}
      {hint && <div className="softphone-hotkey-hint">{hint}</div>}
    </div>
  );
}
