package com.leopisces.workstation.mobile;

import android.content.Context;
import android.graphics.Typeface;
import android.os.Handler;
import android.os.Looper;
import android.text.TextUtils;
import android.view.Gravity;
import android.text.InputType;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.HorizontalScrollView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONObject;

/** 会话页：原生列表 + 原始终端详情（NativeTerminalView，不走 WebView）。 */
final class SessionsView {
    interface Host {
        AppState state();
        void send(JSONObject msg);
        void toast(String msg);
        void onOpenSessionRequested(String sessionId);
    }

    private static final String[] KEY_LABELS = {"Esc", "Tab", "^C", "↑", "↓", "←", "→", "滚上", "滚下", "回车", "删除"};
    private static final String[] KEY_SEQS = {
        "\u001b", "\t", "\u0003", "\u001b[A", "\u001b[B", "\u001b[D", "\u001b[C", "\u001b[20~", "\u001b[21~", "\r", "\u007f"
    };

    private final Context ctx;
    private final Host host;
    final FrameLayout root;
    private final ScrollView listScroll;
    private final LinearLayout listBox;
    private final LinearLayout detailView;
    private final TextView detailTitle;
    private final TextView detailSub;
    private final NativeTerminalView terminal;
    private final EditText sessionInput;
    private final LinearLayout banner;
    private final TextView bannerText;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private Runnable resizeDebounce = null;

    private String detailId = null;
    private boolean attached = false;
    private boolean frozen = false;
    private boolean awaitingReset = false;
    private boolean renderedOnce = false;

