// 打开和某个人的私聊：已经聊过的直接进，没聊过的先让服务端建好再进。
import { useMemo, useRef, useState } from "react";
import type { Href } from "expo-router";
import { chatApi } from "./client";
import { chatErrorKey, isForbidden } from "./errors";
import { useCanDirect, useChatCache, useConversations, useDirectPeople } from "./hooks";
import { isSameUser } from "./messages";
import { buildChatRoomHref } from "./routes";

/** 没开通群聊、发不了消息的人（小写编号）：成员列表里显示成灰的，点不了。私聊没开放时是空的。 */
export function useNoAccessPeople(): ReadonlySet<string> {
  const canDirect = useCanDirect();
  const people = useDirectPeople(canDirect).data;
  return useMemo(
    () => new Set(canDirect ? people?.filter((person) => !person.canMessage).map((person) => person.userGuid.toLowerCase()) : []),
    [canDirect, people],
  );
}

/** go：怎么进聊天页。从群里点进来是叠一页，从选人页点进来是换掉选人页。errorKey 是没打开时的原因。 */
export function useOpenDirect(go: (href: Href) => void) {
  const cache = useChatCache();
  const conversations = useConversations().data;
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const busy = useRef(false);
  const open = async (userGuid: string) => {
    const existing = conversations?.find((conversation) => isSameUser(conversation.peer?.userGuid, userGuid));
    if (existing) return go(buildChatRoomHref(existing.id) as Href);
    // 连点两下只发一次，不然会叠出两个聊天页。
    if (busy.current) return;
    busy.current = true;
    setErrorKey(null);
    try {
      const detail = await chatApi.openDirect(userGuid);
      cache.setDetail(detail);
      go(buildChatRoomHref(detail.conversation.id) as Href);
    } catch (error) {
      // 刚调走、刚被收回权限，名单还没跟上。
      setErrorKey(isForbidden(error) ? "errors.sendNotAllowed" : chatErrorKey(error));
    } finally {
      busy.current = false;
    }
  };
  return { open, errorKey, clearError: () => setErrorKey(null) };
}
