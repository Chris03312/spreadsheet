import React, { useState } from 'react';
import { cellRef, formatTime } from '../../lib/format';

// Lists the sheet's comments; commenters can add one on `cell` and delete their own.
export default function CommentsModal({ comments, cell, canComment, user, onAdd, onDelete, onJump, onClose }) {
  const [text, setText] = useState('');

  const submit = async (e) => {
    e.preventDefault();
    if (!text.trim() || !cell) return;
    if (await onAdd(text.trim())) setText('');
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal modal-wide" onClick={(e) => e.stopPropagation()}>
        <h2>Comments</h2>

        {canComment && (
          <form onSubmit={submit} className="comment-form">
            <div className="form-group" style={{ marginBottom: 10 }}>
              <label>{cell ? `Comment on ${cellRef(cell.row, cell.col)}` : 'Add a comment'}</label>
              <input type="text" value={text} onChange={(e) => setText(e.target.value)} placeholder="Type a comment…" autoFocus />
            </div>
            <button type="submit" className="btn btn-primary btn-sm" style={{ width: 'auto' }} disabled={!text.trim()}>
              Add Comment
            </button>
          </form>
        )}

        <div className="comment-list">
          {comments.length === 0 && (
            <p style={{ color: 'var(--text-muted)', fontSize: 13.5, padding: '10px 0' }}>No comments yet.</p>
          )}
          {comments.map((c) => (
            <div key={c.id} className="comment-item">
              <div className="comment-body">
                <div className="comment-meta">
                  <strong>{c.username || 'Unknown'}</strong>
                  <span>{formatTime(c.created_at)}</span>
                  <button className="comment-jump" onClick={() => onJump(c)} title="Go to cell">
                    {cellRef(c.row_index, c.col_index)}
                  </button>
                </div>
                <p className="comment-text">{c.comment}</p>
              </div>
              {(user.role === 'admin' || c.user_id === user.id) && (
                <button className="btn btn-sm btn-danger" onClick={() => onDelete(c)}>Delete</button>
              )}
            </div>
          ))}
        </div>

        <div className="modal-actions">
          <button className="btn btn-secondary" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}
