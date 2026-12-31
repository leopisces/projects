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

import androidx.appcompat.app.AlertDialog;

import com.google.android.material.card.MaterialCardView;
import com.google.android.material.dialog.MaterialAlertDialogBuilder;

import org.json.JSONObject;

/** 会话页：原生列表 + 原始终端详情（NativeTerminalView，不走 WebView）。 */
final class SessionsView {
    interface Host {
        AppState state();
        void send(JSONObject msg);
        void toast(String msg);
        void onOpenSessionRequested(String sessionId);
        void pickImages();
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
    private final LinearLayout banner;
    private final TextView bannerText;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private Runnable resizeDebounce = null;
    private AlertDialog busyDlg = null;
    private Runnable busyTimeout = null;
    private int reqSeq = 0;
    private int pendingForkReqId = 0;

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
        header.setBackgroundColor(Ui.HEADER);
        header.setPadding(Ui.dp(ctx, 8), Ui.dp(ctx, 7), Ui.dp(ctx, 10), Ui.dp(ctx, 7));
        Button back = Ui.smallButton(ctx, "← 返回", Ui.BODY);
        back.setOnClickListener(v -> handleBack());
        header.addView(back);
        LinearLayout titleCol = Ui.column(ctx);
        titleCol.setPadding(Ui.dp(ctx, 10), 0, 0, 0);
        detailTitle = Ui.bold(ctx, "", 12.5f, Ui.TEXT);
        detailTitle.setSingleLine(true);
        detailTitle.setEllipsize(TextUtils.TruncateAt.END);
        detailSub = Ui.text(ctx, "", 10f, Ui.MUTED);
        detailSub.setSingleLine(true);
        detailSub.setEllipsize(TextUtils.TruncateAt.END);
        titleCol.addView(detailTitle);
        titleCol.addView(detailSub);
        header.addView(titleCol, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        detailView.addView(header, Ui.lpMatchWrap());
        detailView.addView(Ui.divider(ctx, Ui.LINE));

        FrameLayout termWrap = new FrameLayout(ctx);
        terminal = new NativeTerminalView(ctx);
        termWrap.addView(terminal, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        banner = Ui.column(ctx);
        banner.setBackground(Ui.rounded(0xF2181C24, Ui.LINE_STRONG, 12, ctx));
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

        // 辅助按键条
        HorizontalScrollView keyScroll = new HorizontalScrollView(ctx);
        keyScroll.setHorizontalScrollBarEnabled(false);
        keyScroll.setBackgroundColor(0xFF12151B);
        LinearLayout keyRow = Ui.row(ctx);
        keyRow.setPadding(Ui.dp(ctx, 8), Ui.dp(ctx, 7), Ui.dp(ctx, 8), Ui.dp(ctx, 7));
        Button photoBtn = Ui.button(ctx, "相册", Ui.ACCENT_SOFT, Ui.ACCENT_TEXT, 10.5f);
        Ui.styleButton(photoBtn, Ui.ACCENT_SOFT, Ui.alpha(Ui.ACCENT, 0x99), 10);
        photoBtn.setPadding(Ui.dp(ctx, 11), Ui.dp(ctx, 4), Ui.dp(ctx, 11), Ui.dp(ctx, 4));
        photoBtn.setMinHeight(Ui.dp(ctx, 30));
        photoBtn.setMinimumHeight(Ui.dp(ctx, 30));
        photoBtn.setOnClickListener(v -> host.pickImages());
        LinearLayout.LayoutParams photoLp = Ui.lpWrapWrap();
        photoLp.rightMargin = Ui.dp(ctx, 6);
        keyRow.addView(photoBtn, photoLp);
        for (int i = 0; i < KEY_LABELS.length; i++) {
            final String seq = KEY_SEQS[i];
            Button kb = Ui.button(ctx, KEY_LABELS[i], Ui.RAISED, Ui.BODY, 10.5f);
            kb.setPadding(Ui.dp(ctx, 10), Ui.dp(ctx, 4), Ui.dp(ctx, 10), Ui.dp(ctx, 4));
            kb.setMinHeight(Ui.dp(ctx, 30));
            kb.setMinimumHeight(Ui.dp(ctx, 30));
            kb.setMinimumWidth(Ui.dp(ctx, 42));
            kb.setOnClickListener(v -> sendKey(seq));
            LinearLayout.LayoutParams klp = Ui.lpWrapWrap();
            klp.rightMargin = Ui.dp(ctx, 6);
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

    /** 会话里上传照片后：把电脑上的文件路径插入当前终端输入行（不自动回车，用户可继续输入说明后发送）。 */
    boolean insertPathIntoTerminal(String path) {
        if (detailId == null || detailView.getVisibility() != View.VISIBLE) return false;
        if (path == null || path.isEmpty()) return false;
        final String add = path.contains(" ") ? "\"" + path + "\"" : path;
        sendPtyInput(add + " ");
        ui.post(() -> {
            try {
                terminal.requestFocus();
                InputMethodManager imm = (InputMethodManager) ctx.getSystemService(Context.INPUT_METHOD_SERVICE);
                if (imm != null) imm.showSoftInput(terminal, InputMethodManager.SHOW_IMPLICIT);
            } catch (Exception ignored) {}
        });
        return true;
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
        LinearLayout head = Ui.row(ctx);
        head.setPadding(Ui.dp(ctx, 2), Ui.dp(ctx, 6), Ui.dp(ctx, 2), Ui.dp(ctx, 10));
        head.addView(Ui.bold(ctx, "会话", 16f, Ui.TEXT));
        head.addView(new View(ctx), new LinearLayout.LayoutParams(0, 1, 1));
        head.addView(Ui.text(ctx, "共 " + s.sessionTotal + " 个", 10.5f, Ui.MUTED));
        listBox.addView(head, Ui.lpMatchWrap());
        if (s.sessions.isEmpty()) {
            TextView empty = Ui.text(ctx, "还没有会话\n点下方「需求」派发一条需求，或在电脑端新建会话", 12.5f, Ui.MUTED);
            empty.setGravity(Gravity.CENTER);
            empty.setLineSpacing(Ui.dp(ctx, 4), 1.0f);
            empty.setPadding(0, Ui.dp(ctx, 64), 0, Ui.dp(ctx, 20));
            listBox.addView(empty);
            return;
        }
        for (JSONObject session : s.sessions) {
            final String id = session.optString("id", "");
            if (id.isEmpty()) continue;
            JSONObject task = s.taskBySession(id);
            LinearLayout row = Ui.row(ctx);
            row.setPadding(Ui.dp(ctx, 12), Ui.dp(ctx, 11), Ui.dp(ctx, 8), Ui.dp(ctx, 11));
            MaterialCardView rowCard = Ui.card(ctx);
            LinearLayout.LayoutParams rlp = Ui.lpMatchWrap();
            rlp.bottomMargin = Ui.dp(ctx, 8);
            rowCard.setLayoutParams(rlp);

            View dot = new View(ctx);
            boolean alive = session.optBoolean("alive", false);
            dot.setBackground(Ui.pill(alive ? Ui.RUN : 0xFF454B56, 0, ctx));
            LinearLayout.LayoutParams dlp = new LinearLayout.LayoutParams(Ui.dp(ctx, 8), Ui.dp(ctx, 8));
            dlp.rightMargin = Ui.dp(ctx, 10);
            row.addView(dot, dlp);

            LinearLayout meta = Ui.column(ctx);
            String name = task != null ? task.optString("text", "") : session.optString("name", "");
            TextView nameView = Ui.medium(ctx, name.isEmpty() ? "新会话" : name, 12.5f, Ui.TEXT);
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
            final String rowName = name.isEmpty() ? "会话" : name;
            Button menuBtn = Ui.circleButton(ctx, "⋯", Ui.MUTED);
            menuBtn.setTextSize(16f);
            LinearLayout.LayoutParams menuLp = Ui.lpWrapWrap();
            menuLp.leftMargin = Ui.dp(ctx, 4);
            row.addView(menuBtn, menuLp);
            row.setOnClickListener(v -> openSession(id));
            menuBtn.setOnClickListener(v -> showSessionMenu(id, rowName, alive));
            row.setOnLongClickListener(v -> { showSessionMenu(id, rowName, alive); return true; });
            rowCard.addView(row, new MaterialCardView.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            listBox.addView(rowCard);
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

    /** 会话操作菜单：Fork 会话 / 关闭会话 / 删除会话（和 PC 端右键菜单对齐）。 */
    private void showSessionMenu(String id, String name, boolean alive) {
        String[] items = {"Fork 会话（带原会话历史）", "关闭会话", "删除会话"};
        new MaterialAlertDialogBuilder(ctx)
                .setTitle(name)
                .setItems(items, (d, which) -> {
                    if (which == 0) forkSession(id);
                    else if (which == 1) closeSession(id, name, alive);
                    else confirmDeleteSession(id, name);
                })
                .setNegativeButton("取消", null)
                .show();
    }

    private void closeSession(String id, String name, boolean alive) {
        if (!alive) {
            host.toast("会话「" + name + "」已经关闭了，点它可重新打开");
            return;
        }
        JSONObject m = new JSONObject();
        try {
            m.put("type", "session_close");
            m.put("id", id);
        } catch (Exception ignored) {}
        host.send(m);
        host.toast("已关闭会话「" + name + "」，再点会话可重新打开");
    }

    private void confirmDeleteSession(String id, String name) {
        new MaterialAlertDialogBuilder(ctx)
                .setTitle("删除会话")
                .setMessage("删除会话「" + name + "」并结束其中的终端？")
                .setPositiveButton("删除", (d, w) -> {
                    JSONObject m = new JSONObject();
                    try {
                        m.put("type", "delete");
                        m.put("id", id);
                    } catch (Exception ignored) {}
                    host.send(m);
                    host.toast("已删除会话「" + name + "」");
                })
                .setNegativeButton("取消", null)
                .show();
    }

    private void dismissBusy() {
        if (busyTimeout != null) {
            ui.removeCallbacks(busyTimeout);
            busyTimeout = null;
        }
        if (busyDlg != null) {
            try { busyDlg.dismiss(); } catch (Exception ignored) {}
            busyDlg = null;
        }
    }

    /** 会话 Fork：立即弹「正在 Fork」加载框，服务端回包后自动打开新会话（避免点了像卡住）。 */
    private void forkSession(String id) {
        if (busyDlg != null) return;
        final int reqId = ++reqSeq;
        pendingForkReqId = reqId;
        busyDlg = Ui.showBusy(ctx, "正在 Fork 新会话，请稍候…");
        busyTimeout = () -> {
            if (pendingForkReqId != reqId) return;
            pendingForkReqId = 0;
            dismissBusy();
            host.toast("Fork 超时：电脑端没有响应，请稍后重试");
        };
        ui.postDelayed(busyTimeout, 30000);
        JSONObject m = new JSONObject();
        try {
            m.put("type", "session_fork");
            m.put("id", id);
            m.put("reqId", reqId);
        } catch (Exception ignored) {}
        host.send(m);
    }

    /** MainActivity 分发 session_forked 回包：关闭加载框、打开新会话或提示失败原因。 */
    void onSessionForked(JSONObject msg) {
        int reqId = msg.optInt("reqId", 0);
        if (pendingForkReqId == 0 || reqId != pendingForkReqId) return;
        pendingForkReqId = 0;
        dismissBusy();
        JSONObject s = msg.optJSONObject("session");
        if (msg.optBoolean("ok", false) && s != null) {
            host.toast("已 Fork 新会话（带原会话历史），原会话保持不动");
            openSession(s.optString("id"));
        } else {
            String err = Ui.str(msg, "error");
            host.toast(err.isEmpty() ? "Fork 会话失败" : err);
        }
    }

    /** 会话被删除（可能来自手机端或电脑端）：若正看着这个会话的终端，退回会话列表。 */
    void onSessionDeleted(String id) {
        if (id == null || detailId == null || !detailId.equals(id)) return;
        hideKeyboard();
        detailId = null;
        attached = false;
        frozen = false;
        awaitingReset = false;
        terminal.reset();
        banner.setVisibility(View.GONE);
        detailView.setVisibility(View.GONE);
        listScroll.setVisibility(View.VISIBLE);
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
