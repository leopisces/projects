package com.leopisces.workstation.mobile;

/** 纯 Java 自测（构建 APK 时用 JDK 直接跑）：java PairingSelfTest */
public final class PairingSelfTest {
    private static void eq(String actual, String expected, String label) {
        if (actual == null ? expected != null : !actual.equals(expected)) {
            throw new AssertionError(label + ": expected=" + expected + " actual=" + actual);
        }
    }

    private static void check(boolean v, String label) {
        if (!v) throw new AssertionError(label);
    }

    public static void main(String[] args) {
        Pairing.Link a = Pairing.parse("192.168.1.8:7790", "abc123");
        check(a != null, "parse host:port");
        eq(a.baseUrl, "http://192.168.1.8:7790", "host:port base");
        eq(a.token, "abc123", "host:port token");
        eq(a.buildUrl(), "http://192.168.1.8:7790/?token=abc123", "host:port url");

        Pairing.Link b = Pairing.parse("http://workstation.yaowoo.top/?token=11223344556677889900aabbccddeeff", "");
        check(b != null, "parse pairing link");
        eq(b.baseUrl, "http://workstation.yaowoo.top", "link base");
        eq(b.token, "11223344556677889900aabbccddeeff", "link token");
        eq(b.buildUrl(), "http://workstation.yaowoo.top/?token=11223344556677889900aabbccddeeff", "link url");

        Pairing.Link c = Pairing.parse("https://workstation.yaowoo.top/?x=1&token=a%20b#frag", "fallback");
        check(c != null, "parse https link");
        eq(c.baseUrl, "https://workstation.yaowoo.top", "https base");
        eq(c.token, "a b", "token url-decoded");
        check(c.buildUrl().startsWith("https://workstation.yaowoo.top/?token="), "https build");

        Pairing.Link d = Pairing.parse("workstation.yaowoo.top/?token=tok", "");
        check(d != null, "parse without scheme");
        eq(d.baseUrl, "http://workstation.yaowoo.top", "no scheme base");
        eq(d.token, "tok", "no scheme token");

        Pairing.Link e = Pairing.parse("https://workstation.yaowoo.top/", "only-token");
        check(e != null, "parse url + fallback token");
        eq(e.token, "only-token", "fallback token");
        eq(e.buildUrl(), "https://workstation.yaowoo.top/?token=only-token", "fallback url");

        check(Pairing.parse("", "") == null, "empty input rejected");
        check(Pairing.parse("ftp://x.com", "t") == null, "non-http scheme rejected");
        check(Pairing.parse("   ", "t") == null, "blank input rejected");
        check(Pairing.buildUrl("http://h:7790/", "").equals("http://h:7790/"), "no token -> base/");

        System.out.println("PairingSelfTest OK");
    }
}
