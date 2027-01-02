package top.yaowoo.stock;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/** 最简单的 HTTP：GET /api/alerts 拿 JSON 文本（8 秒超时，不重试；失败由调用方显示错误） */
final class Api {
    private Api() {}

    static String get(String url, int timeoutMs) throws IOException {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(url).openConnection();
            c.setRequestMethod("GET");
            c.setConnectTimeout(timeoutMs);
            c.setReadTimeout(timeoutMs);
            c.setRequestProperty("Accept", "application/json");
            c.setRequestProperty("Cache-Control", "no-store");
            c.setUseCaches(false);
            int code = c.getResponseCode();
            InputStream in = code >= 200 && code < 300 ? c.getInputStream() : c.getErrorStream();
            String body = in == null ? "" : readAll(in);
            if (code < 200 || code >= 300) {
                throw new IOException("服务器返回 " + code + (body.isEmpty() ? "" : "：" + trim(body, 120)));
            }
            return body;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    private static String readAll(InputStream in) throws IOException {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[4096];
        int n;
        try {
            while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
        } finally {
            in.close();
        }
        return new String(bos.toByteArray(), StandardCharsets.UTF_8);
    }

    private static String trim(String s, int n) {
        return s.length() <= n ? s : s.substring(0, n) + "…";
    }

    /** 调 /api/alerts；出错抛 IOException（错误信息直接给人看） */
    static String fetchAlerts(String serverUrl) throws IOException {
        String base = serverUrl == null ? Prefs.DEFAULT_URL : serverUrl.trim();
        if (base.endsWith("/")) base = base.substring(0, base.length() - 1);
        return get(base + "/api/alerts?limit=60", 8000);
    }
}
