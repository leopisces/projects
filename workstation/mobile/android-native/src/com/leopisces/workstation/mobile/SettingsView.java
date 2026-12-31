package com.leopisces.workstation.mobile;

import android.content.Context;
import android.graphics.Typeface;
import android.text.InputType;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import com.google.android.material.card.MaterialCardView;
import com.google.android.material.materialswitch.MaterialSwitch;

import org.json.JSONArray;
import org.json.JSONObject;

/** 设置页：服务器 / 登录状态 / 任务调度配置（并发上限、自动执行、扫描间隔）/ 远程访问状态。 */
final class SettingsView {
    interface Host {
        AppState state();
        void onSwitchServer();
        void onReconnect();
        void onSaveTaskSettings(Integer maxConcurrent, Boolean autoRun, Integer intervalMinutes);
        void onRequestRemoteStatus();
        void toast(String msg);
    }

    private final Context ctx;
    private final Host host;
    final ScrollView root;
    private final LinearLayout col;
    private final TextView serverInfo;
    private final TextView connInfo;
    private final TextView remoteInfo;
    private final EditText maxInput;
    private final EditText intervalInput;
    private final MaterialSwitch autoSwitch;
    private final TextView taskCfgHint;

    SettingsView(Context ctx, Host host) {
        this.ctx = ctx;
        this.host = host;
        root = new ScrollView(ctx);
        root.setBackgroundColor(Ui.BG);
        root.setFillViewport(true);
        col = Ui.column(ctx);
        col.setPadding(Ui.dp(ctx, 14), Ui.dp(ctx, 10), Ui.dp(ctx, 14), Ui.dp(ctx, 28));
        root.addView(col, new ScrollView.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        LinearLayout head = Ui.row(ctx);
        head.setPadding(Ui.dp(ctx, 2), Ui.dp(ctx, 4), Ui.dp(ctx, 2), Ui.dp(ctx, 12));
        head.addView(Ui.bold(ctx, "设置", 16f, Ui.TEXT));
        head.addView(new View(ctx), new LinearLayout.LayoutParams(0, 1, 1));
        head.addView(Ui.text(ctx, "v" + MainActivity.APP_VERSION, 10f, Ui.DIM));
        col.addView(head, Ui.lpMatchWrap());

        // 连接 / 账号
        LinearLayout card1 = card();
        card1.addView(Ui.bold(ctx, "服务器与授权", 12.5f, Ui.TEXT));
        serverInfo = Ui.text(ctx, "", 10.5f, Ui.BODY);
        serverInfo.setPadding(0, Ui.dp(ctx, 6), 0, 0);
        card1.addView(serverInfo);
        connInfo = Ui.text(ctx, "", 10.5f, Ui.MUTED);
        connInfo.setPadding(0, Ui.dp(ctx, 4), 0, 0);
        card1.addView(connInfo);
        LinearLayout row1 = Ui.row(ctx);
        Button switchBtn = Ui.ghostButton(ctx, "切换服务器 / 重新登录");
        switchBtn.setOnClickListener(v -> host.onSwitchServer());
        row1.addView(switchBtn);
        Button reconnectBtn = Ui.ghostButton(ctx, "重新连接");
        LinearLayout.LayoutParams rlp = Ui.lpWrapWrap();
        rlp.leftMargin = Ui.dp(ctx, 8);
        row1.addView(reconnectBtn, rlp);
        reconnectBtn.setOnClickListener(v -> host.onReconnect());
        LinearLayout.LayoutParams rowLp = Ui.lpMatchWrap();
        rowLp.topMargin = Ui.dp(ctx, 10);
        card1.addView(row1, rowLp);


        // 任务调度配置
        LinearLayout card2 = card();
        card2.addView(Ui.bold(ctx, "需求调度配置", 12.5f, Ui.TEXT));

        LinearLayout rowMax = Ui.row(ctx);
        Ui.Field maxField = Ui.field(ctx, "并发上限（1~99 条）", 14, true);
        maxInput = maxField.edit;
        maxInput.setInputType(InputType.TYPE_CLASS_NUMBER);
        maxInput.setSingleLine(true);
        rowMax.addView(maxField.til, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        Button saveMax = Ui.smallButton(ctx, "保存", Ui.TEXT);
        saveMax.setMinHeight(Ui.dp(ctx, 44));
        saveMax.setMinimumHeight(Ui.dp(ctx, 44));
        LinearLayout.LayoutParams slp = Ui.lpWrapWrap();
        slp.leftMargin = Ui.dp(ctx, 8);
        rowMax.addView(saveMax, slp);
        saveMax.setOnClickListener(v -> saveMax());
        LinearLayout.LayoutParams rmLp = Ui.lpMatchWrap();
        rmLp.topMargin = Ui.dp(ctx, 10);
        card2.addView(rowMax, rmLp);

        LinearLayout rowAuto = Ui.row(ctx);
        TextView autoLabel = Ui.text(ctx, "自动执行暂存队列", 13, Ui.BODY);
        rowAuto.addView(autoLabel, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        autoSwitch = new MaterialSwitch(ctx);
        autoSwitch.setOnCheckedChangeListener((buttonView, isChecked) -> {
            host.onSaveTaskSettings(null, isChecked, null);
        });
        rowAuto.addView(autoSwitch);
        LinearLayout.LayoutParams autoLp = Ui.lpMatchWrap();
        autoLp.topMargin = Ui.dp(ctx, 12);
        card2.addView(rowAuto, autoLp);

        LinearLayout rowInterval = Ui.row(ctx);
        Ui.Field intervalField = Ui.field(ctx, "扫描间隔（分钟，1~1440）", 14, true);
        intervalInput = intervalField.edit;
        intervalInput.setInputType(InputType.TYPE_CLASS_NUMBER);
        intervalInput.setSingleLine(true);
        rowInterval.addView(intervalField.til, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        Button saveInterval = Ui.smallButton(ctx, "保存", Ui.TEXT);
        saveInterval.setMinHeight(Ui.dp(ctx, 44));
        saveInterval.setMinimumHeight(Ui.dp(ctx, 44));
        LinearLayout.LayoutParams silp = Ui.lpWrapWrap();
        silp.leftMargin = Ui.dp(ctx, 8);
        rowInterval.addView(saveInterval, silp);
        saveInterval.setOnClickListener(v -> saveInterval());
        LinearLayout.LayoutParams riLp = Ui.lpMatchWrap();
        riLp.topMargin = Ui.dp(ctx, 10);
        card2.addView(rowInterval, riLp);

        taskCfgHint = Ui.text(ctx, "", 11f, Ui.DIM);
        taskCfgHint.setPadding(0, Ui.dp(ctx, 8), 0, 0);
        card2.addView(taskCfgHint);


        // 远程访问
        LinearLayout card3 = card();
        card3.addView(Ui.bold(ctx, "手机访问（电脑端服务）", 12.5f, Ui.TEXT));
        remoteInfo = Ui.text(ctx, "", 10.5f, Ui.BODY);
        remoteInfo.setPadding(0, Ui.dp(ctx, 8), 0, 0);
        card3.addView(remoteInfo);
        Button refreshRemote = Ui.smallButton(ctx, "刷新状态", Ui.TEXT);
        LinearLayout.LayoutParams rrlp = Ui.lpWrapWrap();
        rrlp.topMargin = Ui.dp(ctx, 10);
        card3.addView(refreshRemote, rrlp);
        refreshRemote.setOnClickListener(v -> host.onRequestRemoteStatus());


        LinearLayout card4 = card();
        card4.addView(Ui.bold(ctx, "关于", 12.5f, Ui.TEXT));
        TextView about = Ui.text(ctx, "工作台 · 原生 Android 客户端（自绘终端 / 原生控件，不使用 WebView）\n版本 v" + MainActivity.APP_VERSION, 10.5f, Ui.MUTED);
        about.setPadding(0, Ui.dp(ctx, 6), 0, 0);
        card4.addView(about);

        refresh();
    }

    private LinearLayout card() {
        LinearLayout c = Ui.column(ctx);
        c.setPadding(Ui.dp(ctx, 14), Ui.dp(ctx, 14), Ui.dp(ctx, 14), Ui.dp(ctx, 14));
        MaterialCardView mc = Ui.card(ctx);
        mc.addView(c, new MaterialCardView.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        LinearLayout.LayoutParams lp = Ui.lpMatchWrap();
        lp.bottomMargin = Ui.dp(ctx, 12);
        mc.setLayoutParams(lp);
        col.addView(mc);
        return c;
    }

    private void saveMax() {
        int n;
        try {
            n = Integer.parseInt(maxInput.getText().toString().trim());
        } catch (Exception e) {
            n = -1;
        }
        if (n < 1 || n > 99) {
            host.toast("并发上限需为 1~99 的整数");
            maxInput.setText(String.valueOf(host.state().taskMax));
            return;
        }
        host.onSaveTaskSettings(n, null, null);
    }

    private void saveInterval() {
        int m;
        try {
            m = Integer.parseInt(intervalInput.getText().toString().trim());
        } catch (Exception e) {
            m = -1;
        }
        if (m < 1 || m > 1440) {
            host.toast("扫描间隔需为 1~1440 分钟");
            intervalInput.setText(String.valueOf(Math.max(1, host.state().autoRunIntervalMs / 60000)));
            return;
        }
        host.onSaveTaskSettings(null, null, m);
    }

    void refresh() {
        AppState s = host.state();
        serverInfo.setText("服务器：" + (s.baseUrl.isEmpty() ? Api.DEFAULT_SERVER : s.baseUrl)
                + "\n访问令牌：" + Ui.maskToken(s.token) + "（已保存）");
        connInfo.setText(s.connected ? "● 已连接（WebSocket 实时同步）" : ("○ 未连接" + (s.connError.isEmpty() ? "" : "：" + s.connError)));
        connInfo.setTextColor(s.connected ? Ui.RUN : Ui.WARN);

        String maxStr = String.valueOf(s.taskMax);
        if (!maxInput.hasFocus() && !maxStr.equals(maxInput.getText().toString().trim())) maxInput.setText(maxStr);
        int intervalMin = Math.max(1, Math.round(s.autoRunIntervalMs / 60000f));
        String intStr = String.valueOf(intervalMin);
        if (!intervalInput.hasFocus() && !intStr.equals(intervalInput.getText().toString().trim())) intervalInput.setText(intStr);
        autoSwitch.setChecked(s.autoRun);
        StringBuilder hint = new StringBuilder();
        hint.append("当前并发上限 ").append(s.taskMax).append(" 条 · 自动执行").append(s.autoRun ? "已开启" : "已关闭");
        if (s.autoRun) {
            hint.append(" · 每 ").append(intervalMin).append(" 分钟扫描");
            if (s.autoRunNextAt != null && !s.autoRunNextAt.isEmpty()) {
                hint.append(" · 下次 ").append(fmtClock(s.autoRunNextAt));
            }
        }
        taskCfgHint.setText(hint.toString());

        try {
            JSONObject r = s.remote;
            if (r == null || r.length() == 0) {
                remoteInfo.setText("尚未获取到远端状态");
            } else {
                boolean enabled = r.optBoolean("enabled", false);
                boolean hasPw = r.optBoolean("hasPassword", false);
                int actualPort = r.optInt("actualPort", 0);
                String pub = r.optString("publicUrl", "");
                String err = r.optString("error", "");
                StringBuilder sb = new StringBuilder();
                sb.append("远程访问：").append(enabled ? ("已开启" + (actualPort > 0 ? " · 端口 " + actualPort : "")) : "未开启");
                sb.append("\n访问密码：").append(hasPw ? "已设置（手机只需输密码）" : "未设置");
                sb.append("\n公网地址：").append(pub.isEmpty() ? "未配置" : pub);
                if (!err.isEmpty()) sb.append("\n错误：").append(err);
                JSONArray lan = r.optJSONArray("lanUrls");
                if (lan != null && lan.length() > 0) {
                    sb.append("\n局域网地址：");
                    for (int i = 0; i < Math.min(3, lan.length()); i++) {
                        JSONObject o = lan.optJSONObject(i);
                        if (o != null) sb.append("\n  ").append(o.optString("url", ""));
                    }
                }
                remoteInfo.setText(sb.toString());
            }
        } catch (Exception e) {
            remoteInfo.setText("远端状态解析失败");
        }
    }

    private String fmtClock(String iso) {
        try {
            java.text.SimpleDateFormat in = new java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", java.util.Locale.US);
            java.util.Date d = in.parse(iso.substring(0, Math.min(19, iso.length())));
            java.text.SimpleDateFormat out = new java.text.SimpleDateFormat("HH:mm", java.util.Locale.US);
            return out.format(d);
        } catch (Exception e) {
            return "";
        }
    }
}
