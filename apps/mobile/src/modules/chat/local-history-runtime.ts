// 把 local-history.ts 接到手机上：expo-sqlite 存、expo-crypto 加密、密钥放系统的加密区。
// 全 App 只有这个文件能把聊天内容写进手机，而且必须先加密。
//
// 一台手机同一时间只留一个账号的记录，密钥旁边记着是谁的；换了人登录，先删掉上一个人的。
import { AESEncryptionKey, AESSealedData, aesDecryptAsync, aesEncryptAsync } from "expo-crypto";
import * as SecureStore from "expo-secure-store";
import { deleteDatabaseAsync } from "expo-sqlite";
import { ExpoSqliteDriver } from "@/shared/db/expo-sqlite-driver";
import { deleteChatFiles } from "./chat-files";
import { LocalHistory, LocalHistoryStore, type HistoryCipher, type HistoryHost, NO_HISTORY } from "./local-history";

const DATABASE_NAME = "hb-chat-history.db";
const KEY_NAME = "hbweb_chat_history_key";
// 只限本机：换手机从备份恢复时带不走密钥，旧库打不开，删掉重新下载。
const KEY_OPTIONS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

interface SavedKey {
  owner: string;
  /** base64 */
  key: string;
}

function parseSavedKey(value: string | null): SavedKey | null {
  try {
    const saved = JSON.parse(value ?? "null") as Partial<SavedKey> | null;
    return typeof saved?.owner === "string" && typeof saved.key === "string" ? { owner: saved.owner, key: saved.key } : null;
  } catch {
    return null;
  }
}

function createCipher(key: AESEncryptionKey): HistoryCipher {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  return {
    async seal(text, context) {
      const sealed = await aesEncryptAsync(encoder.encode(text), key, { additionalData: encoder.encode(context) });
      return sealed.combined();
    },
    async open(sealed, context) {
      return decoder.decode(await aesDecryptAsync(AESSealedData.fromCombined(sealed), key, { additionalData: encoder.encode(context) }));
    },
  };
}

/** 打开和删除排队进行：上一个账号的还没删完，下一个账号的不能先开。 */
let tail: Promise<unknown> = Promise.resolve();
function inOrder<T>(operation: () => Promise<T>): Promise<T> {
  const result = tail.then(operation);
  tail = result.catch(() => undefined);
  return result;
}

async function destroyFiles(): Promise<void> {
  // 下载过的、选好没发出去的文件没有加密，跟着一起删。
  deleteChatFiles();
  // 先删密钥：就算后面删文件失败，留下的也打不开了。两步互不影响。
  await SecureStore.deleteItemAsync(KEY_NAME).catch(() => undefined);
  await deleteDatabaseAsync(DATABASE_NAME).catch(() => undefined);
}

const hostOf = (owner: string): HistoryHost => ({
  open: () =>
    inOrder(async () => {
      let stored: string | null;
      try {
        stored = await SecureStore.getItemAsync(KEY_NAME, KEY_OPTIONS);
      } catch {
        // 锁着屏时读不到，不等于坏了，别删；下次用到再试。
        return null;
      }
      const saved = parseSavedKey(stored);
      let key: AESEncryptionKey;
      if (saved?.owner === owner) {
        key = await AESEncryptionKey.import(saved.key, "base64");
      } else {
        await destroyFiles();
        key = await AESEncryptionKey.generate();
        await SecureStore.setItemAsync(KEY_NAME, JSON.stringify({ owner, key: await key.encoded("base64") }), KEY_OPTIONS);
      }
      const db = await new ExpoSqliteDriver().open(DATABASE_NAME);
      try {
        return await LocalHistoryStore.open(db, createCipher(key));
      } catch (error) {
        // 不关上就删不掉文件。
        await db.close().catch(() => undefined);
        throw error;
      }
    }),
  destroy: (store) =>
    inOrder(async () => {
      await SecureStore.deleteItemAsync(KEY_NAME).catch(() => undefined);
      await store?.close().catch(() => undefined);
      await destroyFiles();
    }),
});

let active: { owner: string; history: LocalHistory } | null = null;

/** 这个账号的本机记录。第一次用到才真的打开。 */
export function localHistoryOf(userGuid: string): LocalHistory {
  if (!userGuid) return NO_HISTORY;
  const owner = userGuid.toLowerCase();
  if (active?.owner === owner) return active.history;
  void active?.history.close();
  active = { owner, history: new LocalHistory(hostOf(owner)) };
  return active.history;
}

/** 登录过期、启动时连不上：关上，不删。 */
export async function closeLocalHistory(): Promise<void> {
  const current = active;
  active = null;
  await current?.history.close();
}

/** 主动退出、换账号、没有群聊权限了：全部删掉。这次运行没打开过也要删，手机上可能留着以前的。 */
export async function wipeLocalHistory(): Promise<void> {
  // 密钥不排队，马上删：前面有没做完的也不等，内容立刻就打不开了。
  await SecureStore.deleteItemAsync(KEY_NAME).catch(() => undefined);
  await (active ? active.history.wipe() : inOrder(destroyFiles));
}
