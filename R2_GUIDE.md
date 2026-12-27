# (Optional) Cloudflare R2 Setup

## Introduction

If you go to the `/health/env` page, you should see `STORAGE_METHOD` verified, green and using `vercel-blob`.

Great, the only limitation of using Vercel is that incoming emails use Vercel functions to do the POST request to the webhook endpoint, therefore incoming emails are capped by the Vercel Free Plan of 4.5MB in Vercel functions. This means you cannot recieve emails of attachments greater than 4MB. The app also limits sending beyond this limit.

So now we're gonna set up Cloudflare R2 to increase that limit to 20MB. This guide explains how. Luckily the web app and database are designed so you can go back and forth between Vercel Blob and Cloudflare R2.

Follow the steps provided below.

## 1. Do not change `STORAGE_METHOD=cloudflare` (yet)

First, do not delete the Vercel Blob store, nor delete the env vars from the deployment and keep `STORAGE_METHOD` **unset** or explicitly set it to `vercel-blob`. Leave existing ForwardEmail webhooks and DNS records unchanged.

In other words, do nothing, leaeve the previous setup intact.


## 2. Create a private R2 bucket

1. You'll need to set up R2 first, it will ask for your credit card, but you won't be charged unless you exceed the (very generous) Cloudflare R2 Free Plan.
2. Now in the Cloudflare dashboard (yeah the normal dashboard), search for R2, it's inside `Storage and databases > R2 object storage` in the sidebar, go to the overview page of R2.

    ![](public/screenshots/r2-guide/r2-create-bucket-1.png)
3. Create a new bucket, call it how you want (eg: `yourdomain-mail-bucket`). 
    ![](public/screenshots/r2-guide/r2-create-bucket-2.png)
    Save that name as the `CLOUDFLARE_R2_BUCKET` env variable in `.env.local`.
4. Note: Do not enable an R2.dev public URL or attach a public custom domain.
5. Note: Do not manually upload any files into the bucket

## 3. Copy the Account ID and Bucket Name

In the Cloudflare R2 Overview, copy the Clouflare Account ID.

![](public/screenshots/r2-guide/r2-account-id.png)

Save it as `CLOUDFLARE_R2_ACCOUNT_ID` in `.env.local`.

## 3. Create S3 API credentials

1. Go back to the overview page and open the R2 API Token page (button below the Account ID and S3 API URL info).

    ![](public/screenshots/r2-guide/r2-api-tokens-1.png)

2. Create a new Account credential.
    ![](public/screenshots/r2-guide/r2-api-tokens-2.png)

3. Give read and write permissions and make it bucket-specific.

    ![](public/screenshots/r2-guide/r2-api-token-read-write.png)

    Click 'Create Token'.

4. Save the displayed 'Access Key ID' and 'Secret Access Key'. They will not show up again. Save them as `CLOUDFLARE_R2_ACCESS_KEY_ID` and `CLOUDFLARE_R2_SECRET_ACCESS_KEY`.

    ![](public/screenshots/r2-guide/r2-api-token-secret.png)

    No need to save the 'Token Value'.


## 4. Add the env vars to Vercel

In your Vercel project's `Settings > Environment Variables`, add the 4 environment variables. All of them as secrets (not config).

Keep `STORAGE_METHOD` unset or as `vercel-blob`. 

Do not set `CLOUDFLARE_INGRESS_URL` or `CLOUDFLARE_INGRESS_SHARED_SECRET` just to make this milestone look complete: the ingress pipeline does not exist yet. Adding R2 credentials alone does not enable uploads or increase the attachment limit. Redeploy after changing Vercel environment variables so the running deployment receives them.

## 5. Wait

When a later milestone enables R2 uploads, test the complete private upload/read/delete lifecycle in Preview before any production cutover. Keep credentials for **both** providers for as long as either has stored attachments, pending sends/uploads, or cleanup work. Only switch modes after the later direct-upload, Worker/Queue ingress, processing, and DNS reconciliation milestones have been deployed and verified; see [`cloudflare-implementation-plan.md`](./cloudflare-implementation-plan.md).
