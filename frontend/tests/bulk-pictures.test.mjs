import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { inflateSync } from "node:zlib";
import { JSDOM } from "jsdom";
import * as XLSX from "xlsx";
import { readBulkRecords } from "../src/lib/workbook-attachments.ts";

test("Excel floating and in-cell pictures stay with their worksheet row and document type", async () => {
  const dom = new JSDOM();
  const bytes = await readFile(new URL("./fixtures/bulk-pictures.xlsx", import.meta.url));
  globalThis.DOMParser = dom.window.DOMParser;
  try {
    const records = await readBulkRecords(new File([bytes], "seniors.xlsx"), XLSX);
    assert.deepEqual(
      records.map(({ record, sheetRow }) => [record.first_name, sheetRow]),
      [
        ["Floating", 3],
        ["In-cell", 5],
      ],
    );
    for (const { attachments, sheetRow } of records) {
      for (const [column, key] of ["profile_photo", "valid_id", "birth_certificate"].entries()) {
        // Each one-pixel fixture encodes its original zero-based row and column as RGB.
        const png = Buffer.from(await attachments[key].arrayBuffer());
        assert.deepEqual(
          [...inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)))],
          [0, sheetRow - 1, column + 2, 0],
        );
      }
    }
  } finally {
    delete globalThis.DOMParser;
    dom.window.close();
  }
});
