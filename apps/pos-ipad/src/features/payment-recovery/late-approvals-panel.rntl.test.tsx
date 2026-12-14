import { expect, jest, test } from "@jest/globals";
import { fireEvent, render, waitFor } from "@testing-library/react-native";
import { StyleSheet } from "react-native";

import { LateApprovalsPanel, type LateApprovalsService } from "./late-approvals-panel";

import type { ZellerLateApprovalRecord } from "@/core/db/sqlite-zeller-late-recheck-store";

const record: ZellerLateApprovalRecord = {
  attemptId: "attempt-1",
  sourceKind: "order",
  sourceGuid: "order-1",
  operation: "purchase",
  amountCents: 299,
  closedAtIso: "2026-12-14T00:57:00.000Z",
  reason: "LateApproval",
  reference: "HBZ-799287a33dc24df1bca3d33eea19b35a",
};

function createService(initial: readonly ZellerLateApprovalRecord[]) {
  let records = initial;
  const acknowledge = jest.fn(async ({ attemptId }: Readonly<{ attemptId: string; note: string }>) => {
    records = records.filter((item) => item.attemptId !== attemptId);
  });
  const list = jest.fn(async () => records);
  return { service: { list, acknowledge } satisfies LateApprovalsService, list, acknowledge };
}

test("迟到的批准：显示金额、单号和处理办法；没填说明不能结案，填了才交给主管确认，确认后从列表消失", async () => {
  const { service, acknowledge } = createService([record]);
  const screen = await render(<LateApprovalsPanel locale="zh" service={service} />);
  await waitFor(() => expect(screen.getByTestId("payment-recovery-late-approval-attempt-1")).toBeTruthy());

  expect(screen.getByText("后来查到已扣款")).toBeTruthy();
  expect(screen.getByText("AU$2.99")).toBeTruthy();
  expect(screen.getByText(/HBZ-799287a33dc24df1bca3d33eea19b35a/u)).toBeTruthy();
  expect(screen.getByText(/要把这笔退给顾客/u)).toBeTruthy();

  const resolve = screen.getByTestId("payment-recovery-late-approval-resolve-attempt-1");
  expect(StyleSheet.flatten(resolve.props.style).minHeight).toBeGreaterThanOrEqual(44);
  await fireEvent.press(resolve);
  expect(acknowledge).not.toHaveBeenCalled();

  await fireEvent.changeText(
    screen.getByTestId("payment-recovery-late-approval-note-attempt-1"),
    "  已在后台退回 $2.99  ",
  );
  await fireEvent.press(screen.getByTestId("payment-recovery-late-approval-resolve-attempt-1"));
  await waitFor(() => expect(screen.queryByTestId("payment-recovery-late-approvals")).toBeNull());
  expect(acknowledge).toHaveBeenCalledWith({ attemptId: "attempt-1", note: "已在后台退回 $2.99" });
});

test("迟到的批准：主管取消或保存失败时留在列表里，已填的说明不丢", async () => {
  const { service, acknowledge } = createService([record]);
  acknowledge.mockRejectedValueOnce(new Error("PAYMENT_RECOVERY_AUTHORIZATION_CANCELLED"));
  const screen = await render(<LateApprovalsPanel locale="en" service={service} />);
  await waitFor(() => expect(screen.getByText("Charged after all")).toBeTruthy());
  await fireEvent.changeText(screen.getByTestId("payment-recovery-late-approval-note-attempt-1"), "Refunded in Zeller");
  await fireEvent.press(screen.getByTestId("payment-recovery-late-approval-resolve-attempt-1"));
  await waitFor(() => expect(screen.getByTestId("payment-recovery-late-approvals-error")).toBeTruthy());
  expect(screen.getByTestId("payment-recovery-late-approval-note-attempt-1").props.value).toBe("Refunded in Zeller");
});

test("迟到的批准：退款、分期和对不上的结果各有说明", async () => {
  const { service } = createService([
    { ...record, attemptId: "refund", operation: "refund" },
    { ...record, attemptId: "installment", sourceKind: "installment", reason: "MultipleApproved" },
  ]);
  const screen = await render(<LateApprovalsPanel locale="zh" service={service} />);
  await waitFor(() => expect(screen.getByText("后来查到已退款")).toBeTruthy());
  expect(screen.getByText("结果对不上，需要核对")).toBeTruthy();
  expect(screen.getByText(/分期付款/u)).toBeTruthy();
});

test("迟到的批准：没有记录时整块不出现；读取失败时提示，不装作没有", async () => {
  const empty = createService([]);
  const screen = await render(<LateApprovalsPanel locale="zh" service={empty.service} />);
  await waitFor(() => expect(empty.list).toHaveBeenCalledTimes(1));
  expect(screen.queryByTestId("payment-recovery-late-approvals")).toBeNull();
  await screen.unmount();

  const failing = createService([]);
  failing.list.mockRejectedValue(new Error("DISK_IO"));
  const failed = await render(<LateApprovalsPanel locale="zh" service={failing.service} />);
  await waitFor(() => expect(failed.getByText("无法读取迟到的刷卡结果。")).toBeTruthy());
});
