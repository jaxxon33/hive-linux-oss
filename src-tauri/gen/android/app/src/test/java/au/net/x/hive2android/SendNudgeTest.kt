package au.net.x.hive2android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SendNudgeTest {
  private val root = "ab".repeat(32)
  private val tracker = SendNudgeTracker()

  private fun leave(now: Long = 0): Nudge? {
    tracker.paused()
    return tracker.stopped(now)
  }

  @Test fun leavingWithNothingPendingIsQuiet() {
    assertNull(leave())
    assertFalse(tracker.sending)
  }

  @Test fun aChoiceWaitingForUndoIsNotSent() {
    tracker.begin("1", SendKind.CHOICE, root, 0)
    assertEquals(Nudge("Choice not sent", "Open Hive to send it.", root), leave())
  }

  @Test fun theSameWhenThePageCancelsItFirstOrLast() {
    tracker.begin("1", SendKind.CHOICE, root, 0)
    tracker.paused()
    assertNull(tracker.left("1", 100))
    assertEquals("Choice not sent", tracker.stopped(200)?.title)
    tracker.resumed()

    tracker.begin("2", SendKind.CHOICE, root, 1_000)
    assertEquals("Choice not sent", leave(1_100)?.title)
    assertEquals("Choice not sent", tracker.left("2", 1_200)?.title)
  }

  @Test fun undoingAChoiceLeavesNothingToSay() {
    tracker.begin("1", SendKind.CHOICE, root, 0)
    assertTrue(tracker.ended("1"))
    assertNull(leave())
  }

  @Test fun aSendThatFinishesAfterLeavingIsQuiet() {
    tracker.begin("1", SendKind.REPLY, root, 0)
    tracker.sending("1")
    assertNull(leave())
    assertTrue(tracker.sending)
    assertTrue(tracker.ended("1"))
    assertFalse(tracker.sending)
    assertNull(tracker.overdue())
  }

  @Test fun aSendThatFailsAfterLeavingSaysSo() {
    tracker.begin("1", SendKind.REPLY, root, 0)
    tracker.sending("1")
    leave()
    assertEquals(Nudge("Message not sent", "Your draft is saved. Open Hive to retry.", root), tracker.failed("1", 500))
    tracker.resumed()
    tracker.begin("2", SendKind.APPROVAL, root, 1_000)
    tracker.sending("2")
    leave(1_000)
    assertEquals(Nudge("Approval not sent", "Open Hive to retry.", root), tracker.failed("2", 1_500))
  }

  @Test fun aSlowSendIsNotCalledUnsent() {
    tracker.begin("1", SendKind.REPLY, null, 0)
    tracker.sending("1")
    leave()
    assertEquals(Nudge("Message not confirmed", "Open Hive to check that it was sent.", null), tracker.overdue())
    assertTrue("a late success clears the notification", tracker.ended("1"))
  }

  @Test fun aFailureOnScreenIsQuiet() {
    tracker.begin("1", SendKind.REPLY, root, 0)
    tracker.sending("1")
    assertNull(tracker.failed("1", 100))
    assertNull(leave(200))
  }

  @Test fun aFailureOnTheWayOutCountsForTenSeconds() {
    for ((later, expected) in listOf(5_000L to "Message not sent", 11_000L to null)) {
      tracker.resumed()
      tracker.begin("1", SendKind.REPLY, root, 0)
      tracker.sending("1")
      tracker.paused()
      assertNull(tracker.failed("1", 0))
      assertEquals(expected, tracker.stopped(later)?.title)
      tracker.resumed()
    }
  }

  @Test fun comingBackForgetsACancelledChoice() {
    tracker.begin("1", SendKind.CHOICE, root, 0)
    leave()
    tracker.left("1", 10)
    tracker.resumed()
    assertNull(leave(20))
  }

  @Test fun reloadingThePageForgetsItsSends() {
    tracker.begin("1", SendKind.REPLY, root, 0)
    tracker.sending("1")
    tracker.reset()
    assertNull(leave())
    assertFalse(tracker.sending)
  }

  @Test fun kindsMatchThePage() {
    assertEquals(listOf("reply", "choice", "approval"), SendKind.values().map { it.key })
    assertNull(SendKind.of("other"))
  }
}
