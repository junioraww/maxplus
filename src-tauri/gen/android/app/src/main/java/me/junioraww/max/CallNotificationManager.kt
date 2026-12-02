package me.junioraww.max

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.graphics.Color
import android.media.AudioAttributes
import android.media.Ringtone
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import androidx.core.app.NotificationCompat
import androidx.core.app.Person
import androidx.core.graphics.drawable.IconCompat

object CallNotificationManager {
  const val CALL_NOTIFICATION_ID = 987654
  const val ONGOING_CALL_NOTIFICATION_ID = 987655
  const val CALL_CHANNEL_ID = "me.junioraww.max.CALLS"
  private const val CALL_CHANNEL_NAME = "Входящие вызовы"
  const val ONGOING_CALL_CHANNEL_ID = "me.junioraww.max.ONGOING_CALLS"
  private const val ONGOING_CALL_CHANNEL_NAME = "Активный звонок"
  private const val PREFS_NAME = "me_junioraww_max_call_prefs"
  private const val KEY_SOUND = "call_sound"
  private const val KEY_VIBRATION = "call_vibration"
  private const val KEY_ENABLED = "call_enabled"

  @Volatile
  private var activeRingtone: Ringtone? = null

  @Volatile
  private var activeVibrator: Vibrator? = null

  @Volatile
  private var callScreenWakeLock: android.os.PowerManager.WakeLock? = null

  @Volatile
  var customContext: Context? = null

  private fun acquireScreenWakeLock(context: Context) {
    try {
      releaseScreenWakeLock()
      val powerManager = context.getSystemService(Context.POWER_SERVICE) as? android.os.PowerManager
      callScreenWakeLock = powerManager?.newWakeLock(
        @Suppress("DEPRECATION")
        (android.os.PowerManager.SCREEN_BRIGHT_WAKE_LOCK or android.os.PowerManager.ACQUIRE_CAUSES_WAKEUP),
        "MaxPlus:IncomingCallScreenWake"
      )?.apply {
        setReferenceCounted(false)
        acquire(30000L)
      }
    } catch (e: Throwable) {
      android.util.Log.w("MaxPlus", "Failed to acquire call screen wake lock", e)
    }
  }

  private fun releaseScreenWakeLock() {
    try {
      callScreenWakeLock?.let {
        if (it.isHeld) {
          it.release()
        }
      }
    } catch (_: Throwable) {}
    callScreenWakeLock = null
  }

  private external fun isAccountPrivacyActiveNative(account: Long, appDir: String): Boolean
  private external fun isCallNotificationsEnabledNative(account: Long, appDir: String): Boolean

  fun getPrefs(context: Context): SharedPreferences {
    return context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
  }

  @JvmStatic
  fun syncCallSettings(sound: Boolean, vibration: Boolean, enabled: Boolean) {
    val ctx = customContext ?: MainActivity.appContext ?: MainActivity.instance?.applicationContext ?: return
    getPrefs(ctx).edit()
      .putBoolean(KEY_SOUND, sound)
      .putBoolean(KEY_VIBRATION, vibration)
      .putBoolean(KEY_ENABLED, enabled)
      .apply()
  }

  @JvmStatic
  fun cancelCallNotificationFromNative() {
    val ctx = customContext ?: MainActivity.appContext ?: MainActivity.instance?.applicationContext ?: return
    cancelCallNotification(ctx)
  }

  @JvmStatic
  fun showOngoingCallNotificationFromNative(peerId: Long, peerName: String, startTimeMs: Long, account: Long) {
    val ctx = customContext ?: MainActivity.appContext ?: MainActivity.instance?.applicationContext ?: return
    showOngoingCallNotification(ctx, peerId, peerName, startTimeMs, account)
  }

  @JvmStatic
  fun cancelOngoingCallNotificationFromNative() {
    val ctx = customContext ?: MainActivity.appContext ?: MainActivity.instance?.applicationContext ?: return
    cancelOngoingCallNotification(ctx)
  }

