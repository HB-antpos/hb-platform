package com.hbweb.deviceagent.core

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/*
 * 丢失模式高频定位的本机队列与补传（约定 2.4），不碰安卓接口。
 * 写法照电池样本（core/Battery.kt）：本机递增的 seq，主后台回「已收到的最大 seq」，管家删到那里为止。
 */

/** 队列里的一个点。取不到坐标也记一条：连着哪个 Wi-Fi、还剩多少电同样是线索。 */
data class LostPoint(
  /** 本机自增，从 1 起，跨案件、跨重启只增不减。主后台按它去重。 */
  val seq: Long,
  val caseId: Long,
  val capturedAtMs: Long,
  val latitude: Double?,
  val longitude: Double?,
  val accuracyMeters: Double?,
  val provider: String?,
  val stale: Boolean,
  val wifiSsid: String?,
  val wifiBssid: String?,
  val batteryPercent: Int?,
  val charging: Boolean?,
  val errorCode: String?,
) {
  /** 上传正文里的一个元素。 */
  fun toJson(): JSONObject = JSONObject()
    .put("seq", seq)
    .put("capturedAtMs", capturedAtMs)
    .put("latitude", latitude ?: JSONObject.NULL)
    .put("longitude", longitude ?: JSONObject.NULL)
    .put("accuracyMeters", accuracyMeters ?: JSONObject.NULL)
    .put("provider", provider ?: JSONObject.NULL)
    .put("stale", stale)
    .put("wifiSsid", wifiSsid ?: JSONObject.NULL)
    .put("wifiBssid", wifiBssid ?: JSONObject.NULL)
    .put("batteryPercent", batteryPercent ?: JSONObject.NULL)
    .put("charging", charging ?: JSONObject.NULL)
    .put("errorCode", errorCode ?: JSONObject.NULL)

  /** 本机存储用的一行（不写键名，2000 条能省一半多空间）。 */
  fun toRow(): JSONArray = JSONArray()
    .put(seq)
    .put(caseId)
    .put(capturedAtMs)
    .put(latitude ?: JSONObject.NULL)
    .put(longitude ?: JSONObject.NULL)
    .put(accuracyMeters ?: JSONObject.NULL)
    .put(provider ?: JSONObject.NULL)
    .put(stale)
    .put(wifiSsid ?: JSONObject.NULL)
    .put(wifiBssid ?: JSONObject.NULL)
    .put(batteryPercent ?: JSONObject.NULL)
    .put(charging ?: JSONObject.NULL)
    .put(errorCode ?: JSONObject.NULL)

  companion object {
    private const val COLUMNS = 13

    /**
     * 由一次定位结果造一个点。
     * 时刻：取到新位置的用系统记下的定位时刻；只有系统缓存的旧位置（stale）或没取到坐标的，用这次尝试的时刻——
     * 这一条里的 Wi-Fi 和电量是此刻的，主后台也按它判断「是不是刚取的」，用几小时前那次定位的时刻就对不上了。
     */
    fun of(seq: Long, caseId: Long, report: LocationReport, attemptAtMs: Long): LostPoint {
      val fix = report.fix
      return LostPoint(
        seq = seq,
        caseId = caseId,
        capturedAtMs = if (fix != null && !report.stale) fix.capturedAtMs else attemptAtMs,
        latitude = fix?.latitude,
        longitude = fix?.longitude,
        accuracyMeters = fix?.accuracyMeters,
        provider = fix?.provider,
        stale = fix != null && report.stale,
        wifiSsid = report.wifi?.ssid,
        wifiBssid = report.wifi?.bssid,
        batteryPercent = report.battery?.percent,
        charging = report.battery?.charging,
        errorCode = if (fix == null) (report.error ?: LocationError.NO_FIX).name else null,
      )
    }

    /** 一行读不懂（长度不对、编号不是正整数）返回 null，由调用方跳过。 */
    fun fromRow(row: JSONArray?): LostPoint? {
      if (row == null || row.length() != COLUMNS) return null
      fun number(index: Int): Number? = if (row.isNull(index)) null else row.opt(index) as? Number
      fun text(index: Int): String? = if (row.isNull(index)) null else row.opt(index) as? String
      val seq = number(0)?.toLong() ?: return null
      val caseId = number(1)?.toLong() ?: return null
      val capturedAtMs = number(2)?.toLong() ?: return null
      if (seq <= 0 || caseId <= 0) return null
      return LostPoint(
        seq = seq,
        caseId = caseId,
        capturedAtMs = capturedAtMs,
        latitude = number(3)?.toDouble(),
        longitude = number(4)?.toDouble(),
        accuracyMeters = number(5)?.toDouble(),
        provider = text(6),
        stale = row.opt(7) == true,
        wifiSsid = text(8),
        wifiBssid = text(9),
        batteryPercent = number(10)?.toInt(),
        charging = row.opt(11) as? Boolean,
        errorCode = text(12),
      )
    }
  }
}

