import { describe, expect, it } from "vitest";
import { PaymentError } from "../../src/errors.js";
import {
  CARD_DECLINE_THRESHOLD_CENTS,
  DENOMS,
  changeBreakdown,
  payCard,
  payCash,
  payment,
  splitPay,
  toCents,
} from "../../src/payment.js";
describe("payment", () => {
  it("exports denominations and the card decline threshold", () => {
    expect(DENOMS).toContainEqual(["$20", 2000]);
    expect(DENOMS.at(-1)).toEqual(["penny", 1]);
    expect(CARD_DECLINE_THRESHOLD_CENTS).toBe(1_000_000);
  });

  it("creates immutable payment objects", () => {
    const p = payment("cash", 1250);
    expect(p).toEqual({ kind: "cash", amountCents: 1250 });
    expect(Object.isFrozen(p)).toBe(true);
    expect(() => payment("cash", 1.5)).toThrow(PaymentError);
  });

  it.each([
    [1, 100],
    [1.1, 110],
    ["0.29", 29],
    [" 12.34 ", 1234],
    [0.1 + 0.2, 30],
  ])("converts %s to cents", (amount, expected) => {
    expect(toCents(amount)).toBe(expected);
  });

  it.each([null, undefined, "", " ", "abc", Infinity, 1.999, "0.005"])(
    "rejects invalid amount %s",
    (amount) => {
      expect(() => toCents(amount)).toThrow(PaymentError);
    },
  );

  it("accepts card charge at the limit and rejects over-limit/zero", () => {
    expect(payCard(CARD_DECLINE_THRESHOLD_CENTS).amountCents)
      .toBe(CARD_DECLINE_THRESHOLD_CENTS);
    expect(() => payCard(CARD_DECLINE_THRESHOLD_CENTS + 1))
      .toThrow(PaymentError);
    expect(() => payCard(0)).toThrow(PaymentError);
    expect(() => payCard(-1)).toThrow(PaymentError);
  });

  it("computes cash change and validates tender and total", () => {
    expect(payCash(1064, 1064)).toBe(0);
    expect(payCash(1064, 2000)).toBe(936);
    expect(() => payCash(100, 0)).toThrow(PaymentError);
    expect(() => payCash(100, -1)).toThrow(PaymentError);
    expect(() => payCash(-1, 100)).toThrow(PaymentError);
    expect(() => payCash(100, 99)).toThrow(/short by 1/);
  });

  it("returns a greedy change breakdown", () => {
    expect(changeBreakdown(936)).toEqual({
      "$5": 1,
      "$1": 4,
      quarter: 1,
      dime: 1,
      penny: 1,
    });
    expect(changeBreakdown(0)).toEqual({});
    expect(() => changeBreakdown(-1)).toThrow(PaymentError);
    expect(() => changeBreakdown(1.5)).toThrow(PaymentError);
  });

  it("adds split payments and clamps overpayment to zero", () => {
    expect(splitPay(5000, [
      { kind: "cash", amountCents: 2000 },
      { kind: "card", amountCents: 2000 },
    ])).toBe(1000);
    expect(splitPay(5000, [
      { kind: "card", amountCents: 6000 },
    ])).toBe(0);
    expect(splitPay(5000, [])).toBe(5000);
    expect(() => splitPay(5000, [
      { kind: "cash", amountCents: 0 },
    ])).toThrow(PaymentError);
  });
});
