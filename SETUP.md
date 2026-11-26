# Making Calls with the Softphone

> **Installing the server:** see **[docs/LINUX-SETUP.md](docs/LINUX-SETUP.md)**.

Calls are placed by the agent's own **CallGate phone** (an Android phone with a SIM). The browser is
only the control panel: the agent talks on the phone, so there is no browser audio, mute, hold, or
call recording in the app.

## Before the first call (once per agent)

1. Install the [CallGate app](https://github.com/call-gate-app/android-app) on the phone and tap
   **Offline** to start its server.
2. The phone must be reachable **from the app server** on the same network (default port `8084`).
3. In the softphone, open **⚙ Settings** and enter the phone's **Device IP** (e.g. `192.168.1.50`),
   **Port**, and the **Username / Password** shown in CallGate's **Settings → Server**.
4. Click **Check device**, then **Save**.

## Make a call

1. Open a spreadsheet and **select the row**. The softphone picks up the number from the configured
   phone columns (Phone, Mobile, Contact No., …).
2. Click **Call**. Numbers must be Philippine mobiles: `09XXXXXXXXX` or `+639XXXXXXXXX`
   (`639…`, spaces, and dashes are fine too). Other numbers are refused.
3. The phone dials the customer. When the call connects, the panel shows **In Call** and writes the
   **Talk Start Time** into the row.
4. Click **End Call** (or hang up on the phone). The **End Time** and outcome are written into the row,
   and the call is logged in the row's **Call History** automatically.

## Calling queue

The right-hand **queue** panel walks the current sheet so nobody loses their place:

- **Uncalled** (no dial time), **Callbacks** (scheduled follow-ups), or **All**.
- The current lead is highlighted; **Call** dials it and **Skip** moves on.
- After a call ends, the queue advances to the next lead **only** if the outcome column
  configured in Admin → Call Settings already has a value. Otherwise it waits for the agent.
- The toolbar badge shows how many callbacks are due.

**Callbacks** (toolbar) schedules a number, date/time, and note. Due callbacks are highlighted and
can be dialed from the panel, even when the lead has no row in the sheet.

Incoming calls that arrive through CallGate webhooks raise a browser notification. Incoming calls
are not written to a lead row automatically — the agent decides which row (if any) to log.

## Talking and recording

The call's audio stays on the phone. Use our **Call Gateway** app ([gateway-app/](gateway-app/README.md))
on the phone instead of CallGate: it works the same way, and it also puts each call on speaker,
records both sides, and uploads the recording to the PC server. The recording then plays from the
row's **Call History** (expand the call → **Play recording**). Only people who can open that
spreadsheet can play it.

## Shortcuts

| Action | How |
|---|---|
| Put the current time in a cell | Select a cell, press `Ctrl+Shift+;` |
| See all past calls for a row | Select the row → softphone header **History** button |
| Redial from history | Call History → **Call Back** |

## Where things are configured

| What | Where |
|---|---|
| Agent's CallGate phone | Softphone → **⚙** (each agent) |
| Which columns the softphone reads and fills | Admin Panel → **Call Settings** (column mapping) |
| Numbers that may never be dialed | Admin Panel → **Call Settings → Do Not Call** |
| Agent / campaign performance, CSV export | Admin Panel → **Reports** |
| Who is on a call right now | Admin Panel → **Live Floor** |
| Call-event webhooks | `CALLGATE_WEBHOOK_URL` in the server `.env` |