  fun showIncomingCallNotification(context: Context, data: Map<String, String>) {
    val prefs = getPrefs(context)
    if (!prefs.getBoolean(KEY_ENABLED, true)) return

    val conversationId = data["conversationId"] ?: data["vcId"] ?: data["conference_id"] ?: data["cid"] ?: data["chat_id"] ?: data["call_id"] ?: ""
    val callerId = data["callerId"] ?: data["suid"] ?: data["caller_id"] ?: data["from"] ?: ""
    val explicitAccount = (data["account_id"] ?: data["explicit_account"])?.toLongOrNull()
      ?: (data["c"]?.toLongOrNull()?.takeIf { it > 1000L })
    val callerIdLong = callerId.toLongOrNull() ?: 0L
    val chatIdLong = (data["chat_id"] ?: data["cid"] ?: data["conversationId"])?.toLongOrNull() ?: callerIdLong

    val helper = NotificationHelper(context)
    val account = if (explicitAccount != null && explicitAccount > 0L) {
      explicitAccount
    } else if (chatIdLong > 0L) {
      helper.resolveAccountForChat(chatIdLong)
    } else {
      0L
    }

    if (!helper.isNotificationsEnabled(account)) return
    val callEnabledForAccount = try {
      isCallNotificationsEnabledNative(account, context.applicationInfo.dataDir)
    } catch (_: Throwable) {
      true
    }
    if (!callEnabledForAccount) return
    if (chatIdLong > 0L && helper.isChatMuted(account, chatIdLong)) return
    if (callerIdLong > 0L && helper.isChatMuted(account, callerIdLong)) return

    createCallChannel(context)

    val soundEnabled = prefs.getBoolean(KEY_SOUND, true)
    val vibrationEnabled = prefs.getBoolean(KEY_VIBRATION, true)
    val rawCallerName = data["userName"] ?: data["title"] ?: data["callerName"] ?: data["caller_name"] ?: data["name"]
    val callerName = rawCallerName?.takeIf { it.isNotBlank() && !it.startsWith("Пользователь ") && !it.startsWith("User ") }
      ?: if (callerId.isNotEmpty()) "Пользователь $callerId" else "Входящий вызов"
    val isVideo = data["isVideo"]?.toBoolean() ?: data["video"]?.toBoolean() ?: (data["iv"] == "1" || data["iv"] == "true")
    val vcp = data["vcp"] ?: data["conversationParams"] ?: data["voiceChannelParams"] ?: ""

    val callDataJson = org.json.JSONObject().apply {
      put("conversationId", conversationId)
      put("callerId", callerId)
      put("callerName", callerName)
      put("isVideo", isVideo)
      put("vcp", vcp)
    }.toString()

    val dismissIntent = Intent(context, CallDismissReceiver::class.java).apply {
      action = "${context.packageName}.ACTION_DISMISS_CALL"
      putExtra("conversationId", conversationId)
      putExtra("callerId", callerId)
      putExtra("vcp", vcp)
      putExtra("call_data", callDataJson)
    }
    val dismissPendingIntent = PendingIntent.getBroadcast(
      context,
      101,
      dismissIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )

    val answerIntent = Intent(context, MainActivity::class.java).apply {
      action = "${context.packageName}.ACTION_ANSWER_CALL"
      flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
      putExtra("call_action", "answer")
      putExtra("conversationId", conversationId)
      putExtra("callerId", callerId)
      putExtra("callerName", callerName)
      putExtra("isVideo", isVideo)
      putExtra("vcp", vcp)
      putExtra("call_data", callDataJson)
    }
    val answerPendingIntent = PendingIntent.getActivity(
      context,
      102,
      answerIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )

    val fullScreenIntent = Intent(context, MainActivity::class.java).apply {
      action = "${context.packageName}.ACTION_INCOMING_CALL"
      flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
      putExtra("call_action", "show_incoming")
      putExtra("conversationId", conversationId)
      putExtra("callerId", callerId)
      putExtra("callerName", callerName)
      putExtra("isVideo", isVideo)
      putExtra("vcp", vcp)
      putExtra("call_data", callDataJson)
    }
    val fullScreenPendingIntent = PendingIntent.getActivity(
      context,
      103,
      fullScreenIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )

    val isPrivacyActive = try {
      isAccountPrivacyActiveNative(account, context.applicationInfo.dataDir)
    } catch (_: Throwable) {
      false
    }
    val isCurrentlyLocked = !AppState.isAppInForeground || AppState.isAppLocked
    val hideCaller = isPrivacyActive && isCurrentlyLocked
    val displayCallerName = if (hideCaller) "Вам звонят!" else callerName

    val avatarBitmap = if (hideCaller) null else AvatarHelper.getAvatar(context, callerIdLong, callerName, null, account)
    val callerPersonBuilder = Person.Builder()
      .setName(displayCallerName)
      .setKey(callerId)
      .setImportant(true)
    if (avatarBitmap != null) {
      callerPersonBuilder.setIcon(IconCompat.createWithBitmap(avatarBitmap))
    }
    val callerPerson = callerPersonBuilder.build()

    val titleText = if (isVideo) "Входящий видеозвонок" else "Входящий звонок"
    val contentText = displayCallerName

    val builder = NotificationCompat.Builder(context, CALL_CHANNEL_ID)
      .setSmallIcon(R.drawable.ic_notification)
      .setContentTitle(titleText)
      .setContentText(contentText)
      .setPriority(NotificationCompat.PRIORITY_MAX)
      .setCategory(NotificationCompat.CATEGORY_CALL)
      .setAutoCancel(false)
      .setOngoing(true)
      .setSilent(true)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setFullScreenIntent(fullScreenPendingIntent, true)
      .setContentIntent(fullScreenPendingIntent)

    if (avatarBitmap != null) {
      builder.setLargeIcon(avatarBitmap)
    }

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      builder.setStyle(
        NotificationCompat.CallStyle.forIncomingCall(
          callerPerson,
          dismissPendingIntent,
          answerPendingIntent
        )
      )
    } else {
      builder.addAction(
        R.drawable.ic_notification,
        "Отклонить",
        dismissPendingIntent
      )
      builder.addAction(
        R.drawable.ic_notification,
        "Ответить",
        answerPendingIntent
      )
    }

