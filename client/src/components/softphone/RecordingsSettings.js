import React, { useEffect, useState } from 'react';
import { FolderOpen, FolderX, Loader2, Mic } from 'lucide-react';
import {
  autoRecordEnabled, setAutoRecordEnabled, chooseRecordingsFolder,
  clearRecordingsFolder, getRecordingsFolder, folderPickerSupported,
  folderPermissionState, requestRecordingsFolderPermission,
} from '../../lib/recordings';

// Where the softphone saves recordings (the agent's own PC) and whether it
// records automatically while a call is connected.
export default function RecordingsSettings() {
  const [folderName, setFolderName] = useState('');
  const [permission, setPermission] = useState('missing');
  const [auto, setAuto] = useState(autoRecordEnabled);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState(null);

  const refreshFolder = () => {
    getRecordingsFolder()
      .then((handle) => setFolderName(handle ? handle.name : ''))
      .catch(() => {});
    folderPermissionState().then(setPermission).catch(() => setPermission('missing'));
  };

  useEffect(() => { refreshFolder(); }, []);

  const choose = async () => {
    setBusy('choose');
    setMsg(null);
    try {
      const handle = await chooseRecordingsFolder();
      setFolderName(handle.name);
      setPermission('granted');
      setMsg({ ok: true, text: `Recordings will also be saved to "${handle.name}".` });
    } catch (err) {
      setMsg({ ok: false, text: err.name === 'AbortError' ? 'No folder chosen.' : err.message });
    } finally {
      setBusy('');
    }
  };

  const clear = async () => {
    setBusy('clear');
    setMsg(null);
    try {
      await clearRecordingsFolder();
      setFolderName('');
      setPermission('missing');
      setMsg({ ok: true, text: 'Folder cleared. Recordings stay in this browser.' });
    } catch (err) {
      setMsg({ ok: false, text: err.message });
    } finally {
      setBusy('');
    }
  };

  const reconnect = async () => {
    setBusy('permission');
    setMsg(null);
    try {
      await requestRecordingsFolderPermission();
      setPermission('granted');
      setMsg({ ok: true, text: 'Folder access restored.' });
    } catch (err) {
      setMsg({ ok: false, text: err.message });
      refreshFolder();
    } finally {
      setBusy('');
    }
  };

  const toggleAuto = () => {
    const next = !auto;
    setAuto(next);
    setAutoRecordEnabled(next);
  };

  return (
    <div className="softphone-recordings-settings">
      <div className="softphone-callgate-title">Recordings</div>
      <p className="softphone-recordings-note">
        <Mic size={12} /> Records your microphone. The customer's voice plays on your
        CallGate phone, so it is not captured.
      </p>

      <div className="softphone-recordings-folder">
        <span className="softphone-recordings-folder-label">Save to</span>
        <span className="softphone-recordings-folder-name">
          {folderName || 'This browser (local storage)'}
          {folderName && permission !== 'granted' && <span className="folder-permission"> · access needed</span>}
        </span>
      </div>

      {folderPickerSupported() ? (
        <div className="softphone-recordings-actions">
          <button className="btn btn-sm btn-secondary" onClick={choose} disabled={!!busy}>
            {busy === 'choose' ? <Loader2 size={13} className="spin" /> : <FolderOpen size={13} />}
            {folderName ? 'Change folder' : 'Choose folder'}
          </button>
          {folderName && permission !== 'granted' && (
            <button className="btn btn-sm btn-secondary" onClick={reconnect} disabled={!!busy} title="Restore access to the chosen folder">
              {busy === 'permission' ? <Loader2 size={13} className="spin" /> : <FolderOpen size={13} />}
              Reconnect
            </button>
          )}
          {folderName && (
            <button className="btn btn-sm btn-secondary" onClick={clear} disabled={!!busy} title="Stop saving a copy to the folder">
              {busy === 'clear' ? <Loader2 size={13} className="spin" /> : <FolderX size={13} />}
              Clear
            </button>
          )}
        </div>
      ) : (
        <p className="softphone-recordings-note">
          Folder picking needs Chrome or Edge. Recordings are still kept in this browser.
        </p>
      )}

      <label className="softphone-recordings-toggle">
        <input type="checkbox" checked={auto} onChange={toggleAuto} />
        Record automatically during calls
      </label>

      {msg && <div className={`softphone-sms-msg${msg.ok ? '' : ' error'}`}>{msg.text}</div>}
    </div>
  );
}
