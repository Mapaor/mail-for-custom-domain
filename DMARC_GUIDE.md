# Configure your email securely with the proper DNS records

This guide assumes your domain's DNS is managed in Cloudflare, as described in
[`CLOUDFLARE_GUIDE.md`](./CLOUDFLARE_GUIDE.md). Replace `yourdomain.com` and specific values with your own.


## Notes before you start

- SPF (Sender Policy Framework) authenticates which providers can send emails at a  specific domain. It is only one TXT record for domain, so we had more than one they would go in the same record. In our case we'll have one at the root domain allowing SMTP2GO.
- DKIM (DomainKeys Identified Mail) authenticates that an email came from a legitimate domain (it was not modified along the way).
- DMARC (Domain-based Message Authentication, Reporting, and Conformance) requires at least one aligned mechanism to pass (DKIM or SPF), prefreably both.
- Do not set DMARC strict until DKIM and SPF pass or you'll genenrate a bad reputation for your domain while testing. Make sure you can safely enforce DMARC. Start with monitoring (`p=none`), and only then move to `p=quarantine` or `p=reject`.
- Tightening DMARC affects ALL mail claiming to be from your domain. That includes subdomains. So automated emails from several apps will also get strictier.
- BIMI (Brand Indicators for Message Identification) requires an SVG or PNG that is available in the web, we'll serve ours through this web app (eg: `https://mail.yourdomain.com/bimi/logo.svg`). It will still not work in most providers (Gmail or Outlook) but it will work in the dashboard and some minor providers.

## 1. Set SPF

In Cloudflare DNS, inspect the TXT records at the root (`@`). There must be
only one record whose value starts with `v=spf1`. In our case (SMTP2GO is the only one at the root domain):

```
v=spf1 include:spf.smtp2go.com -all
```

## 2. Enable DKIM

The DKIM is more provider-specific, so open the SMP2GO Verified Sender's page and copy the exact record given.

![](public/screenshots/general-guide/smtp2go-dkim.png)

Point it as a CNAME (but DNS Only) to `dkim.smtp2go.net`. Wait for it to be verified.

## 3. Verify that SPF and DKIM pass

Send an email to one Gmail inbox using Compose in the dashboard. Then in Gmail click Show original message.

![](public/screenshots/dmarc-guide/gmail-show-original.png)

Open the original message and notice the SPF and DKIM status, they should `PASS`.

![](public/screenshots/dmarc-guide/gmail-spf-pass.png)

## 4. Add a DMARC simple policy

Create a TXT record, for now only with monitoring (`p=none`).

| Name | Type | Example value |
| --- | --- | --- |
| `_dmarc` | TXT | `v=DMARC1; p=none; adkim=r; aspf=r` |

*Note: The `r` means relaxed, later on we'll change it to strict (`s`).*

Send an email from Compose, open the original message and check that DMARC passes.

## 5. Add a mailbox to DMARC

We need now a report mailbox that exists and is able to receive reports. So first of all we'll create a user (Sing Up) with alias `dmarc-reports`.

![](public/screenshots/dmarc-guide/sing-up-dmarc-reports.png)

Then we'll modiify the DMARC record and add a `rua` parameter. Now the DNS Vale will be:

```
v=DMARC1; p=none; adkim=r; aspf=r; rua=mailto:dmarc-reports@yourdomain.com;
```

Now in 24-48h you will start recieving aggregate reports from other providers (Gmail, Outlook...) where you send mails to. They will contain a XML (unzip the `.xml.zip` file) with more detailed useful information.

After a week or so of recieving these reports, change the DMARC to:

```
v=DMARC1; p=quarantine; pct=25; adkim=r; aspf=r; rua=mailto:dmarc-reports@yourdomain.com;
```

We're still in relaxed alignment but changed monitoring mode to quarantine mode. `pct=25` means the policy applies to 25% of the failed messages (messages that failed authentication and went to the spam inbox).

After another week, if everything still is passing, change it to 100% (`pct=100` is the default so we just omit it) and make the alignment strict.

```text
v=DMARC1; p=quarantine; adkim=s; aspf=s; rua=mailto:dmarc-reports@example.com;
```

After confirming that stric alignment causes no legitimate delivery problems, you
have a very solid DMARC policy which increases your mail reputation and security. 

## 6. OPTIONAL: Set up BIMI

Prepare a square brand logo as an SVG that meets the BIMI SVG profile
requirements (SVG Tiny PS). In particular, use a compliant SVG document, keep
it square, and avoid unsupported external resources such as scripts. Validate the file with an online BIMI validator before publishing it.

Host the final logo at a stable, using this same web app (which we publish to Vercel). Put it inside the `public/bimi` folder. And your logo will be available at:

```
https://mail.yourdomain.com/bimi/logo.svg
```

Check in a browser that the URL resolves without need for authentication.

Now create a TXT record named `default._bimi`, and point it to your published logo.

| Name | Type | Example value |
| --- | --- | --- |
| `default._bimi` | TXT | `v=BIMI1; l=https://mail.yourdomain.com/bimi/logo.svg;` |

`v=BIMI1;` is standard, and `l=` is the location of the SVG logo, which must be HTTPS for it to work.

Now go to https://bimigroup.org/bimi-generator  and enter your root domain (`yourdomain.com`) and click 'check'. It should show the BIMI record green and at the  bottom a preview of your SVG logo.

Ok so is this useful for anything? Well, actually no. Here's the final caveat. This is a self-signed BIMI certificate so the logo won't be displayed in Gmail, Outlook or Apple Mail. For that to work you would need to buy a CMC (Common Mark Certificate) or VMC (Verified Mark Certificate), and add it using the `a=` parameter.

However a CMC is about 100-300$/year, and a VMC can be +1000$/year, so it's pretty expensive. I've never payed for it so I haven't tested it myself.
