package com.callcenter.gateway;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Webhooks registered by the PC server (same shape as CallGate):
 * { id, event, url }. Call events are POSTed to every webhook for that event.
 */
final class Webhooks {
    private static final String WEBHOOK_PATH = "/api/callgate/webhook/";
    private static final String RECORDING_PATH = "/api/callgate/recording/";

    private final android.content.Context context;
    private final Prefs prefs;
    private final String deviceId;
    private final ExecutorService sender = Executors.newSingleThreadExecutor();

    Webhooks(android.content.Context context, Prefs prefs, String deviceId) {
        this.context = context.getApplicationContext();
        this.prefs = prefs;
        this.deviceId = deviceId;
    }

    synchronized JSONArray list() {
        try {
            return new JSONArray(prefs.webhooksJson());
        } catch (JSONException e) {
            return new JSONArray();
        }
    }

    /** Adds or replaces (same id) a webhook. `agent`: whose softphone registered it ("" if unknown). */
    synchronized JSONObject register(String id, String event, String url, String agent) throws JSONException {
        if (id == null || id.isEmpty()) id = UUID.randomUUID().toString();
        JSONArray current = list();
        JSONArray next = new JSONArray();
        for (int i = 0; i < current.length(); i++) {
            JSONObject w = current.getJSONObject(i);
            if (!id.equals(w.optString("id"))) next.put(w);
        }
        JSONObject hook = new JSONObject().put("id", id).put("event", event).put("url", url);
        if (agent != null && !agent.isEmpty()) hook.put("agent", agent);
        next.put(hook);
        prefs.setWebhooksJson(next.toString());
        return hook;
    }

    /** Forgets every softphone link (Reset connection). */
    synchronized void clear() { prefs.setWebhooksJson("[]"); }

    synchronized boolean remove(String id) {
        JSONArray current = list();
        JSONArray next = new JSONArray();
        boolean found = false;
        for (int i = 0; i < current.length(); i++) {
            JSONObject w = current.optJSONObject(i);
            if (w == null) continue;
            if (id.equals(w.optString("id"))) found = true;
            else next.put(w);
        }
        prefs.setWebhooksJson(next.toString());
        return found;
    }

    /**
     * Where finished recordings go: the PC server's recording address for this
     * agent, taken from the webhook it registered (same secret token).
     */
    synchronized String recordingUrl() {
        JSONArray hooks = list();
        for (int i = 0; i < hooks.length(); i++) {
            String url = hooks.optJSONObject(i) == null ? "" : hooks.optJSONObject(i).optString("url");
            int at = url.indexOf(WEBHOOK_PATH);
            if (at >= 0) return url.substring(0, at) + RECORDING_PATH + url.substring(at + WEBHOOK_PATH.length());
        }
        return null;
    }

    /** The agent whose softphone uses this phone, or null if the server didn't say. */
    synchronized String agent() {
        JSONArray hooks = list();
        for (int i = 0; i < hooks.length(); i++) {
            JSONObject w = hooks.optJSONObject(i);
            if (w != null && !w.optString("agent").isEmpty()) return w.optString("agent");
        }
        return null;
    }

    /** The PC server's address (host:port) the call events go to, or null. */
    synchronized String serverHost() {
        String rec = recordingUrl();
        if (rec == null) return null;
        android.net.Uri u = android.net.Uri.parse(rec);
        return u.getPort() > 0 ? u.getHost() + ":" + u.getPort() : u.getHost();
    }

    /** POSTs `event` to every matching webhook, in the background. */
    void send(final String event, final String phoneNumber, final String reason) {
        JSONArray hooks = list();
        for (int i = 0; i < hooks.length(); i++) {
            final JSONObject w = hooks.optJSONObject(i);
            if (w == null || !event.equals(w.optString("event"))) continue;
            sender.execute(() -> post(w, event, phoneNumber, reason));
        }
    }

    /**
     * Tells the PC server another SIM was picked, through the link it already has for call events.
     * Sent once: the softphone also asks every few seconds, and retries would hold up call events.
     */
    void simChanged() {
        JSONArray hooks = list();
        for (int i = 0; i < hooks.length(); i++) {
            final JSONObject w = hooks.optJSONObject(i);
            if (w != null && "call:ended".equals(w.optString("event"))) sender.execute(() -> postOnce(w, "sim:changed", null, null));
        }
    }

    // A progress post waits in `sender`: later changes ride on it (the PC reads the counts itself).
    private final java.util.concurrent.atomic.AtomicBoolean progressQueued = new java.util.concurrent.atomic.AtomicBoolean();

    /**
     * Tells the PC server the SMS blast moved (a text handed to the SIM, sent or failed), so the
     * softphone shows it at once. Sent once, through the call events' link like sim:changed.
     */
    void smsProgress() {
        if (!progressQueued.compareAndSet(false, true)) return;
        JSONObject hook = null;
        JSONArray hooks = list();
        for (int i = 0; i < hooks.length() && hook == null; i++) {
            JSONObject w = hooks.optJSONObject(i);
            if (w != null && "call:ended".equals(w.optString("event"))) hook = w;
        }
        if (hook == null) { progressQueued.set(false); return; }
        final JSONObject w = hook;
        sender.execute(() -> {
            progressQueued.set(false); // cleared before posting: a change from now on posts again
            postOnce(w, "sms:progress", null, null);
        });
    }

    /** Sends one event, retrying a few times: a lost "call ended" leaves the softphone stuck in a call. */
    private void post(JSONObject hook, String event, String phoneNumber, String reason) {
        long[] retryDelays = { 1000, 3000, 8000 };
        for (int attempt = 0; ; attempt++) {
            String error = postOnce(hook, event, phoneNumber, reason);
            if (error == null) return;
            if (attempt >= retryDelays.length) {
                GatewayLog.add("Could not send " + event + ": " + error);
                return;
            }
            GatewayLog.add("Retrying " + event + " (" + error + ")");
            try {
                Thread.sleep(retryDelays[attempt]);
            } catch (InterruptedException e) {
                return;
            }
        }
    }

    /** Returns null when the server accepted the event, else what went wrong. */
    private String postOnce(JSONObject hook, String event, String phoneNumber, String reason) {
        HttpURLConnection conn = null;
        try {
            JSONObject payload = new JSONObject().put("phoneNumber", phoneNumber == null ? "" : phoneNumber);
            if (reason != null) payload.put("reason", reason);
            JSONObject body = new JSONObject()
                    .put("deviceId", deviceId)
                    .put("event", event)
                    .put("id", UUID.randomUUID().toString())
                    .put("payload", payload)
                    .put("webhookId", hook.optString("id"));
            byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
            conn = Net.open(context, hook.getString("url"));
            conn.setConnectTimeout(8000);
            conn.setReadTimeout(8000);
            conn.setRequestMethod("POST");
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json");
            // A fresh connection per event: reusing an idle one the server has
            // already closed fails with "unexpected end of stream".
            conn.setRequestProperty("Connection", "close");
            conn.setFixedLengthStreamingMode(bytes.length);
            try (OutputStream out = conn.getOutputStream()) {
                out.write(bytes);
            }
            int code = conn.getResponseCode();
            if (!"sms:progress".equals(event)) GatewayLog.add("Sent " + event + " to server (HTTP " + code + ")");
            return code >= 500 ? "HTTP " + code : null;
        } catch (Exception e) {
            return e.getMessage();
        } finally {
            if (conn != null) conn.disconnect();
        }
    }
}
