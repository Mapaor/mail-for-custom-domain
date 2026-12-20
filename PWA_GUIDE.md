# PWA and Push Notifications

The app can be installed as a Progressive Web App (PWA). When a signed-in user
turns on alerts, the browser creates a Push API subscription, the app saves it
for that user, and incoming-mail webhooks send a push notification to the
user's device(s).

## Configure VAPID keys

Generate one VAPID key pair using web-push.

```bash
npx web-push generate-vapid-keys
```

Set the generated values in `.env.local` for development and also in Vercel.

```env
NEXT_PUBLIC_VAPID_PUBLIC_KEY=your_vapid_public_key
VAPID_PUBLIC_KEY=your_vapid_public_key
VAPID_PRIVATE_KEY=your_vapid_private_key
```

`NEXT_PUBLIC_VAPID_PUBLIC_KEY` and `VAPID_PUBLIC_KEY` must contain the same
public key. The private key is server-only, never give it a `NEXT_PUBLIC_`
prefix.

Generate the pair once and keep them stable. Changing keys can prevent existing
browser subscriptions from receiving notifications. If you do change them make sure to redeploy the site with the new env vars and let users know they have to toggle off and on the notifications.

### Support email

Also add an email where users can contact you if they need support.

```
SUPPORT_EMAIL=admin@yourdomain.com
```

You can use an alias of your domain or any email really (a personal gmail would also  work but it looks less professional).

## Note

Be sure to apply `database-setup.sql` to the Neon database before testing push notifications. The setup creates the `public.push_subscriptions` table used by the app. 

*Note: The SQL setup is designed to be rerunnable as many times as needed (idempotent), so don't worry about it breaking things, it won't.*


## Verify installation manually

Push notifications require a secure context (HTTPS in production, localhost is also allowed in some browsers). 

Some browsers (Safari), require the site to be installed as a PWA before enabling push. So first install and then enable notifications.

Test it in desktop with and without installing the web as a PWA, with more than one browser (Firefox, Chrome, etc.), test it on Android using Chrome, test it on iOS using Safari, etc.

As of december 2026, everything regarding push notifications works fine in different devices and browsers.

Also, you can check at any time in the Neon Console that a subscription was saved for the signed-in user in the `push_subscriptions` table (give it some seconds to update and refresh the page).

## Configure the PWA

In `public/manifiest.webmanifest` set your desired app name and description. By default is 'Mail' but you can make it more specific (eg: 'Yourdomain.com Mail').

If you want a specific icon for your app (not the default mail icon) replace `public/pwa-icon.svg` with an SVG icon of your choice. It should be squared and have a transparent background. Then create the equivalent masked version (`public/pwa-icon-masked.svg`), you can use [maskable.app](https://maskable.app/editor) or similar online tools to make the mask version. For iOS the icon used is `public/apple-touch-icon.png`, you'll need to replace that one as well. You'll probably want to change the website favicon (`src\app\favicon.ico`) as well and the Open Graph image (`public\logo\og-image.png`). The OG image should ideally be `1200×630`pixels but if you use other dimensions or another file name, update `src\app\layout.tsx` accordingly.

Remember you can also set an appearance theme with `APP_APPEARANCE` or create your own.
