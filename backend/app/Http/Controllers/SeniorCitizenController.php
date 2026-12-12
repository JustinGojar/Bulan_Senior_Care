<?php

namespace App\Http\Controllers;

use App\Models\AuditLog;
use App\Models\Barangay;
use App\Models\Benefit;
use App\Models\Notification;
use App\Models\SeniorCitizen;
use App\Models\User;
use App\Support\AdvisoryDispatcher;
use App\Support\PhotoBackup;
use App\Support\RolePermissions;
use Illuminate\Database\QueryException;
use Illuminate\Filesystem\FilesystemAdapter;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Facades\Validator;
use Illuminate\Support\Str;
use Illuminate\Validation\Rule;
use Symfony\Component\HttpFoundation\StreamedResponse;
use Symfony\Component\HttpKernel\Exception\HttpExceptionInterface;

class SeniorCitizenController extends Controller
{
    public function index(Request $request): JsonResponse
    {
        RolePermissions::authorizeSystem($request->user(), 'seniors.view');
        $query = SeniorCitizen::with([
            'barangay:id,barangay_name',
            'benefit:id,benefit_name',
            'encoder:id,name,role',
            'inactivator:id,name,role',
        ]);
        if ($request->user()->role === 'president') {
            $query->where('barangay_id', $request->user()->barangay_id);
        }
        if ($request->filled('status')) {
            $query->where('status', $request->string('status'));
        }
        if ($request->boolean('pending_only')) {
            $query->where('status', 'pending');
        } elseif ($request->boolean('exclude_pending')) {
            $query->where('status', '!=', 'pending');
        }
        // Eligibility Review filters: pending registrations awaiting a decision or in review
        // (waiting for corrected documents), and registrations rejected as not eligible.
        match ($request->string('review')->toString()) {
            'awaiting' => $query->where('status', 'pending')->whereNull('review_note'),
            'in_review' => $query->where('status', 'pending')->whereNotNull('review_note'),
            'not_eligible' => $query->where('status', 'inactive')->where('inactive_reason', 'not_eligible'),
            default => null,
        };
        $request->validate(['search' => ['nullable', 'string', 'max:100']]);
        if ($request->filled('search')) {
            $search = $request->string('search')->trim()->toString();
            $matchesAnyField = fn ($q, string $term) => $q->where('osca_id_number', 'like', "%{$term}%")
                ->orWhere('last_name', 'like', "%{$term}%")
                ->orWhere('first_name', 'like', "%{$term}%")
                ->orWhere('middle_name', 'like', "%{$term}%")
                ->orWhereHas('barangay', fn ($barangayQuery) => $barangayQuery->where('barangay_name', 'like', "%{$term}%"));
            $words = preg_split('/\s+/', $search, -1, PREG_SPLIT_NO_EMPTY);
            // The whole phrase in one field (an OSCA ID or barangay), or every word somewhere,
            // so a full name such as "Juan Dela Cruz" finds the senior.
            $query->where(fn ($q) => $q
                ->where(fn ($phrase) => $matchesAnyField($phrase, $search))
                ->orWhere(function ($allWords) use ($words, $matchesAnyField) {
                    foreach ($words as $word) {
                        $allWords->where(fn ($wordQuery) => $matchesAnyField($wordQuery, $word));
                    }
                }));
        }
        if ($request->filled('barangay')) {
            $barangay = $request->string('barangay')->toString();
            $query->whereHas('barangay', fn ($q) => $q->where('barangay_name', $barangay));
        }
        if ($request->filled('benefit')) {
            $benefit = $request->string('benefit')->toString();
            $query->whereHas('benefit', fn ($benefitQuery) => $benefitQuery->where('benefit_name', $benefit));
        }
        if (in_array($request->string('sex')->toString(), ['male', 'female'], true)) {
            $query->where('sex', $request->string('sex')->toString());
        }
        // Age range in whole years, as birthdate bounds: aged at least N means born on or before
        // today N years ago; aged at most N means born after today N + 1 years ago.
        if ($request->filled('age_min')) {
            $query->whereDate('birthdate', '<=', now()->subYearsNoOverflow($request->integer('age_min'))->toDateString());
        }
        if ($request->filled('age_max')) {
            $query->whereDate('birthdate', '>', now()->subYearsNoOverflow($request->integer('age_max') + 1)->toDateString());
        }

        $cacheKey = 'seniors:' . Cache::get(SeniorCitizen::LIST_CACHE_VERSION_KEY, '0') . ':'
            . $request->user()->id . ':' . sha1((string) $request->getQueryString());
        $cacheTtl = 3;

        if ($request->boolean('summary_only')) {
            return response()->json(Cache::remember($cacheKey, now()->addSeconds($cacheTtl), function () use ($query) {
                $counts = (clone $query)
                    ->selectRaw('status, COUNT(*) as aggregate')
                    ->groupBy('status')
                    ->pluck('aggregate', 'status');

                return [
                    'total' => (int) $counts->sum(),
                    'active' => (int) $counts->get('active', 0),
                    'pending' => (int) $counts->get('pending', 0),
                    'inactive' => (int) $counts->get('inactive', 0),
                ];
            }));
        }

        if ($request->boolean('count_only')) {
            return response()->json(Cache::remember($cacheKey, now()->addSeconds($cacheTtl), fn () => [
                'data' => [],
                'meta' => ['total' => $query->count()],
            ]));
        }

        $perPage = min(100, max(10, $request->integer('per_page', 50)));

        // "latest"/"oldest" order by when the record was added; anything else is A–Z by name.
        match ($request->string('sort')->toString()) {
            'latest' => $query->orderByDesc('created_at')->orderByDesc('id'),
            'oldest' => $query->orderBy('created_at')->orderBy('id'),
            'name_desc' => $query->orderByDesc('last_name')->orderByDesc('first_name')->orderByDesc('id'),
            default => $query->orderBy('last_name')->orderBy('first_name')->orderBy('id'),
        };
        $loadSeniors = fn () => $query->paginate($perPage)->toArray();
        $result = Cache::remember($cacheKey.':'.$perPage, now()->addSeconds($cacheTtl), $loadSeniors);

        // Show the president the submitted version while preserving the official record
        // for the Head's comparison and approval. Resolve this outside the list cache.
        if ($request->user()->role === 'president') {
            $pendingEdits = \App\Models\SeniorEditRequest::where('status', 'pending')
                ->whereIn('senior_citizen_id', array_column($result['data'], 'id'))
                ->get()->keyBy('senior_citizen_id');
            foreach ($result['data'] as &$record) {
                $edit = $pendingEdits->get($record['id']);
                $record['awaiting_head_approval'] = $edit !== null;
                if ($edit) {
                    $changes = $edit->changes;
                    $record = array_replace($record, array_intersect_key($changes, array_flip([
                        'first_name', 'middle_name', 'last_name', 'birthdate', 'place_of_birth',
                        'sex', 'civil_status', 'educational_attainment', 'other_skills',
                        'family_composition', 'association_name', 'association_address',
                        'association_membership_date', 'association_position', 'address', 'contact_number',
                    ])));
                    $record['barangay']['barangay_name'] = $changes['barangay'];
                    $record['benefit']['benefit_name'] = $changes['benefit'];
                }
            }
            unset($record);
        }

        return response()->json($result);
    }

