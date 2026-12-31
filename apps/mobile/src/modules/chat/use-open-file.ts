// 点文件气泡：下载并打开，失败了提示。
import { useCallback, useEffect, useRef } from "react";
import type { ChatFileInfo } from "./attachments";
import { openChatFile } from "./chat-files";
import { ChatError, chatErrorKey, isAttachmentGone } from "./errors";
import { useLoadAttachmentUrl } from "./hooks";

/** onProblem 收到的是文案键。返回的函数等到打开（或失败）才结束，气泡靠它转圈。 */
export function useOpenFile(onProblem: (key: string) => void): (file: ChatFileInfo) => Promise<void> {
  const loadUrl = useLoadAttachmentUrl();
  // 最后点的是哪个：下载慢，等它的时候又点了别的、或者离开了这一页，先前那个就不弹出来。
  const wanted = useRef<string | null>(null);
  const report = useRef(onProblem);
  useEffect(() => {
    report.current = onProblem;
  });
  useEffect(() => () => {
    wanted.current = null;
  }, []);
  return useCallback(
    async (file: ChatFileInfo) => {
      wanted.current = file.attachmentId;
      const isWanted = () => wanted.current === file.attachmentId;
      try {
        await openChatFile(file, loadUrl, isWanted);
      } catch (error) {
        if (!isWanted()) return;
        report.current(isAttachmentGone(error) ? "errors.attachmentGone" : error instanceof ChatError ? chatErrorKey(error) : "file.openFailed");
      }
    },
    [loadUrl],
  );
}
