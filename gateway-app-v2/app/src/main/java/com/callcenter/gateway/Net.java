package com.callcenter.gateway;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.Build;

import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Opens connections to the PC server. On an office Wi-Fi with no internet,
 * Android prefers mobile data for apps' traffic, and the PC (on the Wi-Fi)
 * becomes unreachable. Requests to a local-network address therefore go out
 * explicitly over Wi-Fi (or Ethernet) when the phone has it.
 */
final class Net {
    private Net() {}

    static HttpURLConnection open(Context context, String url) throws IOException {
        URL u = new URL(url);
        // Picking the network is Android 5+; older phones use the default route.
        if (Build.VERSION.SDK_INT >= 21 && isLocal(u.getHost())) {
            Network lan = lanNetwork(context);
            if (lan != null) return (HttpURLConnection) lan.openConnection(u);
        }
        return (HttpURLConnection) u.openConnection();
    }

    /** Private-network IPv4 addresses and bare/".local" host names. */
    static boolean isLocal(String host) {
        if (host == null) return false;
        if (!host.contains(".") || host.endsWith(".local")) return true;
        String[] p = host.split("\\.");
        if (p.length != 4) return false;
        try {
            int a = Integer.parseInt(p[0]);
            int b = Integer.parseInt(p[1]);
            return a == 10 || a == 127 || (a == 192 && b == 168) || (a == 172 && b >= 16 && b <= 31) || (a == 169 && b == 254);
        } catch (NumberFormatException e) {
            return false; // a domain name like calls.example.com
        }
    }

    @SuppressWarnings("deprecation")
    @android.annotation.TargetApi(21)
    private static Network lanNetwork(Context context) {
        try {
            ConnectivityManager cm = (ConnectivityManager) context.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return null;
            for (Network n : cm.getAllNetworks()) {
                NetworkCapabilities caps = cm.getNetworkCapabilities(n);
                if (caps != null && (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
                        || caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET))) {
                    return n;
                }
            }
        } catch (Exception ignored) {
            // fall back to the default route
        }
        return null;
    }
}
