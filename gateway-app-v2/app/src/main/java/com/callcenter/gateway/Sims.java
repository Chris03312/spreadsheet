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

        SimCard(int subId, int slot, String carrier, String number) {
            this.subId = subId;
            this.slot = slot;
            this.carrier = carrier;
            this.number = number;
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
                cards.add(new SimCard(s.getSubscriptionId(), s.getSimSlotIndex() + 1,
                        carrier == null ? "" : carrier.toString(), number == null ? "" : number));
            }
            Collections.sort(cards, (a, b) -> a.slot - b.slot);
        } catch (Exception e) {
            cards.clear();
        }
        return cards;
    }

    private static boolean canRead(Context context) {
        return granted(context, Manifest.permission.READ_PHONE_STATE);
    }

    /** checkSelfPermission is Android 6+; checkPermission works on every version (below 6 permissions are granted at install). */
    static boolean granted(Context context, String permission) {
        return context.checkPermission(permission, Process.myPid(), Process.myUid()) == PackageManager.PERMISSION_GRANTED;
    }
}