    public function archive(Request $request): JsonResponse
    {
        abort_if($request->user()->role !== 'admin', 403, 'Only Admin can view the archive.');

        // With the same relations as the list, so an archived record opens in the same view.
        $archived = SeniorCitizen::onlyTrashed()
            ->with(['barangay:id,barangay_name', 'benefit:id,benefit_name', 'encoder:id,name,role', 'inactivator:id,name,role']);
        $request->validate([
            'search' => ['nullable', 'string', 'max:100'],
            'barangay' => ['nullable', 'string', 'max:100'],
            'benefit' => ['nullable', 'string', 'max:100'],
            'sex' => ['nullable', 'in:male,female'],
            'status' => ['nullable', 'in:active,pending,inactive'],
            'per_page' => ['sometimes', 'integer', 'min:1', 'max:100'],
        ]);
        if ($request->filled('search')) {
            $search = $request->string('search')->trim()->toString();
            $matchesAnyField = fn ($query, string $term) => $query->where('osca_id_number', 'like', "%{$term}%")
                ->orWhere('last_name', 'like', "%{$term}%")
                ->orWhere('first_name', 'like', "%{$term}%")
                ->orWhere('middle_name', 'like', "%{$term}%")
                ->orWhereHas('barangay', fn ($barangayQuery) => $barangayQuery->where('barangay_name', 'like', "%{$term}%"));
            $words = preg_split('/\s+/', $search, -1, PREG_SPLIT_NO_EMPTY);
            $archived->where(fn ($query) => $query
                ->where(fn ($phrase) => $matchesAnyField($phrase, $search))
                ->orWhere(function ($allWords) use ($words, $matchesAnyField) {
                    foreach ($words as $word) {
                        $allWords->where(fn ($wordQuery) => $matchesAnyField($wordQuery, $word));
                    }
                }));
        }
        if ($request->filled('barangay')) {
            $barangay = $request->string('barangay')->toString();
            $archived->whereHas('barangay', fn ($query) => $query->where('barangay_name', $barangay));
        }
        if ($request->filled('benefit')) {
            $benefit = $request->string('benefit')->toString();
            $archived->whereHas('benefit', fn ($query) => $query->where('benefit_name', $benefit));
        }
        if ($request->filled('sex')) {
            $archived->where('sex', $request->string('sex')->toString());
        }
        if ($request->filled('status')) {
            $archived->where('status', $request->string('status')->toString());
        }
        $archived = $archived->latest('deleted_at')->paginate($request->integer('per_page', 25));
        // Who archived each record, from its latest "deleted" audit entry.
        $archivers = AuditLog::query()
            ->with('actor:id,name')
            ->where('action', 'deleted')
            ->where('target_type', SeniorCitizen::class)
            ->whereIn('target_id', $archived->getCollection()->modelKeys())
            ->latest('id')
            ->get()
            ->unique('target_id')
            ->mapWithKeys(fn (AuditLog $log) => [$log->target_id => $log->actor?->name]);
        $archived->getCollection()->each(fn (SeniorCitizen $senior) => $senior->setAttribute('archived_by', $archivers[$senior->id] ?? null));

        return response()->json($archived);
    }

    public function destroyArchived(Request $request, string $oscaId): JsonResponse
    {
        abort_if($request->user()->role !== 'admin', 403, 'Only Admin can permanently delete archived records.');
        $senior = SeniorCitizen::onlyTrashed()->where('osca_id_number', $oscaId)->firstOrFail();
        $seniorId = $senior->getKey();
        $seniorPaths = collect(array_values(SeniorCitizen::FILE_COLUMNS))
            ->map(fn (string $column) => $senior->{$column})
            ->merge($senior->valid_id_paths ?? [])
            ->filter(fn ($path) => is_string($path) && $path !== '')
            ->unique()
            ->values();
        $benefitProofPaths = $senior->transactions()
            ->whereNotNull('attachment_path')
            ->pluck('attachment_path')
            ->filter()
            ->unique()
            ->values();
        $paths = $seniorPaths->merge($benefitProofPaths)->unique()->values();

        DB::transaction(function () use ($request, $senior) {
            AuditLog::record($request->user(), 'permanently_deleted', $senior);
            $senior->forceDelete();
        });

        $seniorPaths->each(fn (string $path) => PhotoBackup::delete($path));
        $proofFilesDeleted = $benefitProofPaths->isEmpty()
            || Storage::disk(SeniorCitizen::FILE_DISK)->delete($benefitProofPaths->all());
        DB::table('stored_photos')->whereIn('path', $benefitProofPaths->all())->delete();
        $filesRemain = $paths->contains(
            fn (string $path) => Storage::disk(SeniorCitizen::FILE_DISK)->exists($path),
        );
        $backupsRemain = $paths->isNotEmpty()
            && DB::table('stored_photos')->whereIn('path', $paths->all())->exists();

        if (! $proofFilesDeleted || $filesRemain || $backupsRemain) {
            Log::error('Private files could not be removed after permanent senior deletion.', [
                'senior_citizen_id' => $seniorId,
            ]);

            return response()->json([
                'message' => 'The record was deleted, but some stored files could not be removed. Contact support.',
            ], 500);
        }

        return response()->json(status: 204);
    }

