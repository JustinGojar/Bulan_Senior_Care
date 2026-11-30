import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { inflateSync } from "node:zlib";
import { JSDOM } from "jsdom";
import * as XLSX from "xlsx";
import { normalizeBulkRecords, readBulkRecords } from "../src/lib/workbook-attachments.ts";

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

test("template columns preserve repeated family groups, milestone enrollment and external filenames", async () => {
  const csv = [
    "Senior ID,Surname,First Name,Complete Address (House No./Street),Benefits,Family Member 1 Name,Relationship,Age,Status,Occupation,Family Member 2 Name,Relationship,Age,Status,Occupation,Date Membership,Position,Profile Picture Filename,Valid ID Filename(s),Birth Certificate Filename",
    "BSC-2026-0042,Test,Senior,12 Example Street,Social Pension + Octogenarian Grant,A,Son,35,Single,Teacher,B,Daughter,32,Married,Farmer,06/10/2019,Member,profile.pdf,front.jpg; back.jpg,birth.pdf",
  ].join("\n");
  const rows = await readBulkRecords(new File([csv], "template.csv"), XLSX);
  const [{ fields, references }] = normalizeBulkRecords(rows, XLSX);
  assert.equal(fields.osca_id_number, "BSC-2026-0042");
  assert.equal(
    fields.family_composition,
    "A | Son | 35 | Single | Teacher\nB | Daughter | 32 | Married | Farmer",
  );
  assert.equal(fields.address, "12 Example Street");
  assert.equal(fields.benefit, "Octogenarian Grant");
  assert.equal(fields.association_membership_date, "2019-06-10");
  assert.equal(fields.association_position, "Member");
  assert.deepEqual(
    references.map(({ field, name }) => [field, name]),
    [
      ["profile_photo", "profile.pdf"],
      ["valid_id", "front.jpg"],
      ["valid_id", "back.jpg"],
      ["birth_certificate", "birth.pdf"],
    ],
  );
});
