package com.leopisces.workstation.mobile;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.OpenableColumns;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.inputmethod.InputMethodManager;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 工作台 · 全原生 Android 界面（不使用 WebView）：
 * 原生登录 / 需求调度（派发/入队列/筛选手/卡片/验收证据/确认验收/继续对话）/ 会话列表 + 自绘 Canvas 终端 / 设置。
 * 直接连电脑端 Workstation 的 HTTP + WebSocket（访问密码换令牌）协议。
 */
public class MainActivity extends Activity {
    private static final String PREFS = "workstation_pair";
    private static final String KEY_BASE = "base_url";
    private static final String KEY_TOKEN = "token";
    private static final int REQ_FILE = 2001;
    public static final String APP_VERSION = "2.0.1";

    private final AppState state = new AppState();
    private final WsClient ws = new WsClient();
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newFixedThreadPool(3);
    private int reqSeq = 0;
    private boolean loggedIn = false;
    private int reconnectAttempts = 0;
    private boolean destroyed = false;

    private FrameLayout root;
    private LinearLayout mainLayout;
    private TextView headerStatus;
    private FrameLayout content;
    private TextView tabTasks, tabSessions, tabSettings;
    private String currentTab = "tasks";

    private LoginView loginView;
    private TasksView tasksView;
    private SessionsView sessionsView;
    private SettingsView settingsView;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        SharedPreferences sp = getSharedPreferences(PREFS, MODE_PRIVATE);
        state.baseUrl = sp.getString(KEY_BASE, "");
        state.token = sp.getString(KEY_TOKEN, "");

        root = new FrameLayout(this);
        root.setBackgroundColor(Ui.BG);
        setContentView(root);

        buildMainLayout();

        loginView = new LoginView(this, new LoginView.Host() {
            @Override
            public void onLoginSubmit(String baseRaw, String password) {
                doLogin(baseRaw, password);
            }

            @Override
            public String savedBase() {
                return state.baseUrl;
            }
        });
        root.addView(loginView.root, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        if (!state.baseUrl.isEmpty() && !state.token.isEmpty()) {
            hideLogin();
            connectWs();
        } else {
            showLogin("");
        }
    }

