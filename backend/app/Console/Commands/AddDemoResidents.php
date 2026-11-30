<?php

namespace App\Console\Commands;

use App\Models\Barangay;
use App\Models\Benefit;
use App\Models\BenefitTransaction;
use App\Models\SeniorCitizen;
use App\Models\User;
use App\Support\AgeThresholdNotifier;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\File;
use Illuminate\Support\Str;
use Symfony\Component\Process\Process;

class AddDemoResidents extends Command
{
    protected $signature = 'osca:add-demo-residents {--python=python : Python with Pillow 10.1+ and ReportLab}';

    protected $description = 'Add fifteen fictional senior registrations and their private specimen documents per barangay';

    public function handle(): int
    {
        $places = Barangay::orderBy('id')->get(['id', 'barangay_name']);
        $existing = SeniorCitizen::withTrashed()->where('osca_id_number', 'like', 'DEMO-BSC-%')
            ->pluck('osca_id_number')->flip();
        $needed = $places->filter(function ($place) use ($existing) {
            for ($slot = 1; $slot <= 15; $slot++) {
                if (! $existing->has(sprintf('DEMO-BSC-%03d-%02d', $place->id, $slot))) {
                    return true;
                }
            }
            return false;
        })->values();
        if ($needed->isEmpty()) {
            $this->info('No new demo registrations needed.');
            return self::SUCCESS;
        }

        $presidents = User::where('role', 'president')->where('status', 'active')->pluck('id', 'barangay_id');
        $reviewer = User::whereIn('role', ['head', 'admin'])->where('status', 'active')->orderBy('id')->firstOrFail();
        $programs = Benefit::where('status', 'active')->get()->keyBy('benefit_type');
        foreach (['social_pension', ...AgeThresholdNotifier::PROGRAM_TYPES] as $type) {
            if (! $programs->has($type)) {
                $this->error("Missing active benefit program: $type");
                return self::FAILURE;
            }
        }
        foreach ($needed as $place) {
            if (! $presidents->has($place->id)) {
                $this->error("Missing active barangay president for {$place->barangay_name}.");
                return self::FAILURE;
            }
        }

        $date = now('Asia/Manila')->startOfDay();
        $assets = database_path('fixtures/senior-demo');
        $temp = sys_get_temp_dir().'/osca-fixtures-'.Str::uuid();
        File::makeDirectory($temp, 0700);
        try {
            $this->info('Rendering personalized certificates and ID cards.');
            $process = new Process([$this->option('python'), "$assets/render.py", $temp]);
            $process->setInput(json_encode(['date' => $date->toDateString(), 'barangays' => $needed], JSON_THROW_ON_ERROR));
            $process->setTimeout(600)->mustRun();
            $rows = json_decode(File::get("$temp/records.json"), true, flags: JSON_THROW_ON_ERROR);
            $count = DB::transaction(function () use ($rows, $existing, $assets, $temp, $programs, $presidents, $reviewer, $date) {
                $count = 0;
                foreach ($rows as $row) {
                    $id = $row['osca_id_number'];
                    if ($existing->has($id)) {
                        continue;
                    }
                    $encoder = $presidents[$row['barangay_id']];
                    $docs = "senior-documents/$id";
                    $photo = "senior-photos/$id.jpg";
                    // Each senior owns their paths. The file endpoint restores these private backups on demand.
                    foreach ([
                        [$photo, "$assets/{$row['sex']}.jpg", 'image/jpeg'],
                        ["$docs.pdf", "$temp/$id.pdf", 'application/pdf'],
                        ["$docs-front.png", "$temp/$id-front.png", 'image/png'],
                        ["$docs-back.png", "$temp/$id-back.png", 'image/png'],
                    ] as [$path, $source, $mime]) {
                        DB::table('stored_photos')->updateOrInsert(['path' => $path], [
                            'mime_type' => $mime, 'contents' => base64_encode(File::get($source)),
                            'created_at' => now(), 'updated_at' => now(),
                        ]);
                    }
                    $senior = new SeniorCitizen($row + [
                        'encoded_by' => $encoder, 'photo_path' => $photo, 'birth_certificate_path' => "$docs.pdf",
                        'valid_id_path' => "$docs-front.png", 'valid_id_paths' => ["$docs-front.png", "$docs-back.png"],
                    ]);
                    $reviewed = $senior->registration_date->copy()->addDay()->setHour(10);
                    if ($senior->review_note) {
                        $senior->fill(['review_flagged_by' => $reviewer->id, 'review_flagged_at' => $reviewed]);
                    } elseif ($senior->inactive_reason) {
                        $senior->fill(['inactivated_by' => $reviewer->id, 'inactivated_at' => $reviewed]);
                    }
                    $benefits = [];
                    if ($senior->status === 'active') {
                        $benefits[] = $programs['social_pension'];
                        $age = (int) $senior->birthdate->diffInYears($date);
                        foreach (AgeThresholdNotifier::MILESTONE_AGES as $type => $ages) {
                            if (in_array($age, $ages, true)) {
                                $benefits[] = $programs[$type];
                            }
                        }
                        $senior->benefit_id = end($benefits)->id;
                    }
                    $senior->saveQuietly();
                    foreach ($benefits as $benefit) {
                        $released = $benefit->benefit_type === 'social_pension' && ! str_ends_with($id, '-05');
                        BenefitTransaction::create([
                            'senior_citizen_id' => $senior->id, 'benefit_id' => $benefit->id,
                            'distributed_by' => $reviewer->id, 'created_by' => $reviewer->id, 'updated_by' => $reviewer->id,
                            'period_label' => $date->format('F Y'), 'amount' => $benefit->amount,
                            'status' => $released ? 'released' : 'pending', 'date_distributed' => $released ? $date : null,
                            'reference_number' => $released ? "$id-SP" : null, 'remarks' => 'Fictional demo benefit.',
                        ]);
                    }
                    $count++;
                }
                return $count;
            });
            Cache::forever(SeniorCitizen::LIST_CACHE_VERSION_KEY, (string) Str::uuid());
            $this->info("Added $count demo residents.");
        } finally {
            File::deleteDirectory($temp);
        }
        return self::SUCCESS;
    }
}
