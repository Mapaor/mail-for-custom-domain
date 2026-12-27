# Vercel setup

First make sure your project is set up as a repo import, this way every new pushed commit redeploys the site. Also you should have a domain added to the site (`mail.yourdomain.com`)

Now go to the account/team `Storage` page (eg: `/yourusername/~/stores`) and create a new Blob store.

![](public\vercel\vercel-blob-storage-1.png)

![](public\vercel\vercel-blob-storage-2.png)

Then connect it to the deployed project. 

![](public\vercel\vercel-blob-storage-3.png)

![](public\vercel\vercel-blob-storage-4.png)

When connecting the production store, enable `Add a read-write token env var`. And keep them 'Sensitive'.

Vercel already creates the 3 env vars (`BLOB_READ_WRITE_TOKEN`, `BLOB_STORE_ID` and `BLOB_WEBHOOK_PUBLIC_KEY`) required.

Finally manually add a `CRON_SECRET` env variable to the project, which you can generate with:
```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Vercel provides `VERCEL=1` so no need to set it manually.

The `vercel.json` schedules `/api/mail/cleanup` daily at `03:00` UTC. 

Leave `STORAGE_METHOD` unset (or set it to `vercel-blob`). To then do the migration to Cloudflare R2, see [`R2_GUIDE.md`](R2_GUIDE.md).
