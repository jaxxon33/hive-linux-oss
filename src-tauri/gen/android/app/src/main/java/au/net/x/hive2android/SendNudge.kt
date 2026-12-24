package au.net.x.hive2android

import android.content.Context
import android.os.Handler
import android.os.Looper

/** What the owner was sending. The names are the ones src/lib/phone.ts uses. */
enum class SendKind(val key: String, val what: String) {
  REPLY("reply", "Message"),
  CHOICE("choice", "Choice"),
  APPROVAL("approval", "Approval");

  companion object {
    fun of(key: String): SendKind? = values().firstOrNull { it.key == key }
  }
}

data class Nudge(val title: String, val body: String, val rootId: String?)

/**
 * When to say "Message not sent" after the owner leaves Hive (the iPhone app's
 * PendingSendNudge). No Android calls, so SendNudgeTest covers it. A choice waits
 * two seconds for Undo and is cancelled by leaving; everything else is being sent
 * and gets time to finish first.
 */
class SendNudgeTracker {
  enum class Phase { WAITING, SENDING, LEFT, FAILED }
  private enum class Screen { SHOWN, PAUSED, STOPPED }
  private class Entry(val id: String, val kind: SendKind, val rootId: String?, var phase: Phase, var at: Long)

  private val entries = mutableListOf<Entry>()
  private var screen = Screen.SHOWN

  /** Something is still on its way, so look again after [OVERDUE_MS]. */
  val sending: Boolean get() = screen == Screen.STOPPED && entries.any { it.phase == Phase.SENDING }

  fun begin(id: String, kind: SendKind, rootId: String?, now: Long) {
    entries.removeAll { it.id == id }
    entries += Entry(id, kind, rootId, Phase.WAITING, now)
  }

  fun sending(id: String) {
    entries.find { it.id == id && it.phase == Phase.WAITING }?.phase = Phase.SENDING
  }

  /** The page cancelled a waiting choice because the app was left. */
  fun left(id: String, now: Long): Nudge? {
    val entry = entries.find { it.id == id && it.phase == Phase.WAITING } ?: return null
    entry.phase = Phase.LEFT
    entry.at = now
    return if (screen == Screen.STOPPED) unsent(entry) else null
  }

  /** Sent, or cancelled by the owner. True when nothing is left to warn about. */
  fun ended(id: String): Boolean {
    entries.removeAll { it.id == id }
    return entries.isEmpty()
  }

  fun failed(id: String, now: Long): Nudge? {
    val entry = entries.find { it.id == id } ?: return null
    if (screen == Screen.PAUSED) {
      // The page shows the error, but the owner may already be on the way out.
      entry.phase = Phase.FAILED
      entry.at = now
      return null
    }
    entries.remove(entry)
    return if (screen == Screen.STOPPED) retry(entry) else null
  }

  fun paused() {
    screen = Screen.PAUSED
  }

  fun stopped(now: Long): Nudge? {
    screen = Screen.STOPPED
    entries.removeAll { it.phase in GONE && now - it.at !in 0..GRACE_MS }
    val entry = entries.lastOrNull { it.phase != Phase.SENDING } ?: return null
    return if (entry.phase == Phase.FAILED) retry(entry) else unsent(entry)
  }

  /** Still sending after [OVERDUE_MS]: Android may freeze the app soon, and it is not known to have arrived. */
  fun overdue(): Nudge? {
    if (!sending) return null
    val entry = entries.last { it.phase == Phase.SENDING }
    return Nudge("${entry.kind.what} not confirmed", "Open Hive to check that it was sent.", entry.rootId)
  }

  fun resumed() {
    screen = Screen.SHOWN
    entries.removeAll { it.phase in GONE }
  }

  /** The page was loaded again, so its sends are gone. */
  fun reset() = entries.clear()

  private fun unsent(entry: Entry) = Nudge("${entry.kind.what} not sent", "Open Hive to send it.", entry.rootId)

  private fun retry(entry: Entry) = Nudge(
    "${entry.kind.what} not sent",
    if (entry.kind == SendKind.REPLY) "Your draft is saved. Open Hive to retry." else "Open Hive to retry.",
    entry.rootId,
  )

  companion object {
    /** Android 14 freezes an app about ten seconds after it is left. */
    const val OVERDUE_MS = 8_000L
    /** How long a failure or a cancelled choice still explains why the app was left. */
    const val GRACE_MS = 10_000L
    private val GONE = setOf(Phase.LEFT, Phase.FAILED)
  }
}

/** Runs the tracker on the main thread and shows or clears its one notification. */
object SendNudge {
  private val main = Handler(Looper.getMainLooper())
  private val tracker = SendNudgeTracker()

  /** One change from the page (any thread). */
  fun page(context: Context, step: String, id: String, kind: String, rootId: String) {
    val app = context.applicationContext
    main.post {
      val now = System.currentTimeMillis()
      when (step) {
        "begin" -> SendKind.of(kind)?.let { tracker.begin(id, it, rootId.ifEmpty { null }, now) }
        "sending" -> {
          tracker.sending(id)
          watch(app)
        }
        "left" -> show(app, tracker.left(id, now))
        "ended" -> if (tracker.ended(id)) HivePush.clearNudge(app)
        "failed" -> show(app, tracker.failed(id, now))
      }
    }
  }

  fun paused() = tracker.paused()

  fun stopped(context: Context) {
    show(context, tracker.stopped(System.currentTimeMillis()))
    watch(context.applicationContext)
  }

  fun resumed(context: Context) {
    tracker.resumed()
    HivePush.clearNudge(context)
  }

  fun reset() = tracker.reset()

  private fun show(context: Context, nudge: Nudge?) {
    if (nudge != null) HivePush.showNudge(context, nudge)
  }

  private fun watch(context: Context) {
    main.removeCallbacksAndMessages(OVERDUE)
    if (tracker.sending) {
      main.postAtTime({ show(context, tracker.overdue()) }, OVERDUE,
        android.os.SystemClock.uptimeMillis() + SendNudgeTracker.OVERDUE_MS)
    }
  }

  private val OVERDUE = Any()
}
