import React, { useState, useRef } from 'react';
import { FileUp, File } from 'lucide-react';
import { readFileForImport, IMPORT_MAX_ROWS, IMPORT_MAX_COLS } from '../../lib/xlsxImport';
import CampaignSelect from '../CampaignSelect';
import { startServerJob, uploadWithProgress } from '../../lib/backgroundTasks';

const formatSize = (bytes) =>
  bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

// Pick an Excel/CSV file and import it in the background. Nothing is read when
// the file is picked: after Import the window closes at once, and the job reads
// the file (in a worker), uploads it and imports it, with progress in the corner.
// Admins upload into a campaign; agents upload files of their own.
export default function UploadModal({ isAdmin, headers, onStarted, onClose }) {
  const [campaignId, setCampaignId] = useState('');
  const [file, setFile] = useState(null); // the picked File
  const [error, setError] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const inputRef = useRef(null);

  const pick = (f) => {
    if (inputRef.current) inputRef.current.value = '';
    if (!f) return;
    if (!/\.(xlsx|xls|csv)$/i.test(f.name)) {
      setError('Unsupported file. Use .xlsx, .xls, or .csv.');
      return;
    }
    setError('');
    setFile(f);
  };

  const submit = () => {
    if (!file || (isAdmin && !campaignId)) return;
    const picked = file;
    let truncated = false;
    startServerJob({
      label: `Import "${picked.name}"`,
      request: async (onProgress, say) => {
        let parsed;
        try {
          parsed = await readFileForImport(picked, say);
        } catch {
          throw new Error('Could not read that file. Use .xlsx, .xls, or .csv.');
        }
        if (!parsed.meta.cellCount) throw new Error('That file has no data to import.');
        truncated = parsed.meta.truncated;
        // The body is built (and gzipped) in the worker, so the campaign and file name ride in the URL.
        return uploadWithProgress(`/api/spreadsheets/upload?campaign_id=${campaignId}&file=${encodeURIComponent(picked.name)}`, {
          headers: parsed.compressed ? { ...headers, 'Content-Encoding': 'gzip' } : headers,
          body: parsed.body,
          onProgress,
        });
      },
      describe: ({ spreadsheet, report = {}, sheetCount = 1 }) => {
        const where = spreadsheet.campaign_name ? ` to ${spreadsheet.campaign_name}` : ' as your own file';
        const notes = [];
        if (truncated) notes.push(`trimmed to the first ${IMPORT_MAX_ROWS.toLocaleString()} rows × ${IMPORT_MAX_COLS} columns`);
        if (report.duplicate_rows) notes.push(`${report.duplicate_rows} duplicate phone row${report.duplicate_rows === 1 ? '' : 's'}`);
        if (report.invalid) notes.push(`${report.invalid} invalid phone number${report.invalid === 1 ? '' : 's'}`);
        if (report.normalized) notes.push(`${report.normalized} number${report.normalized === 1 ? '' : 's'} normalized`);
        if (report.split_sheets) notes.push(`${report.split_sheets} extra tab${report.split_sheets === 1 ? '' : 's'} added for large sheets`);
        return `Uploaded "${spreadsheet.name}"${where} with ${sheetCount} sheet${sheetCount > 1 ? 's' : ''}.${notes.length ? ` ${notes.join('; ')}.` : ''}`;
      },
    });
    onStarted(`Importing "${picked.name}" in the background. You can keep working; it appears here when ready.`);
  };

  return (
    <div className="modal-overlay">
      <div className="modal">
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
            <p className="upload-dropzone-title">Choose a file to upload</p>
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
                <p className="upload-file-meta">{formatSize(file.size)} &nbsp;·&nbsp; read and imported in the background after you click Import</p>
              </div>
            </div>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => { setFile(null); setError(''); }}>
              Choose different file
            </button>
          </div>
        )}

        <div className="modal-actions">
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" style={{ width: 'auto' }} onClick={submit} disabled={!file || (isAdmin && !campaignId)}>
            Import
          </button>
        </div>
      </div>
    </div>
  );
}
