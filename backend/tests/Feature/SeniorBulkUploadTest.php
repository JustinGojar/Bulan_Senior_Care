<?php

namespace Tests\Feature;

use App\Models\Barangay;
use App\Models\Benefit;
use App\Models\SeniorCitizen;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Storage;
use Tests\TestCase;

class SeniorBulkUploadTest extends TestCase
{
    use RefreshDatabase;

    public function test_bulk_import_still_succeeds_when_reviewer_notification_fails(): void
    {
        User::factory()->create(['role' => 'head', 'status' => 'active']);
        \App\Models\Notification::creating(static function (): void {
            throw new \RuntimeException('Notification service unavailable');
        });

        try {
            $this->test_president_can_bulk_import_into_their_barangay();
        } finally {
            \App\Models\Notification::flushEventListeners();
        }
    }

    public function test_single_registration_still_succeeds_when_reviewer_notification_fails(): void
    {
        User::factory()->create(['role' => 'head', 'status' => 'active']);
        \App\Models\Notification::creating(static function (): void {
            throw new \RuntimeException('Notification service unavailable');
        });

        try {
            $this->test_president_can_create_pending_senior_without_document_files();
        } finally {
            \App\Models\Notification::flushEventListeners();
        }
    }

    public function test_head_cannot_register_or_bulk_import_seniors(): void
    {
        $head = User::factory()->create(['role' => 'head']);

        $this->actingAs($head, 'sanctum')->postJson('/api/seniors', [])->assertForbidden();
        $this->postJson('/api/seniors/bulk', ['records' => [[]]])->assertForbidden();

        $this->assertDatabaseCount('senior_citizens', 0);
    }

    public function test_president_can_create_pending_senior_without_document_files(): void
    {
        $barangay = Barangay::create([
            'barangay_name' => 'Bulusan',
            'municipality' => 'Bulan',
            'province' => 'Sorsogon',
        ]);

        /** @var User $user */
        $user = User::factory()->create([
            'role' => 'president',
            'barangay_id' => $barangay->id,
        ]);

        Benefit::create([
            'benefit_name' => 'Social Pension',
            'benefit_type' => 'social_pension',
            'min_age' => 60,
            'max_age' => null,
            'amount' => 3000,
            'funding_source' => 'national',
            'schedule' => 'quarterly',
            'description' => 'Social pension',
            'status' => 'active',
        ]);

        $response = $this->actingAs($user, 'sanctum')->postJson('/api/seniors', [
            'privacy_consent' => true,
            'privacy_consent_version' => '2026-10-07',
            'first_name' => 'Juan',
            'middle_name' => 'A.',
            'last_name' => 'Dela Cruz',
            'birthdate' => '1960-01-01',
            'sex' => 'male',
            'contact_number' => '09123456789',
            'barangay' => 'Bulusan',
            'benefit' => 'Social Pension',
            'status' => 'pending',
        ]);

        $response->assertStatus(201);
        $this->assertDatabaseHas('senior_citizens', [
            'first_name' => 'Juan',
            'last_name' => 'Dela Cruz',
            'status' => 'pending',
        ]);
        $this->assertDatabaseHas('audit_logs', [
            'actor_id' => $user->id,
            'action' => 'created',
            'target_type' => SeniorCitizen::class,
        ]);
    }

    public function test_president_can_bulk_import_into_their_barangay(): void
    {
        // Migrations already seed the barangays, so the president is assigned to the existing one.
        $barangay = Barangay::firstOrCreate(['barangay_name' => 'Zone 8']);
        /** @var User $user */
        $user = User::factory()->create(['role' => 'president', 'barangay_id' => $barangay->id]);

        Benefit::create([
            'benefit_name' => 'Social Pension',
            'benefit_type' => 'social_pension',
            'min_age' => 60,
            'max_age' => null,
            'amount' => 3000,
            'funding_source' => 'national',
            'schedule' => 'quarterly',
            'description' => 'Social pension',
            'status' => 'active',
        ]);

        $response = $this->actingAs($user, 'sanctum')->postJson('/api/seniors/bulk', [
            'records' => [[
                'first_name' => 'Maria',
                'last_name' => 'Santos',
                'birthdate' => '1960-01-01',
                'place_of_birth' => 'Bulan, Sorsogon',
                'sex' => 'female',
                'contact_number' => '09123456789',
                'barangay' => 'Zone 8',
                'civil_status' => 'Married',
                'educational_attainment' => 'College graduate',
                'other_skills' => 'Singer',
                'family_composition' => 'Ana Garbin | Daughter | 38',
                'association_name' => 'Senior Citizens Association of Zone 8',
                'association_address' => 'Zone 8, Bulan, Sorsogon',
                'association_membership_date' => '2019-06-10',
                'association_position' => 'Member',
                'benefit' => 'Social Pension',
            ]],
        ]);

        $response->assertCreated()->assertJsonCount(1, 'created');
        $this->assertDatabaseHas('senior_citizens', ['first_name' => 'Maria', 'last_name' => 'Santos', 'barangay_id' => $barangay->id]);
        $this->assertDatabaseHas('senior_citizens', [
            'first_name' => 'Maria',
            'place_of_birth' => 'Bulan, Sorsogon',
            'association_name' => 'Senior Citizens Association of Zone 8',
            'association_position' => 'Member',
        ]);
    }

