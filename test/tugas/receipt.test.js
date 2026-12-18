import { describe, expect, it } from "vitest";
import {
  formatMoney,
  paginate,
  renderReceipt,
  transactionId,
} from "../../src/receipt.js";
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