    public function restore(Request $request, string $oscaId): JsonResponse
    {
        abort_if($request->user()->role !== 'admin', 403, 'Only Admin can restore records.');
        $senior = SeniorCitizen::onlyTrashed()->where('osca_id_number', $oscaId)->firstOrFail();
        $senior->restore();
        AuditLog::record($request->user(), 'restored', $senior, ['deleted' => true], ['deleted' => false]);

        return response()->json($senior->fresh()->load(['barangay', 'benefit']));
    }

    public function archiveRecord(Request $request, SeniorCitizen $senior): JsonResponse
    {
        abort_if(in_array($request->user()->role, ['admin', 'head'], true), 403, 'This account cannot archive senior records.');
        $this->authorizeScope($request, $senior);
        $senior->delete();
        AuditLog::record($request->user(), 'deleted', $senior, ['status' => $senior->status]);

        return response()->json(status: 204);
    }

    /**
     * The Head marks a pending registration not eligible. The reason is required and is kept
     * on the record, where the barangay president who registered the senior can read it.
     */
    public function reject(Request $request, SeniorCitizen $senior): JsonResponse
    {
        abort_unless(in_array($request->user()->role, ['head', 'admin'], true), 403, 'Only the Head or Admin can reject a registration.');
        RolePermissions::authorize($request->user(), 'approve registrations');
        abort_unless($senior->status === 'pending', 422, 'Only a pending registration can be rejected.');
        $data = $request->validate([
            'reason' => ['required', 'string', 'max:500'],
        ], [
            'reason.required' => 'Reason is required.',
        ]);
        $reason = trim($data['reason']);
        abort_if($reason === '', 422, 'Reason is required.');

        // Saved as "not_eligible", the reason Eligibility Review filters rejected registrations by.
        $senior->update([
            'status' => 'inactive',
            'inactive_reason' => 'not_eligible',
            'inactive_remarks' => $reason,
            'inactivated_by' => $request->user()->id,
            'inactivated_at' => now(),
        ]);
        AuditLog::record($request->user(), 'rejected', $senior, ['status' => 'pending'], [
            'status' => 'inactive',
            'inactive_reason' => 'not_eligible',
            'reason' => $reason,
        ]);

        $name = "{$senior->first_name} {$senior->last_name}";
        $this->notifyPresidents(
            $request,
            $senior,
            "The registration of {$name} ({$senior->osca_id_number}) was marked not eligible. Reason: {$reason}",
            'registration_review',
        );

        return response()->json($senior->fresh()->load(['barangay', 'benefit', 'inactivator:id,name,role']));
    }

    /**
     * Records a senior's death with its documentation and makes the record inactive. Benefit
     * records still waiting for release are closed, so nothing is paid out after the death.
     */
    public function markDeceased(Request $request, SeniorCitizen $senior): JsonResponse
    {
        abort_unless(in_array($request->user()->role, ['president', 'admin'], true), 403, 'Only the barangay president or Admin can record a death.');
        $this->authorizeScope($request, $senior);
        abort_if($senior->inactive_reason === 'deceased', 422, 'This senior is already recorded as deceased.');
        $data = $request->validate([
            'date_of_death' => ['required', 'date', 'before_or_equal:today', 'after_or_equal:'.$senior->birthdate->toDateString()],
            'death_certificate' => ['required', 'file', 'mimes:pdf,jpg,jpeg,png', 'max:5120'],
            'remarks' => ['nullable', 'string', 'max:500'],
        ], [
            'death_certificate.required' => 'Attach the death certificate.',
        ]);
        $before = ['status' => $senior->status];

        DB::transaction(function () use ($request, $senior, $data) {
            $senior->update([
                'status' => 'inactive',
                'inactive_reason' => 'deceased',
                'date_of_death' => $data['date_of_death'],
                'death_certificate_path' => PhotoBackup::store($request->file('death_certificate'), 'senior-documents'),
                'inactive_remarks' => $data['remarks'] ?? null,
                'inactivated_by' => $request->user()->id,
                'inactivated_at' => now(),
            ]);
            $this->closePendingBenefits($request, $senior);
        });
        AuditLog::record($request->user(), 'updated', $senior, $before, [
            'status' => 'inactive',
            'inactive_reason' => 'deceased',
            'date_of_death' => $data['date_of_death'],
        ]);

        return response()->json($senior->fresh()->load(['barangay', 'benefit', 'inactivator:id,name,role']));
    }

    /**
     * Puts a pending registration "In review": its documents have a problem, described in the
     * note. The barangay president is told what to fix and can then upload new documents.
     */
    public function flagForReview(Request $request, SeniorCitizen $senior): JsonResponse
    {
        abort_unless(in_array($request->user()->role, ['admin', 'head'], true), 403, 'Only Admin or Head can review registrations.');
        RolePermissions::authorize($request->user(), 'approve registrations');
        abort_if($senior->status !== 'pending', 422, 'Only pending registrations can be put in review.');
        $data = $request->validate([
            'note' => ['required', 'string', 'max:500'],
        ], [
            'note.required' => 'Describe what is wrong with the documents.',
        ]);

        $senior->update([
            'review_note' => $data['note'],
            'review_flagged_by' => $request->user()->id,
            'review_flagged_at' => now(),
        ]);
        AuditLog::record($request->user(), 'updated', $senior, afterValue: ['review_note' => $data['note']]);

        $name = "{$senior->first_name} {$senior->last_name}";
        $this->notifyPresidents(
            $request,
            $senior,
            "The documents for {$name} ({$senior->osca_id_number}) need to be fixed: {$data['note']}",
        );

        return response()->json($senior->fresh()->load(['barangay', 'benefit']));
    }

    /** Tells the barangay president a pending registration was approved or marked not eligible. */
    private function notifyPresidentsOfDecision(Request $request, SeniorCitizen $senior): void
    {
        $name = "{$senior->first_name} {$senior->last_name}";
        $message = $senior->status === 'active'
            ? "The registration of {$name} ({$senior->osca_id_number}) was approved as eligible. The record is now active."
            : "The registration of {$name} ({$senior->osca_id_number}) was marked not eligible.";
        $this->notifyPresidents($request, $senior, $message, 'registration_review');
    }

