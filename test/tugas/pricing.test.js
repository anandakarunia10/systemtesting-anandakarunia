import { describe, expect, it } from "vitest";
import { Cart } from "../../src/cart.js";
import { CouponError } from "../../src/errors.js";
import {
  COUPONS,
  applyCoupon,
  bogoDiscount,
  calculateTotals,
  computeTax,
  pointsEarned,
  redeem,
  roundDiv,
} from "../../src/pricing.js";

const COFFEE = "5901234123457";
const MILK = "6291041500213";
const CHIPS = "0123456789050";
const TODAY = "2026-08-15";
describe("pricing", () => {
  it("rounds halves away from zero and validates inputs", () => {
    expect(roundDiv(5, 2)).toBe(3);
    expect(roundDiv(-5, 2)).toBe(-3);
    expect(roundDiv(5, -2)).toBe(-3);
    expect(roundDiv(0, 7)).toBe(0);
    expect(() => roundDiv(1.5, 2)).toThrow(TypeError);
    expect(() => roundDiv(1, 0)).toThrow(TypeError);
  });

  it("applies percent/fixed coupons and enforces expiry/minimum", () => {
    const cart = new Cart();
    cart.add(COFFEE, 2);
    expect(applyCoupon(cart, "WELCOME10", TODAY)).toBe(70);
    expect(applyCoupon(cart, "HALFOFF", TODAY)).toBe(350);
    expect(applyCoupon(cart, "SUMMER", "2026-08-31")).toBe(300);
    expect(() => applyCoupon(cart, "SUMMER", "2026-09-01"))
      .toThrow(CouponError);
    expect(() => applyCoupon(cart, "UNKNOWN", TODAY)).toThrow(CouponError);

    const small = new Cart();
    small.add(CHIPS);
    expect(() => applyCoupon(small, "SAVE5", TODAY)).toThrow(CouponError);
  });

  it("caps coupon discount at subtotal and rejects unsupported kinds", () => {
    const cart = new Cart();
    cart.add(CHIPS);
    const original = COUPONS.get("HALFOFF");
    COUPONS.set("TEST", {
      code: "TEST",
      kind: "unsupported",
      value: 10,
      minSubtotalCents: 0,
      validUntil: null,
    });
    try {
      expect(applyCoupon(cart, "HALFOFF", TODAY)).toBeLessThanOrEqual(
        cart.subtotalCents,
      );
      expect(() => applyCoupon(cart, "TEST", TODAY)).toThrow(CouponError);
    } finally {
      COUPONS.delete("TEST");
      COUPONS.set("HALFOFF", original);
    }
  });

  it("computes BOGO discounts with custom buy/get groups", () => {
    expect(bogoDiscount(199, 9)).toBe(597);
    expect(bogoDiscount(100, 8, 3, 2)).toBe(200);
    expect(bogoDiscount(100, 0)).toBe(0);
    expect(() => bogoDiscount(100, -1)).toThrow(RangeError);
    expect(() => bogoDiscount(100, 5, 0, 1)).toThrow(RangeError);
    expect(() => bogoDiscount(100, 5, 2, -1)).toThrow(RangeError);
  });

  it("computes tax only for taxable lines", () => {
    const cart = new Cart();
    cart.add(COFFEE, 2);
    cart.add(MILK);
    expect(computeTax(cart)).toBe(58);
    expect(computeTax(cart, 500)).toBe(35);
  });

  it("earns and redeems loyalty points with validation", () => {
    expect(pointsEarned(349)).toBe(34);
    expect(pointsEarned(350)).toBe(35);
    expect(redeem(299)).toBe(299);
    expect(redeem(100)).toBe(100);
    expect(() => pointsEarned(-1)).toThrow(RangeError);
    expect(() => pointsEarned(1.5)).toThrow(RangeError);
    expect(() => redeem(-1)).toThrow(RangeError);
    expect(() => redeem(1.5)).toThrow(RangeError);
  });

  it("calculates stacked discounts, tax proration, and loyalty", () => {
    const cart = new Cart();
    cart.add(COFFEE, 2);
    cart.add(MILK);
    const totals = calculateTotals(cart, {
      coupons: ["WELCOME10", "HALFOFF"],
      today: TODAY,
      loyaltyPoints: 100,
    });
    expect(totals).toEqual({
      subtotal: 1125,
      discount: 776,
      taxable: 217,
      tax: 18,
      total: 367,
    });
  });

  it("caps stacked discounts and preserves tax-exempt totals", () => {
    const cart = new Cart();
    cart.add(MILK, 2);
    const totals = calculateTotals(cart, {
      coupons: ["HALFOFF", "WELCOME10"],
      today: TODAY,
      loyaltyPoints: 1000,
    });
    expect(totals.discount).toBe(cart.subtotalCents);
    expect(totals.taxable).toBe(0);
    expect(totals.tax).toBe(0);
    expect(totals.total).toBe(0);
  });
});
