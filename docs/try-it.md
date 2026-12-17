# Try the booking platform

You can run the whole site, including booking, payment, My account and admin, in your browser with GitHub Codespaces. It's free within GitHub's monthly allowance for personal accounts (about 60 hours a month), and you don't need to sign up for Render.

## Start it

1. Open **https://codespaces.new/ByspokeCoder/companion-travel?quickstart=1** while signed in to GitHub.
2. Click **Create codespace**. The first start takes two or three minutes.
3. The site opens in a new browser tab. If it doesn't, open the **Ports** tab at the bottom of the editor and click the globe icon next to port 3000.

Only you can open that preview link, because it needs your GitHub sign-in.

## Things to try

1. **Book a journey:** choose **Book** in the menu, pick where you join and leave (for example Castellón de la Plana to Maidstone for a half journey) and a date on or after 1 June 2027.
2. **Choose tickets and seats:** click seats on the upper deck, add your pet's name and weight, and watch the total update.
3. **Your details:** create an account with a password, or continue as a guest.
4. **Pay:** this is a test payment page and no money is taken. Use card **4242 4242 4242 4242**, any future expiry such as 12/30 and any 3-digit code. **4000 0000 0000 0002** shows a declined card.
5. **My account:** see your booking, upload a document (any PDF or photo will do) and see its status.
6. **Approve documents as admin:** go to **/admin** and sign in with the password **preview**. Open **Documents** and approve the uploads.
7. **Print boarding passes:** back in My account, the boarding pass PDF is now available.
8. **Admin console:** /admin opens the dashboard (documents to review, new enquiries, refunds to pay, overdue balances, next departures). The tabs along the top are Dashboard, Bookings, Schedule, Documents, Enquiries and Refunds. Open a booking to cancel it (its seats and pet bays go back on sale), mark a payment, or record a refund. No payment provider is connected yet, so a refund is only recorded: pay it back yourself, then mark it as refunded.

The demo on the public site has a simulated admin console too, with sample bookings: open the booking demo and choose **Staff: admin console (demo)** at the bottom of the page, or go to `demo/index.html#/admin`.

## Stop it

Close the tab. The codespace stops by itself after 30 minutes without use. You can delete it at https://github.com/codespaces. Bookings made in the preview are only test data and disappear when it's deleted.
