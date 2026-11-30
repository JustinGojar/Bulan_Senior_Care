import { benefitForAge } from "./osca-data.ts";
import type { WorkBook } from "xlsx";

export const attachmentLabels = {
  profile_photo: "Profile photo",
  valid_id: "Valid ID",
  birth_certificate: "Birth certificate",
};

export type BulkAttachments = Partial<Record<keyof typeof attachmentLabels, File>>;
export const filenameColumns = {
  profile_photo: "profile_picture_filename",
  valid_id: "valid_id_filename_s",
  birth_certificate: "birth_certificate_filename",
} as const;

export type ReferencedFile = { field: keyof BulkAttachments; name: string; file?: File };

function templateRecord(headers: string[], row: unknown[]) {
  const record = Object.fromEntries(headers.map((header, col) => [header, row[col] ?? ""]));
  const families: string[] = [];
  headers.forEach((header, col) => {
    if (!/^family_member_\d+_name$/.test(header)) return;
    const expected = ["relationship", "age", "status", "occupation"];
    if (!expected.every((field, index) => headers[col + index + 1] === field)) {
      throw new Error(
        "Each family member name must be followed by Relationship, Age, Status and Occupation.",
      );
    }
    const cells = Array.from({ length: 5 }, (_, index) => String(row[col + index] ?? "").trim());
    if (cells.some(Boolean)) families.push(cells.join(" | "));
  });
  if (families.length) record["family_composition"] = families.join("\n");
  const references: ReferencedFile[] = [];
  for (const field of Object.keys(filenameColumns) as Array<keyof BulkAttachments>) {
    const value = String(record[filenameColumns[field]] ?? "").trim();
    const names = field === "valid_id" ? value.split(";") : [value];
    for (const name of names.map((item) => item.trim()).filter(Boolean)) {
      references.push({ field, name });
    }
  }
  return { record, references };
}

type PackageFiles = Record<string, { content: Uint8Array }>;

const columns: Record<string, keyof BulkAttachments> = {
  image: "profile_photo",
  photo: "profile_photo",
  picture: "profile_photo",
  profile_picture: "profile_photo",
  profile_photo: "profile_photo",
  profile_image: "profile_photo",
  id_picture: "valid_id",
  id_photo: "valid_id",
  id_image: "valid_id",
  valid_id: "valid_id",
  valid_id_picture: "valid_id",
  valid_id_photo: "valid_id",
  birth_certificate: "birth_certificate",
  birth_certificate_image: "birth_certificate",
  birth_certificate_photo: "birth_certificate",
  birth_certificate_picture: "birth_certificate",
};

function elements(root: Document | Element, name: string) {
  return Array.from(root.getElementsByTagNameNS("*", name));
}

function relationId(element?: Element, name = "id") {
  return Array.from(element?.attributes ?? []).find(
    (attribute) =>
      attribute.localName === name && attribute.namespaceURI?.endsWith("/relationships"),
  )?.value;
}

