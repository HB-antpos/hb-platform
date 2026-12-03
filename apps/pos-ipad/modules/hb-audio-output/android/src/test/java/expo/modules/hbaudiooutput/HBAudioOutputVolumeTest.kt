package expo.modules.hbaudiooutput

import android.media.AudioDeviceInfo
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HBAudioOutputVolumeTest {
  /** 2026-12-03 在 SM-X820 上读到的内置喇叭各档返回值（0..15 档）。 */
  private val samsungSpeaker = floatArrayOf(
    0.0000f, 0.0019f, 0.0037f, 0.0072f, 0.0141f, 0.0279f, 0.0556f, 0.1109f,
    0.1318f, 0.1514f, 0.1758f, 0.2018f, 0.2371f, 0.3055f, 0.4732f, 1.0000f,
  )

  @Test
  fun linearCurveIsUsedAsIs() {
    val amplitudes = toAmplitudes(samsungSpeaker)

    assertEquals(1f, amplitudes[15], 0f)
    assertEquals(0.1109f, amplitudes[7], 0f)
    assertEquals(0f, amplitudes[0], 0f)
  }

  @Test
  fun decibelCurveIsConvertedToAmplitude() {
    val amplitudes = toAmplitudes(floatArrayOf(-758f, -40f, -20f, 0f))

    assertEquals(0f, amplitudes[0], 0f)
    assertEquals(0.01f, amplitudes[1], 1e-6f)
    assertEquals(0.1f, amplitudes[2], 1e-6f)
    assertEquals(1f, amplitudes[3], 1e-6f)
  }

  @Test
  fun cueFollowsTheLevelTheUserSetWhileSpeakerStaysAtMax() {
    val amplitudes = toAmplitudes(samsungSpeaker)

    assertEquals(1f, cueGain(amplitudes, 15, 15), 0f)
    assertEquals(0.1109f, cueGain(amplitudes, 7, 15), 1e-6f)
    assertEquals(0.0037f, cueGain(amplitudes, 2, 15), 1e-6f)
  }

  @Test
  fun cueMatchesTheSpeakerLevelItWouldHaveHad() {
    val amplitudes = toAmplitudes(samsungSpeaker)

    // 喇叭本来就在第 7 档、用户也在第 7 档：不衰减。
    assertEquals(1f, cueGain(amplitudes, 7, 7), 0f)
    // 用户调得比喇叭现有档位大：只能到 1。
    assertEquals(1f, cueGain(amplitudes, 15, 7), 0f)
  }

  @Test
  fun mutedMeansSilentAndMissingDataKeepsSound() {
    val amplitudes = toAmplitudes(samsungSpeaker)

    assertEquals(0f, cueGain(amplitudes, 0, 15), 0f)
    assertEquals(1f, cueGain(floatArrayOf(), 5, 15), 0f)
    assertEquals(1f, cueGain(amplitudes, 5, 0), 0f)
  }

  @Test
  fun speakerLevelIsOnlyRememberedWhenNothingElseCanPlay() {
    val tablet = intArrayOf(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER, AudioDeviceInfo.TYPE_TELEPHONY)

    assertTrue(isSpeakerOnlyOutput(tablet))
    assertFalse(isSpeakerOnlyOutput(tablet + AudioDeviceInfo.TYPE_HDMI))
    assertFalse(isSpeakerOnlyOutput(tablet + AudioDeviceInfo.TYPE_BLUETOOTH_A2DP))
    assertFalse(isSpeakerOnlyOutput(intArrayOf(AudioDeviceInfo.TYPE_TELEPHONY)))
  }
}
