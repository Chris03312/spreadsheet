import React from 'react';
import { ExternalLink, FolderOpen } from 'lucide-react';

const LABELS = {
  'cell-edit': (e) => `Edited ${e.cellRef || 'a cell'}`,
  'batch-edit': (e) => `Edited ${e.cellCount} cell${e.cellCount === 1 ? '' : 's'}${e.cellRef ? ` starting at ${e.cellRef}` : ''}`,
  'style-change': () => 'Changed formatting',
  comment: () => 'Added a comment',
  'comment-deleted': () => 'Deleted a comment',
};

// Real-time feed of edits across all spreadsheets.
export default function ActivityTab({ entries, spreadsheets, onOpen }) {
  return (
    <div className="admin-tab-body">
      <section className="admin-section">
        <h2>Live Activity</h2>
        <p className="page-subtitle">Real-time feed of user edits across all spreadsheets.</p>

        {entries.length === 0 ? (
          <div className="admin-empty-state">
            <FolderOpen size={36} strokeWidth={1.2} />
            <p>No activity yet — edits will appear here in real time as users work.</p>
          </div>
        ) : (
          <div className="activity-list">
            {entries.map((entry) => {
              const sp = spreadsheets.find((s) => s.id === entry.spreadsheetId);
              return (
                <div key={entry.id} className="activity-item">
                  <span className="activity-avatar">{entry.user.charAt(0).toUpperCase()}</span>
                  <div className="activity-body">
                    <p>
                      <span className="activity-action">{entry.user}</span>{' '}
                      <span className="activity-detail">{(LABELS[entry.type] || (() => 'Made a change'))(entry)}</span>
                    </p>
                    <span className="activity-time">{new Date(entry.timestamp).toLocaleTimeString()}</span>
                  </div>
                  <button className="btn btn-sm btn-secondary activity-open" onClick={() => onOpen(entry.spreadsheetId)} title="Open this spreadsheet">
                    {sp ? sp.name : `#${entry.spreadsheetId}`} <ExternalLink size={12} />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
