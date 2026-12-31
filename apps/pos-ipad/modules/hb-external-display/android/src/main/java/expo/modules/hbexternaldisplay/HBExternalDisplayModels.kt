package expo.modules.hbexternaldisplay

import java.net.URI
import java.net.URISyntaxException
import kotlin.math.floor
import kotlin.math.max

/** JS 的 Number.MAX_SAFE_INTEGER；金额分值、revision 等整数都不能超出它。 */
internal const val MAXIMUM_SAFE_JAVASCRIPT_INTEGER = 9_007_199_254_740_991L

/**
 * 客显购物车一屏可见行数上限（与 WPF 客显 72 行高 / 768 设计高对齐）。
 * 必须与 TS 契约 CUSTOMER_DISPLAY_VISIBLE_ITEM_LIMIT、iOS hbExternalDisplayVisibleItemLimit 保持一致。
 */
internal const val HB_EXTERNAL_DISPLAY_VISIBLE_ITEM_LIMIT = 6

private const val MAXIMUM_ITEM_COUNT = 100
private const val MAXIMUM_LOCAL_URI_LENGTH = 2_048

internal class HBExternalDisplayValidationException(val field: String) :
  IllegalArgumentException("Invalid external display field: $field")

internal enum class HBExternalDisplayMode(val raw: String) {
  IDLE("idle"),
  CART("cart"),
  PAYMENT("payment"),
  CHANGE("change"),
  SUCCESS("success");

  companion object {
    fun from(raw: Any?): HBExternalDisplayMode? = entries.firstOrNull { it.raw == raw }
  }
}

internal enum class HBExternalDisplayAdvertKind(val raw: String) {
  IMAGE("image"),
  VIDEO("video");

  companion object {
    fun from(raw: Any?): HBExternalDisplayAdvertKind? = entries.firstOrNull { it.raw == raw }
  }
}

internal data class HBExternalDisplayMoney(val cents: Long) {
  fun toPayload(): Map<String, Any?> = linkedMapOf("currency" to "AUD", "cents" to cents)
}

internal data class HBExternalDisplayItem(
  val name: String,
  val quantity: String,
  val unitPrice: HBExternalDisplayMoney?,
  val amount: HBExternalDisplayMoney,
  // 以下为对齐 WPF 客显追加的可选字段，缺省时按无该信息渲染。
  val itemNumber: String?,
  val lookupCode: String?,
  val grossAmount: HBExternalDisplayMoney?,
  val discountRate: String?,
  val imageUri: String?,
) {
  /** React 层只靠 onSnapshotChanged 拿快照，这里漏字段就会丢字段；缺省的可选字段不写键。 */
  fun toPayload(): Map<String, Any?> {
    val payload = linkedMapOf<String, Any?>(
      "name" to name,
      "quantity" to quantity,
      "amount" to amount.toPayload(),
    )
    unitPrice?.let { payload["unitPrice"] = it.toPayload() }
    itemNumber?.let { payload["itemNumber"] = it }
    lookupCode?.let { payload["lookupCode"] = it }
    grossAmount?.let { payload["grossAmount"] = it.toPayload() }
    discountRate?.let { payload["discountRate"] = it }
    imageUri?.let { payload["imageUri"] = it }
    return payload
  }
}

internal data class HBExternalDisplaySummary(
  val itemQuantity: String,
  val skuCount: Long,
  val subtotal: HBExternalDisplayMoney,
) {
  fun toPayload(): Map<String, Any?> = linkedMapOf(
    "itemQuantity" to itemQuantity,
    "skuCount" to skuCount,
    "subtotal" to subtotal.toPayload(),
  )
}

/** 广告身份：类型 + 本地 URI 相同即视为同一条广告，可直接复用正在显示的媒体。 */
internal data class HBExternalDisplayAdvertIdentity(val kind: String, val localUri: String)

internal data class HBExternalDisplayAdvert(
  val kind: HBExternalDisplayAdvertKind,
  val localUri: String,
  /** 已通过校验的本地文件路径；原生层只按路径读文件，永不联网。 */
  val filePath: String,
) {
  val identity: HBExternalDisplayAdvertIdentity
    get() = HBExternalDisplayAdvertIdentity(kind.raw, localUri)

  fun toPayload(): Map<String, Any?> = linkedMapOf("kind" to kind.raw, "localUri" to localUri)
}

