import { describe, expect, it } from "vitest";
import { Cart, CartLine } from "../../src/cart.js";
import {
  AgeRestrictedError,
  InvalidQuantityError,
  UnknownProductError,
} from "../../src/errors.js";
import { getProduct } from "../../src/products.js";

const COFFEE = "5901234123457";
const CIDER = "8806094431100";
const CHIPS = "0123456789050";
const SHOT = "1234567890128";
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
