# Vercel setup

Repeat for each domain's Vercel project. No paid plan is needed.

1. Set the project to **Node.js 22 or newer**.
2. Before the database cutover, create a **private Blob store** from the account/team Stores page (for example, `/martipardo02/~/stores`), not the project's Storage page. Connect it to the matching project from the store's **Projects** tab. Prefer one private store per domain.
3. When connecting the production store, enable **Add a read-write token env var**. Vercel creates `BLOB_READ_WRITE_TOKEN` (required for browser uploads), and may also create `BLOB_STORE_ID` and `BLOB_WEBHOOK_PUBLIC_KEY`. Since the **Sensitive** toggle applies to the whole connection, turn it on; it is fine if it redacts the identifier and public key too. Vercel manages these production variables, so do not add them manually in project settings. `.env.example` may document `BLOB_READ_WRITE_TOKEN` as a local-development placeholder; never put a real token there. Do not expose any of these under `NEXT_PUBLIC_*`.

   For local attachment testing, use a **separate private development Blob store** connected only to the Development environment, with Sensitive off for that Development connection, then run `vercel env pull .env.local` in the linked project. Keep `.env.local` private and uncommitted. If you don't need local attachment testing, skip this; test attachments against the deployed project with disposable mail instead.
4. Add a different `CRON_SECRET` to each project's **Production** environment and mark it **Sensitive**. Generate it with:
   ```sh
   node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
   ```
5. Prepare these settings before applying the SQL. For an existing database, run the one-time `database-migration-reset-mail.sql`, then `database-setup.sql`; for a fresh database, run `database-setup.sql` only. Deploy the matching code after setup and environment configuration are ready.
6. Vercel provides `VERCEL=1`; do not set it manually. `vercel.json` schedules `/api/mail/cleanup` daily at `03:00` UTC; Hobby may run it within that hour. After deployment, verify attachment upload/download and cleanup authorization. Blob and Function quotas are finite.

See [Vercel Blob docs](https://vercel.com/docs/vercel-blob) for details. Follow `MAIL_PIPELINE_GUIDE.md` for cutover and mail/provider checks.
