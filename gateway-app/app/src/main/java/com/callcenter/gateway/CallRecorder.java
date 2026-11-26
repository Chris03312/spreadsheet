package com.callcenter.gateway;

import android.media.MediaRecorder;

import java.io.File;

/**
 * Records a call to .m4a (AAC). The call itself plays on the phone's
 * speaker, so the microphone hears both sides. Audio sources are tried in
 * order until one starts; some phones (often Android 7-8) also allow
 * VOICE_CALL, which records the line directly.
 */
final class CallRecorder {
    private MediaRecorder recorder;
    private File file;
    private String sourceName;

    boolean isRecording() { return recorder != null; }
    String sourceName() { return sourceName; }

    boolean start(File out, String preferred) {
        stopQuietly();
        for (int source : sources(preferred)) {
            MediaRecorder r = new MediaRecorder();
            try {
                r.setAudioSource(source);
                r.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4);
                r.setAudioEncoder(MediaRecorder.AudioEncoder.AAC);
                r.setAudioChannels(1);
                r.setAudioSamplingRate(44100);
                r.setAudioEncodingBitRate(64000);
                r.setOutputFile(out.getAbsolutePath());
                r.prepare();
                r.start();
                recorder = r;
                file = out;
                sourceName = name(source);
                return true;
            } catch (Exception e) {
                r.release();
                out.delete();
            }
        }
        return false;
    }

    /** Stops and returns the file, or null if nothing usable was recorded. */
    File stop() {
        if (recorder == null) return null;
        File result = file;
        try {
            recorder.stop();
        } catch (RuntimeException e) {
            // Stopped right after starting: no audio was written.
            if (result != null) result.delete();
            result = null;
        } finally {
            recorder.release();
            recorder = null;
            file = null;
        }
        return result;
    }

    private void stopQuietly() {
        File f = stop();
        if (f != null) f.delete();
    }

    private static int[] sources(String preferred) {
        if (Prefs.SOURCE_VOICE_CALL.equals(preferred)) {
            return new int[] { MediaRecorder.AudioSource.VOICE_CALL, MediaRecorder.AudioSource.VOICE_RECOGNITION, MediaRecorder.AudioSource.MIC };
        }
        if (Prefs.SOURCE_VOICE_COMMUNICATION.equals(preferred)) {
            return new int[] { MediaRecorder.AudioSource.VOICE_COMMUNICATION, MediaRecorder.AudioSource.VOICE_RECOGNITION, MediaRecorder.AudioSource.MIC };
        }
        // VOICE_RECOGNITION skips most noise filtering, which would otherwise
        // treat the far (speaker) side as noise.
        return new int[] { MediaRecorder.AudioSource.VOICE_RECOGNITION, MediaRecorder.AudioSource.MIC };
    }

    private static String name(int source) {
        switch (source) {
            case MediaRecorder.AudioSource.VOICE_CALL: return "voice call";
            case MediaRecorder.AudioSource.VOICE_COMMUNICATION: return "voice communication";
            case MediaRecorder.AudioSource.VOICE_RECOGNITION: return "microphone (unfiltered)";
            default: return "microphone";
        }
    }
}
