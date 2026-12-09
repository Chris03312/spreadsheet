package com.callcenter.gateway;

import android.Manifest;
import android.app.ActionBar;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.media.MediaPlayer;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.provider.Settings;
import android.text.InputType;
import android.text.TextUtils;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.MenuItem;
import android.view.View;
import android.view.ViewGroup;
import android.widget.AdapterView;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.Switch;
import android.widget.EditText;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.Spinner;
import android.widget.TextView;
import android.widget.Toast;

import java.io.File;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.TimeZone;

/**
 * The app's screens: Home (status + menu), Recordings (calls recorded on this
 * phone), Settings (login, recording, call setup checklist), SMS (SMS Gateway login, SMS setup checklist
 * and SIMs; blasts come from the softphone), How to use, and Activity.
 */
public class MainActivity extends Activity {
    private static final int REQUEST_PERMISSIONS = 1;

    private static final String[] SOURCES = { Prefs.SOURCE_MIC, Prefs.SOURCE_VOICE_CALL, Prefs.SOURCE_VOICE_COMMUNICATION };
    private static final String[] SOURCE_LABELS = {
            "Microphone, speaker on (works on most phones)",
            "Voice call line (clean; only some Android 7-8 phones)",
            "Voice communication",
    };

    // Colors
    private static final int INDIGO = Color.parseColor("#4F46E5");
    private static final int BG = Color.parseColor("#F3F4F8");
    private static final int TEXT = Color.parseColor("#111827");
    private static final int MUTED = Color.parseColor("#6B7280");
    private static final int GREEN = Color.parseColor("#16A34A");
    private static final int AMBER = Color.parseColor("#D97706");
    private static final int RED = Color.parseColor("#DC2626");
    private static final int BORDER = Color.parseColor("#E5E7EB");

    private enum Screen { HOME, RECORDINGS, SETTINGS, SMS, GUIDE, ACTIVITY }

