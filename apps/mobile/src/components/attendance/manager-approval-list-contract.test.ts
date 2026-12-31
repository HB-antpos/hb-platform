import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const directory = dirname(fileURLToPath(import.meta.url));
const read = (name: string) => readFileSync(join(directory, name), "utf8");
const list = read("ManagerApprovalList.tsx");
const card = read("approvals/ApprovalCard.tsx");
const overtime = read("approvals/OvertimeReviewDetail.tsx");
const missing = read("approvals/MissingClockOutDetail.tsx");
const sick = read("approvals/SickLeaveReviewDetail.tsx");
const noShow = read("approvals/NoShowDetail.tsx");

// 列表：按工作日分组、本人申请判定、只认已知类型做筛选、显示打开时对账新增条数。
assert.match(list, /groupApprovalsByWorkDate/);
assert.match(list, /isSelfApproval\(item, currentUserGuid\)/);
assert.match(list, /isKnownAttendanceApprovalSourceType/);
assert.match(list, /approvals\.board\.reconcile/);
assert.doesNotMatch(card, /<Text[^>]*>\{item\.title\}<\/Text>/);

// 卡片：补卡写「从什么改成什么」；本人申请默认锁定，有 ReviewSelf 权限才给按钮且须二次确认。
assert.match(card, /originalPunchTimeLocal/);
assert.match(card, /requestedPunchTimeLocal/);
assert.match(card, /approvals\.board\.selfReview\.locked/);
assert.match(card, /Alert\.alert\(/);
// 用餐未休息加工时：拒绝要备注、批准按钮写明「批准加回」、细节行展示排班次数与记录次数。
assert.match(card, /validateAttendanceMealBreakApproval/);
assert.match(card, /actions\.approveMealBreak/);
assert.match(card, /approvals\.mealBreakDetail/);

// 创建加班入口：没有审核权限或没选门店时不传回调，不显示按钮。
assert.match(list, /\{onCreateOvertime \? \(/);
assert.match(read("AttendanceScreen.tsx"), /onCreateOvertime=\{\s*canReviewAttendance && selectedStoreCode/);

// 加班详情：精确到 1 分钟、上限是申请分钟，少批 / 拒绝沿用原校验（必须写备注），并显示申请原因。
assert.match(overtime, /maxMinutes=\{candidate\}/);
assert.match(overtime, /approval\.isManagerCreated && approval\.reviewRemark/);
assert.match(overtime, /validateAttendanceOvertimeApproval/);
assert.match(overtime, /approvedOvertimeMinutes: approvedMinutes/);

const punch = read("approvals/PunchReviewDetail.tsx");
const makeup = read("approvals/WeeklyMakeupDetail.tsx");
const resolveHook = read("work-time/use-approval-resolve.ts");

// 录入计入工时：漏下班、缺勤、打卡异常都走审核的 resolve（先预览、带版本保存），不再调用改打卡的接口。
for (const detail of [missing, noShow, punch]) {
  assert.match(detail, /useApprovalResolve\(/);
  assert.match(detail, /MakeupLostNotice/);
  assert.doesNotMatch(detail, /adjustManagedAttendancePunch|previewManagedAttendancePunchAdjustment/);
}
assert.match(resolveHook, /previewRevision: override \? undefined : ready\?\.previewRevision/);
assert.match(resolveHook, /"RESOLVE_PREVIEW_STALE"/);
assert.match(missing, /action: "ExcludeSegment"/);
assert.match(noShow, /action: "ConvertSickLeave"/);

// 打卡异常：有排班的二选一；没有排班的仍是拒绝 / 批准。
assert.match(punch, /workTime\.byPunch/);
assert.match(punch, /submit\("reject"\)/);

// 补工时：只有合计仍待审、没有别的待审时才能批准；「不补」走原拒绝接口。
assert.match(makeup, /week\?\.status === "Pending" && !blocked/);
assert.match(makeup, /onReject\(payload\)/);
assert.match(list, /detail\.kind === "weeklyMakeup"/);

// 病假：医嘱可点开大图；拒绝必须写原因。
assert.match(sick, /maximumZoomScale/);
assert.match(sick, /approvals\.board\.sick\.rejectReasonRequired/);

// 缺勤：卡片进详情；「确认缺勤」走批准，没有直接驳回的入口；列表筛选认 NoShow。
assert.match(card, /item\.sourceType === "NoShow"\) return "noShow"/);
assert.match(card, /canRejectAttendanceApproval\(item\.sourceType\)/);
assert.match(list, /detail\.kind === "noShow"/);
assert.match(list, /"NoShow",/);
assert.match(noShow, /onApprove\(\{ approvalGuid: approval\.approvalGuid/);
assert.match(noShow, /approvals\.board\.noShow\.confirm/);
assert.doesNotMatch(noShow, /onReject/);

console.log("manager-approval-list-contract.test.ts: ok");
