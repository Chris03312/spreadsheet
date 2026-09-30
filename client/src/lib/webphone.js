// The agent's browser phone: registers to Asterisk over a secure WebSocket
// (wss://<asterisk>:8089/ws) with SIP.js and plays call audio through the
// headset — microphone out, remote audio in.
//
// Calls placed from the app are rung to this phone by the server with
// "Call-Info: answer-after=0"; those are answered automatically. Any other
// incoming call (agent to agent) is reported through onIncoming.
import { Web } from 'sip.js';

// status: 'connecting' | 'registered' | 'offline' | 'cert' | 'mic' | 'insecure' | 'no-extension'
export default class Webphone {
  constructor(handlers) {
    this.on = handlers; // { onStatus(status, message), onIncoming(number), onAnswered(), onEnded() }
    this.session = null;
    this.auto = false; // current call was answered automatically (the server tracks it)
    this.audio = new Audio();
    this.audio.autoplay = true;
  }

  status(status, message = '') {
    this.on.onStatus?.(status, message);
  }

  async start(token) {
    if (!window.isSecureContext || !navigator.mediaDevices) {
      this.status('insecure', 'Open the app with https:// — browsers only allow the microphone on secure pages.');
      return;
    }
    const res = await fetch('/api/auth/me/sip', { headers: { Authorization: `Bearer ${token}` } });
    const sip = await res.json().catch(() => ({}));
    if (!res.ok) {
      this.status('no-extension', sip.error || 'No phone extension is assigned to your account.');
      return;
    }
    const host = sip.host || window.location.hostname;
    this.certUrl = `https://${host}:8089/httpstatus`;

    // Ask for the microphone up front (also lets the browser share its real LAN
    // address for the audio path instead of a hidden .local name).
    try {
      const mic = await navigator.mediaDevices.getUserMedia({ audio: true });
      mic.getTracks().forEach((t) => t.stop());
    } catch (e) {
      this.status('mic', 'Microphone is blocked. Allow it in the browser (lock icon in the address bar), then retry.');
      return;
    }

    this.sm = new Web.SessionManager(`wss://${host}:8089/ws`, {
      aor: `sip:${sip.username}@${host}`,
      userAgentOptions: {
        authorizationUsername: sip.username,
        authorizationPassword: sip.secret,
        logLevel: 'warn',
      },
      media: { constraints: { audio: true, video: false }, remote: { audio: this.audio } },
      maxSimultaneousSessions: 1,
      reconnectionAttempts: 1000,
      reconnectionDelay: 5,
      registrationRetry: true,
      delegate: {
        onServerConnect: () => { this.connected = true; this.status('connecting'); },
        onServerDisconnect: () => this.lost(),
        onRegistered: () => this.status('registered'),
        onUnregistered: () => this.status('offline', 'Phone not registered.'),
        onCallReceived: (invitation) => this.incoming(invitation),
        onCallAnswered: () => { if (!this.auto) this.on.onAnswered?.(); },
        onCallHangup: () => {
          const wasAuto = this.auto;
          this.session = null;
          this.auto = false;
          if (!wasAuto) this.on.onEnded?.();
        },
      },
    });

    this.status('connecting');
    // Register whenever the connection comes up (now or on a later reconnect).
    this.sm.register().catch(() => {});
    this.sm.connect().catch(() => this.lost());
  }

  lost() {
    if (this.connected) {
      this.status('offline', 'Lost connection to the phone server — reconnecting…');
    } else {
      // Never connected: usually the self-signed certificate hasn't been accepted
      // in this browser yet (it looks like a plain connection failure).
      this.status('cert', 'Cannot reach the phone server. Open the link below, accept the certificate warning, come back and press Retry.');
    }
  }

  incoming(invitation) {
    this.session = invitation;
    const callInfo = invitation.request.getHeader('Call-Info') || '';
    this.auto = /answer-after=0/.test(callInfo);
    if (this.auto) {
      this.sm.answer(invitation).catch(() => this.sm.hangup(invitation).catch(() => {}));
    } else {
      const who = invitation.remoteIdentity;
      this.on.onIncoming?.(who.displayName || who.uri.user);
    }
  }

  get inCall() {
    return !!this.session;
  }

  answer() {
    return this.session && this.sm.answer(this.session);
  }

  hangup() {
    return this.session && this.sm.hangup(this.session);
  }

  setMuted(muted) {
    if (!this.session) return;
    if (muted) this.sm.mute(this.session);
    else this.sm.unmute(this.session);
  }

  setHeld(held) {
    if (!this.session) return undefined;
    return held ? this.sm.hold(this.session) : this.sm.unhold(this.session);
  }

  async stop() {
    try {
      if (this.session) await this.sm.hangup(this.session);
      if (this.sm) {
        await this.sm.unregister();
        await this.sm.disconnect();
      }
    } catch (e) { /* page is closing */ }
    this.sm = null;
  }
}
