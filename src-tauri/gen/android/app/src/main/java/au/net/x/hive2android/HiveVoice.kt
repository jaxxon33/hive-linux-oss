package au.net.x.hive2android

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.speech.RecognitionListener
import android.speech.RecognitionSupport
import android.speech.RecognitionSupportCallback
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.util.Log
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.annotation.RequiresApi
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit

/**
 * Listening and reading aloud, exposed to the page as `window.__hiveVoice`
 * (src/lib/voice/audio.ts). What to say and when is all decided there.
 *
 * Speech becomes text on this phone only: the on-device recognizer is the only
 * one used, so a phone without one (before Android 12) cannot listen.
 *
 * Android calls the page's methods off the main thread. Everything here runs on
 * the main thread, in the order the page asked.
 */
class HiveVoice(private val activity: Activity, private val page: WebView) {
  private val main = Handler(Looper.getMainLooper())
  private val audio = activity.getSystemService(AudioManager::class.java)

  /** The page has the phone's audio, between `begin` and `end`. */
  private var active = false
  private var listening: Listening? = null

  // ---- can this phone listen? ----

  private val asking = mutableListOf<String>()
  /** The language found by `prepare`; null leaves it to the phone. */
  private var language: String? = null

  @JavascriptInterface
  fun prepare(id: String) = onMain {
    if (activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
      checkRecognizer(id)
    } else {
      asking += id
      activity.requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), MICROPHONE_REQUEST)
    }
  }

  fun microphoneAnswered(granted: Boolean) {
    val ids = asking.toList()
    asking.clear()
    for (id in ids) if (granted) checkRecognizer(id) else prepared(id, "denied")
  }

  private fun prepared(id: String, state: String) = tell("prepared", id) { put("state", state) }

  private fun checkRecognizer(id: String) {
    language = Locale.getDefault().toLanguageTag()
    when {
      Build.VERSION.SDK_INT < 31 || !SpeechRecognizer.isOnDeviceRecognitionAvailable(activity) -> prepared(id, "unsupported")
      Build.VERSION.SDK_INT < 33 -> prepared(id, "ready")
      else -> checkLanguage(id)
    }
  }

  @RequiresApi(33)
  private fun checkLanguage(id: String) {
    val wanted = Locale.getDefault().toLanguageTag()
    val probe = SpeechRecognizer.createOnDeviceSpeechRecognizer(activity)
    var answered = false
    fun answer(state: String, keepProbe: Long = 0) {
      if (answered) return
      answered = true
      main.postDelayed({ probe.destroy() }, keepProbe)
      prepared(id, state)
    }
    // Some phones never say: then try, and let listening report a problem.
    main.postDelayed({ answer("ready") }, 3000)
    probe.checkRecognitionSupport(recognize(wanted), activity.mainExecutor, object : RecognitionSupportCallback {
      override fun onSupportResult(support: RecognitionSupport) {
        val found = VoiceWords.language(wanted, support.installedOnDeviceLanguages,
          support.pendingOnDeviceLanguages, support.supportedOnDeviceLanguages)
        when (found) {
          is VoiceWords.Language.Use -> {
            language = found.tag
            answer("ready")
          }
          is VoiceWords.Language.Download -> {
            if (!answered) probe.triggerModelDownload(recognize(found.tag))
            answer("downloading", keepProbe = 10_000)
          }
          VoiceWords.Language.Coming -> answer("downloading")
          VoiceWords.Language.None -> answer("language")
        }
      }

      override fun onError(error: Int) {
        Log.w(TAG, "checkRecognitionSupport: $error")
        answer("ready")
      }
    })
  }

  @JavascriptInterface
  fun openSettings() = onMain {
    activity.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", activity.packageName, null)))
  }

  // ---- the phone's audio ----

  private val callCheck = Runnable { if (inCall()) interrupted() }
  private val focusChanged = AudioManager.OnAudioFocusChangeListener { change ->
    if (change != AudioManager.AUDIOFOCUS_LOSS && change != AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) return@OnAudioFocusChangeListener
    if (listening == null) interrupted()
    else {
      // The recognizer may take the focus itself. A call is told apart by the
      // phone's mode, which can change a moment later.
      focused = false
      main.removeCallbacks(callCheck)
      main.postDelayed(callCheck, 700)
    }
  }
  private var focused = false
  private val focusRequest = if (Build.VERSION.SDK_INT < 26) null else
    AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT).setAudioAttributes(SPEECH)
      .setOnAudioFocusChangeListener(focusChanged, main).build()

  @Suppress("DEPRECATION")
  private fun takeFocus(): Boolean {
    if (!focused) {
      val answer = if (Build.VERSION.SDK_INT >= 26) audio.requestAudioFocus(focusRequest!!)
      else audio.requestAudioFocus(focusChanged, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
      focused = answer == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
    }
    return focused
  }

  @Suppress("DEPRECATION")
  private fun dropFocus() {
    focused = false
    if (Build.VERSION.SDK_INT >= 26) audio.abandonAudioFocusRequest(focusRequest!!) else audio.abandonAudioFocus(focusChanged)
  }

  private fun inCall() = audio.mode != AudioManager.MODE_NORMAL

  @JavascriptInterface
  fun begin(): Boolean {
    val task = FutureTask {
      active = !inCall() && takeFocus()
      if (active) {
        activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        HiveFeedback.setVoiceActive(true)
      }
      active
    }
    main.post(task)
    return try {
      task.get(2, TimeUnit.SECONDS)
    } catch (e: Exception) {
      Log.w(TAG, "begin: $e")
      task.cancel(false)
      false
    }
  }

  @JavascriptInterface
  fun end() = onMain { close() }

  private fun close() {
    main.removeCallbacks(callCheck)
    cancel()
    hush()
    if (!active) return
    active = false
    dropFocus()
    activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    HiveFeedback.setVoiceActive(false)
  }

  /** A call, another app, or leaving Hive: stop, and never start again by itself. */
  fun interrupted() {
    if (!active) return
    close()
    tell("interrupted")
  }

  fun destroy() {
    close()
    forgetEngine()
    main.removeCallbacksAndMessages(null)
  }

  // ---- reading aloud ----

  private var engine: TextToSpeech? = null
  private var engineReady = false
  /** What is being said, or waits for the engine to start. */
  private var saying: Pair<String, String>? = null

  @JavascriptInterface
  fun speak(id: String, text: String) = onMain {
    if (!active) return@onMain
    if (!takeFocus()) return@onMain interrupted()
    saying = id to text
    if (engineReady) say()
    else if (engine == null) engine = TextToSpeech(activity.applicationContext) { status -> main.post { engineStarted(status) } }
  }

  @JavascriptInterface
  fun stopSpeaking() = onMain { hush() }

  private fun hush() {
    saying = null
    if (engineReady) engine?.stop()
  }

  private fun engineStarted(status: Int) {
    val tts = engine ?: return
    if (status != TextToSpeech.SUCCESS) return said(saying?.first, false)
    engineReady = true
    tts.setAudioAttributes(SPEECH)
    chooseVoice(tts)
    tts.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
      override fun onStart(utteranceId: String?) = Unit
      override fun onDone(utteranceId: String?) {
        main.post { said(utteranceId, true) }
      }

      @Deprecated("Deprecated in Java")
      override fun onError(utteranceId: String?) {
        main.post { said(utteranceId?.substringBefore('#'), false) }
      }
    })
    say()
  }

  /** The phone's language, in a voice that works without the internet. */
  private fun chooseVoice(tts: TextToSpeech) {
    try {
      val wanted = Locale.getDefault()
      if (tts.isLanguageAvailable(wanted) >= TextToSpeech.LANG_AVAILABLE) tts.language = wanted
      val voice = tts.voice ?: return
      if (!voice.isNetworkConnectionRequired) return
      tts.voices.orEmpty()
        .filter { !it.isNetworkConnectionRequired && it.locale.language == voice.locale.language }
        .filter { TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED !in it.features.orEmpty() }
        .minByOrNull { if (it.locale.country == voice.locale.country) 0 else 1 }
        ?.let { tts.voice = it }
    } catch (e: Exception) {
      Log.w(TAG, "chooseVoice: $e")
    }
  }

  private fun say() {
    val (id, text) = saying ?: return
    val pieces = VoiceWords.pieces(text, PIECE)
    if (pieces.isEmpty()) return said(id, true)
    pieces.forEachIndexed { index, piece ->
      // Only the last piece carries the plain id, so it alone means "finished".
      val name = if (index == pieces.lastIndex) id else "$id#$index"
      val mode = if (index == 0) TextToSpeech.QUEUE_FLUSH else TextToSpeech.QUEUE_ADD
      if (engine?.speak(piece, mode, null, name) != TextToSpeech.SUCCESS) return said(id, false)
    }
  }

  private fun said(id: String?, ok: Boolean) {
    if (id == null || id != saying?.first) return
    saying = null
    if (!ok) {
      // Start afresh next time: the owner may have installed or changed the engine.
      forgetEngine()
    }
    tell("spoken", id) { put("ok", ok) }
  }

  private fun forgetEngine() {
    engine?.shutdown()
    engine = null
    engineReady = false
  }

  // ---- listening ----

  @JavascriptInterface
  fun listen(id: String, hints: String) = onMain {
    cancel()
    if (!active) return@onMain
    val names = JSONArray(hints).let { list -> ArrayList(List(list.length()) { list.getString(it) }) }
    if (Build.VERSION.SDK_INT >= 31) listening = Listening(id, names).also { it.start() }
  }

  /** Done: wait briefly for the last words. */
  @JavascriptInterface
  fun finishListening() = onMain { listening?.finish() }

  @JavascriptInterface
  fun cancelListening() = onMain { cancel() }

  private fun cancel() {
    listening?.close()
    listening = null
  }

  private fun recognize(tag: String?) = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
    .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
    .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
    // The page decides when the owner has finished, so ask for patience here.
    .putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 5000L)
    .putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 5000L)
    .apply { if (tag != null) putExtra(RecognizerIntent.EXTRA_LANGUAGE, tag) }

  /** One turn of listening, however many times Android's recognizer stops for a pause. */
  @RequiresApi(31)
  private inner class Listening(private val id: String, private val names: ArrayList<String>) : RecognitionListener {
    private val words = VoiceWords.Transcript()
    private var recognizer: SpeechRecognizer? = null
    private var running = false
    private var finishing = false
    private var closed = false
    private var ready = false
    private var startedAt = 0L
    /** Starts in a row that went wrong. */
    private var failures = 0
    private val restart = Runnable { start() }

    fun start() {
      if (closed) return
      running = true
      startedAt = System.currentTimeMillis()
      val ear = recognizer ?: SpeechRecognizer.createOnDeviceSpeechRecognizer(activity).also {
        it.setRecognitionListener(this)
        recognizer = it
      }
      ear.startListening(recognize(language).apply {
        if (Build.VERSION.SDK_INT >= 33 && names.isNotEmpty()) putStringArrayListExtra(RecognizerIntent.EXTRA_BIASING_STRINGS, names)
      })
    }

    fun finish() {
      if (finishing) return
      finishing = true
      if (!running) return heard()
      recognizer?.stopListening()
      main.postDelayed({ heard() }, 1500)
    }

    fun close() {
      closed = true
      main.removeCallbacks(restart)
      forget()
    }

    private fun forget() {
      recognizer?.destroy()
      recognizer = null
    }

    private fun heard() {
      if (closed) return
      cancel()
      tell("heard", id) { put("text", words.text) }
    }

    private fun failed(reason: String) {
      cancel()
      tell("failed", id) { put("reason", reason) }
    }

    /** Android's recognizer stopped; the owner may not have. */
    private fun again(delay: Long) {
      running = false
      if (finishing) heard() else main.postDelayed(restart, delay)
    }

    private fun best(results: Bundle?) = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()

    private fun tellWords() = tell("words", id) { put("text", words.text) }

    override fun onPartialResults(partialResults: Bundle?) {
      if (closed) return
      failures = 0
      words.hear(best(partialResults))
      tellWords()
    }

    override fun onResults(results: Bundle?) {
      if (closed) return
      failures = 0
      words.settle(best(results))
      tellWords()
      again(0)
    }

    override fun onError(error: Int) {
      if (closed) return
      words.settle()
      val quiet = error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT
      if (finishing || (quiet && System.currentTimeMillis() - startedAt > 500)) return again(0)
      Log.w(TAG, "listening: error $error")
      when (error) {
        SpeechRecognizer.ERROR_AUDIO, SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> failed("Couldn't start the microphone.")
        SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED, SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE ->
          failed("This phone can't recognise speech in your language on its own yet.")
        else -> {
          if (++failures > 3) return failed("Speech recognition stopped working. Try again.")
          forget()
          again(400)
        }
      }
    }

    /** The microphone is on. Can take seconds the first time, so the owner is told only now. */
    override fun onReadyForSpeech(params: Bundle?) {
      if (closed || ready) return
      ready = true
      tell("listening", id)
    }

    override fun onBeginningOfSpeech() = Unit
    override fun onRmsChanged(rmsdB: Float) = Unit
    override fun onBufferReceived(buffer: ByteArray?) = Unit
    override fun onEndOfSpeech() = Unit
    override fun onEvent(eventType: Int, params: Bundle?) = Unit
  }

  // ---- telling the page ----

  private fun tell(type: String, id: String? = null, more: JSONObject.() -> Unit = {}) {
    val message = JSONObject().put("type", type).put("id", id).apply(more)
    page.evaluateJavascript("window.__hiveVoiceEvent && window.__hiveVoiceEvent($message)", null)
  }

  private fun onMain(work: () -> Unit) {
    main.post {
      try {
        work()
      } catch (e: Exception) {
        Log.w(TAG, "$e")
      }
    }
  }

  companion object {
    const val MICROPHONE_REQUEST = 2
    private const val TAG = "HiveVoice"
    /** Characters handed to the speech engine at a time. */
    private const val PIECE = 250
    private val SPEECH: AudioAttributes = AudioAttributes.Builder()
      .setUsage(if (Build.VERSION.SDK_INT >= 26) AudioAttributes.USAGE_ASSISTANT else AudioAttributes.USAGE_MEDIA)
      .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()
  }
}
