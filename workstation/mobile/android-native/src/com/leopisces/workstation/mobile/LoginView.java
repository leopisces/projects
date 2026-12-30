package com.leopisces.workstation.mobile;

import android.content.Context;
import android.graphics.Typeface;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.inputmethod.EditorInfo;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

/** 原生登录页：只填访问密码（默认服务器 workstation.yaowoo.top；高级里可改服务器地址）。 */
final class LoginView {
    interface Host {
        void onLoginSubmit(String baseRaw, String password);
        String savedBase();
    }

    private final Context ctx;
    private final Host host;
    final LinearLayout root;
    private final EditText passwordInput;
    private final EditText serverInput;
    private final LinearLayout advancedBox;
    private final TextView errorText;
    private final Button connectButton;
    private boolean busy = false;

    LoginView(Context ctx, Host host) {
        this.ctx = ctx;
        this.host = host;
        root = Ui.column(ctx);
        root.setBackgroundColor(Ui.BG);
        root.setGravity(Gravity.CENTER_HORIZONTAL);
        root.setPadding(Ui.dp(ctx, 22), Ui.dp(ctx, 48), Ui.dp(ctx, 22), Ui.dp(ctx, 24));

        ScrollView scroll = new ScrollView(ctx);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(Ui.BG);
        LinearLayout col = Ui.column(ctx);
        col.setPadding(Ui.dp(ctx, 2), Ui.dp(ctx, 32), Ui.dp(ctx, 2), Ui.dp(ctx, 24));
        scroll.addView(col, new ScrollView.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        TextView logo = Ui.bold(ctx, "W", 24, 0xFFFFFFFF);
        logo.setGravity(Gravity.CENTER);
        logo.setBackground(Ui.rounded(Ui.ACCENT, 0, 12, ctx));
        LinearLayout.LayoutParams logoLp = new LinearLayout.LayoutParams(Ui.dp(ctx, 48), Ui.dp(ctx, 48));
        logoLp.bottomMargin = Ui.dp(ctx, 16);
        col.addView(logo, logoLp);

        col.addView(Ui.bold(ctx, "工作台", 22, Ui.TEXT));
        TextView sub = Ui.text(ctx, "原生 Android 客户端 · 提交需求 / 验收确认 / 实时会话终端", 12.5f, Ui.MUTED);
        LinearLayout.LayoutParams subLp = Ui.lpMatchWrap();
        subLp.topMargin = Ui.dp(ctx, 6);
        col.addView(sub, subLp);

        TextView pwdLabel = Ui.text(ctx, "访问密码", 12, Ui.MUTED);
        LinearLayout.LayoutParams llp = Ui.lpMatchWrap();
        llp.topMargin = Ui.dp(ctx, 26);
        llp.bottomMargin = Ui.dp(ctx, 6);
        col.addView(pwdLabel, llp);

        passwordInput = Ui.input(ctx, "访问密码（电脑端「手机访问」里设置的）", 15, false);
        passwordInput.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        passwordInput.setImeOptions(EditorInfo.IME_ACTION_DONE);
        passwordInput.setOnEditorActionListener((v, actionId, event) -> {
            if (actionId == EditorInfo.IME_ACTION_DONE) {
                submit();
                return true;
            }
            return false;
        });
        col.addView(passwordInput, Ui.lpMatchWrap());

        errorText = Ui.text(ctx, "", 12, Ui.DANGER);
        errorText.setVisibility(View.GONE);
        LinearLayout.LayoutParams errLp = Ui.lpMatchWrap();
        errLp.topMargin = Ui.dp(ctx, 10);
        col.addView(errorText, errLp);

        connectButton = Ui.primaryButton(ctx, "连接");
        connectButton.setTextSize(15);
        LinearLayout.LayoutParams btnLp = Ui.lpMatchWrap();
        btnLp.topMargin = Ui.dp(ctx, 18);
        connectButton.setLayoutParams(btnLp);
        connectButton.setOnClickListener(v -> submit());
        col.addView(connectButton);

        TextView advToggle = Ui.text(ctx, "高级设置（服务器地址）", 12.5f, Ui.ACCENT);
        advToggle.setGravity(Gravity.CENTER);
        advToggle.setPadding(Ui.dp(ctx, 8), Ui.dp(ctx, 14), Ui.dp(ctx, 8), Ui.dp(ctx, 8));
        col.addView(advToggle);

        advancedBox = Ui.column(ctx);
        advancedBox.setVisibility(View.GONE);
        advancedBox.addView(Ui.text(ctx, "服务器地址（默认已填好，一般不用改）", 12, Ui.MUTED));
        serverInput = Ui.input(ctx, Api.DEFAULT_SERVER, 13, true);
        serverInput.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        serverInput.setText(Api.DEFAULT_SERVER);
        LinearLayout.LayoutParams slp = Ui.lpMatchWrap();
        slp.topMargin = Ui.dp(ctx, 6);
        advancedBox.addView(serverInput, slp);
        col.addView(advancedBox);

        TextView tip = Ui.text(ctx,
                "默认连接 workstation.yaowoo.top，验证通过后自动换取访问令牌并记住，下次不用再输密码。\n所有页面 / 接口 / WebSocket 都需要授权；" +
                        "本应用为原生 Android 界面（非 WebView 套壳）。",
                11.5f, Ui.DIM);
        LinearLayout.LayoutParams tipLp = Ui.lpMatchWrap();
        tipLp.topMargin = Ui.dp(ctx, 14);
        col.addView(tip, tipLp);

        advToggle.setOnClickListener(v -> advancedBox.setVisibility(advancedBox.getVisibility() == View.VISIBLE ? View.GONE : View.VISIBLE));

        root.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    }

    void show(String base, String error) {
        busy = false;
        errorText.setVisibility(View.GONE);
        passwordInput.setText("");
        passwordInput.setEnabled(true);
        serverInput.setEnabled(true);
        connectButton.setEnabled(true);
        connectButton.setText("连接");
        String b = base == null || base.isEmpty() ? Api.DEFAULT_SERVER : base;
        serverInput.setText(b);
        advancedBox.setVisibility(View.VISIBLE);
        if (error != null && !error.isEmpty()) {
            errorText.setText(error);
            errorText.setVisibility(View.VISIBLE);
        }
        passwordInput.requestFocus();
    }

    void setBusy(boolean b, String label) {
        busy = b;
        passwordInput.setEnabled(!b);
        serverInput.setEnabled(!b);
        connectButton.setEnabled(!b);
        connectButton.setText(b ? (label == null ? "请稍候…" : label) : "连接");
    }

    private void submit() {
        if (busy) return;
        String pwd = passwordInput.getText().toString().trim();
        if (pwd.isEmpty()) {
            errorText.setText("请输入访问密码");
            errorText.setVisibility(View.VISIBLE);
            return;
        }
        String base = Api.normalizeBase(serverInput.getText().toString().trim());
        if (base == null) {
            errorText.setText("服务器地址不正确（默认 " + Api.DEFAULT_SERVER + "）");
            errorText.setVisibility(View.VISIBLE);
            return;
        }
        setBusy(true, "验证中…");
        host.onLoginSubmit(base, pwd);
    }

    void showError(String msg) {
        setBusy(false, null);
        errorText.setText(msg == null ? "登录失败" : msg);
        errorText.setVisibility(View.VISIBLE);
    }
}
