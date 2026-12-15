package me.junioraww.max

import android.content.Context
import android.graphics.Bitmap
import android.net.Uri
import android.util.Log
import java.io.File
import java.io.FileOutputStream

object MediaGalleryBridge {
  private const val TAG = "MaxPlusMedia"

  @JvmStatic
  fun extractVideoThumbnail(ctx: Context, source: String): String? {
    if (source.isBlank()) return null
    val thumbDir = File(ctx.cacheDir, "video_thumbs").apply { if (!exists()) mkdirs() }
    val digest = java.security.MessageDigest.getInstance("SHA-256").digest(source.toByteArray())
    val key = digest.joinToString("") { "%02x".format(it) }.take(32)
    val thumbFile = File(thumbDir, "$key.jpg")
    if (thumbFile.exists() && thumbFile.length() > 0L) {
      return thumbFile.absolutePath
    }

    val retriever = android.media.MediaMetadataRetriever()
    return try {
      if (source.startsWith("content://")) {
        retriever.setDataSource(ctx, Uri.parse(source))
      } else {
        val clean = source.removePrefix("file://")
        retriever.setDataSource(clean)
      }
      val raw = retriever.getFrameAtTime(
        100_000L,
        android.media.MediaMetadataRetriever.OPTION_CLOSEST_SYNC,
      ) ?: retriever.getFrameAtTime(0L)
      if (raw != null) {
        val maxSide = 512
        val w = raw.width
        val h = raw.height
        val scaled = if (w > maxSide || h > maxSide) {
          val scale = maxSide.toFloat() / maxOf(w, h).toFloat()
          Bitmap.createScaledBitmap(
            raw,
            maxOf(1, (w * scale).toInt()),
            maxOf(1, (h * scale).toInt()),
            true,
          )
        } else {
          raw
        }
        FileOutputStream(thumbFile).use { out ->
          scaled.compress(Bitmap.CompressFormat.JPEG, 85, out)
        }
        if (scaled !== raw) scaled.recycle()
        raw.recycle()
      }
      if (thumbFile.exists() && thumbFile.length() > 0L) thumbFile.absolutePath else null
    } catch (e: Throwable) {
      Log.w(TAG, "extractVideoThumbnail error for $source", e)
      thumbFile.delete()
      null
    } finally {
      try {
        retriever.release()
      } catch (_: Throwable) {}
    }
  }
}
