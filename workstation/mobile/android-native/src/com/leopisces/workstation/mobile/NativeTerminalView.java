package com.leopisces.workstation.mobile;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.RectF;
import android.graphics.Typeface;
import android.text.InputType;
import android.util.TypedValue;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.inputmethod.BaseInputConnection;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;
import android.view.inputmethod.InputMethodManager;

import java.util.ArrayList;
import java.util.Arrays;

/**
 * 全原生终端视图（Canvas 绘制，不依赖 WebView/xterm）：
 * - VT 解析：光标定位 H/f、清屏/清行 J/K/X、SGR 真彩/256色/16色、???7l 关闭自动换行、???25h/l 光标、
 *   OSC 标题忽略、备用屏切换（兼容，虽然当前 pi 输出未发 1049h）；
 * - 等宽网格渲染（CJK 宽字符按 2 格），性能足够 60fps 滚动；
 * - pi 会话（全屏 TUI）：单指拖动/惯性 → 批量 F9/F10 发给 pi 让它滚自己的视口；
 * - 普通 cmd 会话：本地 scrollback 历史，单指拖动 + 惯性本地滚动；
 * - 原生输入法：点击终端弹键盘，commitText 直接发给 pty（支持中文/英文/回车/退格），底部还有辅助按键。
 */
class NativeTerminalView extends View {
    interface Listener {
        void onInput(String data);
        void onResize(int cols, int rows);
    }

    private static final int DEF_FG = 0xFFD4D4D4;
    private static final int DEF_BG = 0xFF1E1E1E;
    private static final int[] PALETTE = {
        0xFF000000, 0xFFCD3131, 0xFF0DBD79, 0xFFE5E510, 0xFF2472C8, 0xFFBC3FBC, 0xFF11A8CD, 0xFFE5E5E5,
        0xFF666666, 0xFFF14C4C, 0xFF23D18B, 0xFFF5F543, 0xFF3B8EEA, 0xFFD670D6, 0xFF29B8DB, 0xFFE5E5E5
    };
    private static final int MAX_HISTORY = 1500;
    private static final String KEY_F9 = "\u001b[20~";
    private static final String KEY_F10 = "\u001b[21~";
    private static final int TOUCH_START_PX = 8;

    private static final class Line {
        char[] ch;
        int[] fg;
        int[] bg;
        byte[] fl; // bit0 bold, bit1 underline, bit2 inverse, bit3 dim

        Line(int cols) {
            ch = new char[cols];
            fg = new int[cols];
            bg = new int[cols];
            fl = new byte[cols];
            clear(DEF_FG, DEF_BG);
        }

        void clear(int f, int b) {
            Arrays.fill(ch, ' ');
            Arrays.fill(fg, f);
            Arrays.fill(bg, b);
            Arrays.fill(fl, (byte) 0);
        }

        void clear(int f, int b, int from, int toExclusive) {
            int a = Math.max(0, from);
            int z = Math.min(ch.length, toExclusive);
            for (int i = a; i < z; i++) {
                ch[i] = ' ';
                fg[i] = f;
                bg[i] = b;
                fl[i] = 0;
            }
        }

        Line copy() {
            Line l = new Line(ch.length);
            System.arraycopy(ch, 0, l.ch, 0, ch.length);
            System.arraycopy(fg, 0, l.fg, 0, fg.length);
            System.arraycopy(bg, 0, l.bg, 0, bg.length);
            System.arraycopy(fl, 0, l.fl, 0, fl.length);
            return l;
        }
    }

    private Listener listener;
    private final Paint textPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint rectPaint = new Paint();
    private final Typeface mono;
    private final Typeface monoBold;
    private final Typeface cjkRegular;
    private final Typeface cjkBold;
    private final float textSizePx;
    private float cellW = 8f;
    private float cellH = 18f;
    private float baseline = 14f;
    // ASCII 字宽缓存（部分 ROM 的 MONOSPACE 并非真等宽；逐字符按格宽归一化绘制，光标才对得上文字）
    private final float[] advRegular = new float[128];
    private final float[] advBold = new float[128];
    private final char[] oneChar = new char[1];

    private int cols = 80;
    private int rows = 24;
    private Line[] screen = new Line[rows];
    private final ArrayList<Line> history = new ArrayList<>();
    private Line[] mainScreen = null;
    private ArrayList<Line> mainHistory = null;

    private int cx = 0, cy = 0;
    private int savedCx = 0, savedCy = 0;
    private boolean cursorVisible = true;
    private boolean autoWrap = true;
    private boolean pendingWrap = false;
    private boolean altScreen = false;

    private int curFg = DEF_FG;
    private int curBg = DEF_BG;
    private boolean curBold, curUnderline, curInverse, curDim;

    // parser
    private int parseState = 0; // 0 normal, 1 esc, 2 csi, 3 osc, 4 charset, 5 oscEsc
    private final StringBuilder csi = new StringBuilder();

    // scroll state
    private boolean remoteScroll = false; // pi 全屏 TUI：用 F9/F10 让 pi 自己滚
    private int scrollOffset = 0; // 本地 scrollback：距底部多少行
    private float scrollAcc = 0f;
    private boolean touchActive = false;
    private boolean dragging = false;
    private float downX, downY, lastY, velocity;
    private long lastT;
    private float touchAccPx = 0f;
    private float flingV = 0f;
    private float flingAccPx = 0f;
    private boolean flingRunning = false;
    private final StringBuilder pendingRemoteKeys = new StringBuilder();
    private boolean pendingRemoteFlush = false;
    private long lastRemoteFlushAt = 0;

