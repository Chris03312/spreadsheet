package com.callcenter.gateway;

import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Sends finished recordings to the PC server. A recording waits on the phone
 * until the upload succeeds (so one made while the PC was off goes up later),
 * then stays on the phone for {@link RecordingStore#KEEP_DAYS} days, marked uploaded.
 */
final class Uploader {
    interface Listener { void onChanged(); }

    private final android.content.Context context;
    private final File dir;
    private final Webhooks webhooks;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private volatile Listener listener;

    Uploader(android.content.Context context, File dir, Webhooks webhooks) {
        this.context = context.getApplicationContext();
        this.dir = dir;
        this.webhooks = webhooks;
    }

    void setListener(Listener l) { listener = l; }

    /** Saves a recording's details beside it, then tries to upload it. */
    void queue(File audio, String phoneNumber, String direction, String startedAt, long durationSec) {
        try {
            RecordingStore.writeMeta(audio, new JSONObject()
                    .put("phoneNumber", phoneNumber == null ? "" : phoneNumber)
                    .put("direction", direction)
                    .put("startedAt", startedAt)
                    .put("durationSec", durationSec)
                    .put("uploaded", false));
        } catch (Exception e) {
            GatewayLog.add("Could not save recording details: " + e.getMessage());
        }
        changed();
        retryPending();
    }

    /** Uploads every recording still waiting on the phone, and clears out old uploaded ones. */
    void retryPending() {
        worker.execute(() -> {
            RecordingStore.prune(dir);
            for (RecordingStore.Item item : RecordingStore.list(dir)) {
                if (!item.uploaded()) upload(item);
            }
            changed();
        });
    }

    private void changed() {
        Listener l = listener;
        if (l != null) l.onChanged();
    }

    private void upload(RecordingStore.Item item) {
        String url = webhooks.recordingUrl();
        if (url == null) {
            GatewayLog.add("Recording kept on the phone: not linked to the PC server yet (save the phone in the softphone).");
            return;
        }
        File audio = item.audio;
        HttpURLConnection conn = null;
        try {
            conn = Net.open(context, url);
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(60000);
            conn.setRequestMethod("POST");
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "audio/mp4");
            conn.setRequestProperty("Connection", "close");
            conn.setRequestProperty("X-Phone-Number", item.phoneNumber());
            conn.setRequestProperty("X-Direction", item.direction());
            conn.setRequestProperty("X-Started-At", item.startedAt());
            conn.setRequestProperty("X-Duration-Sec", String.valueOf(item.durationSec()));
            conn.setFixedLengthStreamingMode(audio.length());
            try (InputStream in = new FileInputStream(audio); OutputStream out = conn.getOutputStream()) {
                byte[] buf = new byte[16384];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            }
            int code = conn.getResponseCode();
            if (code >= 200 && code < 300) {
                item.meta.put("uploaded", true);
                RecordingStore.writeMeta(audio, item.meta);
                GatewayLog.add("Recording uploaded to the PC (" + audio.length() / 1024 + " KB)");
            } else {
                GatewayLog.add("Recording upload refused (HTTP " + code + "); will retry.");
            }
        } catch (Exception e) {
            GatewayLog.add("Recording upload failed; will retry: " + e.getMessage());
        } finally {
            if (conn != null) conn.disconnect();
        }
    }
}
