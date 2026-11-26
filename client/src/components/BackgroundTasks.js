import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Loader2, CheckCircle2, XCircle, X, Minus } from 'lucide-react';
import { useAuth } from '../AuthContext';
import { subscribe, dismissTask, setTokenGetter, downloadJobFile } from '../lib/backgroundTasks';

const AUTO_HIDE_MS = 20000;

// Bottom-left panel for background work (imports, duplicates). Lives at the app
// root, so it stays visible on every page while people keep working.
export default function BackgroundTasks() {
  const { token } = useAuth();
  const navigate = useNavigate();
  const [tasks, setTasks] = useState([]);
  const tokenRef = useRef(token);
  tokenRef.current = token;

  useEffect(() => {
    setTokenGetter(() => tokenRef.current);
    return subscribe(setTasks);
  }, []);

  // Finished tasks tidy themselves away; failures stay until dismissed.
  useEffect(() => {
    const timers = tasks
      .filter((t) => t.status === 'done')
      .map((t) => setTimeout(() => dismissTask(t.id), AUTO_HIDE_MS));
    return () => timers.forEach(clearTimeout);
  }, [tasks]);

  // Minimized to a pill so it doesn't cover the page; pops open again when a task finishes.
  const [collapsed, setCollapsed] = useState(false);
  const finished = tasks.filter((t) => t.status === 'done' || t.status === 'failed').length;
  useEffect(() => { if (finished) setCollapsed(false); }, [finished]);

  if (!tasks.length) return null;
  const running = tasks.length - finished;

  if (collapsed) {
    return (
      <div className="bg-tasks" role="status" aria-live="polite">
        <button className="bg-tasks-pill" onClick={() => setCollapsed(false)} title="Show background tasks">
          <Loader2 size={14} className="spin" /> {running} task{running === 1 ? '' : 's'} running
        </button>
      </div>
    );
  }

  return (
    <div className="bg-tasks" role="status" aria-live="polite">
      <button className="bg-tasks-hide" onClick={() => setCollapsed(true)} title="Minimize">
        <Minus size={14} /> Minimize
      </button>
      {tasks.map((t) => (
        <div key={t.id} className={`bg-task ${t.status}`}>
          <span className="bg-task-icon">
            {t.status === 'done' ? <CheckCircle2 size={16} /> : t.status === 'failed' ? <XCircle size={16} /> : <Loader2 size={16} className="spin" />}
          </span>
          <div className="bg-task-body">
            <div className="bg-task-label">{t.label}</div>
            <div className="bg-task-message">{t.message}</div>
            {t.status === 'done' && t.fileJobId && (
              <button
                className="bg-task-open"
                onClick={() => downloadJobFile(t.fileJobId, t.fileName).catch((err) => window.alert(err.message))}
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
  );
}
