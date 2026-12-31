package com.leopisces.workstation.mobile;

import android.app.Dialog;
import android.graphics.drawable.ColorDrawable;
import android.view.Window;
import android.view.WindowManager;
import android.content.Context;
import android.content.res.ColorStateList;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Typeface;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.text.TextUtils;
import android.util.LruCache;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.HorizontalScrollView;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.Spinner;
import android.widget.TextView;

import androidx.appcompat.app.AlertDialog;

import com.google.android.material.card.MaterialCardView;
import com.google.android.material.dialog.MaterialAlertDialogBuilder;

import org.json.JSONArray;
import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Date;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** 需求调度页：全原生控件（输入区 / 筛选 / 卡片列表 / 证据图片 / 确认验收 / 继续对话 / 暂存队列）。 */
final class TasksView {
    interface Host {
        AppState state();
        void send(JSONObject msg);
        void toast(String msg);
        void openSession(String sessionId);
        void pickAttachment();
        void pickImages();
        String evidenceUrl(String taskId, String file);
        void setTaskAutoRun(boolean enabled);
    }

    private final Context ctx;
    private final Host host;
    final LinearLayout root;
    private final EditText composer;
    private final Spinner targetSpinner;
    private final LinearLayout queueBar;
    private final TextView queueInfo;
    private final Button autoBtn;
    private final HorizontalScrollView filterScroll;
    private final LinearLayout filterRow;
    private final ScrollView listScroll;
    private final LinearLayout listBox;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newFixedThreadPool(3);
    private static final LruCache<String, Bitmap> IMG_CACHE = new LruCache<String, Bitmap>(24 * 1024 * 1024) {
        @Override
        protected int sizeOf(String key, Bitmap value) {
            return value.getByteCount();
        }
    };

    private final List<String> targetCwds = new ArrayList<>();
    private final List<String> targetLabels = new ArrayList<>();
    private ArrayAdapter<String> targetAdapter;
    private String selectedCwd = "";
    private String filter = "all";
    private boolean rendering = false;
    private boolean pendingScrollRestore = false;
    private AlertDialog busyDlg = null;
    private Runnable busyTimeout = null;
    private int forkReqSeq = 0;
    private int pendingForkReqId = 0;
    private int savedScrollY = 0;
    private final Set<String> expandedIds = new HashSet<>();
    private final Set<String> expandedBlockIds = new HashSet<>();
    private long lastRenderAt = 0;

    private final Runnable renderRunnable = new Runnable() {
        @Override
        public void run() {
            if (rendering) {
                pendingScrollRestore = true;
                return;
            }
            renderNow();
        }
    };

    TasksView(Context ctx, Host host) {
        this.ctx = ctx;
        this.host = host;
        root = Ui.column(ctx);
        root.setBackgroundColor(Ui.BG);

        // 标题
        LinearLayout head = Ui.row(ctx);
        head.setPadding(Ui.dp(ctx, 16), Ui.dp(ctx, 10), Ui.dp(ctx, 16), Ui.dp(ctx, 6));
        TextView title = Ui.bold(ctx, "需求调度", 15.5f, Ui.TEXT);
        head.addView(title);
        head.addView(new View(ctx), new LinearLayout.LayoutParams(0, 1, 1));
        TextView hint = Ui.text(ctx, "多条需求空一行分隔", 10f, Ui.DIM);
        head.addView(hint);
        root.addView(head, Ui.lpMatchWrap());

        // 输入区
        LinearLayout composerBody = Ui.column(ctx);
        composerBody.setPadding(Ui.dp(ctx, 12), Ui.dp(ctx, 12), Ui.dp(ctx, 12), Ui.dp(ctx, 10));
        MaterialCardView composerCard = Ui.card(ctx);
        LinearLayout.LayoutParams cclp = Ui.lpMatchWrap();
        cclp.setMargins(Ui.dp(ctx, 12), Ui.dp(ctx, 2), Ui.dp(ctx, 12), Ui.dp(ctx, 6));
        composerCard.setLayoutParams(cclp);
        Ui.Field composerField = Ui.field(ctx, "描述需求（多条空一行分隔）", 14, false);
        composerField.til.setHelperText("可点「附件」/「相册」传图；长按粘贴文字");
        composerField.til.setHelperTextColor(ColorStateList.valueOf(Ui.DIM));
        composer = composerField.edit;
        composer.setMinLines(2);
        composer.setMaxLines(6);
        composer.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        composer.setGravity(Gravity.TOP | Gravity.START);
        composerBody.addView(composerField.til, Ui.lpMatchWrap());

        LinearLayout optRow = Ui.row(ctx);
        optRow.setPadding(0, Ui.dp(ctx, 6), 0, 0);
        targetSpinner = new Spinner(ctx, Spinner.MODE_DROPDOWN);
        targetSpinner.setBackground(Ui.rounded(Ui.INPUT, Ui.LINE, 10, ctx));
        targetSpinner.setPadding(Ui.dp(ctx, 10), Ui.dp(ctx, 4), Ui.dp(ctx, 4), Ui.dp(ctx, 4));
        targetAdapter = new ArrayAdapter<String>(ctx, android.R.layout.simple_spinner_item, targetLabels) {
            @Override
            public View getView(int position, View convertView, ViewGroup parent) {
                TextView tv = (TextView) super.getView(position, convertView, parent);
                tv.setTextColor(Ui.TEXT);
                tv.setTextSize(11f);
                tv.setSingleLine(true);
                tv.setEllipsize(TextUtils.TruncateAt.END);
                return tv;
            }

            @Override
            public View getDropDownView(int position, View convertView, ViewGroup parent) {
                TextView tv = (TextView) super.getDropDownView(position, convertView, parent);
                tv.setTextColor(Ui.TEXT);
                tv.setBackgroundColor(Ui.PANEL);
                tv.setTextSize(13);
                tv.setPadding(Ui.dp(ctx, 12), Ui.dp(ctx, 10), Ui.dp(ctx, 12), Ui.dp(ctx, 10));
                return tv;
            }
        };
        targetAdapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);
        targetSpinner.setAdapter(targetAdapter);
        targetSpinner.setOnItemSelectedListener(new android.widget.AdapterView.OnItemSelectedListener() {
            @Override
            public void onItemSelected(android.widget.AdapterView<?> parent, View view, int position, long id) {
                if (position >= 0 && position < targetCwds.size()) selectedCwd = targetCwds.get(position);
            }

            @Override
            public void onNothingSelected(android.widget.AdapterView<?> parent) {}
        });
        optRow.addView(targetSpinner, new LinearLayout.LayoutParams(0, Ui.dp(ctx, 34), 1));