    /** Tells the Admin and Head that a new registration is pending on Eligibility Review. */
    private function notifyReviewersOfRegistration(Request $request, string $message, ?int $seniorId = null): void
    {
        try {
            User::query()
                ->whereIn('role', ['admin', 'head'])
                ->where('status', 'active')
                ->each(fn (User $reviewer) => Notification::create([
                    'recipient_account_id' => $reviewer->id,
                    'sender_account_id' => $request->user()->id,
                    'message' => $message,
                    'channel' => 'in_app',
                    'date_sent' => now(),
                    'status' => 'unread',
                    'source_type' => 'registration_pending',
                    'source_id' => $seniorId,
                ]));
        } catch (\Throwable $exception) {
            // The registration has already been committed. A notification failure
            // must not tell the president that the saved record failed.
            report($exception);
        }
    }

    private function scheduleRegistrationAdvisory(SeniorCitizen $senior): void
    {
        app()->terminating(static function () use ($senior): void {
            try {
                AdvisoryDispatcher::forPendingSenior($senior);
            } catch (\Throwable $exception) {
                report($exception);
            }
        });
    }

    /** An in-app notification and an email advisory to the senior's barangay president. */
    private function notifyPresidents(Request $request, SeniorCitizen $senior, string $message, string $sourceType = 'document_review'): void
    {
        User::query()
            ->where('role', 'president')
            ->where('status', 'active')
            ->where('barangay_id', $senior->barangay_id)
            ->each(function (User $president) use ($request, $senior, $message, $sourceType): void {
                Notification::create([
                    'recipient_account_id' => $president->id,
                    'sender_account_id' => $request->user()->id,
                    'message' => $message,
                    'channel' => 'in_app',
                    'date_sent' => now(),
                    'status' => 'unread',
                    'source_type' => $sourceType,
                    'source_id' => $senior->id,
                ]);
                AdvisoryDispatcher::emailPresident($president);
            });
    }

    /**
     * The barangay president replaces the documents of a registration in review. This ends the
     * review, and Admin and Head are told the registration is ready to check again.
     */
    public function resubmitDocuments(Request $request, SeniorCitizen $senior): JsonResponse
    {
        abort_unless($request->user()->role === 'president', 403, 'Only the barangay president can resubmit documents.');
        $this->authorizeScope($request, $senior);
        abort_if($senior->status !== 'pending' || $senior->review_note === null, 422, 'This registration is not waiting for new documents.');
        $request->validate([
            'valid_id' => ['nullable', 'required_without_all:birth_certificate,valid_ids', 'file', 'mimes:pdf,jpg,jpeg,png', 'max:5120'],
            'valid_ids' => ['sometimes', 'array', 'min:1', 'max:10'],
            'valid_ids.*' => ['required', 'file', 'mimes:pdf,jpg,jpeg,png', 'max:5120'],
            'birth_certificate' => ['nullable', 'file', 'mimes:pdf,jpg,jpeg,png', 'max:5120'],
        ], [
            'valid_id.required_without_all' => 'Attach at least one corrected document.',
        ]);

        $data = [];
        $replacedPaths = [];
        $this->storeValidIds($request, $data, $replacedPaths, $senior);
        foreach (['birth_certificate'] as $documentField) {
            if ($request->hasFile($documentField)) {
                $replacedPaths[] = $senior->{"{$documentField}_path"};
                $data["{$documentField}_path"] = PhotoBackup::store($request->file($documentField), 'senior-documents');
            }
        }
        // New documents end the review (see SeniorCitizen::booted).
        $senior->update($data);
        foreach (array_filter($replacedPaths) as $replacedPath) {
            PhotoBackup::delete($replacedPath);
        }
        AuditLog::record($request->user(), 'updated', $senior, afterValue: ['documents' => array_keys($data)]);

        $message = "{$request->user()->name} uploaded new documents for {$senior->first_name} {$senior->last_name} ({$senior->osca_id_number}). The registration is ready for review.";
        User::query()
            ->whereIn('role', ['admin', 'head'])
            ->where('status', 'active')
            ->each(fn (User $reviewer) => Notification::create([
                'recipient_account_id' => $reviewer->id,
                'sender_account_id' => $request->user()->id,
                'message' => $message,
                'channel' => 'in_app',
                'date_sent' => now(),
                'status' => 'unread',
                'source_type' => 'document_review',
                'source_id' => $senior->id,
            ]));

        return response()->json($senior->fresh()->load(['barangay', 'benefit']));
    }

    public function store(Request $request): JsonResponse
    {
        abort_if($request->user()->role === 'head', 403, 'Only the BSCA president can register seniors.');
        if ($request->user()->role === 'president') {
            RolePermissions::authorize($request->user(), 'register seniors');
        } else {
            RolePermissions::authorizeSystem($request->user(), 'seniors.create');
        }
        $this->normalizeContact($request);
        $data = $request->validate($this->rules());
        // The senior, or their representative, agrees to the data privacy notice before
        // their personal information is registered.
        $consent = $request->validate([
            'privacy_consent' => ['accepted'],
            'privacy_consent_version' => ['required', 'string', 'max:20'],
        ], [
            'privacy_consent.accepted' => 'The senior must agree to the Data Privacy Consent before registering.',
        ]);
        $data['privacy_consent_version'] = $consent['privacy_consent_version'];
        $data['privacy_consent_at'] = now();
        // Checked before any file is stored, so a blocked duplicate leaves no uploads behind.
        $this->abortIfDuplicate($request, $data);
        $replacedPaths = [];
        $this->storeValidIds($request, $data, $replacedPaths);
        foreach (['birth_certificate'] as $documentField) {
            if ($request->hasFile($documentField)) {
                $data["{$documentField}_path"] = PhotoBackup::store($request->file($documentField), 'senior-documents');
            }
        }
        if ($request->hasFile('profile_photo')) {
            $data['photo_path'] = PhotoBackup::store($request->file('profile_photo'), 'senior-photos');
        }
        if ($request->user()->role === 'president') {
            // Presidents are always scoped to their own barangay; never let their input
            // create or select a different one.
            abort_if(! $request->user()->barangay_id, 422, 'Your account has no barangay assignment.');
            $data['barangay_id'] = $request->user()->barangay_id;
            // The association address is the president/BSCA account's own address.
            if (filled($request->user()->address)) {
                $data['association_address'] = $request->user()->address;
            }
        } elseif ($request->filled('barangay')) {
            $barangay = Barangay::firstOrCreate([
                'barangay_name' => $request->string('barangay'),
            ]);
            $data['barangay_id'] = $barangay->id;
        }
        abort_if(empty($data['barangay_id']), 422, 'A barangay is required.');
        $benefitName = [
            'Octogenarian' => 'Octogenarian Grant',
            'Nonagenarian' => 'Nonagenarian Grant',
            'Centenarian' => 'Centenarian Award',
        ][$request->string('benefit')->toString()] ?? $request->string('benefit')->toString();
        $benefit = Benefit::where('benefit_name', $benefitName)
            ->where('status', 'active')
            ->first();
        abort_if(! $benefit, 422, 'A valid benefit is required.');
        $data['benefit_id'] = $benefit->id;
        $data['encoded_by'] = $request->user()->id;
        $data['registration_date'] ??= today();
        $data['status'] = 'pending';
        $senior = null;
        for ($attempt = 0; $attempt < 3; $attempt++) {
            $data['osca_id_number'] = $this->nextOscaId();
            try {
                $senior = SeniorCitizen::create($data);
                break;
            } catch (QueryException $exception) {
                if (($exception->errorInfo[1] ?? null) !== 1062 || $attempt === 2) {
                    throw $exception;
                }
            }
        }
        AuditLog::record($request->user(), 'created', $senior, afterValue: [
            'status' => $senior->status,
            'privacy_consent_version' => $senior->privacy_consent_version,
        ]);
        $this->scheduleRegistrationAdvisory($senior);
        $this->notifyReviewersOfRegistration(
            $request,
            "{$request->user()->name} registered {$senior->first_name} {$senior->last_name} ({$senior->osca_id_number}). The registration is waiting for eligibility review.",
            $senior->id,
        );

        return response()->json($senior->load(['barangay', 'benefit']), 201);
    }

