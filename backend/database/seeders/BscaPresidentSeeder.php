<?php

namespace Database\Seeders;

use App\Models\Barangay;
use App\Models\User;
use Illuminate\Database\Seeder;
use Illuminate\Support\Str;
use Spatie\Permission\Models\Role;

/**
 * Creates one BSCA president account per official barangay. A barangay that already has its own
 * president account is skipped, and existing BSCA accounts are left untouched so a re-run never
 * resets a password a president has since changed.
 */
class BscaPresidentSeeder extends Seeder
{
    public function run(): void
    {
        if (app()->environment('production')) {
            throw new \RuntimeException('Demo seeding is disabled in production. Provision real accounts separately.');
        }

        Role::findOrCreate('president', 'web');

        $created = 0;
        $temporaryPassword = env('OSCA_BSCA_DEFAULT_PASSWORD')
            ?: (env('OSCA_DEMO_PASSWORD') ?: Str::password(20));
        foreach (DatabaseSeeder::BARANGAYS as $name) {
            $barangay = Barangay::firstOrCreate(['barangay_name' => $name]);
            $email = 'bsca.'.Str::slug($name).'@osca-bulan.gov.ph';

            $hasOtherPresident = User::where('role', 'president')
                ->where('barangay_id', $barangay->id)
                ->where('email', '!=', $email)
                ->exists();
            if ($hasOtherPresident || User::withTrashed()->where('email', $email)->exists()) {
                continue;
            }

            $president = User::create([
                'name' => "BSCA - {$name}",
                'first_name' => 'BSCA',
                'last_name' => $name,
                'email' => $email,
                'password' => $temporaryPassword,
                'role' => 'president',
                'barangay_id' => $barangay->id,
                'address' => "{$name}, Bulan, Sorsogon",
                'status' => 'active',
                'must_change_password' => true,
            ]);
            // The office provisions these accounts, so they skip email verification.
            $president->forceFill(['email_verified_at' => now()])->save();
            $president->syncRoles(['president']);
            $created++;
        }

        $this->command?->info("Created {$created} BSCA president accounts.");
    }
}
