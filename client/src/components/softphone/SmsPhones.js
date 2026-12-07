import React, { useCallback, useEffect, useState } from 'react';
import CallgateSettings from './CallgateSettings';
import { deviceLabel, setTabDevice, tabDevice } from './smsDevice';
import Skeleton from '../Skeleton';

// Softphone ⚙ → SMS setup: the agent's SMS phones. Pick one to edit, or add another.
// Saving or adding makes it this tab's phone. onChanged: remount the SMS tab.
export default function SmsPhones({ token, onChanged }) {
  const [devices, setDevices] = useState(null);
  const [picked, setPicked] = useState(null); // a phone id, or 'new'

  const load = useCallback(() => fetch('/api/sms/devices', { headers: { Authorization: `Bearer ${token}` } })
    .then((r) => r.json())
    .then((d) => d.devices || [])
    .catch(() => []), [token]);

  useEffect(() => {
    load().then((list) => {
      setDevices(list);
      const mine = list.find((d) => d.id === tabDevice());
      setPicked(mine ? mine.id : list.length ? list[0].id : 'new');
    });
  }, [load]);

  const saved = async (cfg) => {
    const list = await load();
    setDevices(list);
    const next = cfg.id || (list[0] && list[0].id) || null; // removed: fall back to the first phone
    setTabDevice(next);
    setPicked(next || 'new');
    onChanged();
  };

  if (!devices) return <Skeleton kind="form" />;
  const current = devices.find((d) => d.id === picked);
  return (
    <>
      {devices.length > 0 && (
        <div className="softphone-sms-phones">
          <select className="softphone-input softphone-sms-select" value={picked} onChange={(e) => setPicked(e.target.value === 'new' ? 'new' : Number(e.target.value))} aria-label="SMS phone">
            {devices.map((d, i) => <option key={d.id} value={d.id}>{deviceLabel(d, i)}</option>)}
            <option value="new">+ Add another phone</option>
          </select>
        </div>
      )}
      <CallgateSettings
        key={picked}
        kind="sms"
        deviceId={current ? current.id : null}
        isNew={!current}
        config={current || { url: '', username: '', hasPassword: false, sim1: '', sim2: '' }}
        token={token}
        onSaved={saved}
        onUpdated={async () => { setDevices(await load()); onChanged(); }}
      />
    </>
  );
}
