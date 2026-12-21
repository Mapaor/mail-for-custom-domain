## Overview

A minimalistic, modern email dashboard for sending and receiving mails at a custom domain for free. Using SMTP2GO, ForwardEmail, Neon Database and Cloudflare.

![](/public/screenshots/showcase/inbox-page.png)

<details>
<summary>More screenshots</summary>

![](/public/screenshots/showcase/sent-page.png)

![](/public/screenshots/showcase/compose-page.png)

![](/public/screenshots/showcase/settings-page.png)

![](/public/screenshots/showcase/cerca-page.png)

![](/public/screenshots/showcase/login.png)

![](/public/screenshots/showcase/signup.png)

All pages have a dark mode available as well.

![](/public/screenshots/showcase/singin-dark.png)

The design is also adapted for mobile

<img src="/public/screenshots/showcase/mobile-sign-in.jpg" width=200>

<img src="/public/screenshots/showcase/mobile-sidebar.jpg" width=200>

<img src="/public/screenshots/showcase/mobile-inbox.jpg" width=200>

<img src="/public/screenshots/showcase/mobile-write.jpg" width=200>

<img src="/public/screenshots/showcase/mobile-app-look.jpg" width=200>

You can install the web app as a PWA on your phone or computer

<img src="/public/screenshots/showcase/mobile-notification.jpg" width=200>

<img src="/public/screenshots/showcase/mobile-email-recieved.jpg" width=200>

![](/public/screenshots/showcase/desktop-notifications.png)

There are admin pages as well, for managing users and alias and for monitoring the status of the app.

![](/public/screenshots/showcase/user-management.png)

![](/public/screenshots/showcase/alias-management-page.png)

![](/public/screenshots/showcase/monitor.png)

![](/public/screenshots/showcase/health-env-page.png)

The whole app can use a deployment-wide appearance, configured with `APP_APPEARANCE`. You can also create your own.

- `default`
    ![](/public/screenshots/showcase/appearances/default-1.png)
- `slate`
    ![](/public/screenshots/showcase/appearances/slate-1.png)
- `linen`
    ![](/public/screenshots/showcase/appearances/linen-1.png)
- `harbor`
    ![](/public/screenshots/showcase/appearances/harbor-light.png)

    ![](/public/screenshots/showcase/appearances/harbor-dark.png)
- `writer`
    ![](/public/screenshots/showcase/appearances/writer-light.png)

    ![](/public/screenshots/showcase/appearances/writer-dark.png)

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

We can now set up preference env vars, such as language, domain or appearance. Then we'll want  to fill in the required env vars for the app to work. To do so we'll follow the following guides in the following order:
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

### 6. Optional steps

- Setting up Resend following the [RESEND_GUIDE](RESEND_GUIDE.md).
- Enhancing mail security with SPF+DKIM+DMARC by following the [DMARC_GUIDE](DMARC_GUIDE.md)
- Personalizing the Web App icon and name following [PWA_GUIDE](PWA_GUIDE.md#configure-the-pwa)
- If you want to use a language different than english, spanish or catalan, you'll need to to translate it yourself by creating the necessary translations inside `src/messages/your-locale/` (eg: `fr`) and and then update `src/i18n/config.ts` and `src/i18n/request.ts` accordingly. Then set the `APP_LOCALE` environment variable to that value.
- If you want to use a different app look, create an appearance CSS file under `src/app/appearances`, import it in `src/app/globals.css`, add it to `src/lib/appearance.ts` and `tests/appearance.test.mjs`, then set the `APP_APPEARANCE` environment variable. You can define a custom color palette, css rules, spacing, layout, custom font and even custom icons. See the existing apperances for reference. To use a local font put the bundled font files in `public/fonts/`.


## Local development

Start by running the dev server.
```bash
npm install
npm run dev
```
And open [http://localhost:3000](http://localhost:3000) (or similar) to see the website. Now modify the app to fit your needs, once happy commit and push the changes.

If you encounter a deployment error in Vercel, run `npm run build` and `npm start` locally (prod server instead of dev server) and fix the errors that appear in the terminal.

## Roadmap
- [X] Inbox, Sent, Compose and Settings pages
- [X] Reply feature 
- [X] Dark mode
- [X] Responsive design for mobile
- [X] User management
- [X] Webhook monitor
- [X] Alias management and multiple email forwarding
- [X] Health page to check env vars
- [X] PWA with push notifications
- [X] Password reset option
- [X] HTML support
- [X] CC and BCC support
- [X] Basic thread handling for replies (using email headers)
- [X] Basic actions for emails
  - [X] Close 
  - [X] Mark as unread/read
  - [X] Delete
- [X] Advanced thread handling (conversations as folders and emails as messages)
- [X] More actions for emails
  - [X] Archive
  - [X] Trash
  - [X] Star
- [X] Advanced actions for emails
  - [X] Reply All (with proper CC/BCC handling)
  - [X] Forward
- [X] Actions for email conversations
  - [X] Close
  - [X] Mark all as read/unread
  - [X] Archive all, Trash all, Delete all
  - [X] Pin, Star, Mark as priority
  - [X] Forward all
- [X] Basic search for each inbox that searches mail's subject, recipients and body.
- [X] Full appearance redesign so it's customizable
  - [X] Harbor theme
  - [X] Writer theme 
- [X] Profile names (name-addr)
- [ ] Internal profile picture handling (not bimi, simply between internal emails)
- [ ] Cloudflare R2 integration (STORAGE_METHOD deployment wide config env var with options "cloudflare-r2" or "vercel-blob")
- [ ] Cloudflare Email Routing + Cloudflare Worker integration (FORWARDING_METHOD deployment wide config env var with options "cloudflare-worker" or "forward-email"). Forwarding to personal inbox will require verification (not necessarly a bad thing).
- [ ] HTML signatures
- [ ] Rich text editor for Compose (maybe TipTap?)
- [ ] Overall frontend and UI redesign (without changing the backend or app logic)

## Questions
If you have any questions contact me at [marti@fisica.cat](mailto:marti@fisica.cat) ;)


## License

[MIT License](LICENSE)
