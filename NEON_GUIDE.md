## Neon setup guide
1. Log In or Sign Up at https://console.neon.tech
2. Create a new project (call it for example `mail-yourdomain-database`)
3. In the sidebar go to Better Auth and enable Auth, then click Configure Auth (Settings -> Better Auth) and copy the Auth URL and JWKS URL, put them in you `.env.local` following the `.env.example` (remember to later on put them on Vercel as well).
   ![](public/screenshots/neon-auth-url.png)
4. Also in this same page (Settings > Better Auth), add the domain where the website will be published as a trusted domain (`mail.yourdomain.com`).
    ![](public/screenshots/neon-add-domain.png)
5. Now go to Settings > Postgres and copy the Data API URL to the env file.
    ![](public/screenshots/neon-api-url.png)
6. Now go to the dashboard of the project and click 'Connection String', then on the bottom of the pop-up click the show password button and copy the connection string (do  not copy the simple quotes `'` characters nor the `psql`, just the string). Paste it in the env file as `NEON_DATABASE_UR`.
    ![](public/screenshots/neon-connection-string.png)
7. Now open the SQL Editor, and paste there the contents of [`database-setup.sql`](./database-setup.sql) and then press the Run button.
    ![](public/screenshots/neon-sql-run.png)
8. Finally open a terminal on your computer, and run `openssl rand -base64 32`, copy the locally generated HMAC-SHA256 44-character string, paste it in the env file as `NEON_AUTH_COOKIE_SECRET`.
