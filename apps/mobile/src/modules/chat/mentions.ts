// @成员：什么时候弹选人、怎么把名字插进输入框、发出时带上哪些人、收到时怎么高亮。
import type { ChatPerson } from "./types";

/**
 * 刚输入了一个 @ 时返回它的位置，否则返回 null。
 * 前面紧挨着英文字母或数字的不算，那多半是在打邮箱。
 */
export function findMentionTrigger(previous: string, next: string): number | null {
  if (next.length !== previous.length + 1) return null;
  let index = 0;
  while (index < previous.length && previous[index] === next[index]) index += 1;
  if (next[index] !== "@" || previous.slice(index) !== next.slice(index + 1)) return null;
  return index > 0 && /[A-Za-z0-9._-]/.test(next[index - 1]) ? null : index;
}

/** 把 @ 换成「@名字 」。at 是 @ 的位置；不是从输入框触发（长按头像）时传 null，接在最后面。 */
export function insertMention(text: string, at: number | null, person: ChatPerson): string {
  const mention = `@${person.displayName} `;
  if (at !== null && text[at] === "@") return text.slice(0, at) + mention + text.slice(at + 1);
  return text && !/\s$/.test(text) ? `${text} ${mention}` : text + mention;
}

/** 选过的人里，名字还留在文字里的才算 @到。 */
export function activeMentions(text: string, picked: readonly ChatPerson[]): ChatPerson[] {
  const unique = new Map(picked.map((person) => [person.userGuid, person]));
  return [...unique.values()].filter((person) => text.includes(`@${person.displayName}`));
}

export interface TextSegment {
  text: string;
  mention: boolean;
}

/** 把正文切成普通文字和「@名字」。名字有包含关系时（Li 和 Liam）先认长的。 */
export function splitMentions(body: string, mentions: readonly ChatPerson[]): TextSegment[] {
  const names = [...new Set(mentions.map((person) => person.displayName).filter(Boolean))].sort(
    (left, right) => right.length - left.length,
  );
  if (names.length === 0) return [{ text: body, mention: false }];
  const pattern = names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return body
    .split(new RegExp(`(@(?:${pattern}))`))
    .filter(Boolean)
    .map((text) => ({ text, mention: text.startsWith("@") && names.includes(text.slice(1)) }));
}
