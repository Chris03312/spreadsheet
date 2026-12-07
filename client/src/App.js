import React, { lazy, Suspense } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './AuthContext';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import AdminPanel from './pages/AdminPanel';
import Trash from './pages/Trash';
import ChangePassword from './pages/ChangePassword';
// The sheet screen (Glide grid, rows loaded as you scroll; docs/REFACTOR-BIG-SHEETS.md),
// loaded only when a spreadsheet is opened.
const SheetView = lazy(() => import('./pages/SheetView'));
import BackgroundTasks from './components/BackgroundTasks';
import { SoftphoneHost } from './components/SoftphoneHost';
import { ConfirmProvider } from './components/ConfirmDialog';
import { PageSkeleton } from './components/Skeleton';
// Order matters: later files (e.g. responsive) override earlier ones.
import './styles/base.css';
import './styles/dashboard.css';
import './styles/spreadsheet.css';
import './styles/admin.css';
import './styles/responsive.css';
import './styles/softphone.css';
import './styles/calls.css';

function PrivateRoute({ children }) {
  const { user, loading } = useAuth();
  if (loading) return <PageSkeleton />;
  return user ? children : <Navigate to="/login" replace />;
}

function AdminRoute({ children }) {
  const { user, loading } = useAuth();
  if (loading) return <PageSkeleton />;
  if (!user) return <Navigate to="/login" replace />;
  if (user.role !== 'admin') return <Navigate to="/" replace />;
  return children;
}

function AppRoutes() {
  const { user, loading } = useAuth();
  const location = useLocation();

  if (loading) return <PageSkeleton sheet={location.pathname.startsWith('/spreadsheet/')} />;

  // When coming from the account menu's "Sign in another account", show the
  // login page even if a session is already active (the new login is added
  // alongside the existing one instead of replacing it).
  const addAccount = location.state && location.state.addAccount;
  // A new account (or a password an admin reset) picks its own password first.
  if (user && user.must_change_password && !addAccount) return <ChangePassword />;

  return (
    <SoftphoneHost>
    <div key={location.pathname} className="page">
      <Routes>
        <Route path="/login" element={user && !addAccount ? <Navigate to="/" /> : <Login />} />
        <Route path="/" element={<PrivateRoute><Dashboard /></PrivateRoute>} />
        <Route path="/spreadsheet/:id" element={<PrivateRoute><Suspense fallback={<PageSkeleton sheet />}><SheetView /></Suspense></PrivateRoute>} />
        <Route path="/admin" element={<AdminRoute><AdminPanel /></AdminRoute>} />
        <Route path="/trash" element={<PrivateRoute><Trash /></PrivateRoute>} />
      </Routes>
    </div>
    {/* Imports and duplicates keep running and reporting while people move between pages. */}
    {user && <BackgroundTasks />}
    </SoftphoneHost>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <ConfirmProvider>
        <BrowserRouter>
          <AppRoutes />
        </BrowserRouter>
      </ConfirmProvider>
    </AuthProvider>
  );
}
