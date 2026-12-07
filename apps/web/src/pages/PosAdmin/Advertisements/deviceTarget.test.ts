import type { AdvertisementDeviceOptionDto } from '../../../types/advertisement'
import {
  buildDeviceTargets,
  findDeviceOption,
  getStoresOfSelectedDevices,
  groupDeviceOptionsByStore,
  indexDeviceOptions,
  resolveDeviceTargetMode,
} from './deviceTarget'

function assertDeepEqual(actual: unknown, expected: unknown, message: string) {
  const actualJson = JSON.stringify(actual)
  const expectedJson = JSON.stringify(expected)
  if (actualJson !== expectedJson) {
    throw new Error(`${message}. Expected: ${expectedJson}, received: ${actualJson}`)
  }
}

assertDeepEqual(
  [
    resolveDeviceTargetMode({ targetDeviceSystems: [], targetDeviceCodes: [] }),
    resolveDeviceTargetMode({ targetDeviceSystems: ['AndroidTablet'], targetDeviceCodes: [] }),
    resolveDeviceTargetMode({ targetDeviceSystems: [], targetDeviceCodes: ['POS_1012_0609'] }),
  ],
  ['all', 'system', 'device'],
  '打开编辑弹窗时按已存的取值还原投放方式',
)

// 切换方式后表单里还留着上一种方式的选择，提交时不能带过去；两项始终都有值（空数组），否则服务端会当成旧客户端保持原值。
assertDeepEqual(
  [
    buildDeviceTargets('all', ['Windows'], ['POS_1012_0609']),
    buildDeviceTargets('system', ['Windows'], ['POS_1012_0609']),
    buildDeviceTargets('device', ['Windows'], ['POS_1012_0609']),
    buildDeviceTargets(undefined, undefined, undefined),
  ],
  [
    { targetDeviceSystems: [], targetDeviceCodes: [] },
    { targetDeviceSystems: ['Windows'], targetDeviceCodes: [] },
    { targetDeviceSystems: [], targetDeviceCodes: ['POS_1012_0609'] },
    { targetDeviceSystems: [], targetDeviceCodes: [] },
  ],
  '只提交当前方式的取值',
)

const options: AdvertisementDeviceOptionDto[] = [
  { deviceCode: 'POS_1012_0001', deviceSystem: 'Windows', storeCode: '1012', storeName: 'Glendale' },
  { deviceCode: 'POS_1012_0609', deviceSystem: 'AndroidTablet', storeCode: '1012', storeName: 'Glendale' },
  { deviceCode: 'POS_1028_0539', deviceSystem: 'AndroidTablet', storeCode: '1028', storeName: 'Charlestown' },
  { deviceCode: 'POS_1099_0001', deviceSystem: 'Windows', storeCode: '1099', storeName: ' ' },
]

assertDeepEqual(
  groupDeviceOptionsByStore(options).map((group) => [group.storeName, group.devices.map((item) => item.deviceCode)]),
  [
    ['1099', ['POS_1099_0001']],
    ['Charlestown', ['POS_1028_0539']],
    ['Glendale', ['POS_1012_0001', 'POS_1012_0609']],
  ],
  '设备按分店分组并按店名排序，没有店名时用分店代码',
)

const index = indexDeviceOptions(options)
assertDeepEqual(findDeviceOption(index, ' pos_1012_0609 ')?.deviceCode, 'POS_1012_0609', '设备编号大小写与空格不敏感')
assertDeepEqual(findDeviceOption(index, 'POS_1012_9999') ?? null, null, '不在选项里的设备（已停用）找不到')
assertDeepEqual(
  getStoresOfSelectedDevices(index, ['POS_1012_0609', 'POS_1028_0539', 'POS_1012_0001', 'POS_1012_9999']),
  ['Charlestown', 'Glendale'],
  '投放分店由所选设备推出并去重，已停用的设备不参与展示',
)

console.log('Advertisements deviceTarget.test.ts: ok')
