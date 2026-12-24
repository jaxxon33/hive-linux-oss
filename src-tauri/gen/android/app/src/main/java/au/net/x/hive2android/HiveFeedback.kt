package au.net.x.hive2android

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.util.Log
import android.webkit.JavascriptInterface
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import kotlin.math.PI
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin

/**
 * Native Android audio and haptic feedback bridge exposed to the WebView as
 * `window.__hiveFeedback`. Uses `USAGE_ASSISTANCE_SONIFICATION` without
 * requesting audio focus so chimes mix quietly over music/podcasts and respect
 * the phone's ringer mode.
 */
class HiveFeedback(private val appContext: Context) {
  companion object {
    private const val TAG = "HiveFeedback"
    private const val SAMPLE_RATE = 44_100
    private const val MAX_AMPLITUDE = 0.28

    @Volatile private var inForeground = false
    @Volatile private var soundsEnabled = true
    @Volatile private var voiceActive = false
    private val executor = Executors.newSingleThreadExecutor()
    private val pcmCache = ConcurrentHashMap<String, ShortArray>()
    private var activeTrack: AudioTrack? = null

    fun setForeground(active: Boolean) {
      inForeground = active
    }

    fun isForeground(): Boolean = inForeground

    /** Hive is listening or reading aloud. */
    fun setVoiceActive(active: Boolean) {
      voiceActive = active
    }

    /** Mute FCM notification sound while Hive is on screen and has its own chimes, or is using voice. */
    fun shouldMuteForegroundPush(): Boolean = inForeground && (soundsEnabled || voiceActive)

    private data class Note(
      val start: Double,
      val duration: Double,
      val frequency: Double,
      val amplitude: Double,
      val harmonicMix: Double,
    )

    private fun recipe(cue: String): List<Note>? = when (cue) {
      "sent" -> listOf(
        Note(0.000, 0.065, 783.99, 0.16, 0.12),
        Note(0.038, 0.095, 1046.50, 0.18, 0.14),
      )
      "settled" -> listOf(
        Note(0.000, 0.080, 523.25, 0.15, 0.10),
        Note(0.048, 0.130, 783.99, 0.16, 0.10),
      )
      "undo" -> listOf(
        Note(0.000, 0.065, 783.99, 0.15, 0.10),
        Note(0.045, 0.105, 587.33, 0.15, 0.08),
      )
      "failed" -> listOf(
        Note(0.000, 0.085, 293.66, 0.18, 0.08),
        Note(0.065, 0.120, 246.94, 0.18, 0.06),
      )
      "replyInThread" -> listOf(
        Note(0.000, 0.110, 880.00, 0.15, 0.10),
      )
      "done" -> listOf(
        Note(0.000, 0.085, 698.46, 0.14, 0.10),
        Note(0.055, 0.145, 880.00, 0.15, 0.10),
      )
      "needsYou" -> listOf(
        Note(0.000, 0.085, 659.25, 0.16, 0.14),
        Note(0.065, 0.165, 987.77, 0.19, 0.18),
      )
      else -> null
    }

    private fun render(notes: List<Note>): ShortArray {
      val totalDuration = notes.maxOfOrNull { it.start + it.duration } ?: 0.0
      val sampleCount = max(1, ceil(totalDuration * SAMPLE_RATE).toInt())
      val mix = DoubleArray(sampleCount)
      val twoPi = 2.0 * PI

      for (note in notes) {
        val startIndex = max(0, (note.start * SAMPLE_RATE).roundToInt())
        val length = max(1, (note.duration * SAMPLE_RATE).roundToInt())
        val attack = min(0.008, note.duration * 0.25)
        val release = min(0.014, note.duration * 0.30)
        val decayBase = max(0.02, note.duration)

        for (offset in 0 until length) {
          val index = startIndex + offset
          if (index >= sampleCount) break
          val t = offset.toDouble() / SAMPLE_RATE
          val remaining = note.duration - t

          val attackEnv = if (t < attack) 0.5 * (1.0 - cos(PI * t / attack)) else 1.0
          val releaseEnv = if (remaining < release) 0.5 * (1.0 - cos(PI * max(0.0, remaining) / release)) else 1.0
          val decay = exp(-4.2 * t / decayBase)
          val envelope = attackEnv * releaseEnv * decay

          val fundamental = sin(twoPi * note.frequency * t)
          val overtone = sin(twoPi * note.frequency * 2.0 * t) * exp(-8.0 * t / decayBase)
          mix[index] += (fundamental + note.harmonicMix * overtone) * note.amplitude * envelope
        }
      }

      val pcm = ShortArray(sampleCount)
      val scale = Short.MAX_VALUE.toDouble()
      for (i in 0 until sampleCount) {
        val clamped = max(-MAX_AMPLITUDE, min(MAX_AMPLITUDE, mix[i]))
        pcm[i] = (clamped * scale).roundToInt().toShort()
      }
      return pcm
    }
  }