    private void buildMainLayout() {
        mainLayout = Ui.column(this);
        mainLayout.setBackgroundColor(Ui.BG);

        // 顶部栏
        LinearLayout header = Ui.row(this);
        header.setBackgroundColor(0xFF15161A);
        header.setPadding(Ui.dp(this, 13), Ui.dp(this, 8), Ui.dp(this, 12), Ui.dp(this, 8));
        TextView logo = Ui.bold(this, "W", 12, Color.WHITE);
        logo.setGravity(Gravity.CENTER);
        logo.setBackground(Ui.rounded(Ui.ACCENT, 0, 5, this));
        header.addView(logo, new LinearLayout.LayoutParams(Ui.dp(this, 20), Ui.dp(this, 20)));
        TextView title = Ui.bold(this, " 工作台", 13.5f, Ui.TEXT);
        header.addView(title);
        headerStatus = Ui.text(this, "● 连接中…", 11, Ui.MUTED);
        headerStatus.setPadding(Ui.dp(this, 10), 0, 0, 0);
        headerStatus.setOnClickListener(v -> {
            if (!state.connected && loggedIn) {
                reconnectAttempts = 0;
                connectWs();
            }
        });
        header.addView(headerStatus, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        TextView refresh = Ui.text(this, "↻", 17, Ui.MUTED);
        refresh.setPadding(Ui.dp(this, 10), 0, Ui.dp(this, 4), 0);
        refresh.setOnClickListener(v -> {
            if (loggedIn && state.connected) {
                sendInitialRequests();
                toast("已刷新");
            } else if (loggedIn) {
                reconnectAttempts = 0;
                connectWs();
            }
        });
        header.addView(refresh);
        mainLayout.addView(header, Ui.lpMatchWrap());
        mainLayout.addView(Ui.divider(this, Ui.LINE));

        // 内容区
        content = new FrameLayout(this);
        mainLayout.addView(content, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));

        tasksView = new TasksView(this, new TasksView.Host() {
            @Override
            public AppState state() {
                return state;
            }

            @Override
            public void send(JSONObject msg) {
                MainActivity.this.send(msg);
            }

            @Override
            public void toast(String msg) {
                MainActivity.this.toast(msg);
            }

            @Override
            public void openSession(String sessionId) {
                switchTab("sessions");
                sessionsView.openSession(sessionId);
            }

            @Override
            public void pickAttachment() {
                pickAttachment();
            }

            @Override
            public void pasteClipboardImage() {
                pasteClipboardImage();
            }

            @Override
            public String evidenceUrl(String taskId, String file) {
                return state.baseUrl + "/api/task-evidence?token=" + Api.enc(state.token)
                        + "&id=" + Api.enc(taskId) + "&file=" + Api.enc(file);
            }

            @Override
            public void setTaskAutoRun(boolean enabled) {
                saveTaskSettings(null, enabled, null);
            }
        });
        content.addView(tasksView.root, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        sessionsView = new SessionsView(this, new SessionsView.Host() {
            @Override
            public AppState state() {
                return state;
            }

            @Override
            public void send(JSONObject msg) {
                MainActivity.this.send(msg);
            }

            @Override
            public void toast(String msg) {
                MainActivity.this.toast(msg);
            }

            @Override
            public void onOpenSessionRequested(String sessionId) {
                MainActivity.this.switchTab("sessions");
                sessionsView.openSession(sessionId);
            }
        });
        content.addView(sessionsView.root, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        settingsView = new SettingsView(this, new SettingsView.Host() {
            @Override
            public AppState state() {
                return state;
            }

            @Override
            public void onSwitchServer() {
                ws.close();
                state.connected = false;
                loggedIn = false;
                state.token = "";
                showLogin("");
            }

            @Override
            public void onReconnect() {
                if (!loggedIn) return;
                reconnectAttempts = 0;
                connectWs();
            }

            @Override
            public void onSaveTaskSettings(Integer maxConcurrent, Boolean autoRun, Integer intervalMinutes) {
                saveTaskSettings(maxConcurrent, autoRun, intervalMinutes);
            }

            @Override
            public void onRequestRemoteStatus() {
                JSONObject m = new JSONObject();
                try {
                    m.put("type", "remote_status_get");
                } catch (Exception ignored) {}
                send(m);
            }

            @Override
            public void toast(String msg) {
                MainActivity.this.toast(msg);
            }
        });
        content.addView(settingsView.root, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        // 底部 Tab
        mainLayout.addView(Ui.divider(this, Ui.LINE));
        LinearLayout nav = Ui.row(this);
        nav.setBackgroundColor(0xFF15161A);
        nav.setPadding(Ui.dp(this, 6), Ui.dp(this, 4), Ui.dp(this, 6), Ui.dp(this, 6));
        tabTasks = makeTab(nav, "需求");
        tabSessions = makeTab(nav, "会话");
        tabSettings = makeTab(nav, "设置");
        tabTasks.setOnClickListener(v -> switchTab("tasks"));
        tabSessions.setOnClickListener(v -> switchTab("sessions"));
        tabSettings.setOnClickListener(v -> switchTab("settings"));
        mainLayout.addView(nav, Ui.lpMatchWrap());

        root.addView(mainLayout, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        switchTab("tasks");
    }

    private TextView makeTab(LinearLayout nav, String label) {
        TextView tv = new TextView(this);
        tv.setText(label);
        tv.setTextSize(12f);
        tv.setGravity(Gravity.CENTER);
        tv.setPadding(0, Ui.dp(this, 10), 0, Ui.dp(this, 10));
        nav.addView(tv, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        return tv;
    }

    private void switchTab(String tab) {
        currentTab = tab;
        tasksView.root.setVisibility("tasks".equals(tab) ? View.VISIBLE : View.GONE);
        sessionsView.root.setVisibility("sessions".equals(tab) ? View.VISIBLE : View.GONE);
        settingsView.root.setVisibility("settings".equals(tab) ? View.VISIBLE : View.GONE);
        styleTab(tabTasks, "tasks".equals(tab));
        styleTab(tabSessions, "sessions".equals(tab));
        styleTab(tabSettings, "settings".equals(tab));
        if ("settings".equals(tab)) settingsView.refresh();
        if ("sessions".equals(tab)) sessionsView.onStateChanged();
        if ("tasks".equals(tab)) tasksView.onStateChanged();
    }

    private void styleTab(TextView tv, boolean active) {
        tv.setTextColor(active ? Ui.ACCENT : Ui.MUTED);
        tv.setTypeface(active ? Typeface.DEFAULT_BOLD : Typeface.DEFAULT);
        tv.setBackground(active ? Ui.rounded(Ui.ACCENT_SOFT, 0, 8, this) : null);
    }

    private void showLogin(String error) {
        loggedIn = false;
        mainLayout.setVisibility(View.GONE);
        loginView.root.setVisibility(View.VISIBLE);
        loginView.root.bringToFront();
        loginView.show(state.baseUrl, error);
    }

    private void hideLogin() {
        loggedIn = true;
        loginView.root.setVisibility(View.GONE);
        mainLayout.setVisibility(View.VISIBLE);
    }

    private void doLogin(String base, String password) {
        io.execute(() -> {
            JSONObject r = Api.login(base, password);
            ui.post(() -> {
                if (isFinishing() || destroyed) return;
                if (r.optBoolean("ok", false)) {
                    String token = r.optString("token", "");
                    if (token.isEmpty()) {
                        loginView.showError("服务器没有返回访问令牌");
                        return;
                    }
                    state.baseUrl = base;
                    state.token = token;
                    SharedPreferences sp = getSharedPreferences(PREFS, MODE_PRIVATE);
                    sp.edit().putString(KEY_BASE, base).putString(KEY_TOKEN, token).apply();
                    state.resetData();
                    hideLogin();
                    reconnectAttempts = 0;
                    connectWs();
                } else {
                    loginView.showError(r.optString("error", "登录失败"));
                }
            });
        });
    }

    private void connectWs() {
        if (state.baseUrl.isEmpty() || state.token.isEmpty()) return;
        state.connected = false;
        updateHeader();
        ws.connect(state.baseUrl, state.token, new WsClient.Listener() {
            @Override
            public void onOpen() {
                ui.post(() -> {
                    if (destroyed) return;
                    state.connected = true;
                    state.connError = "";
                    reconnectAttempts = 0;
                    updateHeader();
                    sendInitialRequests();
                    if (sessionsView != null) sessionsView.onWsReconnected();
                    if (tasksView != null) tasksView.onStateChanged();
                    if (settingsView != null) settingsView.refresh();
                });
            }

            @Override
            public void onMessage(String text) {
                final JSONObject msg;
                try {
                    msg = new JSONObject(text);
                } catch (Exception e) {
                    return;
                }
                ui.post(() -> {
                    if (!destroyed) handleMessage(msg);
                });
            }

            @Override
            public void onClosed(boolean authFailed, String reason) {
                ui.post(() -> {
                    if (destroyed) return;
                    state.connected = false;
                    if (sessionsView != null) sessionsView.onWsDisconnected();
                    if (authFailed) {
                        state.connError = "令牌已失效";
                        updateHeader();
                        showLogin("访问令牌已失效，请重新输入访问密码");
                        return;
                    }
                    state.connError = reason == null ? "" : reason;
                    updateHeader();
                    reconnectAttempts++;
                    ui.postDelayed(() -> {
                        if (!destroyed && loggedIn) connectWs();
                    }, Math.min(5000, 600L * reconnectAttempts));
                });
            }
        });
    }

    private void sendInitialRequests() {
        send(json("type", "list", "offset", 0, "limit", 30));
        send(json("type", "projects_list"));
        send(json("type", "tasks_list", "offset", 0, "limit", 20));
        send(json("type", "remote_status_get"));
    }

    void send(JSONObject msg) {
        if (msg == null || !ws.isConnected()) {
            toast("服务未连接");
            return;
        }
        ws.send(msg.toString());
    }

    private boolean send(JSONObject msg, boolean silent) {
        if (msg == null || !ws.isConnected()) return false;
        return ws.send(msg.toString());
    }

    private JSONObject json(Object... kv) {
        JSONObject o = new JSONObject();
        try {
            for (int i = 0; i + 1 < kv.length; i += 2) o.put(String.valueOf(kv[i]), kv[i + 1]);
        } catch (Exception ignored) {}
        return o;
    }

    private void saveTaskSettings(Integer maxConcurrent, Boolean autoRun, Integer intervalMinutes) {
        JSONObject m = new JSONObject();
        try {
            m.put("type", "task_settings_set");
            if (maxConcurrent != null) m.put("maxConcurrent", maxConcurrent);
            if (autoRun != null) m.put("autoRun", autoRun);
            if (intervalMinutes != null) m.put("autoRunIntervalMs", intervalMinutes * 60000L);
        } catch (Exception ignored) {}
        send(m);
    }

    private void updateHeader() {
        if (headerStatus == null) return;
        headerStatus.setText(state.connected ? "● 已连接" : (state.connError.isEmpty() ? "● 连接中…" : "● 未连接"));
        headerStatus.setTextColor(state.connected ? Ui.RUN : Ui.WARN);
    }

    private void toast(String msg) {
        if (msg == null || msg.isEmpty()) return;
        Toast.makeText(this, msg, Toast.LENGTH_SHORT).show();
    }

    private void handleMessage(JSONObject msg) {
        String type = msg.optString("type", "");
        try {
            switch (type) {
                case "list": {
                    JSONArray arr = msg.optJSONArray("sessions");
                    int offset = msg.optInt("offset", 0);
                    if (offset == 0) {
                        List<JSONObject> kept = new ArrayList<>();
                        String openId = sessionsView.detailSessionId();
                        if (openId != null) {
                            JSONObject cur = state.sessionById(openId);
                            if (cur != null) kept.add(cur);
                        }
                        state.sessions.clear();
                        if (arr != null) {
                            for (int i = 0; i < arr.length(); i++) {
                                JSONObject s = arr.optJSONObject(i);
                                if (s != null) state.upsertSession(s);
                            }
                        }
                        for (JSONObject k : kept) {
                            if (state.sessionById(k.optString("id")) == null) state.sessions.add(k);
                        }
                        state.sessionCursor = arr == null ? 0 : arr.length();
                    } else {
                        if (arr != null) {
                            for (int i = 0; i < arr.length(); i++) {
                                JSONObject s = arr.optJSONObject(i);
                                if (s != null) state.upsertSession(s);
                            }
                            state.sessionCursor = Math.max(state.sessionCursor, offset + arr.length());
                        }
                    }
                    state.sessionTotal = msg.optInt("total", state.sessions.size());
                    state.sessionFetching = false;
                    sessionsView.onStateChanged();
                    break;
                }
                case "created":
                case "session": {
                    JSONObject s = msg.optJSONObject("session");
                    if (s != null) {
                        boolean isNew = state.sessionById(s.optString("id")) == null;
                        state.upsertSession(s);
                        if (isNew && "created".equals(type)) {
                            state.sessionTotal++;
                            state.sessionCursor++;
                        }
                    }
                    sessionsView.onStateChanged();
                    break;
                }
                case "deleted": {
                    String id = msg.optString("id", "");
                    for (int i = state.sessions.size() - 1; i >= 0; i--) {
                        if (id.equals(state.sessions.get(i).optString("id"))) state.sessions.remove(i);
                    }
                    state.sessionTotal = Math.max(0, state.sessionTotal - 1);
                    state.sessionCursor = Math.min(state.sessionCursor, state.sessionTotal);
                    sessionsView.onStateChanged();
                    break;
                }
                case "tasks": {
                    JSONArray arr = msg.optJSONArray("tasks");
                    int offset = msg.optInt("offset", 0);
                    if (offset == 0) {
                        state.tasks.clear();
                        if (arr != null) {
                            for (int i = 0; i < arr.length(); i++) {
                                JSONObject t = arr.optJSONObject(i);
                                if (t != null) state.tasks.add(t);
                            }
                        }
                        state.taskCursor = arr == null ? 0 : arr.length();
                        if (!state.taskBaselineLoaded) {
                            if (arr != null) {
                                for (int i = 0; i < arr.length(); i++) {
                                    JSONObject t = arr.optJSONObject(i);
                                    if (t != null) state.prevTaskStatus.put(t.optString("id"), t.optString("status"));
                                }
                            }
                            state.taskBaselineLoaded = true;
                        } else if (arr != null) {
                            for (int i = 0; i < arr.length(); i++) {
                                JSONObject t = arr.optJSONObject(i);
                                if (t != null) state.prevTaskStatus.put(t.optString("id"), t.optString("status"));
                            }
                        }
                    } else if (arr != null) {
                        for (int i = 0; i < arr.length(); i++) {
                            JSONObject t = arr.optJSONObject(i);
                            if (t != null) {
                                state.upsertTask(t);
                                state.prevTaskStatus.put(t.optString("id"), t.optString("status"));
                            }
                        }
                        state.taskCursor = Math.max(state.taskCursor, offset + arr.length());
                    }
                    applyTaskMeta(msg);
                    state.taskFetching = false;
                    tasksView.onStateChanged();
                    settingsView.refresh();
                    sessionsView.onStateChanged();
                    break;
                }
                case "tasks_meta": {
                    applyTaskMeta(msg);
                    tasksView.onStateChanged();
                    settingsView.refresh();
                    break;
                }
                case "task": {
                    JSONObject t = msg.optJSONObject("task");
                    if (t != null && !t.optString("id").isEmpty()) {
                        String id = t.optString("id");
                        String newStatus = t.optString("status");
                        String prev = state.prevTaskStatus.get(id);
                        if (state.taskBaselineLoaded && prev != null && !prev.equals(newStatus)) {
                            notifyStatusChange(t, newStatus);
                        } else if (state.taskBaselineLoaded && prev == null && isNotifyStatus(newStatus)) {
                            notifyStatusChange(t, newStatus);
                        }
                        state.prevTaskStatus.put(id, newStatus);
                        state.upsertTask(t);
                    }
                    JSONObject counts = msg.optJSONObject("counts");
                    if (counts != null) {
                        state.taskCounts = counts;
                        state.taskTotal = counts.optInt("all", state.taskTotal);
                    }
                    tasksView.onStateChanged();
                    sessionsView.onStateChanged();
                    settingsView.refresh();
                    break;
                }
                case "task_removed": {
                    String id = msg.optString("id", "");
                    for (int i = state.tasks.size() - 1; i >= 0; i--) {
                        if (id.equals(state.tasks.get(i).optString("id"))) state.tasks.remove(i);
                    }
                    JSONObject counts = msg.optJSONObject("counts");
                    if (counts != null) {
                        state.taskCounts = counts;
                        state.taskTotal = counts.optInt("all", state.taskTotal);
                    }
                    state.taskCursor = Math.min(state.taskCursor, state.taskTotal);
                    tasksView.onStateChanged();
                    break;
                }
                case "task_submitted": {
                    JSONArray arr = msg.optJSONArray("tasks");
                    if (arr != null) {
                        for (int i = 0; i < arr.length(); i++) {
                            JSONObject t = arr.optJSONObject(i);
                            if (t != null) state.upsertTask(t);
                        }
                    }
                    tasksView.onStateChanged();
                    break;
                }
                case "task_forked": {
                    JSONObject t = msg.optJSONObject("task");
                    JSONObject s = msg.optJSONObject("session");
                    if (t != null) state.upsertTask(t);
                    if (s != null) {
                        state.upsertSession(s);
                        state.sessionTotal++;
                        state.sessionCursor++;
                    }
                    if (msg.has("reqId") && msg.optBoolean("ok", false) && s != null) {
                        switchTab("sessions");
                        sessionsView.openSession(s.optString("id"));
                    } else if (msg.has("reqId") && !msg.optBoolean("ok", false)) {
                        toast(msg.optString("error", "继续对话失败"));
                    }
                    tasksView.onStateChanged();
                    sessionsView.onStateChanged();
                    break;
                }
                case "projects": {
                    JSONArray ps = msg.optJSONArray("projects");
                    if (ps != null) state.projects = ps;
                    state.workspaceRoot = msg.optString("workspaceRoot", state.workspaceRoot);
                    tasksView.onStateChanged();
                    break;
                }
                case "remote_status": {
                    JSONObject r = msg.optJSONObject("remote");
                    if (r != null) state.remote = r;
                    settingsView.refresh();
                    break;
                }
                case "output":
                case "reset":
                case "notice":
                case "exit":
                case "session_size": {
                    sessionsView.onTerminalMessage(msg);
                    break;
                }
                case "error": {
                    String m = msg.optString("message", "");
                    if (!m.isEmpty()) toast(m);
                    break;
                }
                default:
                    break;
            }
        } catch (Exception e) {
            // 忽略个别坏消息，别让界面崩
        }
    }

    private void applyTaskMeta(JSONObject msg) {
        JSONObject counts = msg.optJSONObject("counts");
        if (counts != null) {
            state.taskCounts = counts;
            state.taskTotal = counts.optInt("all", state.taskTotal);
            if (state.taskCursor > state.taskTotal) state.taskCursor = state.taskTotal;
        } else if (msg.has("total")) {
            state.taskTotal = msg.optInt("total", state.taskTotal);
        }
        if (msg.has("maxConcurrent")) {
            int m = msg.optInt("maxConcurrent", state.taskMax);
            if (m > 0) state.taskMax = m;
        }
        JSONObject auto = msg.optJSONObject("autoRun");
        if (auto != null) {
            state.autoRun = auto.optBoolean("enabled", false);
            long ms = auto.optLong("intervalMs", state.autoRunIntervalMs);
            if (ms > 0) state.autoRunIntervalMs = ms;
            state.autoRunNextAt = auto.optString("nextScanAt", "");
            state.autoRunLastAt = auto.optString("lastScanAt", "");
        }
    }

    private boolean isNotifyStatus(String st) {
        return "review".equals(st) || "needs_human".equals(st) || "failed".equals(st);
    }

    private void notifyStatusChange(JSONObject t, String st) {
        String line = t.optString("summary", "");
        if (line.isEmpty()) line = t.optString("reason", "");
        line = line.trim().split("\n")[0];
        if (line.isEmpty()) line = t.optString("text", "");
        if (line.length() > 80) line = line.substring(0, 80) + "…";
        String title;
        switch (st == null ? "" : st) {
            case "review": title = "需求待验收："; break;
            case "needs_human": title = "需要人工接入："; break;
            case "failed": title = "需求启动失败："; break;
            case "interrupted": title = "需求已中断："; break;
            case "done": title = "需求已完成："; break;
            default: title = "";
        }
        if (!title.isEmpty()) {
            Toast.makeText(this, title + line, Toast.LENGTH_LONG).show();
        }
    }

    private void pickAttachment() {
        Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        try {
            startActivityForResult(Intent.createChooser(intent, "选择图片 / 文件"), REQ_FILE);
        } catch (Exception e) {
            toast("无法打开文件选择器");
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode != REQ_FILE) {
            super.onActivityResult(requestCode, resultCode, data);
            return;
        }
        if (resultCode != RESULT_OK || data == null) return;
        final List<Uri> uris = new ArrayList<>();
        if (data.getClipData() != null && data.getClipData().getItemCount() > 0) {
            for (int i = 0; i < data.getClipData().getItemCount(); i++) uris.add(data.getClipData().getItemAt(i).getUri());
        } else if (data.getData() != null) {
            uris.add(data.getData());
        }
        if (uris.isEmpty()) return;
        final String base = state.baseUrl;
        final String token = state.token;
        io.execute(() -> {
            List<String> paths = new ArrayList<>();
            String err = "";
            for (Uri uri : uris) {
                try {
                    String name = queryName(uri);
                    String mime = getContentResolver().getType(uri);
                    byte[] bytes = readUri(uri);
                    if (bytes == null) {
                        err = "读取文件失败";
                        continue;
                    }
                    JSONObject r = Api.upload(base, token, name, mime, bytes);
                    if (r.optBoolean("ok", false) && !r.optString("path", "").isEmpty()) {
                        paths.add(r.optString("path"));
                    } else {
                        err = r.optString("error", "上传失败");
                    }
                } catch (Exception e) {
                    err = "上传失败：" + e.getMessage();
                }
            }
            final String ferr = err;
            ui.post(() -> {
                if (!paths.isEmpty()) {
                    for (String p : paths) tasksView.insertIntoDraft(p);
                    toast("已上传 " + paths.size() + " 个附件，路径已插入需求");
                }
                if (!ferr.isEmpty()) toast(ferr);
            });
        });
    }

    /** 读取手机剪贴板里的图片（相册/截图里「复制图片」得到的 content URI）→ 上传电脑 → 路径插入需求。 */
    private void pasteClipboardImage() {
        try {
            final android.content.ClipboardManager cm =
                    (android.content.ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
            if (cm == null || !cm.hasPrimaryClip()) {
                toast("剪贴板为空：请先在相册/截图里复制图片");
                return;
            }
            android.content.ClipData clip = cm.getPrimaryClip();
            if (clip == null || clip.getItemCount() == 0) {
                toast("剪贴板为空：请先在相册/截图里复制图片");
                return;
            }
            Uri uri = null;
            for (int i = 0; i < clip.getItemCount() && uri == null; i++) {
                android.content.ClipData.Item it = clip.getItemAt(i);
                Uri u = it.getUri();
                if (u == null && it.getIntent() != null) u = it.getIntent().getData();
                if (u != null) {
                    String mime = getContentResolver().getType(u);
                    if (mime == null || mime.startsWith("image/")) uri = u;
                }
            }
            if (uri == null) {
                android.content.ClipDescription desc = clip.getDescription();
                boolean hasImage = false;
                if (desc != null) {
                    for (int i = 0; i < desc.getMimeTypeCount(); i++) {
                        if (desc.getMimeType(i).startsWith("image/")) hasImage = true;
                    }
                }
                if (hasImage) uri = clip.getItemAt(0).getUri();
            }
            if (uri == null) {
                toast("剪贴板里没有图片：请先在相册/截图里点「复制图片」，或直接点「附件」选图");
                return;
            }
            final Uri furi = uri;
            final String name0 = queryName(furi);
            final String mime0 = getContentResolver().getType(furi);
            final String base = state.baseUrl;
            final String token = state.token;
            toast("正在上传剪贴板图片…");
            io.execute(() -> {
                try {
                    byte[] bytes = readUri(furi);
                    if (bytes == null) {
                        ui.post(() -> toast("读取剪贴板图片失败，请改用「附件」"));
                        return;
                    }
                    String nm = name0 == null || name0.isEmpty() ? "clipboard.png" : name0;
                    JSONObject r = Api.upload(base, token, nm, mime0, bytes);
                    ui.post(() -> {
                        if (r.optBoolean("ok", false) && !r.optString("path", "").isEmpty()) {
                            tasksView.insertIntoDraft(r.optString("path"));
                            toast("已上传剪贴板图片，路径已插入需求");
                        } else {
                            toast(r.optString("error", "上传失败"));
                        }
                    });
                } catch (Exception e) {
                    ui.post(() -> toast("读取剪贴板图片失败：" + e.getMessage()));
                }
            });
        } catch (Exception e) {
            toast("读取剪贴板失败：" + e.getMessage());
        }
    }

    private String queryName(Uri uri) {
        String name = "";
        try (Cursor c = getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (c != null && c.moveToFirst()) name = c.getString(0);
        } catch (Exception ignored) {}
        if (name == null || name.isEmpty()) name = uri.getLastPathSegment();
        if (name == null || name.isEmpty()) name = "upload.bin";
        return name;
    }

    private byte[] readUri(Uri uri) {
        try (InputStream is = getContentResolver().openInputStream(uri)) {
            if (is == null) return null;
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = is.read(buf)) > 0) {
                bos.write(buf, 0, n);
                if (bos.size() > 25 * 1024 * 1024) return null;
            }
            return bos.toByteArray();
        } catch (Exception e) {
            return null;
        }
    }

    @Override
    protected void onStart() {
        super.onStart();
        if (sessionsView != null) sessionsView.onAppForeground();
    }

    @Override
    protected void onStop() {
        super.onStop();
        if (sessionsView != null) sessionsView.onAppBackground();
    }

    @SuppressWarnings("deprecation")
    @Override
    public void onBackPressed() {
        if (!loggedIn) {
            super.onBackPressed();
            return;
        }
        if (sessionsView.handleBack()) return;
        if (sessionsView.isDetailOpen()) return;
        if (!"tasks".equals(currentTab)) {
            switchTab("tasks");
            return;
        }
        new AlertDialog.Builder(this)
                .setTitle("工作台")
                .setMessage("要退出吗？")
                .setPositiveButton("退出", (d, w) -> finish())
                .setNegativeButton("取消", null)
                .show();
    }

    @Override
    protected void onDestroy() {
        destroyed = true;
        try {
            ws.close();
        } catch (Exception ignored) {}
        try {
            io.shutdownNow();
        } catch (Exception ignored) {}
        ui.removeCallbacksAndMessages(null);
        super.onDestroy();
    }
}
