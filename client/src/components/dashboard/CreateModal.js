import React, { useState } from 'react';
import CampaignSelect from '../CampaignSelect';

// New empty spreadsheet: admins create it for a campaign; agents create a
// private file of their own (optionally tagged with one of their campaigns).
// To start from an existing spreadsheet, use Duplicate on its card.
export default function CreateModal({ isAdmin, headers, onCreated, onClose }) {
  const [campaignId, setCampaignId] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState('');
  const needsCampaign = isAdmin && !campaignId;

  const create = async (e) => {
    e.preventDefault();
    if (!name.trim() || needsCampaign) return;
    setError('');
    try {
      const res = await fetch('/api/spreadsheets', {
        method: 'POST',
        headers,
        body: JSON.stringify({ name, description, campaign_id: campaignId ? Number(campaignId) : null }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Create failed.');
      onCreated(data, `Created "${data.name}".`);
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>New Spreadsheet</h2>
        {!isAdmin && <p className="modal-subtitle">Only you and admins can see files you create.</p>}
        {error && <div className="error-msg">{error}</div>}
        <form onSubmit={create}>
          <div className="form-group">
            <label>Name</label>
            <input type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="Spreadsheet name" required autoFocus />
          </div>
          <div className="form-group">
            <label>Description</label>
            <input type="text" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Optional description" />
          </div>
          <CampaignSelect headers={headers} value={campaignId} onChange={setCampaignId} required={isAdmin} />
          <div className="modal-actions">
            <button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn btn-primary" style={{ width: 'auto' }} disabled={needsCampaign}>Create</button>
          </div>
        </form>
      </div>
    </div>
  );
}
