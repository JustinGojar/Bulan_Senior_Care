<?php

namespace Tests\Feature;

use App\Mail\Transport\GmailScriptTransport;
use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\Http;
use Symfony\Component\Mailer\Exception\TransportException;
use Symfony\Component\Mime\Email;
use Tests\TestCase;

class MailTransportPrivacyTest extends TestCase
{
    private const DEPLOYMENT = 'https://script.google.com/macros/s/test-deployment/exec';

    private function email(): Email
    {
        return (new Email)->from('office@example.test')->to('test@example.test')
            ->subject('Test notice')->text('Synthetic message');
    }

    public function test_relay_rejects_an_unapproved_destination_before_sending(): void
    {
        Http::fake();
        try {
            (new GmailScriptTransport('https://example.test/exec', 'fixture'))->send($this->email());
            $this->fail('An unapproved deployment must be rejected.');
        } catch (TransportException) {
            Http::assertNothingSent();
        }
    }

    public function test_google_result_is_read_without_replaying_any_mail_data(): void
    {
        $result = 'https://script.googleusercontent.com/macros/echo?result=example';
        Http::fake([
            self::DEPLOYMENT => Http::response('', 302, ['Location' => $result]),
            $result => Http::response(['ok' => true]),
        ]);
        (new GmailScriptTransport(self::DEPLOYMENT, 'fixture'))->send($this->email());
        Http::assertSentCount(2);
        Http::assertSent(fn (Request $request) => $request->url() === $result
            && $request->method() === 'GET' && $request->body() === '');
    }

    public function test_untrusted_redirect_is_rejected_and_its_body_stays_out_of_errors(): void
    {
        Http::fake([self::DEPLOYMENT => Http::response(['error' => 'synthetic private content'], 307, [
            'Location' => 'https://example.test/elsewhere',
        ])]);
        try {
            (new GmailScriptTransport(self::DEPLOYMENT, 'fixture'))->send($this->email());
            $this->fail('An unexpected redirect must be rejected.');
        } catch (TransportException $exception) {
            $this->assertStringNotContainsString('synthetic private content', $exception->getMessage());
            Http::assertSentCount(1);
        }
    }
}
