import React, { useState, useEffect, useMemo } from 'react';
import { SoftphoneDock } from '../components/SoftphoneHost';
import { useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '../AuthContext';
import Logo from '../components/Logo';
import AccountMenu from '../components/AccountMenu';
import UploadModal from '../components/dashboard/UploadModal';
import { startServerJob, onTaskDone } from '../lib/backgroundTasks';
import { useConfirm, usePrompt } from '../components/ConfirmDialog';
import { Upload, Plus, Trash2, Settings, FolderOpen, Search, Loader2, MoreVertical } from 'lucide-react';
import GridContextMenu from '../components/sheet/GridContextMenu';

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
  const [modal, setModal] = useState(null); // 'upload'
  const [actionMenu, setActionMenu] = useState(null); // { x, y, items } of a file's ⋮ menu
  const [creating, setCreating] = useState(false);
  const confirm = useConfirm();
  const prompt = usePrompt();
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  // Sent here because the spreadsheet you had open was moved to the Trash.
  const location = useLocation();
  const notice = location.state && location.state.notice;
  useEffect(() => {
    if (!notice) return;
    setError(notice);
    window.history.replaceState({}, ''); // a reload shouldn't show it again
  }, [notice]);
  const [activeTab, setActiveTab] = useState('campaign'); // admin: a campaign name or 'own'
  const [search, setSearch] = useState('');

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

  // Imports and duplicates finish in the background: add the new spreadsheet.
  useEffect(() => onTaskDone((result) => {
    const sheet = result && result.spreadsheet;
    if (sheet) setSpreadsheets((prev) => [sheet, ...prev.filter((s) => s.id !== sheet.id)]);
  }), []);

  const startedInBackground = (message) => {
    setModal(null);
    setError('');
    setSuccess(message);
  };

  const createBlank = async () => {
    if (creating) return;
    setCreating(true);
    setError('');
    setSuccess('');
    try {
      const res = await fetch('/api/spreadsheets', {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: 'Untitled' }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not create a spreadsheet.');
      setSpreadsheets((prev) => [data, ...prev.filter((s) => s.id !== data.id)]);
      open(data); // straight into the new file
    } catch (err) {
      setError(err.message);
    } finally {
      setCreating(false);
    }
  };

  const deleteSpreadsheet = async (e, id) => {
    e.stopPropagation();
    const sheet = spreadsheets.find((s) => s.id === id);
    const ok = await confirm({
      title: 'Move to trash?',
      message: `“${sheet ? sheet.name : 'This spreadsheet'}” will be moved to Trash. You can restore it from the Trash page.`,
      confirmLabel: 'Move to trash',
      danger: true,
    });
    if (!ok) return;
    const res = await fetch(`/api/spreadsheets/${id}`, { method: 'DELETE', headers }).catch(() => null);
    if (res && res.ok) {
      setSpreadsheets((prev) => prev.filter((s) => s.id !== id));
      setSuccess(`Moved “${sheet ? sheet.name : 'spreadsheet'}” to Trash.`);
    } else setError('Could not move it to Trash.');
  };

  // Agents rename their own files; admins any (the server checks too).
  const renameSpreadsheet = async (e, sheet) => {
    e.stopPropagation();
    const name = await prompt({
      title: 'Rename spreadsheet',
      inputLabel: 'Spreadsheet name',
      defaultValue: sheet.name,
      confirmLabel: 'Rename',
    });
    if (!name || !name.trim() || name.trim() === sheet.name) return;
    const res = await fetch(`/api/spreadsheets/${sheet.id}`, { method: 'PUT', headers, body: JSON.stringify({ name: name.trim() }) }).catch(() => null);
    const data = res ? await res.json().catch(() => ({})) : {};
    if (res && res.ok) {
      setSpreadsheets((prev) => prev.map((s) => (s.id === sheet.id ? { ...s, ...data } : s)));
      setSuccess(`Renamed to “${data.name}”.`);
    } else setError(data.error || 'Rename failed.');
  };

  const duplicateSpreadsheet = async (e, id) => {
    e.stopPropagation();
    const original = spreadsheets.find((s) => s.id === id);
    const ok = await confirm({
      title: 'Duplicate spreadsheet?',
      message: `“${original ? original.name : 'This spreadsheet'}” and all of its tabs and data will be copied.`,
      confirmLabel: 'Duplicate',
    });
    if (!ok) return;
    startServerJob({
      label: `Duplicate "${original ? original.name : 'spreadsheet'}"`,
      request: () => fetch(`/api/spreadsheets/${id}/duplicate`, { method: 'POST', headers }),
      describe: ({ spreadsheet }) => `Duplicated as "${spreadsheet.name}".`,
    });
    startedInBackground('Duplicating in the background. You can keep working.');
  };

  // Ctrl/Cmd+click or middle-click opens it in a new browser tab.
  const open = (sheet, e) => {
    if (e && (e.ctrlKey || e.metaKey || e.button === 1)) window.open(`/spreadsheet/${sheet.id}`, '_blank', 'noopener');
    else navigate(`/spreadsheet/${sheet.id}`);
  };
  const byName = (s) => !search.trim() || s.name.toLowerCase().includes(search.trim().toLowerCase());
  const edited = (sheet) => new Date(sheet.updated_at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const owner = (sheet) => (sheet.created_by === user.id ? 'you' : sheet.creator_full_name || sheet.creator_name || 'Unknown');
  const campaignOf = (s) => s.campaign_name || 'No campaign';

  // One ⋮ button per file; its actions sit in a menu so nothing happens on a single stray click.
  const noBubble = { stopPropagation() {} }; // the menu is outside the row, nothing to stop
  const actions = (sheet) => (
    <div className="file-actions">
      <button
        className="btn btn-sm btn-secondary"
        title="Actions"
        aria-label={`Actions for ${sheet.name}`}
        aria-haspopup="menu"
        onClick={(e) => {
          e.stopPropagation();
          const r = e.currentTarget.getBoundingClientRect();
          setActionMenu({
            x: r.right - 200,
            y: r.bottom + 4,
            items: [
              { label: 'Rename', onClick: () => renameSpreadsheet(noBubble, sheet) },
              { label: 'Duplicate', onClick: () => duplicateSpreadsheet(noBubble, sheet.id) },
              'sep',
              { label: 'Move to trash', onClick: () => deleteSpreadsheet(noBubble, sheet.id), danger: true },
            ],
          });
        }}
      >
        <MoreVertical size={14} />
      </button>
    </div>
  );

  // Campaign files = spreadsheets admins made for campaigns; "own" files are
  // agents' (for an agent: theirs; for an admin: every agent's).
  const agentMade = (s) => s.creator_role === 'agent';
  const campaignSheets = spreadsheets.filter((s) => !agentMade(s));
  const agentSheets = spreadsheets.filter(agentMade);
  const campaigns = [...new Set(campaignSheets.map(campaignOf))].sort();
  const inCampaign = (c) => campaignSheets.filter((s) => campaignOf(s) === c);

  let content;
  if (loading) {
    content = (
      <div className="file-list">
        {[1, 2, 3].map((i) => <div key={i} className="spreadsheet-card skeleton-card"><div className="skeleton-line skeleton-title" /></div>)}
      </div>
    );
  } else {
    // Campaigns on the left, the chosen list as a table (full file names wrap).
    // Admins: every campaign plus all agents' own files; agents: their campaigns plus their own files.
    const ownLabel = isAdmin ? 'Agent files' : 'My files';
    const view = activeTab === 'campaign' ? (campaigns[0] || 'own') : activeTab;
    const list = (view === 'own' ? agentSheets : inCampaign(view)).filter(byName);
    const side = (key, label, count) => (
      <button key={key} className={`dash-side-link${view === key ? ' active' : ''}`} onClick={() => setActiveTab(key)} aria-current={view === key ? 'page' : undefined}>
        <span>{label}</span><span className="dash-side-count">{count}</span>
      </button>
    );
    let empty;
    if (search) empty = { title: 'Nothing matches your search', text: 'Try another name.' };
    else if (view === 'own') empty = isAdmin
      ? { title: 'No agent files yet', text: 'Files agents create or upload for themselves appear here.' }
      : { title: 'No files of your own yet', text: campaigns.length ? 'Create one with New Spreadsheet.' : "You're not in a campaign with files yet. Ask an admin to add you, or create a file of your own." };
    else empty = { title: 'No files in this campaign yet', text: isAdmin ? 'Upload or create a spreadsheet to get started.' : 'Your admin has not added files here yet.' };
    content = (
      <div className="dash-layout">
          <nav className="dash-side" aria-label="Campaigns">
            <div className="dash-side-title">Campaigns</div>
            {campaigns.map((c) => side(c, c, inCampaign(c).length))}
            {!campaigns.length && <div className="dash-side-empty">None yet</div>}
            <div className="dash-side-sep" />
            {side('own', ownLabel, agentSheets.length)}
            <div className="dash-side-sep" />
            <button className="dash-side-link" onClick={() => navigate('/trash')}>
              <span>Trash</span>
            </button>
          </nav>
          <div className="dash-main">
            <h2 className="dash-list-title">{view === 'own' ? ownLabel : view}</h2>
            {list.length ? (
              <div className="admin-table-wrap">
                <table className="file-table">
                  <thead><tr><th>Name</th><th>Created by</th><th>Last edited</th><th aria-label="Actions" /></tr></thead>
                  <tbody>
                    {list.map((sheet) => (
                      <tr key={sheet.id} onClick={(e) => open(sheet, e)} onAuxClick={(e) => { if (e.button === 1) open(sheet, e); }}>
                        <td>
                          <button className="file-name" onClick={(e) => { e.stopPropagation(); open(sheet, e); }}>{sheet.name}</button>
                          {sheet.is_compiled && <span className="compiled-badge" title="Compiled from all user uploads">All Uploads</span>}
                        </td>
                        <td className="muted">{owner(sheet)}</td>
                        <td className="muted">{edited(sheet)}</td>
                        <td>{(isAdmin || sheet.created_by === user.id) && actions(sheet)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyState title={empty.title} text={empty.text} />
            )}
          </div>
        </div>
    );
  }

  return (
    <div>
      {actionMenu && <GridContextMenu x={actionMenu.x} y={actionMenu.y} items={actionMenu.items} onClose={() => setActionMenu(null)} />}
      <nav className="navbar">
        <div className="navbar-brand">
          <span className="logo-mark"><Logo size={22} /></span>
          Spreadsheet
        </div>
        <div className="navbar-right">
          <SoftphoneDock />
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
          <div className="dash-header-actions">
            <label className="dash-search">
              <Search size={15} aria-hidden="true" />
              <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search spreadsheets…" aria-label="Search spreadsheets" />
            </label>
            {isAdmin && (user.can || {}).manage_sheets !== false && (
              <button className="btn btn-secondary" onClick={() => setModal('upload')}>
                <Upload size={15} /> Upload
              </button>
            )}
            <button className="btn btn-primary" onClick={createBlank} disabled={creating}>
              {creating ? <Loader2 size={15} className="spin" /> : <Plus size={15} />} New Spreadsheet
            </button>
          </div>
        </div>

        {error && <div className="error-msg">{error}</div>}
        {success && <div className="success-msg">{success}</div>}
        {content}
      </div>

      {modal === 'upload' && <UploadModal isAdmin={isAdmin} headers={headers} onStarted={startedInBackground} onClose={() => setModal(null)} />}
    </div>
  );
}
