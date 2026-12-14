import { isIosReviewSessionActive } from "@/modules/ios-review/session";
import { useAppNavigationStore } from "@/modules/navigation/store";
import { useAuthStore } from "@/store/auth-store";
import { mayUseTemporaryAccess } from "./logic";
import { createTemporaryAccessRefresher } from "./refresher";

const refresher = createTemporaryAccessRefresher({
  refreshCurrentUser: () => useAuthStore.getState().refreshCurrentUser(),
  refreshMenu: () => useAppNavigationStore.getState().refreshQuietly(),
});

export const refreshTemporaryAccess = refresher.refresh;

/** 打卡成功后调用：上班卡让临时页面出现，下班卡让它们收回。失败不影响已保存的打卡。 */
export async function refreshTemporaryAccessAfterPunch(): Promise<void> {
  const { isAuthenticated, access, user } = useAuthStore.getState();
  if (
    !mayUseTemporaryAccess({
      isAuthenticated,
      isReviewSession: isIosReviewSessionActive(),
      hasPermission: access.hasPermission,
      items: user?.temporaryAccess ?? [],
    })
  ) {
    return;
  }
  await refresher.refresh({ force: true });
}
