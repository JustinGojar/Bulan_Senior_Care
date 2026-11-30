import {
  attachmentLabels,
  readBulkRecords,
  normalizeBulkRecords,
  type ReferencedFile,
  type BulkAttachments,
} from "@/lib/workbook-attachments";
import { createFileRoute } from "@tanstack/react-router";
import {
  Archive,
  ArrowRight,
  ArrowUpDown,
  Cake,
  Check,
  ChevronLeft,
  ChevronRight,
  Clipboard,
  Download,
  FileText,
  Eye,
  FilePenLine,
  HandCoins,
  Loader2,
  MapPin,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  Undo2,
  Upload,
  UserRound,
  VenusAndMars,
  X,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { useEffect } from "react";
import { toast } from "sonner";
import { AppShell } from "@/components/AppShell";
import { useConfirmDialog } from "@/components/ConfirmDialog";
import { AuthAlert } from "@/components/AuthLayout";
import {
  EmptyState,
  RowSkeletons,
  SectionHeader,
  StatusPill,
  TableSkeletonRows,
} from "@/components/DesignKit";
import {
  fieldClass,
  panelClass,
  primaryButtonClass,
  secondaryButtonClass,
  tableMessageClass,
  tileClass,
} from "@/components/design-kit";
import { IconActionButton, IconSelect } from "@/components/IconActionButton";
import { PrivateFileLink, PrivateImage, PrivatePdfPreview } from "@/components/PrivateFile";
import { SeniorFormDialog } from "@/components/SeniorFormDialog";
import { DocumentReviewNotice } from "@/components/DocumentReviewNotice";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  BARANGAYS,
  benefitLabel,
  INACTIVE_REASONS,
  NOT_ELIGIBLE_REASON,
  seniorStatusLabel,
  type Senior,
} from "@/lib/osca-data";
import {
  apiFetch,
  hasPermission,
  bulkCreateSeniors,
  getBarangays,
  getStoredUser,
  loadPrivateFile,
  seniorFileUrl,
  type ArchivedSenior,
  type BenefitTransaction,
  type PaginatedResponse,
} from "@/lib/api";
import { getSeniorEditRequests, reviewSeniorEditRequest, type SeniorEditRequest } from "@/lib/api";
import { loadPdfLogo } from "@/lib/pdf";
import { formatPesoAmount, formatPesoFull } from "@/lib/peso";
import { masterlistExport } from "@/lib/masterlist-pdf";
import {
  EXPORT_FORMATS,
  TABLE_FORMATS,
  exportErrorMessage,
  saveExport,
  type ExportFormat,
} from "@/lib/export-file";
import { ExportMenu } from "@/components/ExportMenu";
import { downloadArchivedSeniorReport } from "@/lib/archived-senior-pdf";
import { mapSenior, useSeniors, type SeniorDraft } from "@/lib/use-seniors";

