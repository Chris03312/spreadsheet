import React, { useEffect, useState } from 'react';
import { SkeletonText } from '../Skeleton';
import { SIM_POLL_MS, simLabel } from './smsDevice';

// The dialer's "Calls from SIM 1 · …", asked from the phone when it says the SIM changed, and
// every few seconds while the dialer is open.
export default function CallSim({ token, socket }) {
  const [info, setInfo] = useState(null); // { known, sim } or { error }; null = loading
  useEffect(() => {
    let timer;
    let live = true;
    let asked = 0; // only the newest answer counts
    const load = async (changed) => {
      clearTimeout(timer);
      asked += 1;
      const mine = asked;
      if (changed || document.visibilityState === 'visible') {
        const next = await fetch('/api/auth/me/callgate/sim', { headers: { Authorization: `Bearer ${token}` } })
          .then((r) => r.json()).catch(() => ({ error: 'Cannot reach the server.' }));
        if (live && mine === asked) setInfo(next);
      }
      if (live && mine === asked) timer = setTimeout(load, SIM_POLL_MS);
    };
    const onChanged = () => load(true);
    load();
    if (socket) socket.on('call:sim-changed', onChanged);
    return () => { live = false; clearTimeout(timer); if (socket) socket.off('call:sim-changed', onChanged); };
  }, [token, socket]);

  let text;
  if (!info) text = <>Calls from <SkeletonText width={120} /></>;
  else if (info.error) text = <span>Can't see the SIM: {info.error}</span>;
  else if (!info.known) text = <span>Update the Call Gateway app on your phone to see which SIM calls.</span>;
  else if (!info.sim) text = <span>No SIM picked: the phone asks on every call. Pick one in the app's Call Settings.</span>;
  else if (info.sim.isDefault) text = <>Calls from <b>the phone's default SIM</b></>;
  else text = <>Calls from <b>{simLabel(info.sim)}</b> <span>(change it in the phone's Call Settings)</span></>;
  return <div className="softphone-sms-from call">{text}</div>;
}