    /**
     * Real-time duplicate check used by the registration form while inputting data.
     * Returns whether a senior with the same normalized name and birthdate exists
     * (including archived records), so the frontend can warn before submit.
     */
    public function checkDuplicate(Request $request): JsonResponse
    {
        if ($request->user()->role === 'president') {
            RolePermissions::authorize($request->user(), 'register seniors');
        } else {
            RolePermissions::authorizeSystem($request->user(), 'seniors.create');
        }
        $data = $request->validate([
            'first_name' => ['required', 'string', 'max:100'],
            'last_name' => ['required', 'string', 'max:100'],
            'birthdate' => ['required', 'date'],
        ]);
        $existing = $this->findDuplicate($data);
        $visibleId = $existing && $this->withinScope($request, $existing) ? $existing->osca_id_number : null;
        return response()->json([
            'duplicate' => (bool) $existing,
            'osca_id_number' => $visibleId,
            'message' => $existing
                ? 'A senior with the same name and birthdate is already registered.'
                : '',
        ]);
    }

    private function findDuplicate(array $data): ?SeniorCitizen
    {
        $normalize = static fn (?string $value): string => Str::lower(preg_replace('/\s+/', ' ', trim((string) $value)));
        $firstName = $normalize($data['first_name']);
        $lastName = $normalize($data['last_name']);

        return SeniorCitizen::withTrashed()
            ->whereDate('birthdate', $data['birthdate'])
            ->get(['id', 'barangay_id', 'osca_id_number', 'first_name', 'last_name', 'deleted_at'])
            ->first(fn (SeniorCitizen $senior) => $normalize($senior->first_name) === $firstName
                && $normalize($senior->last_name) === $lastName);
    }

