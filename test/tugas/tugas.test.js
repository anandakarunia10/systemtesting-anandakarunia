import { afterEach, describe, expect, it, vi } from "vitest";

import { Cart, CartLine } from "../../src/cart.js";
import {
  AgeRestrictedError,
  CouponError,
  InsufficientStockError,
  InvalidBarcodeError,
  InvalidQuantityError,
  InventoryError,
  KioskError,
  PaymentError,
  UnknownProductError,
} from "../../src/errors.js";
import { StockLedger } from "../../src/inventory.js";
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
import {
  CATALOG,
  Product,
  ean13CheckDigit,
  getProduct,
  isValidBarcode,
  parseBarcode,
} from "../../src/products.js";
import {
  formatMoney,
  paginate,
  renderReceipt,
  transactionId,
} from "../../src/receipt.js";
import {
  FlakyCardTerminal,
  defaultSleep,
  makeIdempotencyKey,
  runCardCheckout,
  runCardRefund,
} from "../../src/terminal.js";

const COFFEE = "5901234123457";
const SANDWICH = "4006381333931";
const MILK = "6291041500213";
const CIDER = "8806094431100";
const CHIPS = "0123456789050";
const SHOT = "1234567890128";
const NOTEBOOK = "9789251234563";
const TODAY = "2026-08-15";
const noSleep = async () => {};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("error hierarchy", () => {
  it("all domain errors inherit from KioskError", () => {
    const errors = [
      new UnknownProductError("sku"),
      new InvalidBarcodeError("barcode"),
      new InvalidQuantityError("qty"),
      new AgeRestrictedError("age"),
      new CouponError("coupon"),
      new PaymentError("payment"),
      new InsufficientStockError("stock"),
      new InventoryError("inventory"),
    ];
    for (const error of errors) {
      expect(error).toBeInstanceOf(KioskError);
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toBeTruthy();
    }
  });
});

describe("Cart and CartLine", () => {
  it("creates immutable lines and computes exact line totals", () => {
    const product = getProduct(COFFEE);
    const line = new CartLine(product, 3);
    expect(line.product).toBe(product);
    expect(line.qty).toBe(3);
    expect(line.lineTotalCents).toBe(1050);
    expect(Object.isFrozen(line)).toBe(true);
  });

  it("tracks add, merge, remove, clear, item count, and subtotal", () => {
    const cart = new Cart();
    expect(cart.isEmpty).toBe(true);
    expect(cart.lines).toEqual([]);

    const first = cart.add(COFFEE, 2);
    const merged = cart.add(COFFEE);
    expect(first).toBeInstanceOf(CartLine);
    expect(merged.qty).toBe(3);
    expect(cart.lines).toHaveLength(1);
    expect(cart.itemCount).toBe(3);
    expect(cart.subtotalCents).toBe(1050);
    expect(cart.isEmpty).toBe(false);

    cart.remove(COFFEE);
    expect(cart.isEmpty).toBe(true);
    cart.add(CHIPS, 2);
    cart.clear();
    expect(cart.lines).toEqual([]);
    expect(cart.itemCount).toBe(0);
    expect(cart.subtotalCents).toBe(0);
  });

  it.each([0, -1, 1.5, "2", true, null, NaN, Infinity])(
    "rejects invalid quantity %s",
    (qty) => {
      expect(() => new Cart().add(COFFEE, qty)).toThrow(InvalidQuantityError);
    },
  );

  it("rejects unknown SKU and enforces age verification", () => {
    const cart = new Cart();
    expect(() => cart.add("0000000000000")).toThrow(UnknownProductError);
    expect(() => cart.add(CIDER)).toThrow(AgeRestrictedError);
    expect(() => cart.verifyAge("0000000000000")).toThrow(UnknownProductError);
    cart.verifyAge(CIDER);
    expect(cart.add(CIDER).qty).toBe(1);
  });

  it("enforces the per-transaction limit", () => {
    const cart = new Cart();
    cart.add(SHOT, 4);
    expect(() => cart.add(SHOT)).toThrow(InvalidQuantityError);
    expect(cart.itemCount).toBe(4);
  });
});

describe("StockLedger", () => {
  it("constructs from initial stock and handles unknown SKU as zero", () => {
    const ledger = new StockLedger({ [COFFEE]: 5, [MILK]: 2 });
    expect(ledger.stockOf(COFFEE)).toBe(5);
    expect(ledger.stockOf(MILK)).toBe(2);
    expect(ledger.stockOf("missing")).toBe(0);
  });

  it("sets stock, reserves less than available, and releases units", () => {
    const ledger = new StockLedger();
    ledger.setStock(COFFEE, 10);
    expect(ledger.reserve(COFFEE, 4)).toBe(6);
    expect(ledger.stockOf(COFFEE)).toBe(6);
    ledger.release(COFFEE, 2);
    expect(ledger.stockOf(COFFEE)).toBe(8);
  });

  it("allows exact-stock reservation and rejects insufficient stock", () => {
    const ledger = new StockLedger({ [COFFEE]: 3 });
    expect(ledger.reserve(COFFEE, 3)).toBe(0);
    expect(ledger.stockOf(COFFEE)).toBe(0);
    ledger.setStock(COFFEE, 3);
    expect(() => ledger.reserve(COFFEE, 4)).toThrow(InsufficientStockError);
    expect(ledger.stockOf(COFFEE)).toBe(3);
  });

  it("restocks cumulatively", () => {
    const ledger = new StockLedger({ [COFFEE]: 2 });
    ledger.restock(COFFEE, 3);
    ledger.restock(COFFEE, 4);
    expect(ledger.stockOf(COFFEE)).toBe(9);
  });

  it.each([-1, 1.5, "2", true, null, NaN, Infinity])(
    "rejects invalid stock/release/restock quantity %s",
    (qty) => {
      const ledger = new StockLedger();
      expect(() => ledger.setStock(COFFEE, qty)).toThrow(InventoryError);
      expect(() => ledger.reserve(COFFEE, qty)).toThrow(InventoryError);
      expect(() => ledger.release(COFFEE, qty)).toThrow(InventoryError);
      expect(() => ledger.restock(COFFEE, qty)).toThrow(InventoryError);
    },
  );

  it("allows zero stock through setStock but rejects it for operations", () => {
    const ledger = new StockLedger();
    ledger.setStock(COFFEE, 0);
    expect(ledger.stockOf(COFFEE)).toBe(0);
    expect(() => ledger.reserve(COFFEE, 0)).toThrow(InventoryError);
    expect(() => ledger.release(COFFEE, 0)).toThrow(InventoryError);
    expect(() => ledger.restock(COFFEE, 0)).toThrow(InventoryError);
  });

  it("uses a strict less-than threshold for low stock", () => {
    const ledger = new StockLedger({ [COFFEE]: 5 });
    expect(ledger.isLow(COFFEE, 6)).toBe(true);
    expect(ledger.isLow(COFFEE, 5)).toBe(false);
    expect(ledger.isLow(COFFEE, 4)).toBe(false);
  });
});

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

