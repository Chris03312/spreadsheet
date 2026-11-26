package com.callcenter.gateway;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.Context;
import android.content.pm.PackageManager;
import android.telecom.PhoneAccount;
import android.telecom.PhoneAccountHandle;
import android.telecom.TelecomManager;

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
        if (!canRead(context)) return Collections.emptyList();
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
        if (accountId == null || accountId.isEmpty()) return null;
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
        try {
            if (chosen(context, accountId) != null || list(context).size() < 2) return false;
            TelecomManager telecom = (TelecomManager) context.getSystemService(Context.TELECOM_SERVICE);
            return telecom != null && telecom.getDefaultOutgoingPhoneAccount("tel") == null;
        } catch (Exception e) {
            return false;
        }
    }

    private static boolean canRead(Context context) {
        return context.checkSelfPermission(Manifest.permission.READ_PHONE_STATE) == PackageManager.PERMISSION_GRANTED;
    }
}
