// 拉人进群：店长只看得到自己管理的分店的人，而且不写每个人是哪家店的；总部看得到全部。
import { useState } from "react";
import { EmptyState } from "@/components/ui/EmptyState";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { chatApi } from "./client";
import { useChatCache, useChatMe, useDirectoryStores, useDirectoryUsers } from "./hooks";
import { ConversationPage, FooterButton, useAction, useGoBack } from "./manage-page";
import { MemberPicker } from "./member-picker";
import type { ConversationDetail } from "./types";

export function ChatAddMembersScreen() {
  const { t } = useAppTranslation("chat");
  return (
    <ConversationPage title={t("addMembers.title")}>
      {(detail) => (detail.permissions.canAddMembers ? <AddMembers detail={detail} /> : <EmptyState title={t("errors.forbidden")} />)}
    </ConversationPage>
  );
}

function AddMembers({ detail: { conversation } }: { detail: ConversationDetail }) {
  const { t } = useAppTranslation("chat");
  const goBack = useGoBack();
  const cache = useChatCache();
  const users = useDirectoryUsers(conversation.id);
  const stores = useDirectoryStores();
  // 身份还没取回来时先不写分店，不能先露一下再收起来。
  const isAdmin = useChatMe().data?.isAdmin === true;
  const { busy, run, toast } = useAction();
  const [storeCode, setStoreCode] = useState(conversation.storeCode);
  const [selected, setSelected] = useState<string[]>([]);

  const add = () =>
    void run(async () => {
      cache.setDetail(await chatApi.addMembers(conversation.id, selected));
      goBack();
    });

  return (
    <>
      <MemberPicker users={users} stores={stores} selected={selected} storeCode={storeCode} showStores={isAdmin} onChangeStore={setStoreCode} onChange={setSelected} />
      <FooterButton label={t("addMembers.submit", { count: selected.length })} disabled={selected.length === 0} busy={busy} onPress={add} />
      {toast}
    </>
  );
}
