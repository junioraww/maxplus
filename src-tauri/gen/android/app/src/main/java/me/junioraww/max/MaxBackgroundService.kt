package me.junioraww.max

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import java.util.concurrent.atomic.AtomicInteger

class MaxBackgroundService : Service() {

    companion object {
        const val SERVICE_NOTIFICATION_ID = 500000
        const val CHANNEL_ID = "me.junioraww.max.DAEMON_CHANNEL"
        const val ACTION_STOP_DAEMON = "me.junioraww.max.ACTION_STOP_DAEMON"
        const val ACTION_INCREMENT_COUNT = "me.junioraww.max.ACTION_INCREMENT_COUNT"
        const val ACTION_STOP_CALL_ALERTS = "me.junioraww.max.ACTION_STOP_CALL_ALERTS"
        private const val PREFS = "me_junioraww_max_daemon"
        private const val KEY_ENABLED = "daemon_enabled"
        private const val KEY_DELIVERED_COUNT = "delivered_count"

        @Volatile
        var isServiceRunning = false

        private val receivedNotificationCount = AtomicInteger(0)

        private fun restoreNotificationCount(context: Context) {
            val saved = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .getInt(KEY_DELIVERED_COUNT, 0)
            receivedNotificationCount.set(saved.coerceAtLeast(0))
        }

        @JvmStatic
        fun incrementNotificationCount(context: Context) {
            if (isServiceRunning) {
                val next = receivedNotificationCount.incrementAndGet()
                context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                    .edit()
                    .putInt(KEY_DELIVERED_COUNT, next)
                    .apply()
                refreshNotification(context)
            } else if (isEnabled(context)) {
                val intent = Intent(context, MaxBackgroundService::class.java).apply {
                    action = ACTION_INCREMENT_COUNT
                }
                try {
                    context.startService(intent)
                } catch (_: Throwable) {}
            }
        }

        fun refreshNotification(context: Context) {
            try {
                val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
                manager.notify(SERVICE_NOTIFICATION_ID, buildServiceNotification(context))
            } catch (e: Throwable) {
                Log.w("MaxPlus", "Failed to refresh service notification", e)
            }
        }

        fun buildServiceNotification(context: Context): Notification {
            val stopIntent = PendingIntent.getBroadcast(
                context,
                101,
                Intent(context, DaemonControlReceiver::class.java).apply {
                    action = ACTION_STOP_DAEMON
                },
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )

            val openIntent = PendingIntent.getActivity(
                context,
                102,
                Intent(context, MainActivity::class.java).apply {
                    flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
                },
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )

            val count = receivedNotificationCount.get()
            val contentText = if (count > 0) {
                "Фоновые уведомления · $count"
            } else {
                "Фоновые уведомления"
            }

            return NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle("MAX+")
                .setContentText(contentText)
                .setOngoing(true)
                .setSilent(true)
                .setShowWhen(false)
                .setOnlyAlertOnce(true)
                .setPriority(NotificationCompat.PRIORITY_MIN)
                .setCategory(NotificationCompat.CATEGORY_SERVICE)
                .setContentIntent(openIntent)
                .addAction(0, "Отключить", stopIntent)
                .build()
        }

        fun isEnabled(context: Context): Boolean {
            return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .getBoolean(KEY_ENABLED, true)
        }

        fun setEnabled(context: Context, enabled: Boolean) {
            val editor = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .edit()
                .putBoolean(KEY_ENABLED, enabled)
            if (!enabled) {
                receivedNotificationCount.set(0)
                editor.putInt(KEY_DELIVERED_COUNT, 0)
            }
            editor.apply()
        }

        fun start(context: Context) {
            if (context.packageName == "ru.oneme.app") return
            if (!isEnabled(context)) return
            val intent = Intent(context, MaxBackgroundService::class.java)
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    ContextCompat.startForegroundService(context, intent)
                } else {
                    context.startService(intent)
                }
            } catch (e: Throwable) {
                Log.e("MaxPlus", "MaxBackgroundService start failed", e)
            }
        }

        fun stop(context: Context) {
            try {
                context.stopService(Intent(context, MaxBackgroundService::class.java))
            } catch (e: Throwable) {
                Log.e("MaxPlus", "MaxBackgroundService stop failed", e)
            }
        }

        @JvmStatic
        fun acquireTemporaryWakeLock(context: Context, durationMs: Long = 10000L) {
            try {
                val powerManager = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
                val wakeLock = powerManager?.newWakeLock(
                    PowerManager.PARTIAL_WAKE_LOCK,
                    "MaxPlus:EventWakeLock"
                )
                wakeLock?.acquire(durationMs)
            } catch (e: Throwable) {
                Log.w("MaxPlus", "Failed to acquire temporary WakeLock", e)
            }
        }
    }

    private var connectivityManager: ConnectivityManager? = null
    private var networkCallback: ConnectivityManager.NetworkCallback? = null

    private external fun startDaemonNative(appDir: String, account: Long)
    private external fun stopDaemonNative()
    private external fun onNetworkChangedNative()

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        try {
            System.loadLibrary("maxplus_lib")
        } catch (e: Throwable) {
            Log.e("MaxPlus", "MaxBackgroundService: failed to load maxplus_lib", e)
        }

        if (MainActivity.appContext == null) {
            MainActivity.appContext = applicationContext
        }
        NotificationHelper.customContext = applicationContext
        CallNotificationManager.customContext = applicationContext

        ensureNotificationChannel()
        registerNetworkCallback()
        isServiceRunning = true
        restoreNotificationCount(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        Log.d("MaxPlusBG", "onStartCommand: action=${intent?.action}")
        if (intent?.action == ACTION_STOP_CALL_ALERTS) {
            CallNotificationManager.cancelCallNotification(this)
            if (!isEnabled(this)) {
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
                return START_NOT_STICKY
            }
            startForegroundServiceNotification()
            return START_STICKY
        }

        if (!isEnabled(this)) {
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return START_NOT_STICKY
        }

        startForegroundServiceNotification()

        if (intent?.action == ACTION_INCREMENT_COUNT) {
            incrementNotificationCount(this)
            return START_STICKY
        }

        val appDir = applicationInfo.dataDir
        try {
            startDaemonNative(appDir, 0L)
        } catch (e: Throwable) {
            Log.e("MaxPlusBG", "startDaemonNative error", e)
        }

        return START_STICKY
    }

    override fun onDestroy() {
        isServiceRunning = false
        CallNotificationManager.cancelCallNotification(this)
        unregisterNetworkCallback()
        try {
            stopDaemonNative()
        } catch (e: Throwable) {
            Log.e("MaxPlus", "stopDaemonNative error", e)
        }
        stopForeground(STOP_FOREGROUND_REMOVE)
        super.onDestroy()
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        if (isEnabled(this)) {
            try {
                onNetworkChangedNative()
            } catch (_: Throwable) {}
            refreshNotification(this)
        }
        super.onTaskRemoved(rootIntent)
    }

    private fun ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val existing = manager.getNotificationChannel(CHANNEL_ID)
            if (existing == null || existing.name != "Фоновые уведомления") {
                val channel = NotificationChannel(
                    CHANNEL_ID,
                    "Фоновые уведомления",
                    NotificationManager.IMPORTANCE_MIN
                ).apply {
                    description = "Поддержание соединения для входящих звонков и сообщений"
                    setShowBadge(false)
                    enableLights(false)
                    enableVibration(false)
                    setSound(null, null)
                }
                manager.createNotificationChannel(channel)
            }
        }
    }

    private fun startForegroundServiceNotification() {
        val notification = buildServiceNotification(this)

        val fgType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING
        } else {
            0
        }
        ServiceCompat.startForeground(this, SERVICE_NOTIFICATION_ID, notification, fgType)
    }

    private fun registerNetworkCallback() {
        try {
            connectivityManager = getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
            val request = NetworkRequest.Builder()
                .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                .build()

            var hasSeenInitialAvailable = false
            networkCallback = object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    if (!hasSeenInitialAvailable) {
                        hasSeenInitialAvailable = true
                        return
                    }
                    onNetworkChangedNative()
                }

                override fun onLost(network: Network) {
                    onNetworkChangedNative()
                }
            }
            connectivityManager?.registerNetworkCallback(request, networkCallback!!)
        } catch (e: Throwable) {
            Log.w("MaxPlus", "Failed to register network callback", e)
        }
    }

    private fun unregisterNetworkCallback() {
        try {
            networkCallback?.let { connectivityManager?.unregisterNetworkCallback(it) }
            networkCallback = null
        } catch (_: Throwable) {}
    }
}
