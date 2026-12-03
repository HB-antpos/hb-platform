package expo.modules.hbsppscanner

import java.io.IOException
import java.io.InputStream

/** 串口字节流的读循环。只搬运字节，不解析、不记录内容；拼帧在 JS 侧完成。 */
internal object HBSppStreamReader {
  private const val BUFFER_SIZE = 512

  /** 一直读到流结束或出错（链路断开、本端关闭）才返回；每批字节按 0..255 交给回调。 */
  fun readUntilClosed(input: InputStream, onBytes: (List<Int>) -> Unit) {
    val buffer = ByteArray(BUFFER_SIZE)
    try {
      while (true) {
        val count = input.read(buffer)
        if (count < 0) return
        if (count > 0) onBytes(List(count) { index -> buffer[index].toInt() and 0xff })
      }
    } catch (_: IOException) {
      // 链路断开或本端关闭 socket：返回即可，由调用方收口。
    }
  }
}
