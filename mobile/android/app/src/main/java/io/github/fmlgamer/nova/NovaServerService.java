package io.github.fmlgamer.nova;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;

/**
 * Keeps Nova on the phone running while the app is in the background (casting to a TV, downloads, the screen off),
 * shown as an ongoing notification. Closing the app (swiping it away from the recent apps) stops the server.
 */
public class NovaServerService extends Service {
    private static final String CHANNEL = "nova-server";
    private static final int NOTIFICATION = 1;

    static void start(Context ctx) {
        try {
            Intent i = new Intent(ctx, NovaServerService.class);
            if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i);
            else ctx.startService(i);
        } catch (Exception e) {
            // Not allowed right now (the app went to the background while starting): the server still runs.
            Log.w(LocalServer.TAG, "couldn't keep Nova running in the background", e);
        }
    }

    static void stop(Context ctx) {
        ctx.stopService(new Intent(ctx, NovaServerService.class));
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= 26) {
            if (nm.getNotificationChannel(CHANNEL) == null) {
                NotificationChannel ch = new NotificationChannel(CHANNEL, "Nova on this phone", NotificationManager.IMPORTANCE_LOW);
                ch.setDescription("Shown while Nova's server runs on this phone");
                ch.setShowBadge(false);
                nm.createNotificationChannel(ch);
            }
            b = new Notification.Builder(this, CHANNEL);
        } else {
            b = new Notification.Builder(this);
        }
        Intent open = new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent tap = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification n = b.setSmallIcon(R.drawable.ic_stat_nova)
            .setContentTitle("Nova is running on this phone")
            .setContentText("Close Nova in your recent apps to stop it.")
            .setContentIntent(tap)
            .setOngoing(true)
            .setShowWhen(false)
            .build();
        try {
            if (Build.VERSION.SDK_INT >= 34) startForeground(NOTIFICATION, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
            else startForeground(NOTIFICATION, n);
        } catch (Exception e) {
            Log.w(LocalServer.TAG, "couldn't keep Nova running in the background", e);
            stopSelf();
        }
        return START_NOT_STICKY;
    }

    /** The app was closed: so is its server. */
    @Override
    public void onTaskRemoved(Intent rootIntent) {
        LocalServer.stopServer();
        stopSelf();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
