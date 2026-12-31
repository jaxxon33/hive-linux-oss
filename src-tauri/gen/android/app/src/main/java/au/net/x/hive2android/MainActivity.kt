package au.net.x.hive2android

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.View
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.google.firebase.messaging.FirebaseMessaging
import org.json.JSONObject
import kotlin.concurrent.thread

class MainActivity : TauriActivity() {
  // Back goes up one level in Hive, not back through web history (see onWebViewCreate).
  override val handleBackNavigation: Boolean = false

  private val mainHandler = Handler(Looper.getMainLooper())
  private var openRetry: Runnable? = null
  private var webView: WebView? = null
  private var voice: HiveVoice? = null
  /** The page function (and its arguments) a notification, link or share asked for, until the web app takes it. */
  private var pendingOpen: Pair<String, String>? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    // Android 15+ draws apps edge to edge, so the web view would sit under the
    // status bar and its top buttons could not be tapped. Pad the content by
    // the system bars, the camera cutout and the keyboard.
    val content = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val bars = insets.getInsets(
        WindowInsetsCompat.Type.systemBars() or
          WindowInsetsCompat.Type.displayCutout() or
          WindowInsetsCompat.Type.ime()
      )
      view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
      WindowInsetsCompat.CONSUMED
    }
    setUpNotifications()
    // Reopening Hive from Recents repeats the old intent, which must not start another thread.
    val old = savedInstanceState != null || (intent?.flags ?: 0) and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0
    if (!old) takeOpenRequest(intent)
  }

  override fun onResume() {
    super.onResume()
    HiveFeedback.setForeground(true)
    SendNudge.resumed(this)
  }

  override fun onPause() {
    HiveFeedback.setForeground(false)
    SendNudge.paused()
    // Pairing happens inside the page, so register by the time the app is left.
    registerForPush()
    super.onPause()
  }

  override fun onStop() {
    SendNudge.stopped(this)
    voice?.interrupted()
    super.onStop()
  }

  override fun onDestroy() {
    openRetry?.let { mainHandler.removeCallbacks(it) }
    openRetry = null
    voice?.destroy()
    voice = null
    webView = null
    super.onDestroy()
  }

  override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
    super.onRequestPermissionsResult(requestCode, permissions, grantResults)
    if (requestCode == HiveVoice.MICROPHONE_REQUEST) {
      voice?.microphoneAnswered(grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED)
    }
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    takeOpenRequest(intent)
  }

  // Register this phone with hive-api on every start. Asking to notify waits
  // until it is paired, as on the iPhone: before that nothing can arrive.
  private fun setUpNotifications() {
    HivePush.ensureChannel(this)
    registerForPush()
    // Reading the pairing uses the Keystore, which can be slow.
    thread {
      if (HivePush.isPaired(applicationContext)) runOnUiThread { askToNotify() }
    }
  }

  /** The page just paired this phone. */
  fun paired() {
    askToNotify()
    registerForPush()
  }

  /** Android 13+ asks the owner. Android itself stops asking after two refusals. */
  private fun askToNotify() {
    if (isFinishing || isDestroyed || Build.VERSION.SDK_INT < 33 || !HivePush.isOn(this)) return
    if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
      requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
    }
  }

  // Skipped quietly until the app is paired, and while nothing has changed.
  private fun registerForPush() {
    FirebaseMessaging.getInstance().token
      .addOnSuccessListener { token -> thread { HivePush.register(applicationContext, token) } }
      .addOnFailureListener { e -> android.util.Log.w("HivePush", "no FCM token: $e") }
  }

  private fun takeOpenRequest(intent: Intent?) {
    val root = intent?.getStringExtra(HivePush.EXTRA_ROOT)
    val link = intent?.data?.takeIf { it.scheme == "hive2" }
    val shared = if (intent?.action == Intent.ACTION_SEND) intent.getStringExtra(Intent.EXTRA_TEXT) else null
    val linkedRoot = link?.takeIf { it.host == "thread" }?.path?.drop(1)?.takeIf { it.matches(Regex("[0-9a-fA-F]{1,128}")) }
    pendingOpen = when {
      root != null -> {
        val channel = intent.getStringExtra(HivePush.EXTRA_CHANNEL)?.let { JSONObject.quote(it) } ?: "null"
        "__hiveOpenThread" to "${JSONObject.quote(root)},$channel"
      }
      linkedRoot != null -> "__hiveOpenThread" to "${JSONObject.quote(linkedRoot)},null"
      link != null -> "__hiveNewThread" to JSONObject.quote(link.toString())
      shared != null -> {
        val subject = intent?.getStringExtra(Intent.EXTRA_SUBJECT)?.let { JSONObject.quote(it) } ?: "null"
        "__hiveShare" to "${JSONObject.quote(shared)},$subject"
      }
      else -> return
    }
    intent?.removeExtra(HivePush.EXTRA_ROOT)
    deliverOpen(0)
  }

  private fun scheduleOpenRetry(attempt: Int) {
    openRetry?.let { mainHandler.removeCallbacks(it) }
    openRetry = null
    if (isFinishing || isDestroyed || attempt >= 40) return
    val task = Runnable {
      openRetry = null
      deliverOpen(attempt + 1)
    }
    openRetry = task
    mainHandler.postDelayed(task, 250)
  }

  // App.svelte sets these functions once it has loaded, so retry
  // for a few seconds after a cold start.
  private fun deliverOpen(attempt: Int) {
    if (isFinishing || isDestroyed) return
    val request = pendingOpen ?: return
    val view = webView
    if (view == null) {
      scheduleOpenRetry(attempt)
      return
    }
    val (function, args) = request
    view.evaluateJavascript("window.$function ? window.$function($args) : false") { done ->
      if (isFinishing || isDestroyed) return@evaluateJavascript
      // A newer request may have replaced this one; it has its own retries.
      if (pendingOpen !== request) return@evaluateJavascript
      if (done == "true") {
        openRetry?.let { mainHandler.removeCallbacks(it) }
        openRetry = null
        pendingOpen = null
      } else {
        scheduleOpenRetry(attempt)
      }
    }
  }

  // The back button and gesture ask the app (App.svelte's __hiveBack) to close a
  // dialog or go up one level. At the top level it answers false and Android
  // leaves the app as usual.
  override fun onWebViewCreate(webView: WebView) {
    this.webView = webView
    webView.addJavascriptInterface(HiveFeedback(applicationContext), "__hiveFeedback")
    SendNudge.reset()
    webView.addJavascriptInterface(HivePhone(this), "__hivePhone")
    voice?.destroy()
    voice = HiveVoice(this, webView).also { webView.addJavascriptInterface(it, "__hiveVoice") }
    val callback = object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        if (isFinishing || isDestroyed) return
        webView.evaluateJavascript("window.__hiveBack ? window.__hiveBack() : false") { handled ->
          if (handled != "true" && !isFinishing && !isDestroyed) {
            isEnabled = false
            onBackPressedDispatcher.onBackPressed()
            isEnabled = true
          }
        }
      }
    }
    onBackPressedDispatcher.addCallback(this, callback)
  }
}
