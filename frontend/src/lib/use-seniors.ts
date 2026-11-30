import { useCallback, useEffect, useState } from "react";
import { apiFetch, getStoredUser, submitSeniorEditRequest, type ApiSenior } from "./api";
import {
  BENEFIT_PROGRAMS,
  benefitForAge,
  claimMessage,
  findNewEligibilityFlags,
  type EligibilityFlag,
  type Senior,
} from "./osca-data";
import { PRIVACY_CONSENT_VERSION } from "./terms";

type SeniorResponse = { data: ApiSenior[]; total?: number; meta?: { total?: number } };
type PaginatedSeniorsResponse = SeniorResponse & { current_page: number; last_page: number };
type SeniorSummaryResponse = { total: number; active: number; pending: number; inactive: number };

/** Shown for a senior with no contact number on file. */
const NO_CONTACT = "Not provided";

export type SeniorDraft = Omit<Senior, "id"> & {
  id?: string;
  firstName?: string;
  middleName?: string;
  lastName?: string;
  placeOfBirth?: string;
  sex?: "male" | "female";
  civilStatus?: string;
  educationalAttainment?: string;
  otherSkills?: string;
  familyComposition?: string;
  associationName?: string;
  associationAddress?: string;
  associationMembershipDate?: string;
  associationPosition?: string;
  document?: File | null;
  validId?: File | null;
  validIds?: File[];
  birthCertificate?: File | null;
  profilePhoto?: File | null;
  /** Documentation when the status is set to Inactive. */
  dateOfDeath?: string;
  deathCertificate?: File | null;
  /** The senior agreed to the Data Privacy Consent; sent with new registrations. */
  privacyConsent?: boolean;
};

/** Puts a pending registration "In review", telling the president what to fix in its documents. */
export async function flagSeniorForReview(oscaId: string, note: string): Promise<Senior> {
  return mapSenior(
    await apiFetch<ApiSenior>(`/seniors/${encodeURIComponent(oscaId)}/review`, {
      method: "POST",
      body: JSON.stringify({ note }),
    }),
  );
}

/** The president's corrected documents for a registration in review; this ends the review. */
export async function resubmitSeniorDocuments(
  oscaId: string,
  documents: { validId?: File | null; birthCertificate?: File | null },
): Promise<Senior> {
  const body = new FormData();
  if (documents.validId) body.append("valid_id", documents.validId);
  if (documents.birthCertificate) body.append("birth_certificate", documents.birthCertificate);
  return mapSenior(
    await apiFetch<ApiSenior>(`/seniors/${encodeURIComponent(oscaId)}/documents`, {
      method: "POST",
      body,
    }),
  );
}

/**
 * Loads one senior's milestone flag for the congratulations pop-up. `grantName` comes from the
 * age threshold alert ("... is eligible for Nonagenarian Grant."), so the grant still shows after
 * the senior's birthday has moved past the exact milestone age. Resolves null if none applies.
 */
export async function loadEligibilityFlag(
  oscaId: string,
  grantName?: string,
): Promise<EligibilityFlag | null> {
  const senior = mapSenior(await apiFetch<ApiSenior>(`/seniors/${encodeURIComponent(oscaId)}`));
  if (senior.status !== "Active") return null;
  const program =
    BENEFIT_PROGRAMS.find((item) => item.name === grantName?.trim()) ??
    findNewEligibilityFlags([senior])[0]?.program;
  return program
    ? { senior, program, reason: claimMessage(senior.name, senior.age, program.name) }
    : null;
}

