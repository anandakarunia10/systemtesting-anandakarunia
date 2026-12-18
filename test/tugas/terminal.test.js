import { afterEach, describe, expect, it, vi } from "vitest";
import { PaymentError } from "../../src/errors.js";
import {
  FlakyCardTerminal,
  defaultSleep,
  makeIdempotencyKey,
  runCardCheckout,
  runCardRefund,
} from "../../src/terminal.js";

const noSleep = async () => {};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
describe("terminal", () => {
  it("waits for defaultSleep and creates unique idempotency keys", async () => {
    vi.useFakeTimers();
    const pending = defaultSleep(30);
    await vi.advanceTimersByTimeAsync(29);
    let resolved = false;
    pending.then(() => { resolved = true; });
    await Promise.resolve();
    expect(resolved).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(resolved).toBe(true);

    const first = makeIdempotencyKey();
    const second = makeIdempotencyKey();
    expect(first).not.toBe(second);
    expect(first).toMatch(/^K\d+-\d+$/);
  });

  it("uses FlakyCardTerminal approved, declined, timeout, and network paths", async () => {
    vi.useFakeTimers();
    const terminal = new FlakyCardTerminal();
    const random = vi.spyOn(Math, "random");

    random.mockReturnValueOnce(0.9).mockReturnValueOnce(0.5);
    const approved = terminal.charge(100);
    await vi.advanceTimersByTimeAsync(30);
    await expect(approved).resolves.toEqual({
      status: "approved",
      authCode: "AUTH500000",
    });

    random.mockReturnValueOnce(0.2);
    const declined = terminal.charge(100);
    await vi.advanceTimersByTimeAsync(30);
    await expect(declined).resolves.toEqual({
      status: "declined",
      reason: "INSUFFICIENT_FUNDS",
    });

    random.mockReturnValueOnce(0.04);
    const timeout = terminal.charge(100);
    const timeoutAssertion = expect(timeout).rejects.toThrow("TIMEOUT");
    await vi.advanceTimersByTimeAsync(30);
    await timeoutAssertion;

    random.mockReturnValueOnce(0.08);
    const network = terminal.charge(100);
    const networkAssertion = expect(network).rejects.toThrow("NETWORK_DOWN");
    await vi.advanceTimersByTimeAsync(30);
    await networkAssertion;
  });

  it("uses FlakyCardTerminal refund approval and timeout paths", async () => {
    vi.useFakeTimers();
    const terminal = new FlakyCardTerminal();
    const random = vi.spyOn(Math, "random");

    random.mockReturnValueOnce(0.9).mockReturnValueOnce(0.25);
    const approved = terminal.refund("AUTH1", 100);
    await vi.advanceTimersByTimeAsync(30);
    await expect(approved).resolves.toEqual({
      status: "approved",
      authCode: "REF250000",
    });

    random.mockReturnValueOnce(0.05);
    const timeout = terminal.refund("AUTH1", 100);
    const timeoutAssertion = expect(timeout).rejects.toThrow("TIMEOUT");
    await vi.advanceTimersByTimeAsync(30);
    await timeoutAssertion;
  });

  it("runs checkout with approval, malformed, declined, and exhausted outcomes", async () => {
    const approvedTerminal = {
      charge: vi.fn(async () => ({
        status: "approved",
        authCode: "AUTH1",
      })),
    };
    await expect(runCardCheckout({
      totalCents: 500,
      terminal: approvedTerminal,
      idempotencyKey: "KEY1",
      sleep: noSleep,
    })).resolves.toEqual({ ok: true, authCode: "AUTH1", attempts: 1 });
    expect(approvedTerminal.charge).toHaveBeenCalledWith(500, {
      idempotencyKey: "KEY1",
    });

    const malformedTerminal = {
      charge: vi.fn(async () => ({ status: "unknown" })),
    };
    await expect(runCardCheckout({
      totalCents: 500,
      terminal: malformedTerminal,
      sleep: noSleep,
    })).resolves.toMatchObject({
      ok: false,
      reason: "malformed",
      attempts: 1,
    });

    const declinedTerminal = {
      charge: vi.fn(async () => ({
        status: "declined",
        reason: "INSUFFICIENT_FUNDS",
      })),
    };
    await expect(runCardCheckout({
      totalCents: 500,
      terminal: declinedTerminal,
      sleep: noSleep,
    })).resolves.toEqual({
      ok: false,
      reason: "declined",
      declineCode: "INSUFFICIENT_FUNDS",
      attempts: 1,
    });

    const exhaustedTerminal = {
      charge: vi.fn(async () => {
        throw new Error("NETWORK_DOWN");
      }),
    };
    const sleep = vi.fn(noSleep);
    await expect(runCardCheckout({
      totalCents: 500,
      terminal: exhaustedTerminal,
      retries: 3,
      backoffMs: 50,
      sleep,
    })).resolves.toMatchObject({
      ok: false,
      reason: "unreachable",
      attempts: 3,
      error: "NETWORK_DOWN",
    });
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([50, 100]);
  });

  it("handles approved responses without authCode and non-Error failures", async () => {
    const noAuthTerminal = {
      charge: vi.fn(async () => ({ status: "approved" })),
    };
    await expect(runCardCheckout({
      totalCents: 500,
      terminal: noAuthTerminal,
      sleep: noSleep,
    })).resolves.toEqual({ ok: true, authCode: null, attempts: 1 });

    const badFailureTerminal = {
      charge: vi.fn(async () => {
        throw "failure";
      }),
    };
    await expect(runCardCheckout({
      totalCents: 500,
      terminal: badFailureTerminal,
      retries: 1,
      sleep: noSleep,
    })).resolves.toMatchObject({
      ok: false,
      reason: "unreachable",
      error: undefined,
      attempts: 1,
    });
  });

  it("validates checkout amount/retries before terminal access", async () => {
    const terminal = { charge: vi.fn() };
    await expect(runCardCheckout({
      totalCents: 0,
      terminal,
      sleep: noSleep,
    })).rejects.toThrow(PaymentError);
    await expect(runCardCheckout({
      totalCents: 500,
      terminal,
      retries: 0,
      sleep: noSleep,
    })).rejects.toThrow(RangeError);
    expect(terminal.charge).not.toHaveBeenCalled();
  });

  it("runs refund retry policy and validates refund inputs", async () => {
    const terminal = {
      refund: vi.fn()
        .mockRejectedValueOnce(new Error("TIMEOUT"))
        .mockResolvedValue({ status: "approved", authCode: "REF1" }),
    };
    const sleep = vi.fn(noSleep);
    await expect(runCardRefund({
      authCode: "AUTH1",
      amountCents: 500,
      terminal,
      backoffMs: 25,
      sleep,
    })).resolves.toEqual({ ok: true, authCode: "REF1", attempts: 2 });
    expect(terminal.refund).toHaveBeenCalledWith("AUTH1", 500);
    expect(sleep).toHaveBeenCalledWith(25);

    const invalidTerminal = { refund: vi.fn() };
    await expect(runCardRefund({
      authCode: "",
      amountCents: 500,
      terminal: invalidTerminal,
      sleep: noSleep,
    })).rejects.toThrow(PaymentError);
    await expect(runCardRefund({
      authCode: "AUTH1",
      amountCents: 0,
      terminal: invalidTerminal,
      sleep: noSleep,
    })).rejects.toThrow(PaymentError);
    expect(invalidTerminal.refund).not.toHaveBeenCalled();
  });

  it("reports refund declines and exhausted failures", async () => {
    const declinedTerminal = {
      refund: vi.fn(async () => ({
        status: "declined",
        reason: "NOT_FOUND",
      })),
    };
    await expect(runCardRefund({
      authCode: "AUTH1",
      amountCents: 500,
      terminal: declinedTerminal,
      sleep: noSleep,
    })).resolves.toEqual({
      ok: false,
      reason: "declined",
      declineCode: "NOT_FOUND",
      attempts: 1,
    });

    const failedTerminal = {
      refund: vi.fn(async () => {
        throw new Error("TIMEOUT");
      }),
    };
    await expect(runCardRefund({
      authCode: "AUTH1",
      amountCents: 500,
      terminal: failedTerminal,
      retries: 2,
      sleep: noSleep,
    })).resolves.toMatchObject({
      ok: false,
      reason: "unreachable",
      attempts: 2,
      error: "TIMEOUT",
    });
  });
});