function workbookAttachments(
  workbook: WorkBook,
  headerAt: (column: number) => string,
  decodeCell: (address: string) => { r: number; c: number },
) {
  const result = new Map<number, BulkAttachments>();
  const packageFiles = (workbook as WorkBook & { files?: PackageFiles }).files;
  const files = new Map(
    Object.entries(packageFiles ?? {}).map(([path, file]) => [path.toLowerCase(), file]),
  );
  if (!files.has("xl/workbook.xml")) return result;

  function xml(path: string) {
    const bytes = files.get(path.toLowerCase())?.content;
    if (!bytes) throw new Error("An embedded Excel attachment could not be read.");
    const document = new DOMParser().parseFromString(
      new TextDecoder().decode(bytes),
      "application/xml",
    );
    if (elements(document, "parsererror").length)
      throw new Error("The workbook contains unreadable attachment data.");
    return document;
  }

  function relationships(path: string) {
    const relPath = path.replace(/([^/]+)$/, "_rels/$1.rels");
    const targets = new Map<string, string>();
    if (files.has(relPath.toLowerCase())) {
      for (const rel of elements(xml(relPath), "Relationship")) {
        const target = rel.getAttribute("Target");
        if (!target || rel.getAttribute("TargetMode") === "External") continue;
        targets.set(
          rel.getAttribute("Id")!,
          new URL(target, "https://workbook/" + path).pathname.slice(1),
        );
      }
    }
    return targets;
  }

  function attach(row: number, col: number, path?: string) {
    const field = columns[headerAt(col)];
    if (!field || !(field in attachmentLabels)) {
      throw new Error(
        `Place the picture on row ${row + 1} under Image, ID Picture, or Birth Certificate.`,
      );
    }
    const bytes = path && files.get(path.toLowerCase())?.content;
    if (!bytes)
      throw new Error(`Embed the ${attachmentLabels[field]} on row ${row + 1} in the workbook.`);
    const attachments = result.get(row) ?? {};
    if (attachments[field])
      throw new Error(`Row ${row + 1} has two pictures under ${attachmentLabels[field]}.`);
    attachments[field] = new File([new Uint8Array(bytes)], path!.split("/").pop()!);
    result.set(row, attachments);
  }

  const book = "xl/workbook.xml";
  const sheetId = relationId(elements(xml(book), "sheet")[0]);
  const sheetPath = relationships(book).get(sheetId ?? "");
  if (!sheetPath) throw new Error("Unable to locate the first worksheet.");
  const sheet = xml(sheetPath);
  const sheetRels = relationships(sheetPath);
  for (const drawing of elements(sheet, "drawing")) {
    const path = sheetRels.get(relationId(drawing) ?? "");
    if (!path) throw new Error("Unable to read the worksheet drawings.");
    const rels = relationships(path);
    for (const picture of elements(xml(path), "pic")) {
      const from = elements(picture.parentElement!, "from")[0];
      if (!from) throw new Error("Place each picture in its senior's row before uploading.");
      const row = Number(elements(from, "row")[0]?.textContent);
      const col = Number(elements(from, "col")[0]?.textContent);
      attach(row, col, rels.get(relationId(elements(picture, "blip")[0], "embed") ?? ""));
    }
  }

  // Excel's Place in Cell stores a metadata index in the cell and the image in richData.
  const richCells = elements(sheet, "c").filter((cell) => cell.hasAttribute("vm"));
  if (richCells.length) {
    const metadata = xml("xl/metadata.xml");
    const future = elements(metadata, "futureMetadata").find(
      (node) => node.getAttribute("name") === "XLRICHVALUE",
    );
    const values = elements(metadata, "valueMetadata")[0];
    const richPath = "xl/richData/richValueRel.xml";
    if (future && values && files.has(richPath.toLowerCase())) {
      const richValues = elements(xml("xl/richData/rdrichvalue.xml"), "rv");
      const structures = elements(xml("xl/richData/rdrichvaluestructure.xml"), "s");
      const links = elements(xml(richPath), "rel");
      const targets = relationships(richPath);
      for (const cell of richCells) {
        const { r, c } = decodeCell(cell.getAttribute("r")!);
        const block = values.children[Number(cell.getAttribute("vm")) - 1];
        const index = block?.firstElementChild?.getAttribute("v");
        const richIndex =
          index != null &&
          future.children[Number(index)]?.getElementsByTagNameNS("*", "rvb")[0]?.getAttribute("i");
        const value = typeof richIndex === "string" ? richValues[Number(richIndex)] : undefined;
        const structure = structures[Number(value?.getAttribute("s"))];
        const key =
          structure &&
          elements(structure, "k").findIndex(
            (k) => k.getAttribute("n") === "_rvRel:LocalImageIdentifier",
          );
        const link = key != null && value ? elements(value, "v")[key]?.textContent : null;
        if (link == null && !Object.hasOwn(columns, headerAt(c))) continue;
        attach(r, c, link != null ? targets.get(relationId(links[Number(link)]) ?? "") : undefined);
      }
    } else if (richCells.some((cell) => columns[headerAt(decodeCell(cell.getAttribute("r")!).c)])) {
      throw new Error(
        "Unable to read an in-cell picture. Use Excel's Place over Cells and upload again.",
      );
    }
  }
  return result;
}

function normalizeBulkHeader(header: unknown) {
  return String(header ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "");
}

export async function readBulkRecords(file: File, XLSX: typeof import("xlsx")) {
  const workbook = XLSX.read(await file.arrayBuffer(), {
    type: "array",
    cellDates: true,
    sheets: 0,
    bookFiles: true,
    sheetRows: 502,
    cellFormula: false,
    cellHTML: false,
  });
  const sheet = workbook.Sheets[workbook.SheetNames[0]!];
  if (!sheet?.["!ref"]) return [];
  const range = XLSX.utils.decode_range(sheet["!ref"]);
  const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
    header: 1,
    defval: "",
    blankrows: true,
  });
  const headers = (rows[0] ?? []).map(normalizeBulkHeader);
  if (/\.xls$/i.test(file.name) && headers.some((header) => Object.hasOwn(columns, header))) {
    throw new Error("Save the workbook as .xlsx to import its attachment columns.");
  }
  const pictures = workbookAttachments(
    workbook,
    (col) => headers[col - range.s.c] ?? "",
    XLSX.utils.decode_cell,
  );
  const records = rows.slice(1).flatMap((row, index) => {
    const sheetRow = range.s.r + index + 1;
    if (!row.some((value) => String(value ?? "").trim())) return [];
    const attachments = pictures.get(sheetRow) ?? {};
    headers.forEach((header, col) => {
      const field = columns[header];
      if (
        field &&
        Object.hasOwn(columns, header) &&
        !attachments[field] &&
        String(row[col] ?? "").trim()
      ) {
        throw new Error(
          `Embed the ${attachmentLabels[field]} picture on row ${sheetRow + 1} in an .xlsx workbook.`,
        );
      }
    });
    pictures.delete(sheetRow);
    return [
      {
        ...templateRecord(headers, row),
        attachments,
        sheetRow: sheetRow + 1,
      },
    ];
  });
  if (pictures.size)
    throw new Error(
      `A picture on row ${pictures.keys().next().value! + 1} has no matching senior record.`,
    );
  return records;
}