export function mapSenior(senior: ApiSenior): Senior {
  const birthdate = new Date(`${String(senior.birthdate).slice(0, 10)}T00:00:00`);
  const today = new Date();
  const birthdayPassed =
    today.getMonth() > birthdate.getMonth() ||
    (today.getMonth() === birthdate.getMonth() && today.getDate() >= birthdate.getDate());
  // Exact age: milestone grants are given at exact ages, so the birthday must have passed.
  const age = Number.isNaN(birthdate.getTime())
    ? 0
    : Math.max(0, today.getFullYear() - birthdate.getFullYear() - (birthdayPassed ? 0 : 1));
  const fallbackBenefit = benefitForAge(age);
  return {
    id: senior.osca_id_number,
    awaitingHeadApproval: senior.awaiting_head_approval ?? false,
    name: [senior.first_name, senior.middle_name, senior.last_name].filter(Boolean).join(" "),
    lastName: senior.last_name,
    firstName: senior.first_name,
    middleName: senior.middle_name ?? "",
    suffix: senior.suffix ?? "",
    registrationDate: senior.registration_date ? String(senior.registration_date).slice(0, 10) : "",
    birthdate: String(senior.birthdate).slice(0, 10),
    placeOfBirth: senior.place_of_birth ?? "",
    sex: senior.sex ?? "female",
    civilStatus: senior.civil_status ?? "",
    educationalAttainment: senior.educational_attainment ?? "",
    otherSkills: senior.other_skills ?? "",
    familyComposition: senior.family_composition ?? "",
    associationName: senior.association_name ?? "",
    associationAddress: senior.association_address ?? "",
    associationMembershipDate: senior.association_membership_date ?? "",
    associationPosition: senior.association_position ?? "",
    age,
    barangay: senior.barangay?.barangay_name ?? "Unassigned",
    address: senior.address ?? "",
    contact: senior.contact_number ?? NO_CONTACT,
    benefit: senior.benefit?.benefit_name ?? senior.benefits?.[0]?.benefit_name ?? fallbackBenefit,
    status:
      senior.status === "active" ? "Active" : senior.status === "pending" ? "Pending" : "Inactive",
    workbookDetails: senior.workbook_details ?? null,
    profilePdfPath: senior.photo_path?.endsWith(".pdf") ? senior.photo_path : null,
    photoPath: senior.photo_path?.endsWith(".pdf") ? null : (senior.photo_path ?? null),
    idDocumentPath: senior.id_document_path ?? null,
    validIdPath: senior.valid_id_path ?? senior.id_document_path ?? null,
    validIdPaths: senior.valid_id_paths?.length
      ? senior.valid_id_paths
      : [senior.valid_id_path ?? senior.id_document_path].filter((path): path is string =>
          Boolean(path),
        ),
    birthCertificatePath: senior.birth_certificate_path ?? null,
    privacyConsentAt: senior.privacy_consent_at ?? null,
    reviewNote: senior.review_note ?? null,
    inactiveReason: senior.inactive_reason ?? "",
    inactiveRemarks: senior.inactive_remarks ?? "",
    deceased:
      senior.inactive_reason === "deceased"
        ? {
            dateOfDeath: String(senior.date_of_death ?? "").slice(0, 10),
            certificatePath: senior.death_certificate_path ?? null,
            remarks: senior.inactive_remarks ?? "",
            recordedBy: senior.inactivator?.name ?? "",
            recordedAt: senior.inactivated_at ?? "",
          }
        : null,
  };
}

