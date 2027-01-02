package top.yaowoo.stock;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** 开机后如果上次是「盯盘中」→ 自动把常驻服务拉起来（不用手动点开 App） */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        String a = intent.getAction();
        if (Intent.ACTION_BOOT_COMPLETED.equals(a) && Prefs.watching(context)) {
            try {
                AlertsService.start(context);
            } catch (Throwable ignored) {
                // 后台启动前台服务被系统限制时就算了，打开 App 会重新判断
            }
        }
    }
}