/**
 * 没传上去的点，按 seq 从小到大。最多 [CAPACITY] 条（2 分钟一条约 2.7 天），满了丢最旧的。
 * 下一个 seq 与点分开存（见 LostLocationStore）：点读坏了只丢点，seq 不能倒退，否则主后台会把新点当成重传的丢掉。
 */
data class LostLocationQueue(val points: List<LostPoint> = emptyList(), val nextSeq: Long = 1) {
  fun appended(caseId: Long, report: LocationReport, attemptAtMs: Long): LostLocationQueue {
    val point = LostPoint.of(nextSeq, caseId, report, attemptAtMs)
    return LostLocationQueue((points + point).takeLast(CAPACITY), nextSeq + 1)
  }

  /** 这一次上传带哪些：从最早的开始、同一个案件的、最多 [BATCH_SIZE] 条，正文不超过主后台的上限。 */
  fun batch(): List<LostPoint> {
    val caseId = points.firstOrNull()?.caseId ?: return emptyList()
    val result = mutableListOf<LostPoint>()
    var bytes = 0
    for (point in points) {
      if (point.caseId != caseId || result.size >= BATCH_SIZE) break
      // 平时 100 条约 30 KB。Wi-Fi 名称里全是要转义的怪字符时单条会大很多，超限的话整批会被拒、白白丢掉。
      bytes += point.toJson().toString().toByteArray(Charsets.UTF_8).size + 1
      if (result.isNotEmpty() && bytes > MAX_POINTS_BYTES) break
      result += point
    }
    return result
  }

  /** 删掉 seq ≤ [upToSeq] 的（上传期间新取的点 seq 更大，不受影响）。 */
  fun acknowledged(upToSeq: Long): LostLocationQueue = copy(points = points.filter { it.seq > upToSeq })

  fun pointsJson(): String = JSONArray().also { array -> points.forEach { array.put(it.toRow()) } }.toString()

  companion object {
    const val CAPACITY = 2000
    const val BATCH_SIZE = 100
    /** 主后台正文上限 64 KB，给外层和案件号留余量。 */
    const val MAX_POINTS_BYTES = 60_000

    /** 从本机存储恢复。读不懂的点跳过；下一个 seq 取「存着的」与「已有最大 + 1」中较大的，保证只增不减。 */
    fun restore(pointsJson: String?, storedNextSeq: Long): LostLocationQueue {
      val array = try {
        JSONArray(pointsJson.orEmpty().ifEmpty { "[]" })
      } catch (error: JSONException) {
        JSONArray()
      }
      val points = (0 until array.length())
        .mapNotNull { LostPoint.fromRow(array.optJSONArray(it)) }
        .sortedBy { it.seq }
        .distinctBy { it.seq }
        .takeLast(CAPACITY)
      return LostLocationQueue(points, maxOf(storedNextSeq, (points.lastOrNull()?.seq ?: 0L) + 1, 1L))
    }
  }
}

