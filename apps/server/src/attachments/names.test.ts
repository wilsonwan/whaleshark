import { describe, expect, test } from "vite-plus/test";
import { attachmentName, fileNameOf, maxFileNameBytes } from "./names.ts";

describe("the name of an attachment", () => {
  test("each /, NUL and other control character becomes _", () => {
    expect(attachmentName("a/b\nc\u0000d\u007fe\u0085f.txt")).toBe("a_b_c_d_e_f.txt");
    expect(attachmentName("rapport café ✓.pdf")).toBe("rapport café ✓.pdf");
  });

  test("a file name is the name, or . and .. become a name of the server's", () => {
    expect(fileNameOf("notes.txt")).toBe("notes.txt");
    expect(fileNameOf(".")).toBe("attachment");
    expect(fileNameOf("..")).toBe("attachment");
    expect(fileNameOf("...")).toBe("...");
  });

  test("a name over 255 bytes is cut to 255 bytes, keeping its extension", () => {
    expect(maxFileNameBytes).toBe(255);
    const long = `${"é".repeat(200)}.tar.gz`;
    const file = fileNameOf(long);
    expect(Buffer.byteLength(file)).toBeLessThanOrEqual(255);
    expect(Buffer.byteLength(file)).toBeGreaterThan(250);
    expect(file).toBe(`${"é".repeat(126)}.gz`);
    expect(fileNameOf("a".repeat(255))).toBe("a".repeat(255));
    expect(fileNameOf("a".repeat(256))).toBe("a".repeat(255));
  });
});
