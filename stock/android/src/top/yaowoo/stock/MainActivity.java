package top.yaowoo.stock;

import android.Manifest;
import android.animation.ValueAnimator;
import android.app.Activity;
import android.graphics.Typeface;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.animation.LinearInterpolator;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 赚点钱 · 买卖点提醒 —— 全原生像素风界面（不用 WebView，滚动 / 点击都是原生手感）。
 * 数据来自 GET /api/alerts（账本里的策略 + 持仓），到点就由 AlertsService 发通知。
 */
public class MainActivity extends Activity {
    static final int REQ_NOTIFY = 9001;

    private final Handler ui = new Handler(Looper.getMainLooper());
    private final ExecutorService exec = Executors.newSingleThreadExecutor();

    // 状态
    private boolean watching = false;
    private boolean loading = false;
    private boolean canNotify = true;
    private int intervalSec = 60;
    private String serverUrl = "";
    private boolean settingsOpen = false;
    private Object lastPayload = null; // JSONObject(成功) 或 String(错误)
    private ValueAnimator dotAnim;

    // 视图
    private TextView stateChip;
    private View stateDot;
    private LinearLayout tapeRow;
    private TextView tapeText;
    private TextView countChip;
    private LinearLayout cards;
    private TextView loadingBox;
    private LinearLayout emptyBox;
    private LinearLayout errorBox;
    private TextView errorText;
    private TextView sectionHead;
    private TextView settingsToggle;
    private LinearLayout settingsPanel;
    private EditText urlInput;
    private EditText intervalInput;
    private TextView permHint;
    private TextView stamp;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Notifier.ensureChannels(this);
        getWindow().setStatusBarColor(Ui.BG);
        getWindow().setNavigationBarColor(Ui.BG);
        getWindow().getDecorView().setSystemUiVisibility(0); // 深色底 → 状态栏用浅色图标
        setContentView(buildUi());
        syncFromPrefs();
        renderAll();
        if (Build.VERSION.SDK_INT >= 33 && !Notifier.notifyAllowed(this)) requestNotifyPermission();
        reload();
    }

    // ---------------- 生命周期 ----------------

    @Override
    protected void onResume() {
        super.onResume();
        syncFromPrefs();
        // 上次开着盯盘（被系统回收 / 刚覆盖安装）→ 进 App 就补拉服务，保证「盯盘中」是真在盯
        if (watching) {
            try {
                AlertsService.start(this);
            } catch (Throwable ignored) {
                // 后台启动受限就等用户手动点
            }
        }
        renderAll();
        reload();
        ui.removeCallbacks(ticker);
        ui.postDelayed(ticker, 30_000);
    }

    @Override
    protected void onPause() {
        super.onPause();
        ui.removeCallbacks(ticker);
    }

    @Override
    protected void onDestroy() {
        ui.removeCallbacksAndMessages(null);
        if (dotAnim != null) dotAnim.cancel();
        exec.shutdownNow();
        super.onDestroy();
    }

    private final Runnable ticker = new Runnable() {
        @Override
        public void run() {
            reload();
            ui.postDelayed(this, 30_000);
        }
    };

    void requestNotifyPermission() {
        if (Build.VERSION.SDK_INT >= 33) requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIFY);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_NOTIFY) {
            canNotify = Notifier.notifyAllowed(this);
            renderAll();
        }
    }

    private void syncFromPrefs() {
        serverUrl = Prefs.serverUrl(this);
        intervalSec = Prefs.intervalSec(this);
        watching = Prefs.watching(this);
        canNotify = Notifier.notifyAllowed(this);
    }

    // ---------------- 界面搭建（像素风） ----------------

    private View buildUi() {
        ScrollView scroll = new ScrollView(this);
        scroll.setBackground(Ui.pixelGrid(this));
        scroll.setFillViewport(true);
        scroll.setClipToPadding(false);
        scroll.setSmoothScrollingEnabled(true);
        scroll.setPadding(0, 0, 0, Ui.dp(this, 22));

        final LinearLayout page = new LinearLayout(this);
        page.setOrientation(LinearLayout.VERTICAL);
        final int pad = Ui.dp(this, 16);
        page.setPadding(pad, Ui.dp(this, 14), pad, 0);
        scroll.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
            @Override
            public WindowInsets onApplyWindowInsets(View v, WindowInsets insets) {
                int top;
                int bottom;
                if (Build.VERSION.SDK_INT >= 30) {
                    android.graphics.Insets i = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                    top = i.top;
                    bottom = i.bottom;
                } else {
                    top = insets.getSystemWindowInsetTop();
                    bottom = insets.getSystemWindowInsetBottom();
                }
                page.setPadding(pad, top + Ui.dp(MainActivity.this, 14), pad, bottom + Ui.dp(MainActivity.this, 20));
                return insets;
            }
        });
        scroll.addView(page, new ScrollView.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        // ---- masthead ----
        LinearLayout head = row();
        ImageView glyph = new ImageView(this);
        glyph.setImageResource(R.drawable.ic_glyph);
        LinearLayout.LayoutParams glp = new LinearLayout.LayoutParams(Ui.dp(this, 30), Ui.dp(this, 30));
        glp.rightMargin = Ui.dp(this, 10);
        head.addView(glyph, glp);

        LinearLayout titles = col();
        TextView h1 = Ui.tv(this, "赚点钱", 21, Ui.TEXT, true);
        h1.setLetterSpacing(0.02f);
        TextView sub = Ui.tv(this, "买卖点提醒", 11.5f, Ui.TEXT3, false);
        sub.setLetterSpacing(0.04f);
        titles.addView(h1);
        titles.addView(sub, topMargin(3));
        head.addView(titles, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        // 状态胶囊（可点）：方块点 + 文字
        LinearLayout chipWrap = row();
        chipWrap.setBackground(Ui.pressable(this, Ui.PANEL, Ui.PANEL_DOWN, Ui.BORDER, true));
        Ui.setPaddingDp(chipWrap, 10, 9, 12, 9 + 3);
        stateDot = new View(this);
        LinearLayout.LayoutParams dotLp = new LinearLayout.LayoutParams(Ui.dp(this, 7), Ui.dp(this, 7));
        dotLp.rightMargin = Ui.dp(this, 7);
        chipWrap.addView(stateDot, dotLp);
        stateChip = Ui.num(Ui.tv(this, "已停止", 11.5f, Ui.TEXT2, true));
        chipWrap.addView(stateChip);
        final LinearLayout chipClick = chipWrap;
        chipClick.setClickable(true);
        chipClick.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                toggleWatch();
            }
        });
        head.addView(chipWrap);
        page.addView(head);

        // ---- tape（市况一句话）----
        tapeRow = row();
        tapeRow.setBackground(Ui.frame(this, Ui.PANEL, Ui.BORDER, false));
        Ui.setPaddingDp(tapeRow, 11, 8, 11, 8);
        tapeText = Ui.num(Ui.tv(this, "", 11.5f, Ui.TEXT2, false));
        tapeText.setSingleLine(true);
        tapeText.setEllipsize(TextUtils.TruncateAt.END);
        tapeRow.addView(tapeText, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        LinearLayout.LayoutParams tapeLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        tapeLp.topMargin = Ui.dp(this, 14);
        page.addView(tapeRow, tapeLp);

        // ---- section head ----
        LinearLayout secHead = row();
        LinearLayout.LayoutParams shLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        shLp.topMargin = Ui.dp(this, 18);
        shLp.bottomMargin = Ui.dp(this, 10);
        sectionHead = Ui.tv(this, "▌今日操作指引", 13.5f, Ui.TEXT, true);
        sectionHead.setLetterSpacing(0.02f);
        secHead.addView(sectionHead, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        countChip = pill("—", Ui.PANEL, Ui.BORDER, Ui.TEXT2, 11.5f);
        secHead.addView(countChip);
        page.addView(secHead, shLp);

        // ---- cards ----
        cards = col();
        page.addView(cards);

        // 加载中
        loadingBox = Ui.tv(this, "正在读取…", 12.5f, Ui.TEXT2, false);
        loadingBox.setVisibility(View.GONE);
        page.addView(loadingBox);

        // 空状态
        emptyBox = col();
        emptyBox.setBackground(Ui.frame(this, Ui.PANEL, Ui.BORDER, false));
        Ui.setPaddingDp(emptyBox, 14, 14, 14, 14);
        TextView eLead = Ui.tv(this, "现在没有到点的买卖点", 15, Ui.TEXT, true);
        TextView eBody = Ui.tv(this, "价格进了买入区、站上突破触发价，或者持仓跌到止损、涨到目标位，这里就会出现一条能照着做的指引，手机也会弹通知。", 12.5f, Ui.TEXT2, false);
        TextView eHint = Ui.tv(this, "盘中每 " + intervalSec + " 秒查一次；休市时用收盘价，开盘后接着盯。", 11.5f, Ui.TEXT3, false);
        emptyBox.addView(eLead);
        emptyBox.addView(eBody, topMargin(6));
        emptyBox.addView(eHint, topMargin(8));
        emptyBox.setVisibility(View.GONE);
        page.addView(emptyBox, topMargin(0));

        // 错误状态
        errorBox = col();
        errorBox.setBackground(Ui.frame(this, Ui.WARN_WASH, Ui.WARN, false));
        Ui.setPaddingDp(errorBox, 14, 12, 14, 12);
        errorText = Ui.tv(this, "", 12.5f, Ui.WARN, false);
        errorBox.addView(errorText);
        TextView retry = button("重试", Ui.PANEL, Ui.PANEL_DOWN, Ui.BORDER, Ui.TEXT);
        retry.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                reload();
            }
        });
        errorBox.addView(retry, topMargin(10));
        errorBox.setVisibility(View.GONE);
        page.addView(errorBox, topMargin(0));

        // ---- 盯盘设置 ----
        LinearLayout setHead = row();
        LinearLayout.LayoutParams setHeadLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        setHeadLp.topMargin = Ui.dp(this, 20);
        setHeadLp.bottomMargin = Ui.dp(this, 10);
        TextView setTitle = Ui.tv(this, "▌盯盘设置", 13.5f, Ui.TEXT, true);
        setTitle.setLetterSpacing(0.02f);
        setHead.addView(setTitle, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        settingsToggle = Ui.tv(this, "展开", 12.5f, Ui.GOLD, true);
        settingsToggle.setPadding(Ui.dp(this, 8), Ui.dp(this, 4), Ui.dp(this, 2), Ui.dp(this, 4));
        settingsToggle.setClickable(true);
        settingsToggle.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                settingsOpen = !settingsOpen;
                renderSettings();
            }
        });
        setHead.addView(settingsToggle);
        page.addView(setHead, setHeadLp);

        settingsPanel = col();
        settingsPanel.setBackground(Ui.frame(this, Ui.PANEL, Ui.BORDER, false));
        Ui.setPaddingDp(settingsPanel, 13, 12, 13, 13);

        settingsPanel.addView(Ui.tv(this, "服务器地址", 11.5f, Ui.TEXT2, false));
        urlInput = input(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        urlInput.setSingleLine(true);
        settingsPanel.addView(urlInput, topMargin(5));

        settingsPanel.addView(Ui.tv(this, "轮询间隔（秒）", 11.5f, Ui.TEXT2, false), topMargin(12));
        intervalInput = input(InputType.TYPE_CLASS_NUMBER);
        intervalInput.setSingleLine(true);
        settingsPanel.addView(intervalInput, topMargin(5));

        LinearLayout btnRow = row();
        LinearLayout.LayoutParams brLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        brLp.topMargin = Ui.dp(this, 14);
        TextView saveBtn = button("保存设置", Ui.GOLD, 0xFFCFA23E, Ui.GOLD, 0xFF201809);
        saveBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                onSaveSettings();
            }
        });
        btnRow.addView(saveBtn);
        TextView testBtn = button("发一条测试通知", Ui.PANEL, Ui.PANEL_DOWN, Ui.BORDER_HI, Ui.TEXT);
        LinearLayout.LayoutParams tl = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        tl.leftMargin = Ui.dp(this, 9);
        btnRow.addView(testBtn, tl);
        testBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                onTestNotify();
            }
        });
        settingsPanel.addView(btnRow, brLp);

        TextView hint = Ui.tv(this, "价格到了买卖点，手机就会弹通知（同一天同一信号只响一次）。保持后台服务开着即可，不用一直停在页面上。", 11.5f, Ui.TEXT3, false);
        settingsPanel.addView(hint, topMargin(12));

        permHint = Ui.tv(this, "通知权限没开：到系统设置 → 应用 → 赚点钱 → 通知 里允许，不然到点也收不到提醒。", 11.5f, Ui.WARN, false);
        settingsPanel.addView(permHint, topMargin(8));

        page.addView(settingsPanel);

        // ---- footer ----
        LinearLayout.LayoutParams footLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, Ui.dp(this, 2));
        footLp.topMargin = Ui.dp(this, 22);
        View divider = new View(this);
        divider.setBackgroundColor(Ui.BORDER);
        page.addView(divider, footLp);
        page.addView(spacer(8));

        TextView disclaim = Ui.tv(this, "提醒按「赚点钱」的策略规则自动算出（含费用门槛与止损纪律），只是纪律工具，不构成投资建议；决策与盈亏自负。", 11, Ui.TEXT3, false);
        page.addView(disclaim, topMargin(11));
        stamp = Ui.num(Ui.tv(this, "", 11, Ui.TEXT3, false));
        page.addView(stamp, topMargin(7));

        return scroll;
    }

    // ---------------- 小零件 ----------------

    private LinearLayout.LayoutParams topMargin(int dp) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = Ui.dp(this, dp);
        return lp;
    }

    private LinearLayout row() {
        LinearLayout l = new LinearLayout(this);
        l.setOrientation(LinearLayout.HORIZONTAL);
        l.setGravity(Gravity.CENTER_VERTICAL);
        return l;
    }

    private LinearLayout col() {
        LinearLayout l = new LinearLayout(this);
        l.setOrientation(LinearLayout.VERTICAL);
        return l;
    }

    private View spacer(int dp) {
        View v = new View(this);
        v.setLayoutParams(new LinearLayout.LayoutParams(1, Ui.dp(this, dp)));
        return v;
    }

    private TextView pill(String text, int fill, int border, int textColor, float sp) {
        TextView t = Ui.tv(this, text, sp, textColor, true);
        t.setBackground(Ui.frame(this, fill, border, false));
        t.setPadding(Ui.dp(this, 8), Ui.dp(this, 3), Ui.dp(this, 8), Ui.dp(this, 4));
        t.setSingleLine(true);
        return t;
    }

    private TextView button(String text, int fill, int pressFill, int border, int textColor) {
        TextView t = Ui.tv(this, text, 13, textColor, true);
        t.setGravity(Gravity.CENTER);
        t.setBackground(Ui.pressable(this, fill, pressFill, border, true));
        t.setPadding(Ui.dp(this, 14), Ui.dp(this, 10), Ui.dp(this, 14), Ui.dp(this, 13));
        t.setClickable(true);
        t.setFocusable(true);
        return t;
    }

    private EditText input(int inputType) {
        EditText e = new EditText(this);
        e.setInputType(inputType);
        e.setTextColor(Ui.TEXT);
        e.setTextSize(14.5f);
        e.setTypeface(Typeface.MONOSPACE);
        e.setFontFeatureSettings("tnum");
        e.setBackground(Ui.frame(this, Ui.FIELD, Ui.BORDER, false));
        e.setPadding(Ui.dp(this, 10), Ui.dp(this, 9), Ui.dp(this, 10), Ui.dp(this, 10));
        e.setSingleLine(true);
        e.setHintTextColor(Ui.TEXT3);
        return e;
    }

    // ---------------- 交互 ----------------

    private void toggleWatch() {
        if (!watching) {
            if (!Notifier.notifyAllowed(this)) {
                canNotify = false;
                if (Build.VERSION.SDK_INT >= 33) requestNotifyPermission();
                Toast.makeText(this, "先允许通知权限，才能到点提醒", Toast.LENGTH_SHORT).show();
            }
            Prefs.setWatching(this, true);
            try {
                AlertsService.start(this);
            } catch (Throwable t) {
                Prefs.setWatching(this, false);
                Toast.makeText(this, "启动盯盘失败：" + t.getMessage(), Toast.LENGTH_SHORT).show();
            }
            watching = Prefs.watching(this);
        } else {
            AlertsService.stop(this);
            watching = false;
        }
        syncFromPrefs();
        renderAll();
    }

    private void onSaveSettings() {
        String url = urlInput.getText() == null ? "" : urlInput.getText().toString().trim();
        if (!url.startsWith("http://") && !url.startsWith("https://")) {
            Toast.makeText(this, "服务器地址要以 http:// 或 https:// 开头", Toast.LENGTH_SHORT).show();
            return;
        }
        while (url.endsWith("/")) url = url.substring(0, url.length() - 1);
        int sec = 60;
        try {
            sec = Integer.parseInt(intervalInput.getText().toString().trim());
        } catch (Exception ignored) {
        }
        if (sec < 15) sec = 15;
        if (sec > 1800) sec = 1800;
        Prefs.setServerUrl(this, url);
        Prefs.setIntervalSec(this, sec);
        syncFromPrefs();
        renderAll();
        Toast.makeText(this, "已保存", Toast.LENGTH_SHORT).show();
        reload();
    }

    private void onTestNotify() {
        if (!Notifier.notifyAllowed(this)) {
            canNotify = false;
            if (Build.VERSION.SDK_INT >= 33) requestNotifyPermission();
            renderAll();
            Toast.makeText(this, "没有通知权限：到系统设置 → 应用 → 赚点钱 → 通知 里允许", Toast.LENGTH_LONG).show();
            return;
        }
        Notifier.show(this, Notifier.ID_TEST, Notifier.alert(this,
                "赚点钱 · 测试通知",
                "这是测试：真到了买卖点，会写成「买入 100 股（约 579.01 元）· 止损 5.10 · 目标 5.95」这样能照着做的提醒。"));
        Toast.makeText(this, "已发一条测试通知", Toast.LENGTH_SHORT).show();
    }

    // ---------------- 渲染 ----------------

    private void renderAll() {
        // 状态胶囊
        if (watching) {
            stateChip.setText("盯盘中 " + intervalSec + "s");
            stateChip.setTextColor(Ui.GOLD);
            stateDot.setBackgroundColor(Ui.GOLD);
            ((Ui.PixelFrame) ((View) stateChip.getParent()).getBackground()).setFill(Ui.ACCENT_WASH);
            ((Ui.PixelFrame) ((View) stateChip.getParent()).getBackground()).setBorder(Ui.GOLD);
            startDotPulse();
        } else {
            if (dotAnim != null) dotAnim.cancel();
            stateDot.setAlpha(1f);
            stateChip.setText("已停止");
            stateChip.setTextColor(Ui.TEXT2);
            stateDot.setBackgroundColor(Ui.TEXT3);
            ((Ui.PixelFrame) ((View) stateChip.getParent()).getBackground()).setFill(Ui.PANEL);
            ((Ui.PixelFrame) ((View) stateChip.getParent()).getBackground()).setBorder(Ui.BORDER);
        }
        renderSettings();
        renderData();
    }

    private void startDotPulse() {
        if (dotAnim != null) dotAnim.cancel();
        dotAnim = ValueAnimator.ofFloat(1f, 0.25f);
        dotAnim.setDuration(1100);
        dotAnim.setRepeatMode(ValueAnimator.REVERSE);
        dotAnim.setRepeatCount(ValueAnimator.INFINITE);
        dotAnim.setInterpolator(new LinearInterpolator());
        dotAnim.addUpdateListener(new ValueAnimator.AnimatorUpdateListener() {
            @Override
            public void onAnimationUpdate(ValueAnimator a) {
                stateDot.setAlpha((Float) a.getAnimatedValue());
            }
        });
        dotAnim.start();
    }

    private void renderSettings() {
        settingsPanel.setVisibility(settingsOpen ? View.VISIBLE : View.GONE);
        settingsToggle.setText(settingsOpen ? "收起" : "展开");
        if (!urlInput.hasFocus() && !TextUtils.equals(urlInput.getText(), serverUrl)) urlInput.setText(serverUrl);
        String secText = String.valueOf(intervalSec);
        if (!intervalInput.hasFocus() && !TextUtils.equals(intervalInput.getText(), secText)) intervalInput.setText(secText);
        permHint.setVisibility(canNotify ? View.GONE : View.VISIBLE);
    }

    private void renderData() {
        cards.removeAllViews();
        loadingBox.setVisibility(View.GONE);
        emptyBox.setVisibility(View.GONE);
        errorBox.setVisibility(View.GONE);

        if (lastPayload == null) {
            if (loading) loadingBox.setVisibility(View.VISIBLE);
            countChip.setText("—");
            tapeRow.setVisibility(View.GONE);
            stamp.setText("");
            return;
        }
        if (lastPayload instanceof String) {
            countChip.setText("—");
            errorText.setText("连不上服务器：" + lastPayload
                    + "（检查设置里的服务器地址：手机要能访问到电脑上的工作台）");
            errorBox.setVisibility(View.VISIBLE);
            tapeRow.setVisibility(View.GONE);
            stamp.setText("");
            return;
        }

        JSONObject d = (JSONObject) lastPayload;
        JSONArray items = d.optJSONArray("items");
        int n = items == null ? 0 : items.length();
        countChip.setText(n + " 条");

        // tape
        List<String> bits = new ArrayList<>();
        boolean canOrder = d.optBoolean("canOrder", false);
        String session = d.optString("session", "");
        if (!session.isEmpty()) bits.add(canOrder ? session : "休市 · " + session);
        double capital = d.optDouble("capital", 0);
        if (capital > 0) bits.add("本金 " + money(capital) + " 元");
        JSONArray hold = d.optJSONArray("holdings");
        bits.add("持仓 " + (hold == null ? 0 : hold.length()) + " 只");
        tapeText.setText(TextUtils.join(" · ", bits));
        tapeRow.setVisibility(View.VISIBLE);

        // footer stamp
        StringBuilder sb = new StringBuilder();
        long at = d.optLong("at", 0);
        if (at > 0) sb.append("刷新 ").append(clock(at));
        if (d.optBoolean("priceRefreshed", false)) sb.append(" · 现价已用实时行情刷新");
        else if (d.optBoolean("stale", false)) sb.append(" · 快照较旧");
        try {
            String vn = getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
            if (vn != null && !vn.isEmpty()) sb.append(" · v").append(vn);
        } catch (Exception ignored) {
        }
        stamp.setText(sb.toString());

        if (n == 0) {
            emptyBox.setVisibility(View.VISIBLE);
            return;
        }
        for (int i = 0; i < n; i++) {
            JSONObject o = items.optJSONObject(i);
            if (o == null) continue;
            AlertItem it = AlertItem.from(o);
            View card = buildCard(it, i);
            cards.addView(card);
        }
    }

    /** 一张卡片（像素风）：方向标签 → 名称代码 → 大号现价+涨跌 → 墨蓝动作 → 价位标尺 → 四列数值 → 依据 + 时间 */
    private View buildCard(AlertItem it, int index) {
        LinearLayout card = col();
        card.setBackground(Ui.frame(this, Ui.PANEL, Ui.BORDER, true));
        Ui.setPaddingDp(card, 12, 11, 12, 11);
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        clp.bottomMargin = Ui.dp(this, 12);
        clp.rightMargin = Ui.dp(this, 3);
        card.setLayoutParams(clp);

        boolean buy = "buy".equals(it.type);
        String tagText;
        int tagColor, tagFill;
        if (buy) {
            tagText = "买入";
            tagColor = Ui.UP;
            tagFill = Ui.UP_WASH;
        } else if ("sell-stop".equals(it.kind)) {
            tagText = "止损";
            tagColor = Ui.DOWN;
            tagFill = Ui.DOWN_WASH;
        } else if ("sell-target1".equals(it.kind)) {
            tagText = "减半止盈";
            tagColor = Ui.DOWN;
            tagFill = Ui.DOWN_WASH;
        } else {
            tagText = "清仓";
            tagColor = Ui.DOWN;
            tagFill = Ui.DOWN_WASH;
        }

        // head
        LinearLayout head = row();
        TextView tag = pill(tagText, tagFill, 0, tagColor, 11);
        head.addView(tag);
        TextView name = Ui.tv(this, it.name.isEmpty() ? it.code : it.name, 15.5f, Ui.TEXT, true);
        LinearLayout.LayoutParams nlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        nlp.leftMargin = Ui.dp(this, 9);
        head.addView(name, nlp);
        TextView code = Ui.num(Ui.tv(this, it.code, 12, Ui.TEXT3, false));
        LinearLayout.LayoutParams cl = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        cl.leftMargin = Ui.dp(this, 8);
        head.addView(code, cl);
        card.addView(head);

        // quote（大号现价 = 像素点阵数字）
        LinearLayout quote = row();
        LinearLayout.LayoutParams qlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        qlp.topMargin = Ui.dp(this, 8);
        PixelDigitsView price = new PixelDigitsView(this);
        price.setContent(fmt2(it.price), Ui.TEXT, Ui.dp(this, 4.6f));
        quote.addView(price);
        if (it.changePct != null) {
            double chg = it.changePct;
            String s = (chg > 0 ? "+" : "") + String.format(Locale.US, "%.2f", chg) + "%";
            int col = chg > 0 ? Ui.UP : chg < 0 ? Ui.DOWN : Ui.TEXT2;
            PixelDigitsView c = new PixelDigitsView(this);
            c.setContent(s, col, Ui.dp(this, 2.7f));
            LinearLayout.LayoutParams clp2 = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            clp2.leftMargin = Ui.dp(this, 9);
            c.setPadding(0, Ui.dp(this, 9), 0, 0);
            quote.addView(c, clp2);
        }
        card.addView(quote, qlp);

        // action
        TextView action = Ui.tv(this, actionText(it), 14.5f, Ui.GOLD, true);
        card.addView(action, topMargin(4));

        // 价位标尺（签名细节）
        PriceLadderView ladder = new PriceLadderView(this);
        ladder.setItem(it);
        LinearLayout.LayoutParams llp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, Ui.dp(this, 46));
        llp.topMargin = Ui.dp(this, 3);
        card.addView(ladder, llp);

        // divider
        View div = new View(this);
        div.setBackgroundColor(Ui.BORDER);
        LinearLayout.LayoutParams dlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, Ui.dp(this, 1));
        dlp.topMargin = Ui.dp(this, 2);
        dlp.bottomMargin = Ui.dp(this, 9);
        card.addView(div, dlp);

        // facts（四列）
        LinearLayout facts = row();
        if (buy) {
            facts.addView(fact("止损", it.stopLoss != null ? fmt2(it.stopLoss) : "—", Ui.DOWN), weight1());
            facts.addView(fact("目标 1", it.target1 != null ? fmt2(it.target1) : "—", Ui.UP), weight1());
            facts.addView(fact("目标 2", it.targets.length > 1 ? fmt2(it.targets[1]) : "—", Ui.UP), weight1());
            facts.addView(fact("最多亏", it.riskAmount != null ? money(it.riskAmount) + " 元" : "—", Ui.TEXT), weight1());
        } else {
            facts.addView(fact("成本", it.avgCost != null ? fmt3(it.avgCost) : "—", Ui.TEXT), weight1());
            facts.addView(fact("止损", it.stopLoss != null ? fmt2(it.stopLoss) : "—", Ui.DOWN), weight1());
            facts.addView(fact("目标 1", it.targets.length > 0 ? fmt2(it.targets[0]) : "—", Ui.UP), weight1());
            int pnlColor = it.pnl != null && it.pnl < 0 ? Ui.DOWN : it.pnl != null && it.pnl > 0 ? Ui.UP : Ui.TEXT;
            facts.addView(fact("预计盈亏", it.pnl != null ? (it.pnl >= 0 ? "+" : "") + money(it.pnl) + " 元" : "—", pnlColor), weight1());
        }
        card.addView(facts);

        // foot
        LinearLayout foot = row();
        LinearLayout.LayoutParams flp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        flp.topMargin = Ui.dp(this, 9);
        TextView why = Ui.tv(this, it.why.isEmpty() ? it.title : it.why, 11, Ui.TEXT3, false);
        why.setSingleLine(true);
        why.setEllipsize(TextUtils.TruncateAt.END);
        foot.addView(why, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        TextView when = Ui.num(Ui.tv(this, hhmm(it.at), 11, Ui.TEXT3, false));
        LinearLayout.LayoutParams wlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        wlp.leftMargin = Ui.dp(this, 10);
        foot.addView(when, wlp);
        card.addView(foot, flp);

        return card;
    }

    private LinearLayout.LayoutParams weight1() {
        return new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
    }

    private View fact(String k, String v, int valueColor) {
        LinearLayout col = col();
        col.addView(Ui.tv(this, k, 10.5f, Ui.TEXT3, false));
        TextView val = Ui.num(Ui.tv(this, v, 13.5f, valueColor, true));
        val.setSingleLine(true);
        col.addView(val);
        return col;
    }

    private String actionText(AlertItem it) {
        if ("buy".equals(it.type)) {
            double cost = it.estCost != null ? it.estCost : it.price * Math.max(1, it.qty);
            return "买入 " + it.qty + " 股（" + yuan(cost) + "）";
        }
        String verb = it.all ? "清仓" : "卖出";
        double got = it.proceeds != null ? it.proceeds : it.price * Math.max(1, it.shares);
        return verb + " " + it.shares + " 股（" + yuan(got) + "）";
    }

    private static String fmt2(double v) {
        return String.format(Locale.US, "%.2f", v);
    }

    private static String fmt3(double v) {
        String s = String.format(Locale.US, "%.3f", v);
        while (s.endsWith("0")) s = s.substring(0, s.length() - 1);
        if (s.endsWith(".")) s = s.substring(0, s.length() - 1);
        return s;
    }

    private static String money(double v) {
        if (Math.abs(v) >= 10000) return String.format(Locale.US, "%.2f", Math.round(v / 100.0) / 100.0) + " 万";
        if (v == Math.rint(v)) return String.valueOf((long) v);
        return String.format(Locale.US, "%.2f", v);
    }

    private static String yuan(double v) {
        return Math.abs(v) >= 10000 ? "约 " + money(v) + "元" : "约 " + String.format(Locale.US, "%.2f", v) + " 元";
    }

    private static String hhmm(long ms) {
        java.util.Calendar c = java.util.Calendar.getInstance();
        c.setTimeInMillis(ms);
        return String.format(Locale.US, "%02d:%02d", c.get(java.util.Calendar.HOUR_OF_DAY), c.get(java.util.Calendar.MINUTE));
    }

    private static String clock(long ms) {
        java.util.Calendar c = java.util.Calendar.getInstance();
        c.setTimeInMillis(ms);
        return String.format(Locale.US, "%02d:%02d:%02d", c.get(java.util.Calendar.HOUR_OF_DAY), c.get(java.util.Calendar.MINUTE), c.get(java.util.Calendar.SECOND));
    }

    // ---------------- 拉数据 ----------------

    private void reload() {
        if (loading) return;
        loading = true;
        if (lastPayload == null) renderData();
        final String url = serverUrl;
        exec.execute(new Runnable() {
            @Override
            public void run() {
                Object result;
                try {
                    String body = Api.fetchAlerts(url);
                    JSONObject json = new JSONObject(body);
                    result = json.optBoolean("ok", true) ? json : json.optString("error", "获取失败");
                } catch (Throwable t) {
                    result = t.getMessage() == null ? t.toString() : t.getMessage();
                }
                final Object res = result;
                ui.post(new Runnable() {
                    @Override
                    public void run() {
                        loading = false;
                        lastPayload = res;
                        if (isFinishing() || isDestroyed()) return;
                        renderData();
                    }
                });
            }
        });
    }
}
