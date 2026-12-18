import { describe, expect, it } from "vitest";
import {
  InvalidBarcodeError,
  UnknownProductError,
} from "../../src/errors.js";
import {
  CATALOG,
  Product,
  ean13CheckDigit,
  getProduct,
  isValidBarcode,
  parseBarcode,
} from "../../src/products.js";

const COFFEE = "5901234123457";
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
