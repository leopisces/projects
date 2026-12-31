package com.leopisces.workstation.mobile;

import android.content.Context;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.text.TextUtils;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;

/** 原生 UI 的配色 / 尺寸 / 控件工厂（全原生 View，无 WebView / 无 AndroidX）。 */
final class Ui {
    static final int BG = Color.parseColor("#111214");
    static final int PANEL = Color.parseColor("#1b1c20");
    static final int RAISED = Color.parseColor("#232428");
    static final int INPUT = Color.parseColor("#131417");
    static final int LINE = Color.parseColor("#2e3037");
    static final int LINE_STRONG = Color.parseColor("#3a3c43");
    static final int TEXT = Color.parseColor("#f2f3f5");
    static final int BODY = Color.parseColor("#d4d5d9");
    static final int MUTED = Color.parseColor("#8b8d94");
    static final int DIM = Color.parseColor("#64666d");
    static final int ACCENT = Color.parseColor("#4a8df8");
    static final int RUN = Color.parseColor("#4cc9b0");
    static final int WARN = Color.parseColor("#e3b341");
    static final int DANGER = Color.parseColor("#e2757e");
    static final int REVIEW = Color.parseColor("#a78bfa");
    static final int REVIEW_HI = Color.parseColor("#c9b2ff");
    static final int MAGENTA = Color.parseColor("#c586c0");
    static final int ACCENT_SOFT = Color.parseColor("#223044");
    static final int REVIEW_SOFT = Color.parseColor("#2a2440");

    private Ui() {}

    static int dp(Context c, float v) {
        return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, c.getResources().getDisplayMetrics()));
    }

    static float sp(Context c, float v) {
        return TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, v, c.getResources().getDisplayMetrics());
    }

    static GradientDrawable rounded(int fill, int stroke, float radiusDp, Context c) {
        GradientDrawable d = new GradientDrawable();
        d.setColor(fill);
        d.setCornerRadius(dp(c, radiusDp));
        if (stroke != 0) d.setStroke(Math.max(1, dp(c, 1)), stroke);
        return d;
    }

    static GradientDrawable pill(int fill, int stroke, Context c) {
        return rounded(fill, stroke, 999, c);
    }

    static TextView text(Context c, CharSequence t, float sp, int color) {
        TextView tv = new TextView(c);
        tv.setText(t);
        tv.setTextSize(sp);
        tv.setTextColor(color);
        tv.setLineSpacing(dp(c, 2), 1.0f);
        return tv;
    }

    static TextView bold(Context c, CharSequence t, float sp, int color) {
        TextView tv = text(c, t, sp, color);
        tv.setTypeface(Typeface.DEFAULT_BOLD);
        return tv;
    }

    static EditText input(Context c, String hint, float sp, boolean mono) {
        EditText et = new EditText(c);
        et.setHint(hint);
        et.setHintTextColor(DIM);
        et.setTextColor(TEXT);
        et.setTextSize(sp);
        et.setBackground(rounded(INPUT, LINE, 8, c));
        et.setPadding(dp(c, 10), dp(c, 7), dp(c, 10), dp(c, 7));
        if (mono) et.setTypeface(Typeface.MONOSPACE);
        et.setTextCursorDrawable(null);
        return et;
    }

    static Button button(Context c, String label, int fill, int textColor, float sp) {
        Button b = new Button(c);
        b.setText(label);
        b.setAllCaps(false);
        b.setTextColor(textColor);
        b.setTextSize(sp);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setBackground(rounded(fill, fill == PANEL || fill == RAISED ? LINE_STRONG : 0, 8, c));
        b.setPadding(dp(c, 10), dp(c, 6), dp(c, 10), dp(c, 6));
        b.setMinHeight(dp(c, 32));
        b.setMinimumHeight(dp(c, 32));
        b.setStateListAnimator(null);
        return b;
    }

    static Button primaryButton(Context c, String label) {
        return button(c, label, ACCENT, Color.WHITE, 12f);
    }

    static Button ghostButton(Context c, String label) {
        return button(c, label, RAISED, TEXT, 11f);
    }

    static Button smallButton(Context c, String label, int textColor) {
        Button b = button(c, label, RAISED, textColor, 10.5f);
        b.setPadding(dp(c, 8), dp(c, 4), dp(c, 8), dp(c, 4));
        b.setMinHeight(dp(c, 28));
        b.setMinimumHeight(dp(c, 28));
        return b;
    }

    static View divider(Context c, int color) {
        View v = new View(c);
        v.setBackgroundColor(color);
        v.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, Math.max(1, dp(c, 1))));
        return v;
    }

    static View spacer(Context c, int heightDp) {
        View v = new View(c);
        v.setLayoutParams(new LinearLayout.LayoutParams(1, dp(c, heightDp)));
        return v;
    }

    static LinearLayout row(Context c) {
        LinearLayout l = new LinearLayout(c);
        l.setOrientation(LinearLayout.HORIZONTAL);
        l.setGravity(Gravity.CENTER_VERTICAL);
        return l;
    }

    static LinearLayout column(Context c) {
        LinearLayout l = new LinearLayout(c);
        l.setOrientation(LinearLayout.VERTICAL);
        return l;
    }

    static LinearLayout.LayoutParams lp(int w, int h) {
        return new LinearLayout.LayoutParams(w, h);
    }

    static LinearLayout.LayoutParams lpWeight(float weight) {
        return new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, weight);
    }

    static LinearLayout.LayoutParams lpMatchWrap() {
        return new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
    }

    static LinearLayout.LayoutParams lpWrapWrap() {
        return new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
    }

    static void margins(View v, int l, int t, int r, int b) {
        ViewGroup.LayoutParams raw = v.getLayoutParams();
        LinearLayout.LayoutParams lp = raw instanceof LinearLayout.LayoutParams
                ? (LinearLayout.LayoutParams) raw
                : new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        Context c = v.getContext();
        lp.setMargins(dp(c, l), dp(c, t), dp(c, r), dp(c, b));
        v.setLayoutParams(lp);
    }

    static String shortDir(String p) {
        if (TextUtils.isEmpty(p)) return "";
        String[] parts = p.replaceAll("[\\\\/]+$", "").split("[\\\\/]");
        if (parts.length <= 2) return p;
        return "…\\" + parts[parts.length - 2] + "\\" + parts[parts.length - 1];
    }

    /** Android org.json 的 optString 对 JSON null 会返回字符串 "null"，统一转成空串。 */
    static String str(org.json.JSONObject o, String key) {
        if (o == null || !o.has(key) || o.isNull(key)) return "";
        String v = o.optString(key, "");
        return v == null || "null".equals(v) ? "" : v;
    }

    static String maskToken(String token) {
        if (token == null || token.isEmpty()) return "";
        if (token.length() <= 8) return token;
        return token.substring(0, 4) + "…" + token.substring(token.length() - 4);
    }
}
