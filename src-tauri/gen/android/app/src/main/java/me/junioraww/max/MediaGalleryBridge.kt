package me.junioraww.max

import android.Manifest
import android.app.AppOpsManager
import android.content.ContentResolver
import android.content.ContentUris
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Process
import android.os.SystemClock
import android.provider.MediaStore
import android.provider.Settings
import android.util.Log
import android.util.Size
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

object MediaGalleryBridge {
  private const val TAG = "MaxPlusMedia"
  private const val PERM_VISUAL_USER_SELECTED = "android.permission.READ_MEDIA_VISUAL_USER_SELECTED"
  private const val APP_OPS_MODE_ASK = 4 // MIUI / HyperOS custom "Ask" mode

  private data class MediaEntry(
    val id: Long,
    val contentUri: Uri,
    val name: String,
    val size: Long,
    val modified: Long,
    val isVideo: Boolean,
    val mimeType: String,
  )

  private data class AlbumAccumulator(
    val id: String,
    val name: String,
    val mediaType: String,
    var count: Int = 0,
    var latestModified: Long = -1L,
    var coverId: Long = -1L,
    var coverUri: Uri? = null,
    var coverIsVideo: Boolean = false,
  )

  private fun isPermissionAllowed(ctx: Context, permission: String): Boolean {
    if (ContextCompat.checkSelfPermission(ctx, permission) != PackageManager.PERMISSION_GRANTED) {
      return false
    }
    return try {
      val op = AppOpsManager.permissionToOp(permission) ?: return true
      val appOps = ctx.getSystemService(Context.APP_OPS_SERVICE) as? AppOpsManager ?: return true
      val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        appOps.unsafeCheckOpNoThrow(op, Process.myUid(), ctx.packageName)
      } else {
        @Suppress("DEPRECATION")
        appOps.checkOpNoThrow(op, Process.myUid(), ctx.packageName)
      }
      if (mode == AppOpsManager.MODE_IGNORED || mode == AppOpsManager.MODE_ERRORED || mode == APP_OPS_MODE_ASK) {
        Log.w(TAG, "AppOps blocked $permission: mode=$mode")
        false
      } else {
        true
      }
    } catch (t: Throwable) {
      Log.w(TAG, "AppOps check failed for $permission", t)
      true
    }
  }

  @JvmStatic
  fun getPermissionState(ctx: Context): String {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      val hasImages = isPermissionAllowed(ctx, Manifest.permission.READ_MEDIA_IMAGES)
      val hasVideo = isPermissionAllowed(ctx, Manifest.permission.READ_MEDIA_VIDEO)
      if (hasImages || hasVideo) {
        return "full"
      }
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE &&
        isPermissionAllowed(ctx, PERM_VISUAL_USER_SELECTED)
      ) {
        return "limited"
      }
      return "denied"
    }
    return if (isPermissionAllowed(ctx, Manifest.permission.READ_EXTERNAL_STORAGE)) {
      "full"
    } else {
      "denied"
    }
  }

  @JvmStatic
  fun hasAnyMediaPermission(ctx: Context): Boolean {
    return getPermissionState(ctx) != "denied"
  }

  @JvmStatic
  fun requestPermission(activity: MainActivity): String {
    val current = getPermissionState(activity)
    if (current == "full") return "full"

    val corePerms = when {
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU -> arrayOf(
        Manifest.permission.READ_MEDIA_IMAGES,
        Manifest.permission.READ_MEDIA_VIDEO,
      )
      else -> arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE)
    }
    val perms = when {
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE -> arrayOf(
        Manifest.permission.READ_MEDIA_IMAGES,
        Manifest.permission.READ_MEDIA_VIDEO,
        PERM_VISUAL_USER_SELECTED,
      )
      else -> corePerms
    }

    val prefs = activity.getSharedPreferences("maxplus_media_prefs", Context.MODE_PRIVATE)
    val wasRequestedBefore = prefs.getBoolean("media_perm_requested", false)
    val hadRationaleBefore = corePerms.any {
      ActivityCompat.shouldShowRequestPermissionRationale(activity, it)
    }
    val startMs = SystemClock.elapsedRealtime()

    val latch = CountDownLatch(1)
    activity.launchMediaPermissions(perms, latch)
    val completed = try {
      latch.await(60, TimeUnit.SECONDS)
    } catch (_: InterruptedException) {
      false
    }
    if (!completed) {
      Log.w(TAG, "requestPermission latch timed out after 60s")
    }
    prefs.edit().putBoolean("media_perm_requested", true).apply()

    val nextState = getPermissionState(activity)
    val elapsed = SystemClock.elapsedRealtime() - startMs
    if (nextState != "denied") {
      Log.d(TAG, "requestPermission granted: next=$nextState, elapsed=${elapsed}ms")
      return nextState
    }

    val hasRationaleAfter = corePerms.any {
      ActivityCompat.shouldShowRequestPermissionRationale(activity, it)
    }
    val permanentlyDenied = !hasRationaleAfter && (
      (!hadRationaleBefore && elapsed < 450L) ||
      (wasRequestedBefore && completed)
    )
    val result = if (permanentlyDenied) "blocked" else "denied"
    Log.d(
      TAG,
      "requestPermission result=$result, elapsed=${elapsed}ms, wasRequested=$wasRequestedBefore, " +
        "rationaleBefore=$hadRationaleBefore, rationaleAfter=$hasRationaleAfter, completed=$completed"
    )
    return result
  }

  @JvmStatic
  fun openAppSettings(ctx: Context): Boolean {
    return try {
      val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
        data = Uri.fromParts("package", ctx.packageName, null)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      ctx.startActivity(intent)
      true
    } catch (e: Throwable) {
      Log.e(TAG, "openAppSettings error", e)
      false
    }
  }

  private fun mediaCollectionUri(isVideo: Boolean): Uri {
    return if (isVideo) {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL)
      } else {
        MediaStore.Video.Media.EXTERNAL_CONTENT_URI
      }
    } else {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL)
      } else {
        MediaStore.Images.Media.EXTERNAL_CONTENT_URI
      }
    }
  }

  private fun queryCursor(
    ctx: Context,
    collectionUri: Uri,
    projection: Array<String>,
    selection: String,
    selectionArgs: Array<String>?,
    limit: Int?,
  ) = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
    val args = Bundle().apply {
      putString(ContentResolver.QUERY_ARG_SQL_SELECTION, selection)
      if (selectionArgs != null) {
        putStringArray(ContentResolver.QUERY_ARG_SQL_SELECTION_ARGS, selectionArgs)
      }
      putStringArray(ContentResolver.QUERY_ARG_SORT_COLUMNS, arrayOf(MediaStore.MediaColumns.DATE_MODIFIED))
      putInt(ContentResolver.QUERY_ARG_SORT_DIRECTION, ContentResolver.QUERY_SORT_DIRECTION_DESCENDING)
      if (limit != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        putInt(ContentResolver.QUERY_ARG_LIMIT, limit)
      }
    }
    ctx.contentResolver.query(collectionUri, projection, args, null)
  } else {
    ctx.contentResolver.query(
      collectionUri,
      projection,
      selection,
      selectionArgs,
      "${MediaStore.MediaColumns.DATE_MODIFIED} DESC",
    )
  }

  @JvmStatic
  fun queryAlbumsJson(ctx: Context): String {
    val permState = getPermissionState(ctx)
    if (permState == "denied") return "[]"

    val thumbDir = File(ctx.cacheDir, "media_thumbs").apply { if (!exists()) mkdirs() }
    val allowImages = permState == "limited" ||
      Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
      isPermissionAllowed(ctx, Manifest.permission.READ_MEDIA_IMAGES)
    val allowVideos = permState == "limited" ||
      Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
      isPermissionAllowed(ctx, Manifest.permission.READ_MEDIA_VIDEO)

    val allAcc = AlbumAccumulator("all", "Все медиа", "all")
    val photosAcc = AlbumAccumulator("photos", "Фото", "photo")
    val videosAcc = AlbumAccumulator("videos", "Видео", "video")
    val buckets = LinkedHashMap<String, AlbumAccumulator>()

    val projection = arrayOf(
      MediaStore.MediaColumns._ID,
      MediaStore.MediaColumns.BUCKET_ID,
      MediaStore.MediaColumns.BUCKET_DISPLAY_NAME,
      MediaStore.MediaColumns.DATE_MODIFIED,
    )
    val selection = "${MediaStore.MediaColumns.SIZE} > 0"

    fun scanCollection(isVideo: Boolean) {
      val collectionUri = mediaCollectionUri(isVideo)
      try {
        queryCursor(ctx, collectionUri, projection, selection, null, null)?.use { c ->
          val idCol = c.getColumnIndex(MediaStore.MediaColumns._ID)
          val bucketIdCol = c.getColumnIndex(MediaStore.MediaColumns.BUCKET_ID)
          val bucketNameCol = c.getColumnIndex(MediaStore.MediaColumns.BUCKET_DISPLAY_NAME)
          val modCol = c.getColumnIndex(MediaStore.MediaColumns.DATE_MODIFIED)

          while (c.moveToNext()) {
            val id = if (idCol >= 0) c.getLong(idCol) else -1L
            if (id < 0L) continue
            val mod = if (modCol >= 0) c.getLong(modCol) else 0L
            val contentUri = ContentUris.withAppendedId(collectionUri, id)

            fun record(acc: AlbumAccumulator) {
              acc.count++
              if (mod > acc.latestModified) {
                acc.latestModified = mod
                acc.coverId = id
                acc.coverUri = contentUri
                acc.coverIsVideo = isVideo
              }
            }

            record(allAcc)
            record(if (isVideo) videosAcc else photosAcc)

            val bucketId = if (bucketIdCol >= 0) c.getString(bucketIdCol) else null
            if (!bucketId.isNullOrBlank()) {
              val bucketName = (if (bucketNameCol >= 0) c.getString(bucketNameCol) else null)
                ?.takeIf { it.isNotBlank() } ?: "Папка"
              val acc = buckets.getOrPut(bucketId) {
                AlbumAccumulator(bucketId, bucketName, "all")
              }
              record(acc)
            }
          }
        }
      } catch (e: Throwable) {
        Log.e(TAG, "queryAlbumsJson scan error for $collectionUri", e)
      }
    }

    if (allowImages) scanCollection(isVideo = false)
    if (allowVideos) scanCollection(isVideo = true)

    val ordered = ArrayList<AlbumAccumulator>()
    if (allAcc.count > 0) ordered.add(allAcc)
    if (photosAcc.count > 0) ordered.add(photosAcc)
    if (videosAcc.count > 0) ordered.add(videosAcc)
    ordered.addAll(buckets.values.sortedByDescending { it.count })

    val result = JSONArray()
    for (acc in ordered) {
      val coverPath = acc.coverUri?.let { uri ->
        ensureThumbnail(ctx, uri, acc.coverId, acc.latestModified, acc.coverIsVideo, thumbDir)
      }
      val obj = JSONObject()
      obj.put("id", acc.id)
      obj.put("name", acc.name)
      obj.put("count", acc.count)
      obj.put("media_type", acc.mediaType)
      if (coverPath != null) obj.put("cover_path", coverPath)
      result.put(obj)
    }
    return result.toString()
  }

  @JvmStatic
  fun queryRecentMediaJson(
    ctx: Context,
    limit: Int,
    offset: Int = 0,
    albumId: String? = null,
    mediaType: String? = null,
  ): String {
    val permState = getPermissionState(ctx)
    if (permState == "denied") return "[]"

    val safeLimit = limit.coerceIn(1, 200)
    val safeOffset = offset.coerceAtLeast(0)
    val fetchCap = safeOffset + safeLimit

    val thumbDir = File(ctx.cacheDir, "media_thumbs").apply { if (!exists()) mkdirs() }
    val entries = ArrayList<MediaEntry>(fetchCap * 2)

    val normalizedType = mediaType?.lowercase()?.takeIf { it.isNotBlank() } ?: "all"
    val normalizedAlbum = albumId?.takeIf {
      it.isNotBlank() && it != "all" && it != "photos" && it != "videos"
    }

    val allowImages = (normalizedType == "all" || normalizedType == "photo") && (
      permState == "limited" ||
      Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
      isPermissionAllowed(ctx, Manifest.permission.READ_MEDIA_IMAGES)
    )
    val allowVideos = (normalizedType == "all" || normalizedType == "video") && (
      permState == "limited" ||
      Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
      isPermissionAllowed(ctx, Manifest.permission.READ_MEDIA_VIDEO)
    )

    if (allowImages) {
      queryCollection(ctx, mediaCollectionUri(false), isVideo = false, limit = fetchCap, albumId = normalizedAlbum, out = entries)
    }

    if (allowVideos) {
      queryCollection(ctx, mediaCollectionUri(true), isVideo = true, limit = fetchCap, albumId = normalizedAlbum, out = entries)
    }

    entries.sortWith(compareByDescending<MediaEntry> { it.modified }.thenByDescending { it.id })
    if (safeOffset >= entries.size) return "[]"
    val endIdx = (safeOffset + safeLimit).coerceAtMost(entries.size)
    val page = entries.subList(safeOffset, endIdx)

    val result = JSONArray()
    for (item in page) {
      val thumbPath = ensureThumbnail(ctx, item.contentUri, item.id, item.modified, item.isVideo, thumbDir)
      val obj = JSONObject()
      obj.put("path", item.contentUri.toString())
      if (thumbPath != null) obj.put("thumb_path", thumbPath)
      obj.put("name", item.name)
      obj.put("size", item.size)
      obj.put("modified", item.modified)
      obj.put("is_video", item.isVideo)
      obj.put("mime_type", item.mimeType)
      result.put(obj)
    }
    return result.toString()
  }

  private fun queryCollection(
    ctx: Context,
    collectionUri: Uri,
    isVideo: Boolean,
    limit: Int,
    albumId: String?,
    out: MutableList<MediaEntry>,
  ) {
    val projection = arrayOf(
      MediaStore.MediaColumns._ID,
      MediaStore.MediaColumns.DISPLAY_NAME,
      MediaStore.MediaColumns.SIZE,
      MediaStore.MediaColumns.DATE_MODIFIED,
      MediaStore.MediaColumns.MIME_TYPE,
    )
    val selection: String
    val selectionArgs: Array<String>?
    if (albumId != null) {
      selection = "${MediaStore.MediaColumns.SIZE} > 0 AND ${MediaStore.MediaColumns.BUCKET_ID} = ?"
      selectionArgs = arrayOf(albumId)
    } else {
      selection = "${MediaStore.MediaColumns.SIZE} > 0"
      selectionArgs = null
    }

    try {
      queryCursor(ctx, collectionUri, projection, selection, selectionArgs, limit)?.use { c ->
        val idCol = c.getColumnIndex(MediaStore.MediaColumns._ID)
        val nameCol = c.getColumnIndex(MediaStore.MediaColumns.DISPLAY_NAME)
        val sizeCol = c.getColumnIndex(MediaStore.MediaColumns.SIZE)
        val modCol = c.getColumnIndex(MediaStore.MediaColumns.DATE_MODIFIED)
        val mimeCol = c.getColumnIndex(MediaStore.MediaColumns.MIME_TYPE)

        var count = 0
        while (c.moveToNext() && count < limit) {
          val id = if (idCol >= 0) c.getLong(idCol) else -1L
          if (id < 0L) continue
          val mod = if (modCol >= 0) c.getLong(modCol) else 0L
          val size = if (sizeCol >= 0) c.getLong(sizeCol) else 0L
          val contentUri = ContentUris.withAppendedId(collectionUri, id)
          val defaultMime = if (isVideo) "video/mp4" else "image/jpeg"
          val mime = (if (mimeCol >= 0) c.getString(mimeCol) else null)
            ?.takeIf { it.isNotBlank() } ?: defaultMime
          val defaultExt = if (isVideo) "mp4" else "jpg"
          val name = (if (nameCol >= 0) c.getString(nameCol) else null)
            ?.takeIf { it.isNotBlank() } ?: "media_$id.$defaultExt"

          out.add(
            MediaEntry(
              id = id,
              contentUri = contentUri,
              name = name,
              size = size,
              modified = mod,
              isVideo = isVideo,
              mimeType = mime,
            )
          )
          count++
        }
      }
    } catch (e: Throwable) {
      Log.e(TAG, "queryCollection error for $collectionUri", e)
    }
  }

  private fun ensureThumbnail(
    ctx: Context,
    contentUri: Uri,
    id: Long,
    mod: Long,
    isVideo: Boolean,
    thumbDir: File,
  ): String? {
    val prefix = if (isVideo) "v" else "i"
    val thumbFile = File(thumbDir, "thumb_${prefix}_${id}_${mod}.jpg")
    if (thumbFile.exists() && thumbFile.length() > 0L) {
      return thumbFile.absolutePath
    }
    try {
      val bmp: Bitmap? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        ctx.contentResolver.loadThumbnail(contentUri, Size(240, 240), null)
      } else {
        @Suppress("DEPRECATION")
        if (isVideo) {
          MediaStore.Video.Thumbnails.getThumbnail(
            ctx.contentResolver,
            id,
            MediaStore.Video.Thumbnails.MINI_KIND,
            null,
          )
        } else {
          MediaStore.Images.Thumbnails.getThumbnail(
            ctx.contentResolver,
            id,
            MediaStore.Images.Thumbnails.MINI_KIND,
            null,
          )
        }
      }
      if (bmp != null) {
        FileOutputStream(thumbFile).use { out ->
          bmp.compress(Bitmap.CompressFormat.JPEG, 80, out)
        }
        bmp.recycle()
      }
    } catch (_: Throwable) {
      thumbFile.delete()
    }
    return if (thumbFile.exists() && thumbFile.length() > 0L) thumbFile.absolutePath else null
  }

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
