<?php

namespace App\Jobs;

use App\Support\AdvisorySettings;
use Illuminate\Bus\Queueable;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Foundation\Bus\Dispatchable;
use Illuminate\Mail\Message;
use Illuminate\Queue\InteractsWithQueue;
use Illuminate\Queue\SerializesModels;
use Illuminate\Support\Facades\Mail;

class DeliverAdvisory implements ShouldQueue
{
    use Dispatchable, InteractsWithQueue, Queueable, SerializesModels;

    public int $tries = 3;

    /** @var array{name: string, period: string, date: string}|null */
    public ?array $releaseSchedule = null;

    public function __construct(
        public string $channel,
        public string $recipient,
        ?array $releaseSchedule = null,
    ) {
        $this->releaseSchedule = $releaseSchedule;
    }

    public function backoff(): array
    {
        return [30, 120];
    }

    public function handle(): void
    {
        // Email is the only advisory channel.
        if ($this->channel !== 'email' || ! AdvisorySettings::enabled('email_advisories')) {
            return;
        }

        // Jobs queued before this change may contain private review text. Only
        // schedule fields from the new format may be used in outgoing mail.
        $subject = 'Bulan SeniorCare update';
        $body = 'Sign in to Bulan SeniorCare to review the latest update for your barangay.';
        if ($schedule = $this->releaseSchedule) {
            $subject = $schedule['name'].' distribution schedule';
            $body = "{$schedule['name']} distribution is scheduled for {$schedule['date']} ({$schedule['period']}).";
        }

        Mail::raw($body, function (Message $mail) use ($subject): void {
            $mail->to($this->recipient)->subject($subject);
        });
    }
}
