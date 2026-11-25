// "A", "B", ..., "Z", "AA", ... from a 0-based column index.
export function colLabel(i) {
  let col = i + 1;
  let s = '';
  while (col > 0) {
    const rem = (col - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    col = Math.floor((col - 1) / 26);
  }
  return s;
}

// "B7"-style reference from 0-based row/col.
export const cellRef = (row, col) => `${colLabel(col)}${row + 1}`;

// Seconds -> "m:ss".
export function formatDuration(seconds) {
  if (!seconds || seconds < 0) return '0:00';
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

// Short local date + time, e.g. "Sep 29, 02:15 PM".
export function formatTime(ts, withSeconds = false) {
  if (!ts) return '—';
  return new Date(ts).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    ...(withSeconds ? { second: '2-digit' } : {}),
  });
}

// 24h "HH:MM:SS" wall-clock time, used for the dialing/talk/end time columns.
export const clockTime = (d = new Date()) =>
  d.toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });

// Short date "MM/DD/YYYY", used by the Ctrl+; shortcut.
export const shortDate = (d = new Date()) => d.toLocaleDateString('en-US');

// Saves a Blob as a file download.
export function saveBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
