import { normalizeDeviceManagementListResponse, normalizePosApiEntryStores } from "./api";

function assertEqual(actual: unknown, expected: unknown, label: string) {
  if (actual !== expected) {
    throw new Error(`${label}: expected ${String(expected)}, got ${String(actual)}`);
  }
}

const direct = normalizeDeviceManagementListResponse({
  devices: [
    {
      id: "device-1",
      hardwareId: "HW-001",
      deviceName: "Front POS",
      storeCode: "1001",
      storeName: "Sunnybank",
      status: 1,
      lastSeenAt: "2026-05-01T10:00:00Z",
      appVersion: "1.0.0",
      platform: "android",
    },
  ],
  pagination: {
    pageNumber: 2,
    pageSize: 20,
    totalCount: 55,
    totalPages: 3,
  },
});

assertEqual(direct.devices.length, 1, "direct payload keeps devices");
assertEqual(direct.devices[0]?.id, "device-1", "normalizes camel id");
assertEqual(direct.devices[0]?.hardwareId, "HW-001", "normalizes camel hardware id");
assertEqual(direct.devices[0]?.status, 1, "normalizes camel status");
assertEqual(direct.pagination.pageNumber, 2, "normalizes camel page number");
assertEqual(direct.pagination.totalCount, 55, "normalizes camel total count");

const enveloped = normalizeDeviceManagementListResponse({
  data: {
    Devices: [
      {
        Id: 42,
        HardwareId: "HW-042",
        DeviceName: "Warehouse PDA",
        StoreCode: "2002",
        StoreName: "Warehouse",
        Status: -1,
        CreatedAt: "2026-04-30T09:00:00Z",
        LastModified: "2026-05-02T11:00:00Z",
      },
    ],
    Pagination: {
      PageNumber: 1,
      PageSize: 10,
      TotalCount: 1,
      TotalPages: 1,
    },
  },
});

assertEqual(enveloped.devices.length, 1, "enveloped payload keeps devices");
assertEqual(enveloped.devices[0]?.id, "42", "normalizes Pascal numeric id to string");
assertEqual(enveloped.devices[0]?.hardwareId, "HW-042", "normalizes Pascal hardware id");
assertEqual(enveloped.devices[0]?.status, -1, "normalizes Pascal status");
assertEqual(enveloped.devices[0]?.updatedAt, "2026-05-02T11:00:00Z", "normalizes Pascal last modified");
assertEqual(enveloped.pagination.pageSize, 10, "normalizes Pascal page size");
assertEqual(enveloped.pagination.totalPages, 1, "normalizes Pascal total pages");

// 运行态字段（与 Web 设备列表同一接口）：PascalCase 也要认，未上报保持 null 而不是 0。
const runtime = normalizeDeviceManagementListResponse({
  data: {
    devices: [
      {
        Id: 7,
        HardwareId: "HW-007",
        Status: 1,
        SystemUptimeSeconds: 0,
        ProcessWorkingSetMb: 412,
        ProcessHandleCount: 1830,
        RustDeskClientVersion: "1.3.9",
        LastApiEntry: " AWS ",
        LastApiEntryAt: "2026-12-05T01:50:00Z",
      },
      { id: 8, hardwareId: "HW-008", status: 1, lastApiEntry: "cdn" },
    ],
    rustDeskLatestVersion: "1.4.0",
    pagination: { page: 1, pageSize: 20, total: 2, totalPages: 1 },
  },
});
assertEqual(runtime.rustDeskLatestVersion, "1.4.0", "keeps the RustDesk version pushed by remote maintenance");
assertEqual(runtime.devices[0]?.systemUptimeSeconds, 0, "zero uptime is a real value (just booted)");
assertEqual(runtime.devices[0]?.processWorkingSetMb, 412, "normalizes client memory");
assertEqual(runtime.devices[0]?.processHandleCount, 1830, "normalizes client handle count");
assertEqual(runtime.devices[0]?.rustDeskClientVersion, "1.3.9", "normalizes RustDesk client version");
assertEqual(runtime.devices[0]?.lastApiEntry, "aws", "normalizes the entry actually used");
assertEqual(runtime.devices[0]?.lastApiEntryAt, "2026-12-05T01:50:00Z", "keeps the entry timestamp");
assertEqual(runtime.devices[1]?.systemUptimeSeconds, null, "unreported uptime stays null");
assertEqual(runtime.devices[1]?.rustDeskClientVersion, null, "missing RustDesk record means not installed");
assertEqual(runtime.devices[1]?.lastApiEntry, null, "unknown entry values are dropped");
assertEqual(runtime.pagination.totalCount, 2, "reads the Web-style pagination total");

// 分店收银入口首选：接口直接返回数组，也可能包一层 data；缺分店代码或入口非法的行丢掉。
const entryStores = normalizePosApiEntryStores([
  { storeCode: "1012", mode: null, effectiveMode: "edge" },
  { StoreCode: "1028", EffectiveMode: "AWS" },
  { storeCode: "", effectiveMode: "aws" },
  { storeCode: "1042", effectiveMode: "cdn" },
]);
assertEqual(entryStores.length, 2, "keeps only rows with a store code and a known mode");
assertEqual(entryStores[1]?.storeCode, "1028", "reads Pascal store code");
assertEqual(entryStores[1]?.effectiveMode, "aws", "normalizes effective mode");
assertEqual(normalizePosApiEntryStores({ data: [{ storeCode: "1001", effectiveMode: "direct" }] }).length, 1, "unwraps an enveloped list");
assertEqual(normalizePosApiEntryStores(null).length, 0, "tolerates an empty payload");

const empty = normalizeDeviceManagementListResponse({});
assertEqual(empty.rustDeskLatestVersion, null, "missing RustDesk version is null");

assertEqual(empty.devices.length, 0, "missing devices fallback to empty list");
assertEqual(empty.pagination.pageNumber, 1, "missing pagination uses first page");

const hardwareOnly = normalizeDeviceManagementListResponse({
  devices: [{ hardwareId: "HW-NO-REGISTRATION-ID", status: 1 }],
});

assertEqual(hardwareOnly.devices[0]?.id, "HW-NO-REGISTRATION-ID", "hardware ID may remain a display fallback");
assertEqual(hardwareOnly.devices[0]?.registrationId, undefined, "hardware fallback must never become a writable registration ID");
