import { useLocalSearchParams } from "expo-router";
import { DeviceAgentPolicyCategoryScreen } from "@/modules/device-agent/policy-category-screen";
import { parseDeviceAgentPolicyCategory } from "@/modules/device-agent/policy-model";
import { firstParam } from "@/modules/device-agent/routes";

export default function DeviceAgentPolicyCategoryRoute() {
  const params = useLocalSearchParams<{ category?: string | string[] }>();
  return <DeviceAgentPolicyCategoryScreen category={parseDeviceAgentPolicyCategory(firstParam(params.category))} />;
}
