import { describe, expect, it } from "vitest";
import { misfiled } from "@/lib/taxonomy/definitions";

describe("which names a computer category rules out", () => {
  it.each([
    ["City Pack", "Aer"],
    ["Aer City Pack", null],
    ["Transit Workpack", null],
    ["Compact Laptop Case", null],
    ["The Bigger Carry On", "Away"],
    ["Laptop Backpack with USB Port", null],
    ["Tech Pouch", null],
  ])("carried goods: %s", (name, brand) => expect(misfiled("laptops", name, brand)).toBe(true));

  it.each([
    ["ASUS ROG Flow Z13 Slingshot Edition", "ASUS"],
    ["HP Spectre Folio 13", "HP"],
    ["Acer Aspire 5 + Backpack", "Acer"],
    ["MacBook Air with Messenger", "Apple"],
    ["Ulefone Armor 24 Flashlight Phone", "Ulefone"],
    ["HP Pavilion Sleeve Bundle Laptop", "HP"],
    ["HP 15.6 Laptop with Mouse and Bag", "HP"],
    ["Dell Inspiron 15 Laptop, Free Laptop Bag", "Dell"],
    ["HP Laptop + Carrying Bag", "HP"],
    ["Blackview Rugged Smartphone LED Flashlight", "Blackview"],
  ])("devices: %s", (name, brand) => expect(misfiled("laptops", name, brand)).toBe(false));
});