    public function test_multipart_bulk_import_saves_all_three_private_files_only_for_valid_rows(): void
    {
        Storage::fake(SeniorCitizen::FILE_DISK);
        $admin = User::factory()->create(['role' => 'admin']);
        Benefit::create([
            'benefit_name' => 'Social Pension', 'benefit_type' => 'social_pension',
            'min_age' => 60, 'amount' => 3000, 'funding_source' => 'national',
            'schedule' => 'quarterly', 'status' => 'active',
        ]);
        $row = [
            'first_name' => 'Maria', 'last_name' => 'Santos', 'birthdate' => '1960-01-01',
            'sex' => 'female', 'contact_number' => '09123456789',
            'barangay' => 'Zone 8', 'benefit' => 'Social Pension',
        ];
        $png = base64_decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yS9kAAAAASUVORK5CYII=');
        $columns = ['profile_photo' => 'photo_path', 'valid_id' => 'valid_id_path', 'birth_certificate' => 'birth_certificate_path'];
        foreach ($columns as $field => $column) {
            $row[$field] = UploadedFile::fake()->createWithContent($field.'.png', $png.$field);
        }
        $invalid = array_merge($row, [
            'first_name' => 'Invalid',
            'valid_id' => UploadedFile::fake()->createWithContent('id.txt', 'invalid image'),
        ]);
        $this->actingAs($admin, 'sanctum')->post('/api/seniors/bulk', ['records' => [$invalid, $row]], ['Accept' => 'application/json'])
            ->assertCreated()->assertJsonPath('failed.0.row', 2)->assertJsonPath('created.0.row', 3);

        $senior = SeniorCitizen::sole();
        $this->assertSame('Maria', $senior->first_name);
        $this->assertSame([$senior->valid_id_path], $senior->valid_id_paths);
        foreach ($columns as $field => $column) {
            $path = $senior->$column;
            $this->assertSame($png.$field, Storage::disk(SeniorCitizen::FILE_DISK)->get($path));
            $this->assertDatabaseHas('stored_photos', ['path' => $path, 'contents' => base64_encode($png.$field)]);
        }
        $this->assertCount(3, Storage::disk(SeniorCitizen::FILE_DISK)->allFiles());
    }

    public function test_bulk_workbook_keeps_references_and_stores_pdf_profile_and_both_ids(): void
    {
        Storage::fake(SeniorCitizen::FILE_DISK);
        Benefit::create([
            'benefit_name' => 'Social Pension', 'benefit_type' => 'social_pension',
            'min_age' => 60, 'amount' => 3000, 'funding_source' => 'national',
            'schedule' => 'quarterly', 'status' => 'active',
        ]);
        $fields = [
            'osca_id_number' => 'BSC-2026-0042', 'first_name' => 'Maria', 'last_name' => 'Santos',
            'birthdate' => '1960-01-01', 'sex' => 'female', 'contact_number' => '09123456789',
            'barangay' => 'Zone 8', 'benefit' => 'Social Pension', 'workbook_age' => '66',
            'profile_picture_filename' => 'Scans/profile.pdf', 'valid_id_filename_s' => 'front.pdf; back.pdf',
            'birth_certificate_filename' => 'birth.pdf',
            'profile_photo' => UploadedFile::fake()->createWithContent('profile.pdf', '%PDF-1.4 profile'),
            'valid_ids' => [
                UploadedFile::fake()->createWithContent('front.pdf', '%PDF-1.4 front'),
                UploadedFile::fake()->createWithContent('back.pdf', '%PDF-1.4 back'),
            ],
        ];
        $this->actingAs(User::factory()->create(['role' => 'admin']), 'sanctum')
            ->post('/api/seniors/bulk', ['records' => [$fields]], ['Accept' => 'application/json'])
            ->assertCreated()->assertJsonCount(0, 'failed');
        $senior = SeniorCitizen::sole();
        $this->assertSame($fields['osca_id_number'], $senior->osca_id_number);
        $this->assertSame('birth.pdf', $senior->workbook_details['birth_certificate_filename']);
        $this->assertNull($senior->birth_certificate_path);
        $disk = Storage::disk(SeniorCitizen::FILE_DISK);
        $this->assertSame('%PDF-1.4 profile', $disk->get($senior->photo_path));
        $this->assertSame($senior->valid_id_paths[0], $senior->valid_id_path);
        $this->assertSame(['%PDF-1.4 front', '%PDF-1.4 back'], array_map(fn ($path) => $disk->get($path), $senior->valid_id_paths));
    }

