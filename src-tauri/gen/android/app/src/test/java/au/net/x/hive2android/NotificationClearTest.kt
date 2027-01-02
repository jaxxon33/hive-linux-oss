package au.net.x.hive2android

import org.junit.Assert.assertEquals
import org.junit.Test

class NotificationClearTest {
  @Test fun emptyTrayUsesCancelAll() {
    assertEquals(ClearPlan.CancelAll, planClearNotifications(emptyList()))
  }

  @Test fun inboxNotificationsWithoutNudgeUseCancelAll() {
    val active = listOf(
      ActiveNotification("ab".repeat(32), 1),
      ActiveNotification("summary", 1),
      ActiveNotification(null, 2),
    )
    assertEquals(ClearPlan.CancelAll, planClearNotifications(active))
  }

  @Test fun preservesUnsentSendNudgeWhileCancellingInboxNotifications() {
    val thread = ActiveNotification("ab".repeat(32), 1)
    val summary = ActiveNotification("summary", 1)
    val untagged = ActiveNotification(null, 2)
    val nudge = ActiveNotification(SEND_NUDGE_TAG, 1)
    assertEquals(
      ClearPlan.CancelEach(listOf(thread, summary, untagged)),
      planClearNotifications(listOf(thread, nudge, summary, untagged)),
    )
  }

  @Test fun onlyUnsentSendNudgeCancelsNothing() {
    assertEquals(
      ClearPlan.CancelEach(emptyList()),
      planClearNotifications(listOf(ActiveNotification(SEND_NUDGE_TAG, 1))),
    )
  }
}