type XlsxModule = typeof import("xlsx");
function normalizeBulkDate(value: unknown, XLSX: XlsxModule) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
  }
  if (typeof value === "number") {
    const date = XLSX.SSF.parse_date_code(value);
    if (date)
      return `${date.y}-${String(date.m).padStart(2, "0")}-${String(date.d).padStart(2, "0")}`;
  }
  const text = String(value ?? "").trim();
  if (!text) return "";
  const monthFirst = text.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (monthFirst)
    return `${monthFirst[3]}-${monthFirst[1]!.padStart(2, "0")}-${monthFirst[2]!.padStart(2, "0")}`;
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime())
    ? text
    : `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, "0")}-${String(parsed.getDate()).padStart(2, "0")}`;
}

function splitBulkName(value: unknown) {
  const parts = String(value ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length <= 1) return { firstName: parts[0] ?? "", middleName: "", lastName: "" };
  return {
    firstName: parts[0]!,
    middleName: parts.length > 2 ? parts.slice(1, -1).join(" ") : "",
    lastName: parts.at(-1)!,
  };
}

export function normalizeBulkRecords(
  records: Awaited<ReturnType<typeof readBulkRecords>>,
  XLSX: XlsxModule,
) {
  return records.map(({ record, attachments, sheetRow, references }) => {
    const fullName = splitBulkName(record["name"] ?? record["full_name"]);
    const birthdate = normalizeBulkDate(
      record["birthdate"] ?? record["date_of_birth"] ?? record["dob"],
      XLSX,
    );
    const age = new Date().getFullYear() - Number(birthdate.slice(0, 4));
    const listedBenefits = String(record["benefit"] ?? record["benefits"] ?? "").trim();
    const rawBenefit = listedBenefits.replace(/^Social Pension\s*\+\s*/i, "");
    const benefit = /^(not provided|n\/a|na|none|-)?$/i.test(rawBenefit)
      ? benefitForAge(age)
      : rawBenefit;
    const fields = {
      osca_id_number: String(record["osca_id_number"] ?? record["senior_id"] ?? "").trim(),
      workbook_age: String(record["age_auto"] ?? ""),
      ...Object.fromEntries(
        Object.values(filenameColumns).map((key) => [key, String(record[key] ?? "")]),
      ),
      first_name: String(record["first_name"] ?? record["given_name"] ?? fullName.firstName).trim(),
      middle_name: String(record["middle_name"] ?? fullName.middleName).trim(),
      last_name: String(
        record["last_name"] ?? record["surname"] ?? record["family_name"] ?? fullName.lastName,
      ).trim(),
      birthdate,
      place_of_birth: String(record["place_of_birth"] ?? record["birthplace"] ?? "").trim(),
      sex: String(record["sex"] ?? "").toLowerCase(),
      contact_number: String(
        record["contact_number"] ??
          record["contact_numb"] ??
          record["contact"] ??
          record["phone_number"] ??
          "",
      ).trim(),
      barangay: String(record["barangay"] ?? "").trim(),
      address: String(
        record["address"] ??
          record["complete_address"] ??
          record["complete_address_house_no_street"] ??
          "",
      ).trim(),
      civil_status: String(record["civil_status"] ?? "").trim(),
      educational_attainment: String(record["educational_attainment"] ?? "").trim(),
      other_skills: String(record["other_skills"] ?? "").trim(),
      family_composition: String(record["family_composition"] ?? "").trim(),
      association_name: String(record["association_name"] ?? "").trim(),
      association_address: String(record["association_address"] ?? "").trim(),
      association_membership_date: normalizeBulkDate(
        record["date_of_membership"] ??
          record["association_membership_date"] ??
          record["date_membership"],
        XLSX,
      ),
      association_position: String(
        record["association_position"] ?? record["position"] ?? "",
      ).trim(),
      benefit,
    };
    return { fields, attachments, sheetRow, references };
  });
}
