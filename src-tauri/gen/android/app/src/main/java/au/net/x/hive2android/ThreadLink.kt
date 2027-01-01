package au.net.x.hive2android

import java.net.URI

private val ROOT_ID = Regex("[0-9a-fA-F]{1,128}")

/** The thread in `hive2://thread/<id>` or `https://x.net.au/hive/thread/<id>`, or null for any other link. */
fun threadLinkRoot(link: String): String? {
  val uri = runCatching { URI(link) }.getOrNull() ?: return null
  val path = uri.path ?: return null
  val id = when {
    uri.scheme == "hive2" && uri.host == "thread" -> path.removePrefix("/")
    uri.scheme == "https" && uri.host == "x.net.au" && path.startsWith("/hive/thread/") ->
      path.removePrefix("/hive/thread/").removeSuffix("/")
    else -> return null
  }
  return id.takeIf(ROOT_ID::matches)
}
