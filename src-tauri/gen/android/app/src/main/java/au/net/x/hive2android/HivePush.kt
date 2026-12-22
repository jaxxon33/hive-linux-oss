package au.net.x.hive2android

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.net.Uri
import android.os.Build
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.KeyStore
import java.security.MessageDigest
import javax.crypto.Cipher
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Phone notifications (FCM). hive-api sends data-only messages with no
 * message text; this builds the notification and its Settle / Snooze buttons,
 * and calls hive-api directly for them with the paired device token, so the
 * buttons work without opening the app.
 *
 * The server address and device token are the ones the Rust side keeps
 * (src-tauri/src/state.rs and keystore_android.rs): config.json and the
 * Keystore-encrypted secret file under <dataDir>/hive-desktop.
 */
object HivePush {
  private const val TAG = "HivePush"
  private const val LEGACY_CHANNEL_ID = "threads"
  const val CHANNEL_ID = "threads_v2"
  const val CHANNEL_DONE_ID = "done_v2"
  const val ACTION_SETTLE = "au.net.x.hive2android.SETTLE"
  const val ACTION_SNOOZE = "au.net.x.hive2android.SNOOZE_1H"
  const val EXTRA_CHANNEL = "hive.channelId"
  const val EXTRA_ROOT = "hive.rootId"
  const val EXTRA_LAST_ID = "hive.lastId"
  const val EXTRA_LAST_AT = "hive.lastAt"

  // Must match keystore_android.rs (SERVICE, KEY_ALIAS) and keystore.rs (ACCOUNT_DEVICE_TOKEN).
  private const val SERVICE = "au.net.x.hive-desktop"
  private const val KEY_ALIAS = "hive-secret-key-v2"
  private const val ACCOUNT_DEVICE_TOKEN = "device-token"

  private fun dir(context: Context) = File(context.applicationInfo.dataDir, "hive-desktop")

  fun serverUrl(context: Context): String? = try {
    JSONObject(File(dir(context), "config.json").readText()).optString("serverUrl").trimEnd('/').ifEmpty { null }
  } catch (e: Exception) {
    null
  }

  /** The one server whose secrets may still be saved without its address (state.rs, bind_legacy_credentials). */
  private fun legacyOrigin(context: Context): String? = try {
    JSONObject(File(dir(context), "state.json").readText()).optString("legacy_credential_origin")
  } catch (e: Exception) {
    null
  }

  /** The token this phone was paired with on `server`; null when not paired there. Same lookup as Vault::device_token. */
  fun deviceToken(context: Context, server: String): String? =
    secret(context, "$ACCOUNT_DEVICE_TOKEN|$server")
      ?: if (legacyOrigin(context) == server) secret(context, ACCOUNT_DEVICE_TOKEN) else null

  /** A secret keystore_android.rs saved, decrypted with the app's Keystore key. */
  private fun secret(context: Context, account: String): String? {
    val digest = MessageDigest.getInstance("SHA-256").digest("$SERVICE\u0000$account".toByteArray())
    val file = File(dir(context), "secrets/secret-" + digest.take(16).joinToString("") { "%02x".format(it) })
    if (!file.exists()) return null
    return try {
      val (iv, ct) = file.readText().split('.', limit = 2).map { Base64.decode(it, Base64.DEFAULT) }
      val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
      val key = keyStore.getKey(KEY_ALIAS, null) as? SecretKey ?: return null
      val cipher = Cipher.getInstance("${KeyProperties.KEY_ALGORITHM_AES}/GCM/NoPadding")
      cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
      String(cipher.doFinal(ct))
    } catch (e: Exception) {
      Log.w(TAG, "cannot read the device token: $e")
      null
    }
  }

  /** POST JSON to hive-api with the device token. Returns the HTTP status, or null when unpaired or offline. */
  private fun post(context: Context, path: String, body: JSONObject, triage: Boolean = false): Int? {
    val server = serverUrl(context) ?: return null
    val token = deviceToken(context, server) ?: return null
    return try {
      val conn = URL(server + path).openConnection() as HttpURLConnection
      conn.requestMethod = "POST"
      conn.instanceFollowRedirects = false
      conn.connectTimeout = 15000
      conn.readTimeout = 15000
      conn.doOutput = true
      conn.setRequestProperty("Authorization", "Device $token")
      conn.setRequestProperty("Content-Type", "application/json")
      if (triage) conn.setRequestProperty("x-buzz-triage", "1")
      conn.outputStream.use { it.write(body.toString().toByteArray()) }
      val status = conn.responseCode
      if (status !in 200..299) Log.w(TAG, "$path: HTTP $status")
      conn.disconnect()
      status
    } catch (e: Exception) {
      Log.w(TAG, "$path: $e")
      null
    }
  }

  /** The pairing and FCM token hive-api last accepted, so it is told again only when either changes. */
  @Volatile private var registered: String? = null

  /** Tell hive-api where to send this phone's notifications. Blocking; call off the main thread. */
  @Synchronized
  fun register(context: Context, fcmToken: String) {
    val server = serverUrl(context)
    val pairing = server?.let { deviceToken(context, it) }
    if (pairing == null) {
      registered = null
      Log.i(TAG, "register: skipped (not paired)")
      return
    }
    val key = "$server $pairing $fcmToken"
    if (key == registered) return
    val body = JSONObject()
      .put("token", fcmToken)
      .put("environment", "fcm")
      .put("deviceName", "Hive 2 (${Build.MODEL})")
    val status = post(context, "/api/push/register", body)
    if (status in 200..299) registered = key
    Log.i(TAG, "register: ${status ?: "offline"}")
  }

