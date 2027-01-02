package top.yaowoo.stock;

import android.content.Context;
import android.content.SharedPreferences;

import java.util.HashSet;
import java.util.Set;

/** 配置 + 已通知过的提醒 id（按天去重：同一天同一个信号只响一次） */
final class Prefs {
    private static final String FILE = "stock_watch";
    private static final String K_URL = "serverUrl";
    private static final String K_SEC = "intervalSec";
    private static final String K_WATCHING = "watching";
    private static final String K_NOTIFIED = "notified";
    private static final String K_LAST_AT = "lastAt";
    private static final String K_LAST_ERR = "lastError";

    static final String DEFAULT_URL = "http://stock.yaowoo.top";
    static final int DEFAULT_SEC = 60;

    private Prefs() {}

    private static SharedPreferences sp(Context c) {
        return c.getApplicationContext().getSharedPreferences(FILE, Context.MODE_PRIVATE);
    }

    static String serverUrl(Context c) {
        String u = sp(c).getString(K_URL, DEFAULT_URL);
        if (u == null || u.trim().isEmpty()) u = DEFAULT_URL;
        return u.endsWith("/") ? u.substring(0, u.length() - 1) : u.trim();
    }

    static void setServerUrl(Context c, String url) {
        sp(c).edit().putString(K_URL, url).apply();
    }

    static int intervalSec(Context c) {
        int v = sp(c).getInt(K_SEC, DEFAULT_SEC);
        return Math.max(15, Math.min(1800, v));
    }

    static void setIntervalSec(Context c, int sec) {
        sp(c).edit().putInt(K_SEC, Math.max(15, Math.min(1800, sec))).apply();
    }

    static boolean watching(Context c) {
        return sp(c).getBoolean(K_WATCHING, false);
    }

    static void setWatching(Context c, boolean on) {
        sp(c).edit().putBoolean(K_WATCHING, on).apply();
    }

    static Set<String> notified(Context c) {
        Set<String> s = sp(c).getStringSet(K_NOTIFIED, null);
        return s == null ? new HashSet<String>() : new HashSet<String>(s);
    }

    static void setNotified(Context c, Set<String> ids) {
        sp(c).edit().putStringSet(K_NOTIFIED, ids).apply();
    }

    static long lastAt(Context c) {
        return sp(c).getLong(K_LAST_AT, 0);
    }

    static void setLastAt(Context c, long at) {
        sp(c).edit().putLong(K_LAST_AT, at).apply();
    }

    static String lastError(Context c) {
        return sp(c).getString(K_LAST_ERR, "");
    }

    static void setLastError(Context c, String err) {
        sp(c).edit().putString(K_LAST_ERR, err == null ? "" : err).apply();
    }
}