internal data class HBExternalDisplaySnapshot(
  val revision: Long,
  val mode: HBExternalDisplayMode,
  val items: List<HBExternalDisplayItem>,
  val visibleItemStart: Int?,
  val summary: HBExternalDisplaySummary?,
  val gst: HBExternalDisplayMoney,
  val discount: HBExternalDisplayMoney,
  val total: HBExternalDisplayMoney,
  val change: HBExternalDisplayMoney,
  val advert: HBExternalDisplayAdvert?,
) {
  /** 只回传白名单字段；advert 缺省时显式为 null（TS 契约要求 advert 是 nullable 而非 optional）。 */
  fun toPayload(): Map<String, Any?> {
    val payload = linkedMapOf<String, Any?>(
      "revision" to revision,
      "mode" to mode.raw,
      "items" to items.map { it.toPayload() },
      "gst" to gst.toPayload(),
      "discount" to discount.toPayload(),
      "total" to total.toPayload(),
      "change" to change.toPayload(),
      "advert" to advert?.toPayload(),
    )
    summary?.let { payload["summary"] = it.toPayload() }
    visibleItemStart?.let { payload["visibleItemStart"] = it }
    return payload
  }
}

/**
 * 把 JS 传来的快照（Expo 转成的 Map，数字一律是 Double）校验成强类型模型。
 * 规则与 iOS HBExternalDisplaySnapshotRecord.validated() 及 TS CustomerDisplaySnapshotSchema 一致；
 * 任何字段不合法都整体拒收，不做部分渲染。
 */
internal object HBExternalDisplaySnapshotParser {
  private val quantityPattern = Regex("^-?[0-9]+(?:\\.[0-9]{1,3})?$")
  private val discountRatePattern = Regex("^[0-9]{1,3}(?:\\.[0-9]{1,2})?$")

  fun parse(record: Map<String, Any?>): HBExternalDisplaySnapshot {
    val revision = safeInteger(record["revision"], "revision")
    if (revision < 0) invalid("revision")
    val mode = HBExternalDisplayMode.from(record["mode"]) ?: invalid("mode")
    val rawItems = when (val items = record["items"]) {
      null -> emptyList<Any?>()
      is List<*> -> items
      else -> invalid("items")
    }
    if (rawItems.size > MAXIMUM_ITEM_COUNT) invalid("items")
    val maximumVisibleItemStart = max(0, rawItems.size - HB_EXTERNAL_DISPLAY_VISIBLE_ITEM_LIMIT)
    val visibleItemStart = record["visibleItemStart"]?.let {
      val value = safeInteger(it, "visibleItemStart")
      if (value < 0 || value > maximumVisibleItemStart) invalid("visibleItemStart")
      value.toInt()
    }

    return HBExternalDisplaySnapshot(
      revision = revision,
      mode = mode,
      items = rawItems.mapIndexed { index, item -> parseItem(asRecord(item, "items[$index]"), index) },
      visibleItemStart = visibleItemStart,
      summary = record["summary"]?.let { parseSummary(asRecord(it, "summary")) },
      gst = money(record["gst"], "gst"),
      discount = money(record["discount"], "discount"),
      total = money(record["total"], "total"),
      change = money(record["change"], "change"),
      advert = record["advert"]?.let { parseAdvert(asRecord(it, "advert")) },
    )
  }

  private fun parseItem(record: Map<String, Any?>, index: Int): HBExternalDisplayItem {
    val field = "items[$index]"
    val name = record["name"] as? String ?: invalid("$field.name")
    if (name.length !in 1..160) invalid("$field.name")
    val quantity = record["quantity"] as? String ?: invalid("$field.quantity")
    if (!quantityPattern.matches(quantity)) invalid("$field.quantity")
    val itemNumber = optionalString(record["itemNumber"], "$field.itemNumber")
    if (itemNumber != null && itemNumber.length !in 1..64) invalid("$field.itemNumber")
    val lookupCode = optionalString(record["lookupCode"], "$field.lookupCode")
    if (lookupCode != null && lookupCode.length !in 1..64) invalid("$field.lookupCode")
    val discountRate = optionalString(record["discountRate"], "$field.discountRate")
    if (discountRate != null && !discountRatePattern.matches(discountRate)) {
      invalid("$field.discountRate")
    }
    val grossAmount = record["grossAmount"]?.let { money(it, "$field.grossAmount") }
    // 折前金额与折扣率只在该行有折扣时成对出现，缺一即视为非法快照。
    if ((grossAmount == null) != (discountRate == null)) invalid("$field.discountRate")
    val imageUri = optionalString(record["imageUri"], "$field.imageUri")
    imageUri?.let { validatedLocalFilePath(it, "$field.imageUri") }

    return HBExternalDisplayItem(
      name = name,
      quantity = quantity,
      unitPrice = record["unitPrice"]?.let { money(it, "$field.unitPrice") },
      amount = money(record["amount"], "$field.amount"),
      itemNumber = itemNumber,
      lookupCode = lookupCode,
      grossAmount = grossAmount,
      discountRate = discountRate,
      imageUri = imageUri,
    )
  }

