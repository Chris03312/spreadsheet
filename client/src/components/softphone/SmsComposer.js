import React, { useState } from 'react';

// Sends an SMS through the GOIP gateway the admin configured.
export default function SmsComposer({ to, token }) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [msg, setMsg] = useState('');
  const dest = (to || '').replace(/[^\d+]/g, '');

  const send = async () => {
    if (!dest || !text.trim()) return;
    setSending(true);
    setMsg('');
    try {
      const res = await fetch('/api/goip/sms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ to: dest, message: text.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setMsg(`SMS sent to ${dest}`);
        setText('');
      } else {
        setMsg(`SMS failed: ${data.error || 'unknown error'}`);
      }
    } catch (err) {
      setMsg('SMS failed: network error');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="softphone-sms-composer">
      <div className="softphone-sms-to">To: {to || 'No number'}</div>
      <textarea
        className="softphone-sms-textarea"
        rows={3}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Type your message…"
        maxLength={160}
      />
      <div className="softphone-sms-footer">
        <span className="softphone-sms-count">{text.length}/160</span>
        <button className="softphone-sms-send" onClick={send} disabled={sending || !text.trim() || !dest}>
          {sending ? 'Sending…' : 'Send'}
        </button>
      </div>
      {msg && <div className={`softphone-sms-msg${msg.includes('failed') ? ' error' : ''}`}>{msg}</div>}
    </div>
  );
}
