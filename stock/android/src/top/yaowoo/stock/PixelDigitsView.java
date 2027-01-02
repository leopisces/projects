package top.yaowoo.stock;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.view.View;

/**
 * 像素数字：用 3×5 的点阵字画数字 / . - + %（价格、涨跌幅用）—— 比普通字体更「像素风」。
 * 字符之间留 1 格空隙。
 */
class PixelDigitsView extends View {
    // 3 宽 × 5 高 的点阵（'#' = 点亮）
    private static final String[][] GLYPHS = {
        {"###", "#.#", "#.#", "#.#", "###"}, // 0
        {".#.", "##.", ".#.", ".#.", "###"}, // 1
        {"###", "..#", "###", "#..", "###"}, // 2
        {"###", "..#", "###", "..#", "###"}, // 3
        {"#.#", "#.#", "###", "..#", "..#"}, // 4
        {"###", "#..", "###", "..#", "###"}, // 5
        {"###", "#..", "###", "#.#", "###"}, // 6
        {"###", "..#", "..#", "..#", "..#"}, // 7
        {"###", "#.#", "###", "#.#", "###"}, // 8
        {"###", "#.#", "###", "..#", "###"}, // 9
        {"", "", "###", "", ""},             // '-' -> index 10
        {"", ".#.", "###", ".#.", ""},       // '+' -> index 11
        {".", ".", ".", ".", "#"},           // '.' -> index 12
        {"#.#", "..#", ".#.", "#..", "#.#"}, // '%' -> index 13
        {"", "", "", "", ""},                // space -> 14
    };
    private static final String CHARS = "0123456789-+.% ";

    private final Paint p = new Paint();
    private String text = "";
    private float pixel = 6f;

    PixelDigitsView(Context c) {
        super(c);
        p.setStyle(Paint.Style.FILL);
        p.setAntiAlias(false); // 硬边像素
    }

    void setContent(String text, int color, float pixelPx) {
        this.text = text == null ? "" : text;
        this.pixel = Math.max(1f, pixelPx);
        p.setColor(color);
        requestLayout();
        invalidate();
        setContentDescription(this.text);
    }

    /** 一串字符占多少格宽（含字符间距） */
    private int cellsOf(String s) {
        int cells = 0;
        for (int i = 0; i < s.length(); i++) {
            int idx = CHARS.indexOf(s.charAt(i));
            if (idx < 0) idx = 14;
            cells += glyphWidth(idx);
            if (i < s.length() - 1) cells += 1; // 字间距 1 格
        }
        return Math.max(1, cells);
    }

    private int glyphWidth(int idx) {
        if (idx == 12) return 1;  // .
        if (idx == 14) return 2;  // space
        if (idx == 13) return 3;  // %
        return 3;
    }

    @Override
    protected void onMeasure(int widthMeasureSpec, int heightMeasureSpec) {
        int cells = cellsOf(text);
        int w = Math.round(cells * pixel);
        int h = Math.round(5 * pixel);
        setMeasuredDimension(w, h);
    }

    @Override
    protected void onDraw(Canvas canvas) {
        float x = 0;
        for (int i = 0; i < text.length(); i++) {
            int idx = CHARS.indexOf(text.charAt(i));
            if (idx < 0) idx = 14;
            String[] g = GLYPHS[idx];
            int gw = glyphWidth(idx);
            for (int r = 0; r < 5; r++) {
                String row = r < g.length ? g[r] : "";
                for (int c = 0; c < gw && c < row.length(); c++) {
                    if (row.charAt(c) == '#') {
                        float left = x + c * pixel;
                        float top = r * pixel;
                        canvas.drawRect(left, top, left + pixel - (pixel > 4 ? 1 : 0), top + pixel - (pixel > 4 ? 1 : 0), p);
                    }
                }
            }
            x += (gw + 1) * pixel;
        }
    }
}
