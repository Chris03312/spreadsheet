import React, { createContext, useContext, useEffect, useLayoutEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '../AuthContext';
import { connectSocket } from '../lib/socket';
import { setTimezone } from '../lib/timezone';
import Softphone from './Softphone';

// One softphone for the whole app, mounted once next to the pages, so it stays
// up (and a call keeps its screen) on the dashboard, admin panel, trash and
// while moving between spreadsheets. An open spreadsheet lends it its row
// features (selected row, queue, wrap-up columns) through useSheetSoftphone.
const SheetPropsContext = createContext(() => {});
const DockContext = createContext(() => {}); // a page header's slot for the minimized chip

export function SoftphoneHost({ children }) {
  const { user, token } = useAuth();
  // Never on the sign-in page (e.g. "Sign in another account" while a session is open).
  const onLogin = useLocation().pathname.startsWith('/login');
  const [sheetProps, setSheetProps] = useState(null);
  const [pageDock, setPageDock] = useState(null); // the open page's header slot (SoftphoneDock)
  // Its own connection: call events reach every socket of the agent, so this one
  // keeps working whatever page is open (the sheet's socket is for the grid).
  const [socket, setSocket] = useState(null);
  useEffect(() => {
    if (!token) return undefined;
    const s = connectSocket(token);
    setSocket(s);
    return () => { s.disconnect(); setSocket(null); };
  }, [token]);
  // Admin on/off switches (Admin → Softphone Settings), pushed live to every browser.
  const [switches, setSwitches] = useState({ softphone: true, calls: true, sms: true });
  useEffect(() => {
    if (!token || !socket) return undefined;
    fetch('/api/settings/softphone-switches', { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : null)).then((s) => { if (s) setSwitches(s); }).catch(() => {});
    socket.on('softphone-switches', setSwitches);
    return () => socket.off('softphone-switches', setSwitches);
  }, [token, socket]);
  // The office timezone (Admin → Timezone), for every page.
  useEffect(() => {
    if (!token || !socket) return undefined;
    const use = (d) => { if (d && d.timezone) setTimezone(d.timezone); };
    fetch('/api/settings/timezone', { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : null)).then(use).catch(() => {});
    socket.on('timezone', use);
    return () => socket.off('timezone', use);
  }, [token, socket]);
  const callsOn = switches.softphone && switches.calls;
  const smsOn = switches.softphone && switches.sms;

  return (
    <SheetPropsContext.Provider value={setSheetProps}>
      <DockContext.Provider value={setPageDock}>
        {children}
        {user && token && !user.must_change_password && !onLogin && (callsOn || smsOn) && (
          // A sheet docks it in its toolbar; other pages in their header.
          <Softphone dockEl={{ current: pageDock }} {...(sheetProps || {})} socket={socket} token={token} callsOn={callsOn} smsOn={smsOn} />
        )}
      </DockContext.Provider>
    </SheetPropsContext.Provider>
  );
}

/** Called by an open spreadsheet with its softphone props (everything but socket and token). */
export function useSheetSoftphone(props) {
  const setSheetProps = useContext(SheetPropsContext);
  // Every render: the softphone reads the sheet's latest selection and callbacks.
  useLayoutEffect(() => { setSheetProps(props); });
  useEffect(() => () => setSheetProps(null), [setSheetProps]);
}

/** Where the minimized softphone sits in a page's header (pages without a sheet toolbar). */
export function SoftphoneDock() {
  const setPageDock = useContext(DockContext);
  return <span ref={setPageDock} className="softphone-dock" />;
}
