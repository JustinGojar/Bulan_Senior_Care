<?php

namespace App\Mail\Transport;

use Illuminate\Support\Facades\Http;
use Symfony\Component\Mailer\Exception\TransportException;
use Symfony\Component\Mailer\SentMessage;
use Symfony\Component\Mailer\Transport\AbstractTransport;
use Symfony\Component\Mime\Address;
use Symfony\Component\Mime\MessageConverter;
use Throwable;

/**
 * Sends mail from a Gmail account through the Apps Script web app in
 * docs/gmail-relay/Code.gs. It goes over HTTPS (Railway blocks SMTP below the
 * Pro plan) and the mail really comes from Gmail, so it is not flagged as spoofed.
 */
class GmailScriptTransport extends AbstractTransport
{
    public function __construct(
        private readonly string $url,
        private readonly string $secret,
        private readonly int $timeout = 20,
    ) {
        parent::__construct();
    }

    public static function isDeploymentUrl(string $url): bool
    {
        return preg_match('~\Ahttps://script\.google\.com/(?:a/macros/[a-zA-Z0-9.-]+|macros)/s/[a-zA-Z0-9_-]+/exec\z~', $url) === 1;
    }

    protected function doSend(SentMessage $message): void
    {
        if (! self::isDeploymentUrl($this->url) || $this->secret === '') {
            throw new TransportException('Configure a Google Apps Script deployment URL and relay secret.');
        }

        $email = MessageConverter::toEmail($message->getOriginalMessage());
        $addresses = fn (array $list): array => array_map(fn (Address $address): string => $address->getAddress(), $list);

        $payload = [
            'secret' => $this->secret,
            'to' => $addresses($email->getTo()),
            'cc' => $addresses($email->getCc()),
            'bcc' => $addresses($email->getBcc()),
            'replyTo' => ($email->getReplyTo()[0] ?? null)?->getAddress(),
            'fromName' => $message->getEnvelope()->getSender()->getName(),
            'subject' => (string) $email->getSubject(),
            'text' => $email->getTextBody(),
            'html' => $email->getHtmlBody(),
            'attachments' => array_map(fn ($part): array => [
                'name' => $part->getFilename() ?? 'attachment',
                'type' => $part->getMediaType().'/'.$part->getMediaSubtype(),
                'content' => base64_encode($part->getBody()),
            ], $email->getAttachments()),
        ];

        try {
            $response = Http::acceptJson()->withoutRedirecting()->timeout($this->timeout)->post($this->url, $payload);
            // ContentService serves its result at a separate Google URL. Fetch only
            // that result, without replaying the secret, recipients or email body.
            $location = $response->header('Location');
            if (in_array($response->status(), [302, 303], true)
                && str_starts_with($location, 'https://script.googleusercontent.com/')) {
                $response = Http::acceptJson()->withoutRedirecting()->timeout($this->timeout)->get($location);
            }
        } catch (Throwable) {
            throw new TransportException('Could not reach the Gmail relay.');
        }

        if (! $response->successful() || $response->json('ok') !== true) {
            throw new TransportException(sprintf('The Gmail relay did not confirm delivery (HTTP %d).', $response->status()));
        }
    }

    public function __toString(): string
    {
        return 'gmail+script://script.google.com';
    }
}
