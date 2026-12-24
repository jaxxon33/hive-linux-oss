package au.net.x.hive2android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NeedsYouTest {
  private fun thread(id: String, kind: String?, since: String, status: String = "needs_you") =
    """{"rootId":"$id","channelId":"c","status":"$status","lastLabel":"Bee","lastSnippet":"Text $id",
      "reportKind":${kind?.let { "\"$it\"" }},"lastAt":"2026-01-01T00:00:00.000Z","waiting":{"since":"$since"}}"""

  private fun inbox(vararg threads: String) = NeedsYou.parse("""{"threads":[${threads.joinToString(",")}]}""", 1_000)!!

  @Test fun asksComeFirstThenTheLongestWait() {
    val inbox = inbox(
      thread("done", "done", "2026-01-01T00:00:00Z"),
      thread("other", null, "2026-01-01T00:00:00Z"),
      thread("late", "review", "2026-01-03T00:00:00Z"),
      thread("early", "question", "2026-01-02T00:00:00Z"),
      thread("busy", "question", "2026-01-01T00:00:00Z", status = "in_flight"),
    )
    assertEquals("early", inbox.top?.rootId)
    assertEquals("4 need you", inbox.headline)
  }

  @Test fun headlines() {
    assertEquals("Nothing needs you", inbox().headline)
    assertNull(inbox().top)
    assertEquals("1 needs you", inbox(thread("a", null, "2026-01-01T00:00:00Z")).headline)
  }

  @Test fun survivesBeingSaved() {
    val inbox = inbox(thread("a", "done", "2026-01-01T00:00:00.123Z"), thread("b", null, "not a time"))
    val saved = NeedsYou.parse(inbox.json())!!
    assertEquals(inbox, saved)
    assertNull(saved.items[1].since)
  }

  @Test fun refusesAnythingElse() {
    for (body in listOf("", "null", "[]", "{}", """{"threads":[{}]}""")) assertNull(body, NeedsYou.parse(body))
  }

  @Test fun missingFieldsAreNotShownAsNull() {
    val item = NeedsYou.parse("""{"fetchedAt":1,"threads":[{"rootId":"a","status":"needs_you","lastLabel":null,"lastSnippet":" ","title":"Plan"}]}""")!!.top!!
    assertEquals(listOf("Someone", "Plan", ""), listOf(item.who, item.text, NeedsYou.wait(item.since, 0)))
  }

  @Test fun shortensText() {
    assertEquals("a b c", NeedsYou.shortLine(" a\n b\t c "))
    val long = NeedsYou.shortLine("x".repeat(200))
    assertEquals(80, long.length)
    assertTrue(long.endsWith("…"))
  }

  @Test fun times() {
    assertEquals(1_767_225_600_000L, NeedsYou.time("2026-01-01T00:00:00.000Z"))
    assertEquals(1_767_225_600_000L, NeedsYou.time("2026-01-01T11:00:00+11:00"))
    val minute = 60_000L
    assertEquals(listOf("now", "12m", "3h", "2d"), listOf(0L, 12 * minute, 185 * minute, 2_900 * minute).map { NeedsYou.wait(0, it) })
  }

  @Test fun goesStaleAfterHalfAnHour() {
    assertFalse(NeedsYou(emptyList(), 0).isStale(NeedsYou.STALE_MS))
    assertTrue(NeedsYou(emptyList(), 0).isStale(NeedsYou.STALE_MS + 1))
  }
}