  private fun parseSummary(record: Map<String, Any?>): HBExternalDisplaySummary {
    val itemQuantity = record["itemQuantity"] as? String ?: invalid("summary.itemQuantity")
    if (!quantityPattern.matches(itemQuantity)) invalid("summary.itemQuantity")
    val skuCount = safeInteger(record["skuCount"], "summary.skuCount")
    if (skuCount < 0) invalid("summary.skuCount")
    return HBExternalDisplaySummary(
      itemQuantity = itemQuantity,
      skuCount = skuCount,
      subtotal = money(record["subtotal"], "summary.subtotal"),
    )
  }

  private fun parseAdvert(record: Map<String, Any?>): HBExternalDisplayAdvert {
    val kind = HBExternalDisplayAdvertKind.from(record["kind"]) ?: invalid("advert.kind")
    val localUri = record["localUri"] as? String ?: invalid("advert.localUri")
    return HBExternalDisplayAdvert(
      kind = kind,
      localUri = localUri,
      filePath = validatedLocalFilePath(localUri, "advert.localUri"),
    )
  }

  private fun money(value: Any?, field: String): HBExternalDisplayMoney {
    val record = asRecord(value, field)
    if (record["currency"] != "AUD") invalid("$field.currency")
    return HBExternalDisplayMoney(safeInteger(record["cents"], "$field.cents"))
  }

  /**
   * 本地文件 URI 校验：广告与商品缩略图共用。只接受 file 协议、host 为空或 localhost、
   * 不带 query / fragment、没有 `..` 段，长度不超过 2048；客显层永不联网取资源。
   */
  fun validatedLocalFilePath(uri: String, field: String): String {
    if (uri.isEmpty() || uri.length > MAXIMUM_LOCAL_URI_LENGTH) invalid(field)
    val parsed = try {
      URI(uri)
    } catch (_: URISyntaxException) {
      invalid(field)
    }
    val host = parsed.host
    val path = parsed.path
    if (
      !"file".equals(parsed.scheme, ignoreCase = true) ||
      (host != null && host.isNotEmpty() && !host.equals("localhost", ignoreCase = true)) ||
      parsed.rawQuery != null ||
      parsed.rawFragment != null ||
      path.isNullOrEmpty() ||
      !path.startsWith("/") ||
      path.split('/').any { it == ".." || it == "." }
    ) {
      invalid(field)
    }
    return path
  }

  @Suppress("UNCHECKED_CAST")
  private fun asRecord(value: Any?, field: String): Map<String, Any?> =
    value as? Map<String, Any?> ?: invalid(field)

  private fun optionalString(value: Any?, field: String): String? = when (value) {
    null -> null
    is String -> value
    else -> invalid(field)
  }

  /** JS 数字到这里是 Double：必须有限、是整数、且在 JS 安全整数范围内。 */
  private fun safeInteger(value: Any?, field: String): Long {
    val result = when (value) {
      is Int -> value.toLong()
      is Long -> value
      is Number -> {
        val number = value.toDouble()
        if (!number.isFinite() || floor(number) != number) invalid(field)
        if (number > MAXIMUM_SAFE_JAVASCRIPT_INTEGER || number < -MAXIMUM_SAFE_JAVASCRIPT_INTEGER) {
          invalid(field)
        }
        number.toLong()
      }
      else -> invalid(field)
    }
    if (result > MAXIMUM_SAFE_JAVASCRIPT_INTEGER || result < -MAXIMUM_SAFE_JAVASCRIPT_INTEGER) {
      invalid(field)
    }
    return result
  }

  private fun invalid(field: String): Nothing = throw HBExternalDisplayValidationException(field)
}
