import { describe, expect, it } from "vitest";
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
