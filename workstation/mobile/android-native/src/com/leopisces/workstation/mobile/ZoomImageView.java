package com.leopisces.workstation.mobile;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Matrix;
import android.graphics.RectF;
import android.view.GestureDetector;
import android.view.MotionEvent;
import android.view.ScaleGestureDetector;
import android.widget.ImageView;

/** 原生图片预览用的可缩放 ImageView：双指缩放、双击放大/还原、放大后拖动查看（纯矩阵变换，不引第三方库）。 */
class ZoomImageView extends ImageView {
    private final Matrix matrix = new Matrix();
    private final Matrix baseMatrix = new Matrix();
    private final float[] vals = new float[9];
    private final RectF drawRect = new RectF();
    private final ScaleGestureDetector scaleDetector;
    private final GestureDetector gestureDetector;
    private float baseScale = 1f;
    private static final float MAX_ZOOM = 6f;
    private boolean hasBitmap = false;

    ZoomImageView(Context context) {
        super(context);
        setScaleType(ScaleType.MATRIX);
        scaleDetector = new ScaleGestureDetector(context, new ScaleGestureDetector.SimpleOnScaleGestureListener() {
            @Override
            public boolean onScale(ScaleGestureDetector detector) {
                if (!hasBitmap) return false;
                float factor = detector.getScaleFactor();
                matrix.getValues(vals);
                float cur = vals[Matrix.MSCALE_X];
                float target = Math.max(baseScale * 0.9f, Math.min(baseScale * MAX_ZOOM, cur * factor));
                factor = target / cur;
                matrix.postScale(factor, factor, detector.getFocusX(), detector.getFocusY());
                constrain();
                setImageMatrix(matrix);
                return true;
            }
        });
        gestureDetector = new GestureDetector(context, new GestureDetector.SimpleOnGestureListener() {
            @Override
            public boolean onScroll(MotionEvent e1, MotionEvent e2, float distanceX, float distanceY) {
                if (!hasBitmap) return false;
                matrix.getValues(vals);
                if (vals[Matrix.MSCALE_X] <= baseScale * 1.01f) return false;
                matrix.postTranslate(-distanceX, -distanceY);
                constrain();
                setImageMatrix(matrix);
                return true;
            }

            @Override
            public boolean onDoubleTap(MotionEvent e) {
                if (!hasBitmap) return false;
                matrix.getValues(vals);
                float cur = vals[Matrix.MSCALE_X];
                if (cur > baseScale * 1.5f) {
                    matrix.set(baseMatrix);
                } else {
                    float target = baseScale * 2.4f;
                    float factor = target / cur;
                    matrix.postScale(factor, factor, e.getX(), e.getY());
                    constrain();
                }
                setImageMatrix(matrix);
                return true;
            }

            @Override
            public boolean onSingleTapConfirmed(MotionEvent e) {
                return false;
            }
        });
    }

    @Override
    public void setImageBitmap(Bitmap bm) {
        super.setImageBitmap(bm);
        hasBitmap = bm != null;
        if (hasBitmap) post(this::fitCenter);
    }

    @Override
    protected void onSizeChanged(int w, int h, int oldw, int oldh) {
        super.onSizeChanged(w, h, oldw, oldh);
        if (hasBitmap) fitCenter();
    }

    private void fitCenter() {
        android.graphics.drawable.Drawable d = getDrawable();
        int vw = getWidth();
        int vh = getHeight();
        if (d == null || vw <= 0 || vh <= 0) return;
        int iw = d.getIntrinsicWidth();
        int ih = d.getIntrinsicHeight();
        if (iw <= 0 || ih <= 0) return;
        float scale = Math.min(vw / (float) iw, vh / (float) ih);
        baseScale = scale;
        baseMatrix.reset();
        baseMatrix.postScale(scale, scale);
        baseMatrix.postTranslate((vw - iw * scale) / 2f, (vh - ih * scale) / 2f);
        matrix.set(baseMatrix);
        setImageMatrix(matrix);
    }

    private void constrain() {
        android.graphics.drawable.Drawable d = getDrawable();
        if (d == null) return;
        drawRect.set(0, 0, d.getIntrinsicWidth(), d.getIntrinsicHeight());
        matrix.mapRect(drawRect);
        int vw = getWidth();
        int vh = getHeight();
        float dx = 0f, dy = 0f;
        if (drawRect.width() <= vw) dx = vw / 2f - drawRect.centerX();
        else if (drawRect.left > 0) dx = -drawRect.left;
        else if (drawRect.right < vw) dx = vw - drawRect.right;
        if (drawRect.height() <= vh) dy = vh / 2f - drawRect.centerY();
        else if (drawRect.top > 0) dy = -drawRect.top;
        else if (drawRect.bottom < vh) dy = vh - drawRect.bottom;
        if (dx != 0f || dy != 0f) matrix.postTranslate(dx, dy);
    }

    @Override
    public boolean onTouchEvent(MotionEvent event) {
        if (!hasBitmap) return super.onTouchEvent(event);
        scaleDetector.onTouchEvent(event);
        gestureDetector.onTouchEvent(event);
        return true;
    }
}