    SessionsView(Context ctx, Host host) {
        this.ctx = ctx;
        this.host = host;
        root = new FrameLayout(ctx);
        root.setBackgroundColor(Ui.BG);

        // -------- 列表模式 --------
        listScroll = new ScrollView(ctx);
        listScroll.setBackgroundColor(Ui.BG);
        listScroll.setFillViewport(true);
        listBox = Ui.column(ctx);
        listBox.setPadding(Ui.dp(ctx, 10), Ui.dp(ctx, 8), Ui.dp(ctx, 10), Ui.dp(ctx, 24));
        listScroll.addView(listBox, new ScrollView.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        root.addView(listScroll, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        // -------- 详情模式 --------
        detailView = Ui.column(ctx);
        detailView.setBackgroundColor(Ui.BG);
        detailView.setVisibility(View.GONE);
        LinearLayout header = Ui.row(ctx);
        header.setBackgroundColor(Ui.PANEL);
        header.setPadding(Ui.dp(ctx, 6), Ui.dp(ctx, 5), Ui.dp(ctx, 10), Ui.dp(ctx, 5));
        Button back = Ui.smallButton(ctx, "← 返回", Ui.TEXT);
        back.setOnClickListener(v -> handleBack());
        header.addView(back);
        LinearLayout titleCol = Ui.column(ctx);
        titleCol.setPadding(Ui.dp(ctx, 10), 0, 0, 0);
        detailTitle = Ui.bold(ctx, "", 11.5f, Ui.TEXT);
        detailTitle.setSingleLine(true);
        detailTitle.setEllipsize(TextUtils.TruncateAt.END);
        detailSub = Ui.text(ctx, "", 10f, Ui.MUTED);
        detailSub.setSingleLine(true);
        detailSub.setEllipsize(TextUtils.TruncateAt.END);
        titleCol.addView(detailTitle);
        titleCol.addView(detailSub);
        header.addView(titleCol, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        detailView.addView(header, Ui.lpMatchWrap());

        FrameLayout termWrap = new FrameLayout(ctx);
        terminal = new NativeTerminalView(ctx);
        termWrap.addView(terminal, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        banner = Ui.column(ctx);
        banner.setBackground(Ui.rounded(0xF21B1C20, Ui.LINE_STRONG, 10, ctx));
        banner.setPadding(Ui.dp(ctx, 10), Ui.dp(ctx, 7), Ui.dp(ctx, 10), Ui.dp(ctx, 7));
        bannerText = Ui.text(ctx, "", 10.5f, Ui.TEXT);
        banner.addView(bannerText);
        Button takeBtn = Ui.primaryButton(ctx, "用手机接管");
        takeBtn.setTextSize(12);
        takeBtn.setOnClickListener(v -> claimOwnership());
        LinearLayout.LayoutParams tblp = Ui.lpWrapWrap();
        tblp.topMargin = Ui.dp(ctx, 7);
        banner.addView(takeBtn, tblp);
        banner.setVisibility(View.GONE);
        FrameLayout.LayoutParams bannerLp = new FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        bannerLp.gravity = Gravity.TOP | Gravity.CENTER_HORIZONTAL;
        bannerLp.topMargin = Ui.dp(ctx, 10);
        bannerLp.leftMargin = Ui.dp(ctx, 8);
        bannerLp.rightMargin = Ui.dp(ctx, 8);
        termWrap.addView(banner, bannerLp);
        detailView.addView(termWrap, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));

        // 底部对话输入框（原生 EditText，比终端内 8sp 输入行好按；回车/发送把文字发给 pty）
        LinearLayout inputRow = Ui.row(ctx);
        inputRow.setBackgroundColor(0xFF17181C);
        inputRow.setPadding(Ui.dp(ctx, 8), Ui.dp(ctx, 6), Ui.dp(ctx, 8), Ui.dp(ctx, 4));
        sessionInput = Ui.input(ctx, "输入消息发给会话…", 13.5f, false);
        sessionInput.setSingleLine(true);
        sessionInput.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        sessionInput.setImeOptions(EditorInfo.IME_ACTION_SEND);
        sessionInput.setOnEditorActionListener((v, actionId, event) -> {
            if (actionId == EditorInfo.IME_ACTION_SEND || actionId == EditorInfo.IME_ACTION_DONE
                    || (event != null && event.getKeyCode() == KeyEvent.KEYCODE_ENTER && event.getAction() == KeyEvent.ACTION_DOWN)) {
                sendSessionInput();
                return true;
            }
            return false;
        });
        inputRow.addView(sessionInput, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        Button sendBtn = Ui.primaryButton(ctx, "发送");
        sendBtn.setTextSize(12.5f);
        LinearLayout.LayoutParams sndLp = Ui.lpWrapWrap();
        sndLp.leftMargin = Ui.dp(ctx, 6);
        inputRow.addView(sendBtn, sndLp);
        sendBtn.setOnClickListener(v -> sendSessionInput());
        detailView.addView(inputRow, Ui.lpMatchWrap());

        // 辅助按键条
        HorizontalScrollView keyScroll = new HorizontalScrollView(ctx);
        keyScroll.setHorizontalScrollBarEnabled(false);
        keyScroll.setBackgroundColor(0xFF17181C);
        LinearLayout keyRow = Ui.row(ctx);
        keyRow.setPadding(Ui.dp(ctx, 6), Ui.dp(ctx, 6), Ui.dp(ctx, 6), Ui.dp(ctx, 6));
        for (int i = 0; i < KEY_LABELS.length; i++) {
            final String seq = KEY_SEQS[i];
            Button kb = Ui.button(ctx, KEY_LABELS[i], Ui.RAISED, Ui.TEXT, 10.5f);
            kb.setPadding(Ui.dp(ctx, 8), Ui.dp(ctx, 4), Ui.dp(ctx, 8), Ui.dp(ctx, 4));
            kb.setMinHeight(Ui.dp(ctx, 27));
            kb.setMinimumHeight(Ui.dp(ctx, 27));
            kb.setMinimumWidth(Ui.dp(ctx, 40));
            kb.setOnClickListener(v -> sendKey(seq));
            LinearLayout.LayoutParams klp = Ui.lpWrapWrap();
            klp.rightMargin = Ui.dp(ctx, 5);
            keyRow.addView(kb, klp);
        }
        keyScroll.addView(keyRow, new HorizontalScrollView.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        detailView.addView(keyScroll, Ui.lpMatchWrap());

        root.addView(detailView, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        terminal.setListener(new NativeTerminalView.Listener() {
            @Override
            public void onInput(String data) {
                if (detailId == null || data == null || data.isEmpty()) return;
                if (frozen) claimOwnership();
                JSONObject msg = new JSONObject();
                try {
                    msg.put("type", "input");
                    msg.put("id", detailId);
                    msg.put("data", data);
                } catch (Exception ignored) {}
                host.send(msg);
            }

            @Override
            public void onResize(int cols, int rows) {
                if (detailId == null || !attached) return;
                if (frozen || awaitingReset) return;
                if (resizeDebounce != null) ui.removeCallbacks(resizeDebounce);
                resizeDebounce = () -> {
                    resizeDebounce = null;
                    if (detailId == null || frozen || awaitingReset) return;
                    JSONObject msg = new JSONObject();
                    try {
                        msg.put("type", "resize");
                        msg.put("id", detailId);
                        msg.put("cols", terminal.getCols());
                        msg.put("rows", terminal.getRows());
                    } catch (Exception ignored) {}
                    host.send(msg);
                };
                ui.postDelayed(resizeDebounce, 220);
            }
        });
    }

    private void sendKey(String seq) {
        sendPtyInput(seq);
    }

    private void sendPtyInput(String data) {
        if (detailId == null || data == null || data.isEmpty()) return;
        if (frozen) claimOwnership();
        JSONObject msg = new JSONObject();
        try {
            msg.put("type", "input");
            msg.put("id", detailId);
            msg.put("data", data);
        } catch (Exception ignored) {}
        host.send(msg);
    }

    private void sendSessionInput() {
        if (sessionInput == null || detailId == null) return;
        String text = sessionInput.getText().toString();
        if (text.isEmpty()) return;
        sendPtyInput(text + "\r");
        sessionInput.setText("");
    }

    private String statusLabel(String st) {
        switch (st == null ? "" : st) {
            case "queued": return "排队中";
            case "waiting": return "等待执行";
            case "running": return "进行中";
            case "committing": return "提交中";
            case "review": return "待验收";
            case "done": return "已完成";
            case "needs_human": return "需人工";
            case "interrupted": return "已中断";
            case "failed": return "失败";
            default: return st == null ? "" : st;
        }
    }

    private int statusColor(String st) {
        switch (st == null ? "" : st) {
            case "review": return Ui.REVIEW_HI;
            case "needs_human":
            case "waiting":
            case "interrupted": return Ui.WARN;
            case "failed": return Ui.DANGER;
            case "done": return Ui.RUN;
            case "running":
            case "committing": return 0xFF7FB2FF;
            default: return Ui.MUTED;
        }
    }

    void onStateChanged() {
        if (detailId == null) {
            renderList();
        } else {
            updateDetailHeader();
        }
    }

    private void updateDetailHeader() {
        AppState s = host.state();
        JSONObject session = s.sessionById(detailId);
        if (session == null) {
            detailTitle.setText("会话已删除");
            detailSub.setText("");
            return;
        }
        JSONObject task = s.taskBySession(detailId);
        String name = task != null ? task.optString("text", "") : session.optString("name", "");
        detailTitle.setText(name.isEmpty() ? "新会话" : name);
        String sub = (task != null ? statusLabel(task.optString("status")) + " · " : "") + session.optString("cwd", "");
        detailSub.setText(sub);
    }

    private void renderList() {
        renderedOnce = true;
        listBox.removeAllViews();
        AppState s = host.state();
        if (s.sessions.isEmpty()) {
            TextView empty = Ui.text(ctx, "还没有会话\n点左侧「需求」派发一条需求，或在电脑端新建会话", 13, Ui.MUTED);
            empty.setGravity(Gravity.CENTER);
            empty.setPadding(0, Ui.dp(ctx, 60), 0, Ui.dp(ctx, 20));
            listBox.addView(empty);
            return;
        }
        for (JSONObject session : s.sessions) {
            final String id = session.optString("id", "");
            if (id.isEmpty()) continue;
            JSONObject task = s.taskBySession(id);
            LinearLayout row = Ui.row(ctx);
            row.setBackground(Ui.rounded(Ui.PANEL, 0, 9, ctx));
            row.setPadding(Ui.dp(ctx, 10), Ui.dp(ctx, 8), Ui.dp(ctx, 9), Ui.dp(ctx, 8));
            LinearLayout.LayoutParams rlp = Ui.lpMatchWrap();
            rlp.bottomMargin = Ui.dp(ctx, 5);
            row.setLayoutParams(rlp);

            View dot = new View(ctx);
            boolean alive = session.optBoolean("alive", false);
            dot.setBackground(Ui.pill(alive ? Ui.RUN : 0xFF4B4E57, 0, ctx));
            LinearLayout.LayoutParams dlp = new LinearLayout.LayoutParams(Ui.dp(ctx, 8), Ui.dp(ctx, 8));
            dlp.rightMargin = Ui.dp(ctx, 9);
            row.addView(dot, dlp);

            LinearLayout meta = Ui.column(ctx);
            String name = task != null ? task.optString("text", "") : session.optString("name", "");
            TextView nameView = Ui.text(ctx, name.isEmpty() ? "新会话" : name, 11.5f, Ui.TEXT);
            nameView.setMaxLines(2);
            nameView.setEllipsize(TextUtils.TruncateAt.END);
            meta.addView(nameView);
            String st = task != null ? task.optString("status") : "";
            TextView subView = Ui.text(ctx,
                    (st.isEmpty() ? "" : statusLabel(st) + " · ") + Ui.shortDir(session.optString("cwd", "")),
                    10f, st.isEmpty() ? Ui.MUTED : statusColor(st));
            subView.setPadding(0, Ui.dp(ctx, 2), 0, 0);
            meta.addView(subView);
            row.addView(meta, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
            row.setOnClickListener(v -> openSession(id));
            listBox.addView(row);
        }
        if (s.sessionCursor < s.sessionTotal) {
            int more = Math.max(0, s.sessionTotal - s.sessionCursor);
            Button moreBtn = Ui.ghostButton(ctx, s.sessionFetching ? "加载中…" : "加载更早的会话（还有 " + more + " 条）");
            moreBtn.setEnabled(!s.sessionFetching && s.connected);
            moreBtn.setOnClickListener(v -> {
                if (host.state().sessionFetching || !host.state().connected) return;
                host.state().sessionFetching = true;
                JSONObject msg = new JSONObject();
                try {
                    msg.put("type", "list");
                    msg.put("offset", host.state().sessionCursor);
                    msg.put("limit", 30);
                } catch (Exception ignored) {}
                host.send(msg);
                moreBtn.setText("加载中…");
            });
            LinearLayout.LayoutParams mlp = Ui.lpMatchWrap();
            mlp.topMargin = Ui.dp(ctx, 8);
            listBox.addView(moreBtn, mlp);
        }
    }

    /** 打开某个会话的终端详情（外部比如需求卡片「打开会话」也走这里）。 */
    void openSession(String sessionId) {
        AppState s = host.state();
        JSONObject session = s.sessionById(sessionId);
        if (session == null) {
            host.toast("会话已删除");
            return;
        }
        detailId = sessionId;
        attached = false;
        frozen = false;
        awaitingReset = false;
        if (resizeDebounce != null) {
            ui.removeCallbacks(resizeDebounce);
            resizeDebounce = null;
        }
        terminal.reset();
        if (sessionInput != null) sessionInput.setText("");
        terminal.setRemoteScroll("pi".equals(session.optString("launch", "")));
        banner.setVisibility(View.GONE);
        updateDetailHeader();
        listScroll.setVisibility(View.GONE);
        detailView.setVisibility(View.VISIBLE);
        ui.postDelayed(() -> {
            if (detailId == null || frozen) return;
            sendAttach();
        }, 80);
    }

    private void sendAttach() {
        if (detailId == null) return;
        JSONObject msg = new JSONObject();
        try {
            msg.put("type", "attach");
            msg.put("id", detailId);
            msg.put("cols", terminal.getCols());
            msg.put("rows", terminal.getRows());
        } catch (Exception ignored) {}
        attached = true;
        host.send(msg);
    }

    boolean handleBack() {
        if (detailId != null && detailView.getVisibility() == View.VISIBLE) {
            hideKeyboard();
            JSONObject msg = new JSONObject();
            try {
                msg.put("type", "detach");
                msg.put("id", detailId);
            } catch (Exception ignored) {}
            host.send(msg);
            detailId = null;
            attached = false;
            frozen = false;
            awaitingReset = false;
            terminal.reset();
            banner.setVisibility(View.GONE);
            detailView.setVisibility(View.GONE);
            listScroll.setVisibility(View.VISIBLE);
            renderList();
            return true;
        }
        return false;
    }

    boolean isDetailOpen() {
        return detailId != null && detailView.getVisibility() == View.VISIBLE;
    }

    String detailSessionId() {
        return detailId;
    }

    void hideKeyboard() {
        try {
            InputMethodManager imm = (InputMethodManager) ctx.getSystemService(Context.INPUT_METHOD_SERVICE);
            if (imm != null) imm.hideSoftInputFromWindow(root.getWindowToken(), 0);
            terminal.clearFocus();
        } catch (Exception ignored) {}
    }

    /** WS 重连后：如果还开着详情，重新 attach（服务端会回放缓冲）。 */
    void onWsReconnected() {
        if (detailId == null) return;
        attached = false;
        frozen = false;
        awaitingReset = false;
        banner.setVisibility(View.GONE);
        terminal.reset();
        sendAttach();
    }

    void onWsDisconnected() {
        attached = false;
    }

    /** App 切后台 / 锁屏：从服务端订阅摘掉，把会话尺寸交还给还在看的端（PC 收到 session_size 自动恢复实时）。 */
    void onAppBackground() {
        if (detailId == null || !attached) return;
        hideKeyboard();
        JSONObject msg = new JSONObject();
        try {
            msg.put("type", "detach");
            msg.put("id", detailId);
        } catch (Exception ignored) {}
        host.send(msg);
        attached = false;
    }

    /** App 回前台：重新 attach 并回放缓冲（如果详情页开着）。 */
    void onAppForeground() {
        if (detailId == null) return;
        frozen = false;
        awaitingReset = false;
        banner.setVisibility(View.GONE);
        terminal.reset();
        attached = false;
        sendAttach();
    }

    void claimOwnership() {
        if (detailId == null) return;
        frozen = false;
        awaitingReset = true;
        banner.setVisibility(View.GONE);
        attached = false;
        sendAttach();
    }

    private void resync() {
        awaitingReset = true;
        attached = false;
        sendAttach();
    }

    /** 处理终端相关 WS 消息（由 MainActivity 分发）。 */
    void onTerminalMessage(JSONObject msg) {
        if (detailId == null) return;
        String type = msg.optString("type");
        String id = msg.optString("id", "");
        if (type.equals("session_size")) {
            int c = msg.optInt("cols", 0);
            int r = msg.optInt("rows", 0);
            if (c < 20 || r < 5) return;
            if (c == terminal.getCols() && r == terminal.getRows()) {
                if (frozen) {
                    frozen = false;
                    banner.setVisibility(View.GONE);
                    resync();
                }
                return;
            }
            if (resizeDebounce != null && !frozen) return; // 本地刚改布局，马上会发 resize 抢回
            frozen = true;
            bannerText.setText("其它端正在使用此会话（" + c + " 列），手机端画面已暂停");
            banner.setVisibility(View.VISIBLE);
            return;
        }
        if (!detailId.equals(id)) return;
        switch (type) {
            case "output": {
                boolean reset = msg.optBoolean("reset", false);
                if (reset) {
                    awaitingReset = false;
                    terminal.reset();
                }
                if (frozen || awaitingReset) return;
                String data = msg.optString("data", "");
                if (!data.isEmpty()) terminal.append(data);
                break;
            }
            case "reset":
                if (!frozen && !awaitingReset) terminal.reset();
                break;
            case "notice": {
                if (!frozen && !awaitingReset) {
                    String m = msg.optString("message", "");
                    if (!m.isEmpty()) terminal.append("\r\n[workstation] " + m + "\r\n");
                }
                break;
            }
            case "exit": {
                if (!frozen && !awaitingReset) {
                    boolean closed = msg.optBoolean("closed", false);
                    terminal.append(closed
                            ? "\r\n[workstation] 会话已关闭（返回再点一次可重新打开）\r\n"
                            : "\r\n[workstation] 进程已退出（code " + msg.optInt("exitCode", 0) + "）\r\n");
                }
                break;
            }
            default:
                break;
        }
    }
}
