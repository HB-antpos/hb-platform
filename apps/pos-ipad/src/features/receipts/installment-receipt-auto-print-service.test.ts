import assert from "node:assert/strict";
import test from "node:test";

import {
  INSTALLMENT_RECEIPT_AUTO_PRINT_JOB_PREFIX,
  InstallmentReceiptAutoPrintService,
} from "./installment-receipt-auto-print-service";

import type { InstallmentDetails } from "@/features/installments/installment-models";

const installmentGuid = "12345678-1234-1234-1234-abcdef47c164";
const details = { installmentGuid } as InstallmentDetails;

function createService(input: Readonly<{
  prepared?: Readonly<{ printerId: string; receiptBytes: Uint8Array }> | null;
  existing?: boolean;
  drain?: () => Promise<unknown>;
}> = {}) {
  const enqueued: {
    jobId: string;
    installmentGuid: string;
    printerId: string;
    receiptBytes: Uint8Array;
  }[] = [];
  let drains = 0;
  const service = new InstallmentReceiptAutoPrintService({
    receipts: {
      async prepareAutomatic(requested) {
        assert.equal(requested, details);
        return input.prepared === undefined
          ? {
              orderGuid: installmentGuid,
              externalOrderGuid: installmentGuid,
              printerId: "printer-1",
              receiptBytes: Uint8Array.of(1, 2, 3),
            }
          : input.prepared === null
            ? null
            : {
                orderGuid: installmentGuid,
                externalOrderGuid: installmentGuid,
                ...input.prepared,
              };
      },
    },
    printQueue: {
      async enqueueInstallmentReceiptPrintJob(job) {
        enqueued.push(job);
        return input.existing ? "existing" : "created";
      },
    },
    requestPrintDrain: () => {
      drains += 1;
      return input.drain ? input.drain() : Promise.resolve();
    },
  });
  return {
    service,
    enqueued,
    get drains() {
      return drains;
    },
  };
}

test("动作完成后按动作标识入队一张分期小票并请求排空打印队列", async () => {
  const harness = createService();

  assert.equal(await harness.service.printAfterAction(details, "action-1"), "queued");

  assert.deepEqual(harness.enqueued, [
    {
      jobId: `${INSTALLMENT_RECEIPT_AUTO_PRINT_JOB_PREFIX}action-1`,
      installmentGuid,
      printerId: "printer-1",
      receiptBytes: Uint8Array.of(1, 2, 3),
    },
  ]);
  assert.equal(harness.drains, 1);
});

test("同一动作重放时任务已存在：不重复出票，也不再唤醒打印", async () => {
  const harness = createService({ existing: true });

  assert.equal(await harness.service.printAfterAction(details, "action-1"), "existing");

  assert.equal(harness.enqueued.length, 1);
  assert.equal(harness.drains, 0);
});

test("渲染不出小票（没配打印机 / 事实不可验证）或没有动作标识时不入队", async () => {
  const unprepared = createService({ prepared: null });
  assert.equal(await unprepared.service.printAfterAction(details, "action-1"), "none");
  assert.equal(unprepared.enqueued.length, 0);

  const noKey = createService();
  assert.equal(await noKey.service.printAfterAction(details, "  "), "none");
  assert.equal(noKey.enqueued.length, 0);
});

test("不等打印机：排空打印队列很慢或失败都不拖住、不影响动作结果", async () => {
  const never = createService({ drain: () => new Promise(() => undefined) });
  assert.equal(await never.service.printAfterAction(details, "action-1"), "queued");

  const failing = createService({
    drain: () => Promise.reject(new Error("printer offline")),
  });
  assert.equal(await failing.service.printAfterAction(details, "action-2"), "queued");
});
