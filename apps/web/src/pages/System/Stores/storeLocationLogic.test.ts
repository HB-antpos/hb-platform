import { formatCoordinate, parseCoordinateText } from './storeLocationLogic'

function assertEqual<T>(actual: T, expected: T, message: string) {
  if (actual !== expected) throw new Error(`${message}. Expected: ${String(expected)}, received: ${String(actual)}`)
}

function describe(text: string) {
  const result = parseCoordinateText(text)
  return result.ok ? formatCoordinate(result.coordinate) : result.reason
}

assertEqual(describe('-27.46977, 153.025131'), '-27.469770, 153.025131', 'Google Maps 复制的格式')
assertEqual(describe('  (-27.46977,153.025131) '), '-27.469770, 153.025131', '带括号、没有空格')
assertEqual(describe('-27.46977，153.025131'), '-27.469770, 153.025131', '中文逗号')
assertEqual(describe('-27.46977 153.025131'), '-27.469770, 153.025131', '只用空格隔开')
assertEqual(describe('153.025131, -27.46977'), 'swapped', '经纬度填反要指出来')
assertEqual(describe('27.46977, 153.025131'), 'outOfRange', '漏掉负号')
assertEqual(describe('0, 0'), 'outOfRange', '零点不能当成分店位置')
assertEqual(describe('-27.46977'), 'format', '只有一个数')
assertEqual(describe('39 Lutwyche Rd, Windsor'), 'format', '粘成了地址')
assertEqual(describe('-27.46977, 153.025131, 17'), 'format', '多出来的数字不能悄悄忽略')

console.log('storeLocationLogic.test.ts passed')
