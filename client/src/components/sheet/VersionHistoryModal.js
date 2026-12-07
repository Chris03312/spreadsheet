import React, { useEffect, useState } from 'react';
import { formatTime } from '../../lib/format';
import { useConfirm } from '../ConfirmDialog';
import Skeleton from '../Skeleton';

const colName = (c) => {
  let s = '';
  let n = c + 1;
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
};

// File → Version history, like Google Sheets: edit sessions newest first; pick
// one to see which cells differ from now, and (admins/owners) restore it.
export default function VersionHistoryModal({ spreadsheetId, sheetId, sheetName, headers, headerNames, canRestore, onRestored, onClose }) {
  const base = `/api/spreadsheets/${spreadsheetId}/sheets/${sheetId}/versions`;
  const confirm = useConfirm();
  const [versions, setVersions] = useState(null);
  const [picked, setPicked] = useState(null); // version object
  const [diff, setDiff] = useState(null); // { changes, total }
  const [error, setError] = useState('');
  const [restoring, setRestoring] = useState(false);

  useEffect(() => {
    fetch(base, { headers })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error())))
      .then((data) => setVersions(Array.isArray(data) ? data : []))
      .catch(() => { setError('Could not load the version history.'); setVersions([]); });
  }, [base, headers]);

  const pick = (v) => {
    setPicked(v);
    setDiff(null);
    fetch(`${base}/diff?at=${encodeURIComponent(v.at)}`, { headers })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error())))
      .then(setDiff)
      .catch(() => setError('Could not load that version.'));
  };

  const restore = async () => {
    setRestoring(true);
    setError('');
    try {
      const res = await fetch(`${base}/restore`, { method: 'POST', headers, body: JSON.stringify({ at: picked.at }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Restore failed.');
      onRestored(diff.changes, data.restored || 0);
    } catch (err) {
      setError(err.message);
      setRestoring(false);
    }
  };

  const askRestore = async () => {
    const ok = await confirm({
      title: 'Restore this version?',
      message: `Put these ${diff.total} cell${diff.total === 1 ? '' : 's'} back to how they were? This is recorded as a new edit, so it can be undone by restoring a later version.`,
      confirmLabel: 'Restore version',
    });
    if (ok) restore();
  };

  const latest = versions && versions[0];
  const label = (c) => {
    const name = (headerNames || {})[c];
    return name ? ` · ${name}` : '';
  };
  const shown = (v) => (v === '' ? <em className="cell-history-empty">empty</em> : v);

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal modal-wide version-modal" onClick={(e) => e.stopPropagation()}>
        <h2>Version history · {sheetName}</h2>
        <p className="modal-subtitle">Pick a time to see what has changed since, and restore it if needed. Each version is a 10-minute session of edits.</p>
        {error && <div className="error-msg">{error}</div>}
        <div className="version-layout">
          <div className="version-list">
            {versions === null && <Skeleton />}
            {versions && versions.length === 0 && <p className="version-muted">No edits recorded yet. Versions start from the first edit after this feature was added.</p>}
            {(versions || []).map((v, i) => (
              <button
                key={v.at}
                className={`version-item${picked && picked.at === v.at ? ' active' : ''}`}
                onClick={() => pick(v)}
              >
                <strong>{formatTime(v.at, true)}{i === 0 ? ' · current' : ''}</strong>
                <span>{v.editors.join(', ')}</span>
                <span className="version-muted">{v.changes} change{v.changes === 1 ? '' : 's'}</span>
              </button>
            ))}
          </div>
          <div className="version-detail">
            {!picked && <p className="version-muted">Select a version on the left.</p>}
            {picked && !diff && !error && <Skeleton kind="table" />}
            {picked && diff && (
              diff.total === 0 || (latest && picked.at === latest.at) ? (
                <p className="version-muted">This is the sheet as it is now: nothing to restore.</p>
              ) : (
                <>
                  <p>
                    <strong>{diff.total}</strong> cell{diff.total === 1 ? '' : 's'} changed since {formatTime(picked.at, true)}.
                    {diff.total > diff.changes.length && ` Showing the first ${diff.changes.length}.`}
                  </p>
                  <div className="version-diff">
                    <div className="version-diff-row version-diff-head"><span>Cell</span><span>Now</span><span>At that time</span></div>
                    {diff.changes.map((c) => (
                      <div key={`${c.row}:${c.col}`} className="version-diff-row">
                        <span>{colName(c.col)}{c.row + 1}<small>{label(c.col)}</small></span>
                        <span className="cell-history-old">{shown(c.now)}</span>
                        <span className="cell-history-new">{shown(c.then)}</span>
                      </div>
                    ))}
                  </div>
                  {canRestore && (
                    <button className="btn btn-primary" onClick={askRestore} disabled={restoring}>{restoring ? 'Restoring…' : 'Restore this version'}</button>
                  )}
                  {!canRestore && <p className="version-muted">Only an admin or the file's owner can restore versions.</p>}
                </>
              )
            )}
          </div>
        </div>
        <div className="modal-actions">
          <button className="btn btn-secondary" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}