    private long flingLastFrame = 0;
    private final Runnable flingTick = new Runnable() {
        @Override
        public void run() {
            flingRunning = false;
            if (!remoteScroll && history.isEmpty()) return;
            long now = System.currentTimeMillis();
            if (flingLastFrame == 0) flingLastFrame = now;
            float dt = Math.max(1f, Math.min(40f, now - flingLastFrame));
            flingLastFrame = now;
            float pixels = flingV * dt;
            float nextV = (float) (flingV * Math.exp(-dt / 220.0));
            boolean done = Math.abs(nextV) < 0.03f;
            flingV = done ? 0f : nextV;
            applyScrollPixels(pixels);
            invalidate();
            if (!done) {
                flingRunning = true;
                postOnAnimation(flingTick);
            }
        }
    };

    NativeTerminalView(Context context) {
        super(context);
        setBackgroundColor(Color.rgb(30, 30, 30));
        setFocusable(true);
        setFocusableInTouchMode(true);
        // PC 端 xterm 用 Consolas/Cascadia Mono；手机端显式加载系统 DroidSansMono 保证英文/数字严格等宽
        // （ColorOS 的 Typeface.MONOSPACE 实测数字 18px、字母 13.7px，会把字画得歪歪扭扭）；
        // 中文用系统 sans-serif（对应 PC 端雅黑回退），自然字形居中放进 2 格，不做横向拉伸。
        Typeface loaded = Typeface.MONOSPACE;
        try {
            java.io.File monoFile = new java.io.File("/system/fonts/DroidSansMono.ttf");
            if (monoFile.canRead()) loaded = Typeface.createFromFile(monoFile);
        } catch (Exception ignored) {}
        mono = loaded;
        monoBold = Typeface.create(mono, Typeface.BOLD);
        cjkRegular = Typeface.create("sans-serif", Typeface.NORMAL);
        cjkBold = Typeface.create("sans-serif", Typeface.BOLD);
        textSizePx = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, 8f, context.getResources().getDisplayMetrics());
        textPaint.setTextSize(textSizePx);
        textPaint.setTypeface(mono);
        textPaint.setColor(DEF_FG);
        rectPaint.setStyle(Paint.Style.FILL);
        measureCells();
        initGlyphAdvances();
    }

    void setListener(Listener l) {
        listener = l;
    }

    void setRemoteScroll(boolean remote) {
        remoteScroll = remote;
    }

    boolean isRemoteScroll() {
        return remoteScroll;
    }

    int getCols() {
        return cols;
    }

    int getRows() {
        return rows;
    }

    private void measureCells() {
        // 注意：部分 Android ROM 的 Typeface.MONOSPACE 实际不是严格等宽（实测本机：数字 18px、
        // 小写字母约 13.7px）。只拿数字宽度当格宽，字母会被按自然宽度画窄，光标按格宽走就会越跑越远
        // （现象：输入英文光标不跟文字，中文因为按 2 格强制缩放所以看着正常）。
        // 这里用「数字 + 小写字母」平均 advance 做格宽，并在 drawRun 里逐字符按格宽归一化绘制。
        cellW = textPaint.measureText("0123456789abcdefghijklmnopqrstuvwxyz") / 36f;
        if (!(cellW > 1f)) cellW = textSizePx * 0.55f;
        cellW = Math.max(textSizePx * 0.45f, Math.min(textSizePx * 0.78f, cellW));
        Paint.FontMetrics fm = textPaint.getFontMetrics();
        cellH = Math.max(5f, (fm.descent - fm.ascent));
        baseline = -fm.ascent;
    }

    private void initGlyphAdvances() {
        textPaint.setTextScaleX(1f);
        for (int b = 0; b < 2; b++) {
            textPaint.setTypeface(b == 1 ? monoBold : mono);
            float[] arr = b == 1 ? advBold : advRegular;
            for (int ch = 32; ch < 127; ch++) {
                oneChar[0] = (char) ch;
                arr[ch] = textPaint.measureText(oneChar, 0, 1);
            }
        }
        textPaint.setTypeface(mono);
    }

    private float glyphAdvance(char ch, boolean bold, boolean ascii) {
        if (ascii) return (bold ? advBold : advRegular)[ch];
        oneChar[0] = ch;
        textPaint.setTextScaleX(1f);
        return textPaint.measureText(oneChar, 0, 1);
    }

    void reset() {
        synchronized (this) {
            history.clear();
            mainScreen = null;
            mainHistory = null;
            altScreen = false;
            scrollOffset = 0;
            scrollAcc = 0f;
            touchAccPx = 0f;
            touchActive = false;
            dragging = false;
            stopFling();
            pendingRemoteKeys.setLength(0);
            pendingRemoteFlush = false;
            parseState = 0;
            csi.setLength(0);
            resetAttributes();
            cursorVisible = true;
            autoWrap = true;
            pendingWrap = false;
            cx = 0;
            cy = 0;
            screen = new Line[rows];
            for (int i = 0; i < rows; i++) screen[i] = new Line(cols);
        }
        postInvalidateOnAnimation();
    }

    private void resetAttributes() {
        curFg = DEF_FG;
        curBg = DEF_BG;
        curBold = curUnderline = curInverse = curDim = false;
    }

    private void blankScreen() {
        screen = new Line[rows];
        for (int i = 0; i < rows; i++) screen[i] = new Line(cols);
        cx = 0;
        cy = 0;
        pendingWrap = false;
    }

    @Override
    protected void onSizeChanged(int w, int h, int oldw, int oldh) {
        super.onSizeChanged(w, h, oldw, oldh);
        int nc = Math.max(10, (int) (w / cellW));
        int nr = Math.max(4, (int) (h / cellH));
        if (nc != cols || nr != rows) {
            setGridSize(nc, nr);
            if (listener != null) listener.onResize(cols, rows);
        }
    }

    void setGridSize(int nc, int nr) {
        synchronized (this) {
            nc = Math.max(10, Math.min(500, nc));
            nr = Math.max(4, Math.min(200, nr));
            if (nc == cols && nr == rows) return;
            Line[] next = new Line[nr];
            for (int r = 0; r < nr; r++) {
                Line line = new Line(nc);
                if (r < rows && screen[r] != null) {
                    Line old = screen[r];
                    int n = Math.min(nc, old.ch.length);
                    System.arraycopy(old.ch, 0, line.ch, 0, n);
                    System.arraycopy(old.fg, 0, line.fg, 0, n);
                    System.arraycopy(old.bg, 0, line.bg, 0, n);
                    System.arraycopy(old.fl, 0, line.fl, 0, n);
                }
                next[r] = line;
            }
            screen = next;
            cols = nc;
            rows = nr;
            cx = Math.min(cx, cols - 1);
            cy = Math.min(cy, rows - 1);
            pendingWrap = false;
        }
        postInvalidateOnAnimation();
    }

    /* ==================== VT 解析 ==================== */

    synchronized void append(String data) {
        if (data == null || data.isEmpty()) return;
        int n = data.length();
        for (int i = 0; i < n; i++) {
            char ch = data.charAt(i);
            switch (parseState) {
                case 0:
                    if (ch == 0x1b) {
                        parseState = 1;
                    } else if (ch == '\r') {
                        cx = 0;
                        pendingWrap = false;
                    } else if (ch == '\n') {
                        lineFeed();
                    } else if (ch == '\b') {
                        if (cx > 0) cx--;
                        pendingWrap = false;
                    } else if (ch == '\t') {
                        int next = Math.min(cols - 1, ((cx / 8) + 1) * 8);
                        cx = next;
                        pendingWrap = false;
                    } else if (ch < 0x20 || ch == 0x7f) {
                        // ignore other control chars
                    } else {
                        int cp = ch;
                        if (Character.isHighSurrogate(ch) && i + 1 < n) {
                            char lo = data.charAt(i + 1);
                            if (Character.isLowSurrogate(lo)) {
                                cp = Character.toCodePoint(ch, lo);
                                i++;
                            }
                        }
                        putChar(cp);
                    }
                    break;
                case 1: // ESC
                    if (ch == '[') {
                        csi.setLength(0);
                        parseState = 2;
                    } else if (ch == ']' || ch == 'P' || ch == '^' || ch == '_') {
                        parseState = 3;
                    } else if (ch == '(' || ch == ')' || ch == '*' || ch == '+' || ch == '-' || ch == '.' || ch == '/') {
                        parseState = 4;
                    } else if (ch == '7') {
                        savedCx = cx;
                        savedCy = cy;
                        parseState = 0;
                    } else if (ch == '8') {
                        cx = Math.max(0, Math.min(cols - 1, savedCx));
                        cy = Math.max(0, Math.min(rows - 1, savedCy));
                        pendingWrap = false;
                        parseState = 0;
                    } else if (ch == 'D') {
                        lineFeed();
                        parseState = 0;
                    } else if (ch == 'E') {
                        cx = 0;
                        pendingWrap = false;
                        lineFeed();
                        parseState = 0;
                    } else if (ch == 'M') {
                        reverseIndex();
                        parseState = 0;
                    } else if (ch == 'c') {
                        resetAttributes();
                        cursorVisible = true;
                        autoWrap = true;
                        blankScreen();
                        parseState = 0;
                    } else {
                        parseState = 0;
                    }
                    break;
                case 2: // CSI
                    if (ch >= 0x40 && ch <= 0x7e) {
                        handleCsi(csi.toString(), ch);
                        csi.setLength(0);
                        parseState = 0;
                    } else if (csi.length() < 512) {
                        csi.append(ch);
                    }
                    break;
                case 3: // OSC: skip until BEL / ST
                    if (ch == 0x07) parseState = 0;
                    else if (ch == 0x1b) parseState = 5;
                    break;
                case 4: // charset designation: consume one char
                    parseState = 0;
                    break;
                case 5:
                    if (ch == '\\') parseState = 0;
                    else if (ch == 0x1b) parseState = 5;
                    else parseState = 3;
                    break;
                default:
                    parseState = 0;
            }
        }
        postInvalidateOnAnimation();
    }

    private static int charWidth(int cp) {
        if (cp < 0x20) return 0;
        if (cp < 0x7f) return 1;
        if (cp >= 0x1100 && cp <= 0x115f) return 2;
        if (cp >= 0x2e80 && cp <= 0xa4cf && cp != 0x303f) return 2;
        if (cp >= 0xac00 && cp <= 0xd7a3) return 2;
        if (cp >= 0xf900 && cp <= 0xfaff) return 2;
        if (cp >= 0xfe30 && cp <= 0xfe6f) return 2;
        if (cp >= 0xff00 && cp <= 0xff60) return 2;
        if (cp >= 0xffe0 && cp <= 0xffe6) return 2;
        if (cp >= 0x1f300 && cp <= 0x1f64f) return 2;
        if (cp >= 0x1f900 && cp <= 0x1f9ff) return 2;
        if (cp >= 0x20000 && cp <= 0x3fffd) return 2;
        // combining marks width 0
        if ((cp >= 0x0300 && cp <= 0x036f) || (cp >= 0xfe00 && cp <= 0xfe0f)) return 0;
        return 1;
    }

    private void putChar(int cp) {
        int w = charWidth(cp);
        if (w == 0) return;
        if (pendingWrap) {
            if (autoWrap) {
                cx = 0;
                lineFeed();
            } else {
                cx = Math.max(0, cols - w);
            }
            pendingWrap = false;
        }
        if (cx < 0) cx = 0;
        if (cx + w > cols) {
            if (autoWrap) {
                cx = 0;
                lineFeed();
            } else {
                cx = Math.max(0, cols - w);
            }
        }
        if (cy < 0) cy = 0;
        if (cy >= rows) cy = rows - 1;
        Line line = screen[cy];
        int idx = cx;
        if (idx >= 0 && idx < cols) {
            line.ch[idx] = (char) cp;
            line.fg[idx] = curFg;
            line.bg[idx] = curBg;
            line.fl[idx] = flags();
            if (w == 2 && idx + 1 < cols) {
                line.ch[idx + 1] = 0;
                line.fg[idx + 1] = curFg;
                line.bg[idx + 1] = curBg;
                line.fl[idx + 1] = flags();
            }
        }
        cx += w;
        if (cx >= cols) {
            if (autoWrap) {
                cx = cols;
                pendingWrap = true;
            } else {
                cx = cols - 1;
            }
        }
    }

    private byte flags() {
        int f = 0;
        if (curBold) f |= 1;
        if (curUnderline) f |= 2;
        if (curInverse) f |= 4;
        if (curDim) f |= 8;
        return (byte) f;
    }

    private void lineFeed() {
        pendingWrap = false;
        if (cy >= rows - 1) {
            scrollUp(1, true);
            cy = rows - 1;
        } else {
            cy++;
        }
    }

    private void reverseIndex() {
        pendingWrap = false;
        if (cy <= 0) scrollDown(1);
        else cy--;
    }

    private void scrollUp(int n, boolean recordHistory) {
        if (n <= 0) return;
        for (int k = 0; k < n; k++) {
            if (rows <= 0) return;
            Line top = screen[0];
            if (recordHistory && !altScreen) {
                history.add(top.copy());
                if (history.size() > MAX_HISTORY) history.remove(0);
                if (scrollOffset > 0) scrollOffset = Math.min(history.size(), scrollOffset + 1);
            }
            for (int r = 0; r < rows - 1; r++) screen[r] = screen[r + 1];
            screen[rows - 1] = new Line(cols);
            screen[rows - 1].clear(curFg, curBg);
        }
    }

    private void scrollDown(int n) {
        if (n <= 0) return;
        for (int k = 0; k < n; k++) {
            for (int r = rows - 1; r > 0; r--) screen[r] = screen[r - 1];
            screen[0] = new Line(cols);
            screen[0].clear(curFg, curBg);
        }
    }

    private void handleCsi(String raw, char fin) {
        boolean priv = raw.startsWith("?");
        String body = raw;
        if (priv) body = raw.substring(1);
        else if (body.startsWith(">") || body.startsWith("=") || body.startsWith("<")) body = body.substring(1);

        switch (fin) {
            case 'm':
                handleSgr(body);
                return;
            case 'h':
            case 'l':
                if (priv) {
                    int[] ps = parseParams(body);
                    boolean on = fin == 'h';
                    for (int p : ps) {
                        if (p == 25) cursorVisible = on;
                        else if (p == 7) autoWrap = on;
                        else if (p == 1049 || p == 47 || p == 1047) {
                            if (on && !altScreen) enterAlt();
                            else if (!on && altScreen) exitAlt();
                        }
                    }
                }
                return;
            case 'H':
            case 'f': {
                int[] ps = parseParams(body);
                int r = ps.length > 0 && ps[0] > 0 ? ps[0] - 1 : 0;
                int c = ps.length > 1 && ps[1] > 0 ? ps[1] - 1 : 0;
                cy = Math.max(0, Math.min(rows - 1, r));
                cx = Math.max(0, Math.min(cols - 1, c));
                pendingWrap = false;
                return;
            }
            case 'A': cy = Math.max(0, cy - n1(body)); pendingWrap = false; return;
            case 'B': cy = Math.min(rows - 1, cy + n1(body)); pendingWrap = false; return;
            case 'C': cx = Math.min(cols - 1, cx + n1(body)); pendingWrap = false; return;
            case 'D': cx = Math.max(0, cx - n1(body)); pendingWrap = false; return;
            case 'E': cy = Math.min(rows - 1, cy + n1(body)); cx = 0; pendingWrap = false; return;
            case 'F': cy = Math.max(0, cy - n1(body)); cx = 0; pendingWrap = false; return;
            case 'G':
            case '`': cx = Math.max(0, Math.min(cols - 1, n1(body) - 1)); pendingWrap = false; return;
            case 'd': cy = Math.max(0, Math.min(rows - 1, n1(body) - 1)); pendingWrap = false; return;
            case 'a':
            case 'e': cx = Math.min(cols - 1, cx + n1(body)); pendingWrap = false; return;
            case 'J': eraseDisplay(n1OrDefault(body, 0)); return;
            case 'K': eraseLine(n1OrDefault(body, 0)); return;
            case 'X': eraseChars(n1(body)); return;
            case 'P': deleteChars(n1(body)); return;
            case '@': insertChars(n1(body)); return;
            case 'L': insertLines(n1(body)); return;
            case 'M': deleteLines(n1(body)); return;
            case 'S': scrollUp(n1(body), !altScreen); return;
            case 'T': scrollDown(n1(body)); return;
            case 's': savedCx = cx; savedCy = cy; return;
            case 'u':
                cx = Math.max(0, Math.min(cols - 1, savedCx));
                cy = Math.max(0, Math.min(rows - 1, savedCy));
                pendingWrap = false;
                return;
            default:
                return;
        }
    }

    private void enterAlt() {
        mainScreen = screen;
        mainHistory = new ArrayList<>(history);
        altScreen = true;
        history.clear();
        scrollOffset = 0;
        blankScreen();
    }

    private void exitAlt() {
        altScreen = false;
        if (mainScreen != null) {
            // 如果现在行列数变了，按当前 cols/rows 适配
            Line[] restored = new Line[rows];
            for (int r = 0; r < rows; r++) {
                Line line = new Line(cols);
                if (r < mainScreen.length && mainScreen[r] != null) {
                    Line old = mainScreen[r];
                    int n = Math.min(cols, old.ch.length);
                    System.arraycopy(old.ch, 0, line.ch, 0, n);
                    System.arraycopy(old.fg, 0, line.fg, 0, n);
                    System.arraycopy(old.bg, 0, line.bg, 0, n);
                    System.arraycopy(old.fl, 0, line.fl, 0, n);
                }
                restored[r] = line;
            }
            screen = restored;
        }
        if (mainHistory != null) {
            history.clear();
            history.addAll(mainHistory);
        }
        mainScreen = null;
        mainHistory = null;
        cx = Math.min(cx, cols - 1);
        cy = Math.min(cy, rows - 1);
    }

    private int n1(String body) {
        return n1OrDefault(body, 1);
    }

    private int n1OrDefault(String body, int def) {
        int[] ps = parseParams(body);
        if (ps.length == 0 || ps[0] <= 0) return def;
        return ps[0];
    }

    private static int[] parseParams(String body) {
        if (body == null || body.isEmpty()) return new int[0];
        String[] parts = body.split(";");
        int[] out = new int[Math.min(parts.length, 64)];
        int n = 0;
        for (String p : parts) {
            if (n >= out.length) break;
            try {
                out[n++] = p.isEmpty() ? 0 : Integer.parseInt(p.trim());
            } catch (Exception e) {
                String q = p;
                int colon = q.indexOf(':');
                if (colon >= 0) q = q.substring(0, colon);
                try {
                    out[n++] = q.isEmpty() ? 0 : Integer.parseInt(q.trim());
                } catch (Exception ignored) {
                    out[n++] = 0;
                }
            }
        }
        return Arrays.copyOf(out, n);
    }

    private void handleSgr(String body) {
        if (body == null || body.isEmpty()) {
            resetAttributes();
            return;
        }
        String[] parts = body.split("[;:]", -1);
        for (int i = 0; i < parts.length; i++) {
            int p;
            try {
                p = parts[i].isEmpty() ? 0 : Integer.parseInt(parts[i].trim());
            } catch (Exception e) {
                p = 0;
            }
            if (p == 0) {
                resetAttributes();
            } else if (p == 1) curBold = true;
            else if (p == 2) curDim = true;
            else if (p == 4) curUnderline = true;
            else if (p == 7) curInverse = true;
            else if (p == 22) { curBold = false; curDim = false; }
            else if (p == 24) curUnderline = false;
            else if (p == 27) curInverse = false;
            else if (p >= 30 && p <= 37) curFg = PALETTE[p - 30];
            else if (p == 39) curFg = DEF_FG;
            else if (p >= 40 && p <= 47) curBg = PALETTE[p - 40];
            else if (p == 49) curBg = DEF_BG;
            else if (p >= 90 && p <= 97) curFg = PALETTE[8 + (p - 90)];
            else if (p >= 100 && p <= 107) curBg = PALETTE[8 + (p - 100)];
            else if (p == 38 || p == 48) {
                boolean fg = p == 38;
                if (i + 1 < parts.length) {
                    int mode = parseIntSafe(parts[i + 1]);
                    if (mode == 5 && i + 2 < parts.length) {
                        int idx = parseIntSafe(parts[i + 2]);
                        int c = color256(idx);
                        if (fg) curFg = c; else curBg = c;
                        i += 2;
                    } else if (mode == 2) {
                        int j = i + 2;
                        // 冒号写法 38:2::r:g:b 会多一个空 colorspace 占位
                        if (j < parts.length && parts[j].isEmpty()) j++;
                        if (j + 2 < parts.length) {
                            int r = clamp255(parseIntSafe(parts[j]));
                            int g = clamp255(parseIntSafe(parts[j + 1]));
                            int b = clamp255(parseIntSafe(parts[j + 2]));
                            int c = 0xFF000000 | (r << 16) | (g << 8) | b;
                            if (fg) curFg = c; else curBg = c;
                            i = j + 2;
                        } else {
                            i = parts.length;
                        }
                    }
                }
            }
        }
    }

    private static int parseIntSafe(String s) {
        if (s == null || s.isEmpty()) return 0;
        try {
            return Integer.parseInt(s.trim());
        } catch (Exception e) {
            return 0;
        }
    }

    private static int clamp255(int v) {
        return v < 0 ? 0 : Math.min(255, v);
    }

    private static int color256(int idx) {
        if (idx < 0) return DEF_FG;
        if (idx < 16) return PALETTE[idx];
        if (idx < 232) {
            int n = idx - 16;
            int r = n / 36;
            int g = (n / 6) % 6;
            int b = n % 6;
            int[] lv = {0, 95, 135, 175, 215, 255};
            return 0xFF000000 | (lv[r] << 16) | (lv[g] << 8) | lv[b];
        }
        if (idx < 256) {
            int v = 8 + (idx - 232) * 10;
            return 0xFF000000 | (v << 16) | (v << 8) | v;
        }
        return DEF_FG;
    }

    private void eraseDisplay(int mode) {
        if (mode == 2 || mode == 3) {
            for (Line l : screen) l.clear(curFg, curBg);
            if (mode == 3) history.clear();
        } else if (mode == 0) {
            Line l = screen[cy];
            l.clear(curFg, curBg, cx, cols);
            for (int r = cy + 1; r < rows; r++) screen[r].clear(curFg, curBg);
        } else if (mode == 1) {
            for (int r = 0; r < cy; r++) screen[r].clear(curFg, curBg);
            screen[cy].clear(curFg, curBg, 0, cx + 1);
        }
    }

    private void eraseLine(int mode) {
        Line l = screen[cy];
        if (mode == 0) l.clear(curFg, curBg, cx, cols);
        else if (mode == 1) l.clear(curFg, curBg, 0, cx + 1);
        else l.clear(curFg, curBg);
    }

    private void eraseChars(int n) {
        Line l = screen[cy];
        l.clear(curFg, curBg, cx, cx + Math.max(1, n));
    }

    private void deleteChars(int n) {
        n = Math.max(1, n);
        Line l = screen[cy];
        for (int i = cx; i < cols; i++) {
            int src = i + n;
            if (src < cols) {
                l.ch[i] = l.ch[src];
                l.fg[i] = l.fg[src];
                l.bg[i] = l.bg[src];
                l.fl[i] = l.fl[src];
            } else {
                l.ch[i] = ' ';
                l.fg[i] = curFg;
                l.bg[i] = curBg;
                l.fl[i] = 0;
            }
        }
    }

    private void insertChars(int n) {
        n = Math.max(1, n);
        Line l = screen[cy];
        for (int i = cols - 1; i >= cx; i--) {
            int dst = i;
            int src = i - n;
            if (src >= cx) {
                l.ch[dst] = l.ch[src];
                l.fg[dst] = l.fg[src];
                l.bg[dst] = l.bg[src];
                l.fl[dst] = l.fl[src];
            } else {
                l.ch[dst] = ' ';
                l.fg[dst] = curFg;
                l.bg[dst] = curBg;
                l.fl[dst] = 0;
            }
        }
    }

    private void insertLines(int n) {
        n = Math.max(1, n);
        for (int r = rows - 1; r >= cy; r--) {
            int src = r - n;
            if (src >= cy) screen[r] = screen[src];
            else {
                screen[r] = new Line(cols);
                screen[r].clear(curFg, curBg);
            }
        }
    }

    private void deleteLines(int n) {
        n = Math.max(1, n);
        for (int r = cy; r < rows; r++) {
            int src = r + n;
            if (src < rows) screen[r] = screen[src];
            else {
                screen[r] = new Line(cols);
                screen[r].clear(curFg, curBg);
            }
        }
    }

    /* ==================== 绘制 ==================== */

    private int effectiveFg(int fg, int bg, byte fl) {
        int f = (fl & 4) != 0 ? bg : fg;
        if ((fl & 8) != 0) {
            int r = (f >> 16) & 255, g = (f >> 8) & 255, b = f & 255;
            f = 0xFF000000 | ((r * 6 / 10) << 16) | ((g * 6 / 10) << 8) | (b * 6 / 10);
        }
        return f;
    }

    private int effectiveBg(int fg, int bg, byte fl) {
        int b = (fl & 4) != 0 ? fg : bg;
        return b | 0xFF000000;
    }

    private Line lineAt(int globalIdx) {
        int hs = history.size();
        if (globalIdx < hs) return history.get(Math.max(0, globalIdx));
        int si = globalIdx - hs;
        if (si >= 0 && si < rows) return screen[si];
        return null;
    }

    @Override
    protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        synchronized (this) {
            int w = getWidth();
            int h = getHeight();
            if (w <= 0 || h <= 0) return;
            // 背景
            rectPaint.setColor(DEF_BG);
            canvas.drawRect(0, 0, w, h, rectPaint);
            int total = history.size() + rows;
            int off = Math.max(0, Math.min(history.size(), scrollOffset));
            int start = total - rows - off;
            for (int r = 0; r < rows; r++) {
                Line line = lineAt(start + r);
                if (line == null) continue;
                float y = r * cellH;
                // 背景色块（按同色合并）
                int c = 0;
                while (c < cols) {
                    int bg = effectiveBg(line.fg[c], line.bg[c], line.fl[c]);
                    int c2 = c + 1;
                    while (c2 < cols) {
                        int bg2 = effectiveBg(line.fg[c2], line.bg[c2], line.fl[c2]);
                        if (bg2 != bg) break;
                        c2++;
                    }
                    if (bg != DEF_BG) {
                        rectPaint.setColor(bg);
                        canvas.drawRect(c * cellW, y, c2 * cellW, y + cellH, rectPaint);
                    }
                    c = c2;
                }
                // 文本（ASCII 同色连续合并，宽字符单独按格画）
                int i = 0;
                StringBuilder run = new StringBuilder();
                int runStart = 0;
                int runFg = 0;
                boolean runBold = false, runUnder = false;
                while (i < cols) {
                    char ch = line.ch[i];
                    if (ch == 0) {
                        i++;
                        continue;
                    }
                    int fg = effectiveFg(line.fg[i], line.bg[i], line.fl[i]);
                    boolean bold = (line.fl[i] & 1) != 0;
                    boolean under = (line.fl[i] & 2) != 0;
                    int width = charWidth(ch);
                    if (width == 2) {
                        if (run.length() > 0) {
                            drawRun(canvas, run, runStart, runFg, runBold, runUnder, y);
                            run.setLength(0);
                        }
                        textPaint.setColor(fg);
                        textPaint.setTypeface(bold ? cjkBold : cjkRegular);
                        textPaint.setTextScaleX(1f);
                        // 中文宽字符：用系统 sans-serif 自然字形居中放进 2 格（与 PC 端 xterm 的中文回退一致），
                        // 只在字形本身超过 2 格时压缩，不再把中文横拉/缩小到变形。
                        String gs = String.valueOf(ch);
                        float gw = textPaint.measureText(gs);
                        float box = 2f * cellW;
                        float sx = gw > box && gw > 1f ? box / gw : 1f;
                        if (sx < 1f) textPaint.setTextScaleX(sx);
                        float drawX = i * cellW + Math.max(0f, (box - gw * sx) / 2f);
                        canvas.drawText(gs, drawX, y + baseline, textPaint);
                        textPaint.setTextScaleX(1f);
                        if (under) {
                            rectPaint.setColor(fg);
                            canvas.drawRect(i * cellW, y + cellH - 2, (i + 2) * cellW, y + cellH - 1, rectPaint);
                        }
                        i += 2;
                        continue;
                    }
                    if (ch == ' ' && !under) {
                        if (run.length() > 0) {
                            drawRun(canvas, run, runStart, runFg, runBold, runUnder, y);
                            run.setLength(0);
                        }
                        i++;
                        continue;
                    }
                    if (run.length() > 0 && (fg != runFg || bold != runBold || under != runUnder)) {
                        drawRun(canvas, run, runStart, runFg, runBold, runUnder, y);
                        run.setLength(0);
                    }
                    if (run.length() == 0) {
                        runStart = i;
                        runFg = fg;
                        runBold = bold;
                        runUnder = under;
                    }
                    run.append(ch);
                    i++;
                }
                if (run.length() > 0) drawRun(canvas, run, runStart, runFg, runBold, runUnder, y);
            }
            // 光标（本地滚动在底部且 cursorVisible 时显示）
            if (cursorVisible && off == 0 && cy >= 0 && cy < rows && cx >= 0 && cx <= cols) {
                float x = Math.min(cols - 1, cx) * cellW;
                float y = cy * cellH;
                rectPaint.setColor(0xFFFFFFFF);
                canvas.drawRect(x + 1, y + 2, x + Math.max(2f, cellW - 1), y + cellH - 2, rectPaint);
            }
        }
    }

    private void drawRun(Canvas canvas, StringBuilder run, int startCol, int fg, boolean bold, boolean under, float y) {
        if (run.length() == 0) return;
        textPaint.setColor(fg);
        textPaint.setTypeface(bold ? monoBold : mono);
        textPaint.setTextScaleX(1f);
        // 逐字符按格宽落位：ASCII 用等宽 DroidSansMono（自然宽度≈cellW，按格对齐），
        // 非 ASCII 单格符号用 sans-serif 回退；光标 col * cellW 才能紧贴最后一个字符。
        for (int j = 0; j < run.length(); j++) {
            char ch = run.charAt(j);
            boolean ascii = ch < 127;
            textPaint.setTypeface(ascii ? (bold ? monoBold : mono) : (bold ? cjkBold : cjkRegular));
            textPaint.setTextScaleX(1f);
            float adv = glyphAdvance(ch, bold, ascii);
            if (!(adv > 0.1f)) adv = cellW;
            float cellX = (startCol + j) * cellW;
            if (adv > cellW + 0.01f) {
                textPaint.setTextScaleX(cellW / adv);
                canvas.drawText(run, j, j + 1, cellX, y + baseline, textPaint);
                textPaint.setTextScaleX(1f);
            } else {
                float dx = Math.max(0f, (cellW - adv) / 2f);
                canvas.drawText(run, j, j + 1, cellX + dx, y + baseline, textPaint);
            }
        }
        if (under) {
            rectPaint.setColor(fg);
            canvas.drawRect(startCol * cellW, y + cellH - 2, (startCol + run.length()) * cellW, y + cellH - 1, rectPaint);
        }
    }

    /* ==================== 输入 ==================== */

    private void sendTextToPty(String text) {
        if (text == null || text.isEmpty()) return;
        // 输入法回车可能是 \n，pi/ConPTY 需要 \r
        String out = text.replace("\r\n", "\r").replace('\n', '\r');
        if (listener != null) listener.onInput(out);
    }

    @Override
    public boolean onCheckIsTextEditor() {
        return true;
    }

    @Override
    public InputConnection onCreateInputConnection(EditorInfo outAttrs) {
        outAttrs.inputType = InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS | InputType.TYPE_TEXT_FLAG_MULTI_LINE;
        outAttrs.imeOptions = EditorInfo.IME_FLAG_NO_EXTRACT_UI | EditorInfo.IME_FLAG_NO_FULLSCREEN | EditorInfo.IME_ACTION_NONE;
        return new BaseInputConnection(this, false) {
            @Override
            public boolean commitText(CharSequence text, int newCursorPosition) {
                sendTextToPty(text == null ? "" : text.toString());
                return true;
            }

            @Override
            public boolean setComposingText(CharSequence text, int newCursorPosition) {
                return true;
            }

            @Override
            public boolean finishComposingText() {
                return true;
            }

            @Override
            public boolean deleteSurroundingText(int beforeLength, int afterLength) {
                for (int i = 0; i < beforeLength; i++) sendTextToPty("\u007f");
                return true;
            }

            @Override
            public boolean sendKeyEvent(KeyEvent event) {
                if (event.getAction() == KeyEvent.ACTION_DOWN) {
                    return handleKeyCode(event.getKeyCode());
                }
                return true;
            }
        };
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (handleKeyCode(keyCode)) return true;
        // 软键盘字符走 commitText()；这里兜底实体键盘 / adb input text 的可见字符
        int meta = event.getMetaState();
        if ((meta & (KeyEvent.META_CTRL_ON | KeyEvent.META_ALT_ON)) == 0) {
            int cp = event.getUnicodeChar(meta);
            if (cp >= 0x20 && cp != 0x7f) {
                sendTextToPty(new String(Character.toChars(cp)));
                return true;
            }
        }
        return super.onKeyDown(keyCode, event);
    }

    private boolean handleKeyCode(int keyCode) {
        switch (keyCode) {
            case KeyEvent.KEYCODE_DEL:
                sendTextToPty("\u007f");
                return true;
            case KeyEvent.KEYCODE_ENTER:
            case KeyEvent.KEYCODE_NUMPAD_ENTER:
                sendTextToPty("\r");
                return true;
            case KeyEvent.KEYCODE_DPAD_UP:
                sendTextToPty("\u001b[A");
                return true;
            case KeyEvent.KEYCODE_DPAD_DOWN:
                sendTextToPty("\u001b[B");
                return true;
            case KeyEvent.KEYCODE_DPAD_LEFT:
                sendTextToPty("\u001b[D");
                return true;
            case KeyEvent.KEYCODE_DPAD_RIGHT:
                sendTextToPty("\u001b[C");
                return true;
            case KeyEvent.KEYCODE_ESCAPE:
                sendTextToPty("\u001b");
                return true;
            case KeyEvent.KEYCODE_TAB:
                sendTextToPty("\t");
                return true;
            default:
                return false;
        }
    }

    /* ==================== 触摸滚动 ==================== */

    private void stopFling() {
        flingRunning = false;
        flingV = 0f;
        removeCallbacks(flingTick);
    }

    private void applyScrollPixels(float dyPx) {
        if (remoteScroll) {
            touchAccPx += dyPx;
            float linePx = Math.max(6f, cellH);
            int lines = (int) (touchAccPx / linePx);
            if (lines != 0) {
                touchAccPx -= lines * linePx;
                int n = Math.min(8, Math.abs(lines));
                String key = lines > 0 ? KEY_F9 : KEY_F10;
                StringBuilder sb = new StringBuilder();
                for (int i = 0; i < n; i++) sb.append(key);
                pendingRemoteKeys.append(sb);
                scheduleRemoteFlush();
            }
            return;
        }
        // 本地 scrollback：手指下滑 dy>0 = 看更早内容 = scrollOffset 增加
        scrollAcc += dyPx / Math.max(1f, cellH);
        int lines = (int) scrollAcc;
        if (lines != 0) {
            scrollAcc -= lines;
            int max = history.size();
            int next = Math.max(0, Math.min(max, scrollOffset + lines));
            scrollOffset = next;
        }
    }

    private void scheduleRemoteFlush() {
        if (pendingRemoteFlush) return;
        pendingRemoteFlush = true;
        postOnAnimation(new Runnable() {
            @Override
            public void run() {
                pendingRemoteFlush = false;
                if (pendingRemoteKeys.length() == 0 || listener == null) return;
                String seq = pendingRemoteKeys.toString();
                pendingRemoteKeys.setLength(0);
                listener.onInput(seq);
            }
        });
    }

    @Override
    public boolean onTouchEvent(MotionEvent ev) {
        switch (ev.getActionMasked()) {
            case MotionEvent.ACTION_DOWN:
                stopFling();
                touchActive = true;
                dragging = false;
                downX = ev.getX();
                downY = ev.getY();
                lastY = downY;
                lastT = System.currentTimeMillis();
                velocity = 0f;
                touchAccPx = 0f;
                scrollAcc = 0f;
                return true;
            case MotionEvent.ACTION_MOVE: {
                if (!touchActive) return true;
                float x = ev.getX();
                float y = ev.getY();
                long now = System.currentTimeMillis();
                float dx = x - downX;
                float dyTotal = y - downY;
                if (!dragging) {
                    if (Math.abs(dyTotal) < TOUCH_START_PX || Math.abs(dyTotal) < Math.abs(dx)) {
                        return true;
                    }
                    dragging = true;
                    lastY = y;
                    lastT = now;
                }
                float dy = y - lastY;
                long dt = Math.max(1L, now - lastT);
                float inst = dy / dt;
                velocity = velocity * 0.55f + inst * 0.45f;
                lastY = y;
                lastT = now;
                applyScrollPixels(dy);
                if (!remoteScroll) invalidate();
                return true;
            }
            case MotionEvent.ACTION_UP: {
                touchActive = false;
                if (!dragging) {
                    requestFocus();
                    InputMethodManager imm = (InputMethodManager) getContext().getSystemService(Context.INPUT_METHOD_SERVICE);
                    if (imm != null) imm.showSoftInput(this, InputMethodManager.SHOW_IMPLICIT);
                    performClick();
                    return true;
                }
                if (Math.abs(velocity) >= 0.12f && System.currentTimeMillis() - lastT < 120) {
                    flingV = Math.max(-3.5f, Math.min(3.5f, velocity));
                    flingRunning = true;
                    flingLastFrame = 0;
                    postOnAnimation(flingTick);
                }
                return true;
            }
            case MotionEvent.ACTION_CANCEL: {
                touchActive = false;
                dragging = false;
                stopFling();
                return true;
            }
            default:
                return true;
        }
    }

    @Override
    public boolean performClick() {
        super.performClick();
        return true;
    }

    boolean isScrolledUp() {
        return scrollOffset > 0;
    }

    void scrollToBottom() {
        scrollOffset = 0;
        scrollAcc = 0;
        touchAccPx = 0;
        stopFling();
        invalidate();
    }
}
