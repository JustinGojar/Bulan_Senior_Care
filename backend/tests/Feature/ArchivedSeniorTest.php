<?php

namespace Tests\Feature;

use App\Models\Barangay;
use App\Models\Benefit;
use App\Models\BenefitTransaction;
use App\Models\SeniorCitizen;
use App\Models\User;
use App\Support\PhotoBackup;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Storage;
use Tests\TestCase;

class ArchivedSeniorTest extends TestCase
{
    use RefreshDatabase;

    public function test_archive_filters_search_and_paginate_archived_records(): void
    {
        $calpi = Barangay::create(['barangay_name' => 'Calpi']);
        $tigbao = Barangay::create(['barangay_name' => 'Tigbao']);
        $pension = Benefit::create(['benefit_name' => 'Social Pension', 'benefit_type' => 'social_pension', 'min_age' => 60, 'amount' => 3000, 'funding_source' => 'national', 'schedule' => 'quarterly', 'status' => 'active']);
        $admin = User::factory()->create(['role' => 'admin', 'status' => 'active']);

        $match = SeniorCitizen::create([
            'osca_id_number' => 'BSC-2026-9002', 'barangay_id' => $calpi->id, 'benefit_id' => $pension->id,
            'encoded_by' => $admin->id, 'first_name' => 'Lola', 'last_name' => 'Reyes', 'birthdate' => '1940-01-01',
            'sex' => 'female', 'registration_date' => '2026-01-01', 'status' => 'inactive',
        ]);
        $match->delete();

        $other = SeniorCitizen::create([
            'osca_id_number' => 'BSC-2026-9003', 'barangay_id' => $tigbao->id, 'benefit_id' => $pension->id,
            'encoded_by' => $admin->id, 'first_name' => 'Jose', 'last_name' => 'Cruz', 'birthdate' => '1942-01-01',
            'sex' => 'male', 'registration_date' => '2026-01-01', 'status' => 'active',
        ]);
        $other->delete();

        $this->actingAs($admin, 'sanctum')
            ->getJson('/api/seniors/archive?search=Lola%20Reyes&barangay=Calpi&benefit=Social%20Pension&sex=female&status=inactive&per_page=1')
            ->assertOk()
            ->assertJsonPath('total', 1)
            ->assertJsonPath('data.0.osca_id_number', 'BSC-2026-9002');
    }

    public function test_archived_record_keeps_its_information_and_files_for_the_admin(): void
    {
        Storage::fake('local');
        $barangay = Barangay::create(['barangay_name' => 'Calpi']);
        $pension = Benefit::create(['benefit_name' => 'Social Pension', 'benefit_type' => 'social_pension', 'min_age' => 60, 'amount' => 3000, 'funding_source' => 'national', 'schedule' => 'quarterly', 'status' => 'active']);
        $admin = User::factory()->create(['role' => 'admin', 'status' => 'active']);
        $president = User::factory()->create(['role' => 'president', 'status' => 'active', 'barangay_id' => $barangay->id]);
        $certificate = UploadedFile::fake()->create('certificate.pdf', 100, 'application/pdf')->store('senior-documents', 'local');
        $senior = SeniorCitizen::create([
            'osca_id_number' => 'BSC-2026-9001', 'barangay_id' => $barangay->id, 'benefit_id' => $pension->id,
            'encoded_by' => $president->id, 'first_name' => 'Lola', 'last_name' => 'Reyes', 'birthdate' => '1940-01-01',
            'sex' => 'female', 'registration_date' => '2026-01-01', 'status' => 'inactive',
            'inactive_reason' => 'deceased', 'date_of_death' => '2026-10-01', 'death_certificate_path' => $certificate,
        ]);

        $this->actingAs($admin, 'sanctum')->deleteJson('/api/seniors/BSC-2026-9001')->assertNoContent();
        $this->assertSoftDeleted($senior);

        $this->getJson('/api/seniors/archive')
            ->assertOk()
            ->assertJsonPath('data.0.osca_id_number', 'BSC-2026-9001')
            ->assertJsonPath('data.0.barangay.barangay_name', 'Calpi')
            ->assertJsonPath('data.0.benefit.benefit_name', 'Social Pension')
            ->assertJsonPath('data.0.inactive_reason', 'deceased')
            ->assertJsonPath('data.0.archived_by', $admin->name);
        $this->get('/api/seniors/BSC-2026-9001/files/death_certificate')->assertOk();

        $this->actingAs($president, 'sanctum')
            ->getJson('/api/seniors/BSC-2026-9001/files/death_certificate')
            ->assertNotFound();
    }

    public function test_only_admin_can_permanently_delete_archived_records_and_their_files(): void
    {
        Storage::fake('local');
        $barangay = Barangay::create(['barangay_name' => 'Calpi']);
        $pension = Benefit::create(['benefit_name' => 'Social Pension', 'benefit_type' => 'social_pension', 'min_age' => 60, 'amount' => 3000, 'funding_source' => 'national', 'schedule' => 'quarterly', 'status' => 'active']);
        $admin = User::factory()->create(['role' => 'admin', 'status' => 'active']);
        $president = User::factory()->create(['role' => 'president', 'status' => 'active', 'barangay_id' => $barangay->id]);
        $photo = PhotoBackup::store(UploadedFile::fake()->image('photo.jpg'), 'senior-photos');
        $validId = PhotoBackup::store(UploadedFile::fake()->image('valid-id.jpg'), 'senior-documents');
        $proof = UploadedFile::fake()->create('proof.pdf', 100, 'application/pdf')->store('benefit-proofs', 'local');
        $senior = SeniorCitizen::create([
            'osca_id_number' => 'BSC-2026-9004', 'barangay_id' => $barangay->id, 'benefit_id' => $pension->id,
            'encoded_by' => $president->id, 'first_name' => 'Ana', 'last_name' => 'Santos', 'birthdate' => '1941-01-01',
            'sex' => 'female', 'registration_date' => '2026-01-01', 'status' => 'inactive',
            'photo_path' => $photo, 'valid_id_paths' => [$validId],
        ]);
        BenefitTransaction::create([
            'senior_citizen_id' => $senior->id, 'benefit_id' => $pension->id, 'distributed_by' => $president->id,
            'amount' => 3000, 'status' => 'released', 'attachment_path' => $proof,
        ]);
        $senior->delete();

        $this->actingAs($president, 'sanctum')
            ->deleteJson('/api/seniors/archive/BSC-2026-9004')
            ->assertForbidden();
        Storage::disk('local')->assertExists([$photo, $validId, $proof]);
        $this->assertSoftDeleted($senior);

        $this->actingAs($admin, 'sanctum')
            ->deleteJson('/api/seniors/archive/BSC-2026-9004')
            ->assertNoContent();

        $this->assertDatabaseMissing('senior_citizens', ['id' => $senior->id]);
        $this->assertDatabaseHas('audit_logs', [
            'action' => 'permanently_deleted',
            'target_type' => SeniorCitizen::class,
            'target_id' => $senior->id,
        ]);
        $this->assertDatabaseMissing('benefit_transactions', ['senior_citizen_id' => $senior->id]);
        $this->assertDatabaseMissing('stored_photos', ['path' => $photo]);
        $this->assertDatabaseMissing('stored_photos', ['path' => $validId]);
        Storage::disk('local')->assertMissing([$photo, $validId, $proof]);
    }
}