    private Prefs prefs;
    private Screen screen = Screen.HOME;
    private MediaPlayer player;
    private File playing;
    private TextView activityLog;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prefs = new Prefs(this);
        getWindow().getDecorView().setBackgroundColor(BG);
        GatewayService.start(this);
        show(Screen.HOME);
    }

    @Override
    protected void onResume() {
        super.onResume();
        GatewayService.start(this); // picks up newly granted permissions
        show(screen);
        GatewayLog.setListener(text -> {
            if (screen == Screen.ACTIVITY && activityLog != null) activityLog.setText(text);
            else if (screen == Screen.HOME) show(Screen.HOME);
        });
        GatewayService service = GatewayService.running;
        if (service != null) {
            service.uploader().setListener(() -> runOnUiThread(() -> {
                if (screen == Screen.RECORDINGS || screen == Screen.HOME) show(screen);
            }));
            service.blast().setListener(() -> { if (screen == Screen.HOME || screen == Screen.SMS) show(screen); });
        }
    }

    @Override
    protected void onPause() {
        GatewayLog.setListener(null);
        GatewayService service = GatewayService.running;
        if (service != null) {
            service.uploader().setListener(null);
            service.blast().setListener(null);
        }
        stopPlayback();
        super.onPause();
    }

    @Override
    public void onBackPressed() {
        if (screen != Screen.HOME) show(Screen.HOME);
        else super.onBackPressed();
    }

    @Override
    public boolean onOptionsItemSelected(MenuItem item) {
        if (item.getItemId() == android.R.id.home) {
            show(Screen.HOME);
            return true;
        }
        return super.onOptionsItemSelected(item);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        GatewayService.start(this);
        show(screen);
    }

    // ---- Navigation ----

    private void show(Screen s) {
        if (s != Screen.RECORDINGS) stopPlayback();
        screen = s;
        activityLog = null;
        ActionBar bar = getActionBar();
        if (bar != null) {
            bar.setDisplayHomeAsUpEnabled(s != Screen.HOME);
            bar.setTitle(s == Screen.HOME ? "Call Gateway" : title(s));
        }
        LinearLayout page = page();
        switch (s) {
            case RECORDINGS: buildRecordings(page); break;
            case SETTINGS: buildSettings(page); break;
            case SMS: buildSms(page); break;
            case GUIDE: buildGuide(page); break;
            case ACTIVITY: buildActivity(page); break;
            default: buildHome(page);
        }
        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(BG);
        scroll.addView(page);
        setContentView(scroll);
    }

    private static String title(Screen s) {
        switch (s) {
            case RECORDINGS: return "Recordings";
            case SETTINGS: return "Call Settings";
            case SMS: return "SMS Settings";
            case GUIDE: return "How to use";
            default: return "Activity";
        }
    }

    // ---- Home ----

    private void buildHome(LinearLayout page) {
        GatewayService service = GatewayService.running;
        int problems = callProblems().size();
        int smsProblems = smsProblems().size();

        // Status card
        int color;
        String headline;
        String detail;
        boolean on = prefs.enabled();
        if (!on) {
            color = MUTED;
            headline = "Off";
            detail = "The PC can't place calls through this phone. Turn it on to take calls again.";
        } else if (service == null) {
            color = AMBER;
            headline = "Starting…";
            detail = "";
        } else if (service.serverError() != null) {
            color = RED;
            headline = "Not running";
            detail = service.serverError() + "\nOpen Settings and try another port.";
        } else if (service.isInCall()) {
            color = GREEN;
            headline = service.isRecording() ? "On a call · recording" : "On a call";
            detail = "Calls are on speaker so both sides are recorded.";
        } else if (problems > 0) {
            color = AMBER;
            headline = "Setup needed";
            detail = problems + " item" + (problems == 1 ? "" : "s") + " to fix in Call Settings.";
        } else if (!service.isLinked()) {
            color = AMBER;
            headline = "Waiting for the PC";
            detail = "Enter the details below in the softphone's settings and click Save.";
        } else {
            color = GREEN;
            String agent = service.linkedAgent();
            String server = service.linkedServer();
            headline = "Connected to softphone";
            detail = (agent != null ? "In use by " + agent + "'s softphone" : "In use by a softphone")
                    + (server != null ? " on " + server : "") + ".\n"
                    + (service.lastContact() > 0 ? "Last contact " + ago(service.lastContact()) + ". " : "")
                    + "Ready for calls; every answered call is recorded.";
        }
        LinearLayout status = card(page);
        LinearLayout row = new LinearLayout(this);
        row.setGravity(Gravity.CENTER_VERTICAL);
        View dot = new View(this);
        dot.setBackground(round(color, dp(7)));
        row.addView(dot, new LinearLayout.LayoutParams(dp(14), dp(14)));
        TextView h = text(headline, 20, TEXT);
        h.setTypeface(Typeface.DEFAULT_BOLD);
        h.setPadding(dp(10), 0, 0, 0);
        row.addView(h);
        status.addView(row);
        if (!detail.isEmpty()) {
            TextView d = text(detail, 14, MUTED);
            d.setPadding(0, dp(6), 0, 0);
            status.addView(d);
        }
        // On / off. Not during a call: stopping then would lose the recording.
        boolean inCall = service != null && service.isInCall();
        Switch toggle = new Switch(this);
        toggle.setText(inCall ? "Call Gateway on (switch off after the call)" : on ? "Call Gateway on" : "Call Gateway off");
        toggle.setTextSize(16);
        toggle.setTextColor(TEXT);
        toggle.setChecked(on);
        toggle.setEnabled(!inCall);
        toggle.setPadding(0, dp(14), 0, dp(4));
        toggle.setOnCheckedChangeListener((v, checked) -> {
            prefs.setEnabled(checked);
            GatewayLog.add(checked ? "Call Gateway turned on" : "Call Gateway turned off");
            GatewayService s = GatewayService.running;
            if (!checked && !prefs.smsEnabled()) stopService(new Intent(this, GatewayService.class));
            else if (s == null) GatewayService.start(this);
            else s.applyCallSwitch();
            if (checked) requestCall(); // only the call permissions; asks nothing when they're allowed
            show(Screen.HOME);
            page.postDelayed(() -> { if (screen == Screen.HOME) show(Screen.HOME); }, 800);
        });
        status.addView(toggle, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        smsSwitch(status, Screen.HOME); // calls and SMS switched on and off from Home

        // Setup: what each gateway still needs, each opening its own checklist.
        LinearLayout setup = card(page);
        setup.addView(sectionLabel("Setup"));
        checkRow(setup, problems == 0 ? "Call Gateway: set up" : "Call Gateway: " + problems + " to set up", problems == 0, "Set up", v -> show(Screen.SETTINGS));
        checkRow(setup, smsProblems == 0 ? "SMS Gateway: set up" : "SMS Gateway: " + smsProblems + " to set up", smsProblems == 0, "Set up", v -> show(Screen.SMS));

        // What to type into the softphone
        LinearLayout login = card(page);
        login.addView(sectionLabel(service != null && service.isLinked()
                ? "Call login · entered in the softphone's Call setup"
                : "Call login · enter in the softphone's Call setup"));
        login.addView(keyValue("Phone address", service == null ? "…" : service.address()));
        login.addView(keyValue("Username", prefs.username()));
        login.addView(keyValue("Password", prefs.password()));
        if (service != null && (service.isLinked() || service.lastContact() > 0)) {
            Button reset = smallButton("Reset connection", v -> new AlertDialog.Builder(this)
                    .setTitle("Reset the connection?")
                    .setMessage("The softphone using this phone is disconnected, and the call and SMS passwords change. "
                            + "To connect again, enter the new details in the softphone's settings.")
                    .setPositiveButton("Reset", (d, w) -> {
                        GatewayService s = GatewayService.running;
                        if (s != null) s.resetConnection();
                        Toast.makeText(this, "Connection reset. Enter the new details in the softphone.", Toast.LENGTH_LONG).show();
                        show(Screen.HOME);
                    })
                    .setNegativeButton("Cancel", null)
                    .show());
            reset.setTextColor(RED);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            lp.topMargin = dp(8);
            login.addView(reset, lp);
        }

        // SMS login, like the call login (its own address, username and password)
        LinearLayout smsLogin = card(page);
        smsLogin.addView(sectionLabel("SMS login · enter in the softphone's SMS setup"));
        if (prefs.smsEnabled()) {
            smsLogin.addView(keyValue("Device address", service == null ? "…" : service.smsAddress()));
            smsLogin.addView(keyValue("Username", prefs.smsUsername()));
            smsLogin.addView(keyValue("Password", prefs.smsPassword()));
        } else {
            smsLogin.addView(text("SMS is off. Turn it on in SMS Settings to see its login.", 14, MUTED));
        }

        // Menu
        File dir = service == null ? null : service.recordingsDir();
        List<RecordingStore.Item> items = dir == null ? new ArrayList<>() : RecordingStore.list(dir);
        int waiting = 0;
        for (RecordingStore.Item i : items) if (!i.uploaded()) waiting++;
        String recSub = items.size() + " on this phone" + (waiting > 0 ? " · " + waiting + " waiting to upload" : "");

        // Call Settings and SMS Settings side by side, then the rest.
        LinearLayout grid1 = gridRow(page);
        tile(grid1, R.drawable.ic_tile_call, "Call Settings", problems > 0 ? problems + " to fix" : "Login, recording, permissions", problems > 0 ? AMBER : 0, () -> show(Screen.SETTINGS));
        boolean smsOn = prefs.smsEnabled();
        boolean blasting = service != null && service.blast().isRunning();
        tile(grid1, R.drawable.ic_tile_sms, "SMS Settings", blasting ? service.blast().progress() : smsProblems > 0 ? smsProblems + " to fix" : smsOn ? "On · login and SIMs" : "Off · login and SIMs",
                blasting || (smsOn && smsProblems == 0) ? GREEN : smsProblems > 0 ? AMBER : 0, () -> show(Screen.SMS));
        LinearLayout grid2 = gridRow(page);
        tile(grid2, R.drawable.ic_tile_recordings, "Recordings", recSub, 0, () -> show(Screen.RECORDINGS));
        tile(grid2, R.drawable.ic_tile_guide, "How to use", "Setup and daily use", 0, () -> show(Screen.GUIDE));
        LinearLayout grid3 = gridRow(page);
        tile(grid3, R.drawable.ic_tile_activity, "Activity", "Recent calls and events", 0, () -> show(Screen.ACTIVITY));
    }

    // ---- Recordings ----

    private void buildRecordings(LinearLayout page) {
        GatewayService service = GatewayService.running;
        if (service == null) {
            page.addView(text("Starting…", 15, MUTED));
            return;
        }
        List<RecordingStore.Item> items = RecordingStore.list(service.recordingsDir());
        int waiting = 0;
        for (RecordingStore.Item i : items) if (!i.uploaded()) waiting++;

        TextView summary = text(items.isEmpty()
                ? "No recordings yet. Every answered call is recorded and appears here."
                : items.size() + " recording" + (items.size() == 1 ? "" : "s") + " on this phone (kept "
                    + RecordingStore.KEEP_DAYS + " days after reaching the PC)."
                    + (waiting > 0 ? "\n" + waiting + " still waiting to upload." : ""), 14, MUTED);
        summary.setPadding(dp(4), 0, dp(4), dp(8));
        page.addView(summary);
        if (waiting > 0) {
            page.addView(primaryButton("Upload waiting recordings now", v -> {
                service.uploader().retryPending();
                Toast.makeText(this, "Uploading…", Toast.LENGTH_SHORT).show();
            }));
        }

        for (final RecordingStore.Item item : items) {
            LinearLayout c = card(page);
            boolean inbound = "inbound".equals(item.direction());
            TextView number = text((inbound ? "↙ " : "↗ ") + (item.phoneNumber().isEmpty() ? "Unknown number" : item.phoneNumber()), 17, TEXT);
            number.setTypeface(Typeface.DEFAULT_BOLD);
            c.addView(number);
            c.addView(text((inbound ? "Incoming" : "Outgoing") + " · " + localTime(item.startedAt()) + " · " + duration(item.durationSec()), 13, MUTED));
            TextView st = text(item.uploaded() ? "Saved on the PC" : "Waiting to upload", 13, item.uploaded() ? GREEN : AMBER);
            st.setPadding(0, dp(4), 0, dp(6));
            c.addView(st);

            LinearLayout actions = new LinearLayout(this);
            boolean isPlaying = item.audio.equals(playing);
            Button play = smallButton(isPlaying ? "■ Stop" : "▶ Play", v -> {
                if (item.audio.equals(playing)) stopPlayback();
                else startPlayback(item.audio);
                show(Screen.RECORDINGS);
            });
            actions.addView(play);
            Button delete = smallButton("Delete", v -> new AlertDialog.Builder(this)
                    .setTitle("Delete this recording?")
                    .setMessage(item.uploaded()
                            ? "It stays saved on the PC."
                            : "It has NOT reached the PC yet and will be lost.")
                    .setPositiveButton("Delete", (d, w) -> {
                        if (item.audio.equals(playing)) stopPlayback();
                        RecordingStore.delete(item.audio);
                        show(Screen.RECORDINGS);
                    })
                    .setNegativeButton("Cancel", null)
                    .show());
            delete.setTextColor(RED);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            lp.leftMargin = dp(8);
            actions.addView(delete, lp);
            c.addView(actions);
        }
    }

    private void startPlayback(File audio) {
        stopPlayback();
        try {
            player = new MediaPlayer();
            player.setDataSource(audio.getAbsolutePath());
            player.setOnCompletionListener(mp -> {
                stopPlayback();
                if (screen == Screen.RECORDINGS) show(Screen.RECORDINGS);
            });
            player.prepare();
            player.start();
            playing = audio;
        } catch (Exception e) {
            stopPlayback();
            Toast.makeText(this, "Can't play this recording.", Toast.LENGTH_SHORT).show();
        }
    }

    private void stopPlayback() {
        if (player != null) {
            try {
                player.stop();
            } catch (IllegalStateException ignored) {
                // not started
            }
            player.release();
        }
        player = null;
        playing = null;
    }

    // ---- Settings ----

    private void buildSettings(LinearLayout page) {
        GatewayService service = GatewayService.running;

        // Setup checklist
        LinearLayout check = card(page);
        check.addView(sectionLabel("Call Gateway setup"));
        checkRow(check, "Phone: dial and follow calls", granted(Manifest.permission.CALL_PHONE) && granted(Manifest.permission.READ_PHONE_STATE), "Allow", v -> requestCall());
        if (Build.VERSION.SDK_INT >= 28) {
            checkRow(check, "End calls from the PC", granted(Manifest.permission.ANSWER_PHONE_CALLS), "Allow", v -> requestCall());
        }
        checkRow(check, "Call log: caller's number on incoming calls", granted(Manifest.permission.READ_CALL_LOG), "Allow", v -> requestCall());
        checkRow(check, "Microphone: recording", granted(Manifest.permission.RECORD_AUDIO), "Allow", v -> requestCall());
        if (Build.VERSION.SDK_INT >= 29) {
            checkRow(check, "Accessibility: record during calls", accessibilityEnabled(this), "Open",
                    v -> startActivity(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)));
        }
        if (Build.VERSION.SDK_INT >= 23) { // battery optimisation (Doze) is Android 6+
            PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
            checkRow(check, "Keep running: battery saving off", pm.isIgnoringBatteryOptimizations(getPackageName()), "Fix", v -> askBatteryExemption());
        }
        TextView tip = text("On Xiaomi, Oppo, Vivo, Realme and Huawei phones also turn on Autostart and set Battery to \"No restrictions\" for Call Gateway in the phone's Settings → Apps.", 12, MUTED);
        tip.setPadding(0, dp(8), 0, 0);
        check.addView(tip);
        if (Build.VERSION.SDK_INT >= 33 && !accessibilityEnabled(this)) { // APK installs get "Restricted setting"
            TextView restricted = text("Accessibility switch greyed out (\"Restricted setting\")? Open Settings → Apps → Call Gateway, tap the three dots ⋮ at the top right → Allow restricted settings, then switch it on again.", 12, MUTED);
            restricted.setPadding(0, dp(8), 0, 0);
            check.addView(restricted);
        }

        // Login for the softphone
        LinearLayout login = card(page);
        login.addView(sectionLabel("Login used by the softphone"));
        if (service != null) login.addView(keyValue("Phone address", service.address()));
        login.addView(label("Username"));
        final EditText username = field(prefs.username(), InputType.TYPE_CLASS_TEXT);
        login.addView(username);
        login.addView(label("Password"));
        final EditText password = field(prefs.password(), InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD);
        login.addView(password);
        login.addView(label("Port"));
        final EditText port = field(String.valueOf(prefs.port()), InputType.TYPE_CLASS_NUMBER);
        login.addView(port);
        login.addView(primaryButton("Save login", v -> saveLogin(username, password, port)));

        // SIM (dual-SIM phones)
        final List<Sims.Sim> sims = Sims.list(this);
        if (Build.VERSION.SDK_INT >= 23 && sims.size() > 1) { // choosing the call SIM is Android 6+
            LinearLayout simCard = card(page);
            simCard.addView(sectionLabel("SIM for calls"));
            simNumbers(simCard);
            final List<String> labels = new ArrayList<>();
            labels.add("Phone's default SIM");
            int selected = 0;
            for (int i = 0; i < sims.size(); i++) {
                labels.add(sims.get(i).label);
                if (sims.get(i).handle.getId().equals(prefs.simAccountId())) selected = i + 1;
            }
            Spinner simPicker = new Spinner(this);
            simPicker.setAdapter(new ArrayAdapter<>(this, android.R.layout.simple_spinner_dropdown_item, labels));
            simPicker.setSelection(selected);
            simPicker.setOnItemSelectedListener(new AdapterView.OnItemSelectedListener() {
                @Override
                public void onItemSelected(AdapterView<?> parent, View view, int position, long id) {
                    String chosen = position == 0 ? "" : sims.get(position - 1).handle.getId();
                    if (!chosen.equals(prefs.simAccountId())) {
                        prefs.setSimAccountId(chosen);
                        GatewayService.simChanged();
                        show(Screen.SETTINGS);
                    }
                }

                @Override
                public void onNothingSelected(AdapterView<?> parent) {}
            });
            simCard.addView(simPicker);
            if (Sims.probablyAsksEveryTime(this, prefs.simAccountId())) {
                TextView ask = text("This phone seems set to ask which SIM to use for each call. Pick a SIM above so calls from the PC dial by themselves.", 13, AMBER);
                ask.setPadding(0, dp(6), 0, 0);
                simCard.addView(ask);
            }
            TextView simTip = text("Calls from the PC go out on this SIM. If the phone is set to \"Ask every time\", pick a SIM here, or every call waits for someone to tap a SIM on the phone. Incoming calls on either SIM are recorded.", 12, MUTED);
            simTip.setPadding(0, dp(6), 0, 0);
            simCard.addView(simTip);
        }

        // Recording
        LinearLayout rec = card(page);
        rec.addView(sectionLabel("Recording"));
        CheckBox speaker = new CheckBox(this);
        speaker.setText("Put calls on speaker (needed to record the customer)");
        speaker.setTextColor(TEXT);
        speaker.setChecked(prefs.speaker());
        speaker.setOnCheckedChangeListener((b, on) -> prefs.setSpeaker(on));
        rec.addView(speaker);
        rec.addView(label("Audio source"));
        Spinner source = new Spinner(this);
        source.setAdapter(new ArrayAdapter<>(this, android.R.layout.simple_spinner_dropdown_item, SOURCE_LABELS));
        int current = 0;
        for (int i = 0; i < SOURCES.length; i++) if (SOURCES[i].equals(prefs.audioSource())) current = i;
        source.setSelection(current);
        source.setOnItemSelectedListener(new AdapterView.OnItemSelectedListener() {
            @Override
            public void onItemSelected(AdapterView<?> parent, View view, int position, long id) {
                prefs.setAudioSource(SOURCES[position]);
            }

            @Override
            public void onNothingSelected(AdapterView<?> parent) {}
        });
        rec.addView(source);
    }

    private void checkRow(LinearLayout parent, String label, boolean ok, String fix, View.OnClickListener onFix) {
        LinearLayout row = new LinearLayout(this);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setPadding(0, dp(4), 0, dp(4));
        // A drawn dot, not an emoji: Android 4.4's fonts have no emoji.
        View dot = new View(this);
        dot.setBackground(round(ok ? GREEN : RED, dp(5)));
        LinearLayout.LayoutParams dotLp = new LinearLayout.LayoutParams(dp(10), dp(10));
        dotLp.rightMargin = dp(10);
        row.addView(dot, dotLp);
        TextView t = text(label, 14, TEXT);
        row.addView(t, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        if (!ok) row.addView(smallButton(fix, onFix));
        parent.addView(row);
    }

    /** What still blocks calls or recording (Home's Setup card, Call Settings). */
    private List<String> callProblems() {
        List<String> p = new ArrayList<>();
        if (!granted(Manifest.permission.CALL_PHONE) || !granted(Manifest.permission.READ_PHONE_STATE)) p.add("phone");
        if (Build.VERSION.SDK_INT >= 28 && !granted(Manifest.permission.ANSWER_PHONE_CALLS)) p.add("end calls");
        if (!granted(Manifest.permission.RECORD_AUDIO)) p.add("microphone");
        if (Build.VERSION.SDK_INT >= 29 && !accessibilityEnabled(this)) p.add("accessibility");
        if (!keepsRunning()) p.add("battery");
        return p;
    }

    /** What still blocks sending texts (Home's Setup card, SMS Settings). Reading the SIMs is optional. */
    private List<String> smsProblems() {
        List<String> p = new ArrayList<>();
        if (!granted(Manifest.permission.SEND_SMS)) p.add("sms");
        if (!keepsRunning()) p.add("battery");
        return p;
    }

    private boolean keepsRunning() {
        return Build.VERSION.SDK_INT < 23 || ((PowerManager) getSystemService(POWER_SERVICE)).isIgnoringBatteryOptimizations(getPackageName());
    }

    private void saveLogin(EditText username, EditText password, EditText portField) {
        String user = username.getText().toString().trim();
        String pass = password.getText().toString();
        int p;
        try {
            p = Integer.parseInt(portField.getText().toString().trim());
        } catch (NumberFormatException e) {
            p = 0;
        }
        if (user.isEmpty() || pass.length() < 4 || p < 1024 || p > 65535) {
            Toast.makeText(this, "Username, a password of 4+ characters, and a port from 1024 to 65535.", Toast.LENGTH_LONG).show();
            return;
        }
        prefs.saveLogin(user, pass, p);
        GatewayService service = GatewayService.running;
        if (service != null) service.restartServer();
        Toast.makeText(this, "Saved. Update the softphone settings to match.", Toast.LENGTH_LONG).show();
        show(Screen.SETTINGS);
    }

    /** The Call Gateway's permissions only. */
    private void requestCall() {
        List<String> needed = new ArrayList<>();
        needed.add(Manifest.permission.CALL_PHONE);
        needed.add(Manifest.permission.READ_PHONE_STATE);
        needed.add(Manifest.permission.READ_CALL_LOG);
        needed.add(Manifest.permission.RECORD_AUDIO);
        if (Build.VERSION.SDK_INT >= 26) needed.add(Manifest.permission.ANSWER_PHONE_CALLS);
        request(needed);
    }

    /** Asks for whichever of these isn't allowed yet. */
    private void request(List<String> needed) {
        List<String> missing = new ArrayList<>();
        for (String p : needed) if (!granted(p)) missing.add(p);
        if (missing.isEmpty() || Build.VERSION.SDK_INT < 23) return; // below 6 they're granted at install
        requestPermissions(missing.toArray(new String[0]), REQUEST_PERMISSIONS);
    }

    private void request(String permission) {
        List<String> one = new ArrayList<>();
        one.add(permission);
        request(one);
    }

    @android.annotation.TargetApi(23)
    private void askBatteryExemption() {
        try {
            startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName())));
        } catch (Exception e) {
            startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
        }
    }

    // ---- SMS ----

    /** The SMS Gateway on/off switch, on Home and on SMS Settings (then redraws `back`). */
    private void smsSwitch(LinearLayout parent, Screen back) {
        boolean on = prefs.smsEnabled();
        Switch toggle = new Switch(this);
        toggle.setText(on ? "SMS Gateway on" : "SMS Gateway off");
        toggle.setTextSize(16);
        toggle.setTextColor(TEXT);
        toggle.setChecked(on);
        toggle.setPadding(0, dp(10), 0, dp(4));
        toggle.setOnCheckedChangeListener((v, checked) -> {
            prefs.setSmsEnabled(checked);
            GatewayLog.add(checked ? "SMS Gateway turned on" : "SMS Gateway turned off");
            GatewayService s = GatewayService.running;
            if (!checked && !prefs.enabled()) stopService(new Intent(this, GatewayService.class));
            else if (s == null) GatewayService.start(this);
            else s.restartSmsServer();
            if (checked) request(Manifest.permission.SEND_SMS); // only SMS: no call permissions
            show(back);
        });
        parent.addView(toggle, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
    }

    private void buildSms(LinearLayout page) {
        GatewayService service = GatewayService.running;
        boolean on = prefs.smsEnabled();
        boolean allowed = granted(Manifest.permission.SEND_SMS);

        int color;
        String headline;
        String detail;
        if (!on) {
            color = MUTED;
            headline = "Off";
            detail = "The softphone can't send texts through this phone.";
        } else if (service == null) {
            color = AMBER;
            headline = "Starting…";
            detail = "";
        } else if (service.smsServerError() != null) {
            color = RED;
            headline = "Not running";
            detail = service.smsServerError() + "\nTry another port under SMS login.";
        } else if (!allowed) {
            color = AMBER;
            headline = "Allow SMS";
            detail = "Tap Allow below so the app can send texts.";
        } else {
            color = GREEN;
            headline = "Ready to send SMS";
            detail = service.smsLastContact() > 0
                    ? "Last contact from the PC " + ago(service.smsLastContact()) + "."
                    : "Enter the details below in the PC server.";
        }
        LinearLayout status = card(page);
        LinearLayout row = new LinearLayout(this);
        row.setGravity(Gravity.CENTER_VERTICAL);
        View dot = new View(this);
        dot.setBackground(round(color, dp(7)));
        row.addView(dot, new LinearLayout.LayoutParams(dp(14), dp(14)));
        TextView h = text(headline, 20, TEXT);
        h.setTypeface(Typeface.DEFAULT_BOLD);
        h.setPadding(dp(10), 0, 0, 0);
        row.addView(h);
        status.addView(row);
        if (!detail.isEmpty()) {
            TextView d = text(detail, 14, MUTED);
            d.setPadding(0, dp(6), 0, 0);
            status.addView(d);
        }
        smsSwitch(status, Screen.SMS);

        LinearLayout check = card(page);
        check.addView(sectionLabel("SMS Gateway setup"));
        checkRow(check, "SMS: send texts", allowed, "Allow", v -> request(Manifest.permission.SEND_SMS));
        checkRow(check, "SIMs: see which SIM sends (dual SIM)", granted(Manifest.permission.READ_PHONE_STATE), "Allow", v -> request(Manifest.permission.READ_PHONE_STATE));
        if (Build.VERSION.SDK_INT >= 23) checkRow(check, "Keep running: battery saving off", keepsRunning(), "Fix", v -> askBatteryExemption());

        LinearLayout login = card(page);
        login.addView(sectionLabel("Enter in the PC server"));
        login.addView(keyValue("Device address", service == null ? "…" : service.smsAddress()));
        login.addView(keyValue("Username", prefs.smsUsername()));
        login.addView(keyValue("Password", prefs.smsPassword()));

        LinearLayout sims = card(page);
        sims.addView(sectionLabel("SIMs"));
        simNumbers(sims);
        sims.addView(label("Send SMS from"));
        smsSimPicker(sims);

        LinearLayout edit = card(page);
        edit.addView(sectionLabel("SMS login"));
        edit.addView(label("Username"));
        final EditText username = field(prefs.smsUsername(), InputType.TYPE_CLASS_TEXT);
        edit.addView(username);
        edit.addView(label("Password"));
        final EditText password = field(prefs.smsPassword(), InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD);
        edit.addView(password);
        edit.addView(label("Port"));
        final EditText port = field(String.valueOf(prefs.smsPort()), InputType.TYPE_CLASS_NUMBER);
        edit.addView(port);
        edit.addView(primaryButton("Save SMS login", v -> saveSmsLogin(username, password, port)));
        TextView tip = text("Separate from the call login, so the softphone can't send texts. Change it here, then update the PC server to match.", 12, MUTED);
        edit.addView(tip);

        if (service != null && service.blast().isRunning()) {
            LinearLayout run = card(page);
            run.addView(sectionLabel("Blast from the softphone"));
            run.addView(text(service.blast().progress(), 14, TEXT));
            run.addView(primaryButton("Stop blast", v -> service.blast().stop()));
        }
    }

    private void saveSmsLogin(EditText username, EditText password, EditText portField) {
        String user = username.getText().toString().trim();
        String pass = password.getText().toString();
        int p;
        try {
            p = Integer.parseInt(portField.getText().toString().trim());
        } catch (NumberFormatException e) {
            p = 0;
        }
        if (user.isEmpty() || pass.length() < 4 || p < 1024 || p > 65535) {
            Toast.makeText(this, "Username, a password of 4+ characters, and a port from 1024 to 65535.", Toast.LENGTH_LONG).show();
            return;
        }
        if (p == prefs.port()) {
            Toast.makeText(this, "Port " + p + " is the call API's. Pick another one.", Toast.LENGTH_LONG).show();
            return;
        }
        prefs.saveSmsLogin(user, pass, p);
        GatewayService service = GatewayService.running;
        if (service != null) service.restartSmsServer();
        Toast.makeText(this, "Saved. Update the PC server to match.", Toast.LENGTH_LONG).show();
        show(Screen.SMS);
    }

    /** Each SIM by slot with its number ("Number unknown" when the SIM doesn't store it). */
    private void simNumbers(LinearLayout parent) {
        List<Sims.SimCard> cards = Sims.cards(this);
        if (cards.isEmpty()) {
            parent.addView(text(Build.VERSION.SDK_INT < 22
                    ? "This Android version can't tell SIM 1 from SIM 2: the phone's default SIM is used (SIM choice needs Android 5.1 or newer)."
                    : granted(Manifest.permission.READ_PHONE_STATE) ? "No SIM found." : "Allow Phone access in Call Settings to see the SIMs.", 13, MUTED));
            return;
        }
        for (Sims.SimCard c : cards) parent.addView(keyValue(c.label(), c.numberOrUnknown()));
    }

    private void smsSimPicker(LinearLayout parent) {
        final List<Sims.SimCard> cards = Sims.cards(this);
        List<String> labels = new ArrayList<>();
        labels.add("Phone's default SIM");
        int selected = 0;
        for (int i = 0; i < cards.size(); i++) {
            Sims.SimCard c = cards.get(i);
            labels.add(c.label() + " · " + c.numberOrUnknown());
            if (c.subId == prefs.smsSubId()) selected = i + 1;
        }
        Spinner picker = new Spinner(this);
        picker.setAdapter(new ArrayAdapter<>(this, android.R.layout.simple_spinner_dropdown_item, labels));
        picker.setSelection(selected);
        picker.setOnItemSelectedListener(new AdapterView.OnItemSelectedListener() {
            @Override
            public void onItemSelected(AdapterView<?> parent, View view, int position, long id) {
                int picked = position == 0 ? -1 : cards.get(position - 1).subId;
                if (picked == prefs.smsSubId()) return;
                prefs.setSmsSubId(picked);
                GatewayService.simChanged();
            }

            @Override
            public void onNothingSelected(AdapterView<?> parent) {}
        });
        parent.addView(picker);
    }

    // ---- How to use ----

    private void buildGuide(LinearLayout page) {
        guideSection(page, "1. Set up this phone (once)", new String[] {
                "Put a SIM with load in the phone and connect it to the office Wi-Fi.",
                "The office Wi-Fi doesn't need internet. If the phone says \"This network has no internet access\", choose Stay connected (and \"Don't ask again\"). Calls use the SIM, not the internet.",
                "On Home, switch on Call Gateway (it starts off) and allow what it asks. Then open Call Settings and tap every button in Call Gateway setup until every item shows a green dot. The Setup card on Home shows what is left.",
                "Android 10 or newer: in Accessibility, open Call Gateway (under Downloaded / Installed apps) and switch it on. Without it, calls can't be recorded.",
                "Android 13 or newer: if the Call Gateway switch is greyed out or says \"Restricted setting\", open the phone's Settings → Apps → Call Gateway (App info), tap the three dots ⋮ at the top right, tap Allow restricted settings and confirm with your PIN. Then go back to Accessibility and switch Call Gateway on. (The three dots only show this option after you have tried the switch once.)",
                "Xiaomi, Oppo, Vivo, Realme, Huawei: in the phone's Settings → Apps → Call Gateway, turn on Autostart and set Battery to \"No restrictions\".",
                "Ask your admin to reserve this phone's IP address on the router so it never changes.",
                "Dual SIM: in Call Settings → SIM for calls, pick the SIM to call from (needed if the phone asks which SIM to use for each call).",
        });
        guideSection(page, "2. Connect it to the softphone (once)", new String[] {
                "On the PC, open a spreadsheet and expand the softphone, then click Set up phone (or the gear icon).",
                "Enter the Phone address (IP and port), Username and Password shown on this app's Home screen.",
                "Click Check device: it should say \"Recording is ready\". Then click Save.",
                "This app's Home screen then shows \"Ready for calls\".",
        });
        guideSection(page, "3. Every day", new String[] {
                "Keep this phone plugged in, with Call Gateway running, on the desk near you.",
                "Make calls from the PC: select a row and click Call. The phone dials by itself on speaker.",
                "Talk normally near the phone. Both sides are recorded.",
                "End the call with End Call on the PC or the red button on the phone. Either one ends it on both.",
                "Incoming calls ring on the phone and show on the PC. Answer them on the phone.",
        });
        guideSection(page, "4. Recordings", new String[] {
                "Every answered call is recorded and sent to the PC a few seconds after it ends.",
                "On the PC: open the row's History (clock icon), expand the call and click Play recording.",
                "On this phone: Recordings lists the calls recorded here. \"Saved on the PC\" means it reached the PC; \"Waiting to upload\" means it will upload when the PC is reachable.",
                "Recordings stay on this phone for " + RecordingStore.KEEP_DAYS + " days after reaching the PC, then are removed here (the PC keeps them).",
        });
        guideSection(page, "5. SMS: let the softphone send texts", new String[] {
                "On Home, switch on SMS Gateway (it starts off, on its own: calls don't need to be on). Tap Allow when it asks to send SMS.",
                "In SMS Settings, tap every button in SMS Gateway setup until every item shows a green dot. \"SIMs\" is needed only to pick the sending SIM on a dual-SIM phone.",
                "Under SIMs, check the SIM numbers (\"Number unknown\" just means the SIM doesn't store its own number), then pick the SIM in Send SMS from.",
                "Enter the Device address, Username and Password from Enter in the PC server into the PC server's SMS settings.",
                "This SMS login is separate from the call login. Change it under SMS login, then update the PC server to match.",
                "Texts go out on the chosen SIM, so keep load on it.",
        });
        guideSection(page, "6. If something goes wrong", new String[] {
                "\"Cannot reach your phone\" on the PC: check that this app is open and the phone is on the office Wi-Fi, and that the address matches.",
                "\"Wrong username or password\": copy them again from this app's Home screen.",
                "Recording is quiet: keep \"Put calls on speaker\" on and the phone close to you; try another Audio source in Call Settings.",
                "Can't switch on Accessibility (\"Restricted setting\"): App info → three dots ⋮ → Allow restricted settings, then try the switch again. See step 1.",
                "Calls stop working after a while: the phone closed the app to save battery. Redo the Keep running and Autostart steps.",
                "SMS failed: check the SIM has load and signal, and that SMS is allowed in Call Settings.",
                "Moving the phone to another agent's softphone: tap Reset connection on Home. It disconnects the old softphone and makes new passwords; enter the new details in the new softphone.",
                "Activity (on Home) shows what happened with each call and SMS blast.",
        });
    }

    private void guideSection(LinearLayout page, String heading, String[] steps) {
        LinearLayout c = card(page);
        TextView h = text(heading, 16, INDIGO);
        h.setTypeface(Typeface.DEFAULT_BOLD);
        h.setPadding(0, 0, 0, dp(6));
        c.addView(h);
        for (String step : steps) {
            TextView t = text("•  " + step, 14, TEXT);
            t.setPadding(0, dp(3), 0, dp(3));
            t.setLineSpacing(0, 1.15f);
            c.addView(t);
        }
    }

    // ---- Activity ----

    private void buildActivity(LinearLayout page) {
        LinearLayout c = card(page);
        String log = GatewayLog.text();
        activityLog = text(log.isEmpty() ? "Nothing yet." : log, 12, TEXT);
        activityLog.setTypeface(Typeface.MONOSPACE);
        activityLog.setTextIsSelectable(true);
        c.addView(activityLog);
    }

    // ---- Helpers ----

    /** True when our accessibility service is switched on (needed on Android 10+). */
    static boolean accessibilityEnabled(Context context) {
        String enabled = Settings.Secure.getString(context.getContentResolver(), Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES);
        if (TextUtils.isEmpty(enabled)) return false;
        ComponentName ours = new ComponentName(context, RecordAccessibilityService.class);
        for (String s : enabled.split(":")) {
            if (ours.equals(ComponentName.unflattenFromString(s))) return true;
        }
        return false;
    }

    private boolean granted(String permission) {
        return Sims.granted(this, permission);
    }

    private static String localTime(String isoUtc) {
        try {
            SimpleDateFormat in = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US);
            in.setTimeZone(TimeZone.getTimeZone("UTC"));
            Date d = in.parse(isoUtc);
            return new SimpleDateFormat("MMM d, h:mm a", Locale.US).format(d);
        } catch (Exception e) {
            return isoUtc;
        }
    }

    /** "just now" / "5 min ago" / "2 h ago" / "Nov 26, 9:15 AM". */
    private static String ago(long millis) {
        long min = (System.currentTimeMillis() - millis) / 60000;
        if (min < 1) return "just now";
        if (min < 60) return min + " min ago";
        if (min < 24 * 60) return (min / 60) + " h ago";
        return new SimpleDateFormat("MMM d, h:mm a", Locale.US).format(new Date(millis));
    }

    private static String duration(long sec) {
        return (sec / 60) + ":" + String.format(Locale.US, "%02d", sec % 60);
    }

    private LinearLayout page() {
        LinearLayout p = new LinearLayout(this);
        p.setOrientation(LinearLayout.VERTICAL);
        p.setPadding(dp(14), dp(14), dp(14), dp(24));
        return p;
    }

    private LinearLayout card(LinearLayout parent) {
        LinearLayout c = new LinearLayout(this);
        c.setOrientation(LinearLayout.VERTICAL);
        c.setPadding(dp(16), dp(14), dp(16), dp(14));
        GradientDrawable bg = round(Color.WHITE, dp(12));
        bg.setStroke(dp(1), BORDER);
        c.setBackground(bg);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.bottomMargin = dp(12);
        parent.addView(c, lp);
        return c;
    }

    private LinearLayout gridRow(LinearLayout parent) {
        LinearLayout row = new LinearLayout(this);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.bottomMargin = dp(12);
        parent.addView(row, lp);
        return row;
    }

    private void tile(LinearLayout row, int icon, String title, String subtitle, int subtitleColor, Runnable onClick) {
        LinearLayout t = new LinearLayout(this);
        t.setOrientation(LinearLayout.VERTICAL);
        t.setPadding(dp(14), dp(16), dp(14), dp(16));
        GradientDrawable bg = round(Color.WHITE, dp(12));
        bg.setStroke(dp(1), BORDER);
        t.setBackground(bg);
        t.setClickable(true);
        t.setFocusable(true);
        t.setOnClickListener(v -> onClick.run());
        // A drawable, not an emoji: older phones' fonts (Android 4.4) have no emoji and draw nothing.
        ImageView i = new ImageView(this);
        i.setImageResource(icon);
        t.addView(i, new LinearLayout.LayoutParams(dp(28), dp(28)));
        TextView h = text(title, 16, TEXT);
        h.setTypeface(Typeface.DEFAULT_BOLD);
        h.setPadding(0, dp(6), 0, dp(2));
        t.addView(h);
        t.addView(text(subtitle, 12, subtitleColor != 0 ? subtitleColor : MUTED));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1);
        if (row.getChildCount() > 0) lp.leftMargin = dp(12);
        row.addView(t, lp);
    }

    private TextView sectionLabel(String s) {
        TextView t = text(s.toUpperCase(Locale.US), 12, INDIGO);
        t.setTypeface(Typeface.DEFAULT_BOLD);
        t.setPadding(0, 0, 0, dp(8));
        return t;
    }

    private View keyValue(String key, String value) {
        LinearLayout row = new LinearLayout(this);
        row.setPadding(0, dp(3), 0, dp(3));
        row.addView(text(key, 14, MUTED), new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        TextView v = text(value, 15, TEXT);
        v.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        v.setTextIsSelectable(true);
        row.addView(v);
        return row;
    }

    private TextView label(String s) {
        TextView t = text(s, 12, MUTED);
        t.setPadding(0, dp(6), 0, 0);
        return t;
    }

    private TextView text(String s, int sp, int color) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextColor(color);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        return t;
    }

    private EditText field(String value, int type) {
        EditText e = new EditText(this);
        e.setText(value);
        e.setInputType(type);
        e.setSingleLine(true);
        e.setTextColor(TEXT);
        return e;
    }

    private Button primaryButton(String s, View.OnClickListener onClick) {
        Button b = new Button(this);
        b.setText(s);
        b.setAllCaps(false);
        b.setTextColor(Color.WHITE);
        b.setBackground(round(INDIGO, dp(8)));
        b.setOnClickListener(onClick);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(46));
        lp.topMargin = dp(10);
        lp.bottomMargin = dp(10);
        b.setLayoutParams(lp);
        return b;
    }

    private Button smallButton(String s, View.OnClickListener onClick) {
        Button b = new Button(this);
        b.setText(s);
        b.setAllCaps(false);
        b.setTextColor(INDIGO);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        GradientDrawable bg = round(Color.WHITE, dp(8));
        bg.setStroke(dp(1), BORDER);
        b.setBackground(bg);
        b.setMinHeight(dp(38));
        b.setMinimumHeight(dp(38));
        b.setPadding(dp(14), 0, dp(14), 0);
        b.setOnClickListener(onClick);
        return b;
    }

    private static GradientDrawable round(int color, int radius) {
        GradientDrawable d = new GradientDrawable();
        d.setColor(color);
        d.setCornerRadius(radius);
        return d;
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }
}
