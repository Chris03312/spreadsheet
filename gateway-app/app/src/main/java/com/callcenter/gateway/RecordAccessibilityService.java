package com.callcenter.gateway;

import android.accessibilityservice.AccessibilityService;
import android.view.accessibility.AccessibilityEvent;

/**
 * Does nothing by itself. Android 10+ only lets an app keep recording the
 * microphone during a phone call when one of its accessibility services is
 * switched on, so the agent enables this once in Settings → Accessibility.
 */
public class RecordAccessibilityService extends AccessibilityService {
    @Override
    protected void onServiceConnected() {
        GatewayLog.add("Recording access turned on");
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
        // not used
    }

    @Override
    public void onInterrupt() {
        // not used
    }
}
