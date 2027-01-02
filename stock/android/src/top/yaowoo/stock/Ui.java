package top.yaowoo.stock;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.ColorFilter;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.graphics.Typeface;
import android.graphics.drawable.Drawable;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.widget.TextView;

/**
 * 像素风界面令牌 + 小工具：
 * 深墨底 / 像素面板 / 硬边（2dp 边框 + 削角 + 3dp 硬阴影）/ 等宽数字 / 铜钱金 + 红涨绿跌。
 */
final class Ui {
    // 调色板（像素风限色：底、面板、边框、三级文字、金、红、绿）
    static final int BG = 0xFF12161F;
    static final int PANEL = 0xFF1B2130;
    static final int PANEL_DOWN = 0xFF161B27;
    static final int FIELD = 0xFF141926;
    static final int BORDER = 0xFF2B3446;
    static final int BORDER_HI = 0xFF3C4A63;
    static final int SHADOW = 0xFF090C12;
    static final int TEXT = 0xFFE8E6DF;
    static final int TEXT2 = 0xFF98A1B6;
    static final int TEXT3 = 0xFF8791A6;
    static final int GOLD = 0xFFF2C14E;
    static final int UP = 0xFFE2554A;
    static final int UP_WASH = 0xFF3A2124;
    static final int DOWN = 0xFF4BB07A;
    static final int DOWN_WASH = 0xFF17302A;
    static final int ACCENT = 0xFF6FA8E8;
    static final int ACCENT_WASH = 0xFF1D2A3A;
    static final int WARN = 0xFFE9B44C;
    static final int WARN_WASH = 0xFF2E2718;

    private Ui() {}

