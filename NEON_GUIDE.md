## Neon setup guide
1. Log In or Sign Up at https://console.neon.tech
2. Create a new project (call it for example `mail-yourdomain-database`)
4. As additional features check in 'Better Auth'.
5. No need to add the stuff to the project the agent says. Simply proceed to the Neon console  (click 'My app is connected').
6. In the sidebar go to Better Auth and click Configure Auth (Settings -> Better Auth) and copy the Auth URL and JWKS URL, put them in you `.env.local` following the `.env.example` (remember to later on put them on Vercel as well).
   ![](public/screenshots/neon-guide/neon-auth-url.png)
4. Also in this same page (Settings > Better Auth), add the domain where the website will be published as a trusted domain (`mail.yourdomain.com`).
    ![](public/screenshots/neon-guide/neon-add-domain.png)
5. Now go to Settings > Postgres and click 'Enable Data API'
6. Then go to Postgres databases > Data API and copy the URL (the one that ends with `.../rest/v1`) to the env file.
    ![](public/screenshots/neon-guide/neon-api-url.png)
7. Now click 'Connect' at the top of the sidebar and in the 'Connection String' tab, on the bottom of the pop-up, click the show password button and copy the connection string (do not copy the `psql`, just the string, but including the simple quotes `'`). Paste it in the env file as `NEON_DATABASE_UR`.
    ![](public/screenshots/neon-guide/neon-connection-string.png)
8. Now open the SQL Editor, and paste there the contents of [`database-setup.sql`](./database-setup.sql) and then press the Run button. Don't worry if there's warnings of 'Already exists' it's normal, the sql query is designed to be idempotent (can be rerun without breaking anything).
    ![](public/screenshots/neon-guide/neon-sql-run.png)
9. Finally open a terminal on your computer, and run `openssl rand -base64 32`, copy the locally generated HMAC-SHA256 44-character string, paste it in the env file as `NEON_AUTH_COOKIE_SECRET`.
10. Now after finishing `CLOUDFLARE_GUIDE.md`, go to the `health/env` page of your deployed site (https://mail.yourdomain.com/health/env) and check if Neon is properly configured.
