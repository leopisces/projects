package top.yaowoo.stock;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

/**
 * 赚点钱 · 买卖点提醒（APK 壳）：WebView 载入内置界面（assets/ui/index.html），
 * 数据 / 通知 / 后台盯盘都走原生（AndroidBridge + AlertsService）。
 */
public class MainActivity extends Activity {
    static final int REQ_NOTIFY = 9001;

    private WebView web;
    volatile boolean serviceRunning = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Notifier.ensureChannels(this);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#f3f4f1"));
        root.setLayoutParams(new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#f3f4f1"));
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(false);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(false);
        s.setTextZoom(100);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        web.setWebViewClient(new WebViewClient());
        web.addJavascriptInterface(new WebBridge(this), "AndroidBridge");
        root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);

        serviceRunning = Prefs.watching(this);
        web.loadUrl("file:///android_asset/ui/index.html");

        if (Build.VERSION.SDK_INT >= 33 && !WebBridge.notifyAllowed(this)) {
            requestNotifyPermission();
        }
    }

    void requestNotifyPermission() {
        if (Build.VERSION.SDK_INT >= 33) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIFY);
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_NOTIFY) refreshPage();
    }

    String versionName() {
        try {
            return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
        } catch (Exception e) {
            return "";
        }
    }

    private void refreshPage() {
        if (web != null) web.evaluateJavascript("window.__refresh && window.__refresh()", null);
    }

    @Override
    protected void onResume() {
        super.onResume();
        // 上次开着盯盘（或系统把服务回收了 / 刚覆盖安装）→ 进 App 就把它拉起来，保证「盯盘中」状态和实际一致
        serviceRunning = Prefs.watching(this);
        if (serviceRunning) {
            try {
                AlertsService.start(this);
            } catch (Throwable ignored) {
                // 后台启动受限就等用户手动点一下胶囊
            }
        }
        refreshPage();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        refreshPage();
    }

    @Override
    public void onBackPressed() {
        if (web != null && web.canGoBack()) {
            web.goBack();
            return;
        }
        // 回桌面（不杀常驻服务）
        Intent home = new Intent(Intent.ACTION_MAIN);
        home.addCategory(Intent.CATEGORY_HOME);
        home.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        startActivity(home);
    }

    @Override
    protected void onDestroy() {
        if (web != null) {
            web.removeJavascriptInterface("AndroidBridge");
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }
}
