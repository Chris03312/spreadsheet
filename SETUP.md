# Making Calls with the Softphone

> **Installing the server** (Asterisk, GOIP gateways, the app, HTTPS, firewall, two-way audio tests):
> see **[docs/LINUX-SETUP.md](docs/LINUX-SETUP.md)**.

Agents call customers from the spreadsheet. The **browser is the phone**: the agent talks through a
headset, the call goes through Asterisk, and it leaves over a GOIP gateway's SIM cards.

## Before the first call (once per agent)

- An admin gives the agent an **extension** in **Admin Panel → Users**, then re-runs the Asterisk
  deploy script (Admin Panel → Call Settings → Generate SSH Deploy Script).
- The agent opens the app at `https://<server>` in Chrome or Edge, accepts the certificate warning,
  and **allows the microphone** when asked.
- The softphone must show **Ready to dial**. If it says *Cannot reach the phone server*, click
  **Open phone server**, accept that warning too, come back, and click **Retry**.
- To test the headset, dial **`600`**. You should hear your own voice back.

## Make a call

1. Open a spreadsheet and **select the row**. The softphone picks up the number from the phone
   columns (Phone, Mobile, Contact No., …).
2. Click **Call**. Numbers must be Philippine mobiles: `09XXXXXXXXX` or `+639XXXXXXXXX`
   (`639…`, spaces, and dashes are fine too). Other numbers are refused.
3. Your browser phone connects by itself, then the customer's phone rings. The call leaves on the
   first GOIP; the next GOIP is used only if the first has no free SIM.
4. When the customer answers, the panel shows **In Call** and the **Talk Start Time** is written
   into the row. While talking you can use:
   - **Mute** (the customer can't hear you)
   - **Hold**
   - The **keypad**
5. Click **Hang Up**. The **End Time** and **outcome** (Completed / No Answer / Busy) are written into the row.
6. Optionally add **notes** and a call state, then **Save**. The call and its **recording** appear in
   the row's **Call History**.

To call another agent, dial their extension (e.g. `1002`). Their softphone shows **Incoming Call**
with an **Answer** button.

## Shortcuts

| Action | How |
|---|---|
| Put the current time in a cell | Select a cell, press `Ctrl+Shift+;` |
| See all past calls for a row | Select the row → softphone header **History** button |
| Redial from history | Call History → **Call Back** |

## Where things are configured

| What | Where |
|---|---|
| Agent extensions | Admin Panel → **Users** (each agent card) |
| ARI connection, GOIP gateways | Admin Panel → **Call Settings** |
| Which columns the softphone reads and fills | Admin Panel → **Call Settings** (column mapping) |
| Asterisk config files | Generated from the above; preview under **Call Settings → Config Files**, applied by the deploy script |

For problems (no audio, phone not connecting, GOIP not registered), see the troubleshooting
section of [docs/LINUX-SETUP.md](docs/LINUX-SETUP.md#14-troubleshooting).
