import React, { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../AuthContext';
import Logo from '../components/Logo';
import AccountMenu from '../components/AccountMenu';
import UploadModal from '../components/dashboard/UploadModal';
import CreateModal from '../components/dashboard/CreateModal';
import { Upload, Plus, Trash2, Copy, Settings, FolderOpen } from 'lucide-react';

function EmptyState({ title, text }) {
  return (
    <div className="empty-state">
      <div className="empty-icon"><FolderOpen size={36} strokeWidth={1.2} /></div>
      <h3>{title}</h3>
      <p>{text}</p>
    </div>
  );
}

export default function Dashboard() {
  const { user, token } = useAuth();
  const navigate = useNavigate();
  const isAdmin = user.role === 'admin';
  // Last list cached per user so reopening the dashboard renders instantly;
  // the fetch below still refreshes it.
  const cacheKey = `ss_dash_${user.id}`;
  const [spreadsheets, setSpreadsheets] = useState(() => {
    try {
      const parsed = JSON.parse(sessionStorage.getItem(cacheKey));
      return Array.isArray(parsed) ? parsed : [];
    } catch (err) {
      return [];
    }
  });
  const [loading, setLoading] = useState(spreadsheets.length === 0);
  const [modal, setModal] = useState(null); // 'upload' | 'create'
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [activeTab, setActiveTab] = useState('campaign');

  const headers = useMemo(() => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }), [token]);

  useEffect(() => {
    fetch('/api/spreadsheets', { headers })
      .then((res) => res.json())
      .then((data) => setSpreadsheets(Array.isArray(data) ? data : []))
      .catch(() => setError('Failed to load spreadsheets.'))
      .finally(() => setLoading(false));
  }, [headers]);

  useEffect(() => {
    if (loading) return;
    try {
      sessionStorage.setItem(cacheKey, JSON.stringify(spreadsheets));
    } catch (err) {
      // storage full/unavailable — cache is best-effort only
    }
  }, [spreadsheets, loading, cacheKey]);

  const added = (sheet, message) => {
    setSpreadsheets((prev) => [sheet, ...prev]);
    setModal(null);
    setError('');
    setSuccess(message);
  };

  const deleteSpreadsheet = async (e, id) => {
    e.stopPropagation();
    if (!window.confirm('Delete this spreadsheet?')) return;
    const res = await fetch(`/api/spreadsheets/${id}`, { method: 'DELETE', headers }).catch(() => null);
    if (res && res.ok) setSpreadsheets((prev) => prev.filter((s) => s.id !== id));
    else setError('Delete failed.');
  };

  const duplicateSpreadsheet = async (e, id) => {
    e.stopPropagation();
    if (!window.confirm('Duplicate this spreadsheet (with all its tabs and data)?')) return;
    try {
      const res = await fetch(`/api/spreadsheets/${id}/duplicate`, { method: 'POST', headers });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Duplicate failed.');
      added(data, `Duplicated as "${data.name}".`);
    } catch (err) {
      setError(err.message);
    }
  };

  const renderCard = (sheet) => (
    <div key={sheet.id} className="spreadsheet-card" onClick={() => navigate(`/spreadsheet/${sheet.id}`)}>
      <div className="card-title-row">
        <h3>{sheet.name}</h3>
        {sheet.is_compiled && <span className="compiled-badge" title="Compiled from all user uploads">All Uploads</span>}
      </div>
      {sheet.campaign_name && <span className="campaign-badge" title="Campaign">{sheet.campaign_name}</span>}
      <p>{sheet.description || 'No description'}</p>
      <div className="spreadsheet-meta">
        <span>By {sheet.created_by === user.id ? 'you' : sheet.creator_full_name || sheet.creator_name || 'Unknown'}</span>
        <span>{new Date(sheet.updated_at).toLocaleDateString()}</span>
      </div>
      <div className="card-actions">
        <button className="btn btn-sm btn-secondary" onClick={(e) => duplicateSpreadsheet(e, sheet.id)} title="Duplicate with all tabs and data">
          <Copy size={13} /> Duplicate
        </button>
        {(isAdmin || sheet.created_by === user.id) && (
          <button className="btn btn-sm btn-danger" onClick={(e) => deleteSpreadsheet(e, sheet.id)}>
            <Trash2 size={13} /> Delete
          </button>
        )}
      </div>
    </div>
  );

  const grid = (list) => <div className="spreadsheet-grid">{list.map(renderCard)}</div>;

  // Campaign files = spreadsheets admins made for campaigns; the other tab is
  // agents' own files (for an agent: theirs; for an admin: every agent's).
  const agentMade = (s) => s.creator_role === 'agent';
  const campaignSheets = spreadsheets.filter((s) => !agentMade(s));
  const agentSheets = spreadsheets.filter(agentMade);
  const tab = (key, label, count) => (
    <button className={`tab-btn${activeTab === key ? ' active' : ''}`} role="tab" aria-selected={activeTab === key} onClick={() => setActiveTab(key)}>
      {label}
      {count > 0 && <span className="tab-count">{count}</span>}
    </button>
  );

  let content;
  if (loading) {
    content = (
      <div className="spreadsheet-grid">
        {[1, 2, 3].map((i) => (
          <div key={i} className="spreadsheet-card skeleton-card">
            <div className="skeleton-line skeleton-title" />
            <div className="skeleton-line skeleton-sub" />
            <div className="skeleton-meta">
              <div className="skeleton-line skeleton-meta-line" />
              <div className="skeleton-line skeleton-meta-line short" />
            </div>
          </div>
        ))}
      </div>
    );
  } else {
    const ownLabel = isAdmin ? 'Agent files' : 'My files';
    content = (
      <>
        <div className="dashboard-tabs" role="tablist">
          {tab('campaign', 'Campaign files', campaignSheets.length)}
          {tab('own', ownLabel, agentSheets.length)}
        </div>
        {activeTab === 'campaign'
          ? (campaignSheets.length
            ? grid(campaignSheets)
            : <EmptyState
                title="No campaign files yet"
                text={isAdmin ? 'Upload or create a spreadsheet for a campaign to get started.' : "You're not in a campaign with files yet. Ask an admin to add you."}
              />)
          : (agentSheets.length
            ? grid(agentSheets)
            : <EmptyState
                title={isAdmin ? 'No agent files yet' : 'No files of your own yet'}
                text={isAdmin ? "Files agents create or upload for themselves appear here." : 'Create or upload a file — only you (and admins) can see it.'}
              />)}
      </>
    );
  }

  return (
    <div>
      <nav className="navbar">
        <div className="navbar-brand">
          <span className="logo-mark"><Logo size={22} /></span>
          Spreadsheet
        </div>
        <div className="navbar-right">
          {isAdmin && (
            <button className="btn btn-sm btn-secondary" onClick={() => navigate('/admin')}>
              <Settings size={14} /> Admin Panel
            </button>
          )}
          <AccountMenu />
        </div>
      </nav>

      <div className="dashboard">
        <div className="dashboard-header">
          <div>
            <h1>Spreadsheets</h1>
            <p className="page-subtitle">
              {isAdmin
                ? 'Upload lead lists for your campaigns, and see every agent\'s files.'
                : 'Work your campaign files, or keep private files of your own.'}
            </p>
          </div>
          <div style={{ display: 'flex', gap: 10 }}>
            <button className="btn btn-secondary" onClick={() => setModal('upload')}>
              <Upload size={15} /> Upload
            </button>
            <button className="btn btn-primary" onClick={() => setModal('create')}>
              <Plus size={15} /> New Spreadsheet
            </button>
          </div>
        </div>

        {error && <div className="error-msg">{error}</div>}
        {success && <div className="success-msg">{success}</div>}
        {content}
      </div>

      {modal === 'upload' && <UploadModal isAdmin={isAdmin} headers={headers} onDone={added} onClose={() => setModal(null)} />}
      {modal === 'create' && <CreateModal isAdmin={isAdmin} headers={headers} onCreated={added} onClose={() => setModal(null)} />}
    </div>
  );
}
