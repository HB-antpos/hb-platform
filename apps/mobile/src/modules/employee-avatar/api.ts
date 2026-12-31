import { apiClient } from "@/shared/api/client";
import { createEmployeeAvatarApi } from "./api-core";

export const employeeAvatarApi = createEmployeeAvatarApi(apiClient);
