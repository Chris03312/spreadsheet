package com.callcenter.gateway;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.media.AudioManager;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.provider.Settings;
import android.telecom.PhoneAccountHandle;
import android.telecom.TelecomManager;
import android.telephony.PhoneStateListener;
import android.telephony.TelephonyManager;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.lang.reflect.Method;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Collections;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;

/**
 * The gateway: an HTTP API the PC server calls to dial and hang up (same as
 * CallGate's), call events sent back as webhooks, and a recording of every
 * connected call uploaded to the PC afterwards.
 *
 * API (Basic auth):
 *   POST   /api/v1/calls          {"call":{"phoneNumber":"0917..."}}  dial
 *   DELETE /api/v1/calls          end the active call (404 = none)
 *   GET    /api/v1/webhooks       list
 *   POST   /api/v1/webhooks       {"id","event","url"} add / replace
 *   DELETE /api/v1/webhooks/{id}  remove
 *   GET    /api/v1/status         gateway state
 *
 * SMS API: its own port and Basic-auth login (Prefs.sms*), on only when the SMS
 * page's switch is on, so the softphone's call login can't send texts:
 *   POST   /api/v1/messages  {"phoneNumbers":[...],"message":"...","delaySec":5}  start a blast
 *                            ("textMessage":{"text":...} also works, as in android-sms-gateway)
 *   GET    /api/v1/messages  blast progress
 *   DELETE /api/v1/messages  stop the blast
 *   GET    /api/v1/status    SIMs and blast progress
 */
public class GatewayService extends Service {
    private static final String CHANNEL = "gateway";
    private static final int NOTIFICATION_ID = 1;

    static volatile GatewayService running;

    private final Handler main = new Handler(Looper.getMainLooper());
    private Prefs prefs;
    private HttpServer server;
    private HttpServer smsServer;
    private volatile String smsServerError;
    private SmsBlast blast;
    private Webhooks webhooks;
    private Uploader uploader;
    private final CallRecorder recorder = new CallRecorder();
    private TelephonyManager telephony;
    private AudioManager audio;
    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;
    private File recordingsDir;
    private String serverError;

    // Call state (main thread only).
    private int lastState = TelephonyManager.CALL_STATE_IDLE;
    private volatile boolean inCall;
    private String callNumber;
    private String callDirection;
    private long callStartedAt;
    private volatile String dialedNumber;
    private volatile long dialedAt;

    private final PhoneStateListener phoneListener = new PhoneStateListener() {
        @Override
        public void onCallStateChanged(int state, String number) {
            onPhoneState(state, number);
        }
    };

    private final Runnable retryUploads = new Runnable() {
        @Override
        public void run() {
            uploader.retryPending();
            main.postDelayed(this, 5 * 60 * 1000);
        }
    };

