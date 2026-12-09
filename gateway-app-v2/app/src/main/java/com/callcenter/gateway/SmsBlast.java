package com.callcenter.gateway;

import android.app.Activity;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.telephony.SmsManager;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;

/**
 * Sends one message to many numbers, one at a time with a pause between them,
 * from the chosen SIM. Lives in GatewayService so it keeps going with the
 * screen off. One blast at a time, started from the Blast screen or the PC.
 *
 * shortcut: a blast is held in memory only; if the service is killed or the
 * phone restarts mid-blast the rest is not sent. Persist the queue if that matters.
 */
final class SmsBlast {
    interface Listener { void changed(); }

    static final int MAX_NUMBERS = 5000;
    static final int MAX_DELAY_SEC = 3600;
    private static final String ACTION_SENT = "com.callcenter.gateway.SMS_SENT";

    private final Context context;
    private final Handler main = new Handler(Looper.getMainLooper());
    private volatile Listener listener;
    private volatile Runnable onProgress; // the service tells the PC (Webhooks.smsProgress)

    // Written on the main thread; read anywhere.
    private volatile boolean running;
    private volatile List<String> numbers = new ArrayList<>();
    private volatile int handed;
    private volatile int sent;
    private volatile int failed;
    // Per number, by position: SENDING until the SIM reports, then DONE or FAILED (the PC's live log).
    static final byte SENDING = 1, DONE = 2, FAILED = 3;
    private volatile byte[] status = new byte[0];
    private volatile long[] statusAt = new long[0]; // when each number's status last changed (ms)
    private String text;
    private long delayMs;
    private int subId;
    private int batch; // tells this blast's results from an earlier one's

    private final Runnable step = this::sendNext;

    private final BroadcastReceiver results = new BroadcastReceiver() {
        @Override
        public void onReceive(Context c, Intent intent) {
            if (intent.getIntExtra("batch", -1) != batch) return;
            int index = intent.getIntExtra("index", -1);
            boolean ok = getResultCode() == Activity.RESULT_OK;
            if (index >= 0 && index < status.length) mark(index, ok ? DONE : FAILED);
            if (ok) {
                sent++;
            } else {
                failed++;
                GatewayLog.add("SMS to " + intent.getStringExtra("to") + " failed (code " + getResultCode() + ")");
            }
            changed();
        }
    };

    SmsBlast(Context context) {
        this.context = context;
        context.registerReceiver(results, new IntentFilter(ACTION_SENT));
    }

    void close() {
        stop();
        try {
            context.unregisterReceiver(results);
        } catch (IllegalArgumentException ignored) {
            // not registered
        }
    }

    void setListener(Listener l) { listener = l; }
    void setOnProgress(Runnable r) { onProgress = r; }
    boolean isRunning() { return running; }

    /**
     * Starts a blast; returns null, or why it can't start. Safe from any thread.
     * subId -1 = the phone's default SIM.
     */
    synchronized String start(List<String> to, String message, int delaySec, int simSubId) {
        if (running) return "A blast is already sending. Stop it first.";
        if (message == null || message.trim().isEmpty()) return "Type a message.";
        if (to.isEmpty()) return "Add at least one contact number.";
        if (to.size() > MAX_NUMBERS) return "At most " + MAX_NUMBERS + " numbers per blast.";
        if (delaySec < 1 || delaySec > MAX_DELAY_SEC) return "Delay must be 1 to " + MAX_DELAY_SEC + " seconds.";
        running = true;
        numbers = new ArrayList<>(to);
        status = new byte[to.size()];
        statusAt = new long[to.size()];
        text = message;
        delayMs = delaySec * 1000L;
        subId = simSubId;
        handed = 0;
        sent = 0;
        failed = 0;
        batch++;
        GatewayLog.add("Blast started: " + to.size() + " numbers, " + delaySec + " s apart");
        main.post(step);
        changed();
        return null;
    }

    synchronized void stop() {
        if (!running) return;
        running = false;
        main.removeCallbacks(step);
        GatewayLog.add("Blast stopped after " + handed + " of " + numbers.size());
        changed();
    }

