package au.net.x.hive2android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ThreadLinkTest {
  private val id = "0a".repeat(32)

  @Test fun bothFormsOpenTheSameThread() {
    assertEquals(id, threadLinkRoot("hive2://thread/$id"))
    assertEquals(id, threadLinkRoot("https://x.net.au/hive/thread/$id"))
    assertEquals(id, threadLinkRoot("https://x.net.au/hive/thread/$id/?from=chat#top"))
  }

  @Test fun otherLinksAreIgnored() {
    for (link in listOf(
      "", "not a link", "hive2://thread", "hive2://thread/", "hive2://thread/xyz", "hive2://new-thread?channel=general",
      "https://x.net.au/hive/thread/", "https://x.net.au/hive/thread/$id/more", "https://x.net.au/hive/$id",
      "http://x.net.au/hive/thread/$id", "https://example.test/hive/thread/$id",
      "https://x.net.au/hive/thread/%22%29%3Balert%281%29",
    )) assertNull(link, threadLinkRoot(link))
  }
}
