## Previous: Domain setup guide
#### 1. Managing your domain
Before anything you'll need to change your domain nameservers to Cloudflare so you can manage DNS from there. That is done by first adding your domain in Cloudflare, copying the given nameservers and using them in your registar's dashboard (where you purchased your domain i.e. Spaceship, Namecheap, Porkbun, GoDaddy, etc.). Nameservers can take up to 24 hours to propagate (normal DNS are much faster but nameservers are slow).

Once you can manage your domain's DNS you'll want probably to link the apex (root) domain to some website you already have (on GitHub Pages, Vercel, etc.), probably a landing page. For this mail dashboard we will deploy it at a subdomain `mail.yourdomain.com`, so be sure to have it available.

#### 2. Setting up ForwardEmail
ForwardEmail has a generous free tier that allows us the main 2 things we're interested in:
- Forwarding incoming emails to personal inboxes (like Gmail, Outlook, etc.) so that we don't miss any mail.
- Sending incoming emails content to a webhook so we can store those emails on a database (and display them in our dashboard).

To set up ForwardEmail we go to their [site](https://forwardemail.net/en/my-account/domains), and sign up. 

*Note: It's important to choose the email wisely as you won't be able to use that email for other forward email accounts. So for each normal mail (eg: gmail account), you get a forward email account, and from a forward email account we can set up forwarding to our personal inboxes. So then we can use the newly created mail at our  custom domain (eg: admin@yourdomain.com) to register in smtp2go, neon, and other websites).*

After signing up we add our domain, choose the Free Tier and verify the domain by adding two `MX` records to `mx1.forwardemail.net` and `mx2.forwardemail.net` (DNS Only, TTL Auto). Once those are verified we can start forwarding emails.

In the Free Tier the only way to forward emails is via DNS. Common use cases are explained in their [FAQs](https://forwardemail.net/en/faq#how-do-i-get-started-and-set-up-email-forwarding).

One thing we'll want to setup is an admin alias that forwards to one of your personal addresses (probably Gmail). That is done via a single DNS record:

|  Type  | Name/Host | Value   | TTL  |
|-----------------|-------|---------------|-------------|
| TXT  | @ | "forward-email=admin:pardo.marti@gmail.com"  |   3600     |

Now you can use admin@example.com (or whatever you domain is) to register in different apps.

After we have set up the app (at the end of the guides), we'll manually remove this DNS record and Sing Up using the web app. We'll also remove the general TXT ForwardEmail record of all non defined alias to a single email (if you set it up automatically using ForwardEmail provided DNS records).

#### 3. Setting up SMTP2GO
SMTP2GO is the email sender, the one that will send emails for you via API. To not loose track of things we can sign up in SMTP2GO using precisely admin@example.com.

Then we'll have to add a set of DNS records to verify our mail.

Once verified, we obtain an API key (in Sending > API Keys) and use it as environment variable (both in `.env.local` and Vercel).

![](public/general-guide/smtp2go-api-key.jpg)

#### Extra: Setting up Resend (not related to this repo)
If you wanna use SMTP2GO for your apex domain, you don't want it mixed up with mails you'll send as automations (for example mails sent via SMTP in popular services like NextCloud, Immich, etc.). 

So you need to clearly separate between automated emails (on some subdomain) and manual emails (which you can keep on apex domain) that is to avoid your automated emails reputation impact your manual emails reputation (all domains and email servers have a constantly being evaluated reputation). Common services for doing that are Mailgun and Resend. Mailgun recently removed the most elemental features of the free plan so I recommend to use Resend instead. 

Then automated emails will be sent from alias@rs.yourdomain.com instead of alias@yourdomain.com, so if people ignore your automated emails (lowering your reputation), the emails you still write manually (to a client for example) will be based on the apex reputation, not the subdomain one.

Check Resend or Mailgun docs for learning how to set up an SMTP or sending via API key.


## Cloudflare setup guide

Okay, now our mail DNS setup is finished. The only thing we need is to be able to add a new forwarding for each new registered user. To do so we'll need to be able to create and edit DNS of our site example.com, that is done via Cloudflare API.

First we'll go to our domain overview page and copy the Account ID and Zone (domain) ID and use them in our environment variables.

![](public/cloudflare-guide/cloudflare-ids.jpg)

Then we'll go to "Obtain API Token" and click on Account API Tokens

![](public/cloudflare-guide/cloudflare-account-api.jpg)

Here we'll create a new token using the DNS Edit template

![](public/cloudflare-guide/cloudflare-account-api-token-1.png)

The only thing we'll have to do is select our domain (zone in which the API has permission to edit DNS).

![](public/cloudflare-guide/cloudflare-account-api-token-2.png)

Set it with both Write (Edit) and Read permissions. Leave the rest as is.

![](public/cloudflare-guide/cloudflare-account-api-token-3.png)

Then we'll click the blue button to go to resume, and then click on "Create token". Once the API key is displayed we'll copy it and use it as our environment variable (both in `.env.local` and in Vercel).
