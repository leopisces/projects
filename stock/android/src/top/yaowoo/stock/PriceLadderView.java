package top.yaowoo.stock;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Typeface;
import android.view.View;

/**
 * 签名细节的像素版：价位标尺 —— 止损（绿）/ 现价（像素三角）/ 目标 1、2（红）画在同一根轴上，
 * 买入区是一段蓝色像素带。柱子都是整块矩形（没有圆角、没有渐变、没有模糊）。
 */
class PriceLadderView extends View {
    private final Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint textPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private AlertItem item;

    PriceLadderView(Context c) {
        super(c);
        p.setStyle(Paint.Style.FILL);
        textPaint.setTypeface(Typeface.MONOSPACE);
        textPaint.setFakeBoldText(true);
        textPaint.setTextAlign(Paint.Align.CENTER);
    }

    void setItem(AlertItem it) {
        this.item = it;
        invalidate();
    }

    @Override
    protected void onMeasure(int widthMeasureSpec, int heightMeasureSpec) {
        int w = MeasureSpec.getSize(widthMeasureSpec);
        int h = Ui.dp(getContext(), 46);
        setMeasuredDimension(w, h);
    }

    @Override
    protected void onDraw(Canvas canvas) {
        if (item == null) return;
        int W = getWidth();
        int H = getHeight();
        Context c = getContext();
        float padX = Ui.dp(c, 2);
        float axisY = H - Ui.dp(c, 16);
        float tickH = Ui.dp(c, 12);
        float tickW = Ui.dp(c, 3);

        double now = item.price;
        double stop = item.stopLoss != null ? item.stopLoss : 0;
        double t1 = item.targets.length > 0 && item.targets[0] > 0 ? item.targets[0] : (item.target1 != null ? item.target1 : 0);
        double t2 = item.targets.length > 1 && item.targets[1] > 0 ? item.targets[1] : 0;
        double z0 = item.buyZone.length == 2 ? item.buyZone[0] : 0;
        double z1 = item.buyZone.length == 2 ? item.buyZone[1] : 0;

        double lo = now, hi = now;
        if (stop > 0) { lo = Math.min(lo, stop); hi = Math.max(hi, stop); }
        if (t1 > 0) { lo = Math.min(lo, t1); hi = Math.max(hi, t1); }
        if (t2 > 0) { lo = Math.min(lo, t2); hi = Math.max(hi, t2); }
        if (z0 > 0 && z1 > 0) { lo = Math.min(lo, Math.min(z0, z1)); hi = Math.max(hi, Math.max(z0, z1)); }
        if (!(hi > lo)) { lo = lo * 0.98; hi = hi * 1.02; }
        double span = hi - lo;
        lo -= span * 0.06;
        hi += span * 0.06;

        final float usable = W - padX * 2;
        // 轴
        p.setColor(Ui.BORDER);
        canvas.drawRect(padX, axisY - Ui.dp(c, 1), W - padX, axisY + Ui.dp(c, 1), p);

        // 买入区：像素带（两行方块错位，像 8bit 的半透明带）
        if (z0 > 0 && z1 > 0) {
            float x0 = px(Math.min(z0, z1), lo, hi, padX, usable);
            float x1 = px(Math.max(z0, z1), lo, hi, padX, usable);
            p.setColor(Ui.ACCENT_WASH);
            canvas.drawRect(x0, axisY - Ui.dp(c, 4), Math.max(x0 + Ui.dp(c, 2), x1), axisY + Ui.dp(c, 4), p);
            p.setColor(Ui.ACCENT);
            for (float x = x0; x < x1 - 1; x += Ui.dp(c, 4)) {
                canvas.drawRect(x, axisY - Ui.dp(c, 4), Math.min(x + Ui.dp(c, 2), x1), axisY - Ui.dp(c, 2), p);
            }
        }

        // 止损（绿）/ 目标（红）像素柱
        if (stop > 0) {
            float x = px(stop, lo, hi, padX, usable);
            p.setColor(Ui.DOWN);
            canvas.drawRect(x - tickW / 2, axisY - tickH / 2, x + tickW / 2, axisY + tickH / 2, p);
        }
        if (t1 > 0) {
            float x = px(t1, lo, hi, padX, usable);
            p.setColor(Ui.UP);
            canvas.drawRect(x - tickW / 2, axisY - tickH / 2, x + tickW / 2, axisY + tickH / 2, p);
        }
        if (t2 > 0) {
            float x = px(t2, lo, hi, padX, usable);
            p.setColor(Ui.UP);
            canvas.drawRect(x - tickW / 2, axisY - tickH / 2, x + tickW / 2, axisY + tickH / 2, p);
        }

        // 现价：像素三角（三层方块堆出来的）+ 价格数字
        float nx = px(now, lo, hi, padX, usable);
        float baseY = axisY - Ui.dp(c, 2);
        float unit = Ui.dp(c, 2);
        p.setColor(Ui.TEXT);
        canvas.drawRect(nx - unit * 3, baseY - unit, nx + unit * 3, baseY, p);
        canvas.drawRect(nx - unit * 2, baseY - unit * 2, nx + unit * 2, baseY - unit, p);
        canvas.drawRect(nx - unit, baseY - unit * 3, nx + unit, baseY - unit * 2, p);

        String label = fmt(now);
        textPaint.setTextSize(Ui.dp(c, 11));
        textPaint.setColor(Ui.TEXT);
        float tw = textPaint.measureText(label);
        float tx = Math.max(tw / 2 + padX, Math.min(W - tw / 2 - padX, nx));
        canvas.drawText(label, tx, baseY - unit * 3 - Ui.dp(c, 3), textPaint);
    }

    private static float px(double v, double lo, double hi, float pad, float usable) {
        return (float) (pad + ((v - lo) / (hi - lo)) * usable);
    }

    static String fmt(double v) {
        String s = String.format(java.util.Locale.US, "%.2f", v);
        return s;
    }
}
