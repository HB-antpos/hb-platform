package expo.modules.hbaudiooutput

import android.media.AudioDeviceInfo

/** 视为「接着外接屏」的输出类型。 */
private val HDMI_OUTPUT_TYPES = intArrayOf(
  AudioDeviceInfo.TYPE_HDMI,
  AudioDeviceInfo.TYPE_HDMI_ARC,
  AudioDeviceInfo.TYPE_HDMI_EARC,
)

/**
 * 接着 HDMI 且本机有内置喇叭时，返回喇叭在输出列表里的下标；其余情况返回 null，交回系统默认路由
 * （没接 HDMI 时插的耳机、蓝牙音箱照常使用）。
 */
internal fun preferredOutputIndex(outputTypes: IntArray): Int? {
  if (outputTypes.none { it in HDMI_OUTPUT_TYPES }) return null
  return outputTypes.indexOf(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER).takeIf { it >= 0 }
}
