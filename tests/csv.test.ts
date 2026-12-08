import { describe, expect, it } from "vitest";
import { toCsv } from "../src/admin/csv";

describe("toCsv", () => {
  it("quotes commas, quotes and line breaks", () => {
    expect(toCsv([["a,b", 'say "hi"', "line\nbreak", null, 3]])).toBe(
      '"a,b","say ""hi""","line\nbreak",,3\r\n',
    );
  });

  it("stops spreadsheet formulas from running", () => {
    expect(toCsv([["=HYPERLINK(1)", "+1", "-2", "@x", "ok"]])).toBe(
      "'=HYPERLINK(1),'+1,'-2,'@x,ok\r\n",
    );
  });
});