  fun settle(context: Context, rootId: String, lastId: String, lastAt: String): Boolean {
    val item = JSONObject().put("rootId", rootId).put("upTo", lastId).put("upToAt", lastAt)
    val body = JSONObject().put("action", "settle").put("items", JSONArray().put(item))
    return post(context, "/api/triage", body, triage = true) in 200..299
  }

  fun snoozeHour(context: Context, rootId: String): Boolean {
    val body = JSONObject().put("action", "snooze").put("rootIds", JSONArray().put(rootId)).put("preset", "1h")
    return post(context, "/api/triage", body, triage = true) in 200..299
  }

  private fun rawSoundUri(context: Context, resId: Int): Uri =
    Uri.parse("android.resource://${context.packageName}/$resId")

  private fun isDoneSound(data: Map<String, String>): Boolean = data["sound"] == "done"

  fun ensureChannel(context: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = context.getSystemService(NotificationManager::class.java)
    // Android channel sounds are immutable once created, so retire the pre-custom-sound channel.
    if (manager.getNotificationChannel(LEGACY_CHANNEL_ID) != null) {
      manager.deleteNotificationChannel(LEGACY_CHANNEL_ID)
    }
    val attrs = AudioAttributes.Builder()
      .setUsage(AudioAttributes.USAGE_NOTIFICATION)
      .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
      .build()
    if (manager.getNotificationChannel(CHANNEL_ID) == null) {
      val channel = NotificationChannel(CHANNEL_ID, "Needs you", NotificationManager.IMPORTANCE_HIGH).apply {
        setSound(rawSoundUri(context, R.raw.hive_needs_you), attrs)
      }
      manager.createNotificationChannel(channel)
    }
    if (manager.getNotificationChannel(CHANNEL_DONE_ID) == null) {
      val channel = NotificationChannel(CHANNEL_DONE_ID, "Done updates", NotificationManager.IMPORTANCE_DEFAULT).apply {
        setSound(rawSoundUri(context, R.raw.hive_done), attrs)
      }
      manager.createNotificationChannel(channel)
    }
  }

  private fun canNotify(context: Context) =
    Build.VERSION.SDK_INT < 33 ||
      ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

  private fun openIntent(context: Context, data: Map<String, String>): PendingIntent {
    val intent = Intent(context, MainActivity::class.java).apply {
      flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
      data["rootId"]?.let { putExtra(EXTRA_ROOT, it) }
      data["channelId"]?.let { putExtra(EXTRA_CHANNEL, it) }
    }
    val code = (data["rootId"] ?: "summary").hashCode()
    return PendingIntent.getActivity(context, code, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
  }

  private fun actionIntent(context: Context, action: String, data: Map<String, String>): PendingIntent {
    val intent = Intent(context, HiveActionReceiver::class.java).apply {
      this.action = action
      putExtra(EXTRA_ROOT, data["rootId"])
      putExtra(EXTRA_LAST_ID, data["lastId"])
      putExtra(EXTRA_LAST_AT, data["lastAt"])
    }
    val code = (action + data["rootId"]).hashCode()
    return PendingIntent.getBroadcast(context, code, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
  }

  /** Show (or replace) the notification for one FCM data message. */
  fun show(context: Context, data: Map<String, String>) {
    if (!canNotify(context)) return
    ensureChannel(context)
    val root = data["rootId"]
    val done = isDoneSound(data)
    val channelId = if (done) CHANNEL_DONE_ID else CHANNEL_ID
    val soundRes = if (done) R.raw.hive_done else R.raw.hive_needs_you
    val builder = NotificationCompat.Builder(context, channelId)
      .setSmallIcon(R.drawable.ic_stat_hive)
      .setContentTitle(data["title"] ?: "Hive")
      .setContentText(data["body"] ?: "New reply")
      .setPriority(if (done) NotificationCompat.PRIORITY_DEFAULT else NotificationCompat.PRIORITY_HIGH)
      .setCategory(NotificationCompat.CATEGORY_MESSAGE)
      .setSound(rawSoundUri(context, soundRes))
      .setAutoCancel(true)
      .setSilent(HiveFeedback.shouldMuteForegroundPush())
      .setContentIntent(openIntent(context, data))
    data["badge"]?.toIntOrNull()?.let { builder.setNumber(it) }
    if (data["kind"] == "thread" && root != null && data["lastId"] != null && data["lastAt"] != null) {
      builder.addAction(0, "Settle", actionIntent(context, ACTION_SETTLE, data))
      builder.addAction(0, "Snooze 1h", actionIntent(context, ACTION_SNOOZE, data))
    }
    try {
      NotificationManagerCompat.from(context).notify(root ?: "summary", 1, builder.build())
    } catch (e: SecurityException) {
      Log.w(TAG, "notify: $e")
    }
  }

  /** After a button failed: say so and keep a way into the thread. */
  fun showFailure(context: Context, rootId: String, what: String) {
    if (!canNotify(context)) return
    ensureChannel(context)
    val builder = NotificationCompat.Builder(context, CHANNEL_ID)
      .setSmallIcon(R.drawable.ic_stat_hive)
      .setContentTitle("Hive")
      .setContentText("Couldn't $what. Tap to open the thread.")
      .setAutoCancel(true)
      .setContentIntent(openIntent(context, mapOf("rootId" to rootId)))
    try {
      NotificationManagerCompat.from(context).notify(rootId, 1, builder.build())
    } catch (e: SecurityException) {
      Log.w(TAG, "notify: $e")
    }
  }
}
