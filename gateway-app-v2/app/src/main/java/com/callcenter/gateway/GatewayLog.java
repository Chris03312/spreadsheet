package com.callcenter.gateway;

import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import java.text.SimpleDateFormat;
import java.util.ArrayDeque;
import java.util.Date;
import java.util.Locale;

/** Recent activity shown on the app screen (last 100 lines). */
final class GatewayLog {
    interface Listener { void onLog(String text); }

    private static final int MAX = 100;
    private static final ArrayDeque<String> lines = new ArrayDeque<>();
    private static final Handler main = new Handler(Looper.getMainLooper());
    private static Listener listener;

    private GatewayLog() {}

    static synchronized void add(String message) {
        Log.i("CallGateway", message);
        String time = new SimpleDateFormat("HH:mm:ss", Locale.US).format(new Date());
        lines.addFirst(time + "  " + message);
        while (lines.size() > MAX) lines.removeLast();
        final Listener l = listener;
        if (l != null) {
            final String text = text();
            main.post(() -> l.onLog(text));
        }
    }

    static synchronized String text() {
        StringBuilder sb = new StringBuilder();
        for (String line : lines) sb.append(line).append('\n');
        return sb.toString();
    }

    static synchronized void setListener(Listener l) { listener = l; }
}
