## Overview

A minimalistic, modern email dashboard for sending and receiving mails at a custom domain for free. Using SMTP2GO, ForwardEmail, Neon Database and Cloudflare.

![](/public/screenshots/inbox.png)

<details>
<summary>More screenshots</summary>

![](/public/screenshots/compose.png)

![](/public/screenshots/user-management.png)

![](/public/screenshots/monitor.png)

![](/public/screenshots/settings.png)

![](/public/screenshots/login.png)

![](/public/screenshots/signup.png)

All pages have a dark mode available as well.

![](/public/screenshots/singin-dark.png)

![](/public/screenshots/sent-dark.png)

The design is also adapted for mobile and you can install the web app as a PWA on your phone or computer

<img src="/public/screenshots/mobile-sign-in.jpg" width=200>

<img src="/public/screenshots/mobile-sidebar.jpg" width=200>

<img src="/public/screenshots/mobile-inbox.jpg" width=200>

<img src="/public/screenshots/mobile-write.jpg" width=200>

<img src="/public/screenshots/mobile-app-look.jpg" width=200>

<img src="/public/screenshots/mobile-notification.jpg" width=200>

<img src="/public/screenshots/mobile-email-recieved.jpg" width=200>

![](/public/screenshots/desktop-notifications.png)

</details>

### Features

- Receive emails at alias@yourdomain.com (and optionally forward them to your personal Gmail, Outlook, etc. inboxes)
- Send emails from your domain manually using SMTP2GO (alias@yourdomain.com).
- If you want you can still send automated emails from a subdomain (eg: alias@mg.yourdomain.com)
- Role-based access (admin or user)
- Multi-user authentication (up to 180 users)
- Row Level Security (users only see their own emails)
- Admin dashboard for user management (delete users and their DNS records)
- Admin alias management (to make alias forward to several users or external emails)
- Health page to check the progress of the web app env vars setup
- Installable Progressive Web App (PWA)
- Toggable push notifications for new emails
- Dark mode available
- Nice minimalistic UI

### Tech used

- Next.js 16 (with App Router), Tailwind CSS and Typescript.
- PostgreSQL with RLS and authentication (managed via Neon and Neon Auth).
- ForwardEmail for receiving emails (and forwarding them to other mail addressed and webhooks endpoints).
- SMTP2GO for sending emails manually
- (Optionally) Resend for sending automated emails.
- Cloudflare dashboard and Cloudflare API for managing DNS

### Context

If you have a domain, you can send and receive mails at your domain for free! There are multiple ways of doing that, one would be to set up your own mail server (self-hosted options like Postfix or similar), but not only would you need a server, you  would also need to achieve and maintain good email reputation for your domain and server IP, which is the hardest thing to do when dealing with selfhosted mail. Another option would be to use Zoho or other mail providers, but their free tier, as generous as it is, is normally limited to a specific number of accounts (or aliases) and some of the best features (like email routing, webhooks, etc.) are only available in the paid plans.

Then what does this repository do? It uses already existing and popular services like ForwardEmail (for receiving emails) SMPT2GO (for sending emails), Cloudflare (for managing DNS), Vercel (for hosting the NextJS web app) or Neon (for hosting the database), allowing for a totally customizable email dashboard for sending and receiving emails at your apex domain.

*Useful info: If you only worry about forwarding emails to your personal inbox and the ability to send automated emails, there is another great option: Cloudflare email routing. Each email adress needs to be manually verifed but it is also free and works great, basically it does what ForwardEmail does in our architecture. In the future I'll add it as an option here.*

#### Little note
Previously this repository was designed to work with Supabase. But they changed their policy and projects now get paused after 7 days of inactivity, and cron-jobs are no longer a reliable method to keep a database active. So we did the migration and now it is designed to work with Neon Database, which is also free, open-source, and does not pause the database (simply has a cold start of 300-500 ms, which is perfectly acceptable).

## Getting Started

### 1. Clone and Install

Use GitHub Desktop or Git via terminal:
```bash
git clone https://github.com/Mapaor/mail-for-custom-domain.git
mv mail-for-custom-domain your-repo-name
cd your-repo-name
npm install
```

### 2. Environment Setup

Copy `.env.example` to `.env.local` and fill in your domain info.

