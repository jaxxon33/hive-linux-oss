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

  private var webView: WebView? = null
  /** A thread a tapped notification asked for, until the web app takes it. */
  private var pendingOpen: Pair<String?, String>? = null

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
    takeOpenRequest(intent)
  }

  override fun onResume() {
    super.onResume()
    HiveFeedback.setForeground(true)
  }

  override fun onPause() {
    HiveFeedback.setForeground(false)
    // Pairing happens inside the page, so register by the time the app is left.
    registerForPush()
    super.onPause()
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    takeOpenRequest(intent)
  }

  // Ask for the notification permission (Android 13+), and register this
  // phone with hive-api on every start.
  private fun setUpNotifications() {
    HivePush.ensureChannel(this)
    if (Build.VERSION.SDK_INT >= 33 &&
      checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
    ) {
      requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
    }
    registerForPush()
  }

  // Skipped quietly until the app is paired, and while nothing has changed.
  private fun registerForPush() {
    FirebaseMessaging.getInstance().token
      .addOnSuccessListener { token -> thread { HivePush.register(applicationContext, token) } }
      .addOnFailureListener { e -> android.util.Log.w("HivePush", "no FCM token: $e") }
  }

  private fun takeOpenRequest(intent: Intent?) {
    val root = intent?.getStringExtra(HivePush.EXTRA_ROOT) ?: return
    pendingOpen = intent.getStringExtra(HivePush.EXTRA_CHANNEL) to root
    intent.removeExtra(HivePush.EXTRA_ROOT)
    deliverOpen(0)
  }

  // App.svelte sets window.__hiveOpenThread once it has loaded, so retry
  // for a few seconds after a cold start.
  private fun deliverOpen(attempt: Int) {
    val (channel, root) = pendingOpen ?: return
    val view = webView
    if (view == null) {
      if (attempt < 40) Handler(Looper.getMainLooper()).postDelayed({ deliverOpen(attempt + 1) }, 250)
      return
    }
    val args = JSONObject.quote(root) + "," + (channel?.let { JSONObject.quote(it) } ?: "null")
    view.evaluateJavascript("window.__hiveOpenThread ? window.__hiveOpenThread($args) : false") { done ->
      if (done == "true") pendingOpen = null
      else if (attempt < 40) Handler(Looper.getMainLooper()).postDelayed({ deliverOpen(attempt + 1) }, 250)
    }
  }

  // The back button and gesture ask the app (App.svelte's __hiveBack) to close a
  // dialog or go up one level. At the top level it answers false and Android
  // leaves the app as usual.
  override fun onWebViewCreate(webView: WebView) {
    this.webView = webView
    webView.addJavascriptInterface(HiveFeedback(applicationContext), "__hiveFeedback")
    val callback = object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        webView.evaluateJavascript("window.__hiveBack ? window.__hiveBack() : false") { handled ->
          if (handled != "true") {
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
