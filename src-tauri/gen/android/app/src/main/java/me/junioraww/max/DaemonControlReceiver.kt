package me.junioraww.max

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class DaemonControlReceiver : BroadcastReceiver() {
    private external fun onDaemonDisabledNative(appDir: String)

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == MaxBackgroundService.ACTION_STOP_DAEMON) {
            MaxBackgroundService.setEnabled(context, false)
            MaxBackgroundService.stop(context)
            MaxDaemonWatchdogWorker.cancel(context)
            try {
                System.loadLibrary("maxplus_lib")
            } catch (_: Throwable) {}
            try {
                onDaemonDisabledNative(context.applicationInfo.dataDir)
            } catch (_: Throwable) {}
        }
    }
}
