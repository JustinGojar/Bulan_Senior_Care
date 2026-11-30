import type { WorkBook } from "xlsx";

export const attachmentLabels = {
  profile_photo: "Profile photo",
  valid_id: "Valid ID",
  birth_certificate: "Birth certificate",
};

export type BulkAttachments = Partial<Record<keyof typeof attachmentLabels, File>>;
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
        record: Object.fromEntries(headers.map((header, col) => [header, row[col] ?? ""])),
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