    /** "Sending 12 of 200 · 11 sent · 1 failed". */
    String progress() {
        int total = numbers.size();
        if (total == 0) return "No blast yet.";
        String counts = sent + " sent" + (failed > 0 ? " · " + failed + " failed" : "");
        if (running) return "Sending " + Math.min(handed + 1, total) + " of " + total + " · " + counts;
        return (handed >= total ? "Done: " : "Stopped: ") + handed + " of " + total + " handed to the SIM · " + counts;
    }

    JSONObject toJson() throws JSONException {
        // log: the numbers handed to the SIM so far, in order, with their status.
        JSONArray log = new JSONArray();
        List<String> list = numbers;
        byte[] st = status;
        long[] at = statusAt;
        for (int i = 0; i < Math.min(handed, list.size()); i++) {
            byte b = i < st.length ? st[i] : SENDING;
            log.put(new JSONObject().put("to", list.get(i)).put("status", b == DONE ? "done" : b == FAILED ? "failed" : "sending")
                    .put("at", i < at.length ? at[i] : 0));
        }
        return new JSONObject().put("running", running).put("total", numbers.size())
                .put("handed", handed).put("sent", sent).put("failed", failed).put("log", log);
    }

    private void sendNext() {
        synchronized (this) {
            if (!running) return;
            if (handed >= numbers.size()) {
                running = false;
                GatewayLog.add("Blast done: " + handed + " numbers");
                changed();
                return;
            }
        }
        String to = numbers.get(handed);
        if (handed < status.length) mark(handed, SENDING);
        send(to, handed);
        handed++;
        changed();
        main.postDelayed(step, handed >= numbers.size() ? 0 : delayMs);
    }

    @SuppressWarnings("deprecation")
    private void send(String to, int index) {
        try {
            // Choosing the SIM is Android 5.1+; older phones send from the default SIM.
            SmsManager sms = subId >= 0 && Build.VERSION.SDK_INT >= 22 ? SmsManager.getSmsManagerForSubscriptionId(subId) : SmsManager.getDefault();
            Intent result = new Intent(ACTION_SENT).setPackage(context.getPackageName())
                    .putExtra("batch", batch).putExtra("to", to).putExtra("index", index);
            // One PendingIntent per message (request code = index); only the last part reports.
            PendingIntent done = PendingIntent.getBroadcast(context, index, result,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            ArrayList<String> parts = sms.divideMessage(text);
            if (parts.size() == 1) {
                sms.sendTextMessage(to, null, text, done, null);
            } else {
                ArrayList<PendingIntent> intents = new ArrayList<>();
                for (int i = 0; i < parts.size(); i++) intents.add(i == parts.size() - 1 ? done : null);
                sms.sendMultipartTextMessage(to, null, parts, intents, null);
            }
        } catch (Exception e) {
            // No SMS permission, bad number, SIM gone: count it and go on.
            failed++;
            if (index < status.length) mark(index, FAILED);
            GatewayLog.add("SMS to " + to + " failed: " + e.getMessage());
        }
    }

    private void mark(int index, byte st) {
        status[index] = st;
        if (index < statusAt.length) statusAt[index] = System.currentTimeMillis();
    }

    private void changed() {
        Listener l = listener;
        if (l != null) main.post(l::changed);
        Runnable p = onProgress;
        if (p != null) p.run();
    }

    /**
     * Phone numbers from pasted text: one per line, or split by commas or
     * semicolons ("0917 123 4567" stays one number; a line of numbers split only
     * by spaces is split by them). Keeps digits and a leading +, 7 to 15 digits,
     * without repeats.
     */
    static List<String> parseNumbers(String raw) {
        LinkedHashSet<String> out = new LinkedHashSet<>();
        if (raw == null) return new ArrayList<>(out);
        for (String token : raw.split("[\\r\\n,;\\t]+")) {
            String whole = cleanNumber(token);
            if (whole != null) {
                out.add(whole);
                continue;
            }
            for (String part : token.trim().split(" +")) {
                String n = cleanNumber(part);
                if (n != null) out.add(n);
            }
        }
        return new ArrayList<>(out);
    }

    private static String cleanNumber(String token) {
        String t = token.trim();
        String digits = t.replaceAll("[^0-9]", "");
        if (digits.length() < 7 || digits.length() > 15) return null;
        return (t.startsWith("+") ? "+" : "") + digits;
    }
}
