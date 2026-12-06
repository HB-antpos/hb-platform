// 设备管家策略接口：GET / PUT /api/device-agent/admin/policy（看 DeviceRegistration.View，改 DeviceRegistration.Manage）。
// 主后台没有「只改一项」的接口：保存是整份提交，并带上是在哪一版上改的，版本对不上会被拒收（409）。
import { DEVICE_AGENT_API_BASE } from "./api";
import { getDeviceAgentErrorCode } from "./logic";
import { asJsonRecord, normalizeDeviceAgentPolicy } from "./policy-model";
import type { DeviceAgentPolicy, JsonRecord } from "./policy-types";

async function getApiClient() {
  // 延迟加载，让纯逻辑测试不必初始化 React Native 运行时（同 api.ts）。
  const { apiClient } = await import("@/shared/api/client");
  return apiClient;
}

export async function fetchDeviceAgentPolicy(): Promise<DeviceAgentPolicy> {
  const apiClient = await getApiClient();
  const response = await apiClient.get(`${DEVICE_AGENT_API_BASE}/policy`);
  return normalizeDeviceAgentPolicy(response.data);
}

/** expectedPolicyVersion = 草稿是在哪一版上改的；还没保存过策略时传 0。 */
export async function saveDeviceAgentPolicy(expectedPolicyVersion: number, document: JsonRecord): Promise<DeviceAgentPolicy> {
  const apiClient = await getApiClient();
  const response = await apiClient.put(`${DEVICE_AGENT_API_BASE}/policy`, { expectedPolicyVersion, document });
  return normalizeDeviceAgentPolicy(response.data);
}

const MAX_REASON_LENGTH = 300;

export type DeviceAgentPolicySaveFailure =
  /** 别人先保存了新版（版本对不上）。 */
  | { kind: "conflict" }
  /** 没通过主后台校验，reason 是主后台写好的中文原因。 */
  | { kind: "invalid"; reason: string | null }
  /** 主后台明确说没存进去（无权限、保存失败等）。 */
  | { kind: "rejected" }
  /** 断网、超时、网关错误：存没存进去不知道，要重读才清楚。 */
  | { kind: "unknown" };

export function classifyPolicySaveError(error: unknown): DeviceAgentPolicySaveFailure {
  const code = getDeviceAgentErrorCode(error);
  if (code === "DEVICE_AGENT_POLICY_VERSION_CONFLICT" || code === "DEVICE_AGENT_POLICY_VERSION_REQUIRED") return { kind: "conflict" };
  const record = asJsonRecord(error);
  const response = asJsonRecord(record.response);
  if (code === "DEVICE_AGENT_POLICY_INVALID") {
    const message = asJsonRecord(response.data).message ?? record.message;
    const reason = typeof message === "string" ? message.trim().slice(0, MAX_REASON_LENGTH) : "";
    return { kind: "invalid", reason: reason || null };
  }
  if (code) return { kind: "rejected" };
  // 4xx 是主后台处理前就拒绝了（没登录、没权限）；其余（没有响应、5xx 网关错误）都不能断定没存进去。
  const status = typeof response.status === "number" ? response.status : null;
  return status !== null && status >= 400 && status < 500 ? { kind: "rejected" } : { kind: "unknown" };
}