/** 上传接口的应答。 */
data class LostUploadAnswer(
  /** 主后台已收到的最大 seq。 */
  val ackSeq: Long,
  /** 这一批所属的案件是不是还要定位。只认明确的 false 才停，读不懂不停（策略仍是唯一的解除依据）。 */
  val active: Boolean,
) {
  companion object {
    /** 没有可用的 ackSeq 返回 null：这一批留着，下次再传。 */
    fun parse(body: String): LostUploadAnswer? {
      val root = try {
        JSONObject(body)
      } catch (error: JSONException) {
        return null
      }
      val data = root.optJSONObject("data") ?: root
      val ackSeq = when (val raw = data.opt("ackSeq")) {
        is Int -> raw.toLong()
        is Long -> raw
        else -> return null
      }
      return LostUploadAnswer(ackSeq, active = data.opt("active") != false)
    }
  }
}

/** 落盘的队列。定位服务取点、同步线程补传会同时来，所以只提供「读—改—写」一步完成的 [update]。 */
interface LostQueueStore {
  fun load(): LostLocationQueue
  fun update(transform: (LostLocationQueue) -> LostLocationQueue): LostLocationQueue
}

/** 一次上传请求的结局。 */
sealed interface LostSendResult {
  /** 2xx。 */
  data class Answered(val body: String) : LostSendResult
  /** 非 2xx；连不上或读写中断时 [status] 为 null。 */
  data class Failed(val status: Int?) : LostSendResult
}

/** 把队列从最早的开始一批一批传上去。 */
object LostUploader {
  const val PATH = "/api/device-agent/lost-mode/locations"

  /** 一轮最多传几批：主后台每台每分钟限 10 次，定位服务和同步可能挨着各来一轮。2000 条积压约 4 轮（8 分钟）传完。 */
  const val MAX_BATCHES_PER_RUN = 5

  fun body(caseId: Long, points: List<LostPoint>): String = JSONObject()
    .put("caseId", caseId)
    .put("points", JSONArray().also { array -> points.forEach { array.put(it.toJson()) } })
    .toString()

  /**
   * 传到队列空了、失败了、没进展了或够 [MAX_BATCHES_PER_RUN] 批为止。
   * @return 主后台说「不用再定位了」的案件号。调用方只在它是**当前**案件时才停服务——
   *   总部换过案件的话，补传旧案件积压的点必然得到 active=false，不能因此停了新案件的定位。
   */
  fun drain(store: LostQueueStore, send: (String) -> LostSendResult): Set<Long> {
    val ended = mutableSetOf<Long>()
    repeat(MAX_BATCHES_PER_RUN) {
      val batch = store.load().batch()
      if (batch.isEmpty()) return ended
      val caseId = batch.first().caseId
      val lastSeq = batch.last().seq
      when (val result = send(body(caseId, batch))) {
        is LostSendResult.Failed -> when (PhotoUpload.classify(result.status)) {
          // 主后台明确不收（不是 401 / 408 / 429）：再传一百遍也一样，丢掉这一批，免得一个坏点堵住后面的。
          PhotoUploadVerdict.DROP -> store.update { it.acknowledged(lastSeq) }
          // 连不上、凭据问题、限流、服务端出错：留着，这一轮到此为止。
          PhotoUploadVerdict.RETRY, PhotoUploadVerdict.DONE -> return ended
        }
        is LostSendResult.Answered -> {
          val answer = LostUploadAnswer.parse(result.body) ?: return ended
          if (!answer.active) ended += caseId
          // 只认本批范围内的确认：万一回了个过大的数，也不能把还没传过的点删掉。
          val upTo = minOf(answer.ackSeq, lastSeq)
          if (upTo < batch.first().seq) return ended
          store.update { it.acknowledged(upTo) }
        }
      }
    }
    return ended
  }
}
