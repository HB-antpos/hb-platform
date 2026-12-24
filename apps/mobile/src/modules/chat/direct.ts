// 私聊的规则和文字：对方是哪家店的、为什么发不了、选人页怎么排、点头像能不能「发消息」。纯计算。
// 能找谁、能不能发都由服务端判断，这里只挑显示什么。
import { isStoreManager } from "./directory";
import type { ChatTranslate } from "./display";
import { isSameUser } from "./messages";
import type { ChatMe, ConversationDetail, ConversationSummary, DirectBlock, DirectPeer, DirectPerson, DirectStore } from "./types";

export const isDirect = (conversation: Pick<ConversationSummary, "kind"> | undefined): boolean => conversation?.kind === "direct";

/** 名字旁边的分店：总部的人写「总部」；挂好几家店的写第一家和总数。同名的人靠它区分，所以一直显示。 */
export function describeStores(t: ChatTranslate, person: Pick<DirectPeer, "isAdmin" | "stores">): string {
  if (person.isAdmin) return t("direct.headOffice");
  const [first] = person.stores;
  if (!first) return "";
  return person.stores.length === 1 ? first.storeName : t("direct.storesAndMore", { store: first.storeName, count: person.stores.length });
}

const BLOCK_KEYS: Record<DirectBlock, string> = {
  peerDisabled: "direct.block.peerDisabled",
  peerNoAccess: "direct.block.peerNoAccess",
  refusedByMe: "direct.block.refusedByMe",
  refusedByPeer: "direct.block.refusedByPeer",
};

/** 发不了的时候输入栏上那行字；能发时返回 null。以后服务端加了新的原因，这一版 App 不认识，也要说明发不了。 */
export function describeDirectBlock(t: ChatTranslate, detail: ConversationDetail): string | null {
  if (detail.permissions.canSend) return null;
  const block = detail.direct?.block;
  return t(block ? BLOCK_KEYS[block] : "errors.sendNotAllowed");
}

export type MessageState = "ok" | "noAccess" | "outOfReach";

/**
 * 点头像、点成员弹出的卡片上，「发消息」能不能点。已经有私聊的随时能进。
 * 名单还没取回来时先让点，不能找的由服务端说。
 */
export function messageStateOf(
  userGuid: string,
  people: readonly DirectPerson[] | undefined,
  conversations: readonly ConversationSummary[] | undefined,
): MessageState {
  if (conversations?.some((conversation) => isSameUser(conversation.peer?.userGuid, userGuid))) return "ok";
  const person = people?.find((item) => isSameUser(item.userGuid, userGuid));
  if (person) return person.canMessage ? "ok" : "noAccess";
  return people ? "outOfReach" : "ok";
}

/** 我只能找哪些人：店长是自己管理的分店和同群，店员是同店和同群。 */
export const reachKeyOf = (me: Pick<ChatMe, "isAdmin" | "canManageMembers">): string =>
  isStoreManager(me) ? "direct.managedOnly" : "direct.outOfReach";

/** 「发消息」点不了时写的原因；能点就是 null。 */
export function messageNoteKey(state: MessageState, me: Pick<ChatMe, "isAdmin" | "canManageMembers">): string | null {
  if (state === "ok") return null;
  return state === "noAccess" ? "direct.noAccess" : reachKeyOf(me);
}

// ---- 选人页

/** 只有总部能找所有人。 */
export const canFindAnyone = (me: Pick<ChatMe, "isAdmin">): boolean => me.isAdmin;

/** 总部和店长是一份名单，用分店筛；店员只有同店和同群的人，按这两类分段列出来。 */
export const filtersByStore = (me: Pick<ChatMe, "isAdmin" | "canManageMembers">): boolean => canFindAnyone(me) || isStoreManager(me);

/** 名单里出现过的分店，筛选用。 */
export function storesOfPeople(people: readonly DirectPerson[]): DirectStore[] {
  const stores = new Map(people.flatMap((person) => person.stores).map((store) => [store.storeCode, store]));
  return [...stores.values()].sort((left, right) => left.storeName.localeCompare(right.storeName));
}

export type PeopleRow =
  | { type: "section"; key: string; title: string; count: number | null }
  | { type: "person"; key: string; person: DirectPerson; note: string };

export function buildPeopleRows(
  t: ChatTranslate,
  people: readonly DirectPerson[],
  me: Pick<ChatMe, "isAdmin" | "canManageMembers" | "storeCodes">,
  filter: { storeCode: string | null; keyword: string },
): PeopleRow[] {
  const text = filter.keyword.trim().toLowerCase();
  const shown = people.filter(
    (person) =>
      person.displayName.toLowerCase().includes(text)
      && (!filter.storeCode || person.stores.some((store) => store.storeCode === filter.storeCode)),
  );
  const rows: PeopleRow[] = [];
  const add = (key: string, title: string | null, items: readonly DirectPerson[], noteOf: (person: DirectPerson) => string, count = true) => {
    if (items.length === 0) return;
    if (title !== null) rows.push({ type: "section", key, title, count: count ? items.length : null });
    rows.push(...items.map((person): PeopleRow => ({ type: "person", key: person.userGuid, person, note: noteOf(person) })));
  };
  // 店长的名单上不写每个人是哪家店的。
  const stores = (person: DirectPerson) => (isStoreManager(me) ? "" : describeStores(t, person));

  const reachable = shown.filter((person) => person.canMessage);
  if (filtersByStore(me)) {
    add("all", null, reachable, stores);
  } else {
    /** 和我共同的第一家店；没有就是只在同一个群里。 */
    const sharedStore = (person: DirectPerson) =>
      me.storeCodes.map((code) => person.stores.find((store) => store.storeCode === code)).find((store) => store !== undefined);
    for (const code of me.storeCodes) {
      const mates = reachable.filter((person) => sharedStore(person)?.storeCode === code);
      if (mates.length > 0) add(`store-${code}`, sharedStore(mates[0])?.storeName ?? code, mates, () => "");
    }
    add("group", t("direct.sections.sameGroup"), reachable.filter((person) => !sharedStore(person)), stores);
  }
  // 没开通的排在最后，点不了；写明原因，免得以为是找不到。
  const blockedNote = (person: DirectPerson) =>
    [filtersByStore(me) ? stores(person) : "", t("direct.noAccess")].filter(Boolean).join(" · ");
  add("blocked", t("direct.sections.blocked"), shown.filter((person) => !person.canMessage), blockedNote, false);
  return rows;
}
