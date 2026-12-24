package au.net.x.hive2android

import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Locale

/** One thread that needs the owner. Snapshot data only; never tokens or keys. */
data class NeedsYouItem(
  val rootId: String,
  val channelId: String,
  val who: String,
  val text: String,
  val reportKind: String?,
  /** When the wait began (ms), or null if the server's time cannot be read. */
  val since: Long?,
) {
  val isAsk: Boolean get() = reportKind == "question" || reportKind == "review"
}

/** What the home-screen widget shows (the iPhone app's NeedsYouWidget rules). */
data class NeedsYou(val items: List<NeedsYouItem>, val fetchedAt: Long) {
  /** Asks first, then other needs, then done reports; longest waiting first. */
  val top: NeedsYouItem?
    get() = items.minWithOrNull(compareBy(
      { if (it.isAsk) 0 else if (it.reportKind == "done") 2 else 1 },
      { it.since ?: Long.MAX_VALUE },
    ))

  val headline: String
    get() = when (items.size) {
      0 -> "Nothing needs you"
      1 -> "1 needs you"
      else -> "${items.size} need you"
    }

  fun isStale(now: Long) = now - fetchedAt > STALE_MS

  /** The page and Kotlin both write this shape, in the server's own field names. */
  fun json(): String = JSONObject().put("fetchedAt", fetchedAt).put("threads", JSONArray(items.map {
    JSONObject().put("rootId", it.rootId).put("channelId", it.channelId).put("lastLabel", it.who)
      .put("lastSnippet", it.text).put("reportKind", it.reportKind).put("status", "needs_you").put("since", it.since)
  })).toString()

  companion object {
    const val STALE_MS = 30 * 60_000L
    private const val LINE = 80

    /** Reads hive-api's triage reply, the page's copy of it, or [json]. Null when it is none of these. */
    fun parse(body: String, fetchedAt: Long? = null): NeedsYou? = try {
      val root = JSONObject(body)
      val threads = root.getJSONArray("threads")
      val items = (0 until threads.length()).map { threads.getJSONObject(it) }
        .filter { it.optString("status") == "needs_you" }
        .map { item(it) }
      NeedsYou(items, fetchedAt ?: root.getLong("fetchedAt"))
    } catch (e: Exception) {
      null
    }

    private fun text(o: JSONObject, name: String): String? =
      if (o.isNull(name)) null else o.optString(name).ifBlank { null }

    private fun item(o: JSONObject): NeedsYouItem {
      val waiting = o.optJSONObject("waiting")?.let { text(it, "since") }
      return NeedsYouItem(
        rootId = o.getString("rootId"),
        channelId = o.optString("channelId"),
        who = text(o, "lastLabel") ?: "Someone",
        text = shortLine(text(o, "lastSnippet") ?: text(o, "title") ?: text(o, "rootSnippet") ?: ""),
        reportKind = text(o, "reportKind"),
        since = if (o.has("since")) o.optLong("since") else time(waiting ?: text(o, "lastAt")),
      )
    }

    fun shortLine(text: String): String {
      val flat = text.trim().split(Regex("\\s+")).joinToString(" ")
      return if (flat.length > LINE) flat.take(LINE - 1).trimEnd() + "…" else flat
    }

    /** An ISO time from the server. java.time needs Android 8; Hive supports 7. */
    fun time(iso: String?): Long? = try {
      iso?.let {
        SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ssX", Locale.ROOT).parse(it.replace(Regex("\\.\\d+"), ""))?.time
      }
    } catch (e: Exception) {
      null
    }

    /** "now", "12m", "3h", "2d". */
    fun wait(since: Long?, now: Long): String {
      val minutes = ((now - (since ?: return "")) / 60_000).coerceAtLeast(0)
      return when {
        minutes < 1 -> "now"
        minutes < 60 -> "${minutes}m"
        minutes < 1440 -> "${minutes / 60}h"
        else -> "${minutes / 1440}d"
      }
    }
  }
}
