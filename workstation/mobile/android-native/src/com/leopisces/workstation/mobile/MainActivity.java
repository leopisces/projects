package com.leopisces.workstation.mobile;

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
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import android.content.res.ColorStateList;

import androidx.appcompat.app.AppCompatActivity;

import com.google.android.material.bottomnavigation.BottomNavigationView;
import com.google.android.material.dialog.MaterialAlertDialogBuilder;
import com.google.android.material.snackbar.Snackbar;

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
public class MainActivity extends AppCompatActivity {
    private static final String PREFS = "workstation_pair";
    private static final String KEY_BASE = "base_url";
    private static final String KEY_TOKEN = "token";
    private static final int REQ_FILE = 2001;
    private static final int REQ_IMAGE = 2002;
    public static final String APP_VERSION = "2.2.0";

    private final AppState state = new AppState();
    private final WsClient ws = new WsClient();
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newFixedThreadPool(3);
    private int reqSeq = 0;
    private boolean loggedIn = false;
    private int reconnectAttempts = 0;
    private boolean destroyed = false;
    private boolean imageUploadToSession = false;

    private FrameLayout root;
    private LinearLayout mainLayout;
    private TextView headerStatus;
    private FrameLayout content;
    private BottomNavigationView bottomNav;
    private Snackbar currentSnack;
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

