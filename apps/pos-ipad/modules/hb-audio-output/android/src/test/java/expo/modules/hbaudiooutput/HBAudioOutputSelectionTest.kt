package expo.modules.hbaudiooutput

import android.media.AudioDeviceInfo
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class HBAudioOutputSelectionTest {
  @Test
  fun hdmiAttachedPrefersBuiltInSpeaker() {
    val outputs = intArrayOf(AudioDeviceInfo.TYPE_HDMI, AudioDeviceInfo.TYPE_BUILTIN_SPEAKER)

    assertEquals(1, preferredOutputIndex(outputs))
  }

  @Test
  fun hdmiReturnChannelsCountAsHdmi() {
    for (hdmi in intArrayOf(AudioDeviceInfo.TYPE_HDMI_ARC, AudioDeviceInfo.TYPE_HDMI_EARC)) {
      assertEquals(0, preferredOutputIndex(intArrayOf(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER, hdmi)))
    }
  }

  @Test
  fun withoutHdmiTheSystemKeepsRouting() {
    val outputs = intArrayOf(
      AudioDeviceInfo.TYPE_BUILTIN_SPEAKER,
      AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
      AudioDeviceInfo.TYPE_WIRED_HEADSET,
    )

    assertNull(preferredOutputIndex(outputs))
  }

  @Test
  fun withoutBuiltInSpeakerNothingIsForced() {
    assertNull(preferredOutputIndex(intArrayOf(AudioDeviceInfo.TYPE_HDMI)))
  }
}
