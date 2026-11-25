import React, { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../AuthContext';
import Logo from '../components/Logo';
import AccountMenu from '../components/AccountMenu';
import AgentReports from '../components/AgentReports';
import CallColumnsSettings from '../components/admin/CallColumnsSettings';
import UsersTab from '../components/admin/UsersTab';
import SpreadsheetsTab from '../components/admin/SpreadsheetsTab';
import DropdownsTab from '../components/admin/DropdownsTab';
import CampaignsTab from '../components/admin/CampaignsTab';
import ActivityTab from '../components/admin/ActivityTab';
import LiveFloor from '../components/admin/LiveFloor';
import DoNotCallSettings from '../components/admin/DoNotCallSettings';
import { connectSocket } from '../lib/socket';
import { LayoutDashboard, FileSpreadsheet, Users, ListChecks, Activity, Server, Megaphone, Radio, BarChart3 } from 'lucide-react';

const TABS = [
  { key: 'users', label: 'Users', icon: Users },
  { key: 'campaigns', label: 'Campaigns', icon: Megaphone },
  { key: 'spreadsheets', label: 'Spreadsheets', icon: FileSpreadsheet },
  { key: 'dropdowns', label: 'Dropdowns', icon: ListChecks },
  { key: 'calls', label: 'Call Settings', icon: Server },
  { key: 'live', label: 'Live Floor', icon: Radio },
  { key: 'reports', label: 'Reports', icon: BarChart3 },
  { key: 'activity', label: 'Activity', icon: Activity },
];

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
  const [activeTab, setActiveTab] = useState('users');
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
  const activeCount = spreadsheets.filter((s) => activeEditors(s.id).length > 0).length;
  const openSheet = (id) => navigate(`/spreadsheet/${id}`);
  const messages = { setError, setSuccess };

  const stats = [
    ['users', Users, users.length, 'Users'],
    ['sheets', FileSpreadsheet, spreadsheets.length, 'Spreadsheets'],
    ['live', Activity, activeCount, 'Actively Edited'],
  ];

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
        <div className="admin-page-header">
          <div>
            <h1>Admin Panel</h1>
            <p className="page-subtitle">Manage users, spreadsheets, and call settings.</p>
          </div>
          <button className="btn btn-secondary" onClick={() => navigate('/')}>
            <LayoutDashboard size={15} /> Back to Dashboard
          </button>
        </div>

        {error && <div className="error-msg">{error}</div>}
        {success && <div className="success-msg">{success}</div>}

        <div className="admin-stats">
          {stats.map(([cls, Icon, value, label]) => (
            <div key={cls} className="admin-stat">
              <span className={`admin-stat-icon ${cls}`}><Icon size={18} /></span>
              <div className="admin-stat-body">
                <span className="admin-stat-value">{value}</span>
                <span className="admin-stat-label">{label}</span>
              </div>
            </div>
          ))}
        </div>

        <div className="admin-tabs" role="tablist">
          {TABS.map((t) => (
            <button
              key={t.key}
              role="tab"
              aria-selected={activeTab === t.key}
              className={`admin-tab${activeTab === t.key ? ' active' : ''}`}
              onClick={() => setActiveTab(t.key)}
            >
              <t.icon size={15} /> {t.label}
            </button>
          ))}
        </div>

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
            <section className="admin-section">
              <h2>Call Settings</h2>
              <p className="page-subtitle">Choose which spreadsheet columns the softphone reads and fills. Agents connect their own CallGate phone in the softphone's settings.</p>
              <CallColumnsSettings headers={headers} />
              <DoNotCallSettings headers={headers} />
            </section>
          </div>
        )}
        {activeTab === 'live' && <LiveFloor headers={headers} />}
        {activeTab === 'reports' && (
          <div className="admin-tab-body">
            <section className="admin-section">
              <h2>Call Reports</h2>
              <p className="page-subtitle">Answer rates, talk time and campaign activity from saved call logs.</p>
              <AgentReports headers={headers} />
            </section>
          </div>
        )}
        {activeTab === 'activity' && <ActivityTab entries={liveActivity} spreadsheets={spreadsheets} onOpen={openSheet} />}
      </div>

    </div>
  );
}
