package top.yaowoo.stock;

import android.app.Notification;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.HashSet;
import java.util.Set;

/**
 * 常驻前台服务：每隔 N 秒拉一次 /api/alerts，到了买卖点就发通知（同一天同一信号只响一次）。
 * 页面上开着不来这个服务：关掉 App 界面、锁屏时也会提醒（系统可能按省电策略回收，尽量别把它滑掉）。
 */
public class AlertsService extends Service {
    private volatile boolean running = false;
    private Thread worker = null;

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        Notifier.ensureChannels(this);
        Notification ongoing = Notifier.ongoing(this, "每 " + Prefs.intervalSec(this) + " 秒查一次买卖点");
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(Notifier.ID_ONGOING, ongoing, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        } else {
            startForeground(Notifier.ID_ONGOING, ongoing);
        }
        Prefs.setWatching(this, true);
        if (!running) {
            running = true;
            worker = new Thread(new Runnable() {
                @Override
                public void run() {
                    loop();
                }
            }, "stock-watch-poll");
            worker.setDaemon(true);
            worker.start();
        }
        return START_STICKY;
    }

    private void loop() {
        while (running) {
            long t0 = System.currentTimeMillis();
            try {
                checkOnce();
            } catch (Throwable t) {
                Prefs.setLastError(this, String.valueOf(t.getMessage() == null ? t.toString() : t.getMessage()));
            }
            long wait = Prefs.intervalSec(this) * 1000L - (System.currentTimeMillis() - t0);
            if (wait < 3000) wait = 3000;
            try {
                Thread.sleep(wait);
            } catch (InterruptedException e) {
                return;
            }
        }
    }

    private void checkOnce() throws Exception {
        String body = Api.fetchAlerts(Prefs.serverUrl(this));
        JSONObject json = new JSONObject(body);
        Prefs.setLastAt(this, System.currentTimeMillis());
        Prefs.setLastError(this, "");
        JSONArray items = json.optJSONArray("items");
        if (items == null) return;
        Set<String> notified = Prefs.notified(this);
        String today = todayKey();
        boolean changed = false;
        for (int i = 0; i < items.length(); i++) {
            JSONObject it = items.optJSONObject(i);
            if (it == null) continue;
            String id = it.optString("id", "");
            if (id.isEmpty()) continue;
            if (notified.contains(id)) continue;
            String title = it.optString("title", "工作台 · 买卖点");
            String text = it.optString("body", "");
            int nid = 2000 + Math.abs(id.hashCode()) % 1000000;
            Notifier.show(this, nid, Notifier.alert(this, title, text));
            notified.add(id);
            changed = true;
        }
        // 只留今天的 id（按天去重；太久的不留）
        if (changed || notified.size() > 400) {
            Set<String> keep = new HashSet<String>();
            for (String id : notified) {
                if (id.contains(today)) keep.add(id);
            }
            Prefs.setNotified(this, keep);
        }
        // 常驻通知上的文字跟着更新（最后检查时间 / 几条提醒）
        int n = json.optJSONObject("counts") == null ? items.length() : json.optJSONObject("counts").optInt("total", items.length());
        String msg = n > 0 ? "今天有 " + n + " 条到点提醒 · 刚查 " + nowHm() : "暂时没有到点提醒 · 刚查 " + nowHm();
        Notifier.show(this, Notifier.ID_ONGOING, Notifier.ongoing(this, msg));
    }

    private static String todayKey() {
        java.util.Calendar c = java.util.Calendar.getInstance();
        return String.format("%04d-%02d-%02d", c.get(java.util.Calendar.YEAR), c.get(java.util.Calendar.MONTH) + 1, c.get(java.util.Calendar.DAY_OF_MONTH));
    }

    private static String nowHm() {
        java.util.Calendar c = java.util.Calendar.getInstance();
        return String.format("%02d:%02d", c.get(java.util.Calendar.HOUR_OF_DAY), c.get(java.util.Calendar.MINUTE));
    }

    @Override
    public void onDestroy() {
        running = false;
        if (worker != null) worker.interrupt();
        Prefs.setWatching(this, false);
        super.onDestroy();
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        // 划掉任务卡片后继续盯（START_STICKY）；如果想彻底停，用 App 里的停止按钮
        super.onTaskRemoved(rootIntent);
    }

    static void start(Context c) {
        Intent i = new Intent(c, AlertsService.class);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) c.startForegroundService(i);
        else c.startService(i);
    }

    static void stop(Context c) {
        Prefs.setWatching(c, false);
        c.stopService(new Intent(c, AlertsService.class));
    }
}
