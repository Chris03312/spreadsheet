import React from 'react';
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './AuthContext';
import Login from './pages/Login';
import Register from './pages/Register';
import Dashboard from './pages/Dashboard';
import SpreadsheetView from './pages/SpreadsheetView';
import AdminPanel from './pages/AdminPanel';
// Order matters: later files (e.g. responsive) override earlier ones.
import './styles/base.css';
import './styles/dashboard.css';
import './styles/spreadsheet.css';
import './styles/admin.css';
import './styles/responsive.css';
import './styles/softphone.css';
import './styles/calls.css';
import './styles/asterisk.css';

function PrivateRoute({ children }) {
  const { user, loading } = useAuth();
  if (loading) return <div className="loading">Loading...</div>;
  return user ? children : <Navigate to="/login" />;
}

function AdminRoute({ children }) {
  const { user, loading } = useAuth();
  if (loading) return <div className="loading">Loading...</div>;
  if (!user) return <Navigate to="/login" />;
  if (user.role !== 'admin') return <Navigate to="/" />;
  return children;
}

function AppRoutes() {
  const { user, loading } = useAuth();
  const location = useLocation();

  if (loading) return <div className="loading">Loading...</div>;

  // When coming from the account menu's "Sign in another account", show the
  // login page even if a session is already active (the new login is added
  // alongside the existing one instead of replacing it).
  const addAccount = location.state && location.state.addAccount;

  return (
    <div key={location.pathname} className="page">
      <Routes>
        <Route path="/login" element={user && !addAccount ? <Navigate to="/" /> : <Login />} />
        <Route path="/register" element={user && !addAccount ? <Navigate to="/" /> : <Register />} />
        <Route path="/" element={<PrivateRoute><Dashboard /></PrivateRoute>} />
        <Route path="/spreadsheet/:id" element={<PrivateRoute><SpreadsheetView /></PrivateRoute>} />
        <Route path="/admin" element={<AdminRoute><AdminPanel /></AdminRoute>} />
      </Routes>
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <AppRoutes />
      </BrowserRouter>
    </AuthProvider>
  );
}
