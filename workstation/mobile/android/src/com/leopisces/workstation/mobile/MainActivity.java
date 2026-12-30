package com.leopisces.workstation.mobile;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Bundle;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.inputmethod.EditorInfo;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.JsResult;
import android.webkit.SslErrorHandler;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;

/**
 * Workstation 手机端：原生 WebView 壳。
 * - 首次打开只需输入访问密码（服务器地址默认 http://workstation.yaowoo.top，不用填）
 * - 密码经 POST /api/login 校验通过后，服务端自动返回访问令牌，APP 保存令牌并加载电脑上的 Web UI
 * - 高级设置里可以改服务器地址 / 粘贴配对链接 / 填令牌（备用）
 * - 支持文件/图片选择上传、JS 弹窗、返回键、加载失败重试、JS 桥返回服务器设置页
 */
public class MainActivity extends Activity {
    private static final String PREFS = "workstation_pair";
    private static final String KEY_BASE = "base_url";
    private static final String KEY_TOKEN = "token";
    private static final int REQ_FILE = 1001;
    public static final String APP_VERSION = "1.0.0";
    /** 默认服务器地址：手机上不用填地址，只输密码即可 */
    public static final String DEFAULT_SERVER = "http://workstation.yaowoo.top";

    private static final int C_BG = Color.parseColor("#111214");
    private static final int C_INPUT = Color.parseColor("#131417");
    private static final int C_LINE = Color.parseColor("#3a3c43");
    private static final int C_TEXT = Color.parseColor("#f2f3f5");
    private static final int C_MUTED = Color.parseColor("#8b8d94");
    private static final int C_ACCENT = Color.parseColor("#4a8df8");
    private static final int C_DANGER = Color.parseColor("#e2757e");

    private WebView webView;
    private ProgressBar progress;
    private ScrollView pairView;
    private EditText passwordInput;
    private EditText serverInput;
    private EditText tokenInput;
    private LinearLayout advancedBox;
    private Button connectButton;
    private TextView errorText;
    private ValueCallback<Uri[]> filePathCallback;
    private String baseUrl = "";
    private String token = "";

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    private GradientDrawable box(int fill, int stroke, int radiusDp) {
        GradientDrawable d = new GradientDrawable();
        d.setColor(fill);
        d.setCornerRadius(dp(radiusDp));
        if (stroke != 0) d.setStroke(dp(1), stroke);
        return d;
    }

    private TextView label(String text) {
        TextView tv = new TextView(this);
        tv.setText(text);
        tv.setTextColor(C_MUTED);
        tv.setTextSize(12);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(14);
        lp.bottomMargin = dp(6);
        tv.setLayoutParams(lp);
        return tv;
    }

    private EditText makeInput(String hint, boolean mono) {
        EditText et = new EditText(this);
        et.setHint(hint);
        et.setHintTextColor(Color.parseColor("#5b5e67"));
        et.setTextColor(C_TEXT);
        et.setTextSize(14);
        et.setSingleLine(true);
        et.setBackground(box(C_INPUT, C_LINE, 8));
        et.setPadding(dp(11), dp(11), dp(11), dp(11));
        if (mono) et.setTypeface(Typeface.MONOSPACE);
        return et;
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        WebView.setWebContentsDebuggingEnabled(true);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(C_BG);

        webView = new WebView(this);
        webView.setBackgroundColor(C_BG);
        configureWebView();
        root.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progress.setMax(100);
        progress.setVisibility(View.GONE);
        FrameLayout.LayoutParams pLp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(3));
        pLp.gravity = Gravity.TOP;
        root.addView(progress, pLp);

        pairView = buildPairView();
        pairView.setVisibility(View.GONE);
        root.addView(pairView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        setContentView(root);

        SharedPreferences sp = getSharedPreferences(PREFS, MODE_PRIVATE);
        baseUrl = sp.getString(KEY_BASE, "");
        token = sp.getString(KEY_TOKEN, "");
        if (!baseUrl.isEmpty() && !token.isEmpty()) {
            loadStartUrl();
        } else {
            showPair();
        }
    }

