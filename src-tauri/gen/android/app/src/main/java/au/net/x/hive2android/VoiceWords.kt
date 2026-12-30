package au.net.x.hive2android

import java.util.Locale

/** The parts of HiveVoice that are only about words, so they can be tested without a phone. */
object VoiceWords {
  private val SENTENCE_END = Regex("[.?!] ")

  sealed interface Language {
    /** Listen in this language; null leaves it to the phone. */
    data class Use(val tag: String?) : Language
    /** The phone can fetch this one first. */
    data class Download(val tag: String) : Language
    /** On its way already. */
    object Coming : Language
    object None : Language
  }

  /** The language to listen in: the phone's own, else the same language from another country. */
  fun language(wanted: String, installed: List<String>, pending: List<String>, supported: List<String>): Language {
    fun match(tags: List<String>): String? = tags.firstOrNull { it.equals(wanted, ignoreCase = true) }
      ?: tags.firstOrNull { base(it) == base(wanted) }
    match(installed)?.let { return Language.Use(it) }
    if (match(pending) != null) return Language.Coming
    match(supported)?.let { return Language.Download(it) }
    // A phone that lists nothing may still manage; listening will say if it can't.
    return if (installed.isEmpty() && supported.isEmpty()) Language.Use(null) else Language.None
  }

  private fun base(tag: String) = Locale.forLanguageTag(tag.replace('_', '-')).language

  /**
   * Text cut into pieces of at most `limit`, after a sentence where possible.
   * The speech engine prepares a whole piece before it can stop, so short ones
   * keep Stop, and whatever is read next, quick.
   */
  fun pieces(text: String, limit: Int): List<String> {
    val pieces = mutableListOf<String>()
    var rest = text.trim()
    while (rest.length > limit) {
      val sentence = SENTENCE_END.findAll(rest.substring(0, limit + 1)).lastOrNull()?.range?.first?.plus(1)
      val cut = sentence ?: rest.lastIndexOf(' ', limit).takeIf { it > 0 } ?: limit
      pieces += rest.substring(0, cut)
      rest = rest.substring(cut).trim()
    }
    return if (rest.isEmpty()) pieces else pieces + rest
  }

  /**
   * One long message out of many short recognitions: Android stops at every
   * pause, so each finished part is kept and the next is added to it.
   */
  class Transcript {
    private var settled = ""
    private var guess = ""

    val text: String get() = "$settled $guess".trim()

    /** The words so far of the part being spoken. */
    fun hear(words: String?) {
      if (!words.isNullOrBlank()) guess = words.trim()
    }

    /** That part is over. Without final words, the last guess stands. */
    fun settle(words: String? = null) {
      hear(words)
      settled = text
      guess = ""
    }
  }
}
