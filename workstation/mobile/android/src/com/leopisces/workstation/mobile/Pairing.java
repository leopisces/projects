package com.leopisces.workstation.mobile;

import java.net.URI;
import java.net.URLDecoder;
import java.net.URLEncoder;

/**
 * 配对地址解析（纯 Java，不依赖 Android，方便命令行自测）：
 * - 支持粘贴整条配对链接：http://workstation.yaowoo.top/?token=xxx（自动识别 token）
 * - 也支持只填地址（192.168.1.8:7790 / https://xxx）+ 单独填令牌
 * - buildUrl 把 base 规范成 base + "/?token=..."，与电脑端二维码 / 配对链接一致
 */
public final class Pairing {
    public static final class Link {
        public final String baseUrl;
        public final String token;

        public Link(String baseUrl, String token) {
            this.baseUrl = baseUrl;
            this.token = token == null ? "" : token;
        }

        public String buildUrl() {
            return Pairing.buildUrl(baseUrl, token);
        }
    }

    private Pairing() {}

    public static Link parse(String rawInput, String fallbackToken) {
        String text = rawInput == null ? "" : rawInput.trim();
        if (text.isEmpty()) return null;
        if (!text.contains("://")) {
            text = "http://" + text;
        }
        URI uri;
        try {
            uri = new URI(text);
        } catch (Exception e) {
            return null;
        }
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase();
        if (!scheme.equals("http") && !scheme.equals("https")) return null;
        String host = uri.getHost();
        if (host == null || host.trim().isEmpty()) return null;
        String hostPart = (host.contains(":") && !host.startsWith("[")) ? "[" + host + "]" : host;
        int port = uri.getPort();
        String base = scheme + "://" + hostPart + (port > 0 ? ":" + port : "");
        String token = extractToken(uri.getRawQuery());
        if (token.isEmpty()) {
            token = fallbackToken == null ? "" : fallbackToken.trim();
        }
        return new Link(base, token);
    }

    public static String extractToken(String rawQuery) {
        if (rawQuery == null || rawQuery.isEmpty()) return "";
        for (String part : rawQuery.split("&")) {
            int eq = part.indexOf('=');
            if (eq < 0) continue;
            String key = part.substring(0, eq);
            if (!key.equals("token")) continue;
            String value = part.substring(eq + 1);
            try {
                return URLDecoder.decode(value, "UTF-8");
            } catch (Exception e) {
                return value;
            }
        }
        return "";
    }

    public static String buildUrl(String baseUrl, String token) {
        String base = baseUrl == null ? "" : baseUrl.trim();
        while (base.endsWith("/")) base = base.substring(0, base.length() - 1);
        if (base.isEmpty()) return "";
        String t = token == null ? "" : token.trim();
        if (t.isEmpty()) return base + "/";
        try {
            return base + "/?token=" + URLEncoder.encode(t, "UTF-8");
        } catch (Exception e) {
            return base + "/?token=" + t;
        }
    }
}