    public function bulkStore(Request $request): JsonResponse
    {
        abort_if($request->user()->role === 'head', 403, 'Only the BSCA president can register seniors.');
        if ($request->user()->role === 'president') {
            RolePermissions::authorize($request->user(), 'register seniors');
        } else {
            RolePermissions::authorizeSystem($request->user(), 'seniors.create');
        }
        $rows = $request->all()['records'] ?? null;
        abort_if(! is_array($rows) || count($rows) === 0, 422, 'At least one senior record is required.');
        abort_if(count($rows) > 500, 422, 'You can import a maximum of 500 records at a time.');

        $created = [];
        $failed = [];
        $attachmentRules = array_intersect_key($this->rules(), array_flip(['profile_photo', 'valid_id', 'valid_ids', 'valid_ids.*', 'birth_certificate']));
        foreach ($rows as $index => $row) {
            $data = is_array($row) ? $row : [];
            $fileRules = $attachmentRules;
            if (($data['profile_photo'] ?? null) instanceof \Illuminate\Http\UploadedFile && $data['profile_photo']->isValid() && $data['profile_photo']->getMimeType() === 'application/pdf') {
                $fileRules['profile_photo'] = ['file', 'mimes:pdf', 'max:5120'];
            }
            $detailKeys = ['profile_picture_filename', 'valid_id_filename_s', 'birth_certificate_filename', 'workbook_age'];
            $validator = Validator::make($data, $fileRules + array_fill_keys($detailKeys, ['nullable', 'string', 'max:2048']) + [
                'osca_id_number' => ['nullable', 'string', 'max:50'],
                'first_name' => ['required', 'string', 'max:100'],
                'last_name' => ['required', 'string', 'max:100'],
                'birthdate' => ['required', 'date', 'before_or_equal:'.now()->subYears(60)->toDateString()],
                'place_of_birth' => ['nullable', 'string', 'max:150'],
                'sex' => ['required', Rule::in(['male', 'female'])],
                'contact_number' => ['required', 'regex:/^[0-9+()\-\s]{7,30}$/'],
                'barangay' => ['required', 'string', 'max:100'],
                'civil_status' => ['nullable', 'string', 'max:50'],
                'educational_attainment' => ['nullable', 'string', 'max:255'],
                'other_skills' => ['nullable', 'string', 'max:255'],
                'family_composition' => ['nullable', 'string'],
                'association_name' => ['nullable', 'string', 'max:150'],
                'association_address' => ['nullable', 'string', 'max:255'],
                'association_membership_date' => ['nullable', 'date'],
                'association_position' => ['nullable', 'string', 'max:100'],
                'benefit' => ['required', 'string', 'max:100'],
            ]);
            if ($validator->fails()) {
                $failed[] = ['row' => $index + 2, 'message' => $validator->errors()->first()];
                continue;
            }

            $workbookDetails = array_filter(array_intersect_key($data, array_flip($detailKeys)), fn ($value) => $value !== null && $value !== '');
            $storedPaths = [];
            try {
                $senior = DB::transaction(function () use ($data, $request, $workbookDetails, &$storedPaths) {
                    $barangay = Barangay::where('barangay_name', $data['barangay'])
                        ->orWhere(function ($query) use ($data) {
                            $query->where('barangay_name', 'like', $data['barangay'].' (%)');
                        })
                        ->first();
                    $barangay ??= Barangay::create(['barangay_name' => $data['barangay']]);
                    $barangayId = $barangay->id;
                    if ($request->user()->role === 'president') {
                        abort_if(! $request->user()->barangay_id, 422, 'Your account has no barangay assignment.');
                        abort_if((int) $barangayId !== (int) $request->user()->barangay_id, 403, 'You can only import records for your assigned barangay.');
                        $barangayId = $request->user()->barangay_id;
                    }
                    $benefitName = [
                        'Octogenarian' => 'Octogenarian Grant',
                        'Nonagenarian' => 'Nonagenarian Grant',
                        'Centenarian' => 'Centenarian Award',
                    ][$data['benefit']] ?? $data['benefit'];
                    $benefit = Benefit::where('benefit_name', $benefitName)->where('status', 'active')->first();
                    abort_if(! $benefit, 422, 'A valid benefit is required.');
                    $this->abortIfDuplicate($request, $data);

                    $oscaId = $data['osca_id_number'] ?? null;
                    if ($oscaId) {
                        abort_if(SeniorCitizen::withTrashed()->where('osca_id_number', $oscaId)->exists(), 422, 'The Senior Citizen ID already exists.');
                    } else {
                        $oscaId = $this->nextOscaId();
                    }

                    foreach (['profile_photo' => 'photo_path', 'valid_id' => 'valid_id_path', 'birth_certificate' => 'birth_certificate_path'] as $field => $column) {
                        if (isset($data[$field])) {
                            $directory = $field === 'profile_photo' ? 'senior-photos' : 'senior-documents';
                            $storedPaths[$column] = PhotoBackup::store($data[$field], $directory);
                        }
                    }
                    $documentPaths = $storedPaths;
                    $idPaths = isset($documentPaths['valid_id_path']) ? [$documentPaths['valid_id_path']] : [];
                    foreach ($data['valid_ids'] ?? [] as $file) {
                        $path = PhotoBackup::store($file, 'senior-documents');
                        $storedPaths[] = $path;
                        $idPaths[] = $path;
                    }
                    $senior = SeniorCitizen::create($documentPaths + [
                        'valid_id_path' => $idPaths[0] ?? null,
                        'valid_id_paths' => $idPaths ?: null,
                        'workbook_details' => $workbookDetails ?: null,
                        'osca_id_number' => $oscaId,
                        'first_name' => $data['first_name'],
                        'middle_name' => $data['middle_name'] ?? null,
                        'last_name' => $data['last_name'],
                        'birthdate' => $data['birthdate'],
                        'place_of_birth' => $data['place_of_birth'] ?? null,
                        'sex' => $data['sex'],
                        'contact_number' => $data['contact_number'],
                        'address' => $data['address'] ?? null,
                        'civil_status' => $data['civil_status'] ?? null,
                        'educational_attainment' => $data['educational_attainment'] ?? null,
                        'other_skills' => $data['other_skills'] ?? null,
                        'family_composition' => $data['family_composition'] ?? null,
                        'association_name' => $data['association_name'] ?? null,
                        'association_address' => $data['association_address'] ?? null,
                        'association_membership_date' => $data['association_membership_date'] ?? null,
                        'association_position' => $data['association_position'] ?? null,
                        'barangay_id' => $barangayId,
                        'benefit_id' => $benefit->id,
                        'encoded_by' => $request->user()->id,
                        'registration_date' => today(),
                        'status' => 'pending',
                    ]);
                    AuditLog::record($request->user(), 'created', $senior, afterValue: ['status' => $senior->status]);

                    return $senior;
                });
            } catch (\Throwable $exception) {
                foreach ($storedPaths as $path) {
                    PhotoBackup::delete($path);
                }
                $message = 'The record could not be saved. Please try again or contact the administrator.';
                if ($exception instanceof HttpExceptionInterface && in_array($exception->getStatusCode(), [403, 422], true)) {
                    $message = $exception->getMessage();
                } else {
                    Log::error('Senior import row failed.', ['row' => $index + 2, 'exception_type' => $exception::class]);
                }
                $failed[] = ['row' => $index + 2, 'message' => $message];
                continue;
            }
            $created[] = ['row' => $index + 2, 'osca_id_number' => $senior->osca_id_number];
            $this->scheduleRegistrationAdvisory($senior);
        }
        // One notice for the whole upload, so a 500-row file does not flood the reviewers' inbox.
        if (count($created) > 0) {
            $this->notifyReviewersOfRegistration(
                $request,
                count($created) === 1
                    ? "{$request->user()->name} registered 1 senior ({$created[0]['osca_id_number']}) by bulk upload. The registration is waiting for eligibility review."
                    : "{$request->user()->name} registered ".count($created).' seniors by bulk upload. The registrations are waiting for eligibility review.',
            );
        }

        return response()->json([
            'created' => $created,
            'failed' => $failed,
            'message' => count($created).' records imported, '.count($failed).' records failed.',
        ], count($created) > 0 ? 201 : 200);
    }

    public function show(SeniorCitizen $senior): JsonResponse
    {
        RolePermissions::authorizeSystem(request()->user(), 'seniors.view');
        $this->authorizeScope(request(), $senior);

        return response()->json($senior->load(['barangay', 'benefit']));
    }

