import React, { useState, useEffect } from 'react';

// Campaign picker for new/uploaded spreadsheets. Admins must choose one;
// agents can leave it empty to make a private file of their own.
export default function CampaignSelect({ headers, value, onChange, required }) {
  const [campaigns, setCampaigns] = useState(null);

  useEffect(() => {
    fetch('/api/campaigns', { headers })
      .then((res) => res.json())
      .then((data) => setCampaigns(Array.isArray(data) ? data : []))
      .catch(() => setCampaigns([]));
  }, [headers]);

  if (required && campaigns && campaigns.length === 0) {
    return (
      <div className="form-group">
        <label>Campaign</label>
        <p className="error-msg" style={{ margin: 0 }}>No campaigns yet — create one in Admin → Campaigns first.</p>
      </div>
    );
  }

  return (
    <div className="form-group">
      <label>Campaign{required ? '' : ' (optional)'}</label>
      <select value={value} onChange={(e) => onChange(e.target.value)} required={required} disabled={!campaigns}>
        <option value="">{!campaigns ? 'Loading…' : required ? 'Choose a campaign…' : 'None — just for me'}</option>
        {Object.entries((campaigns || []).reduce((g, c) => {
          const client = c.name.trim().split(' ')[0].toUpperCase();
          (g[client] = g[client] || []).push(c);
          return g;
        }, {})).map(([client, list]) => (
          <optgroup key={client} label={client}>
            {list.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </optgroup>
        ))}
      </select>
    </div>
  );
}