export const Route = createFileRoute("/seniors")({
  validateSearch: (search: Record<string, unknown>) => ({
    q: typeof search["q"] === "string" ? search["q"] : undefined,
    status: ["active", "pending", "inactive"].includes(String(search["status"]))
      ? (String(search["status"]) as "active" | "pending" | "inactive")
      : undefined,
  }),
  head: () => ({
    meta: [
      { title: "Senior Records — Bulan SeniorCare" },
      {
        name: "description",
        content:
          "Manage all registered senior citizens of Bulan: profiles, OSCA IDs, barangay, benefits, and eligibility status.",
      },
      { property: "og:title", content: "Senior Records — Bulan SeniorCare" },
      {
        property: "og:description",
        content: "Search, filter, and manage every registered senior citizen record in Bulan.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: SeniorRecords,
});

const STATUS_TONE: Record<string, "success" | "gold" | "danger"> = {
  Active: "success",
  Pending: "gold",
  Inactive: "danger",
};

function initials(name: string) {
  return name
    .split(" ")
    .map((p) => p[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
}

function avatarUrl(senior: Senior) {
  if (senior.photoPath) return seniorFileUrl(senior.id, "photo", senior.photoPath);
  return senior.idDocumentPath && /\.(jpe?g|png|webp)$/i.test(senior.idDocumentPath)
    ? seniorFileUrl(senior.id, "id_document", senior.idDocumentPath)
    : null;
}

function isImageDocument(path: string) {
  return /\.(jpe?g|png|webp)$/i.test(path);
}

/** A thumbnail of an uploaded document: the image itself, or the first page of a PDF. */
function DocumentPreview({
  storedPath,
  path,
  alt,
  className,
}: {
  storedPath: string;
  path: string;
  alt: string;
  className: string;
}) {
  if (isImageDocument(storedPath))
    return <PrivateImage path={path} alt={alt} className={className} />;
  if (/\.pdf$/i.test(storedPath))
    return <PrivatePdfPreview path={path} title={alt} className={className} />;
  return null;
}

// The spreadsheet library is large, so it is only downloaded when a bulk upload starts.
type XlsxModule = typeof import("xlsx");

function familyCompositionRows(value: string) {
  return value
    .split(/\r?\n|;(?=\s*[^|;]+\s*\|)/)
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => entry.split("|").map((cell) => cell.trim()));
}

async function imageDataUrl(source: File | string) {
  // A slow or stalled photo request must not hold up the registration form download.
  const response =
    typeof source === "string"
      ? await fetch(source, { signal: AbortSignal.timeout(10_000) })
      : null;
  if (response && !response.ok) throw new Error("Profile photo could not be loaded.");
  const blob = response ? await response.blob() : (source as File);
  const objectUrl = URL.createObjectURL(blob);
  return new Promise<string>((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      const canvas = document.createElement("canvas");
      const size = Math.min(image.naturalWidth || 600, image.naturalHeight || 600);
      canvas.width = size;
      canvas.height = size;
      const context = canvas.getContext("2d");
      if (!context) {
        URL.revokeObjectURL(objectUrl);
        reject(new Error("Unable to prepare profile photo."));
        return;
      }
      const cropSize = Math.min(image.naturalWidth, image.naturalHeight);
      const offsetX = (image.naturalWidth - cropSize) / 2;
      const offsetY = (image.naturalHeight - cropSize) / 2;
      context.drawImage(image, offsetX, offsetY, cropSize, cropSize, 0, 0, size, size);
      URL.revokeObjectURL(objectUrl);
      resolve(canvas.toDataURL("image/jpeg", 0.92));
    };
    image.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error("Unable to read profile photo."));
    };
    image.src = objectUrl;
  });
}

async function loadJsPdf() {
  try {
    return (await import("jspdf")).jsPDF;
  } catch {
    // The PDF library is a separate file that is replaced on every deploy, so a page opened
    // before the latest deploy can no longer load it.
    throw new Error(
      "The PDF tool could not be loaded. The app may have been updated; reload the page and try again.",
    );
  }
}

async function downloadRegistrationForm(draft: SeniorDraft) {
  const jsPDF = await loadJsPdf();
  const document = new jsPDF();
  const pageWidth = document.internal.pageSize.getWidth();
  const left = 18;
  const right = pageWidth - 18;

  document.setDrawColor(35, 45, 55);
  document.setLineWidth(0.4);
  document.rect(left, 12, 40, 50);
  document.setFont("helvetica", "bold");
  document.setFontSize(6.7);
  document.text("AN KAUPOD PO SANI NA", left + 3, 18);
  document.text("DOKUMENTO:", left + 3, 23);
  document.setFont("helvetica", "normal");
  [
    "1x1 PICTURE - 2pcs",
    "Birth Certificate",
    "Baptismal",
    "GSIS ID",
    "SSS ID",
    "Voter's ID",
    "National ID",
    "Brgy. ID",
    "Driver's License",
    "Passport ID",
  ].forEach((item, index) => document.text(`> ${item}`, left + 3, 28 + index * 3.35));

  document.setFont("helvetica", "bold");
  document.setFontSize(10);
  document.text("OFFICE OF THE SENIOR CITIZEN'S AFFAIRS", 112, 19, { align: "center" });
  document.setFontSize(8);
  document.text("Municipality of Bulan, Sorsogon", 112, 25, { align: "center" });
  document.setFontSize(16);
  document.setTextColor(33, 91, 125);
  document.text("REGISTRATION FORM", 112, 39, { align: "center" });
  const oscaId = draft.id;
  if (oscaId) {
    document.setFontSize(9);
    document.setTextColor(0, 0, 0);
    document.text(`OSCA ID: ${oscaId}`, 112, 46, { align: "center" });
  }
  document.setTextColor(0, 0, 0);
  document.setDrawColor(35, 45, 55);
  document.rect(166, 13, 25, 25);
  const storedPhoto =
    draft.photoPath && oscaId ? seniorFileUrl(oscaId, "photo", draft.photoPath) : null;
  if (draft.profilePhoto || storedPhoto) {
    try {
      const photoDataUrl = await imageDataUrl(
        draft.profilePhoto ?? (await loadPrivateFile(storedPhoto!)),
      );
      document.addImage(photoDataUrl, "JPEG", 167, 14, 23, 23);
    } catch {
      document.setFontSize(13);
      document.text("1x1", 178.5, 24, { align: "center" });
      document.setFontSize(6);
      document.text("Picture", 178.5, 31, { align: "center" });
    }
  } else {
    document.setFontSize(13);
    document.text("1x1", 178.5, 24, { align: "center" });
    document.setFontSize(6);
    document.text("Picture", 178.5, 31, { align: "center" });
  }

  let y = 75;
  const line = (label: string, value: string, x: number, endX: number, lineY = y) => {
    document.setFont("helvetica", "bold");
    document.setFontSize(7.5);
    document.text(`${label}:`, x, lineY);
    document.setFont("helvetica", "normal");
    const startX = x + Math.max(25, document.getTextWidth(`${label}:`) + 2);
    document.line(startX, lineY + 1, endX, lineY + 1);
    if (value)
      document.text(
        document.splitTextToSize(value, Math.max(8, endX - startX - 2))[0] ?? value,
        startX + 2,
        lineY - 1,
      );
  };
  document.setFont("helvetica", "bold");
  document.setFontSize(7.5);
  document.text("NAME:", left, y);
  const nameFields = [
    { value: draft.lastName ?? "", start: 43, end: 78, label: "(Surname)" },
    { value: draft.firstName ?? "", start: 83, end: 130, label: "(First Name)" },
    { value: draft.middleName ?? "", start: 135, end: 192, label: "(Middle Name)" },
  ];
  document.setFont("helvetica", "normal");
  document.setFontSize(7);
  nameFields.forEach(({ value, start, end, label }) => {
    const center = (start + end) / 2;
    document.text(value, center, y - 1, { align: "center" });
    document.line(start, y + 1, end, y + 1);
    document.setFontSize(6.5);
    document.text(label, center, y + 5, { align: "center" });
    document.setFontSize(7);
  });
  y += 15;
  line("PLACE OF BIRTH", draft.placeOfBirth ?? "", left, 104);
  line("AGE", String(draft.age || ""), 109, 143);
  line("CIVIL STATUS", draft.civilStatus ?? "", 146, right);
  y += 8;
  line("DATE OF BIRTH", draft.birthdate ?? "", left, 111);
  line("SEX", draft.sex ?? "", 115, right);
  y += 8;
  line("ADDRESS", draft.address, left, right);
  y += 8;
  line("EDUCATIONAL ATTAINMENT", draft.educationalAttainment ?? "", left, right);
  y += 8;
  line("OTHER SKILLS", draft.otherSkills ?? "", left, right);

  y += 10;
  document.setFont("helvetica", "bold");
  document.setFontSize(10);
  document.text("FAMILY COMPOSITION", pageWidth / 2, y, { align: "center" });
  y += 4;
  const tableTop = y;
  const tableHeight = 31;
  document.rect(left, tableTop, right - left, tableHeight);
  [64, 112, 139, 166].forEach((x) => document.line(x, tableTop, x, tableTop + tableHeight));
  [tableTop + 7, tableTop + 13, tableTop + 19, tableTop + 25].forEach((rowY) =>
    document.line(left, rowY, right, rowY),
  );
  document.setFontSize(7);
  document.text("NAME", 42, tableTop + 5, { align: "center" });
  document.text("RELATIONSHIP", 88, tableTop + 5, { align: "center" });
  document.text("AGE", 125, tableTop + 5, { align: "center" });
  document.text("STATUS", 152, tableTop + 5, { align: "center" });
  document.text("OCCUPATION", 178, tableTop + 5, { align: "center" });
  document.setFont("helvetica", "normal");
  familyCompositionRows(draft.familyComposition ?? "")
    .slice(0, 4)
    .forEach((row, rowIndex) => {
      const rowY = tableTop + 11 + rowIndex * 6;
      const columns = [left + 2, 66, 114, 141, 168];
      row.slice(0, 5).forEach((cell, columnIndex) => {
        document.text(
          document.splitTextToSize(cell, columnIndex === 0 ? 45 : columnIndex === 4 ? 25 : 24)[0] ??
            "",
          columns[columnIndex]!,
          rowY,
        );
      });
    });

  y = tableTop + tableHeight + 13;
  document.setFont("helvetica", "bold");
  document.setFontSize(10);
  document.text("MEMBERSHIP TO SENIOR CITIZEN ASSOCIATION", pageWidth / 2, y, { align: "center" });
  y += 9;
  line("NAME OF ASSOCIATION", draft.associationName ?? "", left, right);
  y += 8;
  line("ADDRESS OF ASSOCIATION", draft.associationAddress ?? "", left, right);
  y += 8;
  line("DATE OF MEMBERSHIP", draft.associationMembershipDate ?? "", left, 111);
  line("POSITION", draft.associationPosition ?? "", 115, right);
  y += 17;
  document.setFont("helvetica", "normal");
  document.setFontSize(8);
  document.line(122, y, right, y);
  document.text("Signature of Ass. Pres. / Representative", 157, y + 5, { align: "center" });
  y += 14;
  document.setFont("helvetica", "bold");
  document.text(
    "I certify that the above information are true and correct in the best of my",
    pageWidth / 2,
    y,
    { align: "center" },
  );
  document.text("knowledge and belief.", pageWidth / 2, y + 5, { align: "center" });
  y += 25;
  document.line(125, y, right, y);
  document.setFont("helvetica", "normal");
  document.text("Signature or thumb mark of Senior Citizen", 158, y + 6, { align: "center" });
  const seniorName =
    [draft.firstName, draft.middleName, draft.lastName].filter((part) => part?.trim()).join(" ") ||
    draft.name ||
    "";
  const fileName = seniorName
    .replace(/[\\/:*?"<>|]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return saveExport(`${fileName || "Senior"} - Registration Form`, {
    pdf: () => document.output("blob"),
  });
}

function changedFields(request: SeniorEditRequest) {
  const changes = request.changes;
  const senior = request.senior;
  const currentName = senior
    ? [senior.first_name, senior.middle_name, senior.last_name].filter(Boolean).join(" ")
    : "";
  const nextName = [changes.first_name, changes.middle_name, changes.last_name]
    .filter(Boolean)
    .join(" ");
  const currentAge = senior?.birthdate
    ? new Date().getFullYear() - Number(String(senior.birthdate).slice(0, 4))
    : null;
  const nextAge = changes.birthdate
    ? new Date().getFullYear() - Number(changes.birthdate.slice(0, 4))
    : null;
  const fields: Array<[string, string | number, string | number]> = [];
  if (senior && currentName !== nextName) fields.push(["Name", currentName, nextName]);
  if (senior && currentAge !== nextAge)
    fields.push(["Age", currentAge ?? "None", nextAge ?? "None"]);
  if (senior && (senior.contact_number ?? "") !== (changes.contact_number ?? ""))
    fields.push(["Contact", senior.contact_number || "None", changes.contact_number || "None"]);
  if (senior && senior.barangay?.barangay_name !== changes.barangay)
    fields.push(["Barangay", senior.barangay?.barangay_name || "None", changes.barangay]);
  const enrolledBenefit = senior?.benefit?.benefit_name ?? senior?.benefits?.[0]?.benefit_name;
  if (senior && enrolledBenefit !== changes.benefit)
    fields.push(["Benefit", enrolledBenefit || "None", changes.benefit]);
  if (senior && (senior.address ?? "") !== (changes.address ?? ""))
    fields.push(["Address", senior.address || "None", changes.address || "None"]);
  const otherFields: Array<[string, keyof SeniorEditRequest["changes"]]> = [
    ["Place of birth", "place_of_birth"],
    ["Sex", "sex"],
    ["Civil status", "civil_status"],
    ["Educational attainment", "educational_attainment"],
    ["Other skills", "other_skills"],
    ["Family composition", "family_composition"],
    ["Association", "association_name"],
    ["Association address", "association_address"],
    ["Membership date", "association_membership_date"],
    ["Association position", "association_position"],
  ];
  for (const [label, key] of otherFields) {
    // Requests made before these fields existed leave them out; those keep the current value.
    if (!senior || !(key in changes)) continue;
    const current = String(senior[key] ?? "");
    const next = String(changes[key] ?? "");
    if (current !== next) fields.push([label, current || "None", next || "None"]);
  }
  return fields;
}

/** The age groups used on the Analytics page; `max` is left off for the open-ended group. */
const AGE_RANGES: Array<{ value: string; min: number; max?: number }> = [
  { value: "60–69", min: 60, max: 69 },
  { value: "70–79", min: 70, max: 79 },
  { value: "80–89", min: 80, max: 89 },
  { value: "90–99", min: 90, max: 99 },
  { value: "100+", min: 100 },
];

function SeniorRecords() {
  const [confirm, confirmDialog] = useConfirmDialog();
  const { q, status } = Route.useSearch();
  const currentUser = getStoredUser();
  const isHead = currentUser?.role === "head";
  const isPresident = currentUser?.role === "president";
  const isAdmin = currentUser?.role === "admin";
  const systemPermissions = currentUser?.granted_permissions ?? [];
  const canCreateSeniors =
    !isAdmin &&
    !isHead &&
    (systemPermissions.includes("seniors.create") ||
      (isPresident && hasPermission("register seniors")));
  const canUpdateSeniors =
    !isAdmin && (isPresident || systemPermissions.includes("seniors.update"));
  const canDeleteSeniors = !isAdmin && systemPermissions.includes("seniors.delete");
  const canExportSeniors =
    isAdmin || systemPermissions.includes("seniors.export") || hasPermission("export reports");
  const [filter, setFilter] = useState<string>(() =>
    status ? `${status.charAt(0).toUpperCase()}${status.slice(1)}` : "All",
  );
  const [barangayFilter, setBarangayFilter] = useState("All");
  // Resolve the president's barangay by its database id, not by its position in BARANGAYS.
  const [presidentBarangay, setPresidentBarangay] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (!isPresident || !currentUser?.barangay_id) return;
    getBarangays()
      .then((barangays) => {
        const name = barangays.find(
          (barangay) => barangay.id === currentUser.barangay_id,
        )?.barangay_name;
        setPresidentBarangay(name);
        // Presidents only see their own barangay, so show it in the (locked) filter.
        if (name) setBarangayFilter(name);
      })
      .catch(() => setPresidentBarangay(undefined));
  }, [isPresident, currentUser?.barangay_id]);
  const [benefitFilter, setBenefitFilter] = useState("All");
  const [sortBy, setSortBy] = useState<"name" | "name_desc" | "latest" | "oldest">("latest");
  const [ageRange, setAgeRange] = useState("All");
  const [sexFilter, setSexFilter] = useState<"All" | "male" | "female">("All");
  const selectedAgeRange = AGE_RANGES.find((range) => range.value === ageRange);
  const [benefitOptions, setBenefitOptions] = useState<string[]>([]);
  const [query, setQuery] = useState(q ?? "");
  const [page, setPage] = useState(1);
  const [exporting, setExporting] = useState(false);
  const {
    seniors,
    totalCount,
    activeCount,
    pendingCount,
    inactiveCount,
    lastPage,
    loading,
    error,
    loadAllSeniors,
    createSenior,
    updateSenior,
    deleteSenior,
    reload,
  } = useSeniors({
    page,
    perPage: 10,
    ...(filter === "All" ? {} : { status: filter.toLowerCase() }),
    search: query,
    barangay: barangayFilter === "All" ? "" : barangayFilter,
    benefit: benefitFilter === "All" ? "" : benefitFilter,
    ...(sortBy === "name" ? {} : { sort: sortBy }),
    ...(sexFilter === "All" ? {} : { sex: sexFilter }),
    ...(selectedAgeRange ? { ageMin: selectedAgeRange.min, ageMax: selectedAgeRange.max } : {}),
  });
  const [formOpen, setFormOpen] = useState(false);
  const [submittedEditName, setSubmittedEditName] = useState<string | null>(null);
  const hasPendingEdits = seniors.some((senior) => senior.awaitingHeadApproval);
  // Pick up Head-approved edits when a president returns to the registry.
  useEffect(() => {
    if (!isPresident) return;
    const refreshRecords = () => {
      if (document.visibilityState === "visible") reload();
    };
    window.addEventListener("focus", refreshRecords);
    document.addEventListener("visibilitychange", refreshRecords);
    const interval = hasPendingEdits ? window.setInterval(refreshRecords, 5000) : null;
    return () => {
      if (interval !== null) window.clearInterval(interval);
      window.removeEventListener("focus", refreshRecords);
      document.removeEventListener("visibilitychange", refreshRecords);
    };
  }, [isPresident, hasPendingEdits, reload]);
  const [editing, setEditing] = useState<Senior | null>(null);
  const [viewing, setViewing] = useState<Senior | null>(null);
  // Set while the record being viewed comes from the archive.
  const [viewingArchive, setViewingArchive] = useState<{ at: string; by: string | null } | null>(
    null,
  );
  useEffect(() => {
    if (!isPresident || viewingArchive) return;
    setViewing((current) =>
      current ? (seniors.find((senior) => senior.id === current.id) ?? current) : current,
    );
  }, [isPresident, seniors, viewingArchive]);
  const [downloadingReport, setDownloadingReport] = useState(false);
  const [downloadingForm, setDownloadingForm] = useState(false);
  const [deleting, setDeleting] = useState<Senior | null>(null);
  const [editRequests, setEditRequests] = useState<SeniorEditRequest[]>([]);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [archivedRecords, setArchivedRecords] = useState<ArchivedSenior[]>([]);
  const [archiveLoading, setArchiveLoading] = useState(false);
  const [archiveSearch, setArchiveSearch] = useState("");
  const [archiveBarangayFilter, setArchiveBarangayFilter] = useState("All");
  const [archiveBenefitFilter, setArchiveBenefitFilter] = useState("All");
  const [archiveSexFilter, setArchiveSexFilter] = useState("All");
  const [archiveStatusFilter, setArchiveStatusFilter] = useState("All");
  const [archiveBarangayOptions, setArchiveBarangayOptions] = useState<string[]>(BARANGAYS);
  const [archivePage, setArchivePage] = useState(1);
  const [archiveLastPage, setArchiveLastPage] = useState(1);
  const [archiveTotal, setArchiveTotal] = useState(0);
  const [archiveRefresh, setArchiveRefresh] = useState(0);
  const [archiveDeleting, setArchiveDeleting] = useState<string | null>(null);
  const [selectedArchiveIds, setSelectedArchiveIds] = useState<string[]>([]);
  const [archiveBulkAction, setArchiveBulkAction] = useState<"restore" | "delete" | null>(null);
  const [reviewingRequestId, setReviewingRequestId] = useState<number | null>(null);
  const [reviewRequest, setReviewRequest] = useState<SeniorEditRequest | null>(null);
  const [decliningRequest, setDecliningRequest] = useState(false);
  const [declineReason, setDeclineReason] = useState("");
  const [benefitTransactions, setBenefitTransactions] = useState<BenefitTransaction[]>([]);
  const [bulkPreview, setBulkPreview] = useState<Array<{
    fields: Record<string, string>;
    attachments: BulkAttachments;
    sheetRow: number;
    references: ReferencedFile[];
  }> | null>(null);
  const bulkFileInput = useRef<HTMLInputElement>(null);
  const bulkImportLock = useRef(false);
  const [bulkProgress, setBulkProgress] = useState<number | null>(null);

  useEffect(() => {
    if (isHead)
      getSeniorEditRequests()
        .then(setEditRequests)
        .catch(() => setEditRequests([]));
  }, [isHead]);

  useEffect(() => {
    setQuery(q ?? "");
  }, [q]);

  useEffect(() => {
    apiFetch<Array<{ benefit_name: string }>>("/benefits")
      .then((benefits) => setBenefitOptions(benefits.map((benefit) => benefit.benefit_name)))
      .catch((reason: Error) => toast.error(reason.message || "Unable to load benefit options."));
  }, []);

  useEffect(() => {
    if (!viewing) return;
    setBenefitTransactions([]);
    apiFetch<PaginatedResponse<BenefitTransaction>>(`/benefit-transactions?page=1&per_page=50`)
      .then((result) => setBenefitTransactions(result.data))
      .catch(() => setBenefitTransactions([]));
  }, [viewing]);

  async function reviewEditRequest(request: SeniorEditRequest, status: "approved" | "declined") {
    if (status === "declined" && !declineReason.trim()) {
      toast.error("Enter a reason for declining this request.");
      return;
    }
    setReviewingRequestId(request.id);
    try {
      await reviewSeniorEditRequest(
        request.id,
        status,
        status === "declined" ? declineReason.trim() : undefined,
      );
      setEditRequests((current) => current.filter((item) => item.id !== request.id));
      setReviewRequest(null);
      setViewing(null);
      setDecliningRequest(false);
      setDeclineReason("");
      if (status === "approved") reload();
      toast.success(
        status === "approved" ? "Senior record update approved." : "Senior record update declined.",
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to review edit request.");
    } finally {
      setReviewingRequestId(null);
    }
  }

  const filters = useMemo(
    () => [
      { key: "All", count: totalCount },
      { key: "Active", count: activeCount },
      { key: "Pending", count: pendingCount },
      { key: "Inactive", count: inactiveCount },
    ],
    [totalCount, activeCount, pendingCount, inactiveCount],
  );

  const rows = seniors;
  const allArchivePageSelected =
    archivedRecords.length > 0 &&
    archivedRecords.every((record) => selectedArchiveIds.includes(record.osca_id_number));

  useEffect(() => {
    if (!archiveOpen) return;
    getBarangays()
      .then((barangays) => {
        setArchiveBarangayOptions([
          ...new Set([...BARANGAYS, ...barangays.map((barangay) => barangay.barangay_name)]),
        ]);
      })
      .catch((error: unknown) =>
        toast.error(error instanceof Error ? error.message : "Unable to load barangay filters."),
      );
  }, [archiveOpen]);

  useEffect(() => {
    setSelectedArchiveIds([]);
  }, [
    archiveOpen,
    archivePage,
    archiveSearch,
    archiveBarangayFilter,
    archiveBenefitFilter,
    archiveSexFilter,
    archiveStatusFilter,
  ]);

  useEffect(() => {
    if (!archiveOpen) return;
    let active = true;
    const timer = window.setTimeout(
      async () => {
        setArchiveLoading(true);
        const params = new URLSearchParams({ page: String(archivePage), per_page: "25" });
        if (archiveSearch.trim()) params.set("search", archiveSearch.trim());
        if (archiveBarangayFilter !== "All") params.set("barangay", archiveBarangayFilter);
        if (archiveBenefitFilter !== "All") params.set("benefit", archiveBenefitFilter);
        if (archiveSexFilter !== "All") params.set("sex", archiveSexFilter);
        if (archiveStatusFilter !== "All") params.set("status", archiveStatusFilter);
        try {
          const result = await apiFetch<PaginatedResponse<ArchivedSenior>>(
            `/seniors/archive?${params.toString()}`,
          );
          if (!active) return;
          setArchivedRecords(
            result.data.filter((record): record is ArchivedSenior =>
              Boolean(record?.osca_id_number),
            ),
          );
          setArchiveLastPage(result.last_page);
          setArchiveTotal(result.total);
          if (result.current_page > result.last_page) {
            setArchivePage(result.last_page);
            return;
          }
        } catch (error) {
          if (active)
            toast.error(error instanceof Error ? error.message : "Unable to load the archive.");
        } finally {
          if (active) setArchiveLoading(false);
        }
      },
      archiveSearch.trim() ? 250 : 0,
    );
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [
    archiveOpen,
    archivePage,
    archiveSearch,
    archiveBarangayFilter,
    archiveBenefitFilter,
    archiveSexFilter,
    archiveStatusFilter,
    archiveRefresh,
  ]);

  function openArchive() {
    setArchivePage(1);
    setSelectedArchiveIds([]);
    setArchiveOpen(true);
  }

  function removeArchivedRecord(oscaId: string) {
    const remaining = archivedRecords.filter((record) => record.osca_id_number !== oscaId);
    setArchivedRecords(remaining);
    setSelectedArchiveIds((selected) => selected.filter((id) => id !== oscaId));
    setArchiveTotal((total) => Math.max(0, total - 1));
    if (remaining.length === 0 && archivePage > 1) setArchivePage((page) => page - 1);
    else setArchiveRefresh((refresh) => refresh + 1);
  }

  function toggleArchiveRecord(oscaId: string) {
    setSelectedArchiveIds((selected) =>
      selected.includes(oscaId) ? selected.filter((id) => id !== oscaId) : [...selected, oscaId],
    );
  }

  function toggleAllArchiveRecords() {
    const pageIds = archivedRecords.map((record) => record.osca_id_number);
    setSelectedArchiveIds((selected) =>
      allArchivePageSelected
        ? selected.filter((id) => !pageIds.includes(id))
        : [...new Set([...selected, ...pageIds])],
    );
  }

  async function restoreRecord(oscaId: string) {
    try {
      await apiFetch(`/seniors/archive/${encodeURIComponent(oscaId)}/restore`, { method: "POST" });
      removeArchivedRecord(oscaId);
      if (viewingArchive && viewing?.id === oscaId) setViewing(null);
      reload();
      toast.success(`${oscaId} was restored.`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to restore the record.");
    }
  }

  async function permanentlyDeleteRecord(record: ArchivedSenior) {
    const name = [record.first_name, record.last_name].filter(Boolean).join(" ");
    const confirmed = await confirm({
      title: "Permanently delete this record?",
      description: `${name} (${record.osca_id_number}) and its attached files and benefit history will be permanently deleted. This cannot be undone.`,
      confirmLabel: "Delete permanently",
      destructive: true,
    });
    if (!confirmed) return;

    setArchiveDeleting(record.osca_id_number);
    try {
      await apiFetch(`/seniors/archive/${encodeURIComponent(record.osca_id_number)}`, {
        method: "DELETE",
      });
      removeArchivedRecord(record.osca_id_number);
      toast.success(`${record.osca_id_number} was permanently deleted.`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to delete the archived record.");
      setArchiveRefresh((refresh) => refresh + 1);
    } finally {
      setArchiveDeleting(null);
    }
  }

  async function actOnSelectedArchiveRecords(action: "restore" | "delete") {
    const selected = archivedRecords.filter((record) =>
      selectedArchiveIds.includes(record.osca_id_number),
    );
    if (selected.length === 0 || archiveBulkAction !== null) return;

    if (action === "delete") {
      const confirmed = await confirm({
        title: `Permanently delete ${selected.length} archived records?`,
        description:
          "The selected records, attached files, and benefit history will be permanently deleted. This cannot be undone.",
        confirmLabel: "Delete permanently",
        destructive: true,
      });
      if (!confirmed) return;
    }

    setArchiveBulkAction(action);
    try {
      const results = await Promise.allSettled(
        selected.map(async (record) => {
          await apiFetch(`/seniors/archive/${encodeURIComponent(record.osca_id_number)}`, {
            method: action === "delete" ? "DELETE" : "POST",
          });
          return record.osca_id_number;
        }),
      );
      const succeeded = results
        .filter((result): result is PromiseFulfilledResult<string> => result.status === "fulfilled")
        .map((result) => result.value);
      const failed = results.filter(
        (result): result is PromiseRejectedResult => result.status === "rejected",
      );
      setSelectedArchiveIds([]);
      setArchiveRefresh((refresh) => refresh + 1);
      if (viewing && succeeded.includes(viewing.id)) {
        setViewing(null);
        setViewingArchive(null);
      }
      if (action === "restore" && succeeded.length > 0) reload();

      const actionLabel = action === "delete" ? "permanently deleted" : "restored";
      if (failed.length === 0) {
        toast.success(
          `${succeeded.length} archived ${succeeded.length === 1 ? "record" : "records"} ${actionLabel}.`,
        );
      } else {
        const reason = failed[0]?.reason;
        const detail = reason instanceof Error ? ` ${reason.message}` : "";
        toast.error(
          `${succeeded.length} of ${selected.length} records ${actionLabel}; ${failed.length} failed.${detail}`,
        );
      }
    } finally {
      setArchiveBulkAction(null);
    }
  }

  async function handleBulkFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      toast.error("The import file must be 5 MB or smaller.");
      return;
    }

    let records: Awaited<ReturnType<typeof readBulkRecords>>;
    let XLSX: XlsxModule;
    try {
      XLSX = await import("xlsx");
      records = await readBulkRecords(file, XLSX);
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Unable to read the file. Please upload a valid CSV or Excel file.",
      );
      return;
    }
    if (records.length === 0) {
      toast.error("The file must contain a header row and at least one senior record.");
      return;
    }
    if (records.length > 500) {
      toast.error("You can import a maximum of 500 records at a time. Please split the file.");
      return;
    }
    const normalizedRecords = normalizeBulkRecords(records, XLSX);
    setBulkPreview(normalizedRecords);
  }

  async function confirmBulkImport() {
    if (!bulkPreview || bulkImportLock.current) return;
    bulkImportLock.current = true;
    setBulkProgress(0);
    let completed = 0;
    try {
      const result: Awaited<ReturnType<typeof bulkCreateSeniors>> = {
        created: [],
        failed: [],
        message: "",
      };
      // Small batches provide confirmed progress and avoid one long-running request.
      while (completed < bulkPreview.length) {
        const candidates = bulkPreview.slice(completed, completed + 20);
        const withFiles = candidates.findIndex(
          (record) =>
            Object.keys(record.attachments).length > 0 || record.references.some((ref) => ref.file),
        );
        const batch = candidates.slice(
          0,
          withFiles < 0 ? candidates.length : Math.max(1, withFiles),
        );
        const response = await bulkCreateSeniors(batch);
        result.created.push(
          ...response.created.map((row) => ({ ...row, row: batch[row.row - 2]!.sheetRow })),
        );
        result.failed.push(
          ...response.failed.map((row) => ({ ...row, row: batch[row.row - 2]!.sheetRow })),
        );
        completed += batch.length;
        setBulkProgress(completed);
      }
      const failed = result.failed.length;
      if (failed)
        toast.error(
          `${result.created.length} records added, ${failed} failed. Row ${result.failed[0]?.row ?? "?"}: ${result.failed[0]?.message ?? "Check the uploaded data."}`,
        );
      else toast.success(`${result.created.length} senior records added and are pending review.`);
      setBulkPreview(null);
    } catch (reason) {
      toast.error(
        `${reason instanceof Error ? reason.message : "Upload interrupted."} ${completed} rows were processed. The list is refreshing; check saved records before retrying.`,
      );
      setBulkPreview(null);
    } finally {
      reload();
      setBulkProgress(null);
      bulkImportLock.current = false;
    }
  }

  async function exportRecords(format?: ExportFormat) {
    // Checked from the table already on screen, so the Save dialog can open without waiting.
    if (!loading && seniors.length === 0) {
      toast.error("There are no senior records to export.");
      return;
    }
    setExporting(true);
    try {
      let records: Promise<Senior[]> | null = null;
      const { fileName, builders } = masterlistExport(() => {
        records ??= loadAllSeniors().then((rows) => {
          if (rows.length === 0) throw new Error("There are no senior records to export.");
          return rows;
        });
        return records;
      });
      const saved = await saveExport(fileName, builders, format);
      if (saved)
        toast.success(`Masterlist of senior citizens exported as ${EXPORT_FORMATS[saved].label}.`);
    } catch (reason) {
      toast.error(exportErrorMessage(reason, "Unable to export senior records."));
    } finally {
      setExporting(false);
    }
  }

  const actionButtonClass =
    "grid h-9 w-9 place-items-center rounded-lg border border-border/60 bg-card text-muted-foreground transition-colors hover:border-ring/40 hover:text-foreground";

  return (
    <AppShell
      title="Senior Record"
      subtitle="Manage all registered senior citizens"
      breadcrumb={["Dashboard", "Senior Records"]}
      actions={
        <div className="flex gap-2 sm:gap-3">
          {canCreateSeniors && (
            <>
              <IconActionButton
                label="Register Senior"
                variant="primary"
                icon={<Plus className="h-5 w-5" />}
                onClick={() => {
                  setEditing(null);
                  setFormOpen(true);
                }}
              />
              <IconActionButton
                label="Bulk Upload"
                icon={<Upload className="h-5 w-5" />}
                onClick={() => bulkFileInput.current?.click()}
              />
              <input
                ref={bulkFileInput}
                type="file"
                accept=".csv,.xls,.xlsx,text/csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                onChange={handleBulkFile}
                className="hidden"
              />
            </>
          )}
          {isAdmin && (
            <IconActionButton
              label="Archive"
              icon={<Archive className="h-5 w-5" />}
              onClick={openArchive}
            />
          )}
          {canExportSeniors && (
            <ExportMenu formats={TABLE_FORMATS} onExport={(format) => void exportRecords(format)}>
              <IconActionButton
                label={exporting ? "Preparing export..." : "Export"}
                icon={
                  exporting ? (
                    <Loader2 className="h-5 w-5 animate-spin" />
                  ) : (
                    <Download className="h-5 w-5" />
                  )
                }
                disabled={exporting}
                aria-busy={exporting}
              />
            </ExportMenu>
          )}
        </div>
      }
    >
      <div className="mt-5 flex flex-wrap items-center gap-2 p-3 max-sm:flex-nowrap sm:p-4 xl:flex-nowrap">
        <label className="relative min-w-0 flex-1 sm:basis-full xl:basis-0">
          <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <span className="sr-only">Search senior records</span>
          <input
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setPage(1);
            }}
            placeholder="Search by name, senior ID, or barangay..."
            className={`${fieldClass} h-10 pl-10 text-xs sm:h-11 sm:text-sm`}
          />
        </label>
        <IconSelect
          label="Barangay"
          searchable
          className="disabled:!opacity-100 sm:flex-1 xl:w-40 xl:flex-none"
          icon={<MapPin className="h-4 w-4" />}
          value={barangayFilter}
          // A president's own barangay is their default, so it isn't marked as an active filter.
          defaultValue={isPresident ? (presidentBarangay ?? "All") : "All"}
          disabled={isPresident}
          options={[
            { value: "All", label: "All Barangays" },
            ...BARANGAYS.map((barangay) => ({ value: barangay, label: barangay })),
            // A president's barangay name from the database may not be in the static list.
            ...(presidentBarangay && !BARANGAYS.includes(presidentBarangay)
              ? [{ value: presidentBarangay, label: presidentBarangay }]
              : []),
          ]}
          onChange={(value) => {
            setBarangayFilter(value);
            setPage(1);
          }}
        />
        <IconSelect
          label="Status"
          className="sm:flex-1 xl:w-40 xl:flex-none"
          icon={<UserRound className="h-4 w-4" />}
          value={filter}
          dotClassName={
            filter === "Active" ? "bg-success" : filter === "Pending" ? "bg-gold" : "bg-destructive"
          }
          options={filters.map((item) => ({
            value: item.key,
            label: item.key === "All" ? "All Status" : item.key,
          }))}
          onChange={(value) => {
            setFilter(value);
            setPage(1);
          }}
        />
        <IconSelect
          label="Benefit"
          className="sm:flex-1 xl:w-40 xl:flex-none"
          icon={<HandCoins className="h-4 w-4" />}
          value={benefitFilter}
          dotClassName={null}
          options={[
            { value: "All", label: "All Benefits" },
            ...benefitOptions.map((benefit) => ({ value: benefit, label: benefit })),
          ]}
          onChange={(value) => {
            setBenefitFilter(value);
            setPage(1);
          }}
        />
        <IconSelect
          label="Sex"
          className="sm:flex-1 xl:w-32 xl:flex-none"
          icon={<VenusAndMars className="h-4 w-4" />}
          value={sexFilter}
          dotClassName={null}
          options={[
            { value: "All", label: "All Sexes" },
            { value: "male", label: "Male" },
            { value: "female", label: "Female" },
          ]}
          onChange={(value) => {
            setSexFilter(value as typeof sexFilter);
            setPage(1);
          }}
        />
        <IconSelect
          label="Age"
          className="sm:flex-1 xl:w-36 xl:flex-none"
          icon={<Cake className="h-4 w-4" />}
          value={ageRange}
          dotClassName={null}
          options={[
            { value: "All", label: "All Ages" },
            ...AGE_RANGES.map((range) => ({ value: range.value, label: `${range.value} yrs` })),
          ]}
          onChange={(value) => {
            setAgeRange(value);
            setPage(1);
          }}
        />
        <IconSelect
          label="Sort by"
          prefix="Sort by"
          className="sm:flex-1 xl:w-[205px] xl:flex-none"
          icon={<ArrowUpDown className="h-4 w-4" />}
          value={sortBy}
          defaultValue="latest"
          options={[
            { value: "name", label: "Name (A–Z)" },
            { value: "name_desc", label: "Name (Z–A)" },
            { value: "latest", label: "Latest record" },
            { value: "oldest", label: "Oldest record" },
          ]}
          onChange={(value) => {
            setSortBy(value as typeof sortBy);
            setPage(1);
          }}
        />
        <IconActionButton
          label="Reset"
          variant="outline"
          icon={<RotateCcw className="h-4 w-4" />}
          className="h-10 w-10 text-xs hover:translate-y-0 sm:h-11 sm:px-4"
          onClick={() => {
            setQuery("");
            setPage(1);
            setBarangayFilter(isPresident ? (presidentBarangay ?? "All") : "All");
            setFilter("All");
            setBenefitFilter("All");
            setSortBy("latest");
            setAgeRange("All");
            setSexFilter("All");
          }}
        />
      </div>

      {isHead && editRequests.length > 0 && (
        <section className={`${panelClass} mt-6 p-5 sm:p-7`}>
          <SectionHeader
            icon={FilePenLine}
            title="Senior record edit requests"
            subtitle="Review changes submitted by BSCA before they update the official record."
            badge={<StatusPill tone="gold">{editRequests.length} waiting</StatusPill>}
          />
          <div className="mt-5 space-y-3">
            {editRequests.map((request) => (
              <div
                key={request.id}
                className={`${tileClass} flex flex-wrap items-center justify-between gap-4`}
              >
                <div className="min-w-0 text-sm">
                  <p className="font-bold">
                    {request.senior
                      ? [
                          request.senior.first_name,
                          request.senior.middle_name,
                          request.senior.last_name,
                        ]
                          .filter(Boolean)
                          .join(" ")
                      : [
                          request.changes?.first_name,
                          request.changes?.middle_name,
                          request.changes?.last_name,
                        ]
                          .filter(Boolean)
                          .join(" ") || "Senior record"}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {request.senior?.osca_id_number ?? "Senior record"} · Requested by{" "}
                    {request.requester?.name ?? "Unknown user"}
                  </p>
                  <div className="mt-3 space-y-1.5 text-xs">
                    {changedFields(request).map(([field, current, next]) => (
                      <p key={field} className="flex flex-wrap items-center gap-1.5">
                        <span className="w-16 shrink-0 font-semibold text-foreground">{field}</span>
                        <span className="text-muted-foreground line-through">{current}</span>
                        <ArrowRight className="h-3 w-3 text-muted-foreground" />
                        <span className="font-semibold text-foreground">{next}</span>
                      </p>
                    ))}
                    {changedFields(request).length === 0 && (
                      <p className="text-muted-foreground">No changed values found.</p>
                    )}
                  </div>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={reviewingRequestId === request.id}
                    onClick={() => {
                      if (!request.senior) {
                        toast.error("This senior record is no longer available.");
                        return;
                      }
                      const { barangay, benefit, ...changes } = request.changes;
                      setViewing({
                        ...mapSenior({
                          ...request.senior,
                          ...changes,
                          barangay: { ...request.senior.barangay, barangay_name: barangay },
                        }),
                        benefit,
                      });
                      setViewingArchive(null);
                      setReviewRequest(request);
                      setDecliningRequest(false);
                      setDeclineReason("");
                    }}
                    className={`${secondaryButtonClass} h-10`}
                  >
                    <Eye className="h-4 w-4" /> View
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      <div className={`${panelClass} mt-6 @container overflow-x-auto`}>
        <table className="w-full min-w-[880px] border-collapse text-sm [&_th]:whitespace-nowrap">
          <thead>
            <tr className="border-b border-border/60 bg-muted text-left">
              {[
                "Name",
                "Senior ID",
                "Age",
                "Barangay",
                "Contact",
                "Benefit",
                "Status",
                "Actions",
              ].map((h) => (
                <th
                  key={h}
                  className={`px-4 py-3.5 text-[0.6875rem] font-semibold tracking-wider text-muted-foreground uppercase ${h === "Actions" ? "sticky right-0 bg-muted shadow-[-10px_0_12px_-12px_rgba(0,0,0,0.35)]" : ""}`}
                >
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <TableSkeletonRows
                rows={6}
                columns={8}
                label="Loading senior records"
                cellClassName="px-4 py-[19px]"
              />
            ) : error ? (
              <tr>
                <td colSpan={8} className="py-12">
                  <div className={tableMessageClass}>
                    <div className="mx-auto max-w-md px-5">
                      <AuthAlert tone="error">
                        Unable to load senior records. Please refresh and try again.
                      </AuthAlert>
                    </div>
                  </div>
                </td>
              </tr>
            ) : (
              rows.map((s) => (
                <tr key={s.id} className="border-t border-border/60 first:border-t-0">
                  <td className="px-4 py-3.5 whitespace-nowrap">
                    <div className="flex items-center gap-3">
                      <span className="bg-navy grid h-9 w-9 shrink-0 place-items-center overflow-hidden rounded-full text-[0.6875rem] font-bold text-white ring-2 ring-gold/40">
                        <PrivateImage
                          path={avatarUrl(s)}
                          alt={`${s.name} profile`}
                          className="h-full w-full object-cover"
                          decoding="async"
                          fallback={initials(s.name)}
                        />
                      </span>
                      <span className="font-semibold">{s.name}</span>
                    </div>
                  </td>
                  <td className="px-4 py-3.5 whitespace-nowrap text-muted-foreground">{s.id}</td>
                  <td className="px-4 py-3.5">{s.age}</td>
                  <td className="max-w-44 px-4 py-3.5 text-muted-foreground">{s.barangay}</td>
                  <td className="px-4 py-3.5 whitespace-nowrap text-muted-foreground">
                    {s.contact}
                  </td>
                  <td className="max-w-40 px-4 py-3.5">{benefitLabel(s.benefit)}</td>
                  <td className="px-4 py-3.5 whitespace-nowrap">
                    {s.awaitingHeadApproval ? (
                      <StatusPill tone="gold">Waiting for Head approval</StatusPill>
                    ) : s.deceased ? (
                      <StatusPill tone="neutral">Deceased</StatusPill>
                    ) : s.reviewNote ? (
                      <StatusPill tone="gold">In review</StatusPill>
                    ) : (
                      <StatusPill tone={STATUS_TONE[s.status] ?? "neutral"}>
                        {seniorStatusLabel(s)}
                      </StatusPill>
                    )}
                  </td>
                  <td className="sticky right-0 bg-card px-4 py-3.5 shadow-[-10px_0_12px_-12px_rgba(0,0,0,0.35)]">
                    <div className="flex gap-1.5">
                      <button
                        aria-label={`View record of ${s.name}`}
                        title="View record"
                        onClick={() => setViewing(s)}
                        className={actionButtonClass}
                      >
                        <Eye className="h-4 w-4" />
                      </button>
                      {canUpdateSeniors && (
                        <button
                          aria-label={`Edit record of ${s.name}`}
                          title="Edit record"
                          onClick={() => {
                            setEditing(s);
                            setFormOpen(true);
                          }}
                          className={actionButtonClass}
                        >
                          <Pencil className="h-4 w-4" />
                        </button>
                      )}
                      {canDeleteSeniors && (
                        <button
                          aria-label={`Archive record of ${s.name}`}
                          title="Archive record"
                          onClick={() => setDeleting(s)}
                          className={actionButtonClass}
                        >
                          <Archive className="h-4 w-4" />
                        </button>
                      )}
                      {isPresident && (
                        <button
                          aria-label={`Archive record of ${s.name}`}
                          title="Archive record"
                          onClick={async () => {
                            const confirmed = await confirm({
                              title: "Archive this record?",
                              description: `${s.name} (${s.id}) will be moved to the archive and hidden from the active list.`,
                              confirmLabel: "Archive record",
                            });
                            if (!confirmed) return;
                            try {
                              await apiFetch(`/seniors/${encodeURIComponent(s.id)}/archive`, {
                                method: "POST",
                              });
                              toast.success(`${s.name}'s record was archived.`);
                              window.location.reload();
                            } catch (error) {
                              toast.error(
                                error instanceof Error
                                  ? error.message
                                  : "Unable to archive the record.",
                              );
                            }
                          }}
                          className={actionButtonClass}
                        >
                          <Archive className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))
            )}
            {!loading && !error && rows.length === 0 && (
              <tr>
                <td colSpan={8}>
                  <div className={tableMessageClass}>
                    <EmptyState
                      bare
                      icon={Search}
                      title="No records match this filter"
                      description="Try a different search or reset the filters."
                      className="py-14"
                    />
                  </div>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="mt-4 flex items-center justify-between gap-3 text-sm text-muted-foreground">
        {/* Sits on the page photo rather than a panel, so it needs its own surface to stay legible. */}
        <span className="inline-flex h-10 items-center rounded-lg border border-border bg-card px-3 sm:px-4">
          <span>
            Page <span className="font-semibold text-foreground">{page}</span> of{" "}
            <span className="font-semibold text-foreground">{lastPage}</span>
          </span>
        </span>
        <div className="flex gap-2">
          <button
            type="button"
            disabled={page <= 1 || loading}
            onClick={() => setPage((current) => current - 1)}
            className={`${secondaryButtonClass} h-10 px-3 sm:px-4`}
          >
            <ChevronLeft className="h-4 w-4" />
            Previous
          </button>
          <button
            type="button"
            disabled={page >= lastPage || loading}
            onClick={() => setPage((current) => current + 1)}
            className={`${secondaryButtonClass} h-10 px-3 sm:px-4`}
          >
            Next
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      </div>

      <Dialog
        open={!!bulkPreview}
        onOpenChange={(open) => !open && !bulkImportLock.current && setBulkPreview(null)}
      >
        <DialogContent className="max-h-[calc(100vh-2rem)] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle className="font-display">Preview bulk import</DialogTitle>
            <DialogDescription>
              Review {bulkPreview?.length ?? 0} records before importing. Invalid rows will be
              rejected by the server.
            </DialogDescription>
          </DialogHeader>
          {bulkPreview?.some((row) => row.references.length > 0) && (
            <p className="text-sm text-muted-foreground">
              This workbook links to external files. Choose the matching files below to upload them.
              Unselected files will be saved as filename references only.
            </p>
          )}
          {bulkProgress !== null && (
            <div
              role="status"
              aria-live="polite"
              className="rounded-lg border border-primary/30 bg-primary/5 p-4"
            >
              <p className="flex items-center gap-2 text-sm font-semibold">
                <Loader2 className="h-4 w-4 motion-safe:animate-spin" />
                Uploading senior records…
              </p>
              <p className="mt-1 text-sm text-muted-foreground">
                {bulkProgress} of {bulkPreview?.length ?? 0} records processed. Please keep this
                page open.
              </p>
              <progress
                aria-label="Senior records processed"
                value={bulkProgress}
                max={bulkPreview?.length || 1}
                className="mt-3 h-2 w-full accent-primary motion-safe:animate-pulse"
              />
            </div>
          )}
          <div className="max-h-80 overflow-auto rounded-lg border border-border/60">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-muted">
                <tr className="text-[0.6875rem] tracking-wider text-muted-foreground uppercase">
                  <th className="px-3 py-2.5 font-semibold">Name</th>
                  <th className="px-3 py-2.5 font-semibold">Birthdate</th>
                  <th className="px-3 py-2.5 font-semibold">Sex</th>
                  <th className="px-3 py-2.5 font-semibold">Barangay</th>
                  <th className="px-3 py-2.5 font-semibold">Attachments</th>
                </tr>
              </thead>
              <tbody>
                {(bulkPreview ?? []).map(({ fields: record, attachments, references }, index) => (
                  <tr
                    key={`${record["first_name"]}-${record["last_name"]}-${index}`}
                    className="border-t border-border/60"
                  >
                    <td className="px-3 py-2 font-medium">
                      {record["first_name"]} {record["last_name"]}
                    </td>
                    <td className="px-3 py-2">{record["birthdate"]}</td>
                    <td className="px-3 py-2">
                      {record["sex"] || <span className="text-destructive">Missing</span>}
                    </td>
                    <td className="px-3 py-2">
                      {record["barangay"] || <span className="text-destructive">Missing</span>}
                    </td>
                    <td className="px-3 py-2">
                      {(Object.keys(attachments) as Array<keyof BulkAttachments>)
                        .map((key) => attachmentLabels[key])
                        .join(", ") || (references.length ? "" : "None")}
                      {references.map((ref, refIndex) => (
                        <label key={refIndex} className="my-2 block">
                          {attachmentLabels[ref.field]} · {ref.name}
                          <input
                            type="file"
                            disabled={bulkProgress !== null}
                            accept={
                              ref.field === "profile_photo"
                                ? ".pdf,.jpg,.jpeg,.png,.webp"
                                : ".pdf,.jpg,.jpeg,.png"
                            }
                            className="block max-w-48"
                            onChange={(event) => {
                              const file = event.currentTarget.files?.[0];
                              setBulkPreview(
                                (rows) =>
                                  rows?.map((row, rowIndex) =>
                                    rowIndex === index
                                      ? {
                                          ...row,
                                          references: row.references.map((item, i) =>
                                            i === refIndex
                                              ? {
                                                  field: item.field,
                                                  name: item.name,
                                                  ...(file ? { file } : {}),
                                                }
                                              : item,
                                          ),
                                        }
                                      : row,
                                  ) ?? null,
                              );
                            }}
                          />
                        </label>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex justify-end gap-3">
            <button
              type="button"
              onClick={() => setBulkPreview(null)}
              disabled={bulkProgress !== null}
              className={secondaryButtonClass}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={confirmBulkImport}
              disabled={bulkProgress !== null}
              className={primaryButtonClass}
            >
              <Upload className="h-4 w-4" />
              {bulkProgress !== null ? "Uploading…" : "Import records"}
            </button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={archiveOpen} onOpenChange={setArchiveOpen}>
        <DialogContent className="flex max-h-[85vh] w-[calc(100vw-2rem)] flex-col overflow-hidden sm:max-w-5xl">
          <DialogHeader>
            <DialogTitle className="font-display">Archived records</DialogTitle>
            <DialogDescription>
              Search and filter archived records. Select a record to review it, restore it, or
              permanently delete it.
            </DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-5">
            <label className="relative col-span-2 min-w-0 sm:col-span-4 lg:col-span-1">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <span className="sr-only">Search archived records</span>
              <input
                value={archiveSearch}
                disabled={archiveBulkAction !== null || archiveDeleting !== null}
                onChange={(event) => {
                  setArchiveSearch(event.target.value);
                  setSelectedArchiveIds([]);
                  setArchivePage(1);
                }}
                placeholder="Search archived records..."
                className={`${fieldClass} h-10 pl-9 text-xs sm:h-11 sm:text-sm`}
              />
            </label>
            <IconSelect
              label="Barangay"
              icon={<MapPin />}
              value={archiveBarangayFilter}
              options={[
                { value: "All", label: "All Barangays" },
                ...archiveBarangayOptions.map((barangay) => ({
                  value: barangay,
                  label: barangay,
                })),
              ]}
              disabled={archiveBulkAction !== null || archiveDeleting !== null}
              searchable
              className="w-full"
              onChange={(value) => {
                setArchiveBarangayFilter(value);
                setSelectedArchiveIds([]);
                setArchivePage(1);
              }}
            />
            <IconSelect
              label="Benefit"
              icon={<HandCoins />}
              value={archiveBenefitFilter}
              options={[
                { value: "All", label: "All Benefits" },
                ...benefitOptions.map((benefit) => ({ value: benefit, label: benefit })),
              ]}
              disabled={archiveBulkAction !== null || archiveDeleting !== null}
              searchable
              className="w-full"
              onChange={(value) => {
                setArchiveBenefitFilter(value);
                setSelectedArchiveIds([]);
                setArchivePage(1);
              }}
            />
            <IconSelect
              label="Sex"
              icon={<VenusAndMars />}
              value={archiveSexFilter}
              options={[
                { value: "All", label: "All" },
                { value: "female", label: "Female" },
                { value: "male", label: "Male" },
              ]}
              disabled={archiveBulkAction !== null || archiveDeleting !== null}
              className="w-full"
              onChange={(value) => {
                setArchiveSexFilter(value);
                setSelectedArchiveIds([]);
                setArchivePage(1);
              }}
            />
            <IconSelect
              label="Status"
              icon={<UserRound />}
              value={archiveStatusFilter}
              options={[
                { value: "All", label: "All Status" },
                { value: "active", label: "Active" },
                { value: "pending", label: "Pending" },
                { value: "inactive", label: "Inactive" },
              ]}
              disabled={archiveBulkAction !== null || archiveDeleting !== null}
              className="w-full"
              onChange={(value) => {
                setArchiveStatusFilter(value);
                setSelectedArchiveIds([]);
                setArchivePage(1);
              }}
            />
          </div>
          <div className="flex min-h-6 items-center justify-between gap-3 text-xs text-muted-foreground">
            <span>
              {archiveTotal} archived {archiveTotal === 1 ? "record" : "records"}
            </span>
            {(archiveSearch ||
              archiveBarangayFilter !== "All" ||
              archiveBenefitFilter !== "All" ||
              archiveSexFilter !== "All" ||
              archiveStatusFilter !== "All") && (
              <button
                type="button"
                className="font-semibold text-primary hover:underline"
                disabled={archiveBulkAction !== null || archiveDeleting !== null}
                onClick={() => {
                  setArchiveSearch("");
                  setArchiveBarangayFilter("All");
                  setArchiveBenefitFilter("All");
                  setArchiveSexFilter("All");
                  setArchiveStatusFilter("All");
                  setSelectedArchiveIds([]);
                  setArchivePage(1);
                }}
              >
                Clear filters
              </button>
            )}
          </div>
          {archiveTotal > 0 && archivedRecords.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/60 bg-muted/30 px-3 py-2">
              <label className="inline-flex items-center gap-2 text-sm font-semibold">
                <input
                  type="checkbox"
                  checked={allArchivePageSelected}
                  onChange={toggleAllArchiveRecords}
                  disabled={
                    archiveLoading || archiveBulkAction !== null || archiveDeleting !== null
                  }
                  aria-label="Select all archived records on this page"
                  className="h-4 w-4 accent-[var(--navy)]"
                />
                Select all on this page
              </label>
              {selectedArchiveIds.length > 0 && (
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <span className="mr-1 text-xs text-muted-foreground">
                    {selectedArchiveIds.length} selected
                  </span>
                  <button
                    type="button"
                    onClick={() => void actOnSelectedArchiveRecords("restore")}
                    disabled={
                      archiveLoading || archiveBulkAction !== null || archiveDeleting !== null
                    }
                    className={`${secondaryButtonClass} h-9 px-3`}
                  >
                    {archiveBulkAction === "restore" ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Undo2 className="h-4 w-4" />
                    )}
                    Restore selected
                  </button>
                  <button
                    type="button"
                    onClick={() => void actOnSelectedArchiveRecords("delete")}
                    disabled={
                      archiveLoading || archiveBulkAction !== null || archiveDeleting !== null
                    }
                    className={`${secondaryButtonClass} h-9 border-destructive/30 px-3 text-destructive hover:border-destructive/60 hover:bg-destructive/5`}
                  >
                    {archiveBulkAction === "delete" ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Trash2 className="h-4 w-4" />
                    )}
                    Delete selected
                  </button>
                </div>
              )}
            </div>
          )}
          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-1">
            {archiveLoading ? (
              <RowSkeletons
                count={3}
                avatar={false}
                label="Loading archive"
                className={`${tileClass} py-3`}
              />
            ) : archiveTotal === 0 ? (
              <EmptyState
                compact
                icon={Archive}
                title="No archived records found"
                description={
                  archiveSearch ||
                  archiveBarangayFilter !== "All" ||
                  archiveBenefitFilter !== "All" ||
                  archiveSexFilter !== "All" ||
                  archiveStatusFilter !== "All"
                    ? "Try changing or clearing the selected filters."
                    : "Records that are archived are kept here with all their information."
                }
              />
            ) : (
              archivedRecords.map((record) => (
                <div
                  key={record.osca_id_number}
                  className={`${tileClass} flex flex-col gap-3 p-3 transition-colors hover:border-ring/40 sm:flex-row sm:items-center`}
                >
                  <input
                    type="checkbox"
                    checked={selectedArchiveIds.includes(record.osca_id_number)}
                    onChange={() => toggleArchiveRecord(record.osca_id_number)}
                    disabled={
                      archiveLoading || archiveBulkAction !== null || archiveDeleting !== null
                    }
                    aria-label={`Select ${record.osca_id_number}`}
                    className="h-4 w-4 shrink-0 accent-[var(--navy)]"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setViewing(mapSenior(record));
                      setViewingArchive({ at: record.deleted_at, by: record.archived_by ?? null });
                    }}
                    aria-label={`View archived record ${record.osca_id_number}`}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
                      <div className="min-w-0 lg:w-56 lg:shrink-0">
                        <p className="truncate text-sm font-semibold">
                          {[record.first_name, record.last_name].filter(Boolean).join(" ")}
                        </p>
                        <p className="truncate text-xs text-muted-foreground">
                          {record.osca_id_number}
                        </p>
                      </div>
                      <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs sm:flex-1 lg:grid-cols-4">
                        <p className="truncate">
                          <span className="text-muted-foreground">Barangay: </span>
                          {record.barangay?.barangay_name || "—"}
                        </p>
                        <p className="truncate">
                          <span className="text-muted-foreground">Benefit: </span>
                          {record.benefit?.benefit_name || "—"}
                        </p>
                        <p className="truncate">
                          <span className="text-muted-foreground">Status: </span>
                          {seniorStatusLabel({
                            status:
                              record.status === "active"
                                ? "Active"
                                : record.status === "pending"
                                  ? "Pending"
                                  : "Inactive",
                            inactiveReason: record.inactive_reason ?? "",
                          })}
                        </p>
                        <p className="truncate">
                          <span className="text-muted-foreground">Archived: </span>
                          {new Date(record.deleted_at).toLocaleDateString()}
                        </p>
                      </div>
                    </div>
                  </button>
                  <div className="flex shrink-0 gap-2 sm:ml-auto">
                    <button
                      type="button"
                      onClick={() => restoreRecord(record.osca_id_number)}
                      aria-label={`Restore ${record.osca_id_number}`}
                      title="Restore record"
                      disabled={
                        archiveLoading || archiveBulkAction !== null || archiveDeleting !== null
                      }
                      className={`${secondaryButtonClass} h-9 px-3`}
                    >
                      <Undo2 className="h-4 w-4" />
                      Restore
                    </button>
                    <button
                      type="button"
                      onClick={() => void permanentlyDeleteRecord(record)}
                      aria-label={`Permanently delete ${record.osca_id_number}`}
                      title="Permanently delete record"
                      disabled={
                        archiveLoading || archiveBulkAction !== null || archiveDeleting !== null
                      }
                      className={`${secondaryButtonClass} h-9 border-destructive/30 px-3 text-destructive hover:border-destructive/60 hover:bg-destructive/5`}
                    >
                      {archiveDeleting === record.osca_id_number ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Trash2 className="h-4 w-4" />
                      )}
                      Delete
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
          {archiveLastPage > 1 && (
            <div className="flex items-center justify-between border-t border-border/60 pt-3">
              <span className="text-xs text-muted-foreground">
                Page {archivePage} of {archiveLastPage}
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  className={`${secondaryButtonClass} h-9 px-3`}
                  disabled={
                    archiveLoading ||
                    archiveBulkAction !== null ||
                    archiveDeleting !== null ||
                    archivePage <= 1
                  }
                  onClick={() => {
                    setSelectedArchiveIds([]);
                    setArchivePage((page) => page - 1);
                  }}
                >
                  <ChevronLeft className="h-4 w-4" />
                  Previous
                </button>
                <button
                  type="button"
                  className={`${secondaryButtonClass} h-9 px-3`}
                  disabled={
                    archiveLoading ||
                    archiveBulkAction !== null ||
                    archiveDeleting !== null ||
                    archivePage >= archiveLastPage
                  }
                  onClick={() => {
                    setSelectedArchiveIds([]);
                    setArchivePage((page) => page + 1);
                  }}
                >
                  Next
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {(canCreateSeniors || (Boolean(editing) && canUpdateSeniors)) && (
        <SeniorFormDialog
          open={formOpen}
          onOpenChange={setFormOpen}
          senior={editing}
          isPresident={isPresident}
          presidentBarangay={isPresident ? presidentBarangay : undefined}
          registrarAddress={isPresident ? (currentUser?.address ?? undefined) : undefined}
          onSubmit={async (draft) => {
            try {
              if (editing) {
                await updateSenior(editing.id, draft);
                if (isPresident) {
                  setSubmittedEditName(draft.name);
                } else {
                  toast.success(`${draft.name}'s record was updated.`);
                }
              } else {
                const created = await createSenior(draft);
                if (sortBy === "latest") setPage(1);
                toast.success(`${draft.name} was registered and is pending review.`);
                // The record is saved even if the form download fails; it can be downloaded later
                // from the senior's profile.
                await downloadRegistrationForm({ ...draft, id: created.id }).catch((reason) => {
                  console.error(reason);
                  toast.error(
                    reason instanceof Error && reason.message
                      ? reason.message
                      : "Unable to download the registration form.",
                  );
                });
              }
            } catch (reason) {
              toast.error(reason instanceof Error ? reason.message : "Unable to register senior.");
              // The form stays open with the reason, so nothing typed is lost.
              throw reason;
            }
          }}
        />
      )}

      <Dialog
        open={!!viewing}
        onOpenChange={(o) => {
          if (o) return;
          if (reviewingRequestId !== null) return;
          setViewing(null);
          setViewingArchive(null);
          setReviewRequest(null);
          setDecliningRequest(false);
          setDeclineReason("");
        }}
      >
        <DialogContent className="max-h-[calc(100vh-2rem)] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <div className="flex items-center gap-4">
              <span className="bg-navy grid h-14 w-14 shrink-0 place-items-center overflow-hidden rounded-full text-sm font-bold text-white ring-2 ring-gold/50">
                <PrivateImage
                  path={viewing ? avatarUrl(viewing) : null}
                  className="h-full w-full object-cover"
                  fallback={initials(viewing?.name ?? "")}
                />
              </span>
              <div className="min-w-0 text-left">
                <DialogTitle className="font-display truncate text-xl">{viewing?.name}</DialogTitle>
                <DialogDescription className="mt-1 flex flex-wrap items-center gap-2 text-xs">
                  <span>OSCA ID {viewing?.id}</span>
                  {viewing?.id && (
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 font-semibold text-primary hover:underline"
                      onClick={() =>
                        navigator.clipboard
                          .writeText(viewing.id)
                          .then(() => toast.success("OSCA ID copied."))
                      }
                    >
                      <Clipboard className="h-3 w-3" /> Copy
                    </button>
                  )}
                  {viewing && (
                    <StatusPill
                      tone={
                        viewing.awaitingHeadApproval
                          ? "gold"
                          : (STATUS_TONE[viewing.status] ?? "neutral")
                      }
                    >
                      {viewing.awaitingHeadApproval
                        ? "Waiting for Head approval"
                        : seniorStatusLabel(viewing)}
                    </StatusPill>
                  )}
                  {viewing?.reviewNote && <StatusPill tone="gold">In review</StatusPill>}
                  {viewingArchive && (
                    <StatusPill tone="gold">
                      Archived {new Date(viewingArchive.at).toLocaleDateString()}
                    </StatusPill>
                  )}
                </DialogDescription>
              </div>
            </div>
          </DialogHeader>
          {viewing?.reviewNote && !viewingArchive && (
            <DocumentReviewNotice
              key={viewing.id}
              senior={viewing}
              canResubmit={isPresident}
              onResubmitted={(updated) => {
                setViewing(updated);
                reload();
              }}
            />
          )}
          <dl className="grid grid-cols-2 gap-3 text-sm">
            {[
              ["Age", viewing?.age],
              ["Barangay", viewing?.barangay],
              ["Contact", viewing?.contact],
              ["Benefits", viewing && benefitLabel(viewing.benefit)],
            ].map(([label, value]) => (
              <div key={String(label)} className={`${tileClass} p-3`}>
                <dt className="text-[0.6875rem] font-semibold tracking-wider text-muted-foreground uppercase">
                  {label}
                </dt>
                <dd className="mt-1 font-semibold">{value || "Not provided"}</dd>
              </div>
            ))}
          </dl>
          <div className="mt-2 border-t border-border/60 pt-5">
            <p className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
              Registration information
            </p>
            <dl className="mt-4 grid grid-cols-2 gap-x-8 gap-y-4 text-sm">
              {[
                ["Place of birth", viewing?.placeOfBirth || "Not provided"],
                ["Date of birth", viewing?.birthdate || "Not provided"],
                [
                  "Sex",
                  viewing?.sex
                    ? viewing.sex.charAt(0).toUpperCase() + viewing.sex.slice(1)
                    : "Not provided",
                ],
                ["Civil status", viewing?.civilStatus || "Not provided"],
                ["Address", viewing?.address || "Not provided"],
                ["Educational attainment", viewing?.educationalAttainment || "Not provided"],
                ["Other skills", viewing?.otherSkills || "Not provided"],
              ].map(([label, value]) => (
                <div
                  key={String(label)}
                  className={
                    label === "Address" ||
                    label === "Educational attainment" ||
                    label === "Other skills"
                      ? "col-span-2"
                      : ""
                  }
                >
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="mt-0.5 font-semibold">{value}</dd>
                </div>
              ))}
            </dl>
          </div>
          <div className="mt-2 border-t border-border/60 pt-5">
            <p className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
              Family composition
            </p>
            <p className={`${tileClass} mt-3 p-3 text-sm whitespace-pre-line`}>
              {viewing?.familyComposition || "Not provided"}
            </p>
          </div>
          <div className="mt-2 border-t border-border/60 pt-5">
            <p className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
              Senior citizen association
            </p>
            <dl className="mt-4 grid grid-cols-2 gap-x-8 gap-y-4 text-sm">
              {[
                ["Name of association", viewing?.associationName || "Not provided"],
                ["Address of association", viewing?.associationAddress || "Not provided"],
                ["Date of membership", viewing?.associationMembershipDate || "Not provided"],
                ["Position", viewing?.associationPosition || "Not provided"],
              ].map(([label, value]) => (
                <div
                  key={String(label)}
                  className={
                    label === "Name of association" || label === "Address of association"
                      ? "col-span-2"
                      : ""
                  }
                >
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="mt-0.5 font-semibold">{value}</dd>
                </div>
              ))}
            </dl>
          </div>
          {(() => {
            const history = benefitTransactions
              .filter((transaction) => transaction.senior.osca_id_number === viewing?.id)
              .sort((first, second) => {
                const firstDate = first.date_distributed ?? first.created_at ?? "";
                const secondDate = second.date_distributed ?? second.created_at ?? "";
                return new Date(firstDate).getTime() - new Date(secondDate).getTime();
              });
            const latest = history.at(-1);
            return (
              <div className="mt-2 border-t border-border/60 pt-5">
                <p className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                  Benefit release history
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  Latest release:{" "}
                  {latest?.date_distributed
                    ? new Date(`${latest.date_distributed}T00:00:00`).toLocaleDateString()
                    : "No release recorded"}
                </p>
                {history.length > 0 && (
                  <div className="mt-3 overflow-x-auto rounded-lg border border-border/60">
                    <table className="w-full table-fixed text-xs">
                      <thead>
                        <tr className="bg-muted/60 text-left text-[0.6875rem] tracking-wider text-muted-foreground uppercase">
                          <th className="w-[34%] px-2 py-2 font-semibold">Release period</th>
                          <th className="w-[22%] px-2 py-2 font-semibold">Actual date</th>
                          <th className="w-[20%] px-2 py-2 font-semibold">Amount</th>
                          <th className="w-[24%] px-2 py-2 font-semibold">Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {history.map((transaction) => (
                          <tr key={transaction.id} className="border-t border-border/60">
                            <td className="truncate px-2 py-2 font-semibold">
                              {transaction.period_label ?? "-"}
                            </td>
                            <td className="truncate px-2 py-2">
                              {transaction.date_distributed
                                ? new Date(
                                    `${transaction.date_distributed}T00:00:00`,
                                  ).toLocaleDateString()
                                : "-"}
                            </td>
                            <td className="truncate px-2 py-2">
                              <span title={formatPesoFull(Number(transaction.amount))}>
                                {formatPesoAmount(Number(transaction.amount))}
                              </span>
                            </td>
                            <td className="truncate px-2 py-2 font-semibold">
                              {transaction.status === "released"
                                ? "Released"
                                : transaction.status === "failed"
                                  ? "Not received"
                                  : "Pending"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            );
          })()}
          {viewing &&
            viewing.status === "Inactive" &&
            viewing.inactiveReason &&
            !viewing.deceased && (
              <div className="mt-2 rounded-xl border border-border bg-muted/50 p-4 text-sm">
                <p className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                  Reason for inactive
                </p>
                <p className="mt-2 font-semibold">
                  {INACTIVE_REASONS[viewing.inactiveReason] ?? viewing.inactiveReason}
                </p>
                {viewing.inactiveRemarks && (
                  <p className="mt-1 whitespace-pre-wrap text-muted-foreground">
                    {viewing.inactiveReason === NOT_ELIGIBLE_REASON && "Reason: "}
                    {viewing.inactiveRemarks}
                  </p>
                )}
              </div>
            )}
          {viewing?.deceased && (
            <div className="mt-2 rounded-xl border border-border bg-muted/50 p-4">
              <p className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                Deceased record
              </p>
              <dl className="mt-3 grid grid-cols-2 gap-x-8 gap-y-3 text-sm">
                <div>
                  <dt className="text-xs text-muted-foreground">Date of death</dt>
                  <dd className="font-semibold">
                    {viewing.deceased.dateOfDeath
                      ? new Date(`${viewing.deceased.dateOfDeath}T00:00:00`).toLocaleDateString(
                          undefined,
                          { dateStyle: "long" },
                        )
                      : "Not provided"}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Recorded</dt>
                  <dd className="font-semibold">
                    {[
                      viewing.deceased.recordedBy,
                      viewing.deceased.recordedAt &&
                        new Date(viewing.deceased.recordedAt).toLocaleDateString(),
                    ]
                      .filter(Boolean)
                      .join(" · ") || "Not provided"}
                  </dd>
                </div>
                {viewing.deceased.remarks && (
                  <div className="col-span-2">
                    <dt className="text-xs text-muted-foreground">Remarks</dt>
                    <dd className="font-semibold whitespace-pre-wrap">
                      {viewing.deceased.remarks}
                    </dd>
                  </div>
                )}
              </dl>
              {viewing.deceased.certificatePath ? (
                <PrivateFileLink
                  path={seniorFileUrl(
                    viewing.id,
                    "death_certificate",
                    viewing.deceased.certificatePath,
                  )}
                  className="mt-3 flex w-28 flex-col gap-2 text-xs font-semibold"
                >
                  <DocumentPreview
                    storedPath={viewing.deceased.certificatePath}
                    path={seniorFileUrl(
                      viewing.id,
                      "death_certificate",
                      viewing.deceased.certificatePath,
                    )}
                    alt="Death certificate"
                    className="h-20 w-20 rounded-lg border border-border/60 object-cover"
                  />
                  <span className="text-primary hover:underline">Death certificate</span>
                </PrivateFileLink>
              ) : (
                <p className="mt-3 text-xs text-muted-foreground">No death certificate on file.</p>
              )}
            </div>
          )}
          {viewing && (
            <div className="mt-2 border-t border-border/60 pt-5">
              <p className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                Submitted files
              </p>
              {viewing.workbookDetails && (
                <dl className="mt-2 text-xs">
                  {Object.entries({
                    workbook_age: "Age in workbook",
                    profile_picture_filename: "Profile filename",
                    valid_id_filename_s: "Valid ID filenames",
                    birth_certificate_filename: "Birth certificate filename",
                  }).map(
                    ([key, label]) =>
                      viewing.workbookDetails?.[key] && (
                        <div key={key}>
                          <dt className="font-semibold">{label}</dt>
                          <dd>{viewing.workbookDetails[key]}</dd>
                        </div>
                      ),
                  )}
                </dl>
              )}
              <div className="mt-3 flex flex-wrap items-start gap-3">
                {(viewing.photoPath || viewing.profilePdfPath) && (
                  <PrivateFileLink
                    path={seniorFileUrl(
                      viewing.id,
                      "photo",
                      (viewing.photoPath || viewing.profilePdfPath)!,
                    )}
                    className="flex w-20 flex-col gap-2 text-xs font-semibold"
                  >
                    <DocumentPreview
                      storedPath={(viewing.photoPath || viewing.profilePdfPath)!}
                      path={seniorFileUrl(
                        viewing.id,
                        "photo",
                        (viewing.photoPath || viewing.profilePdfPath)!,
                      )}
                      alt={`${viewing.name} profile`}
                      className="h-20 w-20 rounded-lg border border-border/60 object-cover"
                    />
                    <span>Profile photo</span>
                  </PrivateFileLink>
                )}
                {viewing.idDocumentPath && !viewing.validIdPath && (
                  <PrivateFileLink
                    path={seniorFileUrl(viewing.id, "id_document", viewing.idDocumentPath)}
                    className="flex w-20 flex-col gap-2 text-xs font-semibold"
                  >
                    <DocumentPreview
                      storedPath={viewing.idDocumentPath}
                      path={seniorFileUrl(viewing.id, "id_document", viewing.idDocumentPath)}
                      alt="Valid ID"
                      className="h-20 w-20 rounded-lg border border-border/60 object-cover"
                    />
                    <span>Valid ID</span>
                  </PrivateFileLink>
                )}
                {(viewing.validIdPaths ?? (viewing.validIdPath ? [viewing.validIdPath] : [])).map(
                  (path, index) => (
                    <PrivateFileLink
                      key={path}
                      path={seniorFileUrl(viewing.id, "valid_id", path)}
                      className="flex w-20 flex-col gap-2 text-xs font-semibold"
                    >
                      <DocumentPreview
                        storedPath={path}
                        path={seniorFileUrl(viewing.id, "valid_id", path)}
                        alt="Valid ID"
                        className="h-20 w-20 rounded-lg border border-border/60 object-cover"
                      />
                      <span>Valid ID {index + 1}</span>
                    </PrivateFileLink>
                  ),
                )}
                {viewing.birthCertificatePath && (
                  <PrivateFileLink
                    path={seniorFileUrl(
                      viewing.id,
                      "birth_certificate",
                      viewing.birthCertificatePath,
                    )}
                    className="flex w-20 flex-col gap-2 text-xs font-semibold"
                  >
                    <DocumentPreview
                      storedPath={viewing.birthCertificatePath}
                      path={seniorFileUrl(
                        viewing.id,
                        "birth_certificate",
                        viewing.birthCertificatePath,
                      )}
                      alt="Birth Certificate"
                      className="h-20 w-20 rounded-lg border border-border/60 object-cover"
                    />
                    <span>Birth Certificate</span>
                  </PrivateFileLink>
                )}
                {!viewing.birthCertificatePath && (
                  <span className="rounded-lg border border-dashed border-border px-3 py-3 text-xs text-muted-foreground">
                    Birth Certificate not uploaded
                  </span>
                )}
              </div>
            </div>
          )}
          {viewing && viewingArchive && (
            <button
              type="button"
              onClick={async () => {
                setDownloadingReport(true);
                try {
                  const saved = await downloadArchivedSeniorReport(viewing, {
                    archivedAt: viewingArchive.at,
                    archivedBy: viewingArchive.by,
                    generatedBy: currentUser?.name ?? null,
                  });
                  if (saved) toast.success("Archived record report saved.");
                } catch (reason) {
                  console.error(reason);
                  toast.error(
                    reason instanceof Error && reason.message
                      ? reason.message
                      : "Unable to download the report.",
                  );
                } finally {
                  setDownloadingReport(false);
                }
              }}
              disabled={downloadingReport}
              className={`${primaryButtonClass} mt-3 h-12 w-full disabled:opacity-70`}
            >
              {downloadingReport ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" /> Preparing Report...
                </>
              ) : (
                <>
                  <FileText className="h-4 w-4" /> Download Report
                </>
              )}
            </button>
          )}
          {viewing && !viewingArchive && (
            <button
              type="button"
              onClick={async () => {
                setDownloadingForm(true);
                try {
                  const nameParts = viewing.name.split(" ");
                  const saved = await downloadRegistrationForm({
                    ...viewing,
                    firstName: nameParts[0] ?? "",
                    middleName: nameParts.slice(1, -1).join(" "),
                    lastName: nameParts.at(-1) ?? "",
                    status: viewing.status,
                  });
                  if (saved) toast.success("Registration form saved.");
                } catch (reason) {
                  console.error(reason);
                  toast.error(
                    reason instanceof Error && reason.message
                      ? reason.message
                      : "Unable to download the registration form.",
                  );
                } finally {
                  setDownloadingForm(false);
                }
              }}
              disabled={downloadingForm}
              className={`${primaryButtonClass} mt-3 h-12 w-full disabled:opacity-70`}
            >
              {downloadingForm ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" /> Preparing Registration Form...
                </>
              ) : (
                <>
                  <Download className="h-4 w-4" /> Download Registration Form
                </>
              )}
            </button>
          )}
          {reviewRequest && (
            <section className="mt-4 space-y-4 border-t border-border/60 pt-5">
              <h3 className="font-semibold">Review submitted changes</h3>
              <p className="text-sm text-muted-foreground">
                Requested by {reviewRequest.requester?.name ?? "BSCA"}. The details above show the
                submitted version of the record.
              </p>
              <dl className="space-y-3 text-sm">
                {changedFields(reviewRequest).map(([field, current, next]) => (
                  <div key={field}>
                    <dt className="font-semibold">{field}</dt>
                    <dd className="break-words text-muted-foreground">Current: {current}</dd>
                    <dd className="break-words">Submitted: {next}</dd>
                  </div>
                ))}
              </dl>
              {decliningRequest && (
                <div>
                  <label htmlFor="edit-decline-reason" className="text-sm font-semibold">
                    Reason for declining *
                  </label>
                  <textarea
                    id="edit-decline-reason"
                    value={declineReason}
                    onChange={(event) => setDeclineReason(event.target.value)}
                    maxLength={500}
                    rows={3}
                    required
                    autoFocus
                    disabled={reviewingRequestId !== null}
                    placeholder="Explain what needs to be corrected."
                    className={`${fieldClass} mt-2 h-auto w-full py-2`}
                  />
                </div>
              )}
              <div className="flex justify-end gap-2">
                {decliningRequest ? (
                  <>
                    <button
                      type="button"
                      className={secondaryButtonClass}
                      disabled={reviewingRequestId !== null}
                      onClick={() => setDecliningRequest(false)}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className={primaryButtonClass}
                      disabled={reviewingRequestId !== null || !declineReason.trim()}
                      onClick={() => void reviewEditRequest(reviewRequest, "declined")}
                    >
                      {reviewingRequestId !== null ? "Saving..." : "Confirm decline"}
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className={`${secondaryButtonClass} text-destructive`}
                      disabled={reviewingRequestId !== null}
                      onClick={() => setDecliningRequest(true)}
                    >
                      <X className="h-4 w-4" /> Decline
                    </button>
                    <button
                      type="button"
                      className={primaryButtonClass}
                      disabled={reviewingRequestId !== null}
                      onClick={() => void reviewEditRequest(reviewRequest, "approved")}
                    >
                      <Check className="h-4 w-4" />{" "}
                      {reviewingRequestId !== null ? "Saving..." : "Approve"}
                    </button>
                  </>
                )}
              </div>
            </section>
          )}
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Archive this senior record?</AlertDialogTitle>
            <AlertDialogDescription>
              {deleting?.name} ({deleting?.id}) will move to the archive and leave the registry
              list. All of the record&apos;s information is kept, and it can be restored from the
              archive.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (!deleting) return;
                const record = deleting;
                setDeleting(null);
                deleteSenior(record.id)
                  .then(() => toast.success(`${record.name}'s record was archived.`))
                  .catch((reason: unknown) =>
                    toast.error(
                      reason instanceof Error ? reason.message : "Unable to archive the record.",
                    ),
                  );
              }}
            >
              Archive record
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog
        open={submittedEditName !== null}
        onOpenChange={(open) => !open && setSubmittedEditName(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Waiting for Head approval</AlertDialogTitle>
            <AlertDialogDescription>
              Your changes for {submittedEditName} are now shown in the record and are waiting for
              Head approval. They will become final once the Head approves your request.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogAction>OK</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {confirmDialog}
    </AppShell>
  );
}
