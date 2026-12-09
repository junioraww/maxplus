package me.junioraww.max

import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import android.util.Log
import android.webkit.MimeTypeMap
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.util.UUID
import java.util.concurrent.Executors

object ShareBridge {
  private const val TAG = "MaxPlusShare"
  private const val INTAKE_DIR = "shared_intake"
  private const val MAX_ITEMS = 30
  private val executor = Executors.newSingleThreadExecutor()

  @JvmStatic
  external fun notifyShareReceivedNative(payloadJson: String)

  fun isShareIntent(intent: Intent?): Boolean {
    val action = intent?.action ?: return false
    return action == Intent.ACTION_SEND || action == Intent.ACTION_SEND_MULTIPLE
  }

  fun processIntent(context: Context, intent: Intent?) {
    if (!isShareIntent(intent) || intent == null) return

    val uris = extractUris(intent).take(MAX_ITEMS)
    val text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()
    val subject = intent.getStringExtra(Intent.EXTRA_SUBJECT)
    val intentMime = intent.type

    intent.action = Intent.ACTION_MAIN
    intent.removeExtra(Intent.EXTRA_STREAM)
    intent.removeExtra(Intent.EXTRA_TEXT)
    intent.removeExtra(Intent.EXTRA_SUBJECT)

    if (uris.isEmpty() && text.isNullOrBlank()) return

    val appCtx = context.applicationContext
    executor.execute {
      try {
        val itemsArr = JSONArray()
        for (uri in uris) {
          val materialized = materializeUri(appCtx, uri, intentMime)
          if (materialized != null) {
            itemsArr.put(materialized)
          }
        }
        if (itemsArr.length() == 0 && text.isNullOrBlank()) return@execute

        val root = JSONObject().apply {
          put("items", itemsArr)
          if (!text.isNullOrBlank()) put("text", text)
          if (!subject.isNullOrBlank()) put("subject", subject)
          put("source", "android")
        }
        notifyShareReceivedNative(root.toString())
      } catch (e: Throwable) {
        Log.e(TAG, "processIntent error", e)
      }
    }
  }

  private fun extractUris(intent: Intent): List<Uri> {
    return if (intent.action == Intent.ACTION_SEND_MULTIPLE) {
      val list = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
      } else {
        @Suppress("DEPRECATION")
        intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)
      }
      list?.filterNotNull() ?: emptyList()
    } else {
      val single = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
      } else {
        @Suppress("DEPRECATION")
        intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)
      }
      if (single != null) listOf(single) else emptyList()
    }
  }

  private fun materializeUri(ctx: Context, uri: Uri, intentMime: String?): JSONObject? {
    val resolver = ctx.contentResolver
    val mime = detectMime(resolver, uri, intentMime)
    val displayName = queryName(resolver, uri) ?: defaultName(uri, mime)
    val safeName = sanitizeFilename(displayName)
    val intakeDir = File(ctx.cacheDir, INTAKE_DIR).apply { if (!exists()) mkdirs() }
    val ext = safeName.substringAfterLast('.', "").takeIf { it.isNotEmpty() && it.length <= 16 }
    val outFile = File(
      intakeDir,
      if (ext != null) "${UUID.randomUUID()}.$ext" else UUID.randomUUID().toString()
    )

    return try {
      resolver.openInputStream(uri)?.use { input ->
        FileOutputStream(outFile).use { output ->
          input.copyTo(output)
        }
      } ?: return null

      if (outFile.length() <= 0L) {
        outFile.delete()
        return null
      }

      val isVideo = mime.startsWith("video/")
      val isImage = mime.startsWith("image/") && mime != "image/gif"
      JSONObject().apply {
        put("path", outFile.absolutePath)
        put("name", displayName)
        put("mime_type", mime)
        put("size", outFile.length())
        put("is_video", isVideo || mime == "image/gif")
        put("is_image", isImage)
      }
    } catch (e: Throwable) {
      Log.w(TAG, "Failed to read shared uri: $uri", e)
      outFile.delete()
      null
    }
  }

  private fun detectMime(resolver: ContentResolver, uri: Uri, fallbackMime: String?): String {
    val fromResolver = try {
      resolver.getType(uri)
    } catch (_: Throwable) {
      null
    }
    if (!fromResolver.isNullOrBlank() && fromResolver != "*/*") {
      return fromResolver
    }
    val ext = MimeTypeMap.getFileExtensionFromUrl(uri.toString())
    if (!ext.isNullOrBlank()) {
      val guessed = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext.lowercase())
      if (!guessed.isNullOrBlank()) return guessed
    }
    if (!fallbackMime.isNullOrBlank() && fallbackMime != "*/*") {
      return fallbackMime
    }
    return "application/octet-stream"
  }

  private fun queryName(resolver: ContentResolver, uri: Uri): String? {
    if (uri.scheme == ContentResolver.SCHEME_FILE) {
      return uri.lastPathSegment
    }
    return try {
      resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
        val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
        if (idx >= 0 && cursor.moveToFirst()) cursor.getString(idx) else null
      }
    } catch (_: Throwable) {
      null
    }
  }

  private fun defaultName(uri: Uri, mime: String): String {
    val last = uri.lastPathSegment?.substringAfterLast('/')
    if (!last.isNullOrBlank() && last.contains('.')) return last
    val ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime) ?: "bin"
    return "shared_${System.currentTimeMillis()}.$ext"
  }

  private fun sanitizeFilename(name: String): String {
    val cleaned = name.replace(Regex("[^A-Za-z0-9._-]"), "_")
    return if (cleaned.length <= 64) cleaned else cleaned.takeLast(64)
  }
}