    public function file(Request $request, SeniorCitizen $senior, string $kind): StreamedResponse
    {
        RolePermissions::authorizeSystem($request->user(), 'seniors.view');
        // Archived records' files are only for the Admin, who manages the archive.
        abort_if($senior->trashed() && $request->user()->role !== 'admin', 404);
        $this->authorizeScope($request, $senior);
        $path = $senior->{SeniorCitizen::FILE_COLUMNS[$kind]};
        // Older records kept the valid ID in id_document_path.
        if ($kind === 'valid_id') {
            $path ??= $senior->id_document_path;
            if ($request->filled('v')) {
                $paths = array_filter(array_merge($senior->valid_id_paths ?? [], [$path]));
                $requestedPath = $request->query('v');
                abort_unless(is_string($requestedPath) && in_array($requestedPath, $paths, true), 404);
                $path = $requestedPath;
            }
        }
        /** @var FilesystemAdapter $disk */
        $disk = Storage::disk(SeniorCitizen::FILE_DISK);
        // A redeploy wipes the disk; bring the file back from its database copy first.
        abort_unless(PhotoBackup::restoreIfMissing($path) && $disk->exists($path), 404, 'This file is not available.');

        // Personal records: never kept by shared caches or on disk by the browser.
        return $disk->response($path, headers: ['Cache-Control' => 'private, no-store']);
    }

    public function update(Request $request, SeniorCitizen $senior): JsonResponse
    {
        abort_if($request->user()->role === 'president', 403, 'President edits require Head approval.');
        RolePermissions::authorizeSystem($request->user(), 'seniors.update');
        $this->authorizeScope($request, $senior);
        if ($request->input('contact_number') === $senior->contact_number) {
            // Unchanged. Older records (e.g. bulk imports) may hold a number in another format,
            // which should not block saving the rest of the record.
            $request->request->remove('contact_number');
        }
        $this->normalizeContact($request);
        // Approving a pending registration is a permission the Admin can take from the Head.
        if ($senior->status === 'pending' && $request->filled('status') && $request->input('status') !== 'pending') {
            RolePermissions::authorize($request->user(), 'approve registrations');
        }
        $data = $request->validate([...$this->rules(true), ...$this->inactiveRules($senior)], [
            'inactive_reason.required_if' => 'Choose the reason the senior is inactive.',
            'date_of_death.required_if' => 'Enter the date of death.',
            'inactive_remarks.required_if' => 'Describe the reason in the remarks.',
        ]);
        if (array_key_exists('barangay', $data)) {
            // Every senior belongs to a barangay, so an unknown name is refused rather than cleared.
            if (filled($data['barangay'])) {
                $data['barangay_id'] = Barangay::where('barangay_name', $data['barangay'])->value('id');
                abort_unless($data['barangay_id'], 422, 'The selected barangay does not exist.');
            }
            unset($data['barangay']);
        }
        if (array_key_exists('benefit', $data)) {
            $benefitId = Benefit::where('benefit_name', $data['benefit'])->where('status', 'active')->value('id');
            abort_unless($benefitId, 422, 'A valid benefit is required.');
            $data['benefit_id'] = $benefitId;
            unset($data['benefit']);
        }
        $replacedPaths = [];
        $this->storeValidIds($request, $data, $replacedPaths, $senior);
        foreach (['birth_certificate'] as $documentField) {
            if ($request->hasFile($documentField)) {
                $replacedPaths[] = $senior->{"{$documentField}_path"};
                $data["{$documentField}_path"] = PhotoBackup::store($request->file($documentField), 'senior-documents');
            }
        }
        if ($request->hasFile('profile_photo')) {
            $replacedPaths[] = $senior->photo_path;
            $data['photo_path'] = PhotoBackup::store($request->file('profile_photo'), 'senior-photos');
        }
        $newlyDeceased = false;
        if (($data['status'] ?? $senior->status) === 'inactive' && array_key_exists('inactive_reason', $data)) {
            $deceased = $data['inactive_reason'] === 'deceased';
            if ($deceased) {
                abort_unless($request->hasFile('death_certificate') || $senior->death_certificate_path, 422, 'Attach the death certificate.');
                if ($request->hasFile('death_certificate')) {
                    $replacedPaths[] = $senior->death_certificate_path;
                    $data['death_certificate_path'] = PhotoBackup::store($request->file('death_certificate'), 'senior-documents');
                }
            } else {
                $replacedPaths[] = $senior->death_certificate_path;
                $data['date_of_death'] = null;
                $data['death_certificate_path'] = null;
            }
            if ($senior->status !== 'inactive' || $senior->inactive_reason !== $data['inactive_reason']) {
                $data['inactivated_by'] = $request->user()->id;
                $data['inactivated_at'] = now();
            }
            $newlyDeceased = $deceased && $senior->inactive_reason !== 'deceased';
        } elseif (($data['status'] ?? $senior->status) !== 'inactive') {
            // Back to active or pending: the inactive reason no longer applies.
            $replacedPaths[] = $senior->death_certificate_path;
            $data = [...$data, ...array_fill_keys(['inactive_reason', 'date_of_death', 'death_certificate_path', 'inactive_remarks', 'inactivated_by', 'inactivated_at'], null)];
        }
        unset($data['death_certificate']);
        $wasPending = $senior->status === 'pending';
        $senior->update($data);
        if ($wasPending && $senior->status !== 'pending') {
            $this->notifyPresidentsOfDecision($request, $senior);
        }
        if ($newlyDeceased) {
            $this->closePendingBenefits($request, $senior);
        }
        foreach (array_filter($replacedPaths) as $replacedPath) {
            PhotoBackup::delete($replacedPath);
        }
        AuditLog::record(
            $request->user(),
            'updated',
            $senior,
            ['fields' => array_keys($data)],
            ['fields' => array_keys($senior->getChanges())],
        );

        return response()->json($senior->fresh()->load(['barangay', 'benefit']));
    }

    public function destroy(Request $request, SeniorCitizen $senior): JsonResponse
    {
        RolePermissions::authorizeSystem($request->user(), 'seniors.delete');
        $this->authorizeScope($request, $senior);
        $senior->delete();
        AuditLog::record($request->user(), 'deleted', $senior, ['status' => $senior->status]);

        return response()->json(status: 204);
    }

    /** Replace the ID set while keeping the first ID compatible with older clients. */
    private function storeValidIds(Request $request, array &$data, array &$replacedPaths, ?SeniorCitizen $senior = null): void
    {
        $files = $request->file('valid_ids') ?? ($request->hasFile('valid_id') ? [$request->file('valid_id')] : []);
        unset($data['valid_ids'], $data['valid_id']);
        if (! $files) {
            return;
        }
        if ($senior) {
            $replacedPaths = array_merge($replacedPaths, $senior->valid_id_paths ?? [], [$senior->valid_id_path]);
        }
        $data['valid_id_paths'] = array_map(fn ($file) => PhotoBackup::store($file, 'senior-documents'), $files);
        $data['valid_id_path'] = $data['valid_id_paths'][0];
    }

