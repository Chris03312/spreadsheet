// Local call recordings for the softphone.
//
// Recordings never go to the app server. Each recording is kept in this
// browser's IndexedDB (on the agent's own PC) and, when the agent picks a
// folder with the File System Access API, a copy is written there too.
//
// The microphone is the only audio source the browser has: the call itself
// plays on the agent's CallGate phone, so a recording captures the agent's
// side of the conversation.

const DB_NAME = 'softphone-recordings';
const DB_VERSION = 1;
const RECORDINGS = 'recordings';
const SETTINGS = 'settings';
const FOLDER_KEY = 'recordings-folder';
const AUTO_RECORD_KEY = 'softphone-auto-record';

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(RECORDINGS)) {
        db.createObjectStore(RECORDINGS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(SETTINGS)) {
        db.createObjectStore(SETTINGS, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function done(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Storage transaction aborted'));
  });
}

async function getSetting(key) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(SETTINGS, 'readonly').objectStore(SETTINGS).get(key);
    req.onsuccess = () => resolve(req.result ? req.result.value : null);
    req.onerror = () => reject(req.error);
  });
}

async function setSetting(key, value) {
  const db = await openDb();
  const tx = db.transaction(SETTINGS, 'readwrite');
  const store = tx.objectStore(SETTINGS);
  if (value === null) store.delete(key);
  else store.put({ key, value });
  await done(tx);
}

export const folderPickerSupported = () => typeof window.showDirectoryPicker === 'function';

export function autoRecordEnabled() {
  try {
    return localStorage.getItem(AUTO_RECORD_KEY) !== 'off';
  } catch (e) {
    return true;
  }
}

export function setAutoRecordEnabled(enabled) {
  try { localStorage.setItem(AUTO_RECORD_KEY, enabled ? 'on' : 'off'); } catch (e) { /* private mode */ }
}

export async function getRecordingsFolder() {
  try {
    return await getSetting(FOLDER_KEY);
  } catch (e) {
    return null;
  }
}

// Asks the agent for a folder once; the handle is remembered for next time.
export async function chooseRecordingsFolder() {
  if (!folderPickerSupported()) throw new Error('This browser cannot save to a folder. Use Chrome or Edge.');
  const handle = await window.showDirectoryPicker({ id: 'softphone-recordings', mode: 'readwrite' });
  await setSetting(FOLDER_KEY, handle);
  return handle;
}

export async function clearRecordingsFolder() {
  await setSetting(FOLDER_KEY, null);
}

// 'granted' | 'prompt' | 'denied' | 'missing' (no folder chosen).
export async function folderPermissionState() {
  const handle = await getRecordingsFolder();
  if (!handle) return 'missing';
  if (!handle.queryPermission) return 'granted';
  try {
    return await handle.queryPermission({ mode: 'readwrite' });
  } catch (e) {
    return 'prompt';
  }
}

// Must be called from a click: browsers only re-prompt for folder access then.
export async function requestRecordingsFolderPermission() {
  const handle = await getRecordingsFolder();
  if (!handle) throw new Error('Choose a recordings folder first.');
  if (!handle.requestPermission) return 'granted';
  const permission = await handle.requestPermission({ mode: 'readwrite' });
  if (permission !== 'granted') throw new Error('Folder permission was not granted.');
  return permission;
}

// Storage use for this browser origin and the recordings held by this app.
export async function recordingsStorage() {
  const items = await listRecordings();
  const bytes = items.reduce((sum, r) => sum + (r.size || (r.blob && r.blob.size) || 0), 0);
  let estimate = null;
  try {
    if (navigator.storage && navigator.storage.estimate) estimate = await navigator.storage.estimate();
  } catch (e) { /* unsupported */ }
  return { count: items.length, bytes, usage: estimate && estimate.usage, quota: estimate && estimate.quota };
}

// Downloads each recording in turn. Browsers may ask to allow multiple
// downloads; the small delay keeps Chrome from dropping later files.
export async function downloadAllRecordings(items) {
  for (const item of items) {
    const url = URL.createObjectURL(item.blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = item.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

export async function listRecordings() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(RECORDINGS, 'readonly').objectStore(RECORDINGS).getAll();
    req.onsuccess = () => resolve((req.result || []).sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1)));
    req.onerror = () => reject(req.error);
  });
}