export function useSeniors(
  options: {
    pendingOnly?: boolean;
    excludePending?: boolean;
    page?: number;
    perPage?: number;
    status?: string;
    search?: string;
    barangay?: string;
    benefit?: string;
    /** "latest" or "oldest" by date added; omitted is A–Z by name. */
    sort?: "latest" | "oldest" | "name_desc";
    sex?: "male" | "female";
    /** Age range in whole years, either end optional. */
    ageMin?: number;
    ageMax?: number;
    /** Eligibility Review filter: "awaiting", "in_review" or "not_eligible". */
    review?: string;
  } = {},
) {
  const {
    pendingOnly = false,
    excludePending = false,
    page = 1,
    perPage = 50,
    status,
    search = "",
    barangay = "",
    benefit = "",
    sort,
    sex,
    ageMin,
    ageMax,
    review,
  } = options;
  const [seniors, setSeniors] = useState<Senior[]>([]);
  const [matchingCount, setMatchingCount] = useState(0);
  const [totalCount, setTotalCount] = useState(0);
  const [activeCount, setActiveCount] = useState(0);
  const [pendingCount, setPendingCount] = useState(0);
  const [inactiveCount, setInactiveCount] = useState(0);
  const [lastPage, setLastPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [debouncedSearch, setDebouncedSearch] = useState(search.trim());
  const [reloadKey, setReloadKey] = useState(0);
  const reload = useCallback(() => setReloadKey((key) => key + 1), []);

  useEffect(() => {
    const timeout = window.setTimeout(() => setDebouncedSearch(search.trim()), 500);
    return () => window.clearTimeout(timeout);
  }, [search]);

  const makeListPath = useCallback(
    (requestedPage: number, pageSize = perPage) => {
      const params = new URLSearchParams({
        per_page: String(pageSize),
        page: String(requestedPage),
      });
      if (pendingOnly) params.set("pending_only", "1");
      else if (excludePending) params.set("exclude_pending", "1");
      if (status) params.set("status", status);
      if (debouncedSearch) params.set("search", debouncedSearch);
      if (barangay) params.set("barangay", barangay);
      if (benefit) params.set("benefit", benefit);
      if (sort) params.set("sort", sort);
      if (sex) params.set("sex", sex);
      if (ageMin !== undefined) params.set("age_min", String(ageMin));
      if (ageMax !== undefined) params.set("age_max", String(ageMax));
      if (review) params.set("review", review);
      return `/seniors?${params.toString()}`;
    },
    [
      review,
      pendingOnly,
      excludePending,
      perPage,
      status,
      debouncedSearch,
      barangay,
      benefit,
      sort,
      sex,
      ageMin,
      ageMax,
    ],
  );
  const listPath = makeListPath(page);

  useEffect(() => {
    let current = true;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    apiFetch<PaginatedSeniorsResponse>(listPath, {
      signal: controller.signal,
      ...(reloadKey > 0 ? { cache: "no-store" as const } : {}),
    })
      .then((result) => {
        if (!current) return;
        setSeniors(result.data.map(mapSenior));
        setMatchingCount(result.total ?? result.meta?.total ?? result.data.length);
        setLastPage(result.last_page ?? 1);
      })
      .catch((reason: Error) => {
        if (!current || controller.signal.aborted) return;
        setError(reason.message);
        setSeniors([]);
      })
      .finally(() => {
        if (!current) return;
        setLoading(false);
      });
    void apiFetch<SeniorSummaryResponse>("/seniors?summary_only=1", {
      ...(reloadKey > 0 ? { cache: "no-store" as const } : {}),
    })
      .then((result) => {
        if (!current) return;
        setTotalCount(result.total);
        setActiveCount(result.active);
        setPendingCount(result.pending);
        setInactiveCount(result.inactive);
      })
      .catch((reason: Error) => {
        if (current) console.error("Unable to load senior summary counts.", reason);
      });
    return () => {
      current = false;
      controller.abort();
    };
  }, [listPath, reloadKey]);

  const loadAllSeniors = useCallback(async () => {
    // The largest page the API serves, so a full list takes as few requests as possible
    // rather than one per table page.
    const pageSize = 100;
    const concurrent = 6;
    const firstPage = await apiFetch<PaginatedSeniorsResponse>(makeListPath(1, pageSize));
    const remainingPages: PaginatedSeniorsResponse[] = [];
    for (
      let firstPageNumber = 2;
      firstPageNumber <= firstPage.last_page;
      firstPageNumber += concurrent
    ) {
      const pageNumbers = Array.from(
        { length: Math.min(concurrent, firstPage.last_page - firstPageNumber + 1) },
        (_, index) => firstPageNumber + index,
      );
      remainingPages.push(
        ...(await Promise.all(
          pageNumbers.map((pageNumber) =>
            apiFetch<PaginatedSeniorsResponse>(makeListPath(pageNumber, pageSize)),
          ),
        )),
      );
    }
    return [firstPage, ...remainingPages].flatMap((result) => result.data.map(mapSenior));
  }, [makeListPath]);

  const createSenior = useCallback(
    async (draft: SeniorDraft) => {
      const body = new FormData();
      body.append("first_name", draft.firstName?.trim() ?? draft.name.trim());
      body.append("last_name", draft.lastName?.trim() ?? draft.name.trim());
      if (draft.middleName?.trim()) body.append("middle_name", draft.middleName.trim());
      body.append("birthdate", draft.birthdate ?? "");
      body.append("sex", draft.sex ?? "female");
      body.append("place_of_birth", draft.placeOfBirth?.trim() ?? "");
      body.append("civil_status", draft.civilStatus?.trim() ?? "");
      body.append("educational_attainment", draft.educationalAttainment?.trim() ?? "");
      body.append("other_skills", draft.otherSkills?.trim() ?? "");
      body.append("family_composition", draft.familyComposition?.trim() ?? "");
      body.append("association_name", draft.associationName?.trim() ?? "");
      body.append("association_address", draft.associationAddress?.trim() ?? "");
      body.append("association_membership_date", draft.associationMembershipDate ?? "");
      body.append("association_position", draft.associationPosition?.trim() ?? "");
      body.append("contact_number", draft.contact);
      body.append("status", "pending");
      body.append("barangay", draft.barangay);
      body.append("benefit", draft.benefit);
      body.append("privacy_consent", draft.privacyConsent ? "1" : "0");
      body.append("privacy_consent_version", PRIVACY_CONSENT_VERSION);
      if (draft.validIds?.length)
        draft.validIds.forEach((file) => body.append("valid_ids[]", file));
      else if (draft.validId) body.append("valid_id", draft.validId);
      if (draft.birthCertificate) body.append("birth_certificate", draft.birthCertificate);
      if (draft.profilePhoto) body.append("profile_photo", draft.profilePhoto);
      const result = await apiFetch<ApiSenior>("/seniors", {
        method: "POST",
        body,
      });
      // Reload from the server so the new record is placed by the current search, filters
      // and page, and the counts stay exact.
      reload();
      return mapSenior(result);
    },
    [reload],
  );

  const updateSenior = useCallback(
    async (id: string, draft: SeniorDraft) => {
      // The "Not provided" placeholder is for display only, never a number to save.
      const contact = draft.contact === NO_CONTACT ? "" : draft.contact.trim();
      if (getStoredUser()?.role === "president") {
        await submitSeniorEditRequest(id, {
          first_name: draft.firstName?.trim() ?? draft.name.trim(),
          middle_name: draft.middleName?.trim() || null,
          last_name: draft.lastName?.trim() ?? draft.name.trim(),
          birthdate: draft.birthdate ?? "",
          place_of_birth: draft.placeOfBirth?.trim() || null,
          sex: draft.sex ?? "female",
          civil_status: draft.civilStatus?.trim() || null,
          educational_attainment: draft.educationalAttainment?.trim() || null,
          other_skills: draft.otherSkills?.trim() || null,
          family_composition: draft.familyComposition?.trim() || null,
          association_name: draft.associationName?.trim() || null,
          association_address: draft.associationAddress?.trim() || null,
          association_membership_date: draft.associationMembershipDate || null,
          association_position: draft.associationPosition?.trim() || null,
          address: draft.address.trim(),
          contact_number: contact || null,
          barangay: draft.barangay,
          benefit: draft.benefit,
        });
        setSeniors((current) =>
          current.map((senior) =>
            senior.id === id ? { ...senior, ...draft, id, awaitingHeadApproval: true } : senior,
          ),
        );
        return;
      }
      const body = new FormData();
      body.append("_method", "PUT");
      if (draft.firstName?.trim()) body.append("first_name", draft.firstName.trim());
      if (draft.middleName?.trim()) body.append("middle_name", draft.middleName.trim());
      if (draft.lastName?.trim()) body.append("last_name", draft.lastName.trim());
      if (draft.birthdate) body.append("birthdate", draft.birthdate);
      if (draft.placeOfBirth?.trim()) body.append("place_of_birth", draft.placeOfBirth.trim());
      if (draft.sex) body.append("sex", draft.sex);
      if (draft.civilStatus?.trim()) body.append("civil_status", draft.civilStatus.trim());
      if (draft.educationalAttainment?.trim())
        body.append("educational_attainment", draft.educationalAttainment.trim());
      if (draft.otherSkills?.trim()) body.append("other_skills", draft.otherSkills.trim());
      if (draft.familyComposition?.trim())
        body.append("family_composition", draft.familyComposition.trim());
      if (draft.associationName?.trim())
        body.append("association_name", draft.associationName.trim());
      if (draft.associationAddress?.trim())
        body.append("association_address", draft.associationAddress.trim());
      if (draft.associationMembershipDate)
        body.append("association_membership_date", draft.associationMembershipDate);
      if (draft.associationPosition?.trim())
        body.append("association_position", draft.associationPosition.trim());
      if (draft.address.trim()) body.append("address", draft.address.trim());
      if (contact) body.append("contact_number", contact);
      if (draft.barangay) body.append("barangay", draft.barangay);
      if (draft.benefit) body.append("benefit", draft.benefit);
      body.append("status", draft.status.toLowerCase());
      if (draft.status === "Inactive") {
        body.append("inactive_reason", draft.inactiveReason ?? "");
        if (draft.inactiveRemarks?.trim())
          body.append("inactive_remarks", draft.inactiveRemarks.trim());
        if (draft.inactiveReason === "deceased") {
          body.append("date_of_death", draft.dateOfDeath ?? "");
          if (draft.deathCertificate) body.append("death_certificate", draft.deathCertificate);
        }
      }
      if (draft.validIds?.length)
        draft.validIds.forEach((file) => body.append("valid_ids[]", file));
      else if (draft.validId) body.append("valid_id", draft.validId);
      if (draft.birthCertificate) body.append("birth_certificate", draft.birthCertificate);
      if (draft.profilePhoto) body.append("profile_photo", draft.profilePhoto);
      const result = await apiFetch<ApiSenior>(`/seniors/${id}`, {
        method: "POST",
        body,
      });
      const mapped = mapSenior(result);
      setSeniors((prev) =>
        prev.flatMap((senior) => {
          if (senior.id !== id) return [senior];
          if (pendingOnly && mapped.status !== "Pending") return [];
          if (excludePending && mapped.status === "Pending") return [];
          return [mapped];
        }),
      );
      setActiveCount((count) => {
        if (mapped.status === "Active" && draft.status !== "Active") return count + 1;
        if (mapped.status !== "Active" && draft.status === "Active") return Math.max(0, count - 1);
        return count;
      });
      setPendingCount((count) => {
        if (mapped.status === "Pending" && draft.status !== "Pending") return count + 1;
        if (mapped.status !== "Pending" && draft.status === "Pending")
          return Math.max(0, count - 1);
        return count;
      });
    },
    [excludePending, pendingOnly],
  );

  const deleteSenior = useCallback(async (id: string) => {
    await apiFetch<void>(`/seniors/${id}`, { method: "DELETE" });
    setSeniors((prev) => {
      const deleted = prev.find((senior) => senior.id === id);
      if (deleted?.status === "Active") {
        setActiveCount((count) => Math.max(0, count - 1));
      }
      if (deleted?.status === "Pending") {
        setPendingCount((count) => Math.max(0, count - 1));
      }
      return prev.filter((s) => s.id !== id);
    });
    setTotalCount((count) => Math.max(0, count - 1));
  }, []);

  return {
    seniors,
    matchingCount,
    totalCount,
    activeCount,
    pendingCount,
    inactiveCount,
    lastPage,
    loading,
    error,
    reload,
    loadAllSeniors,
    createSenior,
    updateSenior,
    deleteSenior,
  };
}