```bash
# ====== PREFERENCES ======

# UI language (Options: en, es, ca; See the README to create a new one)
APP_LOCALE=en

# Sing Up config
ALLOW_AUTO_REGISTER=TRUE
ASK_PASSPHRASE=TRUE # Set to FALSE to disable passphrase requirement
PASSPHRASE=your_organization_passphrase # Shared secret for your organization
NEXT_PUBLIC_PASSPHRASE_HINT="Hint text for remembering the passphrase" # Client-side hint displayed on sign-up form

# Branding (optional)
NEXT_PUBLIC_SHOW_LOGO=FALSE
NEXT_PUBLIC_ORGANIZATION_LOGO_PATH=branding/generic-logo.svg # Path inside the 'public/' directory

# ====== REQUIRED ENV VARS ======

# Apex domain and published web app URL
NEXT_PUBLIC_APEX_DOMAIN=yourdomain.com
NEXT_PUBLIC_SITE_URL=https://mail.yourdomain.com

# SMTP2GO API Key
SMTP2GO_API_KEY=your_smtp2go_api_key

# Cloudflare API Configuration (See CLOUDFLARE_GUIDE.md)
CLOUDFLARE_ZONE_ID=your_cloudflare_zone_id # Zone = Domain
CLOUDFLARE_API_KEY=your_cloudflare_api_key # (Account Token; Zone DNS Edit; Include Specific Zone; yourdomain.com)

# Neon Database (See NEON_GUIDE.md)
# Note: Connection String and Database URL are the same thing
NEON_AUTH_BASE_URL=https://your-neon-project.neonauth.c-3.eu-central-1.aws.neon.tech/neondb/auth
NEON_JWKS_URL=https://your-neon-project.neonauth.c-3.eu-central-1.aws.neon.tech/neondb/auth/.well-known/jwks.json
NEON_DATA_API_URL=https://your-neon-project.apirest.c-3.eu-central-1.aws.neon.tech/neondb/rest/v1
NEON_DATABASE_URL='postgresql://neondb_owner:npg_lx9uM0SgKDis@your-neon-project-pooler.c-3.eu-central-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require'
NEON_AUTH_COOKIE_SECRET=====GenerateThisCookieLocallyWithOpenSSL====

# Generated VAPID keys (See PWA_GUIDE.md)
NEXT_PUBLIC_VAPID_PUBLIC_KEY=your_vapid_public_key
VAPID_PUBLIC_KEY=your_vapid_public_key
VAPID_PRIVATE_KEY=your_vapid_private_key
SUPPORT_EMAIL=you@example.com
```

You can get your environment variables for Neon and Neon Auth in `NEON_GUIDE.md`, and the ones for SMT2GO, ForwardEmail and Cloudflare API at `CLOUDFLARE_GUIDE.md`.

For VAPID key generation see [`PWA_GUIDE.md`](./PWA_GUIDE.md).

For email authentication setup, see [`DMARC_GUIDE.md`](./DMARC_GUIDE.md).

You can use `APP_LOCALE` to choose the language, options are English (`en`), Spanish (`es`), or Catalan (`ca`). This changes the UI language for the entire deployment. To create a new language you'll need to translate it yourself (eg: `src/messages/fr/`) and then update `src/i18n/config.ts` and `src/i18n/request.ts`.


## Run locally (development)

```bash
npm install
npm run dev
```
And open [http://localhost:3000](http://localhost:3000) (or similar) to see the website.

## Deploying on Vercel
First check the code can run in production with no errors:
```bash
npm run build
npm start
```
Then deploy it.

1. Push to GitHub (via GitHub Desktop or `git push origin`)
2. Import project in Vercel
3. Add environment variables (load the `.env.local` there)
4. Remove the lock to the ones that start with `NEXT_PUBLIC_`
5. Click 'Deploy'
6. Once it's deployed, go to 'Domains' and add your custom subdomain [mail.example.com](mail.example.com)

Now every time a commit gets pushed to GitHub, Vercel will automatically redeploy the site.

## Check Health Status
Visit the `/health/env` route (https://mail.yourdomain.com/health/env) to check if the setup is ready to go. 

By default the bearer token is `admin`, but I recommend you to set up a new one with OpenSSL (run `openssl rand -base64 32`).

Alternatively you can do an HTTP request to `/api/health/env`, which in essence provides the same information.

### Promoting an Admin

New users get the `role` set to `user` by default. If you need to grant admin privileges to an existing user you have to promote it manually using the Neon console. In the Neon `SQL Editor` tab run the following SQL query: 

*But replacing `<user-id>` with the user's UUID (which you can find it in the `Tables` tab):*

```sql
UPDATE public.profiles
SET role = 'admin'
WHERE id = '<user-id>';
```

After running the query the user will have access to admin pages such as User Management and the Webhook Monitor.

## PWA Configuration

Remember to see [`PWA_GUIDE.md`](PWA_GUIDE.md) to set up the name and icon of your web app once a user installs it as a PWA.

## Questions
If you have any questions contact me at [marti@fisica.cat](mailto:marti@fisica.cat) ;)


## License

MIT License
