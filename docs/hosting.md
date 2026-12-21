# Putting the site live

GitHub Pages can only serve the static marketing pages. Booking, enquiries, document uploads and admin need the Node server and somewhere to keep the database and uploaded files. This repo is set up for **Render** (render.com), which runs the server from GitHub and redeploys every time `main` changes.

## Cost
- Web service, Starter plan: about **$7 a month**. The free plan can't keep a disk, so bookings and uploads would be lost on every restart.
- Disk, 1 GB for the database and pet documents: about **$0.25 a month**.
- Optional: a custom domain is free on Render, but you pay your domain registrar as usual.

## One-time setup (about 10 minutes)
1. Sign up at https://render.com using **Sign in with GitHub**.
2. When asked, let Render access the `companion-travel` repository.
3. In Render, choose **New → Blueprint**, pick `companion-travel`, and confirm. Render reads `render.yaml` from the repo.
4. When it asks for `ADMIN_PASSWORD`, type the password you'll use for `/admin`.
5. Add a payment card (Starter plan) and click **Apply**. The first deploy takes a few minutes.
6. Open the `…onrender.com` address Render shows. The whole site runs from there: home page, Book a seat, Enquire, Upload documents and Admin.

7. In Render, open the service, go to **Environment**, copy the value of `DOCUMENT_KEY` and keep it in a password manager. Every uploaded pet document is encrypted with it: without it, the files (and any backup of them) cannot be opened.

After that, every merge to `main` redeploys on its own.

## Afterwards
- **Your own domain:** in Render, open the service, go to **Settings → Custom Domains**, add your domain, then add the DNS record it shows at your domain registrar. Then set the `BASE_URL` environment variable to `https://yourdomain`, so boarding pass QR codes use it.
- **GitHub Pages:** once Render is live, the Pages copy of the site has buttons that go nowhere. Switch Pages off in the repo's Settings → Pages, or point visitors to the Render address.
- **Backups:** Render takes daily snapshots of the disk. You can also download bookings as CSV from `/admin` at any time.
- **Card payments:** not connected. The site runs in `manual` mode: customers reserve, and you mark bookings paid in admin. Stripe can be added later.
