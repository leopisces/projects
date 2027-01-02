package top.yaowoo.stock;

import android.Manifest;
import android.app.NotificationManager;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import android.webkit.JavascriptInterface;

import org.json.JSONObject;

/**
 * JS 桥（window.AndroidBridge）：页面只管画界面，配置 / 拉数据 / 开关盯盘 / 测试通知都走这里。
 * 这些方法跑在 WebView 的 JavaBridge 线程（不是主线程），所以可以直接做网络请求。
 */
public class WebBridge {
    private final MainActivity act;

    WebBridge(MainActivity act) {
        this.act = act;
    }

    @JavascriptInterface
    public String getConfig() {
        JSONObject o = new JSONObject();
        try {
            o.put("serverUrl", Prefs.serverUrl(act));
            o.put("intervalSec", Prefs.intervalSec(act));
            o.put("watching", Prefs.watching(act) && AlertsServiceIsRunning());
            o.put("canNotify", hasNotifyPermission());
            o.put("versionName", act.versionName());
        } catch (Exception ignored) {
        }
        return o.toString();
    }

    private boolean AlertsServiceIsRunning() {
        return act.serviceRunning;
    }

    @JavascriptInterface
    public String saveConfig(String serverUrl, int intervalSec) {
        JSONObject o = new JSONObject();
        try {
            String url = serverUrl == null ? "" : serverUrl.trim();
            if (url.endsWith("/")) url = url.substring(0, url.length() - 1);
            if (url.startsWith("http://") || url.startsWith("https://")) Prefs.setServerUrl(act, url);
            Prefs.setIntervalSec(act, intervalSec);
            o.put("ok", true);
            o.put("serverUrl", Prefs.serverUrl(act));
            o.put("intervalSec", Prefs.intervalSec(act));
        } catch (Exception e) {
            putError(o, e);
        }
        return o.toString();
    }

    @JavascriptInterface
    public String startWatch() {
        JSONObject o = new JSONObject();
        try {
            if (!hasNotifyPermission() && Build.VERSION.SDK_INT >= 33) act.requestNotifyPermission();
            Prefs.setWatching(act, true);
            AlertsService.start(act);
            o.put("ok", true);
            o.put("watching", true);
            o.put("canNotify", hasNotifyPermission());
        } catch (Exception e) {
            putError(o, e);
        }
        return o.toString();
    }

    @JavascriptInterface
    public String stopWatch() {
        JSONObject o = new JSONObject();
        try {
            AlertsService.stop(act);
            o.put("ok", true);
            o.put("watching", false);
        } catch (Exception e) {
            putError(o, e);
        }
        return o.toString();
    }

    /** 立刻拉一次 /api/alerts，把服务器返回的 JSON 原样交给页面（出错也返回 JSON） */
    @JavascriptInterface
    public String refresh() {
        try {
            return Api.fetchAlerts(Prefs.serverUrl(act));
        } catch (Throwable t) {
            JSONObject o = new JSONObject();
            putError(o, t);
            return o.toString();
        }
    }

    @JavascriptInterface
    public String testNotify() {
        JSONObject o = new JSONObject();
        try {
            if (!hasNotifyPermission()) {
                o.put("ok", false);
                o.put("error", "没有通知权限（系统设置 → 应用 → 工作台 → 通知 里允许）");
                return o.toString();
            }
            Notifier.show(act, Notifier.ID_TEST, Notifier.alert(act, "工作台 · 测试通知", "这是测试：真到了买卖点，会写成「买入 100 股（约 579.01 元）· 止损 5.10 · 目标 5.95」这样能照着做的提醒。"));
            o.put("ok", true);
        } catch (Exception e) {
            putError(o, e);
        }
        return o.toString();
    }

    @JavascriptInterface
    public boolean hasNotifyPermission() {
        return notifyAllowed(act);
    }

    @JavascriptInterface
    public void requestNotifyPermission() {
        act.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (Build.VERSION.SDK_INT >= 33) act.requestNotifyPermission();
            }
        });
    }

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

    private static void putError(JSONObject o, Throwable e) {
        try {
            o.put("ok", false);
            String m = e == null ? "未知错误" : (e.getMessage() == null ? e.toString() : e.getMessage());
            o.put("error", m);
        } catch (Exception ignored) {
        }
    }
}
