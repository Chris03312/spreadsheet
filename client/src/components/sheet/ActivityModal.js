import React, { useState, useEffect } from 'react';
import { formatTime } from '../../lib/format';
import Skeleton from '../Skeleton';

// The spreadsheet's recent activity log (who did what).
export default function ActivityModal({ spreadsheetId, headers, onClose }) {
  const [activity, setActivity] = useState(null);

  useEffect(() => {
    fetch(`/api/spreadsheets/${spreadsheetId}/activity`, { headers })
      .then((res) => res.json())
      .then((data) => setActivity(Array.isArray(data) ? data : []))
      .catch(() => setActivity([]));
  }, [spreadsheetId, headers]);

  const muted = { color: 'var(--text-muted)', fontSize: 12.5 };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal modal-wide" onClick={(e) => e.stopPropagation()}>
        <h2>Activity</h2>
        {activity === null ? (
          <Skeleton kind="list" />
        ) : activity.length === 0 ? (
          <p style={muted}>No activity yet.</p>
        ) : (
          <div className="activity-list">
            {activity.map((a) => (
              <div key={a.id} className="activity-item">
                <div className="activity-avatar">{(a.username || '?').charAt(0).toUpperCase()}</div>
                <div className="activity-body">
                  <p>
                    <strong>{a.username || 'Unknown'}</strong>{' '}
                    <span className="activity-action">{a.action.replace(/_/g, ' ')}</span>
                    {a.detail && <span className="activity-detail"> — {a.detail}</span>}
                  </p>
                  <span className="activity-time">{formatTime(a.created_at)}</span>
                </div>
              </div>
            ))}
          </div>
        )}
        <div className="modal-actions">
          <button className="btn btn-secondary" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}
