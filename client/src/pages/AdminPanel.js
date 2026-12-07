import React, { useState, useEffect, useMemo } from 'react';
import { SoftphoneDock } from '../components/SoftphoneHost';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../AuthContext';
import Logo from '../components/Logo';
import AccountMenu from '../components/AccountMenu';
import ExtractReport from '../components/ExtractReport';
import CallColumnsSettings from '../components/admin/CallColumnsSettings';
import TimezoneSettings from '../components/admin/TimezoneSettings';
import SoftphoneSwitches from '../components/admin/SoftphoneSwitches';
import UsersTab from '../components/admin/UsersTab';
import AgentDistribution from '../components/admin/AgentDistribution';
import DropdownsTab from '../components/admin/DropdownsTab';
import SmsTemplatesTab from '../components/admin/SmsTemplatesTab';
import SmsSettingsTab from '../components/admin/SmsSettingsTab';
import CampaignsTab from '../components/admin/CampaignsTab';
import ActivityTab from '../components/admin/ActivityTab';
import { CallReport, SmsReport } from '../components/admin/StatsReport';
import PageTabs from '../components/admin/PageTabs';
import LiveFloor from '../components/admin/LiveFloor';
import DoNotCallSettings from '../components/admin/DoNotCallSettings';
import { connectSocket } from '../lib/socket';
import { LayoutDashboard, FileSpreadsheet, Users, ListChecks, Activity, Server, Megaphone, Radio, BarChart3, ShieldOff, MessageSquare, ShieldCheck, Phone, Headphones, Globe } from 'lucide-react';

// Left menu, in groups.
const TABS = [
  { key: 'users', label: 'Users', icon: Users, group: 'People', priv: 'manage_users' },
  { key: 'campaigns', label: 'Campaigns', icon: Megaphone, group: 'People', priv: 'manage_campaigns' },
  { key: 'spreadsheets', label: 'Spreadsheets', icon: FileSpreadsheet, group: 'Data' },
  { key: 'dropdowns', label: 'Dropdowns', icon: ListChecks, group: 'Data' },
  { key: 'calls', label: 'Call Settings', icon: Server, group: 'Calling' },
  { key: 'softphone', label: 'Softphone Settings', icon: Headphones, group: 'Calling' },
  { key: 'dnc', label: 'Do Not Call', icon: ShieldOff, group: 'Calling' },
  { key: 'live', label: 'Live Floor', icon: Radio, group: 'Calling', priv: 'view_reports' },
  { key: 'smssettings', label: 'SMS Settings', icon: ShieldCheck, group: 'SMS' },
  { key: 'sms', label: 'SMS Templates', icon: MessageSquare, group: 'SMS' },
  { key: 'reports', label: 'Reports', icon: BarChart3, group: 'Insights', priv: 'view_reports' },
  { key: 'activity', label: 'Activity', icon: Activity, group: 'Insights', priv: 'view_reports' },
  { key: 'timezone', label: 'Timezone', icon: Globe, group: 'System' },
];
const TAB_KEY = 'admin-tab';
const REPORT_PAGES = [['calls', 'Calls', Phone], ['sms', 'SMS', MessageSquare]];

