## Overview

A minimalistic, modern email dashboard for sending and receiving mails at a custom domain for free. Using SMTP2GO, ForwardEmail, Neon Database and Cloudflare.

![](/public/screenshots/inbox.png)

<details>
<summary>More screenshots</summary>

![](/public/screenshots/compose.png)

![](/public/screenshots/settings.png)

![](/public/screenshots/login.png)

![](/public/screenshots/signup.png)

All pages have a dark mode available as well.

![](/public/screenshots/singin-dark.png)

![](/public/screenshots/sent-dark.png)

The design is also adapted for mobile

<img src="/public/screenshots/mobile-sign-in.jpg" width=200>

<img src="/public/screenshots/mobile-sidebar.jpg" width=200>

<img src="/public/screenshots/mobile-inbox.jpg" width=200>

<img src="/public/screenshots/mobile-write.jpg" width=200>

<img src="/public/screenshots/mobile-app-look.jpg" width=200>

You can install the web app as a PWA on your phone or computer

<img src="/public/screenshots/mobile-notification.jpg" width=200>

<img src="/public/screenshots/mobile-email-recieved.jpg" width=200>

![](/public/screenshots/desktop-notifications.png)

There are admin pages as well, for managing users and alias and for monitoring the status of the app.

![](/public/screenshots/user-management.png)

![](/public/screenshots/alias-management.png)

![](/public/screenshots/monitor.png)

![](/public/screenshots/env-health.png)

</details>

### Features

- Receive emails at your domain, and optionally forward them to your personal Gmail, Outlook, etc. inboxes (uses ForwardEmail under the hood).
- Send emails from your domain manually using the web app (uses SMTP2GO under the hood).
- If you want you can still send automated emails from a subdomain (eg: alias@rs.yourdomain.com)
- Role-based access (admin or user) with Row Level Security (users only see their own emails). Up to ~180 users.
- Admin user management (delete users and their DNS records) and alias management (create alias that forward to several users) and
- Health page to check the progress of the web app setup (if env vars are properly set for example)
- Standard email actions (Reply, {Reply All}, {Forward}, Mark as Unread, Pin, Close, Delete, {Archive}).
- CC and BCC support. With Thread visualization. 
- {Rich text editor} with HTML support.
- Installable Progressive Web App (PWA)
- Toggable push notifications
- Dark mode available
- Responsive design for mobile, tablet or desktop
- Modern and minimalistic UI

### Tech used

- Next.js 16 (with App Router), Tailwind CSS and Typescript.
- PostgreSQL with RLS and authentication (managed via Neon and Neon Auth).
- ForwardEmail for receiving emails (and forwarding them to other mail addressed and webhooks endpoints).
- SMTP2GO for sending emails manually
- (Optionally) Resend for sending automated emails.
- Cloudflare dashboard and Cloudflare API for managing DNS
- (Optionally) {Cloudflare R2 for sending file attachments bigger than 4MB}

### Context

If you have a domain, you can send and receive mails at your domain for free! There are multiple ways of doing that, one would be to set up your own mail server (self-hosted options like Postfix or similar), but not only would you need a server, you  would also need to achieve and maintain good email reputation for your domain and server IP, which is the hardest thing to do when dealing with selfhosted mail. Another option would be to use Zoho or other mail providers, but their free tier, as generous as it is, is normally limited to a specific number of accounts (or aliases) and some of the best features (like email routing, webhooks, etc.) are only available in the paid plans.

Then what does this repository do? It uses already existing and popular services like ForwardEmail (for receiving emails) SMPT2GO (for sending emails), Cloudflare (for managing DNS), Vercel (for hosting the NextJS web app) or Neon (for hosting the database), allowing for a totally customizable email dashboard for sending and receiving emails at your apex domain.

*Useful info: If you only worry about forwarding emails to your personal inbox and the ability to send automated emails, there is another great option: Cloudflare email routing. Each email adress needs to be manually verifed but it's also free and works great, basically it does what ForwardEmail does in our architecture. In the future I'll implement an integration and make it an admin option to choose between ForwardEmail and Cloudflare email routing.*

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

Copy `.env.example` to `.env.local`

```bash
cp .env.example .env.local
```

We can now set up preference env vars, such as language or domain. Then we'll want  to fill in the required env vars for the app to work. To do so we'll follow the following guides in the following order:
1. [CLOUDFLARE_GUIDE](CLOUDFLARE_GUIDE.md)
2. [NEON_GUIDE](NEON_GUIDE.md)
3. [PWA_GUIDE](PWA_GUIDE.md)

Now we can focus on publishing the app to Vercel.

### 3. Deploying to Vercel

Follow these steps to deploy your repo to Vercel.

1. Push to GitHub (via GitHub Desktop or `git push origin`)
2. In Vercel create a new project, Import your repo.
3. Before deploying add the environment variables (load the `.env.local` there)
4. Remove the lock (change from secret to config) to the variables that start with `NEXT_PUBLIC_`
5. Now click 'Deploy'

Once it's deployed, go to 'Domains' and add your custom subdomain [mail.example.com](mail.example.com), you'll need probably a CNAME record in Cloudflare and a TXT record for verification, Vercel we'll give you these records. Once verified you can safely delete the TXT record.

Now every time a commit gets pushed to GitHub, Vercel will automatically redeploy the site.

### 4. Manually test the app and check it's env health
Very good now try sending emails. It's important to note that at the beggining the emails sent from the domain to inboxes like gmail will likely go to spam, you need to manually mark them as not spam. After a few emails they won't be flagged as spam anymore.

