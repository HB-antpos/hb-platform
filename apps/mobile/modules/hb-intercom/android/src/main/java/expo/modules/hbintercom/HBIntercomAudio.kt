package expo.modules.hbintercom

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.media.MediaRecorder
import android.os.Build
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer

/** 把收到的 AAC 解出来直接放。走媒体通道，音量跟「媒体音量」。 */
internal class HBIntercomPlayer(context: Context) {
  private val audioManager = context.getSystemService(AudioManager::class.java)
  private val attributes = AudioAttributes.Builder()
    .setUsage(AudioAttributes.USAGE_MEDIA)
    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
    .build()
  // 短暂抢焦点：正在放的音乐会先停下来，对讲放完自动恢复。
  private val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
    .setAudioAttributes(attributes)
    .build()
  private val parser = HBIntercomAdts.Parser()
  private val info = MediaCodec.BufferInfo()
  private val codec: MediaCodec
  private val track: AudioTrack
  private var writtenFrames = 0L

  init {
    val format = MediaFormat.createAudioFormat(
      MediaFormat.MIMETYPE_AUDIO_AAC, HBIntercomAdts.SAMPLE_RATE, HBIntercomAdts.CHANNELS,
    )
    format.setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
    format.setByteBuffer("csd-0", ByteBuffer.wrap(HBIntercomAdts.AUDIO_SPECIFIC_CONFIG))
    codec = MediaCodec.createDecoderByType(MediaFormat.MIMETYPE_AUDIO_AAC)
    codec.configure(format, null, null, 0)
    codec.start()

    val minimum = AudioTrack.getMinBufferSize(
      HBIntercomAdts.SAMPLE_RATE, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT,
    )
    track = AudioTrack.Builder()
      .setAudioAttributes(attributes)
      .setAudioFormat(
        AudioFormat.Builder()
          .setSampleRate(HBIntercomAdts.SAMPLE_RATE)
          .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
          .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
          .build(),
      )
      // 半秒的缓冲：网络抖一下不至于断音。
      .setBufferSizeInBytes(maxOf(minimum, HBIntercomAdts.SAMPLE_RATE))
      .setTransferMode(AudioTrack.MODE_STREAM)
      .build()
    // 流式 AudioTrack 默认要写满整个缓冲才开始出声；调低到 1/8 秒，开口更快。
    if (Build.VERSION.SDK_INT >= 31) track.setStartThresholdInFrames(HBIntercomAdts.SAMPLE_RATE / 8)
    audioManager.requestAudioFocus(focus)
    track.play()
  }

  fun feed(data: ByteArray, length: Int) {
    for (frame in parser.push(data, length)) {
      val index = codec.dequeueInputBuffer(100_000)
      if (index < 0) continue
      codec.getInputBuffer(index)?.apply { clear(); put(frame) }
      codec.queueInputBuffer(index, 0, frame.size, 0, 0)
      drain()
    }
  }

  private fun drain() {
    while (true) {
      val index = codec.dequeueOutputBuffer(info, 10_000)
      if (index == MediaCodec.INFO_TRY_AGAIN_LATER) return
      if (index < 0) continue // 输出格式 / 缓冲区变了，接着取
      val pcm = ByteArray(info.size)
      codec.getOutputBuffer(index)?.apply { position(info.offset); get(pcm) }
      codec.releaseOutputBuffer(index, false)
      // 写不进去会等，等于按播放速度往下走。
      val written = track.write(pcm, 0, pcm.size)
      if (written > 0) writtenFrames += written / 2
    }
  }

  /**
   * drain = true：等缓冲里剩下的声音放完再收，不然最后半句会被切掉。
   * 先 stop 再等：很短的一句（「收到」）写不满起播的量，AudioTrack 不会自己开始放，
   * stop 会让它把已经写进去的放出来，这时马上 release 就一点声音都没有了。
   */
  fun close(drain: Boolean = true) {
    val remaining = runCatching { writtenFrames - (track.playbackHeadPosition.toLong() and 0xFFFFFFFFL) }.getOrDefault(0L)
    runCatching { track.stop() }
    if (drain && remaining > 0) {
      runCatching { Thread.sleep(minOf(1_500L, remaining * 1000 / HBIntercomAdts.SAMPLE_RATE + 100)) }
    }
    runCatching { track.release() }
    runCatching { codec.stop() }
    runCatching { codec.release() }
    runCatching { audioManager.abandonAudioFocusRequest(focus) }
  }
}

/** 录音并压成带 ADTS 头的 AAC，每攒够几帧交出去一段。 */
internal class HBIntercomRecorder(private val onChunk: (ByteArray) -> Unit) {
  @Volatile private var running = true

  fun stop() {
    running = false
  }

  /** 在调用它的线程里一直录，到 stop() 或到 deadline（毫秒时间戳）为止。调用前要已经有录音权限。 */
  @SuppressLint("MissingPermission")
  fun run(deadline: Long) {
    if (!running) return
    val minimum = AudioRecord.getMinBufferSize(
      HBIntercomAdts.SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT,
    )
    val record = AudioRecord(
      MediaRecorder.AudioSource.MIC,
      HBIntercomAdts.SAMPLE_RATE,
      AudioFormat.CHANNEL_IN_MONO,
      AudioFormat.ENCODING_PCM_16BIT,
      maxOf(minimum, 8_192),
    )
    val format = MediaFormat.createAudioFormat(
      MediaFormat.MIMETYPE_AUDIO_AAC, HBIntercomAdts.SAMPLE_RATE, HBIntercomAdts.CHANNELS,
    )
    format.setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
    // 24 kbps：人声够清楚，30 秒约 90 KB，离服务端一次 512 KB 的上限很远。
    format.setInteger(MediaFormat.KEY_BIT_RATE, 24_000)
    format.setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 4_096)
    val codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC)
    val info = MediaCodec.BufferInfo()
    val chunk = ByteArrayOutputStream()
    var frames = 0

    fun drain() {
      while (true) {
        val index = codec.dequeueOutputBuffer(info, 0)
        if (index == MediaCodec.INFO_TRY_AGAIN_LATER) return
        if (index < 0) continue
        // 编码器开头会吐一段配置数据，ADTS 头里已经带了同样的信息，不要它。
        if (info.size > 0 && (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG) == 0) {
          val frame = ByteArray(info.size)
          codec.getOutputBuffer(index)?.apply { position(info.offset); get(frame) }
          chunk.write(HBIntercomAdts.header(frame.size))
          chunk.write(frame)
          if (++frames >= HBIntercomAdts.FRAMES_PER_CHUNK) {
            onChunk(chunk.toByteArray())
            chunk.reset()
            frames = 0
          }
        }
        codec.releaseOutputBuffer(index, false)
      }
    }

    try {
      codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
      codec.start()
      record.startRecording()
      val pcm = ByteArray(2_048) // 1024 个采样，正好一帧
      var samples = 0L
      while (running && System.currentTimeMillis() < deadline) {
        val read = record.read(pcm, 0, pcm.size)
        if (read <= 0) break
        val index = codec.dequeueInputBuffer(100_000)
        if (index >= 0) {
          codec.getInputBuffer(index)?.apply { clear(); put(pcm, 0, read) }
          codec.queueInputBuffer(index, 0, read, samples * 1_000_000 / HBIntercomAdts.SAMPLE_RATE, 0)
          samples += read / 2
        }
        drain()
      }
      if (chunk.size() > 0) onChunk(chunk.toByteArray())
    } finally {
      runCatching { record.stop() }
      runCatching { record.release() }
      runCatching { codec.stop() }
      runCatching { codec.release() }
    }
  }
}
