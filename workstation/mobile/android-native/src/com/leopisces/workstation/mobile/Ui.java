package com.leopisces.workstation.mobile;

import android.content.Context;
import android.content.res.ColorStateList;
import android.graphics.Typeface;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.graphics.drawable.StateListDrawable;
import android.text.TextUtils;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;

import androidx.appcompat.app.AlertDialog;

import com.google.android.material.button.MaterialButton;
import com.google.android.material.card.MaterialCardView;
import com.google.android.material.dialog.MaterialAlertDialogBuilder;
import com.google.android.material.textfield.TextInputEditText;
import com.google.android.material.textfield.TextInputLayout;

/** UI 设计系统：Material 3 组件（MaterialButton / MaterialCardView / TextInputLayout / MaterialAlertDialog）+ 少量自绘终端所需背景。 */
final class Ui {
    // 静默控制台：深墨蓝黑表面 + 信号蓝主色 + 青绿状态色（Material 3 深色主题角色）
    static final int BG = 0xFF0C0F14;
    static final int HEADER = 0xFF10141A;
    static final int PANEL = 0xFF171C24;
    static final int RAISED = 0xFF212834;
    static final int INPUT = 0xFF11151C;
    static final int LINE = 0xFF2B3340;
    static final int LINE_STRONG = 0xFF3B4658;
    static final int TEXT = 0xFFF3F6FA;
    static final int BODY = 0xFFCED6E2;
    static final int MUTED = 0xFF94A0B2;
    static final int DIM = 0xFF667080;
    static final int ACCENT = 0xFF6AA9FF;
    static final int ACCENT_BTN = 0xFF2F74DE;
    static final int ACCENT_TEXT = 0xFFA7C8FF;
    static final int RUN = 0xFF48D7B3;
    static final int WARN = 0xFFF2B65E;
    static final int DANGER = 0xFFF27D87;
    static final int REVIEW = 0xFFBFAEFF;
    static final int REVIEW_HI = 0xFFD1C5FF;
    static final int MAGENTA = 0xFFC586C0;
    static final int ACCENT_SOFT = 0xFF1A2F4D;
    static final int REVIEW_SOFT = 0xFF27223F;

    static final Typeface MEDIUM = Typeface.create("sans-serif-medium", Typeface.NORMAL);

    private Ui() {}

