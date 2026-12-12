<?php

namespace App\Support;

use App\Jobs\DeliverAdvisory;
use App\Models\SeniorCitizen;
use App\Models\User;

class AdvisoryDispatcher
{
    public static function forPendingSenior(SeniorCitizen $senior): void
    {
        if (! AdvisorySettings::enabled('email_advisories')) {
            return;
        }

        $presidents = User::query()
            ->where('role', 'president')
            ->where('status', 'active')
            ->where('barangay_id', $senior->barangay_id)
            ->get(['email']);

        foreach ($presidents as $president) {
            self::email($president->email);
        }
    }

    /** @param  array<int, int>|null  $barangayIds  The release batch; null notifies every barangay. */
    public static function forBenefitRelease(string $benefitName, string $periodLabel, string $releaseDate, ?array $barangayIds = null): void
    {
        if (! AdvisorySettings::enabled('email_advisories')) {
            return;
        }

        $schedule = ['name' => $benefitName, 'period' => $periodLabel, 'date' => $releaseDate];
        User::query()
            ->where('role', 'president')
            ->where('status', 'active')
            ->when($barangayIds !== null, fn ($presidents) => $presidents->whereIn('barangay_id', $barangayIds))
            ->select(['id', 'email'])
            ->chunkById(100, function ($presidents) use ($schedule): void {
                foreach ($presidents as $president) {
                    self::email($president->email, $schedule);
                }
            });
    }

    /**
     * Emails one barangay president (e.g. a milestone grant to claim, documents to fix, or a
     * registration decision). Sent right after the response instead of through the queue, so
     * it goes out even when no queue worker is running.
     */
    public static function emailPresident(User $president): void
    {
        if (AdvisorySettings::enabled('email_advisories') && filled($president->email)) {
            DeliverAdvisory::dispatchAfterResponse('email', $president->email);
        }
    }

    private static function email(?string $email, ?array $schedule = null): void
    {
        if (filled($email)) {
            DeliverAdvisory::dispatch('email', $email, $schedule);
        }
    }
}
