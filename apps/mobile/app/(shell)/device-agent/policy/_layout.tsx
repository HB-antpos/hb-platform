import { DeviceAgentPolicyShell } from "@/modules/device-agent/policy-shell";

// 从分类页地址直接进来时，下面垫一层总览，返回键有地方去。
export const unstable_settings = {
  anchor: "index",
};

export default function DeviceAgentPolicyLayout() {
  return <DeviceAgentPolicyShell />;
}
