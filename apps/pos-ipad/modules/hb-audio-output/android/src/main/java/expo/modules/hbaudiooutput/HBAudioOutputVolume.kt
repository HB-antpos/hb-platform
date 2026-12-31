package expo.modules.hbaudiooutput

import android.media.AudioDeviceInfo
import kotlin.math.pow

/**
 * 接着 HDMI 时提示音走内置喇叭，但音量键和滑块调的是顾客屏那一路（安卓按输出设备分别记音量），
 * 喇叭停在原来的档位。这里把「用户现在调到的那一档」换算成播放器增益，
 * 让提示音听起来和把喇叭本身调到这一档一样。
 */

/** 除内置喇叭外还能放媒体声音的输出：有它们在时，当前媒体音量不是喇叭的档位。 */
private val EXTERNAL_OUTPUT_TYPES = intArrayOf(
  AudioDeviceInfo.TYPE_HDMI,
  AudioDeviceInfo.TYPE_HDMI_ARC,
  AudioDeviceInfo.TYPE_HDMI_EARC,
  AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
  AudioDeviceInfo.TYPE_BLE_HEADSET,
  AudioDeviceInfo.TYPE_BLE_SPEAKER,
  AudioDeviceInfo.TYPE_WIRED_HEADSET,
  AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
  AudioDeviceInfo.TYPE_USB_HEADSET,
  AudioDeviceInfo.TYPE_USB_DEVICE,
  AudioDeviceInfo.TYPE_LINE_ANALOG,
  AudioDeviceInfo.TYPE_LINE_DIGITAL,
  AudioDeviceInfo.TYPE_DOCK,
)

/** 只有内置喇叭能放声音时，当前媒体音量就是喇叭的档位，值得记下来。 */
internal fun isSpeakerOnlyOutput(outputTypes: IntArray): Boolean =
  outputTypes.contains(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER) &&
    outputTypes.none { it in EXTERNAL_OUTPUT_TYPES }

/**
 * 把 AudioManager.getStreamVolumeDb 各档的返回值换算成线性增益。
 * 按约定它返回分贝（往下为负）；实测三星 SM-X820 返回的却是线性增益（最大档 1.0）。
 */
internal fun toAmplitudes(raw: FloatArray): FloatArray {
  val decibels = raw.any { it < 0f }
  return FloatArray(raw.size) { index ->
    when {
      index == 0 -> 0f
      decibels -> 10f.pow(raw[index] / 20f)
      else -> raw[index]
    }
  }
}

/**
 * 提示音播放器应设的增益。喇叭硬件档位停在 [speakerIndex]，要听起来像在 [userIndex] 档，
 * 就按两档增益之比衰减；用户那一档比喇叭现有档位还大时只能到 1（无法放大）。
 * 用户调到 0 即静音。数据不可用时返回 1，保持出声。
 */
internal fun cueGain(amplitudes: FloatArray, userIndex: Int, speakerIndex: Int): Float {
  if (userIndex <= 0) return 0f
  val user = amplitudes.getOrNull(userIndex) ?: return 1f
  val speaker = amplitudes.getOrNull(speakerIndex) ?: return 1f
  if (speaker <= 0f) return 1f
  return (user / speaker).coerceIn(0f, 1f)
}
