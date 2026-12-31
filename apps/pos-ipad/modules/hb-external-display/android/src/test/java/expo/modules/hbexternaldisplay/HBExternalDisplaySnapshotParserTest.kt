package expo.modules.hbexternaldisplay

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class HBExternalDisplaySnapshotParserTest {
  private val advertUri = "file:///data/user/0/com.hbweb.posipad/cache/hb-pos-customer-display-ads/a.mp4"
  private val imageUri =
    "file:///data/user/0/com.hbweb.posipad/cache/hb-pos-customer-display-product-images/p.jpg"

  private fun money(cents: Any?) = mapOf("currency" to "AUD", "cents" to cents)

  /** Expo 把 JS 对象转成 Map，数字一律是 Double；这里按同样形状构造。 */
  private fun snapshot(overrides: Map<String, Any?> = emptyMap()): Map<String, Any?> {
    val base = linkedMapOf<String, Any?>(
      "revision" to 3.0,
      "mode" to "cart",
      "items" to listOf(
        mapOf(
          "name" to "Coke 375ml",
          "quantity" to "2",
          "unitPrice" to money(250.0),
          "amount" to money(450.0),
          "itemNumber" to "VC1001",
          "lookupCode" to "9300675024235",
          "grossAmount" to money(500.0),
          "discountRate" to "10",
          "imageUri" to imageUri,
        ),
      ),
      "summary" to mapOf("itemQuantity" to "2", "skuCount" to 1.0, "subtotal" to money(500.0)),
      "gst" to money(41.0),
      "discount" to money(50.0),
      "total" to money(450.0),
      "change" to money(0.0),
      "advert" to mapOf("kind" to "video", "localUri" to advertUri),
    )
    base.putAll(overrides)
    return base
  }

  private fun assertInvalid(field: String, record: Map<String, Any?>) {
    val error = assertThrows(HBExternalDisplayValidationException::class.java) {
      HBExternalDisplaySnapshotParser.parse(record)
    }
    assertEquals(field, error.field)
  }

  @Test
  fun parsesAWpfAlignedSnapshotAndEchoesOnlyAllowlistedFields() {
    val parsed = HBExternalDisplaySnapshotParser.parse(snapshot(mapOf("unknown" to "ignored")))

    assertEquals(3L, parsed.revision)
    assertEquals(HBExternalDisplayMode.CART, parsed.mode)
    assertEquals(
      "/data/user/0/com.hbweb.posipad/cache/hb-pos-customer-display-ads/a.mp4",
      parsed.advert?.filePath,
    )
    val payload = parsed.toPayload()
    assertFalse(payload.containsKey("unknown"))
    assertFalse(payload.containsKey("visibleItemStart"))
    assertEquals(3L, payload["revision"])
    assertEquals(mapOf("kind" to "video", "localUri" to advertUri), payload["advert"])
    @Suppress("UNCHECKED_CAST")
    val item = (payload["items"] as List<Map<String, Any?>>).single()
    assertEquals("VC1001", item["itemNumber"])
    assertEquals("10", item["discountRate"])
    assertEquals(mapOf("currency" to "AUD", "cents" to 500L), item["grossAmount"])
    assertEquals(imageUri, item["imageUri"])
  }

  @Test
  fun keepsAdvertAsExplicitNullAndOmitsMissingOptionalItemFields() {
    val parsed = HBExternalDisplaySnapshotParser.parse(
      snapshot(
        mapOf(
          "advert" to null,
          "items" to listOf(mapOf("name" to "Open item", "quantity" to "1.5", "amount" to money(-100.0))),
          "summary" to null,
        ),
      ),
    )
    val payload = parsed.toPayload()

    assertTrue(payload.containsKey("advert"))
    assertNull(payload["advert"])
    assertFalse(payload.containsKey("summary"))
    @Suppress("UNCHECKED_CAST")
    val item = (payload["items"] as List<Map<String, Any?>>).single()
    assertEquals(setOf("name", "quantity", "amount"), item.keys)
  }

  @Test
  fun rejectsInvalidTopLevelFields() {
    assertInvalid("revision", snapshot(mapOf("revision" to -1.0)))
    assertInvalid("revision", snapshot(mapOf("revision" to 1.5)))
    assertInvalid("revision", snapshot(mapOf("revision" to Double.NaN)))
    assertInvalid("revision", snapshot(mapOf("revision" to 9_007_199_254_740_992.0)))
    assertInvalid("mode", snapshot(mapOf("mode" to "checkout")))
    assertInvalid("items", snapshot(mapOf("items" to List(101) { emptyMap<String, Any?>() })))
    assertInvalid("gst.currency", snapshot(mapOf("gst" to mapOf("currency" to "NZD", "cents" to 1.0))))
    assertInvalid("total.cents", snapshot(mapOf("total" to money(9_007_199_254_740_992.0))))
  }

  @Test
  fun visibleItemStartMustStayInsideTheSixRowWindow() {
    val items = List(8) { index -> mapOf("name" to "Item $index", "quantity" to "1", "amount" to money(100.0)) }

    val parsed = HBExternalDisplaySnapshotParser.parse(
      snapshot(mapOf("items" to items, "visibleItemStart" to 2.0)),
    )
    assertEquals(2, parsed.visibleItemStart)
    assertEquals(2, parsed.toPayload()["visibleItemStart"])
    assertInvalid("visibleItemStart", snapshot(mapOf("items" to items, "visibleItemStart" to 3.0)))
    assertInvalid("visibleItemStart", snapshot(mapOf("items" to items, "visibleItemStart" to -1.0)))
  }

  @Test
  fun rejectsInvalidItemFields() {
    fun withItem(item: Map<String, Any?>) = snapshot(mapOf("items" to listOf(item)))
    val valid = mapOf("name" to "Coke", "quantity" to "1", "amount" to money(100.0))

    assertInvalid("items[0].name", withItem(valid + ("name" to "")))
    assertInvalid("items[0].name", withItem(valid + ("name" to "x".repeat(161))))
    assertInvalid("items[0].quantity", withItem(valid + ("quantity" to "1.2345")))
    assertInvalid("items[0].quantity", withItem(valid + ("quantity" to "abc")))
    assertInvalid("items[0].itemNumber", withItem(valid + ("itemNumber" to "")))
    assertInvalid("items[0].lookupCode", withItem(valid + ("lookupCode" to "9".repeat(65))))
    assertInvalid("items[0].discountRate", withItem(valid + ("discountRate" to "12.345")))
    // 折前金额与折扣率必须成对出现。
    assertInvalid("items[0].discountRate", withItem(valid + ("discountRate" to "10")))
    assertInvalid("items[0].discountRate", withItem(valid + ("grossAmount" to money(120.0))))
  }

  @Test
  fun localFileUrisRejectRemoteHostsQueriesAndTraversal() {
    fun withAdvert(uri: String) = snapshot(mapOf("advert" to mapOf("kind" to "image", "localUri" to uri)))

    assertEquals(
      "/cache/a.png",
      HBExternalDisplaySnapshotParser.parse(withAdvert("file://localhost/cache/a.png")).advert?.filePath,
    )
    assertInvalid("advert.localUri", withAdvert("https://cdn.example.com/a.png"))
    assertInvalid("advert.localUri", withAdvert("file://cdn.example.com/a.png"))
    assertInvalid("advert.localUri", withAdvert("file:///cache/a.png?x=1"))
    assertInvalid("advert.localUri", withAdvert("file:///cache/a.png#frag"))
    assertInvalid("advert.localUri", withAdvert("file:///cache/../secret.png"))
    assertInvalid("advert.localUri", withAdvert("file:///cache/%2e%2e/secret.png"))
    assertInvalid("advert.localUri", withAdvert("file:///" + "a".repeat(2_048)))
    assertInvalid(
      "advert.kind",
      snapshot(mapOf("advert" to mapOf("kind" to "gif", "localUri" to advertUri))),
    )
    assertInvalid(
      "items[0].imageUri",
      snapshot(
        mapOf(
          "items" to listOf(
            mapOf(
              "name" to "Coke",
              "quantity" to "1",
              "amount" to money(100.0),
              "imageUri" to "content://media/1",
            ),
          ),
        ),
      ),
    )
  }
}
