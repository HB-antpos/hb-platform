package expo.modules.hbexternaldisplay

/**
 * 视频广告失败重试计数（与 iOS 视图控制器的 videoFailureCounts / lastRequestedAdvertIdentity 同义）：
 * - 同一条广告最多失败 2 次，之后返回 advert-video-retry-exhausted，直到 JS 换了另一条广告；
 * - 换广告（或进入等待态）即清零。
 */
internal class HBExternalDisplayVideoRetryState(private val maximumFailureCount: Int = 2) {
  var lastRequestedIdentity: HBExternalDisplayAdvertIdentity? = null
    private set
  private val failureCounts = HashMap<HBExternalDisplayAdvertIdentity, Int>()

  fun prepare(identity: HBExternalDisplayAdvertIdentity) {
    if (lastRequestedIdentity == identity) return
    lastRequestedIdentity = identity
    failureCounts.clear()
  }

  fun reset() {
    lastRequestedIdentity = null
    failureCounts.clear()
  }

  fun recordFailure(identity: HBExternalDisplayAdvertIdentity) {
    failureCounts[identity] = (failureCounts[identity] ?: 0) + 1
  }

  fun canAttempt(identity: HBExternalDisplayAdvertIdentity): Boolean =
    (failureCounts[identity] ?: 0) < maximumFailureCount

  /** 只有仍是最近一次请求的广告、且没用完次数时才排重试；JS 已换广告的旧重试直接作废。 */
  fun shouldRetry(identity: HBExternalDisplayAdvertIdentity): Boolean =
    canAttempt(identity) && lastRequestedIdentity == identity
}

internal object HBExternalDisplayMediaMath {
  /**
   * 解码图片的 inSampleSize：取 2 的幂，保证缩小后仍不小于目标尺寸（广告图可能是 4K，整张解码容易 OOM）。
   */
  fun sampleSize(sourceWidth: Int, sourceHeight: Int, targetWidth: Int, targetHeight: Int): Int {
    if (sourceWidth <= 0 || sourceHeight <= 0 || targetWidth <= 0 || targetHeight <= 0) return 1
    var sample = 1
    while (sourceWidth / (sample * 2) >= targetWidth && sourceHeight / (sample * 2) >= targetHeight) {
      sample *= 2
    }
    return sample
  }

  /**
   * TextureView 默认把视频拉伸铺满；返回等比完整显示（不裁切，对应 iOS resizeAspect）所需的 x / y 缩放。
   */
  fun aspectFitScale(viewWidth: Int, viewHeight: Int, videoWidth: Int, videoHeight: Int): Pair<Float, Float> {
    if (viewWidth <= 0 || viewHeight <= 0 || videoWidth <= 0 || videoHeight <= 0) return 1f to 1f
    val viewAspect = viewWidth.toDouble() / viewHeight
    val videoAspect = videoWidth.toDouble() / videoHeight
    return if (videoAspect > viewAspect) {
      // 视频更宽：宽度铺满，高度按比例收缩。
      1f to (viewAspect / videoAspect).toFloat()
    } else {
      (videoAspect / viewAspect).toFloat() to 1f
    }
  }
}