        // 顶部栏：品牌标 + 标题 + 信号状态胶囊 + 刷新
        LinearLayout header = Ui.row(this);
        header.setBackgroundColor(Ui.HEADER);
        header.setPadding(Ui.dp(this, 14), Ui.dp(this, 10), Ui.dp(this, 10), Ui.dp(this, 10));
        TextView logo = Ui.bold(this, "W", 14, Color.WHITE);
        logo.setTypeface(Typeface.DEFAULT_BOLD);
        logo.setGravity(Gravity.CENTER);
        logo.setBackground(Ui.brandTile(this, 8));
        header.addView(logo, new LinearLayout.LayoutParams(Ui.dp(this, 28), Ui.dp(this, 28)));
        TextView title = Ui.bold(this, "工作台", 15, Ui.TEXT);
        LinearLayout.LayoutParams titleLp = Ui.lpWrapWrap();
        titleLp.leftMargin = Ui.dp(this, 10);
        header.addView(title, titleLp);
        header.addView(new View(this), new LinearLayout.LayoutParams(0, 1, 1));
        headerStatus = Ui.medium(this, "连接中…", 10.5f, Ui.MUTED);
        headerStatus.setGravity(Gravity.CENTER);
        headerStatus.setPadding(Ui.dp(this, 9), Ui.dp(this, 4), Ui.dp(this, 9), Ui.dp(this, 4));
        headerStatus.setOnClickListener(v -> {
            if (!state.connected && loggedIn) {
                reconnectAttempts = 0;
                connectWs();
            }
        });
        header.addView(headerStatus);
        Button refresh = Ui.circleButton(this, "↻", Ui.MUTED);
        refresh.setTextSize(15f);
        LinearLayout.LayoutParams refreshLp = Ui.lpWrapWrap();
        refreshLp.leftMargin = Ui.dp(this, 8);
        refresh.setOnClickListener(v -> {
            if (loggedIn && state.connected) {
                sendInitialRequests();
                toast("已刷新");
            } else if (loggedIn) {
                reconnectAttempts = 0;
                connectWs();
            }
        });
        header.addView(refresh, refreshLp);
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
                // 必须显式写 MainActivity.this，否则会递归调用匿名类自己的 pickAttachment() 导致 StackOverflowError
                MainActivity.this.pickAttachment();
            }

            @Override
            public void pickImages() {
                MainActivity.this.pickImages();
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

            @Override
            public void pickImages() {
                MainActivity.this.pickSessionImages();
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

        // 底部导航：Material 3 BottomNavigationView（图标/文字选中色 + 胶囊指示器）
        mainLayout.addView(Ui.divider(this, Ui.LINE));
        bottomNav = new BottomNavigationView(this);
        bottomNav.inflateMenu(R.menu.nav_menu);
        bottomNav.setBackgroundColor(Ui.HEADER);
        ColorStateList navTint = new ColorStateList(
                new int[][]{new int[]{android.R.attr.state_checked}, new int[]{}},
                new int[]{Ui.ACCENT_TEXT, Ui.MUTED});
        bottomNav.setItemIconTintList(navTint);
        bottomNav.setItemTextColor(navTint);
        bottomNav.setLabelVisibilityMode(BottomNavigationView.LABEL_VISIBILITY_UNLABELED);
        bottomNav.setItemActiveIndicatorColor(ColorStateList.valueOf(Ui.ACCENT_SOFT));
        bottomNav.setItemActiveIndicatorWidth(Ui.dp(this, 56));
        bottomNav.setItemActiveIndicatorHeight(Ui.dp(this, 30));
        bottomNav.setItemIconSize(Ui.dp(this, 24));
        bottomNav.setOnItemSelectedListener(item -> {
            int id = item.getItemId();
            String tab = id == R.id.nav_tasks ? "tasks" : (id == R.id.nav_sessions ? "sessions" : "settings");
            if (!tab.equals(currentTab)) switchTab(tab);
            return true;
        });
        mainLayout.addView(bottomNav, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, Ui.dp(this, 60)));

        root.addView(mainLayout, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        switchTab("tasks");
    }

    private void switchTab(String tab) {
        currentTab = tab;
        tasksView.root.setVisibility("tasks".equals(tab) ? View.VISIBLE : View.GONE);
        sessionsView.root.setVisibility("sessions".equals(tab) ? View.VISIBLE : View.GONE);
        settingsView.root.setVisibility("settings".equals(tab) ? View.VISIBLE : View.GONE);
        int itemId = "tasks".equals(tab) ? R.id.nav_tasks : ("sessions".equals(tab) ? R.id.nav_sessions : R.id.nav_settings);
        if (bottomNav != null && bottomNav.getSelectedItemId() != itemId) bottomNav.setSelectedItemId(itemId);
        if ("settings".equals(tab)) settingsView.refresh();
        if ("sessions".equals(tab)) sessionsView.onStateChanged();
        if ("tasks".equals(tab)) tasksView.onStateChanged();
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
        if (state.connected) {
            headerStatus.setText("已连接");
            headerStatus.setTextColor(Ui.RUN);
            headerStatus.setBackground(Ui.pill(Ui.alpha(Ui.RUN, 0x1F), Ui.alpha(Ui.RUN, 0x55), this));
        } else {
            String label = state.connError.isEmpty() ? "连接中…" : "未连接";
            headerStatus.setText(label);
            headerStatus.setTextColor(Ui.WARN);
            headerStatus.setBackground(Ui.pill(Ui.alpha(Ui.WARN, 0x1F), Ui.alpha(Ui.WARN, 0x55), this));
        }
    }

    private void toast(String msg) {
        if (msg == null || msg.isEmpty()) return;
        try {
            if (mainLayout != null && mainLayout.getVisibility() == View.VISIBLE && bottomNav != null && !isFinishing()) {
                if (currentSnack != null) currentSnack.dismiss();
                currentSnack = Snackbar.make(mainLayout, msg, Snackbar.LENGTH_SHORT);
                currentSnack.setAnchorView(bottomNav);
                currentSnack.setBackgroundTint(0xFF232B38);
                currentSnack.setTextColor(Ui.TEXT);
                currentSnack.show();
                return;
            }
        } catch (Exception ignored) {}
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
                case "created": {
                    JSONObject s = msg.optJSONObject("session");
                    if (s != null) {
                        boolean isNew = state.upsertSessionNewest(s);
                        if (!isNew) state.upsertSession(s);
                        if (isNew) {
                            state.sessionTotal++;
                            state.sessionCursor++;
                        }
                    }
                    sessionsView.onStateChanged();
                    break;
                }
                case "session": {
                    JSONObject s = msg.optJSONObject("session");
                    if (s != null) state.upsertSession(s);
                    sessionsView.onStateChanged();
                    break;
                }
                case "session_forked": {
                    JSONObject s = msg.optJSONObject("session");
                    if (s != null) {
                        boolean isNew = state.upsertSessionNewest(s);
                        if (!isNew) state.upsertSession(s);
                        if (isNew) {
                            state.sessionTotal++;
                            state.sessionCursor++;
                        }
                    }
                    sessionsView.onSessionForked(msg);
                    sessionsView.onStateChanged();
                    break;
                }
                case "deleted": {
                    String id = msg.optString("id", "");
                    boolean removed = false;
                    for (int i = state.sessions.size() - 1; i >= 0; i--) {
                        if (id.equals(state.sessions.get(i).optString("id"))) {
                            state.sessions.remove(i);
                            removed = true;
                        }
                    }
                    if (removed) {
                        state.sessionTotal = Math.max(0, state.sessionTotal - 1);
                        state.sessionCursor = Math.min(state.sessionCursor, state.sessionTotal);
                    }
                    sessionsView.onSessionDeleted(id);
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
                        boolean isNew = state.upsertSessionNewest(s);
                        if (!isNew) state.upsertSession(s);
                        if (isNew) {
                            state.sessionTotal++;
                            state.sessionCursor++;
                        }
                    }
                    tasksView.onTaskForked(msg);
                    if (msg.has("reqId") && msg.optBoolean("ok", false) && s != null) {
                        switchTab("sessions");
                        sessionsView.openSession(s.optString("id"));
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
            startActivityForResult(Intent.createChooser(intent, "选择文件"), REQ_FILE);
        } catch (Exception e) {
            toast("无法打开文件选择器");
        }
    }

    /** 任务页「相册」：选中的照片上传后把路径插进需求输入框。 */
    private void pickImages() {
        imageUploadToSession = false;
        launchImagePicker();
    }

    /** 会话页「相册」：选中的照片上传后把路径插进当前终端输入行。 */
    private void pickSessionImages() {
        imageUploadToSession = true;
        launchImagePicker();
    }

    private void launchImagePicker() {
        Intent intent;
        if (android.os.Build.VERSION.SDK_INT >= 33) {
            intent = new Intent("android.provider.action.PICK_IMAGES");
            intent.setType("image/*");
            intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            intent.putExtra("android.provider.extra.PICK_IMAGES_MAX", 10);
        } else {
            intent = new Intent(Intent.ACTION_GET_CONTENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType("image/*");
            intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        }
        try {
            if (android.os.Build.VERSION.SDK_INT >= 33) {
                startActivityForResult(intent, REQ_IMAGE);
            } else {
                startActivityForResult(Intent.createChooser(intent, "选择照片"), REQ_IMAGE);
            }
        } catch (Exception e) {
            toast("无法打开相册");
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode != REQ_FILE && requestCode != REQ_IMAGE) {
            super.onActivityResult(requestCode, resultCode, data);
            return;
        }
        final boolean imageMode = requestCode == REQ_IMAGE;
        final boolean toSession = imageMode && imageUploadToSession;
        imageUploadToSession = false;
        if (resultCode != RESULT_OK || data == null) return;
        final List<Uri> uris = new ArrayList<>();
        if (data.getClipData() != null && data.getClipData().getItemCount() > 0) {
            for (int i = 0; i < data.getClipData().getItemCount(); i++) uris.add(data.getClipData().getItemAt(i).getUri());
        } else if (data.getData() != null) {
            uris.add(data.getData());
        }
        if (uris.isEmpty()) return;
        if (imageMode) toast("正在上传 " + uris.size() + " 张照片…");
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
                    if (toSession) {
                        boolean inserted = false;
                        for (String p : paths) inserted |= sessionsView.insertPathIntoTerminal(p);
                        if (inserted) {
                            toast("已上传 " + paths.size() + " 张照片，路径已插入终端输入行（输入说明后回车发送）");
                        } else {
                            for (String p : paths) tasksView.insertIntoDraft(p);
                            toast("会话已关闭，已上传 " + paths.size() + " 张照片到需求输入框");
                        }
                    } else {
                        for (String p : paths) tasksView.insertIntoDraft(p);
                        toast(imageMode
                                ? "已上传 " + paths.size() + " 张图片，路径已插入需求"
                                : "已上传 " + paths.size() + " 个附件，路径已插入需求");
                    }
                }
                if (!ferr.isEmpty()) toast(ferr);
            });
        });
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
        new MaterialAlertDialogBuilder(this)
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
