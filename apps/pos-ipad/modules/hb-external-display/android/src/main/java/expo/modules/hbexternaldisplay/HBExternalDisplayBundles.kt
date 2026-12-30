package expo.modules.hbexternaldisplay

import android.os.Bundle

/**
 * 把快照 Map 转成 ReactHost.createSurface 的 initialProps。
 * RN 的 Arguments.fromBundle 只认 Bundle / List / 数字 / 字符串 / 布尔 / null：
 * 嵌套对象转 Bundle，对象数组转 ArrayList<Bundle>，Long 以 Double 传（JS 里都是 number）。
 */
internal fun Map<String, Any?>.toReactBundle(): Bundle {
  val bundle = Bundle()
  for ((key, value) in this) {
    putReactValue(bundle, key, value)
  }
  return bundle
}

@Suppress("UNCHECKED_CAST")
private fun putReactValue(bundle: Bundle, key: String, value: Any?) {
  when (value) {
    null -> bundle.putString(key, null)
    is String -> bundle.putString(key, value)
    is Boolean -> bundle.putBoolean(key, value)
    is Int -> bundle.putInt(key, value)
    is Number -> bundle.putDouble(key, value.toDouble())
    is Map<*, *> -> bundle.putBundle(key, (value as Map<String, Any?>).toReactBundle())
    is List<*> -> {
      val converted = ArrayList<Bundle>(value.size)
      for (element in value) {
        // 快照里的数组只有商品行（对象数组）；出现其他元素说明调用方传错了。
        val map = element as? Map<String, Any?>
          ?: throw IllegalArgumentException("Unsupported initial property list element for $key")
        converted.add(map.toReactBundle())
      }
      bundle.putParcelableArrayList(key, converted)
    }
    else -> throw IllegalArgumentException("Unsupported initial property for $key")
  }
}
