import { describe, expect, it } from "vitest";
import { InsufficientStockError, InventoryError } from "../../src/errors.js";
import { StockLedger } from "../../src/inventory.js";

const COFFEE = "5901234123457";
const MILK = "6291041500213";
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
