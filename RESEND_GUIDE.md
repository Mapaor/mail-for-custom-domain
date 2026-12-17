## What is this for?
To allow some of your apps allowing automated email sending, you'll need to set up an automated email sending service like Resend. It will work  from a subdomain as not to alter the reputation of the apex domain.

## Resend Setup
1. Sing Up on Resend using `admin@yourdomain.com`.
2. In the sidebar click Domains, and add the subdomain from where you want to send automated emails (eg: `rs.yourdomain.com`).
    ![](public/screenshots/resend-add-domain.png)
3. Click 'Add Domain'
4. Click 'Auto Configure' or manually add the DNS records in Cloudflare dashboard.
5. Wait until they're all verified
    ![](public/screenshots/resend-dns-verification.png)
6. Now create a sending API key (Sidebar 'Api Keys' > '+Create API Key')
7. Copy it and store it somewhere safe.
8. You can use this API key for simple sending or for SMTP sending (the host is always `smtp.resend.com`, the username `resend` and the password is the  API key). See [Resend Docs](https://resend.com/docs/send-with-smtp#smtp-settings) for more information.
