# Bulan SeniorCare

Bulan SeniorCare is split into two independent applications:

- `frontend/` - React, Vite, TanStack Router, TailwindCSS, and Recharts
- `backend/` - Laravel 11 API, Sanctum, Spatie permissions, and MySQL

## Frontend

```powershell
cd frontend
npm install
npm run dev
```

## Backend

```powershell
cd backend
composer install
php artisan migrate --seed
php artisan serve --port=8000
```

Set `DB_DATABASE=osca`, `DB_USERNAME`, and `DB_PASSWORD` in your local `.env` for XAMPP. Before the first local migration or seed, set `OSCA_SUPER_ADMIN_PASSWORD` and `OSCA_DEMO_PASSWORD` to sign in to the new demo accounts. Set `OSCA_BSCA_DEFAULT_PASSWORD` for a separate BSCA password. Unset passwords are generated privately. To regain access to an existing account, use the password reset flow.

### Gmail password reset emails

Copy the mail settings from `.env.example` into `.env` and replace the Gmail address and app password. Gmail requires 2-Step Verification and a 16-character App Password; use that App Password as `MAIL_PASSWORD`, not the normal Gmail password. Set `FRONTEND_URL` to the URL where the frontend is running so the email button opens the reset-password page. After changing `.env`, run `php artisan config:clear`.

### Facebook Page announcements

Recent Page posts can be imported into the system announcements feed. Configure `FACEBOOK_PAGE_ID` and a server-side `FACEBOOK_PAGE_ACCESS_TOKEN` in the backend environment; never put the token in frontend variables or commit it. The configured account must be a Facebook Page accessible to the Meta app with permission to read Page content. Personal profile posts cannot be imported through the Page posts endpoint.

Run `php artisan migrate`, then test with `php artisan announcements:sync-facebook`. Laravel schedules the sync every 15 minutes; production must run `php artisan schedule:run` every minute (or use its platform's Laravel scheduler integration). The sync updates existing imported posts by Facebook post ID instead of creating duplicates.

## Railway deployment

Connect the repository root (`/`) to Railway. The root Dockerfile builds the frontend and the outer Laravel application together; Laravel serves the SPA shell and static assets while preserving the existing `/api/*` routes. See the repository [deployment instructions](../README.md#railway-deployment) for the Dockerfile builder, environment variables, storage volume, and scheduler setup.

## API Surface

- `POST /api/login` with `email` and `password`
- `POST /api/logout` and `GET /api/user` with `Authorization: Bearer <token>`
- `GET|POST /api/seniors` and `GET|PUT|DELETE /api/seniors/{senior}`
- `GET /api/benefits`

Presidents are restricted to their barangay, Heads are read-only for senior registration and updates, and only Admins can delete records. Run `php artisan osca:detect-age-thresholds` daily; Laravel scheduling is configured for 00:05.

## Validation

```powershell
php artisan route:list --path=api
vendor/bin/phpunit
```

---

<p align="center"><a href="https://laravel.com" target="_blank"><img src="https://raw.githubusercontent.com/laravel/art/master/logo-lockup/5%20SVG/2%20CMYK/1%20Full%20Color/laravel-logolockup-cmyk-red.svg" width="400" alt="Laravel Logo"></a></p>

<p align="center">
<a href="https://github.com/laravel/framework/actions"><img src="https://github.com/laravel/framework/workflows/tests/badge.svg" alt="Build Status"></a>
<a href="https://packagist.org/packages/laravel/framework"><img src="https://img.shields.io/packagist/dt/laravel/framework" alt="Total Downloads"></a>
<a href="https://packagist.org/packages/laravel/framework"><img src="https://img.shields.io/packagist/v/laravel/framework" alt="Latest Stable Version"></a>
<a href="https://packagist.org/packages/laravel/framework"><img src="https://img.shields.io/packagist/l/laravel/framework" alt="License"></a>
</p>

## About Laravel

Laravel is a web application framework with expressive, elegant syntax. We believe development must be an enjoyable and creative experience to be truly fulfilling. Laravel takes the pain out of development by easing common tasks used in many web projects, such as:

- [Simple, fast routing engine](https://laravel.com/docs/routing).
- [Powerful dependency injection container](https://laravel.com/docs/container).
- Multiple back-ends for [session](https://laravel.com/docs/session) and [cache](https://laravel.com/docs/cache) storage.
- Expressive, intuitive [database ORM](https://laravel.com/docs/eloquent).
- Database agnostic [schema migrations](https://laravel.com/docs/migrations).
- [Robust background job processing](https://laravel.com/docs/queues).
- [Real-time event broadcasting](https://laravel.com/docs/broadcasting).

Laravel is accessible, powerful, and provides tools required for large, robust applications.

## Learning Laravel

Laravel has the most extensive and thorough [documentation](https://laravel.com/docs) and video tutorial library of all modern web application frameworks, making it a breeze to get started with the framework.

You may also try the [Laravel Bootcamp](https://bootcamp.laravel.com), where you will be guided through building a modern Laravel application from scratch.

If you don't feel like reading, [Laracasts](https://laracasts.com) can help. Laracasts contains thousands of video tutorials on a range of topics including Laravel, modern PHP, unit testing, and JavaScript. Boost your skills by digging into our comprehensive video library.

## Laravel Sponsors

We would like to extend our thanks to the following sponsors for funding Laravel development. If you are interested in becoming a sponsor, please visit the [Laravel Partners program](https://partners.laravel.com).

### Premium Partners

- **[Vehikl](https://vehikl.com/)**
- **[Tighten Co.](https://tighten.co)**
- **[WebReinvent](https://webreinvent.com/)**
- **[Kirschbaum Development Group](https://kirschbaumdevelopment.com)**
- **[64 Robots](https://64robots.com)**
- **[Curotec](https://www.curotec.com/services/technologies/laravel/)**
- **[Cyber-Duck](https://cyber-duck.co.uk)**
- **[DevSquad](https://devsquad.com/hire-laravel-developers)**
- **[Jump24](https://jump24.co.uk)**
- **[Redberry](https://redberry.international/laravel/)**
- **[Active Logic](https://activelogic.com)**
- **[byte5](https://byte5.de)**
- **[OP.GG](https://op.gg)**

## Contributing

Thank you for considering contributing to the Laravel framework! The contribution guide can be found in the [Laravel documentation](https://laravel.com/docs/contributions).

## Code of Conduct

In order to ensure that the Laravel community is welcoming to all, please review and abide by the [Code of Conduct](https://laravel.com/docs/contributions#code-of-conduct).

## Security Vulnerabilities

If you discover a security vulnerability within Laravel, please send an e-mail to Taylor Otwell via [taylor@laravel.com](mailto:taylor@laravel.com). All security vulnerabilities will be promptly addressed.

## License

The Laravel framework is open-sourced software licensed under the [MIT license](https://opensource.org/licenses/MIT).
