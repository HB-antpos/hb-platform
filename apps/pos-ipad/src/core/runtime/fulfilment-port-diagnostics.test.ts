import assert from "node:assert/strict";
import test from "node:test";

import type { FulfilmentStore } from "@hb/pos-domain/features/fulfilment/index";

import {
  observeFulfilmentHardware,
  observeFulfilmentStore,
} from "./fulfilment-port-diagnostics";

import type { ApplicationLogDraft } from "@/core/logging/application-log";
import { installSwallowedErrorSink } from "@/core/logging/swallowed-error-log";

function collectDrafts(): Readonly<{
  drafts: ApplicationLogDraft[];
  uninstall: () => void;
}> {
  const drafts: ApplicationLogDraft[] = [];
  return {
    drafts,
    uninstall: installSwallowedErrorSink((draft) => drafts.push(draft)),
  };
}

test("硬件端口成功时返回值原样透传、不写诊断", async () => {
  const { drafts, uninstall } = collectDrafts();
  try {
    const bytes = new Uint8Array([1, 2, 3]);
    const printed = { status: "printed" as const, errorCode: null };
    const opened = { status: "completed" as const, errorCode: null };
    const calls: string[] = [];
    const observed = observeFulfilmentHardware({
      async connect(deviceId) {
        calls.push(`connect:${deviceId}`);
      },
      async print(jobId, received) {
        calls.push(`print:${jobId}:${received === bytes}`);
        return printed;
      },
      async open(eventId) {
        calls.push(`open:${eventId}`);
        return opened;
      },
    });

    await observed.connect("printer-1");
    assert.equal(await observed.print("job-1", bytes), printed);
    assert.equal(await observed.open("event-1"), opened);
    assert.deepEqual(calls, [
      "connect:printer-1",
      "print:job-1:true",
      "open:event-1",
    ]);
    assert.equal(drafts.length, 0);
  } finally {
    uninstall();
  }
});

test("打印 / 钱箱 / 连接抛错时先写履约诊断，再把同一个异常原样抛回给 FulfilmentService", async () => {
  const { drafts, uninstall } = collectDrafts();
  try {
    const printFailure = Object.assign(new Error("BLE write timeout"), {
      code: "BLE_WRITE_TIMEOUT",
    });
    const drawerFailure = new Error("drawer pulse failed");
    const connectFailure = new Error("peripheral not found");
    const observed = observeFulfilmentHardware({
      connect: () => Promise.reject(connectFailure),
      print: () => Promise.reject(printFailure),
      open: () => Promise.reject(drawerFailure),
    });

    await assert.rejects(observed.connect("printer-1"), (error) => error === connectFailure);
    await assert.rejects(
      observed.print("job-1", new Uint8Array([9])),
      (error) => error === printFailure,
    );
    await assert.rejects(observed.open("event-1"), (error) => error === drawerFailure);

    assert.deepEqual(
      drafts.map((draft) => [
        draft.category,
        draft.level,
        draft.properties?.action,
        draft.properties?.errorCode,
      ]),
      [
        ["fulfilment.diagnostic", "Warning", "printer-connect", "PRINTER_CONNECT_FAILED"],
        ["fulfilment.diagnostic", "Error", "printer-print", "PRINT_EXCEPTION"],
        ["fulfilment.diagnostic", "Error", "drawer-open", "DRAWER_EXCEPTION"],
      ],
    );
    assert.equal(drafts[1]!.error, printFailure);
    assert.equal(drafts[1]!.properties?.errorOwnCode, "BLE_WRITE_TIMEOUT");
    assert.equal(drafts[1]!.properties?.["ctx.jobId"], "job-1");
    assert.equal(drafts[0]!.properties?.["ctx.printerId"], "printer-1");
    assert.equal(drafts[2]!.properties?.["ctx.eventId"], "event-1");
  } finally {
    uninstall();
  }
});

test("仓储只观察 finish 终态写入：抛错上报后原样抛回，返回值与其余方法原样转发", async () => {
  const { drafts, uninstall } = collectDrafts();
  try {
    const finishFailure = new Error("SQLITE_BUSY");
    let finishPrintResult: boolean | Error = true;
    const forwarded: string[] = [];
    const store = {
      async listQueuedPrintJobs() {
        forwarded.push("listQueuedPrintJobs");
        return [];
      },
      async finishPrintJob(jobId: string) {
        forwarded.push(`finishPrintJob:${jobId}`);
        if (finishPrintResult instanceof Error) throw finishPrintResult;
        return finishPrintResult;
      },
      async finishDrawerEvent() {
        throw finishFailure;
      },
    } as unknown as FulfilmentStore;
    const observed = observeFulfilmentStore(store);

    assert.deepEqual(await observed.listQueuedPrintJobs(), []);
    assert.equal(
      await observed.finishPrintJob("job-1", "Sending", "Printed", null, null),
      true,
    );
    finishPrintResult = false;
    assert.equal(
      await observed.finishPrintJob("job-1", "Sending", "Failed", "X", null),
      false,
      "CAS=0 的 false 照常透传，不当作异常上报",
    );
    assert.equal(drafts.length, 0);

    finishPrintResult = finishFailure;
    await assert.rejects(
      observed.finishPrintJob("job-2", "Sending", "Ambiguous", null, null),
      (error) => error === finishFailure,
    );
    await assert.rejects(
      observed.finishDrawerEvent(
        "event-1",
        "Requested",
        "Unknown",
        "DRAWER_EXCEPTION",
        {
          eventId: "audit-1",
          eventType: "CASH_DRAWER_OPEN",
          occurredAtIso: "2026-12-04T00:00:00.000Z",
          orderGuid: null,
          correlationId: "event-1",
          payload: {},
        },
      ),
      (error) => error === finishFailure,
    );
    assert.deepEqual(
      drafts.map((draft) => [
        draft.level,
        draft.properties?.action,
        draft.properties?.errorCode,
        draft.properties?.["ctx.state"],
      ]),
      [
        ["Error", "finish-print-job", "DURABILITY_CONFLICT", "Ambiguous"],
        ["Error", "finish-drawer-event", "DURABILITY_CONFLICT", "Unknown"],
      ],
    );
    assert.deepEqual(forwarded, [
      "listQueuedPrintJobs",
      "finishPrintJob:job-1",
      "finishPrintJob:job-1",
      "finishPrintJob:job-2",
    ]);
  } finally {
    uninstall();
  }
});
