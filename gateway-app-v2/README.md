# Call Gateway v2 (Android app)

Turns an Android phone with a SIM into the call gateway for the softphone, and **records every
call**. It speaks the same API as CallGate, so the softphone settings are unchanged.

```
PC softphone --Wi-Fi--> phone: Call Gateway dials (SIM, speaker on)
                        phone mic records both sides
PC server  <-- call events (ringing / answered / ended)
PC server  <-- recording (.m4a) after the call --> ▶ Play in the row's Call History
```

- **Android 6.0 and up.** v1 was tested on Android 7.1; v2 is built for 6.0+ but not yet tested on a 6.0 phone.
- **v2 adds SMS:** an SMS API (its own port and login) that the softphone's SMS tab uses for blasts.
  It installs over v1 (same app), keeping its login and recordings.
- Calls go on **speaker** and the phone's mic records both sides, so keep the phone on the
  agent's desk in a quiet spot. Android doesn't let normal apps record the call line directly.
- If the PC is off when a call ends, the recording stays on the phone and is uploaded later.
- **Works with no internet.** The office Wi-Fi only has to connect the phone and the PC. If Android
  says the Wi-Fi has *no internet access*, choose **Stay connected**; the app sends everything for the
  PC over Wi-Fi even when Android would prefer mobile data.

## Install (each phone, once)

1. Copy `CallGateway.apk` to the phone and open it. Allow installing from this source.
2. Open **Call Gateway**. Both switches start **off** on a new install. Switch on **Call Gateway**
   (and **SMS Gateway** if the phone sends texts); each asks only for its own permissions.
   The switches are on Home only; the Call Settings and SMS Settings tiles show how many items each still needs. In **Call Settings → Call Gateway setup** tap, in order:
   - **Allow phone, microphone and call log**, and allow everything.
   - **Turn on recording (Accessibility → Call Gateway)** (Android 10+ only). Find *Call Gateway*
     under Accessibility / Downloaded apps and switch it on. Without it, Android 10+ blocks
     recording during calls.
     **Android 13+:** if the switch is greyed out or says *Restricted setting* (Android does this
     for apps installed from an APK), open **Settings → Apps → Call Gateway** (App info), tap the
     **three dots ⋮** at the top right → **Allow restricted settings**, confirm with the PIN, then
     go back to Accessibility and switch it on. The ⋮ option appears only after the switch was
     tried once.
   - **Keep running (turn off battery saving)**.
   Every checklist line should show ✅. On Xiaomi, Oppo, Vivo and Huawei phones also allow
   **Autostart** for the app in the phone's settings.
3. Note the **address** at the top (e.g. `http://192.168.1.50:8084`) and the **username / password**.

## Connect it to the softphone

1. In the server `.env`, set the PC's address on the office network (plain `http` works):
   ```
   CALLGATE_WEBHOOK_URL=http://192.168.1.45:5000
   ```
   Restart the server. On the Linux server (HTTPS), use the phone-only port instead:
   `GATEWAY_HTTP_PORT=8085` and `CALLGATE_WEBHOOK_URL=http://SERVER-IP:8085`. See
   [docs/LINUX-SETUP.md](../docs/LINUX-SETUP.md).
2. In the softphone **⚙**, enter the phone's IP, port `8084`, and the username / password from
   the app, then **Check device** and **Save**. The app should say *Linked to the PC server*.
3. Make a test call. Afterwards, open the row's **History** (clock icon), expand the call and
   click **Play recording**.

Recordings are stored on the PC server in `recordings/` (or `RECORDINGS_DIR` in `.env`).

## Settings in the app

- **Put calls on speaker**: on by default. Turning it off records only the agent's side.
- **Audio source**: *Microphone* works on most phones. *Voice call line* records the line
  directly and cleanly, but only some Android 7–8 phones allow it. Make a test call to check.

## SMS (v2)

- **SMS** (Home): switch on *SMS Gateway* (it runs on its own; Call Gateway can stay off). In
  **SMS Settings → SMS Gateway setup** allow sending SMS, and on dual-SIM phones *SIMs*. Check the SIM numbers, pick *Send SMS from*. Enter the
  *Device address* (port `8086`), *Username* and *Password* in the PC server. This login is separate
  from the call login.
- Blasts are started from the softphone's **SMS** tab; the phone's SMS page shows one while it runs
  and can stop it. A phone restart mid-blast stops it.
- SMS API (Basic auth with the SMS login):
  ```
  POST   /api/v1/messages  {"phoneNumbers":["0917..."],"message":"Hi","delaySec":5}  start a blast (202)
  GET    /api/v1/messages  {"running","total","handed","sent","failed"}
  DELETE /api/v1/messages  stop the blast
  GET    /api/v1/status    SIMs (slot, carrier, number) and blast progress
  ```
  `"textMessage":{"text":"Hi"}` also works in place of `message`. One blast at a time (409 while one runs).

## Build

```
gradlew.bat assembleDebug testDebugUnitTest   (JAVA_HOME = a JDK 17, e.g. %USERPROFILE%\.jdks\jbr-17.0.14)
```
Output: `app/build/outputs/apk/debug/app-debug.apk`. Needs the Android SDK (API 34) in
`local.properties` (`sdk.dir=...`).