    private function rules(bool $sometimes = false): array
    {
        $optional = static fn (string $rule): array => $sometimes ? ['sometimes', $rule] : [$rule];

        return [
            'barangay_id' => [...$optional('integer'), 'exists:barangays,id'],
            'barangay' => [...$optional('nullable'), 'string', 'max:100'],
            'benefit' => [...$optional('required'), 'string', 'max:100'],
            'valid_id' => ['sometimes', 'nullable', 'file', 'mimes:pdf,jpg,jpeg,png', 'max:5120'],
            'valid_ids' => ['sometimes', 'array', 'min:1', 'max:10'],
            'valid_ids.*' => ['required', 'file', 'mimes:pdf,jpg,jpeg,png', 'max:5120'],
            'birth_certificate' => ['sometimes', 'nullable', 'file', 'mimes:pdf,jpg,jpeg,png', 'max:5120'],
            'profile_photo' => [...($sometimes ? ['sometimes', 'nullable'] : ['nullable']), 'image', 'mimes:jpg,jpeg,png,webp', 'max:2048'],
            'last_name' => [...$optional('required'), 'string', 'max:100'],
            'first_name' => [...$optional('required'), 'string', 'max:100'],
            'middle_name' => [...$optional('nullable'), 'string', 'max:100'],
            'suffix' => [...$optional('nullable'), 'string', 'max:20'],
            'birthdate' => [...$optional('required'), 'date', 'before_or_equal:'.now()->subYears(60)->toDateString()],
            'place_of_birth' => [...$optional('nullable'), 'string', 'max:150'],
            'sex' => [...$optional('required'), Rule::in(['male', 'female'])],
            'contact_number' => [...$optional('required'), 'regex:/^\+639\d{9}$/'],
            'address' => [...$optional('nullable'), 'string', 'max:1000'],
            'civil_status' => [...$optional('nullable'), 'string', 'max:50'],
            'educational_attainment' => [...$optional('nullable'), 'string', 'max:255'],
            'other_skills' => [...$optional('nullable'), 'string', 'max:255'],
            'family_composition' => [...$optional('nullable'), 'string', 'max:10000'],
            'association_name' => [...$optional('nullable'), 'string', 'max:150'],
            'association_address' => [...$optional('nullable'), 'string', 'max:255'],
            'association_membership_date' => [...$optional('nullable'), 'date'],
            'association_position' => [...$optional('nullable'), 'string', 'max:100'],
            'living_arrangement' => [...$optional('nullable'), 'string', 'max:100'],
            'registration_date' => [...$optional('nullable'), 'date'],
            'status' => [...$optional('nullable'), Rule::in(['active', 'pending', 'inactive'])],
        ];
    }

    /**
     * Blocks registering a senior who is already on record with the same name and birthdate,
     * ignoring letter case and extra spaces. Archived records count too: they are restored
     * from the archive rather than registered again.
     */
    private function abortIfDuplicate(Request $request, array $data): void
    {
        $existing = $this->findDuplicate($data);
        if (! $existing) {
            return;
        }

        abort_unless($this->withinScope($request, $existing), 422, 'Possible duplicate: contact the Admin to review this registration.');
        abort(422, $existing->trashed()
            ? "Possible duplicate: an archived record (OSCA ID {$existing->osca_id_number}) has the same name and birthdate. Ask the Admin to restore it instead of registering again."
            : "Possible duplicate: a senior with the same name and birthdate is already registered (OSCA ID {$existing->osca_id_number}). The record was not saved.");
    }

    /**
     * Store PH mobile numbers as +639XXXXXXXXX, accepting the local 09XXXXXXXXX form too.
     */
    private function normalizeContact(Request $request): void
    {
        if (! $request->filled('contact_number')) {
            return;
        }
        $digits = preg_replace('/\D/', '', (string) $request->input('contact_number'));
        if (str_starts_with($digits, '0')) {
            $digits = '63'.substr($digits, 1);
        }
        $request->merge(['contact_number' => '+'.$digits]);
    }

    /** Why a senior can be made inactive, with the documentation each reason needs. */
    private function inactiveRules(SeniorCitizen $senior): array
    {
        return [
            'inactive_reason' => ['nullable', 'required_if:status,inactive', Rule::in(SeniorCitizen::INACTIVE_REASONS)],
            'date_of_death' => ['nullable', 'required_if:inactive_reason,deceased', 'date', 'before_or_equal:today', 'after_or_equal:'.$senior->birthdate->toDateString()],
            'death_certificate' => ['nullable', 'file', 'mimes:pdf,jpg,jpeg,png', 'max:5120'],
            'inactive_remarks' => ['nullable', 'required_if:inactive_reason,other', 'string', 'max:500'],
        ];
    }

    /** Benefit records still waiting for release are closed, so nothing is paid after a death. */
    private function closePendingBenefits(Request $request, SeniorCitizen $senior): void
    {
        $senior->transactions()->where('status', 'pending')->update([
            'status' => 'failed',
            'remarks' => 'Senior deceased on '.$senior->date_of_death->format('F j, Y').'.',
            'updated_by' => $request->user()->id,
            'updated_at' => now(),
        ]);
    }

    private function authorizeScope(Request $request, SeniorCitizen $senior): void
    {
        abort_unless($this->withinScope($request, $senior), 403, 'This record is outside your barangay.');
    }

    private function withinScope(Request $request, SeniorCitizen $senior): bool
    {
        $user = $request->user();
        return $user->role !== 'president' || ($user->barangay_id !== null && $user->barangay_id === $senior->barangay_id);
    }

    private function nextOscaId(): string
    {
        $year = now()->year;
        $last = SeniorCitizen::withTrashed()
            ->where('osca_id_number', 'like', "BSC-{$year}-%")
            ->orderByDesc('osca_id_number')
            ->value('osca_id_number');

        return sprintf('BSC-%d-%04d', $year, $last ? ((int) substr($last, -4)) + 1 : 1);
    }
}