async function writeToFolder(handle, name, blob) {
  const options = { mode: 'readwrite' };
  let permission = handle.queryPermission ? await handle.queryPermission(options) : 'granted';
  if (permission !== 'granted' && handle.requestPermission) {
    permission = await handle.requestPermission(options);
  }
  if (permission !== 'granted') throw new Error('Folder permission was not granted.');
  const fileHandle = await handle.getFileHandle(name, { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(blob);
  await writable.close();
}

const safeNumber = (number) => String(number || 'unknown').replace(/[^\d+*#]/g, '');
const stamp = (date) => new Date(date).toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19);

// 16-bit PCM WAV writer: browsers record WebM/Opus, but agents want a file
// every player (and editor) opens without a codec pack.
function encodeWav(channels, sampleRate) {
  const frames = channels.length;
  const length = channels[0] ? channels[0].length : 0;
  const bytes = length * frames * 2;
  const buffer = new ArrayBuffer(44 + bytes);
  const view = new DataView(buffer);
  const ascii = (offset, text) => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
  };
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + bytes, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true);        // fmt chunk size
  view.setUint16(20, 1, true);         // PCM
  view.setUint16(22, frames, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * frames * 2, true); // byte rate
  view.setUint16(32, frames * 2, true);              // block align
  view.setUint16(34, 16, true);        // bits per sample
  ascii(36, 'data');
  view.setUint32(40, bytes, true);
  let offset = 44;
  for (let i = 0; i < length; i += 1) {
    for (let c = 0; c < frames; c += 1) {
      const sample = Math.max(-1, Math.min(1, channels[c][i] || 0));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }
  return new Blob([view], { type: 'audio/wav' });
}

// Converts a recorded blob to WAV. Returns the original blob if the browser
// cannot decode it, so a recording is never lost.
export async function toWav(blob) {
  if (!blob || blob.type === 'audio/wav') return blob;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return blob;
  const ctx = new Ctx();
  try {
    const decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
    const channels = [];
    for (let c = 0; c < decoded.numberOfChannels; c += 1) channels.push(decoded.getChannelData(c));
    return encodeWav(channels, decoded.sampleRate);
  } catch (err) {
    return blob;
  } finally {
    if (ctx.close) ctx.close().catch(() => {});
  }
}

export async function saveRecording({ blob, number, startedAt, duration }) {
  const at = startedAt || new Date().toISOString();
  // Save as .wav so the file plays everywhere.
  const audio = await toWav(blob);
  const ext = audio.type === 'audio/wav' ? 'wav' : 'webm';
  const record = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name: `call-${safeNumber(number)}-${stamp(at)}.${ext}`,
    number: number || '',
    startedAt: at,
    duration: Math.max(0, Math.round(duration || 0)),
    size: audio.size,
    savedToFolder: false,
    blob: audio,
  };

  let folderError = '';
  try {
    const handle = await getRecordingsFolder();
    if (handle) {
      await writeToFolder(handle, record.name, audio);
      record.savedToFolder = true;
    }
  } catch (err) {
    folderError = err.message;
  }

  const db = await openDb();
  const tx = db.transaction(RECORDINGS, 'readwrite');
  tx.objectStore(RECORDINGS).put(record);
  await done(tx);
  return { record, folderError };
}

export async function deleteRecording(id) {
  const db = await openDb();
  const tx = db.transaction(RECORDINGS, 'readwrite');
  tx.objectStore(RECORDINGS).delete(id);
  await done(tx);
}

// Starts capturing the agent's microphone. Returns { stop(): Promise<Blob> }.
export async function startMicRecording() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error('This browser cannot record audio.');
  }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const mime = ['audio/webm;codecs=opus', 'audio/webm']
    .find((type) => window.MediaRecorder && MediaRecorder.isTypeSupported(type)) || '';
  const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  const chunks = [];
  recorder.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  recorder.start(1000);

  const stopTracks = () => stream.getTracks().forEach((track) => track.stop());
  return {
    stop: () => new Promise((resolve) => {
      const finish = () => {
        stopTracks();
        resolve(new Blob(chunks, { type: mime ? mime.split(';')[0] : 'audio/webm' }));
      };
      if (recorder.state === 'inactive') return finish();
      recorder.onstop = finish;
      recorder.stop();
    }),
    cancel: () => {
      try { recorder.stop(); } catch (e) { /* already stopped */ }
      stopTracks();
    },
  };
}