    static void start(Context context) {
        Prefs p = new Prefs(context);
        if (!p.enabled() && !p.smsEnabled()) return; // both switched off on the Home screen
        Intent intent = new Intent(context, GatewayService.class);
        if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent);
        else context.startService(intent);
    }

    @Override
    public void onCreate() {
        super.onCreate();
        blast = new SmsBlast(this); // before `running`: the screens use it as soon as the service shows
        running = this;
        // No pooled connections to the PC server: it closes idle ones after a few
        // seconds, and a reused dead one makes the next event fail.
        System.setProperty("http.keepAlive", "false");
        startForeground(NOTIFICATION_ID, notification("Starting…"));
        prefs = new Prefs(this);
        recordingsDir = new File(getFilesDir(), "recordings");
        recordingsDir.mkdirs();
        @SuppressLint("HardwareIds")
        String deviceId = Settings.Secure.getString(getContentResolver(), Settings.Secure.ANDROID_ID);
        webhooks = new Webhooks(this, prefs, deviceId == null ? "gateway" : deviceId);
        blast.setOnProgress(webhooks::smsProgress);
        uploader = new Uploader(this, recordingsDir, webhooks);
        audio = (AudioManager) getSystemService(AUDIO_SERVICE);
        telephony = (TelephonyManager) getSystemService(TELEPHONY_SERVICE);

        PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "CallGateway:service");
        wakeLock.acquire();
        WifiManager wm = (WifiManager) getApplicationContext().getSystemService(WIFI_SERVICE);
        if (wm != null) {
            wifiLock = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "CallGateway:wifi");
            wifiLock.acquire();
        }

        applyCallSwitch();
        restartSmsServer();
        main.post(retryUploads);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (prefs != null && prefs.enabled()) listenToCalls(); // permissions may have been granted since
        return START_STICKY;
    }

    /**
     * The app was swiped away from recent apps. Stock Android keeps this service running, but
     * Xiaomi, Oppo, Vivo, Realme and Huawei often stop it with the app: start again in a second.
     * Harmless where it kept running (it only runs onStartCommand again).
     */
    @Override
    public void onTaskRemoved(Intent rootIntent) {
        if (prefs != null && (prefs.enabled() || prefs.smsEnabled())) {
            Intent again = new Intent(this, GatewayService.class);
            int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
            PendingIntent restart = Build.VERSION.SDK_INT >= 26
                    ? PendingIntent.getForegroundService(this, 1, again, flags)
                    : PendingIntent.getService(this, 1, again, flags);
            AlarmManager alarms = (AlarmManager) getSystemService(ALARM_SERVICE);
            if (alarms != null) alarms.set(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + 1000, restart);
        }
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        running = null;
        main.removeCallbacksAndMessages(null);
        if (server != null) server.stop();
        if (smsServer != null) smsServer.stop();
        if (blast != null) blast.close();
        if (telephony != null) telephony.listen(phoneListener, PhoneStateListener.LISTEN_NONE);
        File f = recorder.stop();
        if (f != null) f.delete();
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        if (wifiLock != null && wifiLock.isHeld()) wifiLock.release();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }

    /** Restarts the HTTP API (after the login or port changes). */
    void restartServer() {
        if (server != null) server.stop();
        server = null;
        if (prefs.enabled()) startServer();
    }

    /**
     * Starts or stops the call side to match the Call Gateway switch: the call API and
     * following calls (so nothing is recorded with it off). SMS runs on its own switch.
     */
    void applyCallSwitch() {
        if (prefs.enabled()) {
            listenToCalls();
            if (server == null) startServer();
            return;
        }
        if (telephony != null) telephony.listen(phoneListener, PhoneStateListener.LISTEN_NONE);
        if (server != null) server.stop();
        server = null;
        serverError = null;
        updateNotification();
    }

    /** Starts, restarts or stops the SMS API to match the SMS page (switch, login, port). */
    void restartSmsServer() {
        if (smsServer != null) smsServer.stop();
        smsServer = null;
        smsServerError = null;
        if (!prefs.smsEnabled()) return;
        smsServer = new HttpServer(prefs.smsPort(), this::handleSms);
        try {
            smsServer.start();
            GatewayLog.add("SMS API listening on port " + prefs.smsPort());
        } catch (Exception e) {
            smsServerError = e.getMessage();
            GatewayLog.add("Could not start the SMS API: " + e.getMessage());
        }
    }

    String smsAddress() {
        String ip = localIp();
        return "http://" + (ip == null ? "<phone IP>" : ip) + ":" + prefs.smsPort();
    }
    String smsServerError() { return smsServerError; }
    long smsLastContact() { return smsLastContact; }
    private volatile long smsLastContact;
    SmsBlast blast() { return blast; }

    /**
     * Unlinks the softphone and gives the phone new passwords: the browser it was
     * connected to can no longer dial, send texts or re-link until someone enters
     * the new details. Recordings waiting to upload stay on the phone.
     */
    void resetConnection() {
        blast.stop();
        webhooks.clear();
        prefs.newPasswords();
        lastContact = 0;
        smsLastContact = 0;
        restartServer();
        restartSmsServer();
        GatewayLog.add("Connection reset: softphone unlinked, new passwords");
    }

    String status() {
        if (!prefs.enabled()) return "Call Gateway off · SMS Gateway on";
        if (serverError != null) return "Not running: " + serverError;
        return "Running at " + address()
                + (!isLinked() ? "\nNot linked to the PC server yet"
                    : linkedAgent() != null ? "\nConnected to " + linkedAgent() + "'s softphone"
                    : "\nConnected to the softphone");
    }

    // For the app screens.
    String serverError() { return serverError; }
    /** Another SIM was picked for calls or SMS: the softphone shows it at once. */
    static void simChanged() {
        GatewayService s = running;
        if (s != null) s.webhooks.simChanged();
    }
    boolean isLinked() { return webhooks.recordingUrl() != null; }
    /** Whose softphone uses this phone (null if unknown) and the server it reports to. */
    String linkedAgent() { return webhooks.agent(); }
    String linkedServer() { return webhooks.serverHost(); }
    /** Last time the softphone's server reached this phone with the right login (0 = not since start). */
    long lastContact() { return lastContact; }
    private volatile long lastContact;
    boolean isInCall() { return inCall; }
    boolean isRecording() { return recorder.isRecording(); }
    File recordingsDir() { return recordingsDir; }
    Uploader uploader() { return uploader; }

    String address() {
        String ip = localIp();
        return "http://" + (ip == null ? "<phone IP>" : ip) + ":" + prefs.port();
    }

    private void listenToCalls() {
        if (has(Manifest.permission.READ_PHONE_STATE)) {
            telephony.listen(phoneListener, PhoneStateListener.LISTEN_CALL_STATE);
        }
    }

    private void startServer() {
        server = new HttpServer(prefs.port(), this::handle);
        try {
            server.start();
            serverError = null;
            GatewayLog.add("API listening on port " + prefs.port());
        } catch (Exception e) {
            serverError = e.getMessage();
            GatewayLog.add("Could not start the API: " + e.getMessage());
        }
        updateNotification();
    }

    // ---- HTTP API ----

    private HttpServer.Response handle(HttpServer.Request req) throws Exception {
        if (!authorized(req, prefs.username(), prefs.password())) {
            if (!req.path.endsWith("/status")) GatewayLog.add("Refused " + req.method + " " + req.path + ": wrong username or password");
            HttpServer.Response r = HttpServer.Response.message(401, "Wrong username or password");
            r.headers.put("WWW-Authenticate", "Basic realm=\"Call Gateway\"");
            return r;
        }
        lastContact = System.currentTimeMillis();
        String path = req.path.replaceAll("/+$", "");
        if (path.equals("/api/v1/calls")) {
            if (req.method.equals("POST")) return startCall(req);
            if (req.method.equals("DELETE")) return endCall();
            return HttpServer.Response.message(405, "Use POST or DELETE");
        }
        if (path.equals("/api/v1/webhooks")) {
            if (req.method.equals("GET")) return HttpServer.Response.json(200, webhooks.list().toString());
            if (req.method.equals("POST")) {
                JSONObject body = new JSONObject(req.bodyText());
                String event = body.optString("event");
                String url = body.optString("url");
                if (event.isEmpty() || !(url.startsWith("http://") || url.startsWith("https://"))) {
                    return HttpServer.Response.message(400, "event and an http(s) url are required");
                }
                JSONObject hook = webhooks.register(body.optString("id"), event, url, body.optString("agent"));
                GatewayLog.add("Linked " + event + " to the PC server");
                updateNotification();
                uploader.retryPending(); // the server address may be new
                return HttpServer.Response.json(201, hook.toString());
            }
            return HttpServer.Response.message(405, "Use GET or POST");
        }
        if (path.startsWith("/api/v1/webhooks/") && req.method.equals("DELETE")) {
            String id = Uri.decode(path.substring("/api/v1/webhooks/".length()));
            return webhooks.remove(id) ? HttpServer.Response.empty(204) : HttpServer.Response.message(404, "No such webhook");
        }
        if (path.equals("/api/v1/status") && req.method.equals("GET")) {
            Sims.SimCard sim = Sims.forCalls(this, prefs.simAccountId());
            JSONObject s = new JSONObject()
                    .put("inCall", inCall)
                    // null: Android asks which SIM to use. The softphone's dialer shows it.
                    .put("callSim", sim == null ? JSONObject.NULL
                            : new JSONObject().put("slot", sim.slot).put("carrier", sim.carrier).put("number", sim.number))
                    .put("android", Build.VERSION.RELEASE)
                    .put("model", Build.MANUFACTURER + " " + Build.MODEL)
                    .put("recordingReady", has(Manifest.permission.RECORD_AUDIO)
                            && (Build.VERSION.SDK_INT < 29 || MainActivity.accessibilityEnabled(this)));
            return HttpServer.Response.json(200, s.toString());
        }
        return HttpServer.Response.message(404, "Not found");
    }

    private HttpServer.Response handleSms(HttpServer.Request req) throws Exception {
        if (!authorized(req, prefs.smsUsername(), prefs.smsPassword())) {
            GatewayLog.add("SMS API refused " + req.method + " " + req.path + ": wrong username or password");
            HttpServer.Response r = HttpServer.Response.message(401, "Wrong username or password");
            r.headers.put("WWW-Authenticate", "Basic realm=\"Call Gateway SMS\"");
            return r;
        }
        smsLastContact = System.currentTimeMillis();
        String path = req.path.replaceAll("/+$", "");
        if (path.equals("/api/v1/messages")) {
            if (req.method.equals("GET")) return HttpServer.Response.json(200, blast.toJson().toString());
            if (req.method.equals("DELETE")) {
                blast.stop();
                return HttpServer.Response.empty(204);
            }
            if (!req.method.equals("POST")) return HttpServer.Response.message(405, "Use GET, POST or DELETE");
            if (!has(Manifest.permission.SEND_SMS)) return HttpServer.Response.message(500, "Allow SMS in the Call Gateway app");
            JSONObject body = new JSONObject(req.bodyText().isEmpty() ? "{}" : req.bodyText());
            String message = body.optString("message");
            JSONObject textMessage = body.optJSONObject("textMessage");
            if (message.isEmpty() && textMessage != null) message = textMessage.optString("text");
            StringBuilder raw = new StringBuilder();
            JSONArray list = body.optJSONArray("phoneNumbers");
            for (int i = 0; list != null && i < list.length(); i++) raw.append(list.optString(i)).append(',');
            java.util.List<String> numbers = SmsBlast.parseNumbers(raw.toString());
            String error = blast.start(numbers, message, body.optInt("delaySec", 5), prefs.smsSubId());
            if (error != null) return HttpServer.Response.message(blast.isRunning() ? 409 : 400, error);
            return HttpServer.Response.json(202, blast.toJson().toString());
        }
        if (path.equals("/api/v1/status") && req.method.equals("GET")) {
            JSONArray sims = new JSONArray();
            // "Phone's default SIM": Android's default SMS SIM sends, so report that one (the server maps it to the typed number).
            int sendingSub = prefs.smsSubId() >= 0 ? prefs.smsSubId()
                    : Build.VERSION.SDK_INT >= 24 ? android.telephony.SubscriptionManager.getDefaultSmsSubscriptionId() : -1;
            for (Sims.SimCard c : Sims.cards(this)) {
                sims.put(new JSONObject().put("slot", c.slot).put("carrier", c.carrier).put("number", c.number)
                        .put("sending", c.subId == sendingSub));
            }
            return HttpServer.Response.json(200, new JSONObject().put("sims", sims).put("blast", blast.toJson()).toString());
        }
        return HttpServer.Response.message(404, "Not found");
    }

    private boolean authorized(HttpServer.Request req, String username, String password) {
        String header = req.header("authorization");
        if (header == null || !header.startsWith("Basic ")) return false;
        String decoded;
        try {
            decoded = new String(Base64.decode(header.substring(6).trim(), Base64.DEFAULT), StandardCharsets.UTF_8);
        } catch (IllegalArgumentException e) {
            return false;
        }
        return decoded.equals(username + ":" + password);
    }

    private HttpServer.Response startCall(HttpServer.Request req) throws Exception {
        JSONObject body = new JSONObject(req.bodyText().isEmpty() ? "{}" : req.bodyText());
        JSONObject call = body.optJSONObject("call");
        String number = call == null ? "" : call.optString("phoneNumber").trim();
        if (!number.matches("[0-9+*#]{2,20}")) return HttpServer.Response.message(400, "A valid phoneNumber is required");
        if (inCall) return HttpServer.Response.message(409, "The phone is already on a call");
        if (!has(Manifest.permission.CALL_PHONE)) return HttpServer.Response.message(500, "Allow Phone access in the Call Gateway app");

        dialedNumber = number;
        dialedAt = System.currentTimeMillis();
        if (Build.VERSION.SDK_INT < 23) return startCallOld(number);
        TelecomManager telecom = (TelecomManager) getSystemService(TELECOM_SERVICE);
        Bundle extras = new Bundle();
        // Start the call on speaker so the recording hears both sides.
        if (prefs.speaker()) extras.putBoolean(TelecomManager.EXTRA_START_CALL_WITH_SPEAKERPHONE, true);
        // Dual SIM: use the SIM chosen in the app; with none chosen (single-SIM
        // phones) the extras are exactly as before and the default SIM is used.
        PhoneAccountHandle sim = Sims.chosen(this, prefs.simAccountId());
        Uri uri = Uri.fromParts("tel", number, null);
        try {
            if (sim != null) {
                Bundle withSim = new Bundle(extras);
                withSim.putParcelable(TelecomManager.EXTRA_PHONE_ACCOUNT_HANDLE, sim);
                try {
                    telecom.placeCall(uri, withSim);
                } catch (SecurityException e) {
                    throw e;
                } catch (Exception e) {
                    // Some phones reject the SIM choice: never let it block the call.
                    GatewayLog.add("Chosen SIM not accepted (" + e.getMessage() + "); using the default SIM");
                    telecom.placeCall(uri, extras);
                }
            } else {
                telecom.placeCall(uri, extras);
            }
        } catch (SecurityException e) {
            return HttpServer.Response.message(500, "Not allowed to place calls: " + e.getMessage());
        }
        GatewayLog.add("Dialing " + number);
        return HttpServer.Response.json(200, new JSONObject().put("phoneNumber", number).toString());
    }

    private HttpServer.Response endCall() {
        int state = telephony.getCallState();
        GatewayLog.add("PC asked to end the call (app in call: " + inCall + ", phone state: " + state + ")");
        if (!inCall && state == TelephonyManager.CALL_STATE_IDLE) {
            return HttpServer.Response.message(404, "No active call");
        }
        if (hangUp()) {
            GatewayLog.add("Call ended by the PC");
            return HttpServer.Response.empty(204);
        }
        GatewayLog.add("The phone refused to end the call");
        return HttpServer.Response.message(500, "This phone did not let the app end the call");
    }

    /** Ends the active call. Android 9+ has an API; 7-8 need the hidden one. */
    @SuppressLint("MissingPermission")
    private boolean hangUp() {
        try {
            if (Build.VERSION.SDK_INT >= 28) {
                if (!has(Manifest.permission.ANSWER_PHONE_CALLS)) return false;
                TelecomManager telecom = (TelecomManager) getSystemService(TELECOM_SERVICE);
                boolean ended = telecom.endCall();
                GatewayLog.add("TelecomManager.endCall() returned " + ended);
                return ended;
            }
            Method getITelephony = TelephonyManager.class.getDeclaredMethod("getITelephony");
            getITelephony.setAccessible(true);
            Object iTelephony = getITelephony.invoke(telephony);
            Object result = iTelephony.getClass().getMethod("endCall").invoke(iTelephony);
            return !(result instanceof Boolean) || (Boolean) result;
        } catch (Exception e) {
            GatewayLog.add("Hang up failed: " + e.getMessage());
            return false;
        }
    }

    // ---- Call state → events + recording ----

    private void onPhoneState(int state, String number) {
        int previous = lastState;
        lastState = state;
        if (state == previous) return;

        if (state == TelephonyManager.CALL_STATE_RINGING) {
            // Incoming call ringing.
            inCall = true;
            callDirection = "inbound";
            callNumber = number == null ? "" : number;
            GatewayLog.add("Incoming call " + callNumber);
            webhooks.send("call:ringing", callNumber, null);
            updateNotification();
        } else if (state == TelephonyManager.CALL_STATE_OFFHOOK) {
            inCall = true;
            if (previous == TelephonyManager.CALL_STATE_IDLE) {
                // Outgoing: Android doesn't tell normal apps when the other side
                // picks up, so the call counts as connected from here.
                callDirection = "outbound";
                boolean ours = dialedNumber != null && System.currentTimeMillis() - dialedAt < 60000;
                callNumber = ours ? dialedNumber : (number == null ? "" : number);
            }
            callStartedAt = System.currentTimeMillis();
            webhooks.send("call:started", callNumber, null);
            startRecording();
            updateNotification();
        } else if (state == TelephonyManager.CALL_STATE_IDLE) {
            boolean missed = previous == TelephonyManager.CALL_STATE_RINGING;
            inCall = false;
            webhooks.send("call:ended", callNumber, missed ? "missed" : null);
            finishRecording();
            if (prefs.speaker()) audio.setSpeakerphoneOn(false);
            GatewayLog.add(missed ? "Missed call " + callNumber : "Call ended");
            dialedNumber = null;
            updateNotification();
        }
    }

    private void startRecording() {
        if (!has(Manifest.permission.RECORD_AUDIO)) {
            GatewayLog.add("Not recording: allow Microphone in the Call Gateway app");
            return;
        }
        if (prefs.speaker()) {
            // The dialer can switch the speaker back off as the call connects,
            // so set it a few times.
            for (long delay : new long[] { 300, 1500, 3500 }) {
                main.postDelayed(() -> { if (inCall) audio.setSpeakerphoneOn(true); }, delay);
            }
        }
        String stamp = new SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(new Date());
        File out = new File(recordingsDir, "call-" + stamp + "-" + callNumber.replaceAll("[^0-9+]", "") + ".m4a");
        if (recorder.start(out, prefs.audioSource())) {
            GatewayLog.add("Recording (" + recorder.sourceName() + ")");
        } else {
            GatewayLog.add("Could not start recording. On Android 10+ turn on Call Gateway in Accessibility settings.");
        }
    }

    private void finishRecording() {
        File file = recorder.stop();
        if (file == null) return;
        long seconds = Math.max(0, (System.currentTimeMillis() - callStartedAt) / 1000);
        SimpleDateFormat iso = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US);
        iso.setTimeZone(TimeZone.getTimeZone("UTC"));
        uploader.queue(file, callNumber, callDirection, iso.format(new Date(callStartedAt)), seconds);
    }

    /**
     * Android 4.4 to 5.1: no TelecomManager.placeCall, so the call goes through
     * the dialer's CALL intent, on the phone's default SIM.
     */
    private HttpServer.Response startCallOld(String number) throws Exception {
        Intent dial = new Intent(Intent.ACTION_CALL, Uri.fromParts("tel", number, null))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            startActivity(dial);
        } catch (Exception e) {
            return HttpServer.Response.message(500, "Could not place the call: " + e.getMessage());
        }
        if (prefs.speaker()) {
            // No speakerphone extra before Android 6: switch it on once the call is up.
            main.postDelayed(() -> {
                try {
                    android.media.AudioManager am = (android.media.AudioManager) getSystemService(AUDIO_SERVICE);
                    if (am != null) am.setSpeakerphoneOn(true);
                } catch (Exception ignored) {
                    // speaker is a nicety
                }
            }, 1500);
        }
        GatewayLog.add("Dialing " + number);
        return HttpServer.Response.json(200, new JSONObject().put("phoneNumber", number).toString());
    }

    // ---- Helpers ----

    private boolean has(String permission) {
        return Sims.granted(this, permission);
    }

    private void updateNotification() {
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        nm.notify(NOTIFICATION_ID, notification(inCall ? "On a call" + (recorder.isRecording() ? " · recording" : "") : status()));
    }

    private Notification notification(String text) {
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= 26) {
            nm.createNotificationChannel(new NotificationChannel(CHANNEL, "Gateway", NotificationManager.IMPORTANCE_LOW));
            b = new Notification.Builder(this, CHANNEL);
        } else {
            b = new Notification.Builder(this);
        }
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        String firstLine = text.split("\n")[0];
        return b.setSmallIcon(android.R.drawable.sym_call_outgoing)
                .setContentTitle("Call Gateway")
                .setContentText(firstLine)
                .setStyle(new Notification.BigTextStyle().bigText(text))
                .setContentIntent(open)
                .setOngoing(true)
                .build();
    }

    /** The phone's IPv4 address on the office network. */
    static String localIp() {
        try {
            for (NetworkInterface nif : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!nif.isUp() || nif.isLoopback()) continue;
                for (InetAddress addr : Collections.list(nif.getInetAddresses())) {
                    if (addr instanceof Inet4Address && !addr.isLoopbackAddress() && addr.isSiteLocalAddress()) {
                        return addr.getHostAddress();
                    }
                }
            }
        } catch (Exception ignored) {
            // no network
        }
        return null;
    }
}