        Button attachBtn = Ui.smallButton(ctx, "附件", Ui.BODY);
        LinearLayout.LayoutParams ablp = Ui.lpWrapWrap();
        ablp.leftMargin = Ui.dp(ctx, 6);
        optRow.addView(attachBtn, ablp);
        attachBtn.setOnClickListener(v -> host.pickAttachment());
        Button pasteImgBtn = Ui.smallButton(ctx, "相册", Ui.BODY);
        LinearLayout.LayoutParams pblp = Ui.lpWrapWrap();
        pblp.leftMargin = Ui.dp(ctx, 6);
        optRow.addView(pasteImgBtn, pblp);
        pasteImgBtn.setOnClickListener(v -> host.pickImages());
        composerBody.addView(optRow, Ui.lpMatchWrap());

        LinearLayout actionRow = Ui.row(ctx);
        actionRow.setGravity(Gravity.END);
        actionRow.setPadding(0, Ui.dp(ctx, 6), 0, 0);
        Button queueBtn = Ui.ghostButton(ctx, "入队列");
        queueBtn.setOnClickListener(v -> submit(true));
        actionRow.addView(queueBtn);
        Button sendBtn = Ui.primaryButton(ctx, "派发需求");
        LinearLayout.LayoutParams sblp = Ui.lpWrapWrap();
        sblp.leftMargin = Ui.dp(ctx, 8);
        actionRow.addView(sendBtn, sblp);
        sendBtn.setOnClickListener(v -> submit(false));
        composerBody.addView(actionRow, Ui.lpMatchWrap());
        composerCard.addView(composerBody, new MaterialCardView.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        root.addView(composerCard);

        // 暂存队列条
        queueBar = Ui.row(ctx);
        queueBar.setBackground(Ui.rounded(0xFF15211E, 0xFF24443D, 10, ctx));
        queueBar.setPadding(Ui.dp(ctx, 10), Ui.dp(ctx, 5), Ui.dp(ctx, 6), Ui.dp(ctx, 5));
        queueInfo = Ui.text(ctx, "", 10.5f, Ui.BODY);
        queueBar.addView(queueInfo, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        autoBtn = Ui.smallButton(ctx, "自动执行", Ui.TEXT);
        autoBtn.setOnClickListener(v -> host.setTaskAutoRun(!host.state().autoRun));
        queueBar.addView(autoBtn);
        Button runAll = Ui.smallButton(ctx, "全部执行", Ui.TEXT);
        LinearLayout.LayoutParams ralp = Ui.lpWrapWrap();
        ralp.leftMargin = Ui.dp(ctx, 6);
        queueBar.addView(runAll, ralp);
        runAll.setOnClickListener(v -> {
            JSONObject m = new JSONObject();
            try {
                m.put("type", "task_run");
                m.put("all", true);
            } catch (Exception ignored) {}
            host.send(m);
        });
        LinearLayout.LayoutParams qblp = Ui.lpMatchWrap();
        qblp.setMargins(Ui.dp(ctx, 12), Ui.dp(ctx, 2), Ui.dp(ctx, 12), Ui.dp(ctx, 4));
        root.addView(queueBar, qblp);

        // 筛选条
        filterScroll = new HorizontalScrollView(ctx);
        filterScroll.setHorizontalScrollBarEnabled(false);
        filterRow = Ui.row(ctx);
        filterRow.setPadding(Ui.dp(ctx, 12), Ui.dp(ctx, 4), Ui.dp(ctx, 12), Ui.dp(ctx, 6));
        filterScroll.addView(filterRow, new HorizontalScrollView.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        root.addView(filterScroll, Ui.lpMatchWrap());

        // 卡片列表（占满剩余高度自己滚）
        listScroll = new ScrollView(ctx);
        listScroll.setBackgroundColor(Ui.BG);
        listScroll.setFillViewport(true);
        listScroll.setClipToPadding(false);
        listBox = Ui.column(ctx);
        listBox.setPadding(Ui.dp(ctx, 10), Ui.dp(ctx, 4), Ui.dp(ctx, 10), Ui.dp(ctx, 20));
        listScroll.addView(listBox, new ScrollView.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        root.addView(listScroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));
        listScroll.setOnScrollChangeListener((v, scrollX, scrollY, oldScrollX, oldScrollY) -> {
            if (filter.equals("all") && hasMore() && listBox.getHeight() > 0 && scrollY + listScroll.getHeight() >= listBox.getHeight() - Ui.dp(ctx, 120)) {
                loadMore();
            }
        });
    }

    void insertIntoDraft(String path) {
        if (path == null || path.isEmpty()) return;
        String cur = composer.getText().toString();
        String add = path.contains(" ") ? "\"" + path + "\"" : path;
        if (!cur.isEmpty() && !cur.endsWith(" ") && !cur.endsWith("\n")) cur += " ";
        composer.setText(cur + add + " ");
        composer.setSelection(composer.getText().length());
    }

    private void submit(boolean queue) {
        String raw = composer.getText().toString();
        List<String[]> items = splitItems(raw);
        if (items.isEmpty()) {
            host.toast("请输入需求内容");
            return;
        }
        String fallback = selectedCwd == null || selectedCwd.isEmpty()
                ? (host.state().workspaceRoot.isEmpty() ? "D:\\Codes" : host.state().workspaceRoot)
                : selectedCwd;
        JSONArray arr = new JSONArray();
        for (String[] it : items) {
            try {
                JSONObject o = new JSONObject();
                o.put("text", it[0]);
                o.put("cwd", it[1].isEmpty() ? fallback : it[1]);
                arr.put(o);
            } catch (Exception ignored) {}
        }
        JSONObject msg = new JSONObject();
        try {
            msg.put("type", "task_submit");
            msg.put("items", arr);
            msg.put("autoCommit", true);
            msg.put("queue", queue);
        } catch (Exception ignored) {}
        if (!host.state().connected) {
            host.toast("提交失败：服务未连接");
            return;
        }
        host.send(msg);
        composer.setText("");
        hideKeyboard();
        host.toast(queue ? "已放入暂存队列" : "已派发需求");
    }

    /** 与 web/src/task-input.js 相同的拆分规则 + 行首 @项目名 覆盖目录。 */
    private List<String[]> splitItems(String raw) {
        List<String[]> out = new ArrayList<>();
        String text = (raw == null ? "" : raw).replace("\r\n", "\n").replace('\r', '\n').trim();
        if (text.isEmpty()) return out;
        String[] blocks = text.split("\n\\s*\n+");
        List<String> parts = new ArrayList<>();
        if (blocks.length > 1) {
            for (String b : blocks) {
                String t = b.trim();
                if (!t.isEmpty()) parts.add(t);
            }
        } else {
            String[] lines = blocks[0].split("\n");
            List<String> ls = new ArrayList<>();
            boolean allList = true;
            for (String l : lines) {
                String t = l.trim();
                if (t.isEmpty()) continue;
                ls.add(t);
                if (!t.matches("^(?:\\d+\\s*[.、)）]|[-*•·]|[①-⑳]|[（(]\\s*\\d+\\s*[)）])\\s*.*$")) allList = false;
            }
            if (ls.size() > 1 && allList) parts.addAll(ls);
            else parts.add(blocks[0].trim());
        }
        JSONArray projects = host.state().projects;
        for (String p : parts) {
            String body = p;
            String cwd = "";
            if (p.startsWith("@")) {
                int sp = p.indexOf(' ');
                if (sp > 1) {
                    String needle = p.substring(1, sp).toLowerCase();
                    String rest = p.substring(sp + 1).trim();
                    if (projects != null) {
                        for (int i = 0; i < projects.length(); i++) {
                            JSONObject pr = projects.optJSONObject(i);
                            if (pr == null) continue;
                            String dir = pr.optString("dir", "");
                            String base = dir.replaceAll("[\\\\/]+$", "");
                            int slash = Math.max(base.lastIndexOf('/'), base.lastIndexOf('\\'));
                            if (slash >= 0) base = base.substring(slash + 1);
                            String[] names = {pr.optString("id"), pr.optString("name"), pr.optString("rel"), base};
                            boolean hit = false;
                            for (String n : names) if (n != null && n.toLowerCase().equals(needle)) hit = true;
                            if (hit && !dir.isEmpty()) {
                                body = rest;
                                cwd = dir;
                                break;
                            }
                        }
                    }
                }
            }
            if (!body.isEmpty()) out.add(new String[]{body, cwd});
        }
        return out;
    }

    private void hideKeyboard() {
        try {
            android.view.inputmethod.InputMethodManager imm =
                    (android.view.inputmethod.InputMethodManager) ctx.getSystemService(Context.INPUT_METHOD_SERVICE);
            if (imm != null) imm.hideSoftInputFromWindow(root.getWindowToken(), 0);
            composer.clearFocus();
        } catch (Exception ignored) {}
    }

    void onStateChanged() {
        updateTargets();
        scheduleRender(false);
    }

    private void scheduleRender(boolean immediate) {
        long now = System.currentTimeMillis();
        if (immediate || now - lastRenderAt > 120) {
            lastRenderAt = now;
            ui.removeCallbacks(renderRunnable);
            ui.post(renderRunnable);
        } else {
            ui.removeCallbacks(renderRunnable);
            ui.postDelayed(renderRunnable, 120);
        }
    }

    private void updateTargets() {
        AppState s = host.state();
        List<String> cwds = new ArrayList<>();
        List<String> labels = new ArrayList<>();
        if (!s.workspaceRoot.isEmpty()) {
            cwds.add(s.workspaceRoot);
            labels.add("工作目录 · " + Ui.shortDir(s.workspaceRoot));
        }
        JSONArray ps = s.projects;
        if (ps != null) {
            for (int i = 0; i < ps.length(); i++) {
                JSONObject p = ps.optJSONObject(i);
                if (p == null) continue;
                String dir = p.optString("dir", "");
                if (dir.isEmpty() || cwds.contains(dir)) continue;
                cwds.add(dir);
                labels.add(p.optString("name", Ui.shortDir(dir)));
            }
        }
        if (selectedCwd.isEmpty() && !cwds.isEmpty()) selectedCwd = cwds.get(0);
        if (!cwds.equals(targetCwds) || !labels.equals(targetLabels)) {
            targetCwds.clear();
            targetCwds.addAll(cwds);
            targetLabels.clear();
            targetLabels.addAll(labels);
            targetAdapter.notifyDataSetChanged();
            int idx = targetCwds.indexOf(selectedCwd);
            if (idx >= 0) targetSpinner.setSelection(idx);
        }
    }

    private boolean isAttention(String st) {
        return "needs_human".equals(st) || "interrupted".equals(st) || "failed".equals(st);
    }

    private boolean isActive(String st) {
        return "waiting".equals(st) || "running".equals(st) || "committing".equals(st);
    }

    private boolean matchFilter(JSONObject t) {
        String st = t.optString("status", "");
        switch (filter) {
            case "active": return isActive(st);
            case "queued": return "queued".equals(st);
            case "review": return "review".equals(st);
            case "attention": return isAttention(st);
            case "done": return "done".equals(st);
            default: return true;
        }
    }

    private List<JSONObject> visibleTasks() {
        AppState s = host.state();
        List<JSONObject> out = new ArrayList<>();
        for (JSONObject t : s.tasks) {
            if (matchFilter(t)) out.add(t);
        }
        final String f = filter;
        out.sort((a, b) -> {
            if (!"all".equals(f)) {
                return b.optString("createdAt", "").compareTo(a.optString("createdAt", ""));
            }
            int oa = statusOrder(a.optString("status", ""));
            int ob = statusOrder(b.optString("status", ""));
            if (oa != ob) return oa - ob;
            return b.optString("createdAt", "").compareTo(a.optString("createdAt", ""));
        });
        return out;
    }

    private int statusOrder(String st) {
        switch (st) {
            case "review": return 0;
            case "needs_human":
            case "failed":
            case "interrupted": return 1;
            case "committing":
            case "running": return 2;
            case "waiting": return 3;
            case "queued": return 4;
            case "done": return 5;
            default: return 9;
        }
    }

    private String filterCountKey(String f) {
        return f;
    }

    private boolean hasMore() {
        AppState s = host.state();
        if (s.taskFetching || !s.connected) return false;
        int total = s.count(filterCountKey(filter));
        int visible = visibleTasks().size();
        return s.taskCursor < s.taskTotal && visible < total;
    }

    private void loadMore() {
        AppState s = host.state();
        if (s.taskFetching || !s.connected || s.taskCursor >= s.taskTotal) return;
        s.taskFetching = true;
        JSONObject msg = new JSONObject();
        try {
            msg.put("type", "tasks_list");
            msg.put("offset", s.taskCursor);
            msg.put("limit", 20);
        } catch (Exception ignored) {}
        host.send(msg);
        scheduleRender(true);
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
            case "queued": return Ui.MUTED;
            default: return Ui.MUTED;
        }
    }

    private int statusStroke(String st) {
        switch (st == null ? "" : st) {
            case "review": return 0xFF6B5BA8;
            case "needs_human":
            case "failed": return 0xFF6B5A2A;
            case "running":
            case "committing":
            case "waiting": return 0xFF2F5A8A;
            case "done": return 0xFF2B4A44;
            default: return Ui.LINE;
        }
    }

    private void renderNow() {
        rendering = true;
        pendingScrollRestore = false;
        savedScrollY = listScroll.getScrollY();
        try {
            AppState s = host.state();
            renderQueueBar(s);
            renderFilters(s);
            listBox.removeAllViews();
            List<JSONObject> list = visibleTasks();
            if (list.isEmpty()) {
                TextView empty = Ui.text(ctx, emptyText(s), 13, Ui.MUTED);
                empty.setGravity(Gravity.CENTER);
                empty.setPadding(0, Ui.dp(ctx, 54), 0, Ui.dp(ctx, 24));
                listBox.addView(empty);
            } else {
                for (JSONObject t : list) {
                    listBox.addView(buildCard(t));
                }
            }
            if (hasMore()) {
                int visible = list.size();
                int total = s.count(filter);
                Button more = Ui.ghostButton(ctx, s.taskFetching ? "加载中…" : ("加载更多（已加载 " + visible + " / 共 " + total + "）"));
                more.setEnabled(!s.taskFetching && s.connected);
                more.setOnClickListener(v -> loadMore());
                LinearLayout.LayoutParams mlp = Ui.lpMatchWrap();
                mlp.topMargin = Ui.dp(ctx, 8);
                listBox.addView(more, mlp);
            }
            pendingScrollRestore = true;
        } finally {
            rendering = false;
        }
        listScroll.post(() -> {
            if (pendingScrollRestore) {
                pendingScrollRestore = false;
                listScroll.scrollTo(0, savedScrollY);
            }
        });
    }

    private String emptyText(AppState s) {
        if (s.taskTotal == 0) return "还没有需求\n在上面输入需求，点「派发需求」或「入队列」";
        if (visibleTasks().isEmpty() && s.count(filter) > 0) return "这个筛选下的记录还没加载\n点上面筛选对应按钮 / 稍后自动加载";
        if ("queued".equals(filter)) return "暂存队列是空的";
        return "这个筛选下没有需求";
    }

    private void renderQueueBar(AppState s) {
        int queued = s.count("queued");
        queueInfo.setText("暂存队列 " + queued + " 条" + (s.autoRun ? " · 自动执行中" : ""));
        autoBtn.setText(s.autoRun ? "关闭自动执行" : "自动执行");
        autoBtn.setTextColor(s.autoRun ? Ui.RUN : Ui.TEXT);
        boolean show = queued > 0 || s.autoRun;
        queueBar.setVisibility(show ? View.VISIBLE : View.GONE);
    }

    private void renderFilters(AppState s) {
        filterRow.removeAllViews();
        String[][] defs = {
            {"all", "全部"}, {"active", "进行中"}, {"queued", "排队中"},
            {"review", "待验收"}, {"attention", "需处理"}, {"done", "已完成"}
        };
        for (String[] d : defs) {
            final String key = d[0];
            int count = s.count(key);
            boolean on = key.equals(filter);
            Button b = Ui.smallButton(ctx, d[1] + " " + count, on ? Ui.ACCENT_TEXT : Ui.MUTED);
            Ui.styleButton(b, on ? Ui.ACCENT_SOFT : Ui.PANEL,
                    on ? Ui.alpha(Ui.ACCENT, 0x99) : Ui.LINE, 999);
            b.setPadding(Ui.dp(ctx, 11), Ui.dp(ctx, 6), Ui.dp(ctx, 11), Ui.dp(ctx, 6));
            LinearLayout.LayoutParams lp = Ui.lpWrapWrap();
            lp.rightMargin = Ui.dp(ctx, 6);
            filterRow.addView(b, lp);
            b.setOnClickListener(v -> {
                if (key.equals(filter)) return;
                filter = key;
                scheduleRender(true);
                AppState st = host.state();
                if (visibleTasks().isEmpty() && st.taskCursor < st.taskTotal) loadMore();
            });
        }
    }

    private String projectLabel(JSONObject t) {
        String p = t.optString("project", "");
        if (!p.isEmpty()) return p;
        String cwd = t.optString("cwd", "");
        if (cwd.isEmpty()) return "";
        int i = Math.max(cwd.lastIndexOf('/'), cwd.lastIndexOf('\\'));
        return i >= 0 ? cwd.substring(i + 1) : cwd;
    }

    private String fmtTime(String iso) {
        if (iso == null || iso.isEmpty()) return "";
        try {
            String s = iso.length() > 19 ? iso.substring(0, 19) : iso;
            SimpleDateFormat in = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.US);
            Date d = in.parse(s);
            SimpleDateFormat day = new SimpleDateFormat("yyyy-MM-dd", Locale.US);
            boolean today = day.format(d).equals(day.format(new Date()));
            SimpleDateFormat out = new SimpleDateFormat(today ? "HH:mm" : "MM-dd HH:mm", Locale.US);
            return out.format(d);
        } catch (Exception e) {
            return "";
        }
    }

