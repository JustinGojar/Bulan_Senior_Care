import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { localDateInputValue } from "@/lib/local-date";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { PhotoEditorDialog } from "@/components/PhotoEditorDialog";
import { UploadPreview } from "@/components/UploadPreview";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { clearFieldById, flagFieldById, flagFieldsById } from "@/lib/form-validation";
import { primaryButtonClass, secondaryButtonClass } from "@/components/design-kit";
import { PrivacyConsentDialog } from "@/components/PrivacyConsentDialog";
import { SearchableSelect } from "@/components/SearchableSelect";
import { PrivateFileLink } from "@/components/PrivateFile";
import { seniorFileUrl, duplicateCheckSenior } from "@/lib/api";
import {
  BARANGAYS,
  INACTIVE_REASONS,
  benefitForAge,
  benefitsFor,
  type Senior,
} from "@/lib/osca-data";
import type { SeniorDraft } from "@/lib/use-seniors";

const EMPTY: SeniorDraft = {
  name: "",
  birthdate: "",
  firstName: "",
  middleName: "",
  lastName: "",
  age: 0,
  barangay: BARANGAYS[0]!,
  address: "",
  contact: "",
  placeOfBirth: "",
  civilStatus: "",
  educationalAttainment: "",
  otherSkills: "",
  familyComposition: "",
  associationName: "",
  associationAddress: "",
  associationMembershipDate: "",
  associationPosition: "",
  benefit: "Social Pension",
  status: "Pending",
};

const CIVIL_STATUSES = ["Single", "Married", "Widowed", "Separated", "Annulled"];

const EDUCATIONAL_ATTAINMENTS = [
  "No formal education",
  "Elementary undergraduate",
  "Elementary graduate",
  "High school undergraduate",
  "High school graduate",
  "Senior high school undergraduate",
  "Senior high school graduate",
  "Vocational / Technical graduate",
  "College undergraduate",
  "College graduate",
  "Postgraduate",
];

const ASSOCIATION_POSITIONS = ["President", "Secretary", "Treasurer", "PIO", "Auditor", "Member"];

const RELATIONSHIPS = [
  "Spouse",
  "Son",
  "Daughter",
  "Grandson",
  "Granddaughter",
  "Son-in-law",
  "Daughter-in-law",
  "Brother",
  "Sister",
  "Nephew",
  "Niece",
  "Guardian",
  "Other relative",
];

// Matches the four family rows printed on the registration form PDF.
const FAMILY_ROWS = 4;
type FamilyRow = [string, string, string, string, string];

// Stored as one "Name | Relationship | Age | Status | Occupation" line per member.
function parseFamilyRows(value: string): FamilyRow[] {
  const rows = value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, FAMILY_ROWS)
    .map((line) => {
      const cells = line.split("|").map((cell) => cell.trim());
      return Array.from({ length: 5 }, (_, i) => cells[i] ?? "") as FamilyRow;
    });
  while (rows.length < FAMILY_ROWS) rows.push(["", "", "", "", ""]);
  return rows;
}

function serializeFamilyRows(rows: FamilyRow[]) {
  return rows
    .filter((row) => row.some((cell) => cell.trim()))
    .map((row) => row.map((cell) => cell.trim()).join(" | "))
    .join("\n");
}

