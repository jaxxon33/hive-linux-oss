package au.net.x.hive2android

/** Tag for the unsent-send warning notification (SendNudge / HivePush). */
internal const val SEND_NUDGE_TAG = "send-nudge"

/** One notification currently in Android's tray. */
data class ActiveNotification(val tag: String?, val id: Int)

/** How to clear inbox notifications without dropping an active "Message not sent" warning. */
sealed interface ClearPlan {
  /** No unsent-send warning is showing, so cancel the whole tray (clearing the launcher badge too). */
  object CancelAll : ClearPlan
  /** Keep the unsent-send warning; cancel only these inbox notifications. */
  data class CancelEach(val targets: List<ActiveNotification>) : ClearPlan
}

/** Decide what to cancel when nothing needs the owner. */
fun planClearNotifications(active: List<ActiveNotification>, nudgeTag: String = SEND_NUDGE_TAG): ClearPlan =
  if (active.none { it.tag == nudgeTag }) ClearPlan.CancelAll
  else ClearPlan.CancelEach(active.filter { it.tag != nudgeTag })
