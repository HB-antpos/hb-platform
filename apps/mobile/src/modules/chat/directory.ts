// 建群、拉人时选人的规则：按分店和姓名筛、全选本店、默认选谁。名单一次取全，都在本机算。
import { isSameUser } from "./messages";
import type { ChatMe, ConversationMember, DirectoryStore, DirectoryUser } from "./types";

/**
 * 店长，不含总部。拉人只能拉自己管理的分店的人，私聊还能找同群的人（服务端判断），
 * 选人列表上也不写每个人是哪家店的。
 */
export const isStoreManager = (me: Pick<ChatMe, "isAdmin" | "canManageMembers">): boolean => me.canManageMembers && !me.isAdmin;

export interface DirectoryFilter {
  /** 为空是全部分店。 */
  storeCode: string | null;
  keyword: string;
}

const inStore = (user: DirectoryUser, storeCode: string | null) => !storeCode || user.storeCodes.includes(storeCode);

export function filterDirectory(users: readonly DirectoryUser[], { storeCode, keyword }: DirectoryFilter): DirectoryUser[] {
  const text = keyword.trim().toLowerCase();
  return users.filter((user) => inStore(user, storeCode) && user.displayName.toLowerCase().includes(text));
}

/** 只列有人可选的分店；名单里没有店名的不列。 */
export function storesWithUsers(stores: readonly DirectoryStore[], users: readonly DirectoryUser[]): DirectoryStore[] {
  const codes = new Set(users.flatMap((user) => user.storeCodes));
  return stores.filter((store) => codes.has(store.storeCode));
}

/** 已经在群里的不算。 */
export const selectable = (users: readonly DirectoryUser[]) => users.filter((user) => !user.inConversation);

/** 全部选上了就全部取消，否则全部选上；别的分店选好的人不动。 */
export function toggleAll(selected: readonly string[], users: readonly DirectoryUser[]): string[] {
  const guids = selectable(users).map((user) => user.userGuid);
  const rest = selected.filter((guid) => !guids.includes(guid));
  return isAllSelected(selected, users) ? rest : [...rest, ...guids];
}

export function isAllSelected(selected: readonly string[], users: readonly DirectoryUser[]): boolean {
  const candidates = selectable(users);
  return candidates.length > 0 && candidates.every((user) => selected.includes(user.userGuid));
}

/** 建的人不会自动进群，所以默认把自己选上；不想进可以取消。 */
export const defaultSelection = (users: readonly DirectoryUser[], myGuid: string) =>
  users.filter((user) => isSameUser(user.userGuid, myGuid)).map((user) => user.userGuid);

/** 店长排前面，调走的人排在店长后面好处理，其余按姓名。 */
export function sortMembers(members: readonly ConversationMember[]): ConversationMember[] {
  const rank = (member: ConversationMember) => (member.isManager ? 0 : member.notInStore ? 1 : 2);
  return [...members].sort((left, right) => rank(left) - rank(right) || left.displayName.localeCompare(right.displayName));
}
