package com.callcenter.gateway;

import android.content.Context;
import android.content.SharedPreferences;

import java.security.SecureRandom;

/** The gateway's settings: API login, port, and how calls are recorded. */
final class Prefs {
    static final String SOURCE_MIC = "mic";
    static final String SOURCE_VOICE_CALL = "voice_call";
    static final String SOURCE_VOICE_COMMUNICATION = "voice_communication";

    private final SharedPreferences sp;

    Prefs(Context context) {
        sp = context.getSharedPreferences("gateway", Context.MODE_PRIVATE);
        if (!sp.contains("password")) {
            // First run: a random API password the agent copies into the softphone; both gateways off until switched on.
            sp.edit().putString("username", "admin").putString("password", randomPassword()).putBoolean("enabled", false).apply();
        } else if (!sp.contains("enabled")) {
            sp.edit().putBoolean("enabled", true).apply(); // installed before 2.5 and never switched: it was on, keep it on
        }
    }

    int port() { return sp.getInt("port", 8084); }
    String username() { return sp.getString("username", "admin"); }
    String password() { return sp.getString("password", ""); }
    boolean speaker() { return sp.getBoolean("speaker", true); }
    String audioSource() { return sp.getString("audio_source", SOURCE_MIC); }
    String webhooksJson() { return sp.getString("webhooks", "[]"); }
    /** Phone account id of the SIM used for outgoing calls; "" = the phone's default. */
    String simAccountId() { return sp.getString("sim_account", ""); }
    void setSimAccountId(String id) { sp.edit().putString("sim_account", id).apply(); }

    void saveLogin(String username, String password, int port) {
        sp.edit().putString("username", username).putString("password", password).putInt("port", port).apply();
    }

    // ---- SMS: its own API login and port, so the call login can't send texts ----
    boolean smsEnabled() { return sp.getBoolean("sms_enabled", false); }
    void setSmsEnabled(boolean on) { sp.edit().putBoolean("sms_enabled", on).apply(); }
    int smsPort() { return sp.getInt("sms_port", 8086); }
    String smsUsername() { return sp.getString("sms_username", "sms"); }
    String smsPassword() {
        if (!sp.contains("sms_password")) sp.edit().putString("sms_password", randomPassword()).apply();
        return sp.getString("sms_password", "");
    }
    void saveSmsLogin(String username, String password, int port) {
        sp.edit().putString("sms_username", username).putString("sms_password", password).putInt("sms_port", port).apply();
    }
    /** Subscription id of the SIM that sends texts; -1 = the phone's default. */
    int smsSubId() { return sp.getInt("sms_sub_id", -1); }
    void setSmsSubId(int id) { sp.edit().putInt("sms_sub_id", id).apply(); }

    /** The Call Gateway switch. Off = no calls through this phone (also after a reboot) until turned back on. */
    boolean enabled() { return sp.getBoolean("enabled", false); }
    void setEnabled(boolean on) { sp.edit().putBoolean("enabled", on).apply(); }

    void setSpeaker(boolean on) { sp.edit().putBoolean("speaker", on).apply(); }
    void setAudioSource(String source) { sp.edit().putString("audio_source", source).apply(); }
    void setWebhooksJson(String json) { sp.edit().putString("webhooks", json).apply(); }

    /** Reset connection: new call and SMS passwords, so a browser that had the old ones can't reconnect. */
    void newPasswords() {
        sp.edit().putString("password", randomPassword()).putString("sms_password", randomPassword()).apply();
    }

    private static String randomPassword() {
        String chars = "abcdefghjkmnpqrstuvwxyz23456789";
        SecureRandom random = new SecureRandom();
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < 10; i++) sb.append(chars.charAt(random.nextInt(chars.length())));
        return sb.toString();
    }
}
