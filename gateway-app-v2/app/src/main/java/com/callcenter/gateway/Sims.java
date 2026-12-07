package com.callcenter.gateway;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Process;
import android.telecom.PhoneAccount;
import android.telecom.PhoneAccountHandle;
import android.telecom.TelecomManager;
import android.telephony.SubscriptionInfo;
import android.telephony.SubscriptionManager;
import android.telephony.TelephonyManager;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * The phone's SIMs (call-capable phone accounts), for dual-SIM phones.
 *
 * Fail-safe by design: budget phones' customised Android can throw or return
 * odd values from these calls. Any problem here means "use the phone's
 * default SIM", exactly as if this class didn't exist. Nothing in it may
 * stop a call or crash the app.
 *
 * Android versions: choosing the call SIM needs 6.0 (API 23); SIM slots,
 * carriers and numbers need 5.1 (API 22). Older phones get empty lists, i.e.
 * the phone's default SIM.
 */
final class Sims {
    static final class Sim {
        final PhoneAccountHandle handle;
        final String label;

        Sim(PhoneAccountHandle handle, String label) {
            this.handle = handle;
            this.label = label;
        }
    }

    private Sims() {}

    /** The SIMs that can place calls; empty if unknown. */
    @SuppressLint("MissingPermission")
    static List<Sim> list(Context context) {
        if (Build.VERSION.SDK_INT < 23 || !canRead(context)) return Collections.emptyList();
        List<Sim> sims = new ArrayList<>();
        try {
            TelecomManager telecom = (TelecomManager) context.getSystemService(Context.TELECOM_SERVICE);
            List<PhoneAccountHandle> handles = telecom == null ? null : telecom.getCallCapablePhoneAccounts();
            if (handles == null) return sims;
            int n = 1;
            for (PhoneAccountHandle h : handles) {
                if (h == null || h.getId() == null) continue;
                String name = null;
                try {
                    PhoneAccount account = telecom.getPhoneAccount(h);
                    CharSequence label = account == null ? null : account.getLabel();
                    if (label != null && label.length() > 0) name = label.toString();
                } catch (Exception ignored) {
                    // label is optional
                }
                sims.add(new Sim(h, "SIM " + n + (name == null ? "" : " · " + name)));
                n++;
            }
        } catch (Exception e) {
            return Collections.emptyList();
        }
        return sims;
    }

    /** The SIM chosen in the app, or null for the phone's default (also when that SIM is gone). */
    static PhoneAccountHandle chosen(Context context, String accountId) {
        if (Build.VERSION.SDK_INT < 23 || accountId == null || accountId.isEmpty()) return null;
        for (Sim s : list(context)) {
            if (accountId.equals(s.handle.getId())) return s.handle;
        }
        return null;
    }

    /**
     * Best guess whether calls would stop at Android's "Choose SIM" dialog
     * (two SIMs, "Ask every time", none chosen in the app). Only used for a
     * tip: some phones report no default even when one is set.
     */
    @SuppressLint("MissingPermission")
    static boolean probablyAsksEveryTime(Context context, String accountId) {
        if (Build.VERSION.SDK_INT < 23) return false;
        try {
            if (chosen(context, accountId) != null || list(context).size() < 2) return false;
            TelecomManager telecom = (TelecomManager) context.getSystemService(Context.TELECOM_SERVICE);
            return telecom != null && telecom.getDefaultOutgoingPhoneAccount("tel") == null;
        } catch (Exception e) {
            return false;
        }
    }

    /** A SIM as the SMS side sees it: slot 1 or 2, carrier, and its number when the SIM reports one. */
    static final class SimCard {
        final int subId;
        final int slot;
        final String carrier;
        final String number;
        final String iccId; // the card's own id; empty on Android 10+

        SimCard(int subId, int slot, String carrier, String number, String iccId) {
            this.subId = subId;
            this.slot = slot;
            this.carrier = carrier;
            this.number = number;
            this.iccId = iccId;
        }

        String label() { return "SIM " + slot + (carrier.isEmpty() ? "" : " · " + carrier); }
        /** Many SIMs don't store their own number; Android then reports none. */
        String numberOrUnknown() { return number.isEmpty() ? "Number unknown" : number; }
    }

    /** The phone's SIMs by slot (SIM 1, SIM 2), with carrier and number; empty if unknown. */
    @SuppressLint("MissingPermission")
    @SuppressWarnings("deprecation")
    static List<SimCard> cards(Context context) {
        List<SimCard> cards = new ArrayList<>();
        if (Build.VERSION.SDK_INT < 22 || !canRead(context)) return cards;
        try {
            SubscriptionManager sm = (SubscriptionManager) context.getSystemService(Context.TELEPHONY_SUBSCRIPTION_SERVICE);
            List<SubscriptionInfo> subs = sm == null ? null : sm.getActiveSubscriptionInfoList();
            if (subs == null) return cards;
            for (SubscriptionInfo s : subs) {
                CharSequence carrier = s.getCarrierName();
                String number = s.getNumber();
                String iccId = s.getIccId();
                cards.add(new SimCard(s.getSubscriptionId(), s.getSimSlotIndex() + 1,
                        carrier == null ? "" : carrier.toString(), number == null ? "" : number, iccId == null ? "" : iccId));
            }
            Collections.sort(cards, (a, b) -> a.slot - b.slot);
        } catch (Exception e) {
            cards.clear();
        }
        return cards;
    }

    /** The SIM calls from the PC go out on, or null when Android asks for each call (or it can't be told). */
    @SuppressLint("MissingPermission")
    static SimCard forCalls(Context context, String accountId) {
        List<SimCard> cards = cards(context);
        if (cards.size() < 2) return cards.isEmpty() ? null : cards.get(0);
        try {
            PhoneAccountHandle handle = chosen(context, accountId);
            if (handle == null && Build.VERSION.SDK_INT >= 23) {
                TelecomManager telecom = (TelecomManager) context.getSystemService(Context.TELECOM_SERVICE);
                handle = telecom == null ? null : telecom.getDefaultOutgoingPhoneAccount("tel");
            }
            if (handle == null) return null;
            if (Build.VERSION.SDK_INT >= 30) {
                TelephonyManager telephony = (TelephonyManager) context.getSystemService(Context.TELEPHONY_SERVICE);
                int subId = telephony.getSubscriptionId(handle);
                for (SimCard c : cards) if (c.subId == subId) return c;
            }
            List<String> accounts = new ArrayList<>();
            for (Sim s : list(context)) accounts.add(s.handle.getId());
            return match(cards, accounts, handle.getId());
        } catch (Exception e) {
            return null;
        }
    }

    /** Before Android 11 a call account's id is the card's id or its subscription number; else go by its place in the list, as the SIM picker does. */
    static SimCard match(List<SimCard> cards, List<String> accounts, String id) {
        if (id == null || id.isEmpty()) return null;
        for (SimCard c : cards) if (!c.iccId.isEmpty() && c.iccId.equals(id)) return c;
        for (SimCard c : cards) if (String.valueOf(c.subId).equals(id)) return c;
        int i = accounts.indexOf(id);
        return i >= 0 && accounts.size() == cards.size() ? cards.get(i) : null;
    }

    private static boolean canRead(Context context) {
        return granted(context, Manifest.permission.READ_PHONE_STATE);
    }

    /** checkSelfPermission is Android 6+; checkPermission works on every version (below 6 permissions are granted at install). */
    static boolean granted(Context context, String permission) {
        return context.checkPermission(permission, Process.myPid(), Process.myUid()) == PackageManager.PERMISSION_GRANTED;
    }
}
