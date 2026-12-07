# What is this?
After having followed `CLOUDFLARE_GUIDE`, `NEON_GUIDE`, `DMARC_GUIDE` and (optionally) `RESEND_GUIDE`, you should have in your Cloudflare domain DNS records similar to the following.

*Note: The Names are the values displayed in the Cloudflare dashboard, not the ones to write. For example `fisica.cat` corresponds to `@`, and `_dmarc.fisica.cat` corresponds to `_dmarc`.*


## Final DNS Records (Example)

Forward Email Basic Setup
```
fisica.cat | MX | mx1.forwardemail.net  | DNS Only | Auto | 10
fisica.cat | MX | mx2.forwardemail.net  | DNS Only | Auto | 10
```

SMTP2GO Basic Setup
```
em750129.fisica.cat | CNAME | return.smtp2go.net | DNS Only | Auto
link.fisica.cat | CNAME | track.smtp2go.net | DNS Only | Auto
```

SMTP2GO DKIM
```
s750129._domainkey.fisica.cat | CNAME | dkim.smtp2go.net | DNS Only | Auto
```

SPF FOR APEX DOMAIN
```
fisica.cat | TXT | "v=spf1 include:spf.smtp2go.com -all" | DNS Only | Auto
```

DOMAIN DMARC (Only set it after SPF and DKIM records are set)
```
_dmarc.fisica.cat | TXT | "v=DMARC1; p=quarantine; adkim=s; aspf=s;" | DNS Only | Auto
```

DOMAIN BIMI LOGO (OPTIONAL)
```
default._bimi.fisica.cat | TXT | "v=BIMI1; l=https://mail.fisica.cat/bimi/logo.svg;" | DNS Only | Auto
```

FORWARD EMAIL EXAMPLE RECORDS

*Remember these are added automatically when users sing up or when they modify their forward email in settings, always via the web app, you do not add these manually.*
```
fisica.cat | TXT | "forward-email=admin:pardo.marti@gmail.com,admin:https://mail.fisica.cat/api/webhooks/incomingMail" | DNS Only | 1h
fisica.cat | TXT | "forward-email=marti:marti.pardo.02@gmail.com,marti:https://mail.fisica.cat/api/webhooks/incomingMail" | DNS Only | 1h
```

RESEND SETUP (OPTIONAL)
```
resend._domainkey.rs | TXT |
p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQCrWaCJbgW8a10Xi+4eBRwRv/SoTc+5LyyYYp6CAsTDOcwmYV5uKxEFjeu30jAeQaUXZ2l0JSQBrS80M1zHhTFep6IRYFHvsXiGrcM2e6iUHg76JCW1Ixy0NO4IDii4Zjg0vV5lKg0Oc00Ptq+GBa8rOWG53Zdpt9r/IWAeGjmeiwIDAQAB | DNS Only | Auto
rsend.rs | CNAME | rsend-euw1.forge.rmta.net | DNS Only | Auto
send.rs | CNAME | send.forge.rmta.net | DNS Only | Auto
```
