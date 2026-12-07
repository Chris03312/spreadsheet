import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Loader2, CheckCircle2, XCircle, X, ChevronDown, ChevronUp } from 'lucide-react';
import { useAuth } from '../AuthContext';
import { useConfirm } from './ConfirmDialog';
import { subscribe, dismissTask, cancelTask, setTokenGetter, downloadJobFile } from '../lib/backgroundTasks';

const AUTO_HIDE_MS = 5000;
const FADE_MS = 400; // matches the .bg-task.leaving transition

// Bottom-left panel for background work (imports, duplicates). Lives at the app
// root, so it stays visible on every page while people keep working.
export default function BackgroundTasks() {
  const { token } = useAuth();
  const navigate = useNavigate();
  const confirm = useConfirm();
  const [tasks, setTasks] = useState([]);
  const tokenRef = useRef(token);
  tokenRef.current = token;

  useEffect(() => {
    setTokenGetter(() => tokenRef.current);
    return subscribe(setTasks);
  }, []);

  // Finished tasks fade away on their own; failures stay until dismissed. One timer
  // per task, started once, so other tasks' progress updates don't keep resetting it.
  const hideTimers = useRef({});
  const [leaving, setLeaving] = useState({});
  useEffect(() => {
    tasks.forEach((t) => {
      if ((t.status !== 'done' && !t.cancelled) || hideTimers.current[t.id]) return;
      hideTimers.current[t.id] = setTimeout(() => {
        setLeaving((prev) => ({ ...prev, [t.id]: true }));
        setTimeout(() => dismissTask(t.id), FADE_MS);
      }, AUTO_HIDE_MS);
    });
  }, [tasks]);

  // One card holding every task (4 in view, then it scrolls). Minimized to its header so
  // it doesn't cover the page; pops open again when a task finishes.
  const [collapsed, setCollapsed] = useState(false);
  const finished = tasks.filter((t) => t.status === 'done' || t.status === 'failed').length;
  useEffect(() => { if (finished) setCollapsed(false); }, [finished]);

  if (!tasks.length) return null;
  const running = tasks.length - finished;

  const title = running ? `${running} task${running === 1 ? '' : 's'} running` : `${tasks.length} finished`;

  return (
    <div className="bg-tasks" role="status" aria-live="polite">
      <div className={`bg-tasks-card${collapsed ? ' collapsed' : ''}`}>
        <button
          className="bg-tasks-head"
          onClick={() => setCollapsed(!collapsed)}
          title={collapsed ? 'Open' : 'Minimize'}
          aria-expanded={!collapsed}
        >
          {running ? <Loader2 size={14} className="spin" /> : <CheckCircle2 size={14} />}
          <span className="bg-tasks-title">{title}</span>
          <span className="bg-tasks-count">{tasks.length}</span>
          {collapsed ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
        </button>
        {!collapsed && (
          <div className="bg-tasks-list">
      {tasks.map((t) => (
        <div key={t.id} className={`bg-task ${t.status}${leaving[t.id] ? ' leaving' : ''}`}>
          <span className="bg-task-icon">
            {t.status === 'done' ? <CheckCircle2 size={16} /> : t.status === 'failed' ? <XCircle size={16} /> : <Loader2 size={16} className="spin" />}
          </span>
          <div className="bg-task-body">
            <div className="bg-task-label">{t.label}</div>
            <div className="bg-task-message">{t.message}</div>
            {t.cancellable && t.status !== 'done' && t.status !== 'failed' && (
              <button className="bg-task-open" onClick={() => cancelTask(t.id)}>
                Cancel
              </button>
            )}
            {t.status === 'done' && t.fileJobId && (
              <button
                className="bg-task-open"
                onClick={() => downloadJobFile(t.fileJobId, t.fileName).catch((err) => confirm({ title: 'Download failed', message: err.message, confirmLabel: 'OK', cancelLabel: null }))}
              >
                Download
              </button>
            )}
            {t.status === 'done' && t.spreadsheetId && (
              <button
                className="bg-task-open"
                onClick={() => { dismissTask(t.id); navigate(`/spreadsheet/${t.spreadsheetId}`); }}
              >
                Open
              </button>
            )}
          </div>
          {(t.status === 'done' || t.status === 'failed') && (
            <button className="bg-task-close" onClick={() => dismissTask(t.id)} title="Dismiss"><X size={14} /></button>
          )}
        </div>
      ))}
          </div>
        )}
      </div>
    </div>
  );
}
