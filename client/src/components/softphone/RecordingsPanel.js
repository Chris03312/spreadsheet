import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Mic, Play, Pause, Download, Trash2, RefreshCw, Loader2, FolderOpen, AlertTriangle, HardDrive } from 'lucide-react';
import {
  listRecordings, deleteRecording, recordingsStorage, downloadAllRecordings,
  getRecordingsFolder, chooseRecordingsFolder,
} from '../../lib/recordings';
import { formatDuration, formatTime, saveBlob } from '../../lib/format';

function sizeLabel(bytes) {
  if (!bytes) return '';
  return bytes > 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function storageLabel(storage) {
  if (!storage || !storage.bytes) return '';
  const used = storage.usage ? ` · browser use ${sizeLabel(storage.usage)}` : '';
  return `${sizeLabel(storage.bytes)}${used}`;
}

// Recordings saved on this PC. They are only visible in this browser.
export default function RecordingsPanel() {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [playingId, setPlayingId] = useState(null);
  const [folderName, setFolderName] = useState('');
  const [storage, setStorage] = useState(null);
  const [choosing, setChoosing] = useState(false);
  const audioRef = useRef(null);
  const urlRef = useRef(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [list, folder, usage] = await Promise.all([
        listRecordings(),
        getRecordingsFolder().catch(() => null),
        recordingsStorage().catch(() => null),
      ]);
      setItems(list);
      setFolderName(folder ? folder.name : '');
      setStorage(usage);
    } catch (err) {
      setError('Could not read the recordings stored in this browser.');
    } finally {
      setLoading(false);
    }
  }, []);

  const chooseFolder = async () => {
    setChoosing(true);
    setError('');
    try {
      const handle = await chooseRecordingsFolder();
      setFolderName(handle.name);
    } catch (err) {
      if (err.name !== 'AbortError') setError(err.message);
    } finally {
      setChoosing(false);
    }
  };

  const downloadAll = () => downloadAllRecordings(items).catch(() => setError('Could not download all recordings.'));

  useEffect(() => { load(); }, [load]);

  useEffect(() => () => {
    if (audioRef.current) audioRef.current.pause();
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
  }, []);

  const play = (item) => {
    if (audioRef.current) audioRef.current.pause();
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    if (playingId === item.id) {
      setPlayingId(null);
      urlRef.current = null;
      return;
    }
    const url = URL.createObjectURL(item.blob);
    urlRef.current = url;
    setPlayingId(item.id);
    const audio = new Audio(url);
    audioRef.current = audio;
    audio.onended = () => setPlayingId(null);
    audio.play().catch(() => {
      setError('The browser blocked playback. Try again.');
      setPlayingId(null);
    });
  };

  const download = (item) => saveBlob(item.blob, item.name);

  const remove = async (item) => {
    if (!window.confirm(`Delete the recording of ${item.number || 'this call'}?`)) return;
    if (playingId === item.id && audioRef.current) audioRef.current.pause();
    try {
      await deleteRecording(item.id);
      setItems((prev) => prev.filter((r) => r.id !== item.id));
      if (playingId === item.id) setPlayingId(null);
    } catch (err) {
      setError('Could not delete the recording.');
    }
  };

  return (
    <div className="softphone-recordings-panel">
      <div className="softphone-recordings-head">
        <span><Mic size={13} /> Recordings on this PC</span>
        <div className="softphone-recordings-head-actions">
          {items.length > 0 && (
            <button className="softphone-icon-btn" onClick={downloadAll} title="Download every recording"><Download size={13} /></button>
          )}
          <button className="softphone-icon-btn" onClick={load} title="Refresh"><RefreshCw size={13} /></button>
        </div>
      </div>

      {error && <div className="softphone-sms-msg error">{error}</div>}

      {items.length > 0 && !folderName && (
        <div className="recording-warning">
          <AlertTriangle size={13} />
          <span>The browser copy is the only copy. Choose a folder to keep a second one.</span>
          <button className="btn btn-sm btn-secondary" onClick={chooseFolder} disabled={choosing}>
            {choosing ? <Loader2 size={12} className="spin" /> : <FolderOpen size={12} />} Folder
          </button>
        </div>
      )}

      {items.length > 0 && (
        <div className="recording-storage"><HardDrive size={12} /> {items.length} file{items.length === 1 ? '' : 's'} · {storageLabel(storage)}</div>
      )}

      {loading ? (
        <div className="softphone-recordings-empty"><Loader2 size={15} className="spin" /> Loading…</div>
      ) : items.length === 0 ? (
        <div className="softphone-recordings-empty">
          <Mic size={16} />
          <span>No recordings yet. They are saved here after each connected call.</span>
        </div>
      ) : (
        <div className="softphone-recordings-list">
          {items.map((item) => (
            <div key={item.id} className="softphone-recording-item">
              <button className="softphone-recording-play" onClick={() => play(item)} title={playingId === item.id ? 'Pause' : 'Play'}>
                {playingId === item.id ? <Pause size={13} /> : <Play size={13} />}
              </button>
              <div className="softphone-recording-info">
                <span className="softphone-recording-number">{item.number || 'Unknown number'}</span>
                <span className="softphone-recording-meta">
                  {formatTime(item.startedAt)} · {formatDuration(item.duration)} · {sizeLabel(item.size)}
                  {item.savedToFolder ? ' · folder' : ''}
                </span>
              </div>
              <button className="softphone-icon-btn" onClick={() => download(item)} title="Download"><Download size={13} /></button>
              <button className="softphone-icon-btn danger" onClick={() => remove(item)} title="Delete"><Trash2 size={13} /></button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