function FamilySelect({
  id,
  label,
  options,
  value,
  onChange,
}: {
  id: string;
  label: string;
  options: string[];
  value: string;
  onChange: (value: string) => void;
}) {
  // Keep older free-text values selectable so editing doesn't blank them.
  const all = value && !options.includes(value) ? [...options, value] : options;
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger id={id} aria-label={label} className="h-9 w-full px-3">
        <SelectValue placeholder="Select" />
      </SelectTrigger>
      <SelectContent>
        {all.map((option) => (
          <SelectItem key={option} value={option}>
            {option}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

const familyCellId = (row: number, cell: number) => `senior-family-${row}-${cell}`;

// Every field except middle name must be filled before the form can be submitted.
// Listed in form order so the first missing field gets focus.
const REQUIRED_FIELDS: Array<{ key: string; id: string; message: string }> = [
  { key: "lastName", id: "senior-last-name", message: "Surname is required." },
  { key: "firstName", id: "senior-first-name", message: "First name is required." },
  { key: "placeOfBirth", id: "senior-place-of-birth", message: "Place of birth is required." },
  { key: "birthdate", id: "senior-birthdate", message: "Date of birth is required." },
  { key: "sex", id: "senior-sex", message: "Choose sex." },
  { key: "civilStatus", id: "senior-civil-status", message: "Choose civil status." },
  { key: "contact", id: "senior-contact", message: "Contact number is required." },
  { key: "address", id: "senior-address", message: "House number and street are required." },
  { key: "barangay", id: "senior-barangay", message: "Choose a barangay." },
  {
    key: "educationalAttainment",
    id: "senior-educational-attainment",
    message: "Educational attainment is required.",
  },
  { key: "otherSkills", id: "senior-other-skills", message: "Other skills are required." },
  {
    key: "familyComposition",
    id: familyCellId(0, 0),
    message: "Add at least one family member.",
  },
  {
    key: "associationName",
    id: "senior-association-name",
    message: "Name of association is required.",
  },
  {
    key: "associationAddress",
    id: "senior-association-address",
    message: "Choose the address of association.",
  },
  {
    key: "associationMembershipDate",
    id: "senior-membership-date",
    message: "Date of membership is required.",
  },
  {
    key: "associationPosition",
    id: "senior-association-position",
    message: "Position is required.",
  },
  { key: "profilePhoto", id: "senior-profile-photo", message: "Attach a profile picture." },
  { key: "validId", id: "senior-valid-id", message: "Attach a valid ID." },
  {
    key: "birthCertificate",
    id: "senior-birth-certificate",
    message: "Attach a birth certificate.",
  },
];
const FIELD_IDS: Record<string, string> = Object.fromEntries(
  REQUIRED_FIELDS.map(({ key, id }) => [key, id]),
);

// The input holds only the 10 digits after the fixed +63 prefix.
const PH_MOBILE = /^9\d{9}$/;

// Records may be stored as "0917-123-4567" or "+639171234567"; keep the digits after +63 / 0.
function toPhMobile(contact: string) {
  const digits = contact.replace(/\D/g, "");
  if (digits.startsWith("63")) return digits.slice(2, 12);
  if (digits.startsWith("0")) return digits.slice(1, 11);
  return digits.slice(0, 10);
}

// The barangay part of an address. Also the association address fallback when the
// registering account has no address on file.
function associationAddressFor(barangay: string) {
  return `Brgy. ${barangay}, Bulan, Sorsogon`;
}

// The form only edits the house number and street; the barangay suffix is added on save.
function streetFromAddress(address: string, barangay: string) {
  const suffix = `, ${associationAddressFor(barangay)}`;
  return address.endsWith(suffix) ? address.slice(0, -suffix.length) : address;
}

function ageFromBirthdate(birthdate: string) {
  const date = new Date(`${birthdate}T00:00:00`);
  if (Number.isNaN(date.getTime())) return 0;
  const today = new Date();
  let age = today.getFullYear() - date.getFullYear();
  if (
    today.getMonth() < date.getMonth() ||
    (today.getMonth() === date.getMonth() && today.getDate() < date.getDate())
  )
    age -= 1;
  return age;
}

export function SeniorFormDialog({
  open,
  onOpenChange,
  senior,
  isPresident,
  presidentBarangay,
  registrarAddress,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  senior?: Senior | null;
  isPresident?: boolean;
  presidentBarangay?: string | undefined;
  /** Address on the registering president/BSCA account; becomes the association address. */
  registrarAddress?: string | undefined;
  /** Saves the record; a rejection (e.g. a possible duplicate) keeps the form open. */
  onSubmit: (draft: SeniorDraft) => void | Promise<void>;
}) {
  const [draft, setDraft] = useState<SeniorDraft>(EMPTY);
  const [validIds, setValidIds] = useState<File[]>([]);
  const [birthCertificate, setBirthCertificate] = useState<File | null>(null);
  const [photoToEdit, setPhotoToEdit] = useState<File | null>(null);
  const [photoPreview, setPhotoPreview] = useState<string | null>(null);
  const [profilePhoto, setProfilePhoto] = useState<File | null>(null);
  const [familyRows, setFamilyRows] = useState<FamilyRow[]>(() => parseFamilyRows(""));
  const [privacyConsent, setPrivacyConsent] = useState(false);
  const [consentOpen, setConsentOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  // Why the server refused to save, e.g. a possible duplicate; shown above the buttons.
  const [submitError, setSubmitError] = useState<string | null>(null);
  // Real-time duplicate notice while inputting data; cleared as the user edits or clears fields.
  const [duplicateWarning, setDuplicateWarning] = useState<string | null>(null);
  const [duplicateCheckError, setDuplicateCheckError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setSubmitError(null);
    setDuplicateWarning(null);
    setFamilyRows(parseFamilyRows(senior?.familyComposition ?? ""));
    setValidIds([]);
    setPhotoToEdit(null);
    setBirthCertificate(null);
    setProfilePhoto(null);
    setPrivacyConsent(false);
    setDraft(
      senior
        ? {
            name: senior.name,
            birthdate: senior.birthdate ?? "",
            firstName: senior.firstName ?? senior.name.split(" ")[0] ?? "",
            middleName: senior.middleName ?? senior.name.split(" ").slice(1, -1).join(" "),
            lastName: senior.lastName ?? senior.name.split(" ").at(-1) ?? "",
            age: senior.birthdate ? ageFromBirthdate(senior.birthdate) : 0,
            barangay: senior.barangay,
            address: streetFromAddress(senior.address, senior.barangay),
            contact: toPhMobile(senior.contact),
            placeOfBirth: senior.placeOfBirth ?? "",
            ...(senior.sex ? { sex: senior.sex } : {}),
            civilStatus: senior.civilStatus ?? "",
            educationalAttainment: senior.educationalAttainment ?? "",
            otherSkills: senior.otherSkills ?? "",
            familyComposition: senior.familyComposition ?? "",
            associationName: senior.associationName ?? "",
            associationAddress: senior.associationAddress ?? "",
            associationMembershipDate: senior.associationMembershipDate ?? "",
            associationPosition: senior.associationPosition ?? "",
            benefit: senior.benefit,
            status: senior.status,
            inactiveReason: senior.inactiveReason ?? "",
            inactiveRemarks: senior.inactiveRemarks ?? "",
            dateOfDeath: senior.deceased?.dateOfDeath ?? "",
            deathCertificate: null,
          }
        : presidentBarangay
          ? { ...EMPTY, barangay: presidentBarangay }
          : EMPTY,
    );
  }, [open, senior, presidentBarangay]);

  // Check only when all matching fields are present, and debounce typing to avoid excess requests.
  useEffect(() => {
    if (!open) return;
    const lastName = draft.lastName?.trim() ?? "";
    const firstName = draft.firstName?.trim() ?? "";
    const birthdate = draft.birthdate ?? "";
    if (!lastName || !firstName || !birthdate) {
      setDuplicateWarning(null);
      setDuplicateCheckError(null);
      return;
    }
    let cancelled = false;
    setDuplicateCheckError(null);
    const timer = window.setTimeout(() => {
      duplicateCheckSenior({ first_name: firstName, last_name: lastName, birthdate })
        .then((res) => {
          if (cancelled) return;
          setDuplicateWarning(
            res.duplicate
              ? [
                  res.message || "Possible duplicate registration.",
                  res.osca_id_number && `OSCA ID ${res.osca_id_number}`,
                ]
                  .filter(Boolean)
                  .join(" ")
              : null,
          );
        })
        .catch(() => {
          if (!cancelled)
            setDuplicateCheckError(
              "Duplicate check is unavailable. The record will still be checked when saved.",
            );
        });
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [draft.firstName, draft.lastName, draft.birthdate, open]);

  // Clear the real-time warning when the form closes, so it doesn't stack on the next open.
  useEffect(() => {
    if (!open) {
      setDuplicateWarning(null);
      setDuplicateCheckError(null);
    }
  }, [open]);

  useEffect(() => {
    const preview = profilePhoto ? URL.createObjectURL(profilePhoto) : null;
    setPhotoPreview(preview);
    return () => {
      if (preview) URL.revokeObjectURL(preview);
    };
  }, [profilePhoto]);

  const set = <K extends keyof SeniorDraft>(key: K, value: SeniorDraft[K]) => {
    setDraft((d) => ({ ...d, [key]: value }));
    // Dropdowns fire no input event, so clear their inline error here.
    const id = FIELD_IDS[key];
    if (id) clearFieldById(id);
  };

  function setFamilyCell(rowIndex: number, cellIndex: number, value: string) {
    const rows = familyRows.map((row, i) =>
      i === rowIndex ? (row.map((cell, j) => (j === cellIndex ? value : cell)) as FamilyRow) : row,
    );
    setFamilyRows(rows);
    set("familyComposition", serializeFamilyRows(rows));
    clearFieldById(familyCellId(rowIndex, cellIndex));
  }

  // Existing records keep the address set when they were registered; new ones use the
  // registering account's address.
  // Presidents get a locked address; Admin and Head pick one from the barangay list.
  const associationAddress = isPresident
    ? senior?.associationAddress?.trim() ||
      registrarAddress?.trim() ||
      associationAddressFor(draft.barangay)
    : (draft.associationAddress ?? "");
  const associationAddressOptions = BARANGAYS.map(associationAddressFor);
  if (associationAddress && !associationAddressOptions.includes(associationAddress))
    associationAddressOptions.push(associationAddress);

  async function submit() {
    if (saving) return;
    setSubmitError(null);
    const values: Record<string, unknown> = {
      ...draft,
      associationAddress,
      profilePhoto: senior ? true : profilePhoto,
      validId: senior ? true : validIds.length > 0,
      birthCertificate: senior ? true : birthCertificate,
    };
    const errors: Array<[string, string]> = REQUIRED_FIELDS.filter(({ key }) => {
      const value = values[key];
      return value instanceof File ? false : !String(value ?? "").trim();
    }).map(({ id, message }) => [id, message]);
    // A started family row must have every column filled.
    familyRows.forEach((row, rowIndex) => {
      if (!row.some((cell) => cell.trim())) return;
      const emptyCell = row.findIndex((cell) => !cell.trim());
      if (emptyCell !== -1)
        errors.push([
          familyCellId(rowIndex, emptyCell),
          `Complete all columns for family member ${rowIndex + 1}.`,
        ]);
    });
    if (!senior && !privacyConsent)
      errors.push([
        "senior-privacy-consent",
        "The senior must agree to the Data Privacy Consent before registering.",
      ]);
    if (senior && draft.status === "Inactive") {
      if (!draft.inactiveReason)
        errors.push(["senior-inactive-reason", "Choose the reason the senior is inactive."]);
      if (draft.inactiveReason === "deceased") {
        if (!draft.dateOfDeath) errors.push(["senior-date-of-death", "Enter the date of death."]);
        if (!draft.deathCertificate && !senior.deceased?.certificatePath)
          errors.push(["senior-death-certificate", "Attach the death certificate."]);
      }
      if (draft.inactiveReason === "other" && !draft.inactiveRemarks?.trim())
        errors.push(["senior-inactive-remarks", "Describe the reason in the remarks."]);
    }
    if (errors.length > 0) return flagFieldsById(errors);
    const age = ageFromBirthdate(draft.birthdate ?? "");
    if (age < 60 || age > 130)
      return flagFieldById(
        "senior-birthdate",
        "Age must be 60 or older to qualify for OSCA benefits.",
      );
    if (!PH_MOBILE.test(draft.contact))
      return flagFieldById("senior-contact", "Enter 10 digits after +63, starting with 9.");
    setSaving(true);
    try {
      await onSubmit({
        ...draft,
        age,
        benefit: benefitForAge(age),
        name: [draft.firstName, draft.middleName, draft.lastName].filter(Boolean).join(" ").trim(),
        firstName: (draft.firstName ?? "").trim(),
        middleName: draft.middleName?.trim() ?? "",
        lastName: (draft.lastName ?? "").trim(),
        contact: `+63${draft.contact}`,
        address: `${draft.address.trim()}, ${associationAddressFor(draft.barangay)}`,
        associationAddress,
        validIds,
        birthCertificate,
        profilePhoto,
        privacyConsent: !senior && privacyConsent,
      });
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "Unable to save the record.";
      setSubmitError(message);
      if (/duplicate/i.test(message)) {
        flagFieldsById([
          ["senior-last-name", message],
          ["senior-first-name", message],
          ["senior-birthdate", message],
        ]);
      }
      return;
    } finally {
      setSaving(false);
    }
    onOpenChange(false);
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !saving && onOpenChange(next)}>
      <DialogContent className="max-h-[calc(100vh-2rem)] overflow-y-auto sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle className="font-display">
            {senior ? "Edit senior record" : "Register senior"}
          </DialogTitle>
          <DialogDescription>
            {senior
              ? isPresident
                ? `Update the OSCA profile for ${senior.name}. Changes will be sent to the Head for approval.`
                : `Update the OSCA profile for ${senior.name}.`
              : "Add a new senior citizen to the Bulan OSCA registry."}
          </DialogDescription>
        </DialogHeader>

        <div className="min-w-0 space-y-6">
          <section className="rounded-lg border border-border/60 bg-background/40 p-4 sm:p-5">
            <p className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
              Personal information
            </p>
            <div className="mt-4 grid gap-4 sm:grid-cols-3">
              <div>
                <Label htmlFor="senior-last-name">Surname *</Label>
                <Input
                  id="senior-last-name"
                  value={draft.lastName ?? ""}
                  onChange={(e) => set("lastName", e.target.value)}
                  placeholder="Santos"
                  className="mt-1.5"
                />
              </div>
              <div>
                <Label htmlFor="senior-first-name">First name *</Label>
                <Input
                  id="senior-first-name"
                  value={draft.firstName ?? ""}
                  onChange={(e) => set("firstName", e.target.value)}
                  placeholder="Maria"
                  className="mt-1.5"
                />
              </div>
              <div>
                <Label htmlFor="senior-middle-name">Middle name</Label>
                <Input
                  id="senior-middle-name"
                  value={draft.middleName ?? ""}
                  onChange={(e) => set("middleName", e.target.value)}
                  placeholder="Luz"
                  className="mt-1.5"
                />
              </div>
              <div>
                <Label htmlFor="senior-place-of-birth">Place of birth *</Label>
                <Input
                  id="senior-place-of-birth"
                  value={draft.placeOfBirth ?? ""}
                  onChange={(e) => set("placeOfBirth", e.target.value)}
                  placeholder="Municipality, province"
                  className="mt-1.5"
                />
              </div>
              <div>
                <Label htmlFor="senior-birthdate">Date of birth *</Label>
                <Input
                  id="senior-birthdate"
                  type="date"
                  value={draft.birthdate ?? ""}
                  onChange={(e) => {
                    const birthdate = e.target.value;
                    const age = ageFromBirthdate(birthdate);
                    setDraft((d) => ({ ...d, birthdate, age, benefit: benefitForAge(age) }));
                  }}
                  className="mt-1.5"
                />
              </div>
              <div>
                <Label>Age</Label>
                <p
                  aria-live="polite"
                  className="mt-1.5 flex h-9 cursor-not-allowed items-center rounded-lg border border-input bg-muted px-3 text-sm font-medium text-foreground select-none"
                >
                  {draft.birthdate ? (
                    `${draft.age} years old`
                  ) : (
                    <span className="font-normal text-muted-foreground">
                      Based on date of birth
                    </span>
                  )}
                </p>
              </div>
              <div>
                <Label htmlFor="senior-sex">Sex *</Label>
                <Select
                  value={draft.sex ?? ""}
                  onValueChange={(value) => set("sex", value as "male" | "female")}
                >
                  <SelectTrigger id="senior-sex" className="mt-1.5 h-9 px-3">
                    <SelectValue placeholder="Select sex" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="female">Female</SelectItem>
                    <SelectItem value="male">Male</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label htmlFor="senior-civil-status">Civil status *</Label>
                <Select
                  value={draft.civilStatus ?? ""}
                  onValueChange={(value) => set("civilStatus", value)}
                >
                  <SelectTrigger id="senior-civil-status" className="mt-1.5 h-9 px-3">
                    <SelectValue placeholder="Select civil status" />
                  </SelectTrigger>
                  <SelectContent>
                    {/* Keep older free-text values selectable so editing doesn't blank them. */}
                    {[
                      ...CIVIL_STATUSES,
                      ...(draft.civilStatus && !CIVIL_STATUSES.includes(draft.civilStatus)
                        ? [draft.civilStatus]
                        : []),
                    ].map((status) => (
                      <SelectItem key={status} value={status}>
                        {status}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label htmlFor="senior-contact">Contact number *</Label>
                <div className="relative mt-1.5">
                  <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-muted-foreground">
                    +63
                  </span>
                  <Input
                    id="senior-contact"
                    type="tel"
                    inputMode="numeric"
                    maxLength={10}
                    value={draft.contact}
                    onChange={(e) => set("contact", e.target.value.replace(/\D/g, "").slice(0, 10))}
                    className="pl-11"
                  />
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  10 digits after +63, starting with 9.
                </p>
              </div>
            </div>
          </section>

          <section className="rounded-lg border border-border/60 bg-background/40 p-4 sm:p-5">
            <p className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
              Residence and eligibility
            </p>
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <Label htmlFor="senior-address">Complete address *</Label>
                <div className="relative mt-1.5 flex flex-col gap-2 sm:flex-row">
                  <Input
                    id="senior-address"
                    value={draft.address}
                    onChange={(e) => set("address", e.target.value)}
                    placeholder="House number and street"
                    className="sm:flex-1"
                  />
                  <p className="flex min-h-9 cursor-not-allowed items-center rounded-lg border border-input bg-muted px-3 py-1.5 text-sm font-medium text-foreground select-none sm:whitespace-nowrap">
                    {associationAddressFor(draft.barangay)}
                  </p>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  Type the house number and street only. The barangay follows the selected barangay.
                </p>
              </div>
              <div>
                <Label htmlFor="senior-barangay">Barangay *</Label>
                <SearchableSelect
                  id="senior-barangay"
                  label="Barangay"
                  value={draft.barangay}
                  onChange={(v) => set("barangay", v)}
                  disabled={!!presidentBarangay}
                  placeholder="Select a barangay"
                  className="mt-1.5 h-9 px-3"
                  options={BARANGAYS.map((barangay) => ({ value: barangay, label: barangay }))}
                />
              </div>

              <div>
                <Label>Benefits</Label>
                <p
                  aria-live="polite"
                  className="mt-1.5 flex min-h-9 cursor-not-allowed flex-wrap items-center gap-1.5 rounded-lg border border-input bg-muted px-3 py-1.5 text-sm font-medium text-foreground select-none"
                >
                  {draft.birthdate ? (
                    benefitsFor(benefitForAge(draft.age)).map((benefit) => (
                      <span
                        key={benefit}
                        className="rounded-md border border-border bg-card px-2 py-0.5 text-xs font-semibold"
                      >
                        {benefit}
                      </span>
                    ))
                  ) : (
                    <span className="font-normal text-muted-foreground">
                      Based on date of birth
                    </span>
                  )}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  Everyone gets Social Pension. Also at age 80 or 85: Octogenarian · 90 or 95:
                  Nonagenarian · 100: Centenarian
                </p>
              </div>
            </div>
          </section>

          <section className="rounded-lg border border-border/60 bg-background/40 p-4 sm:p-5">
            <p className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
              Education, skills, and family
            </p>
            <div className="mt-4 space-y-4">
              <div>
                <Label htmlFor="senior-educational-attainment">Educational attainment *</Label>
                <Select
                  value={draft.educationalAttainment ?? ""}
                  onValueChange={(value) => set("educationalAttainment", value)}
                >
                  <SelectTrigger id="senior-educational-attainment" className="mt-1.5 w-full">
                    <SelectValue placeholder="Select highest educational attainment" />
                  </SelectTrigger>
                  <SelectContent>
                    {draft.educationalAttainment &&
                      !EDUCATIONAL_ATTAINMENTS.includes(draft.educationalAttainment) && (
                        <SelectItem value={draft.educationalAttainment}>
                          {draft.educationalAttainment}
                        </SelectItem>
                      )}
                    {EDUCATIONAL_ATTAINMENTS.map((attainment) => (
                      <SelectItem key={attainment} value={attainment}>
                        {attainment}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label htmlFor="senior-other-skills">Other skills *</Label>
                <Input
                  id="senior-other-skills"
                  value={draft.otherSkills ?? ""}
                  onChange={(event) => set("otherSkills", event.target.value)}
                  placeholder="Livelihood, trade, or other skills"
                  className="mt-1.5"
                />
              </div>
              <div>
                <Label>Family composition *</Label>
                <div className="mt-1.5 overflow-x-auto rounded-lg border border-input">
                  <table className="w-full min-w-160 text-sm">
                    <thead className="bg-muted/50 text-xs font-semibold text-muted-foreground uppercase">
                      <tr>
                        <th className="px-2 py-2 text-left">Name</th>
                        <th className="px-2 py-2 text-left">Relationship</th>
                        <th className="w-20 px-2 py-2 text-left">Age</th>
                        <th className="px-2 py-2 text-left">Status</th>
                        <th className="px-2 py-2 text-left">Occupation</th>
                      </tr>
                    </thead>
                    <tbody>
                      {familyRows.map((row, rowIndex) => (
                        <tr key={rowIndex} className="border-t border-border/60">
                          <td className="p-1.5">
                            <Input
                              id={familyCellId(rowIndex, 0)}
                              aria-label={`Family member ${rowIndex + 1} name`}
                              value={row[0]}
                              onChange={(e) => setFamilyCell(rowIndex, 0, e.target.value)}
                            />
                          </td>
                          <td className="p-1.5">
                            <FamilySelect
                              id={familyCellId(rowIndex, 1)}
                              label={`Family member ${rowIndex + 1} relationship`}
                              options={RELATIONSHIPS}
                              value={row[1]}
                              onChange={(v) => setFamilyCell(rowIndex, 1, v)}
                            />
                          </td>
                          <td className="p-1.5">
                            <Input
                              id={familyCellId(rowIndex, 2)}
                              aria-label={`Family member ${rowIndex + 1} age`}
                              inputMode="numeric"
                              maxLength={3}
                              value={row[2]}
                              onChange={(e) =>
                                setFamilyCell(rowIndex, 2, e.target.value.replace(/\D/g, ""))
                              }
                            />
                          </td>
                          <td className="p-1.5">
                            <FamilySelect
                              id={familyCellId(rowIndex, 3)}
                              label={`Family member ${rowIndex + 1} status`}
                              options={CIVIL_STATUSES}
                              value={row[3]}
                              onChange={(v) => setFamilyCell(rowIndex, 3, v)}
                            />
                          </td>
                          <td className="p-1.5">
                            <Input
                              id={familyCellId(rowIndex, 4)}
                              aria-label={`Family member ${rowIndex + 1} occupation`}
                              value={row[4]}
                              onChange={(e) => setFamilyCell(rowIndex, 4, e.target.value)}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  Add at least one family member. Up to {FAMILY_ROWS} members.
                </p>
              </div>
            </div>
          </section>

          {senior && !isPresident && (
            <div className="sm:col-span-2">
              <Label>Eligibility status</Label>
              <Select
                value={draft.status}
                onValueChange={(v) => set("status", v as Senior["status"])}
              >
                <SelectTrigger className="mt-1.5 h-9 px-3">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="Active">Active</SelectItem>
                  <SelectItem value="Inactive">Inactive</SelectItem>
                </SelectContent>
              </Select>
              {draft.status === "Inactive" && (
                <div className="mt-3 grid gap-4 rounded-lg border border-border/60 bg-background/40 p-4 sm:grid-cols-2">
                  <div className="sm:col-span-2">
                    <Label htmlFor="senior-inactive-reason">Reason for inactive *</Label>
                    <Select
                      value={draft.inactiveReason ?? ""}
                      onValueChange={(value) => {
                        clearFieldById("senior-inactive-reason");
                        set("inactiveReason", value);
                      }}
                    >
                      <SelectTrigger id="senior-inactive-reason" className="mt-1.5 h-9 px-3">
                        <SelectValue placeholder="Select a reason" />
                      </SelectTrigger>
                      <SelectContent>
                        {Object.entries(INACTIVE_REASONS).map(([value, label]) => (
                          <SelectItem key={value} value={value}>
                            {label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  {draft.inactiveReason === "deceased" && (
                    <>
                      <div>
                        <Label htmlFor="senior-date-of-death">Date of death *</Label>
                        <Input
                          id="senior-date-of-death"
                          type="date"
                          value={draft.dateOfDeath ?? ""}
                          min={draft.birthdate}
                          max={localDateInputValue()}
                          onChange={(event) => {
                            clearFieldById("senior-date-of-death");
                            set("dateOfDeath", event.target.value);
                          }}
                          className="mt-1.5"
                        />
                      </div>
                      <div>
                        <Label htmlFor="senior-death-certificate">
                          Death certificate {senior?.deceased?.certificatePath ? "" : "*"}
                        </Label>
                        <Input
                          id="senior-death-certificate"
                          type="file"
                          accept=".pdf,.jpg,.jpeg,.png"
                          onChange={(event) => {
                            clearFieldById("senior-death-certificate");
                            set("deathCertificate", event.target.files?.[0] ?? null);
                          }}
                          className="mt-1.5"
                        />
                        {draft.deathCertificate && <UploadPreview file={draft.deathCertificate} />}
                        {!draft.deathCertificate && senior?.deceased?.certificatePath && (
                          <PrivateFileLink
                            path={seniorFileUrl(
                              senior.id,
                              "death_certificate",
                              senior.deceased.certificatePath,
                            )}
                            className="mt-1 inline-block text-xs font-semibold text-primary hover:underline"
                          >
                            View current certificate
                          </PrivateFileLink>
                        )}
                      </div>
                    </>
                  )}
                  <div className="sm:col-span-2">
                    <Label htmlFor="senior-inactive-remarks">
                      Remarks {draft.inactiveReason === "other" ? "*" : "(optional)"}
                    </Label>
                    <textarea
                      id="senior-inactive-remarks"
                      rows={2}
                      maxLength={500}
                      value={draft.inactiveRemarks ?? ""}
                      onChange={(event) => {
                        clearFieldById("senior-inactive-remarks");
                        set("inactiveRemarks", event.target.value);
                      }}
                      placeholder={
                        draft.inactiveReason === "transferred"
                          ? "e.g. Moved to Irosin, Sorsogon"
                          : "Details or document reference"
                      }
                      className="mt-1.5 w-full resize-none rounded-lg border border-input bg-background px-3 py-2 text-sm"
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          <section className="rounded-lg border border-border/60 bg-background/40 p-4 sm:p-5">
            <div className="border-b border-border/60 pb-3">
              <p className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                Membership to Senior Citizen Association
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                Complete the association details shown on the registration form.
              </p>
            </div>
            <div className="mt-4 space-y-4">
              <div>
                <Label htmlFor="senior-association-name">Name of association *</Label>
                <Input
                  id="senior-association-name"
                  value={draft.associationName ?? ""}
                  onChange={(e) => set("associationName", e.target.value)}
                  placeholder="Senior Citizens Association of..."
                  className="mt-1.5"
                />
              </div>
              <div>
                <Label htmlFor="senior-association-address">Address of association *</Label>
                {isPresident ? (
                  <>
                    <p
                      id="senior-association-address"
                      className="mt-1.5 flex h-9 cursor-not-allowed items-center rounded-lg border border-input bg-muted px-3 text-sm font-medium text-foreground select-none"
                    >
                      {associationAddress}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Based on the address of the registering president account.
                    </p>
                  </>
                ) : (
                  <SearchableSelect
                    id="senior-association-address"
                    label="Address of association"
                    value={associationAddress}
                    onChange={(v) => set("associationAddress", v)}
                    placeholder="Select an address"
                    className="mt-1.5 h-9 px-3"
                    options={associationAddressOptions.map((address) => ({
                      value: address,
                      label: address,
                    }))}
                  />
                )}
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <Label htmlFor="senior-membership-date">Date of membership *</Label>
                  <Input
                    id="senior-membership-date"
                    type="date"
                    value={draft.associationMembershipDate ?? ""}
                    onChange={(e) => set("associationMembershipDate", e.target.value)}
                    className="mt-1.5"
                  />
                </div>
                <div>
                  <Label htmlFor="senior-association-position">Position *</Label>
                  <Select
                    value={draft.associationPosition ?? ""}
                    onValueChange={(value) => set("associationPosition", value)}
                  >
                    <SelectTrigger id="senior-association-position" className="mt-1.5 h-9 px-3">
                      <SelectValue placeholder="Select position" />
                    </SelectTrigger>
                    <SelectContent>
                      {/* Keep older free-text values selectable so editing doesn't blank them. */}
                      {[
                        ...ASSOCIATION_POSITIONS,
                        ...(draft.associationPosition &&
                        !ASSOCIATION_POSITIONS.includes(draft.associationPosition)
                          ? [draft.associationPosition]
                          : []),
                      ].map((position) => (
                        <SelectItem key={position} value={position}>
                          {position}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </div>
          </section>

          <section className="rounded-lg border border-border/60 bg-background/40 p-4 sm:p-5">
            <p className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
              Documents and photo
            </p>
            <div className="mt-4 grid grid-cols-1 gap-4">
              <div>
                <Label htmlFor="senior-profile-photo">Profile Picture{!senior && " *"}</Label>
                <Input
                  id="senior-profile-photo"
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (!file) return;
                    if (
                      !["image/jpeg", "image/png", "image/webp"].includes(file.type) ||
                      file.size > 2 * 1024 * 1024
                    ) {
                      flagFieldById(
                        "senior-profile-photo",
                        "Choose a JPG, PNG or WebP photo up to 2 MB.",
                      );
                      return;
                    }
                    clearFieldById("senior-profile-photo");
                    setPhotoToEdit(file);
                  }}
                  className="mt-1.5 cursor-pointer"
                />
              </div>

              {photoPreview && (
                <div className="flex items-center gap-3">
                  <a
                    href={photoPreview}
                    target="_blank"
                    rel="noreferrer"
                    aria-label="Open profile picture preview"
                  >
                    <img
                      src={photoPreview}
                      alt="Profile picture preview"
                      className="h-24 w-24 rounded-lg border border-border object-cover"
                    />
                  </a>
                  <button
                    type="button"
                    className={secondaryButtonClass}
                    onClick={() => setPhotoToEdit(profilePhoto)}
                  >
                    Edit picture
                  </button>
                </div>
              )}
              <div>
                <Label htmlFor="senior-valid-id">Valid IDs{!senior && " *"}</Label>
                <Input
                  id="senior-valid-id"
                  type="file"
                  accept=".pdf,.jpg,.jpeg,.png"
                  multiple
                  onChange={(event) => {
                    const files = Array.from(event.target.files ?? []);
                    event.target.value = "";
                    if (
                      files.some(
                        (file) =>
                          !/\.(pdf|jpe?g|png)$/i.test(file.name) || file.size > 5 * 1024 * 1024,
                      ) ||
                      validIds.length + files.length > 10
                    ) {
                      flagFieldById(
                        "senior-valid-id",
                        "Choose up to 10 PDF, JPG or PNG files, up to 5 MB each.",
                      );
                      return;
                    }
                    clearFieldById("senior-valid-id");
                    setValidIds((current) => [...current, ...files]);
                  }}
                  className="mt-1.5 cursor-pointer"
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  Select one or more IDs, including front and back. Up to 10 files, 5 MB each.
                </p>
                <ul className="mt-2 grid grid-cols-1 gap-4 sm:grid-cols-2">
                  {validIds.map((file, index) => (
                    <li
                      key={`${file.name}-${index}`}
                      className="relative min-w-0 rounded-lg border border-border/60 p-3 pt-9 text-sm"
                    >
                      <div className="min-w-0 flex-1">
                        <UploadPreview file={file} />
                      </div>
                      <button
                        type="button"
                        className="absolute top-1 right-1 inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        aria-label={`Remove ${file.name}`}
                        title={`Remove ${file.name}`}
                        onClick={() =>
                          setValidIds((current) => current.filter((_, i) => i !== index))
                        }
                      >
                        <X className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
                {!validIds.length &&
                  (senior?.validIdPaths ?? (senior?.validIdPath ? [senior.validIdPath] : [])).map(
                    (path, index) => (
                      <PrivateFileLink
                        key={path}
                        path={seniorFileUrl(senior!.id, "valid_id", path)}
                        className="mt-2 block text-xs text-muted-foreground"
                      >
                        Current Valid ID {index + 1}
                      </PrivateFileLink>
                    ),
                  )}
              </div>
              <div>
                <Label htmlFor="senior-birth-certificate">Birth certificate{!senior && " *"}</Label>
                <Input
                  id="senior-birth-certificate"
                  type="file"
                  accept=".pdf,.jpg,.jpeg,.png"
                  capture="environment"
                  required={!senior}
                  onChange={(event) => {
                    const file = event.target.files?.[0] ?? null;
                    setBirthCertificate(file);
                  }}
                  className="mt-1.5 cursor-pointer"
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  PDF, JPG, or PNG up to 5 MB each.
                </p>
                {birthCertificate ? (
                  <UploadPreview file={birthCertificate} />
                ) : (
                  senior?.birthCertificatePath && (
                    <PrivateFileLink
                      path={seniorFileUrl(
                        senior.id,
                        "birth_certificate",
                        senior.birthCertificatePath,
                      )}
                      className="mt-2 block w-fit"
                    >
                      <span className="text-xs text-muted-foreground">
                        Current Birth Certificate
                      </span>
                    </PrivateFileLink>
                  )
                )}
              </div>
            </div>
          </section>

          <section className="rounded-lg border border-border/60 bg-background/40 p-4 sm:p-5">
            <p className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
              Data privacy consent
            </p>
            {senior ? (
              <p className="mt-3 text-sm text-muted-foreground">
                {senior.privacyConsentAt
                  ? `The senior agreed to the Data Privacy Consent on ${new Date(
                      senior.privacyConsentAt,
                    ).toLocaleDateString("en-PH", { dateStyle: "long" })}.`
                  : "No data privacy consent is on record for this senior."}
              </p>
            ) : (
              <>
                <p className="mt-3 text-sm text-muted-foreground">
                  Read the consent to the senior, or let them read it, before registering them.
                </p>
                <div className="relative mt-4 flex items-start gap-3">
                  <input
                    id="senior-privacy-consent"
                    type="checkbox"
                    checked={privacyConsent}
                    onChange={(event) => {
                      // Checking the box opens the consent; it is ticked once "I agree" is pressed.
                      if (event.target.checked) setConsentOpen(true);
                      else setPrivacyConsent(false);
                    }}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--navy)]"
                  />
                  <label htmlFor="senior-privacy-consent" className="text-sm">
                    The senior, or their authorized representative, agrees to the{" "}
                    <button
                      type="button"
                      onClick={() => setConsentOpen(true)}
                      className="font-semibold text-primary hover:underline"
                    >
                      Data Privacy Consent
                    </button>{" "}
                    *
                  </label>
                </div>
              </>
            )}
          </section>
        </div>

        <PrivacyConsentDialog
          open={consentOpen}
          onOpenChange={setConsentOpen}
          onAccept={() => {
            setPrivacyConsent(true);
            clearFieldById("senior-privacy-consent");
          }}
        />

        {duplicateWarning && (
          <p
            role="alert"
            className="mb-3 rounded-lg border border-yellow-500/40 bg-yellow-500/10 px-4 py-2 text-sm font-semibold text-yellow-700"
          >
            {duplicateWarning}
          </p>
        )}
        {duplicateCheckError && (
          <p
            role="alert"
            className="mb-3 rounded-lg border border-yellow-500/40 bg-yellow-500/10 px-4 py-2 text-sm font-semibold text-yellow-700"
          >
            {duplicateCheckError}
          </p>
        )}
        {submitError && (
          <p
            role="alert"
            className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm font-semibold text-destructive"
          >
            {submitError}
          </p>
        )}
        {saving && (
          <div
            role="status"
            aria-live="polite"
            className="rounded-lg border border-primary/30 bg-primary/5 p-4"
          >
            <p className="text-sm font-semibold">Uploading and saving senior record…</p>
            <p className="mt-1 text-sm text-muted-foreground">
              Please keep this page open. The records will refresh when saving finishes.
            </p>
            <progress
              aria-label="Saving senior record"
              className="mt-3 h-2 w-full accent-primary motion-safe:animate-pulse"
            />
          </div>
        )}
        <DialogFooter>
          <button
            disabled={saving}
            onClick={() => onOpenChange(false)}
            className={secondaryButtonClass}
          >
            Cancel
          </button>
          <button onClick={() => void submit()} disabled={saving} className={primaryButtonClass}>
            {saving
              ? "Saving..."
              : senior
                ? isPresident
                  ? "Submit edit request"
                  : "Save changes"
                : "Register senior"}
          </button>
        </DialogFooter>
      </DialogContent>
      <PhotoEditorDialog
        file={open ? photoToEdit : null}
        onCancel={() => setPhotoToEdit(null)}
        onApply={(file) => {
          setProfilePhoto(file);
          setPhotoToEdit(null);
          clearFieldById("senior-profile-photo");
        }}
      />
    </Dialog>
  );
}
