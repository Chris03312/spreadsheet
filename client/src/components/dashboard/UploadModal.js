import React, { useState, useRef } from 'react';
import { FileUp, File, X } from 'lucide-react';
import { readFileForImport, IMPORT_MAX_ROWS, IMPORT_MAX_COLS } from '../../lib/xlsxImport';
import { MAX_STYLED_CELLS } from '../../lib/xlsxParse';
import CampaignSelect from '../CampaignSelect';
import { startServerJob, uploadWithProgress } from '../../lib/backgroundTasks';

const formatSize = (bytes) =>
  bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

// Several picked files each become their own job, but the browser reads and
// uploads them one at a time: reading big files together can run the tab out of memory.
let readChain = Promise.resolve();

// Pick Excel/CSV files and import them in the background. Nothing is read when
// a file is picked: after Import the window closes at once, and each job reads
// the file (in a worker), uploads it and imports it, with progress in the corner.
// Admins upload into a campaign; agents upload files of their own.
export default function UploadModal({ isAdmin, headers, onStarted, onClose }) {
  const [campaignId, setCampaignId] = useState('');
  const [files, setFiles] = useState([]); // the picked Files
  const [error, setError] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const inputRef = useRef(null);

  const pick = (list) => {
    const all = Array.from(list || []); // copy first: clearing the input empties its live FileList
    if (inputRef.current) inputRef.current.value = '';
    if (!all.length) return;
    const ok = all.filter((f) => /\.(xlsx|xls|csv)$/i.test(f.name));
    const bad = all.length - ok.length;
    setError(bad ? `Skipped ${bad} unsupported file${bad === 1 ? '' : 's'}. Use .xlsx, .xls, or .csv.` : '');
    setFiles((prev) => [...prev, ...ok.filter((f) => !prev.some((p) => p.name === f.name && p.size === f.size))]);
  };

  // Each picked file becomes its own spreadsheet.
  const startImport = (file) => {
    let truncated = false;
    let stylesTrimmed = false;
    startServerJob({
      label: `Import "${file.name}"`,
      cancellable: true,
      request: async (onProgress, say, signal) => {
        const myTurn = readChain;
        let release;
        readChain = new Promise((r) => { release = r; });
        try {
          say('Waiting for the previous file…');
          await Promise.race([myTurn, new Promise((r) => signal.addEventListener('abort', r, { once: true }))]);
          if (signal.aborted) throw new Error('Cancelled.');
          let parsed;
          try {
            parsed = await readFileForImport(file, say, signal);
          } catch (err) {
            if (err.cancelled) throw err;
            throw new Error('Could not read that file. Use .xlsx, .xls, or .csv.');
          }
          if (!parsed.meta.cellCount) throw new Error('That file has no data to import.');
          truncated = parsed.meta.truncated;
          stylesTrimmed = parsed.meta.stylesTrimmed;
          // The body is built (and gzipped) in the worker, so the campaign and file name ride in the URL.
          return await uploadWithProgress(`/api/spreadsheets/upload?campaign_id=${campaignId}&file=${encodeURIComponent(file.name)}`, {
            headers: parsed.compressed ? { ...headers, 'Content-Encoding': 'gzip' } : headers,
            body: parsed.body,
            onProgress,
            signal,
          });
        } finally {
          myTurn.then(release); // also on failure or cancel, but never before the file ahead, so files still go one at a time
        }
      },
      describe: ({ spreadsheet, report = {}, sheetCount = 1 }) => {
        const where = spreadsheet.campaign_name ? ` to ${spreadsheet.campaign_name}` : ' as your own file';
        const notes = [];
        if (truncated) notes.push(`trimmed to the first ${IMPORT_MAX_ROWS.toLocaleString()} rows × ${IMPORT_MAX_COLS} columns`);
        if (stylesTrimmed) notes.push(`formatting kept for the first ${MAX_STYLED_CELLS.toLocaleString()} formatted cells per tab`);
        if (report.duplicate_rows) notes.push(`${report.duplicate_rows} duplicate phone row${report.duplicate_rows === 1 ? '' : 's'}`);
        if (report.invalid) notes.push(`${report.invalid} invalid phone number${report.invalid === 1 ? '' : 's'}`);
        if (report.normalized) notes.push(`${report.normalized} number${report.normalized === 1 ? '' : 's'} normalized`);
        if (report.split_sheets) notes.push(`${report.split_sheets} extra tab${report.split_sheets === 1 ? '' : 's'} added for large sheets`);
        return `Uploaded "${spreadsheet.name}"${where} with ${sheetCount} sheet${sheetCount > 1 ? 's' : ''}.${notes.length ? ` ${notes.join('; ')}.` : ''}`;
      },
    });
  };

  const submit = () => {
    if (!files.length || (isAdmin && !campaignId)) return;
    files.forEach(startImport);
    onStarted(files.length === 1
      ? `Importing "${files[0].name}" in the background. You can keep working; it appears here when ready.`
      : `Importing ${files.length} files in the background, one after another, each as its own spreadsheet. You can keep working; each appears here when ready.`);
  };

  return (
    <div className="modal-overlay">
      <div className="modal">
        <h2>Upload Spreadsheet</h2>
        <p className="modal-subtitle">
          {isAdmin
            ? 'Import Excel (.xlsx, .xls) or CSV files for a campaign. Each file becomes a spreadsheet, each worksheet a tab.'
            : 'Upload Excel (.xlsx, .xls) or CSV files as your own. Only you and admins can see them.'}
        </p>
        {error && <div className="error-msg">{error}</div>}
        <CampaignSelect headers={headers} value={campaignId} onChange={setCampaignId} required={isAdmin} />

        {!files.length ? (
          <div
            className={`upload-dropzone${dragOver ? ' drag-over' : ''}`}
            onClick={() => inputRef.current && inputRef.current.click()}
            onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => { e.preventDefault(); setDragOver(false); pick(e.dataTransfer.files); }}
          >
            <div className="upload-dropzone-icon"><FileUp size={28} /></div>
            <p className="upload-dropzone-title">Choose files to upload</p>
            <p className="upload-dropzone-hint">Click to browse (you can select several), or drag &amp; drop files here</p>
            <p className="upload-dropzone-types">.xlsx &nbsp;·&nbsp; .xls &nbsp;·&nbsp; .csv</p>
          </div>
        ) : (
          <div className="upload-preview">
            {files.map((f) => (
              <div className="upload-file-chip" key={`${f.name}:${f.size}`}>
                <div className="upload-file-icon"><File size={20} /></div>
                <div className="upload-file-info">
                  <p className="upload-file-name">{f.name}</p>
                  <p className="upload-file-meta">{formatSize(f.size)} &nbsp;·&nbsp; read and imported in the background after you click Import</p>
                </div>
                <button type="button" className="btn btn-secondary btn-sm" aria-label={`Remove ${f.name}`} onClick={() => setFiles((prev) => prev.filter((p) => p !== f))}>
                  <X size={14} />
                </button>
              </div>
            ))}
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => inputRef.current && inputRef.current.click()}>
              Add more files
            </button>
          </div>
        )}
        <input ref={inputRef} type="file" multiple accept=".xlsx,.xls,.csv" onChange={(e) => pick(e.target.files)} style={{ display: 'none' }} />

        <div className="modal-actions">
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" style={{ width: 'auto' }} onClick={submit} disabled={!files.length || (isAdmin && !campaignId)}>
            Import{files.length > 1 ? ` ${files.length} files` : ''}
          </button>
        </div>
      </div>
    </div>
  );
}