    private boolean needsCommit(JSONObject t) {
        JSONObject git = t.optJSONObject("git");
        return git != null && git.optBoolean("isRepo", false) && !git.optBoolean("clean", true);
    }

    private boolean isImageFile(String name) {
        String n = name == null ? "" : name.toLowerCase(Locale.US);
        return n.endsWith(".png") || n.endsWith(".jpg") || n.endsWith(".jpeg") || n.endsWith(".webp")
                || n.endsWith(".gif") || n.endsWith(".bmp");
    }

    private boolean isMdFile(String name) {
        String n = name == null ? "" : name.toLowerCase(Locale.US);
        return n.endsWith(".md") || n.endsWith(".markdown") || n.endsWith(".mdx");
    }

    private View buildCard(JSONObject t) {
        final String id = t.optString("id", "");
        final String st = t.optString("status", "");
        LinearLayout body = Ui.column(ctx);
        body.setPadding(Ui.dp(ctx, 12), Ui.dp(ctx, 9), Ui.dp(ctx, 12), Ui.dp(ctx, 9));
        MaterialCardView card = Ui.card(ctx);
        LinearLayout.LayoutParams clp = Ui.lpMatchWrap();
        clp.bottomMargin = Ui.dp(ctx, 8);
        card.setLayoutParams(clp);
        // 签名细节：卡片左侧状态轨（颜色=任务状态），扫一眼就能分辨进行中/待验收/需处理/已完成
        View rail = new View(ctx);
        rail.setBackground(Ui.rounded(statusColor(st), 0, 99, ctx));
        MaterialCardView.LayoutParams railLp = new MaterialCardView.LayoutParams(Ui.dp(ctx, 3), Ui.dp(ctx, 38));
        railLp.gravity = Gravity.LEFT | Gravity.TOP;
        railLp.topMargin = Ui.dp(ctx, 11);
        card.addView(rail, railLp);

        // 第一行：状态 / 项目 / 时间 / 关闭
        LinearLayout top = Ui.row(ctx);
        TextView chip = Ui.badge(ctx, statusLabel(st), statusColor(st));
        top.addView(chip);
        TextView proj = Ui.text(ctx, projectLabel(t), 10f, Ui.MUTED);
        proj.setPadding(Ui.dp(ctx, 8), 0, 0, 0);
        proj.setSingleLine(true);
        proj.setEllipsize(TextUtils.TruncateAt.END);
        top.addView(proj, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        TextView time = Ui.text(ctx, fmtTime(t.optString("createdAt", "")), 9.5f, Ui.DIM);
        top.addView(time);
        if (!"running".equals(st) && !"waiting".equals(st) && !"committing".equals(st)) {
            Button del = Ui.circleButton(ctx, "×", Ui.MUTED);
            LinearLayout.LayoutParams dlp = Ui.lpWrapWrap();
            dlp.leftMargin = Ui.dp(ctx, 6);
            top.addView(del, dlp);
            del.setOnClickListener(v -> dismissTask(id));
        }
        body.addView(top, Ui.lpMatchWrap());

        // 需求正文
        TextView text = Ui.text(ctx, t.optString("text", ""), 11.5f, Ui.TEXT);
        boolean exp = expandedIds.contains(id);
        text.setMaxLines(exp ? 200 : 3);
        text.setEllipsize(exp ? null : TextUtils.TruncateAt.END);
        LinearLayout.LayoutParams tlp = Ui.lpMatchWrap();
        tlp.topMargin = Ui.dp(ctx, 6);
        body.addView(text, tlp);
        text.setOnClickListener(v -> {
            if (expandedIds.contains(id)) expandedIds.remove(id);
            else expandedIds.add(id);
            scheduleRender(true);
        });

        // 结果块
        String summary = Ui.str(t, "summary");
        String reason = Ui.str(t, "reason");
        String resultBody = !summary.isEmpty() ? summary : reason;
        if (!resultBody.isEmpty()) {
            LinearLayout block = Ui.column(ctx);
            int blockBg;
            int blockBorder;
            switch (st) {
                case "review": blockBg = 0xFF221F33; blockBorder = 0xFF4D4480; break;
                case "needs_human":
                case "failed":
                case "interrupted": blockBg = 0xFF2A2318; blockBorder = 0xFF6A5630; break;
                case "done": blockBg = 0xFF162723; blockBorder = 0xFF275046; break;
                default: blockBg = 0xFF18202B; blockBorder = 0xFF2E4C70; break;
            }
            block.setBackground(Ui.rounded(blockBg, blockBorder, 10, ctx));
            block.setPadding(Ui.dp(ctx, 10), Ui.dp(ctx, 7), Ui.dp(ctx, 10), Ui.dp(ctx, 7));
            LinearLayout.LayoutParams blp = Ui.lpMatchWrap();
            blp.topMargin = Ui.dp(ctx, 8);
            block.setLayoutParams(blp);
            String bTitle;
            if ("needs_human".equals(st)) bTitle = "需要人工接入";
            else if ("failed".equals(st)) bTitle = "失败原因";
            else if ("interrupted".equals(st)) bTitle = "已中断";
            else if ("review".equals(st)) bTitle = "验收摘要";
            else if ("done".equals(st)) bTitle = "执行结果";
            else bTitle = "运行摘要";
            block.addView(Ui.bold(ctx, bTitle, 10.5f, statusColor(st)));
            TextView bText = Ui.text(ctx, resultBody, 10.5f, Ui.BODY);
            boolean bexp = expandedBlockIds.contains(id);
            bText.setMaxLines(bexp ? 200 : 4);
            bText.setEllipsize(bexp ? null : TextUtils.TruncateAt.END);
            bText.setPadding(0, Ui.dp(ctx, 4), 0, 0);
            block.addView(bText, Ui.lpMatchWrap());
            block.setOnClickListener(v -> {
                if (expandedBlockIds.contains(id)) expandedBlockIds.remove(id);
                else expandedBlockIds.add(id);
                scheduleRender(true);
            });
            body.addView(block);
        }

        // 验收证据
        JSONArray evidence = t.optJSONArray("evidence");
        if (evidence != null && evidence.length() > 0) {
            LinearLayout evBox = Ui.column(ctx);
            LinearLayout.LayoutParams evlp = Ui.lpMatchWrap();
            evlp.topMargin = Ui.dp(ctx, 8);
            evBox.setLayoutParams(evlp);
            evBox.addView(Ui.bold(ctx, "验收证据", 11f, Ui.TEXT));
            List<String> images = new ArrayList<>();
            List<String> files = new ArrayList<>();
            for (int i = 0; i < evidence.length(); i++) {
                String name = evidence.optString(i, "");
                if (name.isEmpty()) continue;
                if (isImageFile(name)) images.add(name);
                else files.add(name);
            }
            if (!images.isEmpty()) {
                HorizontalScrollView hs = new HorizontalScrollView(ctx);
                hs.setHorizontalScrollBarEnabled(false);
                LinearLayout shots = Ui.row(ctx);
                shots.setPadding(0, Ui.dp(ctx, 6), 0, Ui.dp(ctx, 4));
                for (String name : images) {
                    ImageView iv = new ImageView(ctx);
                    iv.setScaleType(ImageView.ScaleType.CENTER_CROP);
                    iv.setBackground(Ui.rounded(Ui.INPUT, Ui.LINE, 8, ctx));
                    String url = host.evidenceUrl(id, name);
                    loadImage(url, iv, 320);
                    LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(Ui.dp(ctx, 84), Ui.dp(ctx, 56));
                    ilp.rightMargin = Ui.dp(ctx, 6);
                    shots.addView(iv, ilp);
                    iv.setOnClickListener(v -> showImageDialog(name, url));
                }
                hs.addView(shots, new HorizontalScrollView.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
                evBox.addView(hs, Ui.lpMatchWrap());
            }
            if (!files.isEmpty()) {
                LinearLayout fileRow = Ui.column(ctx);
                fileRow.setPadding(0, Ui.dp(ctx, 4), 0, 0);
                for (String name : files) {
                    Button fb = Ui.smallButton(ctx, name + (isMdFile(name) ? "  · 预览" : ""), Ui.BODY);
                    fb.setTypeface(Typeface.DEFAULT);
                    Ui.styleButton(fb, Ui.INPUT, Ui.LINE, 10);
                    LinearLayout.LayoutParams flp = Ui.lpMatchWrap();
                    flp.topMargin = Ui.dp(ctx, 4);
                    fileRow.addView(fb, flp);
                    fb.setOnClickListener(v -> previewEvidenceText(id, name));
                }
                evBox.addView(fileRow, Ui.lpMatchWrap());
            }
            body.addView(evBox);
        }

        // git / 归档信息
        JSONObject git = t.optJSONObject("git");
        if (git != null && git.optBoolean("isRepo", false)) {
            boolean clean = git.optBoolean("clean", true);
            TextView gt = Ui.text(ctx, clean ? "工作区干净" : "工作区有改动待提交", 11f, clean ? Ui.MUTED : Ui.WARN);
            gt.setPadding(0, Ui.dp(ctx, 6), 0, 0);
            body.addView(gt);
        }
        if ("done".equals(st)) {
            JSONObject archive = t.optJSONObject("archive");
            if (archive != null) {
                boolean failed = "failed".equals(archive.optString("status", ""));
                String dir = archive.optString("dir", "");
                String title = archive.optString("title", "");
                String line = failed ? ("自动归档失败：" + archive.optString("error", ""))
                        : ("已自动归档：" + (dir.isEmpty() ? title : dir));
                TextView at = Ui.text(ctx, line, 10.5f, failed ? Ui.WARN : Ui.DIM);
                at.setPadding(0, Ui.dp(ctx, 4), 0, 0);
                body.addView(at);
            }
        }

        // 底部操作按钮
        LinearLayout foot = Ui.row(ctx);
        foot.setPadding(0, Ui.dp(ctx, 8), 0, 0);
        String sessionId = t.optString("sessionId", "");
        if ("queued".equals(st)) {
            Button run = Ui.primaryButton(ctx, "执行");
            run.setTextSize(11f);
            run.setOnClickListener(v -> runOne(id));
            foot.addView(run);
            Button edit = Ui.ghostButton(ctx, "编辑");
            edit.setTextSize(11f);
            LinearLayout.LayoutParams elp = Ui.lpWrapWrap();
            elp.leftMargin = Ui.dp(ctx, 6);
            foot.addView(edit, elp);
            edit.setOnClickListener(v -> editQueued(t));
            TextView note = Ui.text(ctx, "在暂存队列 · 点执行才会开始", 10.5f, Ui.DIM);
            note.setPadding(Ui.dp(ctx, 8), 0, 0, 0);
            foot.addView(note);
        } else if ("review".equals(st)) {
            boolean nc = needsCommit(t);
            if (!nc || !sessionId.isEmpty()) {
                Button confirm = Ui.primaryButton(ctx, nc ? "确认并提交推送" : "确认验收");
                confirm.setTextSize(11f);
                confirm.setOnClickListener(v -> confirmTask(id));
                foot.addView(confirm);
            }
            if (!nc) {
                TextView note = Ui.text(ctx, "未修改项目文件，无需提交推送", 11, Ui.DIM);
                note.setPadding(Ui.dp(ctx, 8), 0, 0, 0);
                foot.addView(note);
            } else if (sessionId.isEmpty()) {
                foot.addView(Ui.text(ctx, "会话已删除，无法提交", 10.5f, Ui.DIM));
            }
        } else if ("done".equals(st)) {
            Button fork = Ui.primaryButton(ctx, "继续对话");
            fork.setTextSize(11f);
            fork.setOnClickListener(v -> showForkDialog(t));
            foot.addView(fork);
        } else if ("waiting".equals(st)) {
            TextView note = Ui.text(ctx, "等待空位：已达并行上限（最多 " + host.state().taskMax + " 条），空出后自动开始", 10.5f, Ui.DIM);
            foot.addView(note);
        }
        if (!sessionId.isEmpty() && !"queued".equals(st)) {
            Button open = Ui.ghostButton(ctx, "打开会话");
            open.setTextSize(11f);
            LinearLayout.LayoutParams olp = Ui.lpWrapWrap();
            olp.leftMargin = Ui.dp(ctx, 6);
            foot.addView(open, olp);
            open.setOnClickListener(v -> host.openSession(sessionId));
        }
        if (foot.getChildCount() > 0) body.addView(foot, Ui.lpMatchWrap());
        card.addView(body, new MaterialCardView.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        return card;
    }

    private void dismissTask(String id) {
        JSONObject m = new JSONObject();
        try {
            m.put("type", "task_dismiss");
            m.put("id", id);
        } catch (Exception ignored) {}
        host.send(m);
    }

    private void runOne(String id) {
        JSONObject m = new JSONObject();
        try {
            m.put("type", "task_run");
            m.put("ids", new JSONArray().put(id));
        } catch (Exception ignored) {}
        host.send(m);
    }

    private void confirmTask(String id) {
        JSONObject m = new JSONObject();
        try {
            m.put("type", "task_confirm");
            m.put("id", id);
        } catch (Exception ignored) {}
        host.send(m);
    }

    private void editQueued(JSONObject t) {
        composer.setText(t.optString("text", ""));
        composer.setSelection(composer.getText().length());
        String cwd = t.optString("cwd", "");
        if (!cwd.isEmpty()) {
            selectedCwd = cwd;
            int idx = targetCwds.indexOf(cwd);
            if (idx >= 0) targetSpinner.setSelection(idx);
        }
        dismissTask(t.optString("id", ""));
        host.toast("已取回输入框，可直接编辑后再派发");
    }

    private void showForkDialog(JSONObject t) {
        Ui.Field forkField = Ui.field(ctx, "输入新的需求（会 fork 新会话带上原对话历史）", 14, false);
        EditText input = forkField.edit;
        input.setMinLines(3);
        input.setMaxLines(6);
        input.setGravity(Gravity.TOP | Gravity.START);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE);
        LinearLayout box = Ui.column(ctx);
        box.setPadding(Ui.dp(ctx, 22), Ui.dp(ctx, 8), Ui.dp(ctx, 22), 0);
        TextView orig = Ui.text(ctx, "原需求参考：" + t.optString("text", ""), 12, Ui.MUTED);
        orig.setMaxLines(3);
        orig.setEllipsize(TextUtils.TruncateAt.END);
        box.addView(orig);
        LinearLayout.LayoutParams ilp = Ui.lpMatchWrap();
        ilp.topMargin = Ui.dp(ctx, 12);
        box.addView(forkField.til, ilp);

        AlertDialog dlg = new MaterialAlertDialogBuilder(ctx)
                .setTitle("继续对话（fork 新会话）")
                .setView(box)
                .setPositiveButton("开始", null)
                .setNegativeButton("取消", null)
                .create();
        dlg.setOnShowListener(d -> dlg.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v -> {
            String text = input.getText().toString().trim();
            if (text.isEmpty()) {
                host.toast("请输入新的需求");
                return;
            }
            final int reqId = ++forkReqSeq;
            pendingForkReqId = reqId;
            JSONObject m = new JSONObject();
            try {
                m.put("type", "task_fork");
                m.put("id", t.optString("id", ""));
                m.put("text", text);
                m.put("reqId", reqId);
            } catch (Exception ignored) {}
            host.send(m);
            dlg.dismiss();
            busyDlg = Ui.showBusy(ctx, "正在 Fork 新会话，请稍候…");
            busyTimeout = () -> {
                if (pendingForkReqId != reqId) return;
                pendingForkReqId = 0;
                dismissForkBusy();
                host.toast("Fork 超时：电脑端没有响应，请稍后重试");
            };
            ui.postDelayed(busyTimeout, 30000);
        }));
        dlg.show();
    }

    private void dismissForkBusy() {
        if (busyTimeout != null) {
            ui.removeCallbacks(busyTimeout);
            busyTimeout = null;
        }
        if (busyDlg != null) {
            try { busyDlg.dismiss(); } catch (Exception ignored) {}
            busyDlg = null;
        }
    }

    /** MainActivity 分发 task_forked 回包：关闭加载框并提示成功/失败。 */
    void onTaskForked(JSONObject msg) {
        int reqId = msg.optInt("reqId", 0);
        if (pendingForkReqId == 0 || reqId != pendingForkReqId) return;
        pendingForkReqId = 0;
        dismissForkBusy();
        if (msg.optBoolean("ok", false)) {
            host.toast("已 Fork 新会话（带原对话历史）");
        } else {
            String err = Ui.str(msg, "error");
            host.toast(err.isEmpty() ? "继续对话失败" : err);
        }
    }

    /** 按需下采样解码（缩略图 320px / 大图预览 2000px），避免多张 1272×2800 原图把内存吃爆。 */
    private static Bitmap decodeSampled(byte[] bytes, int maxDim) {
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(bytes, 0, bytes.length, bounds);
        int sample = 1;
        int max = Math.max(bounds.outWidth, bounds.outHeight);
        while (max / sample > maxDim * 2 && sample < 16) sample *= 2;
        BitmapFactory.Options opts = new BitmapFactory.Options();
        opts.inSampleSize = sample;
        return BitmapFactory.decodeByteArray(bytes, 0, bytes.length, opts);
    }

    private interface ImgCb {
        void onResult(Bitmap bmp);
    }

    private void loadBitmap(String url, int maxDim, ImgCb cb) {
        final String key = url + "#" + maxDim;
        Bitmap cached = IMG_CACHE.get(key);
        if (cached != null) {
            cb.onResult(cached);
            return;
        }
        io.execute(() -> {
            byte[] bytes = Api.fetchBytes(url, 16 * 1024 * 1024);
            Bitmap bmp = bytes == null ? null : decodeSampled(bytes, maxDim);
            if (bmp != null) IMG_CACHE.put(key, bmp);
            final Bitmap result = bmp;
            ui.post(() -> cb.onResult(result));
        });
    }

    private void loadImage(String url, ImageView iv, int maxDim) {
        final String key = url + "#" + maxDim;
        iv.setTag(key);
        loadBitmap(url, maxDim, bmp -> {
            if (bmp != null && key.equals(iv.getTag()) && !bmp.isRecycled()) iv.setImageBitmap(bmp);
        });
    }

    private void showImageDialog(String name, String url) {
        final Dialog dlg = new Dialog(ctx);
        dlg.requestWindowFeature(Window.FEATURE_NO_TITLE);
        LinearLayout root = Ui.column(ctx);
        root.setBackgroundColor(0xFF0B0C0E);

        // 顶部栏：文件名 + 保存 + 关闭（和 app 深色风格一致，不用系统灰色 AlertDialog 壳）
        LinearLayout top = Ui.row(ctx);
        top.setBackgroundColor(0xFF111318);
        top.setPadding(Ui.dp(ctx, 14), Ui.dp(ctx, 9), Ui.dp(ctx, 8), Ui.dp(ctx, 9));
        TextView title = Ui.text(ctx, name == null ? "图片预览" : name, 13, Ui.TEXT);
        title.setSingleLine(true);
        title.setEllipsize(TextUtils.TruncateAt.MIDDLE);
        top.addView(title, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        Button saveBtn = Ui.smallButton(ctx, "保存到相册", Ui.TEXT);
        LinearLayout.LayoutParams slp = Ui.lpWrapWrap();
        slp.leftMargin = Ui.dp(ctx, 8);
        top.addView(saveBtn, slp);
        Button closeBtn = Ui.smallButton(ctx, "关闭", Ui.TEXT);
        LinearLayout.LayoutParams clp = Ui.lpWrapWrap();
        clp.leftMargin = Ui.dp(ctx, 6);
        top.addView(closeBtn, clp);
        saveBtn.setOnClickListener(v -> saveImageToGallery(url, name));
        closeBtn.setOnClickListener(v -> dlg.dismiss());
        root.addView(top, Ui.lpMatchWrap());

        // 图片区域：纯黑底 + 可双指缩放/双击放大/拖动查看
        FrameLayout stage = new FrameLayout(ctx);
        stage.setBackgroundColor(0xFF000000);
        ZoomImageView iv = new ZoomImageView(ctx);
        stage.addView(iv, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        TextView tip = Ui.text(ctx, "加载中…", 12, Ui.MUTED);
        tip.setGravity(Gravity.CENTER);
        stage.addView(tip, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        root.addView(stage, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));

        TextView hint = Ui.text(ctx, "双指缩放 · 双击放大 / 还原 · 放大后拖动查看", 11, Ui.DIM);
        hint.setGravity(Gravity.CENTER);
        hint.setPadding(0, Ui.dp(ctx, 7), 0, Ui.dp(ctx, 9));
        hint.setBackgroundColor(0xFF0B0C0E);
        root.addView(hint, Ui.lpMatchWrap());

        dlg.setContentView(root);
        Window win = dlg.getWindow();
        if (win != null) {
            win.setBackgroundDrawable(new ColorDrawable(0xFF0B0C0E));
            win.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
            try {
                win.setStatusBarColor(0xFF0B0C0E);
                win.setNavigationBarColor(0xFF0B0C0E);
            } catch (Exception ignored) {}
        }
        dlg.setOnShowListener(d -> {
            Window w = dlg.getWindow();
            if (w != null) {
                w.setLayout(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT);
            }
        });
        dlg.show();
        loadBitmap(url, 2000, bmp -> {
            if (bmp == null) {
                tip.setText("图片加载失败");
                return;
            }
            tip.setVisibility(View.GONE);
            iv.setImageBitmap(bmp);
        });
    }

    /** 把验收证据图片保存到手机相册（Android 10+ 走 MediaStore，不需要额外权限）。 */
    private void saveImageToGallery(String url, String name) {
        io.execute(() -> {
            byte[] bytes = Api.fetchBytes(url, 16 * 1024 * 1024);
            Bitmap bmp = bytes == null ? null : decodeSampled(bytes, 3000);
            if (bmp == null) {
                ui.post(() -> host.toast("图片加载失败，无法保存"));
                return;
            }
            String result;
            try {
                if (android.os.Build.VERSION.SDK_INT >= 29) {
                    android.content.ContentValues v = new android.content.ContentValues();
                    String safe = name == null ? "evidence.png" : name.replaceAll("[\\\\/:*?\"<>|]", "_");
                    if (!safe.toLowerCase(Locale.US).endsWith(".png") && !safe.toLowerCase(Locale.US).endsWith(".jpg")) safe += ".png";
                    v.put(android.provider.MediaStore.Images.Media.DISPLAY_NAME, safe);
                    v.put(android.provider.MediaStore.Images.Media.MIME_TYPE, "image/png");
                    v.put(android.provider.MediaStore.Images.Media.RELATIVE_PATH, android.os.Environment.DIRECTORY_PICTURES + "/Workstation");
                    android.net.Uri uri = ctx.getContentResolver().insert(android.provider.MediaStore.Images.Media.EXTERNAL_CONTENT_URI, v);
                    if (uri == null) throw new Exception("insert failed");
                    java.io.OutputStream os = ctx.getContentResolver().openOutputStream(uri);
                    bmp.compress(Bitmap.CompressFormat.PNG, 100, os);
                    os.flush();
                    os.close();
                    result = "已保存到相册：Pictures/Workstation/" + safe;
                } else {
                    result = "Android 10 以下请直接截屏保存";
                }
            } catch (Exception e) {
                result = "保存失败：" + (e.getMessage() == null ? "未知错误" : e.getMessage());
            }
            final String msg = result;
            ui.post(() -> host.toast(msg));
        });
    }

    private void previewEvidenceText(String taskId, String name) {
        String url = host.evidenceUrl(taskId, name);
        io.execute(() -> {
            String text = Api.fetchString(url);
            ui.post(() -> {
                if (text == null) {
                    host.toast("读取证据失败：" + name);
                    return;
                }
                TextView tv = Ui.text(ctx, text, 12, Ui.BODY);
                tv.setTextIsSelectable(true);
                tv.setTypeface(Typeface.MONOSPACE);
                tv.setLineSpacing(Ui.dp(ctx, 3), 1f);
                ScrollView sv = new ScrollView(ctx);
                sv.setBackgroundColor(Ui.PANEL);
                int pad = Ui.dp(ctx, 14);
                tv.setPadding(pad, pad, pad, pad);
                sv.addView(tv, new ScrollView.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
                new MaterialAlertDialogBuilder(ctx)
                        .setTitle(name)
                        .setView(sv)
                        .setPositiveButton("关闭", null)
                        .show();
            });
        });
    }
}
