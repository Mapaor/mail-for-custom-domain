
# Extra: Setting up Resend (not related to this repo)

## Previous context
If you wanna use SMTP2GO for your apex domain, you don't want it mixed up with mails you'll send as automations (for example mails sent via SMTP in popular services like NextCloud, Immich, etc.). 

So you need to clearly separate between automated emails (on some subdomain) and manual emails (which you can keep on apex domain) that is to avoid your automated emails reputation impact your manual emails reputation (all domains and email servers have a constantly being evaluated reputation). Common services for doing that are Mailgun and Resend. Mailgun recently removed the most elemental features of the free plan so I recommend using Resend instead. 

Then automated emails will be sent from alias@rs.yourdomain.com instead of alias@yourdomain.com, so if people ignore your automated emails (lowering your reputation), the emails you still write manually (to a client for example) will be based on the apex domain reputation, not the subdomain reputation.


## Resend Setup
1. Sing Up on Resend using `admin@yourdomain.com`.
2. In the sidebar click Domains, and add the subdomain from where you want to send automated emails (eg: `rs.yourdomain.com`).
    ![](public/screenshots/resend-guide/resend-add-domain.png)
3. Click 'Add Domain'
4. Click 'Auto Configure' or manually add the DNS records in Cloudflare dashboard.
5. Wait until they're all verified
    ![](public/screenshots/resend-guide/resend-dns-verification.png)
6. Now create a sending API key (Sidebar 'Api Keys' > '+Create API Key')
7. Copy it and store it somewhere safe.
8. You can use this API key for simple sending or for SMTP sending. If you want to use it as SMTP the details are the following:
    - Host: `smtp.resend.com`
    - SMTP User Name: `resend` 
    - SMTP User Password: The API key itself
    - Ports: `25`, `465`, `587`, `2465`, or `2587`. 587 is the standard for STARTTLS.
    
    See [Resend Docs](https://resend.com/docs/send-with-smtp#smtp-settings) for more information.

## Note
The automated emails of the password forgotten feature are sent by Neon (Neon email servers), it's not related to Resend, is a built-in feature of Neon Better Auth.
