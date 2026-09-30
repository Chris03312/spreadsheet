import React, { useState, useEffect, useCallback } from 'react';
import { RefreshCw, Loader2, Server, AlertTriangle } from 'lucide-react';

// Live SIM port/slot status of every enabled GOIP gateway in the saved settings.
export default function GoipStatus({ headers }) {
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/goip/status', { method: 'POST', headers });
      const data = await res.json();
      if (res.ok) setStatus(data);
      else throw new Error(data.error || 'Failed to fetch GOIP status.');
    } catch (err) {
      setError(err.message || 'Failed to fetch GOIP status.');
      setStatus(null);
    } finally {
      setLoading(false);
    }
  }, [headers]);

  useEffect(() => { refresh(); }, [refresh]);

  const gateways = (status && status.gateways) || [];
  const totalSlots = gateways.reduce((sum, g) => sum + (g.totalSlots || 0), 0);
  const totalReady = gateways.reduce((sum, g) => sum + (g.readySlots || 0), 0);

  return (
    <div className="asterisk-block">
      <div className="asterisk-block-header">
        <h4 className="asterisk-block-title">GOIP SIM Status</h4>
        <div className="goip-status-actions">
          {gateways.length > 0 && (
            <span className={`goip-summary${totalSlots > 0 && totalReady === totalSlots ? ' ok' : ' warn'}`}>
              {totalReady} / {totalSlots} ready
            </span>
          )}
          <button className="btn btn-sm btn-secondary" onClick={refresh} disabled={loading} title="Refresh GOIP SIM status">
            <RefreshCw size={13} style={{ animation: loading ? 'spin 1s linear infinite' : 'none' }} />
            Refresh
          </button>
        </div>
      </div>
      <p className="page-subtitle">
        Live status of each SIM port/slot across the configured gateways. A slot is
        <em> ready</em> when a SIM is detected and the GSM module is registered to the network.
      </p>

      {loading && gateways.length === 0 && (
        <div className="goip-status-loading"><Loader2 size={18} className="spin" /> Loading SIM status…</div>
      )}
      {error && <div className="goip-status-error"><AlertTriangle size={16} /> {error}</div>}
      {gateways.length > 0 && (
        <div className="goip-updated">
          Retrieved {new Date(status.updatedAt).toLocaleTimeString()} · {gateways.length} gateway(s)
        </div>
      )}

      {gateways.map((gw) => (
        <div className="goip-gateway-block" key={gw.key || gw.gateway.host}>
          <div className="goip-gateway-header">
            <span className="goip-gateway-name"><Server size={13} /> {gw.gateway.host}</span>
            {gw.error ? (
              <span className="goip-gateway-error"><AlertTriangle size={12} /> {gw.error}</span>
            ) : (
              <span className="goip-gateway-count">{gw.readySlots} / {gw.totalSlots} ready</span>
            )}
          </div>
          {!gw.error && (
            <div className="goip-sim-grid">
              {gw.slots.map((slot) => (
                <div
                  key={slot.slot}
                  className={`goip-sim-cell${slot.ok ? ' ok' : slot.sim === 'YES' ? ' warn' : ' empty'}`}
                  title={`Slot ${slot.slot} — SIM: ${slot.sim}, GSM: ${slot.gsmRegistered}, RSSI: ${slot.rssi}, Operator: ${slot.operator}`}
                >
                  <div className="goip-sim-slot">S{slot.slot}</div>
                  <div className="goip-sim-metric">{slot.sim === 'YES' ? 'SIM' : 'No SIM'}</div>
                  {slot.sim === 'YES' && (
                    <div className="goip-sim-sub">{slot.operator || (slot.gsmRegistered === 'YES' ? 'Registered' : 'Offline')}</div>
                  )}
                  {slot.sim === 'YES' && slot.rssi !== null && (
                    <div className={`goip-sim-rssi${slot.rssi < 14 ? ' weak' : ''}`}>RSSI {slot.rssi}</div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
