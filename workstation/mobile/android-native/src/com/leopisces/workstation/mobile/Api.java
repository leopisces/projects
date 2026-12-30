package com.leopisces.workstation.mobile;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;

/** HTTP 接口（登录换令牌 / 上传附件 / 取验收证据），全部用系统 HttpURLConnection，不引额外网络库。 */
final class Api {
    private Api() {}

    static final String DEFAULT_SERVER = "http://workstation.yaowoo.top";

    /** 规范化服务器地址：空 → 默认；无协议补 http://；只保留 scheme://host[:port]；非法返回 null。 */
    static String normalizeBase(String raw) {
        String s = raw == null ? "" : raw.trim();
        if (s.isEmpty()) s = DEFAULT_SERVER;
        if (!s.contains("://")) s = "http://" + s;
        try {
            URI u = new URI(s);
            String scheme = u.getScheme() == null ? "" : u.getScheme().toLowerCase();
            if (!scheme.equals("http") && !scheme.equals("https")) return null;
            String host = u.getHost();
            if (host == null || host.trim().isEmpty()) return null;
            String hostPart = host.contains(":") && !host.startsWith("[") ? "[" + host + "]" : host;
            return scheme + "://" + hostPart + (u.getPort() > 0 ? ":" + u.getPort() : "");
        } catch (Exception e) {
            return null;
        }
    }

    static String wsBase(String base) {
        if (base.startsWith("https://")) return "wss://" + base.substring("https://".length());
        return "ws://" + base.substring("http://".length());
    }

    static String enc(String s) {
        try {
            return URLEncoder.encode(s == null ? "" : s, "UTF-8");
        } catch (Exception e) {
            return s == null ? "" : s;
        }
    }

    static JSONObject login(String base, String password) {
        JSONObject out = new JSONObject();
        HttpURLConnection conn = null;
        try {
            URL url = new URL(base + "/api/login");
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(15000);
            conn.setDoOutput(true);
            conn.setUseCaches(false);
            conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            conn.setRequestProperty("Accept", "application/json");
            JSONObject payload = new JSONObject();
            payload.put("password", password);
            byte[] bytes = payload.toString().getBytes(StandardCharsets.UTF_8);
            OutputStream os = conn.getOutputStream();
            os.write(bytes);
            os.flush();
            os.close();
            int code = conn.getResponseCode();
            InputStream is = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
            String text = readString(is);
            JSONObject body;
            try {
                body = new JSONObject(text);
            } catch (Exception pe) {
                body = new JSONObject();
            }
            if (code == 200 && body.optBoolean("ok", false)) {
                out.put("ok", true);
                out.put("token", body.optString("token", ""));
            } else {
                out.put("ok", false);
                out.put("error", body.optString("error", "访问密码不对（HTTP " + code + "）"));
            }
        } catch (Exception e) {
            try {
                out.put("ok", false);
                out.put("error", "连不上服务器：" + (e.getMessage() == null ? "网络错误" : e.getMessage()));
            } catch (Exception ignored) {}
        } finally {
            if (conn != null) conn.disconnect();
        }
        return out;
    }

    static JSONObject upload(String base, String token, String name, String mime, byte[] bytes) {
        JSONObject out = new JSONObject();
        HttpURLConnection conn = null;
        try {
            String urlStr = base + "/api/upload?token=" + enc(token) + "&name=" + enc(name == null ? "upload.bin" : name);
            URL url = new URL(urlStr);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(30000);
            conn.setDoOutput(true);
            conn.setUseCaches(false);
            conn.setRequestProperty("Content-Type", mime == null || mime.isEmpty() ? "application/octet-stream" : mime);
            OutputStream os = conn.getOutputStream();
            os.write(bytes);
            os.flush();
            os.close();
            int code = conn.getResponseCode();
            InputStream is = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
            String text = readString(is);
            JSONObject body;
            try {
                body = new JSONObject(text);
            } catch (Exception pe) {
                body = new JSONObject();
            }
            out.put("code", code);
            out.put("ok", code == 200 && body.optBoolean("ok", false));
            out.put("path", body.optString("path", ""));
            out.put("error", body.optString("error", code == 200 ? "" : "上传失败（HTTP " + code + "）"));
        } catch (Exception e) {
            try {
                out.put("ok", false);
                out.put("error", "上传失败：" + (e.getMessage() == null ? "网络错误" : e.getMessage()));
            } catch (Exception ignored) {}
        } finally {
            if (conn != null) conn.disconnect();
        }
        return out;
    }

    static String fetchString(String urlStr) {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(urlStr);
            conn = (HttpURLConnection) url.openConnection();
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(20000);
            conn.setUseCaches(false);
            int code = conn.getResponseCode();
            if (code != 200) return null;
            return readString(conn.getInputStream());
        } catch (Exception e) {
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    static byte[] fetchBytes(String urlStr, int maxBytes) {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(urlStr);
            conn = (HttpURLConnection) url.openConnection();
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(30000);
            conn.setUseCaches(false);
            int code = conn.getResponseCode();
            if (code != 200) return null;
            InputStream is = conn.getInputStream();
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = is.read(buf)) > 0) {
                bos.write(buf, 0, n);
                if (bos.size() > maxBytes) return null;
            }
            is.close();
            return bos.toByteArray();
        } catch (Exception e) {
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    static String readString(InputStream is) throws Exception {
        if (is == null) return "";
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = is.read(buf)) > 0) bos.write(buf, 0, n);
        is.close();
        return new String(bos.toByteArray(), StandardCharsets.UTF_8);
    }
}
