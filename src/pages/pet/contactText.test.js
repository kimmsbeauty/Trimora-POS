import { cleanContactText } from "./contactText";

describe("cleanContactText", function () {
  it("leaves a clean number alone", function () {
    expect(cleanContactText("+254722526897")).toBe("+254722526897");
    expect(cleanContactText("0712 345 678")).toBe("0712 345 678");
  });
  it("turns invisible characters from WhatsApp / contact cards into plain spaces or nothing visible", function () {
    expect(cleanContactText("\u202D+254722526897\u202C")).toBe("+254722526897");
    expect(cleanContactText("+254\u00A0722\u00A0526\u00A0897")).toBe("+254 722 526 897");
    expect(cleanContactText("\u200E+254722526897\u200F")).toBe("+254722526897");
    expect(cleanContactText("+254722\u200B526897")).toBe("+254722 526897");
    expect(cleanContactText("\uFEFF0722526897\t\n")).toBe("0722526897");
  });
  it("collapses runs of whitespace, trims, and handles empty input", function () {
    expect(cleanContactText("  Mwikali   Vet ")).toBe("Mwikali Vet");
    expect(cleanContactText("   ")).toBe("");
    expect(cleanContactText(null)).toBe("");
    expect(cleanContactText(undefined)).toBe("");
  });
  it("keeps ordinary text, including words and letters, untouched", function () {
    expect(cleanContactText("Call Mary 0712 345678 (ext. 2)")).toBe("Call Mary 0712 345678 (ext. 2)");
  });
});
