import React, { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../AuthContext';
import Logo from '../components/Logo';
import AccountMenu from '../components/AccountMenu';
import AgentReports from '../components/AgentReports';
import ExtractReport from '../components/ExtractReport';
import CallColumnsSettings from '../components/admin/CallColumnsSettings';
import UsersTab from '../components/admin/UsersTab';
import SpreadsheetsTab from '../components/admin/SpreadsheetsTab';
import DropdownsTab from '../components/admin/DropdownsTab';
import CampaignsTab from '../components/admin/CampaignsTab';
import ActivityTab from '../components/admin/ActivityTab';
import LiveFloor from '../components/admin/LiveFloor';
import DoNotCallSettings from '../components/admin/DoNotCallSettings';
import { connectSocket } from '../lib/socket';
import { LayoutDashboard, FileSpreadsheet, Users, ListChecks, Activity, Server, Megaphone, Radio, BarChart3, ShieldOff } from 'lucide-react';

// Left menu, in groups.
const TABS = [
  { key: 'users', label: 'Users', icon: Users, group: 'People' },
  { key: 'campaigns', label: 'Campaigns', icon: Megaphone, group: 'People' },
  { key: 'spreadsheets', label: 'Spreadsheets', icon: FileSpreadsheet, group: 'Data' },
  { key: 'dropdowns', label: 'Dropdowns', icon: ListChecks, group: 'Data' },
  { key: 'calls', label: 'Call Settings', icon: Server, group: 'Calling' },
  { key: 'dnc', label: 'Do Not Call', icon: ShieldOff, group: 'Calling' },
  { key: 'live', label: 'Live Floor', icon: Radio, group: 'Calling' },
  { key: 'reports', label: 'Reports', icon: BarChart3, group: 'Insights' },
  { key: 'activity', label: 'Activity', icon: Activity, group: 'Insights' },
];
const GROUPS = [...new Set(TABS.map((t) => t.group))];
const TAB_KEY = 'admin-tab';

// Someone counts as "actively editing" for this long after their last change.
const ACTIVE_MS = 2 * 60 * 1000;

export default function AdminPanel() {
  const { user, token } = useAuth();
  const navigate = useNavigate();
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [spreadsheets, setSpreadsheets] = useState([]);
  const [campaigns, setCampaigns] = useState([]);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [activeTab, setActiveTabState] = useState(() => {
    try { return sessionStorage.getItem(TAB_KEY) || 'users'; } catch (e) { return 'users'; }
  });
  const setActiveTab = (key) => {
    setActiveTabState(key);
    try { sessionStorage.setItem(TAB_KEY, key); } catch (e) { /* storage off */ }
  };
  const [reportView, setReportView] = useState('calls'); // Reports: 'calls' | 'extract'
  const [liveActivity, setLiveActivity] = useState([]); // newest first, max 50
  const [, setTick] = useState(0); // re-evaluates "actively editing" over time

  // Stable across renders: children use it as an effect dependency.
  const headers = useMemo(() => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }), [token]);

  useEffect(() => {
    loadUsers();
    loadSpreadsheets();
    loadCampaigns();
  }, [headers]);

  function loadUsers() {
    fetch('/api/auth/users', { headers })
      .then((res) => res.json())
      .then((data) => setUsers(Array.isArray(data) ? data : []))
      .catch(() => setError('Failed to load users.'))
      .finally(() => setLoading(false));
  }

  function loadSpreadsheets() {
    fetch('/api/spreadsheets', { headers }) // admins get every spreadsheet
      .then((res) => res.json())
      .then((data) => setSpreadsheets(Array.isArray(data) ? data : []))
      .catch(() => setError('Failed to load spreadsheets.'));
  }

  function loadCampaigns() {
    fetch('/api/campaigns', { headers })
      .then((res) => res.json())
      .then((data) => setCampaigns(Array.isArray(data) ? data : []))
      .catch(() => {});
  }

  const changeCampaign = async (sheet, campaignId) => {
    setError('');
    const res = await fetch(`/api/spreadsheets/${sheet.id}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ campaign_id: campaignId ? Number(campaignId) : null }),
    });
    if (!res.ok) {
      setError((await res.json().catch(() => ({}))).error || 'Failed to change campaign.');
      return;
    }
    const campaign = campaigns.find((c) => String(c.id) === String(campaignId));
    setSpreadsheets((prev) => prev.map((s) => (s.id === sheet.id
      ? { ...s, campaign_id: campaign ? campaign.id : null, campaign_name: campaign ? campaign.name : null }
      : s)));
    loadCampaigns(); // spreadsheet counts changed
  };

  // Live edits from every spreadsheet. Updates the list in place — with 100
  // people editing, refetching on every change would flood the server.
  useEffect(() => {
    const socket = connectSocket(token);
    socket.on('spreadsheet-changed', (data) => {
      setLiveActivity((prev) => [{ id: `${Date.now()}-${Math.random()}`, ...data, cellRef: data.cellRef || null }, ...prev].slice(0, 50));
      setSpreadsheets((prev) => prev.map((s) => (s.id === data.spreadsheetId ? { ...s, updated_at: data.timestamp } : s)));
    });
    const timer = setInterval(() => setTick((t) => t + 1), 30000);
    return () => {
      clearInterval(timer);
      socket.disconnect();
    };
  }, [token]);

  const activeEditors = (spreadsheetId) => {
    const since = Date.now() - ACTIVE_MS;
    return [...new Set(liveActivity
      .filter((a) => a.spreadsheetId === spreadsheetId && new Date(a.timestamp).getTime() > since)
      .map((a) => a.user))];
  };
  // Ctrl/Cmd+click or middle-click opens it in a new browser tab.
  const openSheet = (id, e) => {
    if (e && (e.ctrlKey || e.metaKey || e.button === 1)) window.open(`/spreadsheet/${id}`, '_blank', 'noopener');
    else navigate(`/spreadsheet/${id}`);
  };
  const messages = { setError, setSuccess };

  return (
    <div>
      <nav className="navbar">
        <div className="navbar-brand" style={{ cursor: 'pointer' }} onClick={() => navigate('/')}>
          <span className="logo-mark"><Logo size={22} /></span>
          Spreadsheet
        </div>
        <div className="navbar-right">
          <button className="btn btn-sm btn-secondary" onClick={() => navigate('/')}>
            <LayoutDashboard size={14} /> Dashboard
          </button>
          <AccountMenu />
        </div>
      </nav>

      <div className="admin-panel">
        <div className="admin-layout">
          <nav className="admin-nav" aria-label="Admin sections">
            {GROUPS.map((g) => (
              <div key={g} className="admin-nav-group">
                <div className="admin-nav-title">{g}</div>
                {TABS.filter((t) => t.group === g).map((t) => (
                  <button
                    key={t.key}
                    className={`admin-nav-link${activeTab === t.key ? ' active' : ''}`}
                    aria-current={activeTab === t.key ? 'page' : undefined}
                    onClick={() => setActiveTab(t.key)}
                  >
                    <t.icon size={15} /> {t.label}
                  </button>
                ))}
              </div>
            ))}
          </nav>

          <main className="admin-main">
        {error && <div className="error-msg">{error}</div>}
        {success && <div className="success-msg">{success}</div>}

        {activeTab === 'users' && (
          <UsersTab
            users={users}
            setUsers={setUsers}
            currentUser={user}
            headers={headers}
            loading={loading}
            {...messages}
          />
        )}
        {activeTab === 'campaigns' && (
          <CampaignsTab
            headers={headers}
            agents={users.filter((u) => u.role === 'agent')}
            onChanged={() => { loadCampaigns(); loadSpreadsheets(); loadUsers(); }}
            {...messages}
          />
        )}
        {activeTab === 'spreadsheets' && (
          <SpreadsheetsTab
            spreadsheets={spreadsheets}
            campaigns={campaigns}
            onChangeCampaign={changeCampaign}
            activeEditors={activeEditors}
            lastActivity={(id) => liveActivity.find((a) => a.spreadsheetId === id)}
            onOpen={openSheet}
          />
        )}
        {activeTab === 'dropdowns' && <DropdownsTab headers={headers} />}
        {activeTab === 'calls' && (
          <div className="admin-tab-body">
            <CallColumnsSettings headers={headers} />
          </div>
        )}
        {activeTab === 'dnc' && (
          <div className="admin-tab-body">
            <DoNotCallSettings headers={headers} />
          </div>
        )}
        {activeTab === 'live' && <LiveFloor headers={headers} />}
        {activeTab === 'reports' && (
          <div className="admin-tab-body">
            <section className="admin-section">
              <h2>Reports</h2>
              <div className="dashboard-tabs" role="tablist">
                <button className={`tab-btn${reportView === 'calls' ? ' active' : ''}`} role="tab" aria-selected={reportView === 'calls'} onClick={() => setReportView('calls')}>Call reports</button>
                <button className={`tab-btn${reportView === 'extract' ? ' active' : ''}`} role="tab" aria-selected={reportView === 'extract'} onClick={() => setReportView('extract')}>Extract to Excel</button>
              </div>
              {reportView === 'calls' ? (
                <>
                  <p className="page-subtitle">Answer rates, talk time and campaign activity from saved call logs.</p>
                  <AgentReports headers={headers} />
                </>
              ) : <ExtractReport headers={headers} />}
            </section>
          </div>
        )}
        {activeTab === 'activity' && <ActivityTab entries={liveActivity} spreadsheets={spreadsheets} users={users} headers={headers} onOpen={openSheet} />}
          </main>
        </div>
      </div>

    </div>
  );
}