    public function test_bulk_import_returns_row_error_for_underage_record(): void
    {
        $barangay = Barangay::create(['barangay_name' => 'Zone 8']);
        /** @var User $user */
        $user = User::factory()->create(['role' => 'president', 'barangay_id' => $barangay->id]);
        $cutoffDate = now()->subYears(60)->toDateString();

        $response = $this->actingAs($user, 'sanctum')->postJson('/api/seniors/bulk', [
            'records' => [[
                'first_name' => 'Antonio Miguel',
                'last_name' => 'Reyes',
                'birthdate' => '1967-03-24',
                'sex' => 'male',
                'contact_number' => '09000000000',
                'barangay' => 'Zone 8',
                'benefit' => 'Social Pension',
            ]],
        ]);

        $response->assertOk()->assertJsonPath('failed.0.row', 2);
        $response->assertJsonPath('failed.0.message', "The birthdate field must be a date before or equal to {$cutoffDate}.");
    }

    public function test_super_admin_can_register_and_bulk_import_seniors(): void
    {
        /** @var User $admin */
        $admin = User::factory()->create(['role' => 'admin']);
        Benefit::create([
            'benefit_name' => 'Social Pension',
            'benefit_type' => 'social_pension',
            'min_age' => 60,
            'amount' => 3000,
            'funding_source' => 'national',
            'schedule' => 'quarterly',
            'status' => 'active',
        ]);

        $this->actingAs($admin, 'sanctum')->postJson('/api/seniors', [
            'privacy_consent' => true,
            'privacy_consent_version' => '2026-10-07',
            'first_name' => 'Juan',
            'last_name' => 'Dela Cruz',
            'birthdate' => '1960-01-01',
            'sex' => 'male',
            'contact_number' => '09123456789',
            'barangay' => 'Bulusan',
            'benefit' => 'Social Pension',
        ])->assertCreated();

        $this->actingAs($admin, 'sanctum')->postJson('/api/seniors/bulk', [
            'records' => [[
                'first_name' => 'Maria',
                'last_name' => 'Santos',
                'birthdate' => '1960-02-02',
                'sex' => 'female',
                'contact_number' => '09123456789',
                'barangay' => 'Bulusan',
                'benefit' => 'Social Pension',
            ]],
        ])->assertCreated();

        $this->assertSame(2, SeniorCitizen::count());
    }

    public function test_admin_can_create_non_president_accounts_without_barangay_assignment(): void
    {
        /** @var User $admin */
        $admin = User::factory()->create(['role' => 'admin']);

        $response = $this->actingAs($admin, 'sanctum')->postJson('/api/admin/users', [
            'first_name' => 'Mina',
            'middle_name' => 'A.',
            'last_name' => 'Talag',
            'email' => 'head.ops@example.com',
            'contact_number' => '09112223344',
            'birthdate' => '1984-06-04',
            'role' => 'head',
            'status' => 'inactive',
            'password' => 'Password!23',
            'password_confirmation' => 'Password!23',
        ]);

        $response->assertCreated();
        $this->assertDatabaseHas('users', [
            'email' => 'head.ops@example.com',
            'role' => 'head',
            'barangay_id' => null,
            'status' => 'inactive',
        ]);
    }
}
