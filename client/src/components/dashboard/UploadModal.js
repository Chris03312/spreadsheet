import React, { useState, useRef, useEffect } from 'react';
import { FileUp, File } from 'lucide-react';
import { parseWorkbookForImport, IMPORT_MAX_ROWS, IMPORT_MAX_COLS } from '../../lib/xlsxImport';
import CampaignSelect from '../CampaignSelect';

const formatSize = (bytes) =>
  bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

// Pick an Excel/CSV file, parse it off the main thread, then import it.
// Admins upload into a campaign; agents upload files of their own.
export default function UploadModal({ isAdmin, headers, onDone, onClose }) {
  const [campaignId, setCampaignId] = useState('');
  const [file, setFile] = useState(null); // { name, size, sheetNames, truncated, bodyString }
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const inputRef = useRef(null);
  const workerRef = useRef(null);

  useEffect(() => () => workerRef.current && workerRef.current.terminate(), []);

  // Parses in a Web Worker so big files don't freeze the page; rejects with
  // err.infra when no worker can run, so the caller can parse inline instead.
  const parseInWorker = (buf, fileName) =>
    new Promise((resolve, reject) => {
      try {
        if (!workerRef.current) workerRef.current = new Worker(new URL('../../workers/xlsxParse.worker.js', import.meta.url));
      } catch (err) {
        reject(Object.assign(new Error('worker-unavailable'), { infra: true }));
        return;
      }
      const worker = workerRef.current;
      const cleanup = () => {
        worker.removeEventListener('message', onMessage);
        worker.removeEventListener('error', onError);
      };
      const onMessage = (e) => {
        const d = e.data || {};
        if (d.type === 'progress') setStatus(`Parsing "${d.sheetName}" (${d.current}/${d.total})…`);
        else if (d.type === 'done') { cleanup(); resolve(d); }
        else if (d.type === 'error') { cleanup(); reject(new Error(d.message || 'Parse failed')); }
      };
      const onError = () => { cleanup(); reject(Object.assign(new Error('Worker crashed'), { infra: true })); };
      worker.addEventListener('message', onMessage);
      worker.addEventListener('error', onError);
      worker.postMessage({ buf, fileName });
    });

  const pick = async (f) => {
    if (!f) return;
    if (!/\.(xlsx|xls|csv)$/i.test(f.name)) {
      setError('Unsupported file. Use .xlsx, .xls, or .csv.');
      return;
    }
    setBusy(true);
    setError('');
    setStatus('Reading file…');
    try {
      const buf = await f.arrayBuffer();
      let parsed;
      try {
        parsed = await parseInWorker(buf, f.name);
      } catch (err) {
        if (!err.infra) throw err;
        parsed = parseWorkbookForImport(buf, f.name);
      }
      setFile({ name: f.name, size: f.size, ...parsed.meta, bodyString: parsed.bodyString });
    } catch (err) {
      setFile(null);
      setError('Could not read that file. Use .xlsx, .xls, or .csv.');
    } finally {
      setBusy(false);
      setStatus('');
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  const submit = async () => {
    if (!file || (isAdmin && !campaignId)) return;
    setBusy(true);
    setError('');
    setStatus('Uploading…');
    try {
      // The body was serialized in the worker (keeps big files off the main
      // thread), so the campaign rides in the URL.
      const res = await fetch(`/api/spreadsheets/upload?campaign_id=${campaignId}`, {
        method: 'POST',
        headers,
        body: file.bodyString,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(res.status === 413 ? 'File is too large to upload.' : data.error || 'Import failed.');
      const n = file.sheetNames.length;
      const where = data.campaign_name ? ` to ${data.campaign_name}` : ' as your own file';
      const report = data.import_report || {};
      const notes = [];
      if (report.duplicate_rows) notes.push(`${report.duplicate_rows} duplicate phone row${report.duplicate_rows === 1 ? '' : 's'}`);
      if (report.invalid) notes.push(`${report.invalid} invalid phone number${report.invalid === 1 ? '' : 's'}`);
      if (report.normalized) notes.push(`${report.normalized} number${report.normalized === 1 ? '' : 's'} normalized`);
      if (report.split_sheets) notes.push(`${report.split_sheets} extra tab${report.split_sheets === 1 ? '' : 's'} added for large sheets`);
      onDone(data, `Uploaded "${data.name}"${where} with ${n} sheet${n > 1 ? 's' : ''}.${notes.length ? ` ${notes.join('; ')}.` : ''}`);
    } catch (err) {
      setError(err.message || 'Import failed. Please try again.');
    } finally {
      setBusy(false);
      setStatus('');
    }
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>Upload Spreadsheet</h2>
        <p className="modal-subtitle">
          {isAdmin
            ? 'Import an Excel (.xlsx, .xls) or CSV file for a campaign. Each worksheet becomes a tab.'
            : 'Upload an Excel (.xlsx, .xls) or CSV file as your own file. Only you and admins can see it.'}
        </p>
        {error && <div className="error-msg">{error}</div>}
        <CampaignSelect headers={headers} value={campaignId} onChange={setCampaignId} required={isAdmin} />

        {!file ? (
          <div
            className={`upload-dropzone${dragOver ? ' drag-over' : ''}`}
            onClick={() => inputRef.current && inputRef.current.click()}
            onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => { e.preventDefault(); setDragOver(false); pick(e.dataTransfer.files && e.dataTransfer.files[0]); }}
          >
            <div className="upload-dropzone-icon"><FileUp size={28} /></div>
            <p className="upload-dropzone-title">{busy ? status || 'Reading file…' : 'Choose a file to upload'}</p>
            <p className="upload-dropzone-hint">Click to browse, or drag &amp; drop your file here</p>
            <p className="upload-dropzone-types">.xlsx &nbsp;·&nbsp; .xls &nbsp;·&nbsp; .csv</p>
            <input ref={inputRef} type="file" accept=".xlsx,.xls,.csv" onChange={(e) => pick(e.target.files && e.target.files[0])} style={{ display: 'none' }} />
          </div>
        ) : (
          <div className="upload-preview">
            <div className="upload-file-chip">
              <div className="upload-file-icon"><File size={20} /></div>
              <div className="upload-file-info">
                <p className="upload-file-name">{file.name}</p>
                <p className="upload-file-meta">
                  {formatSize(file.size)} &nbsp;·&nbsp; {file.sheetNames.length} worksheet{file.sheetNames.length > 1 ? 's' : ''}: {file.sheetNames.join(', ')}
                  {file.truncated && ` · trimmed to the first ${IMPORT_MAX_ROWS.toLocaleString()} rows × ${IMPORT_MAX_COLS} columns`}
                </p>
              </div>
            </div>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => { setFile(null); setError(''); }} disabled={busy}>
              Choose different file
            </button>
          </div>
        )}

        <div className="modal-actions">
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" style={{ width: 'auto' }} onClick={submit} disabled={!file || (isAdmin && !campaignId) || busy}>
            {busy && file ? status || 'Importing…' : 'Import'}
          </button>
        </div>
      </div>
    </div>
  );
}
