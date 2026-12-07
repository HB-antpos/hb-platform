// 策略草稿的状态转换（纯函数）：底稿、草稿、服务器最新版三者的关系。界面与请求在 policy-draft.tsx。
// 规则：没改动时自动跟到最新版；有改动时底稿不动，新版只记下来提醒，绝不悄悄改掉正在编辑的内容。
import { carryPolicyChanges, comparePolicyWithLatest, diffPolicyDocuments, type DeviceAgentPolicyMerge } from "./policy-logic";
import type { DeviceAgentPolicy, DeviceAgentPolicyDocument } from "./policy-types";

export interface DeviceAgentPolicyDraft {
  /** 草稿是在哪一版上改的；保存时带它的版本号，对不上主后台会拒收。 */
  base: DeviceAgentPolicy;
  document: DeviceAgentPolicyDocument;
  /** 服务器上最近读到的一版；版本号比底稿大就是别人保存了新版。 */
  latest: DeviceAgentPolicy;
}

export function createPolicyDraft(policy: DeviceAgentPolicy): DeviceAgentPolicyDraft {
  return { base: policy, document: policy.document, latest: policy };
}

export function isPolicyDraftDirty(draft: DeviceAgentPolicyDraft): boolean {
  return diffPolicyDocuments(draft.base.document, draft.document).length > 0;
}

export function isPolicyDraftStale(draft: DeviceAgentPolicyDraft): boolean {
  return draft.latest.policyVersion > draft.base.policyVersion;
}

/**
 * 读到一份策略（定时刷新、切回前台、保存失败后重读）。
 * 版本号比手上的小：是慢了一拍的旧响应，扔掉，否则会把刚保存的内容退回去。
 */
export function receivePolicy(draft: DeviceAgentPolicyDraft | null, policy: DeviceAgentPolicy): DeviceAgentPolicyDraft {
  if (!draft) return createPolicyDraft(policy);
  if (policy === draft.latest || policy.policyVersion < draft.latest.policyVersion) return draft;
  return isPolicyDraftDirty(draft) ? { ...draft, latest: policy } : createPolicyDraft(policy);
}

export function updatePolicyDraft(
  draft: DeviceAgentPolicyDraft,
  update: (document: DeviceAgentPolicyDocument) => DeviceAgentPolicyDocument,
): DeviceAgentPolicyDraft {
  return { ...draft, document: update(draft.document) };
}

/** 放弃修改：直接回到服务器上最新的一版。 */
export function discardPolicyDraft(draft: DeviceAgentPolicyDraft): DeviceAgentPolicyDraft {
  return createPolicyDraft(draft.latest);
}

/** 把选中的改动带到最新版继续改。仍是草稿，要再核对一次才保存。 */
export function rebasePolicyDraft(draft: DeviceAgentPolicyDraft, keys: Iterable<string>): DeviceAgentPolicyDraft {
  return { base: draft.latest, document: carryPolicyChanges(draft.document, draft.latest.document, keys), latest: draft.latest };
}

export function getPolicyDraftMerge(draft: DeviceAgentPolicyDraft): DeviceAgentPolicyMerge {
  return comparePolicyWithLatest(draft.base.document, draft.document, draft.latest.document);
}

/**
 * 保存请求没拿到明确结果（断网、超时）后重读到的新版里，是不是已经包含了我的全部改动。
 * 是就当已保存：多半是请求到了、回应丢了；再发一次只会撞上版本冲突。
 */
export function isPolicyDraftAlreadySaved(draft: DeviceAgentPolicyDraft): boolean {
  if (!isPolicyDraftStale(draft)) return false;
  const merge = getPolicyDraftMerge(draft);
  return merge.both.length === 0 && merge.mineOnly.length === 0;
}
