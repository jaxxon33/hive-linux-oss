package au.net.x.hive2android

import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.provider.Settings
import android.util.Log
import android.view.View
import android.webkit.JavascriptInterface
import androidx.core.content.FileProvider
import androidx.core.view.WindowCompat
import org.json.JSONObject
import java.io.File

/**
 * The parts of a phone the page cannot reach itself, exposed to it as
 * `window.__hivePhone` (src/lib/phone.ts). Android calls these off the main thread.
 */
class HivePhone(private val activity: Activity) {
  private val context = activity.applicationContext

  // ---- "Message not sent" ----

  @JavascriptInterface
  fun send(step: String, id: String, kind: String, rootId: String) = SendNudge.page(context, step, id, kind, rootId)

  // ---- notifications ----

  /** The thread on screen, so its own replies arrive quietly. Empty for any other screen. */
  @JavascriptInterface
  fun setViewing(rootId: String) = HivePush.setViewing(rootId.ifEmpty { null })

  @JavascriptInterface
  fun notifications(): String = JSONObject()
    .put("on", HivePush.isOn(context))
    .put("allowed", HivePush.isAllowed(context))
    .toString()

  @JavascriptInterface
  fun setNotifications(on: Boolean) = HivePush.setOn(context, on)

  @JavascriptInterface
  fun openNotificationSettings() = onScreen {
    val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
    } else {
      Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null))
    }
    activity.startActivity(intent)
  }

  /** Clear inbox notifications and their launcher badge when nothing needs the owner. */
  @JavascriptInterface
  fun clearNotifications() = HivePush.clearNotifications(context)

  /** This phone was just approved: ask to notify, and register for notifications now. */
  @JavascriptInterface
  fun paired() = onScreen { (activity as? MainActivity)?.paired() }

  /** What the owner calls this phone, or its model. */
  @JavascriptInterface
  fun deviceName(): String =
    Settings.Global.getString(context.contentResolver, Settings.Global.DEVICE_NAME)?.trim()?.ifEmpty { null } ?: Build.MODEL

  // ---- widget ----

  /** The inbox the page just loaded; empty when it no longer has one. */
  @JavascriptInterface
  fun needsYou(json: String) = NeedsYouWidget.save(context, NeedsYou.parse(json))

  // ---- status and navigation bars ----

  /** The page's appearance, which can differ from the phone's. Kept for the next start. */
  @JavascriptInterface
  fun setDark(dark: Boolean) = onScreen {
    prefs(activity).edit().putBoolean(PREF_DARK, dark).apply()
    paintBars(activity)
  }

  // ---- text and photos ----

  @JavascriptInterface
  fun copy(text: String) = onScreen {
    activity.getSystemService(ClipboardManager::class.java)?.setPrimaryClip(ClipData.newPlainText("Hive", text))
  }

  /** Move a photo Rust downloaded into the gallery. Says where it went, or "" when it could not. */
  @JavascriptInterface
  fun savePhoto(name: String): String {
    val photo = photo(name) ?: return ""
    // Before Android 10 this needs a storage permission Hive does not ask for.
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return ""
    val resolver = context.contentResolver
    val folder = "${Environment.DIRECTORY_PICTURES}/Hive"
    val values = ContentValues().apply {
      put(MediaStore.Images.Media.DISPLAY_NAME, name)
      put(MediaStore.Images.Media.MIME_TYPE, type(name))
      put(MediaStore.Images.Media.RELATIVE_PATH, folder)
      put(MediaStore.Images.Media.IS_PENDING, 1)
    }
    var uri: Uri? = null
    return try {
      uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values) ?: return ""
      (resolver.openOutputStream(uri) ?: throw java.io.IOException("no stream")).use { out -> photo.inputStream().use { it.copyTo(out) } }
      resolver.update(uri, ContentValues().apply { put(MediaStore.Images.Media.IS_PENDING, 0) }, null, null)
      photo.delete()
      folder
    } catch (e: Exception) {
      Log.w(TAG, "savePhoto: $e")
      uri?.let { resolver.delete(it, null, null) }
      ""
    }
  }

  /** Offer a photo Rust downloaded to another app. */
  @JavascriptInterface
  fun sharePhoto(name: String): Boolean {
    val photo = photo(name) ?: return false
    val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", photo)
    onScreen {
      val send = Intent(Intent.ACTION_SEND).setType(type(name)).putExtra(Intent.EXTRA_STREAM, uri)
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      send.clipData = ClipData.newUri(context.contentResolver, name, uri)
      activity.startActivity(Intent.createChooser(send, null))
    }
    return true
  }

  /** Only a plain file name inside the folder core.rs `media_save` writes to. */
  private fun photo(name: String): File? {
    if (!Regex("[A-Za-z0-9_-][A-Za-z0-9._-]*").matches(name)) return null
    return File(context.cacheDir, "hive-photos/$name").takeIf { it.isFile }
  }

  private fun type(name: String) = when (name.substringAfterLast('.').lowercase()) {
    "png" -> "image/png"
    "webp" -> "image/webp"
    "gif" -> "image/gif"
    else -> "image/jpeg"
  }

  private fun onScreen(work: () -> Unit) = activity.runOnUiThread {
    try {
      work()
    } catch (e: Exception) {
      Log.w(TAG, "$e")
    }
  }

  companion object {
    private const val TAG = "HivePhone"
    private const val PREF_DARK = "dark"
    private fun prefs(context: Context) = context.getSharedPreferences("hive-phone", Context.MODE_PRIVATE)

    /** MainActivity keeps the page clear of Android's bars; paint what shows behind them like the page. Dark until the page says otherwise, as in theme.svelte.ts. */
    fun paintBars(activity: Activity) {
      val dark = prefs(activity).getBoolean(PREF_DARK, true)
      // --bg in src/app.css
      activity.findViewById<View>(android.R.id.content).setBackgroundColor(if (dark) 0xFF1E1E2E.toInt() else Color.WHITE)
      WindowCompat.getInsetsController(activity.window, activity.window.decorView).apply {
        isAppearanceLightStatusBars = !dark
        isAppearanceLightNavigationBars = !dark
      }
    }
  }
}
