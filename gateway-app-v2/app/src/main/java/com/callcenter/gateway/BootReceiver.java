package com.callcenter.gateway;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Starts the gateway when the phone boots or the app is updated. */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        GatewayService.start(context);
    }
}