    val notificationManager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    notificationManager.notify(CALL_NOTIFICATION_ID, builder.build())
    MaxBackgroundService.incrementNotificationCount(context)

    acquireScreenWakeLock(context)
    playAlerts(context, soundEnabled, vibrationEnabled)
  }

  fun showOngoingCallNotification(
    context: Context,
    peerId: Long,
    peerName: String,
    startTimeMs: Long,
    account: Long
  ) {
    createOngoingCallChannel(context)

    val hangupIntent = Intent(context, CallDismissReceiver::class.java).apply {
      action = "${context.packageName}.ACTION_HANGUP_CALL"
      putExtra("callerId", peerId.toString())
    }
    val hangupPendingIntent = PendingIntent.getBroadcast(
      context,
      104,
      hangupIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )

    val openIntent = Intent(context, MainActivity::class.java).apply {
      flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
      putExtra("call_action", "show_active")
    }
    val openPendingIntent = PendingIntent.getActivity(
      context,
      105,
      openIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )

    val avatarBitmap = AvatarHelper.getAvatar(context, peerId, peerName, null, account)
    val callerPerson = Person.Builder()
      .setName(peerName)
      .setKey(peerId.toString())
      .setIcon(IconCompat.createWithBitmap(avatarBitmap))
      .setImportant(true)
      .build()

    val builder = NotificationCompat.Builder(context, ONGOING_CALL_CHANNEL_ID)
      .setSmallIcon(R.drawable.ic_notification)
      .setLargeIcon(avatarBitmap)
      .setContentTitle("Звонок")
      .setContentText(peerName)
      .setPriority(NotificationCompat.PRIORITY_DEFAULT)
      .setCategory(NotificationCompat.CATEGORY_CALL)
      .setAutoCancel(false)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setUsesChronometer(true)
      .setWhen(startTimeMs)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setContentIntent(openPendingIntent)
      .addAction(
        R.drawable.ic_notification,
        "Сбросить",
        hangupPendingIntent
      )

    val notificationManager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    var shown = false
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      try {
        val styleBuilder = NotificationCompat.Builder(context, ONGOING_CALL_CHANNEL_ID)
          .setSmallIcon(R.drawable.ic_notification)
          .setLargeIcon(avatarBitmap)
          .setContentTitle("Звонок")
          .setContentText(peerName)
          .setPriority(NotificationCompat.PRIORITY_DEFAULT)
          .setCategory(NotificationCompat.CATEGORY_CALL)
          .setAutoCancel(false)
          .setOngoing(true)
          .setOnlyAlertOnce(true)
          .setUsesChronometer(true)
          .setWhen(startTimeMs)
          .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
          .setContentIntent(openPendingIntent)
          .setStyle(
            NotificationCompat.CallStyle.forOngoingCall(
              callerPerson,
              hangupPendingIntent
            )
          )
        notificationManager.notify(ONGOING_CALL_NOTIFICATION_ID, styleBuilder.build())
        shown = true
      } catch (_: Throwable) {}
    }

    if (!shown) {
      try {
        notificationManager.notify(ONGOING_CALL_NOTIFICATION_ID, builder.build())
      } catch (_: Throwable) {}
    }
  }

  fun cancelOngoingCallNotification(context: Context) {
    val notificationManager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    notificationManager.cancel(ONGOING_CALL_NOTIFICATION_ID)
  }

  fun cancelCallNotification(context: Context) {
    stopAlerts()
    releaseScreenWakeLock()
    val notificationManager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    notificationManager.cancel(CALL_NOTIFICATION_ID)
    if (!MaxBackgroundService.isServiceRunning && MaxBackgroundService.isEnabled(context)) {
      try {
        val intent = Intent(context, MaxBackgroundService::class.java).apply {
          action = MaxBackgroundService.ACTION_STOP_CALL_ALERTS
        }
        context.startService(intent)
      } catch (_: Throwable) {}
    }
  }

  private fun playAlerts(context: Context, sound: Boolean, vibration: Boolean) {
    stopAlerts()
    if (sound) {
      try {
        val alertUri: Uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
          ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
          ?: android.provider.Settings.System.DEFAULT_RINGTONE_URI
        val ringtone = RingtoneManager.getRingtone(context.applicationContext, alertUri)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
          ringtone.audioAttributes = AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build()
        }
        ringtone.play()
        activeRingtone = ringtone
      } catch (e: Throwable) {
        android.util.Log.e("MaxPlus", "Failed to play call ringtone", e)
      }
    }

    if (vibration) {
      try {
        val vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
          val vm = context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as VibratorManager
          vm.defaultVibrator
        } else {
          @Suppress("DEPRECATION")
          context.getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
        }
        val pattern = longArrayOf(0, 800, 800, 800, 800)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          vibrator.vibrate(VibrationEffect.createWaveform(pattern, 0))
        } else {
          @Suppress("DEPRECATION")
          vibrator.vibrate(pattern, 0)
        }
        activeVibrator = vibrator
      } catch (e: Throwable) {
        android.util.Log.e("MaxPlus", "Failed to vibrate for call", e)
      }
    }
  }

  fun stopAlerts() {
    releaseScreenWakeLock()
    try {
      activeRingtone?.stop()
    } catch (_: Throwable) {}
    activeRingtone = null

    try {
      activeVibrator?.cancel()
    } catch (_: Throwable) {}
    activeVibrator = null
  }

  private fun createCallChannel(context: Context) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val notificationManager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      val existing = notificationManager.getNotificationChannel(CALL_CHANNEL_ID)
      if (existing == null) {
        val soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
          ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
          ?: android.provider.Settings.System.DEFAULT_RINGTONE_URI
        val audioAttrs = AudioAttributes.Builder()
          .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
          .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
          .build()

        val channel = NotificationChannel(
          CALL_CHANNEL_ID,
          CALL_CHANNEL_NAME,
          NotificationManager.IMPORTANCE_HIGH
        ).apply {
          description = "Уведомления о входящих аудио и видеозвонках"
          enableLights(true)
          lightColor = Color.GREEN
          lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
          setSound(soundUri, audioAttrs)
          enableVibration(true)
        }
        notificationManager.createNotificationChannel(channel)
      }
    }
  }

  private fun createOngoingCallChannel(context: Context) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val notificationManager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      val existing = notificationManager.getNotificationChannel(ONGOING_CALL_CHANNEL_ID)
      if (existing == null) {
        val channel = NotificationChannel(
          ONGOING_CALL_CHANNEL_ID,
          ONGOING_CALL_CHANNEL_NAME,
          NotificationManager.IMPORTANCE_DEFAULT
        ).apply {
          description = "Уведомление о текущем активном вызове"
          enableLights(false)
          enableVibration(false)
          setSound(null, null)
          lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
        }
        notificationManager.createNotificationChannel(channel)
      }
    }
  }
}