Also go to the `health/env` route, (that is [https://mail.yourdomain.com/health/env](https://mail.yourdomain.com/health/env)),  and check the health status of your env setup. By default the bearer token is `admin`, but I recommend setting up a new one with OpenSSL (running `openssl rand -base64 32`). 

If you encounter issues fix them untill all checks are green.

Alternatively you can do an HTTP request to `/api/health/env` using the bearer token, it provides a JSON response with essentially the same information.


### 5. Promoting an Admin

New users get the `role` set to `user` by default. If you need to grant admin privileges to an existing user you have to promote it manually using the Neon console. In the Neon `SQL Editor` tab run the following SQL query: 

*But replacing `<user-id>` with the user's UUID (which you can find it in the `Tables` tab):*

```sql
UPDATE public.profiles
SET role = 'admin'
WHERE id = '<user-id>';
```

After running the query the user will have access to admin pages such as User Management and the Webhook Monitor. 

Besides that in the Neon Consosle > Better Auth right click the admin@yourdomain.com user and choose 'Make admin'. This makes it a "superadmin", preventing other admins deleting  this user. ->  {Needs manual checking}


### Per-user incoming webhook setup and migration

Incoming delivery uses a stable URL per user:
`https://mail.example.com/api/webhooks/incomingMail/<token>`, where `<token>` is
64 lowercase hexadecimal characters. The app creates the endpoint only for an
existing profile and manages the alias’s ForwardEmail TXT rule. Do not configure
the old shared URL as a delivery destination or reuse another user’s URL.
`GET /api/webhooks/incomingMail` remains the authenticated admin logs API; the
Webhook Monitor displays the mailbox owner (`owner_email`) for each record.

For existing deployments:

1. Rerun the updated, repeatable `database-setup.sql` before deploying matching
   code. It adds the private `public.mail_webhook_endpoints` table with
   `user_id` as its primary key and foreign key to `public.profiles(id)` with
   `ON DELETE CASCADE`, and a unique text `token`. This is server-only mapping
   data, not a table to expose through browser/Data API grants.
2. Deploy the matching app, sign in as an admin, and open **Webhook Monitor**.
   Click **Migrate webhook DNS** and review the returned per-alias results.
   This calls `POST /api/admin/webhooks/reconcile` using the signed-in admin
   session; the environment-health bearer token does not authorize migration.
3. Allow DNS caches to expire, rerun environment health, and send test mail to
   affected aliases. Verify the owner shown in the monitor and delivery to the
   intended inbox, including any external forwarding destinations. Resolve
   reported failures before considering the migration complete. Large migrations
   may return `deferred` aliases; rerun the action to continue (already-correct
   aliases are skipped). DNS-only aliases without app profiles are not modified.

The legacy shared POST accepts provider-authenticated delivery for profiles without
an endpoint and for 24 hours after endpoint creation, allowing cached DNS rules
and queued deliveries to drain. After that, the shared URL no longer routes to
that profile. Complete failed DNS updates within this window; rerunning migration
does not rotate tokens or extend it. Tokenized delivery always verifies every
envelope recipient against its endpoint owner. Deleting an account invalidates
its token through the cascading mapping deletion and removes both old shared and
per-user app destinations while retaining external forwarding targets.

DNS health only reads the stored admin endpoint and compares it with the
`admin` alias’s TXT destination; it never creates tokens or changes DNS. A shared
URL or another user’s endpoint is not a healthy match. For new installations,
normal app-managed alias setup creates the per-user endpoint and DNS rule.
Tokens appear in public ForwardEmail TXT records, so they are not a substitute
for provider authentication. Avoid copying real URLs into screenshots or logs;
the monitor uses placeholders and redacts tokens from migration results.

### 6. Optional steps

- Setting up Resend following the [RESEND_GUIDE](RESEND_GUIDE.md).
- Securing our email with SPF+DKIM+DMARC by following the [DMARC_GUIDE](DMARC_GUIDE.md)
- Personalizing our Web App icon and name following [PWA_GUIDE](PWA_GUIDE.md)
- If you want to use a language different than english, spanish or catalan, you'll need to to translate it yourself by creating the necessary translations inside `src/messages/your-locale/` (eg: `fr`) and and then update `src/i18n/config.ts` and `src/i18n/request.ts` accordingly.


## Local development

Start by running the dev server.
```bash
npm install
npm run dev
```
And open [http://localhost:3000](http://localhost:3000) (or similar) to see the website. Now modify the app to fit your needs, once happy commit and push the changes.

If you encounter a deployment error in Vercel, run `npm run build` and `npm start` locally (prod server instead of dev server) and fix the errors that appear in the terminal.

## Roadmap
Core features:
- [X] Inbox, Sent, Compose and Settings pages
- [X] Reply feature 
- [X] Dark mode
- [X] Responsive design for mobile
- [X] User management and webhook monitor
- [X] Alias management and multiple email forwarding
- [X] Health page to check env vars
- [X] PWA with push notifications
- [X] Password reset option
- [X] CC and BCC support
- [X] HTML support
- [X] Basic thread handling for replies
- [X] Basic actions for emails
  - [X] Close 
  - [X] Mark as unread
  - [X] Pin
  - [X] Delete
  - [X] Archive
  - [X] Trash
  - [ ] Star
- [ ] Advanced actions for emails
  - [ ] Reply All feature
  - [ ] Forward feature
    With proper thread and CC/BCC handling.
- [ ] Rich text editor for Compose (maybe TipTap?)
- [ ] HTML signatures
- [ ] Internal profile picture handling
- [ ] Cloudflare R2 integration
- [ ] Cloudflare Email Routing Integration (Option to choose between ForwardEmail or Cloudflare Email Routing, the core difference is in Cloudflare forward adresses must be manually verified).

## Questions
If you have any questions contact me at [marti@fisica.cat](mailto:marti@fisica.cat) ;)


## License

[MIT License](LICENSE)