    static int dp(Context c, float v) {
        return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, c.getResources().getDisplayMetrics()));
    }

    static TextView tv(Context c, String text, float sp, int color, boolean bold) {
        TextView t = new TextView(c);
        t.setText(text);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        t.setTextColor(color);
        t.setTypeface(Typeface.MONOSPACE, bold ? Typeface.BOLD : Typeface.NORMAL);
        t.setIncludeFontPadding(false);
        t.setLineSpacing(dp(c, 2), 1f);
        return t;
    }

    /** 等宽数字（价格/金额/百分比走它） */
    static TextView num(TextView t) {
        t.setFontFeatureSettings("tnum");
        t.setTypeface(Typeface.MONOSPACE, t.getTypeface() != null && t.getTypeface().isBold() ? Typeface.BOLD : Typeface.NORMAL);
        return t;
    }

    /** 像素面板背景：2dp 边框 + 四个角各削一格（3dp）+ 可选 4dp 硬阴影（右下） */
    static PixelFrame frame(Context c, int fill, int border, boolean shadow) {
        return new PixelFrame(dp(c, 3), fill, border, shadow ? dp(c, 4) : 0);
    }

    /** 可点像素面板（按下：向右下压 2dp、阴影收掉；松开弹回）—— 方块的「丝滑」反馈 */
    static PixelFrame pressable(Context c, int fill, int pressFill, int border, boolean shadow) {
        PixelFrame f = new PixelFrame(dp(c, 3), fill, border, shadow ? dp(c, 4) : 0);
        f.pressFill = pressFill;
        f.pressable = true;
        return f;
    }

    /** 像素网格背景：深墨底 + 8dp 一格的淡格子线（一眼看出像素/复古终端风） */
    static Drawable pixelGrid(Context c) {
        final int bg = BG;
        final int line = 0xFF1A2334;
        final int step = dp(c, 8);
        final int lineW = Math.max(1, dp(c, 0.5f));
        return new Drawable() {
            private final Paint p = new Paint();

            @Override
            public void draw(Canvas canvas) {
                Rect b = getBounds();
                p.setColor(bg);
                canvas.drawRect(b.left, b.top, b.right, b.bottom, p);
                p.setColor(line);
                for (float x = b.left + step; x < b.right; x += step) canvas.drawRect(x, b.top, x + lineW, b.bottom, p);
                for (float y = b.top + step; y < b.bottom; y += step) canvas.drawRect(b.left, y, b.right, y + lineW, p);
            }

            @Override
            public void setAlpha(int alpha) {}
            @Override
            public void setColorFilter(ColorFilter colorFilter) {}
            @Override
            public int getOpacity() { return PixelFormat.OPAQUE; }
        };
    }

    static void setPaddingDp(View v, float l, float t, float r, float b) {
        Context c = v.getContext();
        v.setPadding(dp(c, l), dp(c, t), dp(c, r), dp(c, b));
    }

    /**
     * 像素风矩形：四角各削掉一格（chamfer），2dp 描边，硬阴影（无模糊）。
     */
    static final class PixelFrame extends Drawable {
        private final int cut; // 削角大小（px）
        private int fill;
        private int pressFill = 0;
        private int border;
        private final int shadow; // 硬阴影偏移（px），0 = 不画
        private boolean pressable = false;
        private boolean pressed = false;
        private final Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Path path = new Path();

        PixelFrame(int cut, int fill, int border, int shadow) {
            this.cut = cut;
            this.fill = fill;
            this.border = border;
            this.shadow = shadow;
        }

        void setFill(int fill) {
            if (this.fill != fill) {
                this.fill = fill;
                invalidateSelf();
            }
        }

        void setBorder(int border) {
            if (this.border != border) {
                this.border = border;
                invalidateSelf();
            }
        }

        @Override
        public boolean isStateful() {
            return pressable;
        }

        @Override
        protected boolean onStateChange(int[] state) {
            boolean nowPressed = false;
            for (int s : state) if (s == android.R.attr.state_pressed) nowPressed = true;
            if (nowPressed != pressed) {
                pressed = nowPressed;
                invalidateSelf();
            }
            return true;
        }

        @Override
        public void draw(Canvas canvas) {
            Rect b = getBounds();
            int shift = pressed && pressable ? Math.max(1, shadow / 2) : 0;
            // 硬阴影（右下方块，不模糊）
            if (shadow > 0 && !pressed) {
                p.setColor(SHADOW);
                p.setStyle(Paint.Style.FILL);
                canvas.drawRect(b.left + cut + shift, b.top + shadow, b.right, b.bottom + shadow - 0, p);
                canvas.drawRect(b.left + shift, b.bottom, b.right - cut, b.bottom + shadow, p);
            }
            int l = b.left + shift, t = b.top + shift, r = b.right - (shadow > 0 ? cut : 0), bo = b.bottom - (shadow > 0 ? cut : 0) + (pressed ? 0 : 0);
            if (pressed && pressable) {
                r = b.right - cut;
                bo = b.bottom - cut;
            }
            int col = pressed && pressable && pressFill != 0 ? pressFill : fill;
            path.reset();
            path.moveTo(l + cut, t);
            path.lineTo(r - cut, t);
            path.lineTo(r - cut, t + cut);
            path.lineTo(r, t + cut);
            path.lineTo(r, bo - cut);
            path.lineTo(r - cut, bo - cut);
            path.lineTo(r - cut, bo);
            path.lineTo(l + cut, bo);
            path.lineTo(l + cut, bo - cut);
            path.lineTo(l, bo - cut);
            path.lineTo(l, t + cut);
            path.lineTo(l + cut, t + cut);
            path.close();
            p.setStyle(Paint.Style.FILL);
            p.setColor(col);
            canvas.drawPath(path, p);
            if (border != 0 && border != col) {
                p.setStyle(Paint.Style.STROKE);
                p.setStrokeWidth(Math.max(1f, cut));
                p.setColor(border);
                p.setStrokeJoin(Paint.Join.MITER);
                canvas.drawPath(path, p);
            }
        }

        @Override
        public void setAlpha(int alpha) {
            p.setAlpha(alpha);
        }

        @Override
        public void setColorFilter(ColorFilter colorFilter) {
            p.setColorFilter(colorFilter);
        }

        @Override
        public int getOpacity() {
            return PixelFormat.OPAQUE;
        }
    }

    /** 像素小方块（状态点 / 计数块） */
    static View block(Context c, int sizeDp, int color) {
        View v = new View(c);
        v.setBackgroundColor(color);
        android.widget.LinearLayout.LayoutParams lp = new android.widget.LinearLayout.LayoutParams(dp(c, sizeDp), dp(c, sizeDp));
        v.setLayoutParams(lp);
        return v;
    }

    static int alpha(int color, float a) {
        return Color.argb(Math.round(255 * a), Color.red(color), Color.green(color), Color.blue(color));
    }

    static TextView centered(TextView t) {
        t.setGravity(Gravity.CENTER);
        return t;
    }
}
