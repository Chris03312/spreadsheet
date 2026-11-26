package com.callcenter.gateway;

import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * Recordings kept on the phone: each call-*.m4a has a .json note beside it
 * (number, direction, time, length, uploaded). Uploaded recordings stay on the
 * phone for {@link #KEEP_DAYS} days so the agent can replay them here.
 */
final class RecordingStore {
    static final int KEEP_DAYS = 30;

    static final class Item {
        final File audio;
        final JSONObject meta;

        Item(File audio, JSONObject meta) {
            this.audio = audio;
            this.meta = meta;
        }

        String phoneNumber() { return meta.optString("phoneNumber"); }
        String direction() { return meta.optString("direction"); }
        String startedAt() { return meta.optString("startedAt"); }
        long durationSec() { return meta.optLong("durationSec"); }
        boolean uploaded() { return meta.optBoolean("uploaded"); }
    }

    private RecordingStore() {}

    static File metaFile(File audio) {
        return new File(audio.getPath() + ".json");
    }

    /** Newest first. */
    static List<Item> list(File dir) {
        List<Item> items = new ArrayList<>();
        File[] files = dir.listFiles((d, name) -> name.endsWith(".m4a"));
        if (files == null) return items;
        for (File audio : files) {
            JSONObject meta = readMeta(audio);
            if (meta != null) items.add(new Item(audio, meta));
        }
        Collections.sort(items, (a, b) -> Long.compare(b.audio.lastModified(), a.audio.lastModified()));
        return items;
    }

    static int countWaiting(File dir) {
        int n = 0;
        for (Item i : list(dir)) if (!i.uploaded()) n++;
        return n;
    }

    static JSONObject readMeta(File audio) {
        File f = metaFile(audio);
        if (!f.exists()) return null;
        try (InputStream in = new FileInputStream(f)) {
            byte[] buf = new byte[(int) f.length()];
            int read = 0;
            while (read < buf.length) {
                int c = in.read(buf, read, buf.length - read);
                if (c < 0) break;
                read += c;
            }
            return new JSONObject(new String(buf, 0, read, StandardCharsets.UTF_8));
        } catch (Exception e) {
            return null;
        }
    }

    static void writeMeta(File audio, JSONObject meta) throws Exception {
        try (OutputStream out = new FileOutputStream(metaFile(audio))) {
            out.write(meta.toString().getBytes(StandardCharsets.UTF_8));
        }
    }

    static void delete(File audio) {
        metaFile(audio).delete();
        audio.delete();
    }

    /** Removes uploaded recordings older than KEEP_DAYS. Waiting ones are never removed. */
    static void prune(File dir) {
        long cutoff = System.currentTimeMillis() - KEEP_DAYS * 24L * 60 * 60 * 1000;
        for (Item i : list(dir)) {
            if (i.uploaded() && i.audio.lastModified() < cutoff) delete(i.audio);
        }
    }
}