export default function AdminPanel() {
  const { user, token } = useAuth();
  const navigate = useNavigate();
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [spreadsheets, setSpreadsheets] = useState([]);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [storedTab, setActiveTabState] = useState(() => {
    try { return sessionStorage.getItem(TAB_KEY) || 'users'; } catch (e) { return 'users'; }
  });
  // Tabs this admin's privileges allow (Admin → Users → Edit → Privileges).
  const shownTabs = TABS.filter((t) => !t.priv || (user.can || {})[t.priv] !== false);
  const GROUPS = [...new Set(shownTabs.map((t) => t.group))];
  const activeTab = shownTabs.some((t) => t.key === storedTab) ? storedTab : (shownTabs[0] || {}).key;
  const setActiveTab = (key) => {
    setActiveTabState(key);
    try { sessionStorage.setItem(TAB_KEY, key); } catch (e) { /* storage off */ }
  };
  const [reportPage, setReportPage] = useState('calls');
  const [liveActivity, setLiveActivity] = useState([]); // newest first, max 50

  // Stable across renders: children use it as an effect dependency.
  const headers = useMemo(() => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }), [token]);

  useEffect(() => {
    loadUsers();
    loadSpreadsheets();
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

  // Live edits from every spreadsheet. Updates the list in place — with 100
  // people editing, refetching on every change would flood the server.
  useEffect(() => {
    const socket = connectSocket(token);
    socket.on('spreadsheet-changed', (data) => {
      setLiveActivity((prev) => [{ id: `${Date.now()}-${Math.random()}`, ...data, cellRef: data.cellRef || null }, ...prev].slice(0, 50));
      setSpreadsheets((prev) => prev.map((s) => (s.id === data.spreadsheetId ? { ...s, updated_at: data.timestamp } : s)));
    });
    return () => socket.disconnect();
  }, [token]);

  // Ctrl/Cmd+click or middle-click opens it in a new browser tab.
  // spot: { sheet, row, col } to land on that tab and cell (Activity → Open).
  const openSheet = (id, e, spot) => {
    const url = `/spreadsheet/${id}${spot ? `?sheet=${spot.sheet}&row=${spot.row}&col=${spot.col}` : ''}`;
    if (e && (e.ctrlKey || e.metaKey || e.button === 1)) window.open(url, '_blank', 'noopener');
    else navigate(url);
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
          <SoftphoneDock />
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
                {shownTabs.filter((t) => t.group === g).map((t) => (
                  <button
                    key={t.key}
                    className={`admin-nav-link${activeTab === t.key ? ' active' : ''}`}
                    aria-current={activeTab === t.key ? 'page' : undefined}
                    onClick={() => setActiveTab(t.key)}
                  >
                    {t.icon && <t.icon size={15} />} {t.label}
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
            onChanged={() => { loadSpreadsheets(); loadUsers(); }}
            {...messages}
          />
        )}
        {activeTab === 'spreadsheets' && (
          <AgentDistribution
            headers={headers}
            spreadsheets={spreadsheets}
            agents={users.filter((u) => u.role === 'agent')}
            {...messages}
          />
        )}
        {activeTab === 'dropdowns' && <DropdownsTab headers={headers} readOnly={!user.is_system_admin} />}
        {activeTab === 'sms' && <SmsTemplatesTab headers={headers} />}
        {activeTab === 'smssettings' && <SmsSettingsTab headers={headers} />}
        {activeTab === 'calls' && (
          <div className="admin-tab-body">
            <CallColumnsSettings headers={headers} readOnly={!user.is_system_admin} />
          </div>
        )}
        {activeTab === 'softphone' && (
          <div className="admin-tab-body">
            <SoftphoneSwitches headers={headers} readOnly={!user.is_system_admin} />
          </div>
        )}
        {activeTab === 'timezone' && (
          <div className="admin-tab-body">
            <TimezoneSettings headers={headers} readOnly={!user.is_system_admin} />
          </div>
        )}
        {activeTab === 'dnc' && (
          <div className="admin-tab-body">
            <DoNotCallSettings headers={headers} readOnly={!user.is_system_admin} />
          </div>
        )}
        {activeTab === 'live' && <LiveFloor headers={headers} />}
        {activeTab === 'reports' && (
          <div className="admin-tab-body">
            <div className="admin-page-head">
              <div>
                <h2>Reports</h2>
                <p className="page-subtitle">Calls: totals per agent, and spreadsheet rows to Excel. SMS: texts sent, failed and total.</p>
              </div>
              <PageTabs label="Report page" pages={REPORT_PAGES} value={reportPage} onChange={setReportPage} />
            </div>
            {reportPage === 'calls' && <CallReport headers={headers} />}
            {/* Hidden, not removed: the ticked tabs and columns stay when looking at SMS. */}
            <div hidden={reportPage !== 'calls'}>
              <section className="admin-section">
                <h2>Extract to Excel</h2>
                <ExtractReport headers={headers} />
              </section>
            </div>
            {reportPage === 'sms' && <SmsReport headers={headers} />}
          </div>
        )}
        {activeTab === 'activity' && <ActivityTab entries={liveActivity} spreadsheets={spreadsheets} users={users} headers={headers} onOpen={openSheet} />}
          </main>
        </div>
      </div>

    </div>
  );
}