  private fun vibrator(): Vibrator? =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      appContext.getSystemService(VibratorManager::class.java)?.defaultVibrator
    } else {
      @Suppress("DEPRECATION")
      appContext.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
    }

  @JavascriptInterface
  fun hasVibrator(): Boolean = try {
    vibrator()?.hasVibrator() == true
  } catch (_: Exception) {
    false
  }

  @JavascriptInterface
  fun setSoundsEnabled(enabled: Boolean) {
    Companion.soundsEnabled = enabled
  }

  @JavascriptInterface
  fun playSound(cue: String) {
    val notes = recipe(cue) ?: return
    val audioManager = appContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
    if (audioManager != null && audioManager.ringerMode != AudioManager.RINGER_MODE_NORMAL) {
      return
    }
    executor.execute {
      try {
        val pcm = pcmCache.computeIfAbsent(cue) { render(notes) }
        val byteLen = pcm.size * 2
        val attrs = AudioAttributes.Builder()
          .setUsage(AudioAttributes.USAGE_ASSISTANCE_SONIFICATION)
          .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
          .build()
        val format = AudioFormat.Builder()
          .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
          .setSampleRate(SAMPLE_RATE)
          .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
          .build()
        val track = AudioTrack.Builder()
          .setAudioAttributes(attrs)
          .setAudioFormat(format)
          .setBufferSizeInBytes(byteLen)
          .setTransferMode(AudioTrack.MODE_STATIC)
          .build()
        if (track.state != AudioTrack.STATE_INITIALIZED) {
          track.release()
          return@execute
        }
        track.write(pcm, 0, pcm.size)

        activeTrack?.let { prev ->
          try {
            prev.stop()
          } catch (_: IllegalStateException) {
          }
          prev.release()
        }
        activeTrack = track
        track.play()
      } catch (e: Exception) {
        Log.w(TAG, "playSound($cue) failed: $e")
      }
    }
  }

  @JavascriptInterface
  fun playHaptic(kind: String) {
    val v = vibrator() ?: return
    if (!v.hasVibrator()) return
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        val effect = when (kind) {
          "selection" -> VibrationEffect.createPredefined(VibrationEffect.EFFECT_TICK)
          "impactLight" -> VibrationEffect.createPredefined(VibrationEffect.EFFECT_CLICK)
          "impactMedium" -> VibrationEffect.createPredefined(VibrationEffect.EFFECT_HEAVY_CLICK)
          "success" -> waveform(v, longArrayOf(0, 16, 45, 22), intArrayOf(0, 180, 0, 220))
          "error" -> waveform(v, longArrayOf(0, 24, 50, 32), intArrayOf(0, 210, 0, 240))
          else -> return
        }
        v.vibrate(effect)
      } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        val effect = when (kind) {
          "selection" -> VibrationEffect.createOneShot(10, VibrationEffect.DEFAULT_AMPLITUDE)
          "impactLight" -> VibrationEffect.createOneShot(14, VibrationEffect.DEFAULT_AMPLITUDE)
          "impactMedium" -> VibrationEffect.createOneShot(20, VibrationEffect.DEFAULT_AMPLITUDE)
          "success" -> VibrationEffect.createWaveform(longArrayOf(0, 16, 45, 22), -1)
          "error" -> VibrationEffect.createWaveform(longArrayOf(0, 24, 50, 32), -1)
          else -> return
        }
        v.vibrate(effect)
      } else {
        @Suppress("DEPRECATION")
        when (kind) {
          "selection" -> v.vibrate(10)
          "impactLight" -> v.vibrate(14)
          "impactMedium" -> v.vibrate(20)
          "success" -> v.vibrate(longArrayOf(0, 16, 45, 22), -1)
          "error" -> v.vibrate(longArrayOf(0, 24, 50, 32), -1)
        }
      }
    } catch (e: Exception) {
      Log.w(TAG, "playHaptic($kind) failed: $e")
    }
  }

  private fun waveform(v: Vibrator, timings: LongArray, amplitudes: IntArray): VibrationEffect =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && v.hasAmplitudeControl()) {
      VibrationEffect.createWaveform(timings, amplitudes, -1)
    } else {
      VibrationEffect.createWaveform(timings, -1)
    }
}