    private ScrollView buildPairView() {
        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(C_BG);
        scroll.setFillViewport(true);

        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setPadding(dp(22), dp(48), dp(22), dp(28));
        scroll.addView(col, new ScrollView.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        TextView logo = new TextView(this);
        logo.setText("W");
        logo.setTextColor(Color.WHITE);
        logo.setTextSize(22);
        logo.setTypeface(Typeface.DEFAULT_BOLD);
        logo.setGravity(Gravity.CENTER);
        GradientDrawable logoBg = new GradientDrawable(
                GradientDrawable.Orientation.TL_BR,
                new int[] { Color.parseColor("#5a9bff"), Color.parseColor("#6d5dfc") });
        logoBg.setCornerRadius(dp(11));
        logo.setBackground(logoBg);
        LinearLayout.LayoutParams logoLp = new LinearLayout.LayoutParams(dp(44), dp(44));
        logoLp.bottomMargin = dp(16);
        col.addView(logo, logoLp);

        TextView title = new TextView(this);
        title.setText("Workstation 手机端");
        title.setTextColor(C_TEXT);
        title.setTextSize(21);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        col.addView(title);

        TextView sub = new TextView(this);
        sub.setText("远程操作电脑上的 Workstation：提交需求、确认验收、看会话终端\n版本 v" + APP_VERSION + " · 默认连接 " + DEFAULT_SERVER);
        sub.setTextColor(C_MUTED);
        sub.setTextSize(12.5f);
        sub.setLineSpacing(dp(2), 1f);
        LinearLayout.LayoutParams subLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        subLp.topMargin = dp(6);
        col.addView(sub, subLp);

        col.addView(label("访问密码"));
        passwordInput = makeInput("访问密码（电脑端「手机访问」里设置）", false);
        passwordInput.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        passwordInput.setImeOptions(EditorInfo.IME_ACTION_DONE);
        passwordInput.setOnEditorActionListener((v, actionId, event) -> {
            if (actionId == EditorInfo.IME_ACTION_DONE) {
                connectFromInputs();
                return true;
            }
            return false;
        });
        col.addView(passwordInput, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        errorText = new TextView(this);
        errorText.setTextColor(C_DANGER);
        errorText.setTextSize(12);
        errorText.setVisibility(View.GONE);
        LinearLayout.LayoutParams errLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        errLp.topMargin = dp(10);
        col.addView(errorText, errLp);

        connectButton = new Button(this);
        connectButton.setText("连接 Workstation");
        connectButton.setAllCaps(false);
        connectButton.setTextColor(Color.WHITE);
        connectButton.setTextSize(15);
        connectButton.setTypeface(Typeface.DEFAULT_BOLD);
        connectButton.setBackground(box(C_ACCENT, 0, 10));
        connectButton.setPadding(dp(14), dp(12), dp(14), dp(12));
        LinearLayout.LayoutParams btnLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        btnLp.topMargin = dp(18);
        connectButton.setLayoutParams(btnLp);
        connectButton.setOnClickListener(v -> connectFromInputs());
        col.addView(connectButton);

        TextView advToggle = new TextView(this);
        advToggle.setText("高级设置（服务器地址 / 配对令牌）");
        advToggle.setTextColor(C_ACCENT);
        advToggle.setTextSize(12.5f);
        advToggle.setGravity(Gravity.CENTER);
        advToggle.setPadding(dp(8), dp(14), dp(8), dp(8));
        advToggle.setOnClickListener(v -> {
            if (advancedBox != null) {
                advancedBox.setVisibility(advancedBox.getVisibility() == View.VISIBLE ? View.GONE : View.VISIBLE);
            }
        });
        col.addView(advToggle);

        advancedBox = new LinearLayout(this);
        advancedBox.setOrientation(LinearLayout.VERTICAL);
        advancedBox.setVisibility(View.GONE);

        advancedBox.addView(label("服务器地址（默认已填好，一般不用改）"));
        serverInput = makeInput(DEFAULT_SERVER, true);
        serverInput.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        serverInput.setText(DEFAULT_SERVER);
        advancedBox.addView(serverInput, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        advancedBox.addView(label("配对令牌（可选，留空用密码登录；粘贴配对链接可自动识别）"));
        tokenInput = makeInput("配对令牌 / 配对链接（可选）", true);
        advancedBox.addView(tokenInput, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        col.addView(advancedBox);

        TextView tip = new TextView(this);
        tip.setText("电脑端 Workstation 侧栏底部「手机访问」→ 开启远程访问、设置访问密码；\n"
                + "验证通过后会自动换取访问令牌并记住，下次打开不用再输密码。\n"
                + "所有页面 / 接口 / WebSocket 都需要授权；连接后点右上角「服务器」可重新配对。");
        tip.setTextColor(Color.parseColor("#64666d"));
        tip.setTextSize(11.5f);
        tip.setLineSpacing(dp(2), 1f);
        LinearLayout.LayoutParams tipLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        tipLp.topMargin = dp(12);
        col.addView(tip, tipLp);

        return scroll;
    }

    private void showPairError(String msg) {
        errorText.setText(msg);
        errorText.setVisibility(View.VISIBLE);
    }

    private void setBusy(boolean busy, String label) {
        if (connectButton != null) {
            connectButton.setEnabled(!busy);
            connectButton.setText(busy ? label : "连接 Workstation");
        }
        if (passwordInput != null) passwordInput.setEnabled(!busy);
        if (serverInput != null) serverInput.setEnabled(!busy);
        if (tokenInput != null) tokenInput.setEnabled(!busy);
    }

    private void connectFromInputs() {
        String rawServer = serverInput == null ? "" : serverInput.getText().toString().trim();
        if (rawServer.isEmpty()) rawServer = DEFAULT_SERVER;
        String fallbackToken = tokenInput == null ? "" : tokenInput.getText().toString().trim();
        Pairing.Link link = Pairing.parse(rawServer, fallbackToken);
        if (link == null || link.baseUrl.isEmpty()) {
            showPairError("服务器地址不正确（默认 " + DEFAULT_SERVER + "，一般不用改）");
            return;
        }
        // 高级设置里直接给了令牌 / 配对链接：直接连（备用通道）
        if (!link.token.isEmpty()) {
            baseUrl = link.baseUrl;
            token = link.token;
            savePrefs();
            errorText.setVisibility(View.GONE);
            loadStartUrl();
            return;
        }
        String pwd = passwordInput == null ? "" : passwordInput.getText().toString().trim();
        if (pwd.isEmpty()) {
            showPairError("请输入访问密码");
            return;
        }
        loginWithPassword(link.baseUrl, pwd);
    }

    /** 用访问密码换访问令牌：POST {base}/api/login {password} → { ok, token } */
    private void loginWithPassword(final String base, final String password) {
        setBusy(true, "登录中…");
        if (errorText != null) errorText.setVisibility(View.GONE);
        new Thread(new Runnable() {
            @Override
            public void run() {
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
                    byte[] bytes = payload.toString().getBytes("UTF-8");
                    OutputStream os = conn.getOutputStream();
                    os.write(bytes);
                    os.flush();
                    os.close();
                    final int code = conn.getResponseCode();
                    InputStream is = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
                    final String text = readAll(is);
                    boolean ok = false;
                    String newToken = "";
                    String errMsg = "";
                    try {
                        JSONObject json = new JSONObject(text);
                        ok = code == 200 && json.optBoolean("ok", false);
                        newToken = json.optString("token", "");
                        errMsg = json.optString("error", "");
                    } catch (Exception pe) {
                        errMsg = "服务器返回异常（HTTP " + code + "）";
                    }
                    final boolean success = ok && !newToken.isEmpty();
                    final String failMsg = !errMsg.isEmpty() ? errMsg : "访问密码不对";
                    final String got = newToken;
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            setBusy(false, null);
                            if (success) {
                                baseUrl = base;
                                token = got;
                                savePrefs();
                                if (errorText != null) errorText.setVisibility(View.GONE);
                                loadStartUrl();
                            } else {
                                showPairError(failMsg);
                            }
                        }
                    });
                } catch (final Exception e) {
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            setBusy(false, null);
                            showPairError("连不上服务器：" + (e.getMessage() == null ? "网络错误" : e.getMessage()));
                        }
                    });
                } finally {
                    if (conn != null) conn.disconnect();
                }
            }
        }).start();
    }

    private String readAll(InputStream is) throws Exception {
        if (is == null) return "";
        StringBuilder sb = new StringBuilder();
        BufferedReader br = new BufferedReader(new InputStreamReader(is, "UTF-8"));
        String line;
        while ((line = br.readLine()) != null) sb.append(line);
        br.close();
        return sb.toString();
    }

    private void savePrefs() {
        SharedPreferences sp = getSharedPreferences(PREFS, MODE_PRIVATE);
        sp.edit().putString(KEY_BASE, baseUrl).putString(KEY_TOKEN, token).apply();
    }

    private void showPair() {
        if (pairView != null) pairView.setVisibility(View.VISIBLE);
        if (webView != null) webView.setVisibility(View.GONE);
        if (errorText != null) errorText.setVisibility(View.GONE);
        setBusy(false, null);
        SharedPreferences sp = getSharedPreferences(PREFS, MODE_PRIVATE);
        String b = sp.getString(KEY_BASE, baseUrl);
        String t = sp.getString(KEY_TOKEN, token);
        if (serverInput != null) serverInput.setText(b == null || b.isEmpty() ? DEFAULT_SERVER : b);
        if (tokenInput != null) tokenInput.setText(t == null ? "" : t);
        if (passwordInput != null) passwordInput.setText("");
        if (advancedBox != null) advancedBox.setVisibility(View.GONE);
    }

    private void loadStartUrl() {
        if (baseUrl == null || baseUrl.isEmpty()) {
            showPair();
            return;
        }
        if (pairView != null) pairView.setVisibility(View.GONE);
        if (webView != null) webView.setVisibility(View.VISIBLE);
        String url = Pairing.buildUrl(baseUrl, token);
        if (!url.isEmpty()) webView.loadUrl(url);
    }

    private void configureWebView() {
        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(false);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setSupportMultipleWindows(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);
        s.setUserAgentString(s.getUserAgentString() + " WorkstationAndroid/" + APP_VERSION);

        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(webView, false);

        webView.addJavascriptInterface(new Bridge(), "WorkstationAndroid");
        webView.setWebViewClient(new WsClient());
        webView.setWebChromeClient(new WsChrome());
    }

    private boolean sameOrigin(Uri uri) {
        if (uri == null || baseUrl == null || baseUrl.isEmpty()) return false;
        try {
            URI base = new URI(baseUrl);
            String bScheme = base.getScheme();
            String bHost = base.getHost();
            int bPort = base.getPort();
            String uScheme = uri.getScheme();
            String uHost = uri.getHost();
            int uPort = uri.getPort();
            if (bScheme == null || bHost == null || uScheme == null || uHost == null) return false;
            int bDefault = "https".equalsIgnoreCase(bScheme) ? 443 : 80;
            int uDefault = "https".equalsIgnoreCase(uScheme) ? 443 : 80;
            int bEff = bPort > 0 ? bPort : bDefault;
            int uEff = uPort > 0 ? uPort : uDefault;
            return bScheme.equalsIgnoreCase(uScheme) && bHost.equalsIgnoreCase(uHost) && bEff == uEff;
        } catch (Exception e) {
            return false;
        }
    }

    private void showErrorPage(String message) {
        String safe = message == null ? "网络错误" : message
                .replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;");
        String html = "<!doctype html><html><head><meta charset='utf-8'>"
                + "<meta name='viewport' content='width=device-width,initial-scale=1'>"
                + "<style>html,body{margin:0;height:100%;background:#111214;color:#d4d5d9;"
                + "font-family:system-ui,sans-serif}body{display:flex;align-items:center;justify-content:center;padding:24px}"
                + ".box{max-width:360px;width:100%;background:#1b1c20;border:1px solid #292a2f;border-radius:14px;padding:22px}"
                + "h2{margin:0 0 8px;font-size:17px;color:#f2f3f5}p{margin:0 0 16px;font-size:13px;color:#8b8d94;line-height:1.6}"
                + "button{width:100%;margin-top:8px;padding:11px;border-radius:8px;border:1px solid #3a3c43;"
                + "background:#232428;color:#f2f3f5;font-size:14px}button.p{background:#4a8df8;border-color:#4a8df8;color:#fff}"
                + "</style></head><body><div class='box'><h2>连不上 Workstation</h2>"
                + "<p>" + safe + "<br>请确认电脑上的 Workstation 正在运行、远程访问已开启、手机和电脑网络可达。</p>"
                + "<button class='p' onclick='WorkstationAndroid.reload()'>重试</button>"
                + "<button onclick='WorkstationAndroid.openSettings()'>切换服务器 / 重新配对</button>"
                + "</div></body></html>";
        webView.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null);
    }

    private class WsClient extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            if (request == null) return false;
            Uri uri = request.getUrl();
            if (uri == null) return false;
            String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase();
            if (scheme.equals("http") || scheme.equals("https")) {
                if (sameOrigin(uri)) return false;
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (Exception e) {
                    // 忽略无法打开的外部链接
                }
                return true;
            }
            if (scheme.equals("about") || scheme.equals("data") || scheme.equals("blob") || scheme.equals("javascript")) {
                return false;
            }
            return true;
        }

        @Override
        public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
            progress.setVisibility(View.VISIBLE);
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            progress.setVisibility(View.GONE);
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request != null && request.isForMainFrame()) {
                String desc = error != null && error.getDescription() != null
                        ? error.getDescription().toString() : "网络错误";
                showErrorPage(desc);
            }
        }

        @Override
        public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
            handler.cancel();
            showErrorPage("HTTPS 证书校验失败");
        }
    }

    private class WsChrome extends WebChromeClient {
        @Override
        public void onProgressChanged(WebView view, int newProgress) {
            progress.setProgress(newProgress);
        }

        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (filePathCallback != null) {
                filePathCallback.onReceiveValue(null);
            }
            filePathCallback = callback;
            Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            String type = "*/*";
            if (params != null) {
                String[] accept = params.getAcceptTypes();
                if (accept != null && accept.length > 0 && accept[0] != null && !accept[0].trim().isEmpty()) {
                    type = accept[0].trim();
                }
                if (params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) {
                    intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                }
            }
            intent.setType(type);
            try {
                startActivityForResult(Intent.createChooser(intent, "选择图片 / 文件"), REQ_FILE);
            } catch (Exception e) {
                filePathCallback = null;
                return false;
            }
            return true;
        }

        @Override
        public boolean onJsAlert(WebView view, String url, String message, final JsResult result) {
            new AlertDialog.Builder(MainActivity.this)
                    .setTitle("Workstation")
                    .setMessage(message)
                    .setPositiveButton("确定", (d, w) -> result.confirm())
                    .setOnCancelListener(d -> result.cancel())
                    .show();
            return true;
        }

        @Override
        public boolean onJsConfirm(WebView view, String url, String message, final JsResult result) {
            new AlertDialog.Builder(MainActivity.this)
                    .setTitle("Workstation")
                    .setMessage(message)
                    .setPositiveButton("确定", (d, w) -> result.confirm())
                    .setNegativeButton("取消", (d, w) -> result.cancel())
                    .setOnCancelListener(d -> result.cancel())
                    .show();
            return true;
        }
    }

    private class Bridge {
        @JavascriptInterface
        public String getVersion() {
            return APP_VERSION;
        }

        @JavascriptInterface
        public void openSettings() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    showPair();
                }
            });
        }

        @JavascriptInterface
        public void reload() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    loadStartUrl();
                }
            });
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_FILE) {
            if (filePathCallback == null) return;
            Uri[] results = null;
            if (resultCode == Activity.RESULT_OK && data != null) {
                ClipData clip = data.getClipData();
                if (clip != null && clip.getItemCount() > 0) {
                    results = new Uri[clip.getItemCount()];
                    for (int i = 0; i < clip.getItemCount(); i++) {
                        results[i] = clip.getItemAt(i).getUri();
                    }
                } else if (data.getData() != null) {
                    results = new Uri[] { data.getData() };
                }
            }
            filePathCallback.onReceiveValue(results);
            filePathCallback = null;
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @SuppressWarnings("deprecation")
    @Override
    public void onBackPressed() {
        if (pairView != null && pairView.getVisibility() == View.VISIBLE) {
            super.onBackPressed();
            return;
        }
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
            return;
        }
        new AlertDialog.Builder(this)
                .setTitle("Workstation")
                .setMessage("要退出手机端吗？")
                .setPositiveButton("退出", (d, w) -> finish())
                .setNeutralButton("切换服务器", (d, w) -> showPair())
                .setNegativeButton("取消", null)
                .show();
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            try {
                ViewGroup parent = (ViewGroup) webView.getParent();
                if (parent != null) parent.removeView(webView);
                webView.destroy();
            } catch (Exception e) {
                // 忽略退出清理异常
            }
            webView = null;
        }
        super.onDestroy();
    }
}