    static int dp(Context c, float v) {
        return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, c.getResources().getDisplayMetrics()));
    }

    static float sp(Context c, float v) {
        return TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, v, c.getResources().getDisplayMetrics());
    }

    static int alpha(int color, int a) {
        return (color & 0x00FFFFFF) | ((a & 0xFF) << 24);
    }

    static GradientDrawable rounded(int fill, int stroke, float radiusDp, Context c) {
        GradientDrawable d = new GradientDrawable();
        d.setColor(fill);
        d.setCornerRadius(dp(c, radiusDp));
        if (stroke != 0) d.setStroke(Math.max(1, dp(c, 0.75f)), stroke);
        return d;
    }

    static GradientDrawable pill(int fill, int stroke, Context c) {
        return rounded(fill, stroke, 999, c);
    }

    static GradientDrawable brandTile(Context c, float radiusDp) {
        GradientDrawable d = new GradientDrawable(GradientDrawable.Orientation.TL_BR,
                new int[]{0xFF6DB4FF, 0xFF2B67CE});
        d.setCornerRadius(dp(c, radiusDp));
        return d;
    }

    static Drawable ripple(int fill, int stroke, float radiusDp, Context c) {
        GradientDrawable content = rounded(fill, stroke, radiusDp, c);
        GradientDrawable mask = rounded(fill, 0, radiusDp, c);
        return new RippleDrawable(ColorStateList.valueOf(0x30FFFFFF), content, mask);
    }

    static Drawable inputBackground(Context c) {
        StateListDrawable d = new StateListDrawable();
        d.addState(new int[]{android.R.attr.state_focused}, rounded(INPUT, ACCENT, 12, c));
        d.addState(new int[]{}, rounded(INPUT, LINE, 12, c));
        return d;
    }

    /** Material 3 卡片：surface 底 + 1dp outline + 16dp 圆角，无阴影（深色界面靠描边分层）。 */
    static MaterialCardView card(Context c) {
        MaterialCardView card = new MaterialCardView(c);
        card.setCardBackgroundColor(PANEL);
        card.setStrokeColor(LINE);
        card.setStrokeWidth(Math.max(1, dp(c, 1)));
        card.setRadius(dp(c, 16));
        card.setCardElevation(0f);
        card.setPreventCornerOverlap(true);
        card.setUseCompatPadding(false);
        card.setClickable(false);
        card.setFocusable(false);
        return card;
    }

    static TextView text(Context c, CharSequence t, float sp, int color) {
        TextView tv = new TextView(c);
        tv.setText(t);
        tv.setTextSize(sp);
        tv.setTextColor(color);
        tv.setLineSpacing(dp(c, 2), 1.0f);
        return tv;
    }

    static TextView medium(Context c, CharSequence t, float sp, int color) {
        TextView tv = text(c, t, sp, color);
        tv.setTypeface(MEDIUM);
        return tv;
    }

    static TextView bold(Context c, CharSequence t, float sp, int color) {
        TextView tv = text(c, t, sp, color);
        tv.setTypeface(MEDIUM);
        return tv;
    }

    static TextView badge(Context c, String label, int color) {
        TextView tv = medium(c, label, 10f, color);
        tv.setGravity(Gravity.CENTER);
        tv.setPadding(dp(c, 9), dp(c, 3), dp(c, 9), dp(c, 3));
        tv.setBackground(rounded(alpha(color, 0x26), alpha(color, 0x55), 999, c));
        return tv;
    }

    /** Material 3 描边输入框（TextInputLayout + TextInputEditText）。 */
    static final class Field {
        final TextInputLayout til;
        final TextInputEditText edit;

        Field(TextInputLayout til, TextInputEditText edit) {
            this.til = til;
            this.edit = edit;
        }
    }

    static Field field(Context c, String hint, float sp, boolean mono) {
        TextInputLayout til = new TextInputLayout(c);
        til.setBoxBackgroundMode(TextInputLayout.BOX_BACKGROUND_OUTLINE);
        til.setBoxBackgroundColor(INPUT);
        til.setBoxStrokeColorStateList(new ColorStateList(
                new int[][]{new int[]{android.R.attr.state_focused}, new int[]{}},
                new int[]{ACCENT, LINE}));
        til.setBoxStrokeWidth(dp(c, 1));
        til.setBoxStrokeWidthFocused(dp(c, 2));
        int r = dp(c, 12);
        til.setBoxCornerRadii(r, r, r, r);
        til.setHint(hint);
        til.setHintTextColor(new ColorStateList(
                new int[][]{new int[]{android.R.attr.state_focused}, new int[]{}},
                new int[]{ACCENT_TEXT, MUTED}));
        TextInputEditText et = new TextInputEditText(c);
        et.setTextSize(sp);
        et.setTextColor(TEXT);
        et.setHintTextColor(DIM);
        et.setBackground(null);
        et.setPadding(dp(c, 12), dp(c, 10), dp(c, 12), dp(c, 10));
        if (mono) et.setTypeface(Typeface.MONOSPACE);
        til.addView(et);
        return new Field(til, et);
    }

    /** 兼容旧调用：纯 EditText（无 TextInputLayout 包裹）。 */
    static EditText input(Context c, String hint, float sp, boolean mono) {
        TextInputEditText et = new TextInputEditText(c);
        et.setHint(hint);
        et.setHintTextColor(DIM);
        et.setTextColor(TEXT);
        et.setTextSize(sp);
        et.setBackground(inputBackground(c));
        et.setPadding(dp(c, 12), dp(c, 10), dp(c, 12), dp(c, 10));
        if (mono) et.setTypeface(Typeface.MONOSPACE);
        return et;
    }

    /** 把 MaterialButton 设成指定填充/描边/圆角（调用 setBackground 会盖掉 Material 状态，一律走这里）。 */
    static void styleButton(Button b, int fill, int stroke, float radiusDp) {
        if (b == null) return;
        Context c = b.getContext();
        if (b instanceof MaterialButton) {
            MaterialButton mb = (MaterialButton) b;
            mb.setBackgroundTintList(ColorStateList.valueOf(fill));
            mb.setCornerRadius(dp(c, radiusDp));
            mb.setRippleColor(ColorStateList.valueOf(0x30FFFFFF));
            if (stroke != 0) {
                mb.setStrokeColor(ColorStateList.valueOf(stroke));
                mb.setStrokeWidth(Math.max(1, dp(c, 1)));
            } else {
                mb.setStrokeWidth(0);
            }
        } else {
            b.setBackground(ripple(fill, stroke, radiusDp, c));
        }
    }

    static Button button(Context c, String label, int fill, int textColor, float sp) {
        MaterialButton b = new MaterialButton(c);
        b.setText(label);
        b.setAllCaps(false);
        b.setTextColor(textColor);
        b.setTextSize(sp);
        b.setTypeface(MEDIUM);
        b.setInsetTop(0);
        b.setInsetBottom(0);
        b.setPadding(dp(c, 13), dp(c, 7), dp(c, 13), dp(c, 7));
        b.setMinHeight(dp(c, 36));
        b.setMinimumHeight(dp(c, 36));
        b.setMinWidth(0);
        b.setMinimumWidth(0);
        b.setElevation(0f);
        b.setStateListAnimator(null);
        boolean tonal = fill == PANEL || fill == RAISED || fill == INPUT;
        styleButton(b, fill, tonal ? LINE_STRONG : 0, 10);
        return b;
    }

    static Button primaryButton(Context c, String label) {
        Button b = button(c, label, ACCENT_BTN, 0xFFFFFFFF, 13f);
        b.setMinHeight(dp(c, 40));
        b.setMinimumHeight(dp(c, 40));
        styleButton(b, ACCENT_BTN, 0, 12);
        return b;
    }

    static Button ghostButton(Context c, String label) {
        Button b = button(c, label, PANEL, TEXT, 11.5f);
        styleButton(b, PANEL, LINE_STRONG, 12);
        return b;
    }

    static Button smallButton(Context c, String label, int textColor) {
        Button b = button(c, label, RAISED, textColor, 10.5f);
        b.setPadding(dp(c, 10), dp(c, 5), dp(c, 10), dp(c, 5));
        b.setMinHeight(dp(c, 32));
        b.setMinimumHeight(dp(c, 32));
        styleButton(b, RAISED, LINE, 10);
        return b;
    }

    static Button circleButton(Context c, String glyph, int textColor) {
        Button b = button(c, glyph, RAISED, textColor, 14f);
        b.setPadding(0, 0, 0, 0);
        b.setMinWidth(dp(c, 32));
        b.setMinimumWidth(dp(c, 32));
        b.setMinHeight(dp(c, 32));
        b.setMinimumHeight(dp(c, 32));
        styleButton(b, RAISED, LINE, 999);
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

    /** 不可取消的加载中弹窗（MaterialAlertDialog，Fork 等耗时操作给明确反馈）。 */
    static AlertDialog showBusy(Context ctx, String text) {
        LinearLayout box = row(ctx);
        box.setPadding(dp(ctx, 20), dp(ctx, 18), dp(ctx, 20), dp(ctx, 18));
        ProgressBar pb = new ProgressBar(ctx);
        pb.setIndeterminateTintList(ColorStateList.valueOf(ACCENT));
        box.addView(pb, new LinearLayout.LayoutParams(dp(ctx, 24), dp(ctx, 24)));
        TextView tv = text(ctx, text, 13.5f, TEXT);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.leftMargin = dp(ctx, 14);
        box.addView(tv, lp);
        AlertDialog dlg = new MaterialAlertDialogBuilder(ctx)
                .setView(box)
                .setCancelable(false)
                .create();
        dlg.setCanceledOnTouchOutside(false);
        dlg.show();
        return dlg;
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
