# Firebase room booking setup

The static site and Firebase backend are prepared, but online room bookings are not live until the Firebase and Razorpay values below are configured and deployed.

## 1. Create Firebase resources

1. Select the existing Firebase project `food-ordering-website-website`. Its provided Web app configuration is already in `firebase-config.js`.
2. In Firebase Authentication, enable Google as a sign-in provider and add the website's hosting domain to the authorized domains list.
3. Register reCAPTCHA v3 with Firebase App Check for the website's hosting domain.
4. Replace `YOUR_RECAPTCHA_V3_SITE_KEY` in `firebase-config.js` with the site's reCAPTCHA v3 key. Google sign-in uses the configured Firebase Web app; room booking and booking history also require the App Check site key. These web values are public; do not put Razorpay secrets in this file.
5. Enable Cloud Firestore and choose a location close to the property, preferably `asia-south1`.
6. Enable billing for the project. Cloud Functions, Firestore, App Check, and scheduled cleanup require a billing-enabled Firebase project.
7. Install the Firebase CLI, sign in, and select the project:

   ```powershell
   npm install -g firebase-tools
   firebase login
   firebase use --add
   ```

## 2. Configure Razorpay secrets

Use Razorpay test credentials first. Set the credentials as Firebase secret parameters; never put the secret key or webhook secret in source files or browser code:

```powershell
firebase functions:secrets:set RAZORPAY_KEY_ID
firebase functions:secrets:set RAZORPAY_KEY_SECRET
firebase functions:secrets:set RAZORPAY_WEBHOOK_SECRET
```

In the Razorpay dashboard, add a webhook pointing to:

```text
https://asia-south1-food-ordering-website-website.cloudfunctions.net/razorpayWebhook
```

Subscribe to the `payment.captured` event. Use the same webhook secret you stored in Firebase.

## 3. Deploy

From the project root:

```powershell
cd functions
npm install
cd ..
firebase deploy --only functions,firestore:rules,firestore:indexes,hosting
```

Customers sign in with Google on `login.html`; first-time sign-in creates their Firebase Authentication account. Food checkout also requires the same Google sign-in and includes the customer's Google email in the WhatsApp order details. Food orders still follow the existing UPI/COD and restaurant-confirmation flow and are not stored in the account's history. Room booking requires sign-in, and each reservation is linked to that customer's Firebase UID. The account page loads only reservations matching the signed-in UID; it does not read booking records directly from Firestore.

The backend sets the rate to ₹1,500 for each 24-hour date span. Date-only selections mean 12:00 PM IST check-in and check-out. One room is held transactionally for up to 12 minutes while payment is pending; a captured and verified Razorpay payment confirms the booking automatically. Expired holds are released by a scheduled function.

Firestore client access is denied by default. Booking creation and payment verification require valid Firebase App Check tokens; inventory updates and confirmation run through trusted Cloud Functions. If payment is captured only after the hold expires or the inventory has already been released, the booking is marked `requires_refund` rather than confirming a conflicting reservation; the operator must resolve that exceptional payment.

## 4. Verify before taking live payments

1. Deploy with Razorpay test credentials.
2. Make a test booking and confirm that the page displays the confirmed booking only after payment verification.
3. Test two simultaneous attempts for the same room and dates; only one should receive a payment order.
4. Confirm the `payment.captured` webhook is delivered successfully in Razorpay.
5. Test an abandoned checkout and confirm its inventory becomes available after the hold expires.
6. Only after these checks, switch to live Razorpay keys and verify the live webhook configuration.

Run the backend's focused unit tests with `npm test` from the `functions` directory.