describe("products and barcode", () => {
  it("creates frozen product records and catalog entries", () => {
    const product = new Product({
      sku: "test",
      name: "Test",
      priceCents: 100,
      taxExempt: true,
      ageRestricted: true,
      maxPerTxn: 2,
    });
    expect(product).toMatchObject({
      sku: "test",
      name: "Test",
      priceCents: 100,
      category: "general",
      taxExempt: true,
      ageRestricted: true,
      maxPerTxn: 2,
    });
    expect(Object.isFrozen(product)).toBe(true);
    expect(CATALOG.size).toBeGreaterThan(0);
  });

  it("calculates and validates EAN-13 check digits", () => {
    expect(ean13CheckDigit("590123412345")).toBe(7);
    expect(ean13CheckDigit("000000000000")).toBe(0);
    expect(isValidBarcode("5901234123457")).toBe(true);
    expect(isValidBarcode("5901234123450")).toBe(false);
    expect(isValidBarcode("590123412345")).toBe(false);
    expect(isValidBarcode(5901234123457)).toBe(false);
    expect(() => ean13CheckDigit("59012341234x")).toThrow(InvalidBarcodeError);
  });

  it("parses valid barcodes and gets catalog products", () => {
    expect(parseBarcode("5901234123457")).toBe("5901234123457");
    expect(() => parseBarcode("5901234123450")).toThrow(InvalidBarcodeError);
    expect(getProduct(COFFEE)).toMatchObject({
      sku: COFFEE,
      name: "House Coffee 12oz",
      priceCents: 350,
    });
    expect(() => getProduct("missing")).toThrow(UnknownProductError);
  });

  it("keeps every catalog barcode valid", () => {
    for (const sku of CATALOG.keys()) {
      expect(isValidBarcode(sku), `${sku} must have a valid checksum`).toBe(true);
    }
  });
});

describe("receipt", () => {
  it("formats integer cents with grouping and signs", () => {
    expect(formatMoney(0)).toBe("$0.00");
    expect(formatMoney(123456)).toBe("$1,234.56");
    expect(formatMoney(-101)).toBe("-$1.01");
    expect(() => formatMoney(1.5)).toThrow(TypeError);
  });

  it("builds deterministic transaction IDs", () => {
    const date = new Date(2026, 0, 2, 3, 4, 5);
    expect(transactionId(date)).toBe("TXN-20260102-030405");
  });

  it("paginates exact, partial, and empty input", () => {
    expect(paginate([], 3)).toEqual([[]]);
    expect(paginate([1, 2, 3, 4, 5], 2))
      .toEqual([[1, 2], [3, 4], [5]]);
    expect(paginate(["a"], 5)).toEqual([["a"]]);
    expect(() => paginate(["a"], 0)).toThrow(RangeError);
    expect(() => paginate(["a"], 1.5)).toThrow(RangeError);
  });

  it("renders exact receipt structure and optional lines", () => {
    const base = {
      store: "TEST SHOP",
      txn: "TXN-20260102-030405",
      when: new Date(2026, 0, 2, 3, 4, 5),
      items: [{ name: "Coffee", qty: 2, lineTotalCents: 700 }],
      subtotalCents: 700,
      discountCents: 70,
      taxCents: 52,
      totalCents: 682,
      tenderedCents: 1000,
      changeCents: 318,
      earnedPoints: 68,
    };
    const lines = renderReceipt(base);
    expect(lines).toHaveLength(14);
    expect(lines[0]).toHaveLength(40);
    expect(lines[1]).toBe(base.txn);
    expect(lines[2]).toBe("2026-01-02 03:04");
    expect(lines).toContain("DISCOUNT".padEnd(28) + "-$0.70".padStart(12));
    expect(lines).toContain("+68 loyalty points");
    expect(lines.at(-1)).toBe("=".repeat(15) + "Thank you!" + "=".repeat(15));

    const withoutOptional = renderReceipt({
      ...base,
      discountCents: 0,
      earnedPoints: 0,
    });
    expect(withoutOptional.some((line) => line.startsWith("DISCOUNT")))
      .toBe(false);
    expect(withoutOptional.some((line) => line.includes("loyalty points")))
      .toBe(false);
  });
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
