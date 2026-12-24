package au.net.x.hive2android

import au.net.x.hive2android.VoiceWords.Language
import au.net.x.hive2android.VoiceWords.Transcript
import org.junit.Assert.assertEquals
import org.junit.Test

class VoiceWordsTest {
  private fun language(installed: List<String> = emptyList(), pending: List<String> = emptyList(), supported: List<String> = emptyList()) =
    VoiceWords.language("en-AU", installed, pending, supported)

  @Test
  fun listensInThePhonesLanguageOrItsNearestRelative() {
    assertEquals(Language.Use("en-AU"), language(installed = listOf("en-US", "en-AU")))
    assertEquals(Language.Use("en-US"), language(installed = listOf("de-DE", "en-US"), supported = listOf("en-AU")))
    assertEquals(Language.Use("en_AU"), language(installed = listOf("en_AU")))
  }

  @Test
  fun fetchesALanguageThePhoneCanHave() {
    assertEquals(Language.Download("en-AU"), language(installed = listOf("de-DE"), supported = listOf("en-US", "en-AU")))
    assertEquals(Language.Coming, language(pending = listOf("en-AU"), supported = listOf("en-AU")))
    assertEquals(Language.None, language(installed = listOf("de-DE"), supported = listOf("fr-FR")))
  }

  @Test
  fun aPhoneThatListsNothingIsLeftToTry() = assertEquals(Language.Use(null), language())

  @Test
  fun joinsThePartsBetweenPauses() {
    val words = Transcript()
    words.hear("tell")
    words.hear("tell Sol")
    assertEquals("tell Sol", words.text)
    words.settle("Tell Sol")
    words.hear("to ship")
    assertEquals("Tell Sol to ship", words.text)
    words.hear("  ")
    words.settle(null)
    words.settle(null)
    assertEquals("Tell Sol to ship", words.text)
  }

  @Test
  fun cutsLongTextAfterASentenceOrBetweenWords() {
    assertEquals(listOf("One. Two.", "Three four."), VoiceWords.pieces("One. Two. Three four.", 14))
    assertEquals(listOf("one two", "three"), VoiceWords.pieces("one two three", 9))
    assertEquals(listOf("abcd", "ef"), VoiceWords.pieces("abcdef", 4))
    assertEquals(listOf("short"), VoiceWords.pieces(" short ", 100))
    assertEquals(emptyList<String>(), VoiceWords.pieces("  ", 4))
  }
}
