package top.yaowoo.stock;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.Manifest;
import android.content.pm.PackageManager;
import android.os.Build;

/** 通知：常驻的「盯盘中」低优先级 + 买卖点提醒高优先级（响铃/振动），点开回到 App */
final class Notifier {
    static final String CH_ONGOING = "watch";
    static final String CH_ALERTS = "alerts";
    static final int ID_ONGOING = 1001;
    static final int ID_TEST = 1002;

    private Notifier() {}

    static void ensureChannels(Context c) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        NotificationChannel ongoing = new NotificationChannel(CH_ONGOING, "盯盘状态", NotificationManager.IMPORTANCE_LOW);
        ongoing.setDescription("后台盯盘时常驻显示，不响铃");
        ongoing.setShowBadge(false);
        ongoing.enableVibration(false);
        ongoing.setSound(null, null);
        nm.createNotificationChannel(ongoing);

        NotificationChannel alerts = new NotificationChannel(CH_ALERTS, "买卖点提醒", NotificationManager.IMPORTANCE_HIGH);
        alerts.setDescription("到了买入 / 卖出点就响铃提醒");
        alerts.enableVibration(true);
        alerts.setShowBadge(true);
        nm.createNotificationChannel(alerts);
    }

    /** 通知权限有没有给（Android 13+ 是运行时权限；再检查通知总开关） */
    static boolean notifyAllowed(Context c) {
        try {
            if (Build.VERSION.SDK_INT >= 33) {
                if (c.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return false;
            }
            NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return false;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && !nm.areNotificationsEnabled()) return false;
            return true;
        } catch (Throwable t) {
            return true;
        }
    }

    private static PendingIntent tap(Context c) {
        Intent i = new Intent(c, MainActivity.class);
        i.setFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getActivity(c, 0, i, flags);
    }

    static Notification ongoing(Context c, String text) {
        ensureChannels(c);
        Notification.Builder b = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O ? new Notification.Builder(c, CH_ONGOING) : new Notification.Builder(c);
        b.setSmallIcon(R.drawable.ic_stat)
                .setContentTitle("赚点钱 · 盯盘中")
                .setContentText(text == null ? "" : text)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setContentIntent(tap(c));
        return b.build();
    }

    static Notification alert(Context c, String title, String body) {
        ensureChannels(c);
        Notification.Builder b = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O ? new Notification.Builder(c, CH_ALERTS) : new Notification.Builder(c);
        b.setSmallIcon(R.drawable.ic_stat)
                .setContentTitle(title == null ? "赚点钱 · 买卖点" : title)
                .setContentText(body == null ? "" : body)
                .setStyle(new Notification.BigTextStyle().bigText(body == null ? "" : body))
                .setAutoCancel(true)
                .setContentIntent(tap(c))
                .setPriority(Notification.PRIORITY_HIGH);
        return b.build();
    }

    static void show(Context c, int id, Notification n) {
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) nm.notify(id, n);
    }
}
