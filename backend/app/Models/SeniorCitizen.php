<?php

namespace App\Models;

use App\Support\AgeThresholdNotifier;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\SoftDeletes;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\BelongsToMany;
use Illuminate\Database\Eloquent\Relations\HasMany;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Str;

class SeniorCitizen extends Model
{
    use HasFactory, SoftDeletes;

    /**
     * Photos, IDs, birth certificates and benefit proofs live on the private disk and are only
     * served through signed-in, barangay-scoped API routes, never from /storage.
     */
    public const FILE_DISK = 'local';

    /**
     * Why a record can be inactive. A death also needs its date and certificate; "not_eligible"
     * is a registration rejected during eligibility review.
     */
    public const INACTIVE_REASONS = ['deceased', 'transferred', 'withdrawn', 'duplicate', 'not_eligible', 'other'];

    /** The file kinds the API serves, mapped to the column holding each path. */
    public const FILE_COLUMNS = [
        'photo' => 'photo_path',
        'id_document' => 'id_document_path',
        'valid_id' => 'valid_id_path',
        'birth_certificate' => 'birth_certificate_path',
        'death_certificate' => 'death_certificate_path',
    ];

    protected $fillable = [
        'osca_id_number', 'barangay_id', 'benefit_id', 'encoded_by', 'last_name', 'first_name',
        'middle_name', 'suffix', 'birthdate', 'place_of_birth', 'sex', 'contact_number', 'address',
        'civil_status', 'educational_attainment', 'other_skills', 'family_composition',
        'association_name', 'association_address', 'association_membership_date', 'association_position',
        'living_arrangement', 'registration_date', 'status',
        'photo_path', 'id_document_path', 'valid_id_path', 'valid_id_paths', 'birth_certificate_path', 'workbook_details',
        'privacy_consent_version', 'privacy_consent_at',
        'inactive_reason', 'date_of_death', 'death_certificate_path', 'inactive_remarks',
        'inactivated_by', 'inactivated_at',
        'review_note', 'review_flagged_by', 'review_flagged_at',
    ];

    /** Clears the "In review" flag on a record. */
    public const CLEARED_REVIEW = ['review_note' => null, 'review_flagged_by' => null, 'review_flagged_at' => null];

    /** Part of every cached senior list key; bumping it makes those lists reload. */
    public const LIST_CACHE_VERSION_KEY = 'seniors:list-version';

    protected static function booted(): void
    {
        // A saved, archived or restored record must show up in the next list request.
        $bumpListVersion = fn () => Cache::forever(self::LIST_CACHE_VERSION_KEY, (string) Str::uuid());
        static::saved($bumpListVersion);
        static::deleted($bumpListVersion);
        static::restored($bumpListVersion);

        // "In review" only applies to a pending registration whose documents still need fixing:
        // it ends once the record is reviewed (approved or rejected) or new documents come in.
        static::saving(function (SeniorCitizen $senior) {
            if ($senior->review_note !== null && ! $senior->isDirty('review_note')
                && ($senior->status !== 'pending' || $senior->isDirty(['valid_id_path', 'valid_id_paths', 'birth_certificate_path']))) {
                $senior->fill(self::CLEARED_REVIEW);
            }
        });

        // Alert the barangay president as soon as a senior becomes active (e.g. approved)
        // or has their birthdate corrected, instead of waiting for the daily check.
        static::saved(function (SeniorCitizen $senior) {
            if ($senior->status === 'active'
                && ($senior->wasRecentlyCreated || $senior->wasChanged(['status', 'birthdate']))) {
                AgeThresholdNotifier::notify($senior);
            }
        });
    }

    protected function casts(): array
    {
        return [
            'valid_id_paths' => 'array',
            'workbook_details' => 'array',
            'birthdate' => 'date',
            'registration_date' => 'date',
            'privacy_consent_at' => 'datetime',
            'date_of_death' => 'date',
            'inactivated_at' => 'datetime',
            'review_flagged_at' => 'datetime',
        ];
    }

    public function getRouteKeyName(): string
    {
        return 'osca_id_number';
    }

    public function barangay(): BelongsTo
    {
        return $this->belongsTo(Barangay::class);
    }

    public function encoder(): BelongsTo
    {
        return $this->belongsTo(User::class, 'encoded_by');
    }

    /** Who recorded the senior as inactive (e.g. deceased). */
    public function inactivator(): BelongsTo
    {
        return $this->belongsTo(User::class, 'inactivated_by');
    }

    /** The program the senior is enrolled in. */
    public function benefit(): BelongsTo
    {
        return $this->belongsTo(Benefit::class);
    }

    /** Benefit records: one per release the senior was listed for. */
    public function benefits(): BelongsToMany
    {
        return $this->belongsToMany(Benefit::class, 'benefit_transactions')->withPivot(['amount', 'status', 'period_label', 'date_distributed']);
    }

    public function transactions(): HasMany
    {
        return $this->hasMany(BenefitTransaction::class, 'senior_citizen_id');
    }
}
