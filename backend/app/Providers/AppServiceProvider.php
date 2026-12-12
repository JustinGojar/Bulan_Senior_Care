<?php

namespace App\Providers;

use App\Mail\Transport\BrevoTransport;
use App\Mail\Transport\GmailScriptTransport;
use App\Mail\Transport\MailjetTransport;
use Illuminate\Cache\RateLimiting\Limit;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\ServiceProvider;
use Illuminate\Validation\Rules\Password;
use Symfony\Component\Mailer\Exception\TransportException;

class AppServiceProvider extends ServiceProvider
{
    /**
     * Register any application services.
     */
    public function register(): void
    {
        //
    }

    /**
     * Bootstrap any application services.
     */
    public function boot(): void
    {
        // One password policy for account creation, resets, changes and admin edits.
        Password::defaults(fn () => Password::min(8)->mixedCase()->numbers()->symbols()
            ->rules([new \App\Rules\PasswordByteLength]));

        // Signed-in traffic per account; generous enough for page loads, polling and exports.
        RateLimiter::for('api', fn (Request $request) => Limit::perMinute(300)
            ->by($request->user()?->id ?: $request->ip()));

        RateLimiter::for('sensitive', fn (Request $request) => Limit::perMinute(6)
            ->by($request->user()?->id ?: $request->ip()));

        // Private senior photos and documents, fetched one request per file.
        RateLimiter::for('files', fn (Request $request) => Limit::perMinute(600)
            ->by($request->user()?->id ?: $request->ip()));

        if ($this->app->environment('production')) {
            Mail::extend('log', static function () {
                throw new TransportException('Configure a delivery transport for production mail. Logging email bodies is disabled.');
            });
        }

        // Mail over HTTPS for hosts that block SMTP (Railway outside the Pro plan).
        Mail::extend('brevo', fn (array $config) => new BrevoTransport(
            (string) config('services.brevo.key'),
            (int) ($config['timeout'] ?? 10),
        ));
        Mail::extend('gmail', fn (array $config) => new GmailScriptTransport(
            (string) config('services.gmail_script.url'),
            (string) config('services.gmail_script.secret'),
            (int) ($config['timeout'] ?? 20),
        ));
        Mail::extend('mailjet', fn (array $config) => new MailjetTransport(
            (string) config('services.mailjet.key'),
            (string) config('services.mailjet.secret'),
            (int) ($config['timeout'] ?? 10),
        ));

        // Stops one address from trying many accounts; the controller also limits each email.
        RateLimiter::for('login', fn (Request $request) => Limit::perMinute(20)->by($request->ip()));
    }
}
