const crypto = require("node:crypto");
const admin = require("firebase-admin");
const Razorpay = require("razorpay");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { HttpsError, onCall, onRequest } = require("firebase-functions/v2/https");
const { defineSecret } = require("firebase-functions/params");
const logger = require("firebase-functions/logger");
const { getStayDetails } = require("./booking-utils");

admin.initializeApp();

const db = admin.firestore();
const REGION = "asia-south1";
const HOLD_MINUTES = 12;
const ROOM_NAMES = {
  "room-1": "Luxury Room 1",
  "room-2": "Luxury Room 2",
  "room-3": "Luxury Room 3"
};
const RAZORPAY_KEY_ID = defineSecret("RAZORPAY_KEY_ID");
const RAZORPAY_KEY_SECRET = defineSecret("RAZORPAY_KEY_SECRET");
const RAZORPAY_WEBHOOK_SECRET = defineSecret("RAZORPAY_WEBHOOK_SECRET");

function getRazorpay() {
  return new Razorpay({
    key_id: RAZORPAY_KEY_ID.value(),
    key_secret: RAZORPAY_KEY_SECRET.value()
  });
}

function normalizePhone(value) {
  if (typeof value !== "string") {
    throw new HttpsError("invalid-argument", "Enter a valid Indian mobile number.");
  }
  const compact = value.trim().replace(/[\s()-]/g, "");
  const localNumber = compact.startsWith("+91")
    ? compact.slice(3)
    : compact.startsWith("91") && compact.length === 12
      ? compact.slice(2)
      : compact;
  if (!/^[6-9]\d{9}$/.test(localNumber)) {
    throw new HttpsError("invalid-argument", "Enter a valid 10-digit Indian mobile number.");
  }
  return localNumber;
}

function getBookingInput(data) {
  if (!data || typeof data !== "object") {
    throw new HttpsError("invalid-argument", "Booking details are required.");
  }
  const roomId = data.roomId;
  if (!Object.prototype.hasOwnProperty.call(ROOM_NAMES, roomId)) {
    throw new HttpsError("invalid-argument", "Select one of the three listed rooms.");
  }

  const guestName = typeof data.guestName === "string" ? data.guestName.trim() : "";
  if (!guestName || guestName.length > 80) {
    throw new HttpsError("invalid-argument", "Enter a name of up to 80 characters.");
  }
  const guests = Number(data.guests);
  if (!Number.isInteger(guests) || guests < 1 || guests > 4) {
    throw new HttpsError("invalid-argument", "Guest count must be between 1 and 4.");
  }

  let stay;
  try {
    stay = getStayDetails(data.checkIn, data.checkOut);
  } catch (error) {
    throw new HttpsError("invalid-argument", error.message);
  }

  return {
    roomId,
    guestName,
    guestPhone: normalizePhone(data.guestPhone),
    guests,
    checkIn: data.checkIn,
    checkOut: data.checkOut,
    ...stay,
    amountPaise: stay.nights * 150000
  };
}

function getSlotRefs(roomId, nightDates) {
  return nightDates.map((date) => db.collection("roomInventory").doc(`${roomId}_${date}`));
}

async function releaseBookingHold(bookingId, status) {
  const bookingRef = db.collection("roomBookings").doc(bookingId);
  await db.runTransaction(async (transaction) => {
    const bookingSnapshot = await transaction.get(bookingRef);
    if (!bookingSnapshot.exists) return;
    const booking = bookingSnapshot.data();
    if (booking.status !== "awaiting_payment") return;

    const slotRefs = getSlotRefs(booking.roomId, booking.nightDates);
    const slotSnapshots = await transaction.getAll(...slotRefs);
    slotSnapshots.forEach((snapshot, index) => {
      if (snapshot.exists && snapshot.data().bookingId === bookingId) {
        transaction.delete(slotRefs[index]);
      }
    });
    transaction.update(bookingRef, {
      status,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });
  });
}

exports.createRoomBooking = onCall(
  {
    region: REGION,
    enforceAppCheck: true,
    secrets: [RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET],
    timeoutSeconds: 60
  },
  async (request) => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Sign in with Google before booking a room.");
    }
    const booking = getBookingInput(request.data);
    const bookingRef = db.collection("roomBookings").doc();
    const slotRefs = getSlotRefs(booking.roomId, booking.nightDates);
    const now = Date.now();
    const holdExpiresAt = admin.firestore.Timestamp.fromMillis(now + HOLD_MINUTES * 60 * 1000);

    try {
      await db.runTransaction(async (transaction) => {
        const slotSnapshots = await transaction.getAll(...slotRefs);
        const unavailable = slotSnapshots.some((snapshot) => {
          if (!snapshot.exists) return false;
          const slot = snapshot.data();
          return slot.status !== "awaiting_payment"
            || !slot.expiresAt
            || slot.expiresAt.toMillis() > now;
        });
        if (unavailable) {
          throw new HttpsError(
            "already-exists",
            "This room is not available for those dates. Choose another room or dates."
          );
        }

        transaction.create(bookingRef, {
          roomId: booking.roomId,
          roomName: ROOM_NAMES[booking.roomId],
          authUid: request.auth.uid,
          guestName: booking.guestName,
          guestPhone: booking.guestPhone,
          guests: booking.guests,
          checkIn: booking.checkIn,
          checkOut: booking.checkOut,
          nightDates: booking.nightDates,
          nights: booking.nights,
          amountPaise: booking.amountPaise,
          currency: "INR",
          status: "awaiting_payment",
          paymentStatus: "pending",
          holdExpiresAt,
          createdAt: admin.firestore.FieldValue.serverTimestamp()
        });

        slotRefs.forEach((slotRef) => {
          transaction.set(slotRef, {
            bookingId: bookingRef.id,
            status: "awaiting_payment",
            expiresAt: holdExpiresAt
          });
        });
      });
    } catch (error) {
      if (error instanceof HttpsError) throw error;
      logger.error("Could not reserve room inventory", { bookingId: bookingRef.id, error });
      throw new HttpsError("internal", "Could not reserve this room. Please try again.");
    }

    let order;
    try {
      order = await getRazorpay().orders.create({
        amount: booking.amountPaise,
        currency: "INR",
        receipt: bookingRef.id.slice(0, 40),
        notes: {
          bookingId: bookingRef.id,
          roomId: booking.roomId
        }
      });
      await bookingRef.update({ razorpayOrderId: order.id });
    } catch (error) {
      logger.error("Could not create Razorpay room order", { bookingId: bookingRef.id, error });
      try {
        await releaseBookingHold(bookingRef.id, "payment_creation_failed");
      } catch (cleanupError) {
        logger.error("Could not release room hold after payment setup failed", {
          bookingId: bookingRef.id,
          error: cleanupError
        });
      }
      throw new HttpsError("internal", "Could not start payment. Please try again.");
    }

    return {
      bookingId: bookingRef.id,
      roomName: ROOM_NAMES[booking.roomId],
      checkIn: booking.checkIn,
      checkOut: booking.checkOut,
      nights: booking.nights,
      amountPaise: booking.amountPaise,
      currency: "INR",
      razorpayOrderId: order.id,
      keyId: RAZORPAY_KEY_ID.value(),
      holdExpiresAt: holdExpiresAt.toMillis()
    };
  }
);

function safeCompareHex(expected, supplied) {
  if (typeof supplied !== "string" || !/^[a-f0-9]{64}$/i.test(supplied)) return false;
  const expectedBuffer = Buffer.from(expected, "hex");
  const suppliedBuffer = Buffer.from(supplied, "hex");
  return expectedBuffer.length === suppliedBuffer.length
    && crypto.timingSafeEqual(expectedBuffer, suppliedBuffer);
}

function getCapturedAtMillis(payment) {
  const timestamp = Number(payment.captured_at);
  return Number.isFinite(timestamp) && timestamp > 0 ? timestamp * 1000 : Date.now();
}

async function confirmCapturedPayment({ orderId, paymentId, amount, currency, capturedAt }) {
  const matches = await db.collection("roomBookings")
    .where("razorpayOrderId", "==", orderId)
    .limit(1)
    .get();
  if (matches.empty) return { status: "booking_not_found" };

  const bookingRef = matches.docs[0].ref;
  const bookingId = bookingRef.id;
  return db.runTransaction(async (transaction) => {
    const bookingSnapshot = await transaction.get(bookingRef);
    if (!bookingSnapshot.exists) return { status: "booking_not_found" };
    const booking = bookingSnapshot.data();

    if (Number(amount) !== booking.amountPaise || currency !== booking.currency) {
      return { status: "payment_mismatch" };
    }
    if (booking.status === "confirmed" && booking.paymentId === paymentId) {
      return { status: "confirmed", bookingId, roomName: booking.roomName };
    }
    if (booking.status === "confirmed") {
      transaction.update(bookingRef, {
        additionalPaymentIds: admin.firestore.FieldValue.arrayUnion(paymentId),
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });
      return { status: "additional_payment_requires_refund", bookingId, roomName: booking.roomName };
    }
    if (booking.status === "requires_refund" && booking.paymentId === paymentId) {
      return { status: "requires_refund", bookingId };
    }
    if (booking.status === "requires_refund") {
      transaction.update(bookingRef, {
        additionalPaymentIds: admin.firestore.FieldValue.arrayUnion(paymentId),
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });
      return { status: "additional_payment_requires_refund", bookingId, roomName: booking.roomName };
    }

    const slotRefs = getSlotRefs(booking.roomId, booking.nightDates);
    const slotSnapshots = await transaction.getAll(...slotRefs);
    const holdExpiresAt = booking.holdExpiresAt.toMillis();
    const canConfirm = booking.status === "awaiting_payment"
      && capturedAt <= holdExpiresAt
      && slotSnapshots.every((snapshot) =>
        snapshot.exists
        && snapshot.data().bookingId === bookingId
        && snapshot.data().status === "awaiting_payment"
      );

    if (!canConfirm) {
      transaction.update(bookingRef, {
        status: "requires_refund",
        paymentStatus: "captured",
        paymentId,
        paymentCapturedAt: admin.firestore.Timestamp.fromMillis(capturedAt),
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });
      return { status: "requires_refund", bookingId };
    }

    transaction.update(bookingRef, {
      status: "confirmed",
      paymentStatus: "captured",
      paymentId,
      paymentCapturedAt: admin.firestore.Timestamp.fromMillis(capturedAt),
      confirmedAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });
    slotRefs.forEach((slotRef) => {
      transaction.set(slotRef, {
        bookingId,
        status: "confirmed",
        confirmedAt: admin.firestore.FieldValue.serverTimestamp()
      });
    });
    return { status: "confirmed", bookingId, roomName: booking.roomName };
  });
}

exports.listMyRoomBookings = onCall(
  {
    region: REGION,
    enforceAppCheck: true,
    timeoutSeconds: 60
  },
  async (request) => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Sign in before viewing your bookings.");
    }
    const snapshot = await db.collection("roomBookings")
      .where("authUid", "==", request.auth.uid)
      .orderBy("createdAt", "desc")
      .limit(50)
      .get();
    const bookings = snapshot.docs.map((document) => {
      const booking = document.data();
      return {
        bookingId: document.id,
        roomName: booking.roomName,
        checkIn: booking.checkIn,
        checkOut: booking.checkOut,
        guests: booking.guests,
        amountPaise: booking.amountPaise,
        status: booking.status,
        createdAt: booking.createdAt ? booking.createdAt.toMillis() : 0
      };
    });
    return { bookings };
  }
);

exports.verifyRoomPayment = onCall(
  {
    region: REGION,
    enforceAppCheck: true,
    secrets: [RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET],
    timeoutSeconds: 60
  },
  async (request) => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Sign in before verifying a booking payment.");
    }
    const data = request.data || {};
    const { bookingId, razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: signature } = data;
    if ([bookingId, orderId, paymentId, signature].some((value) => typeof value !== "string" || !value)) {
      throw new HttpsError("invalid-argument", "Payment verification details are incomplete.");
    }

    const bookingSnapshot = await db.collection("roomBookings").doc(bookingId).get();
    if (!bookingSnapshot.exists || bookingSnapshot.data().razorpayOrderId !== orderId) {
      throw new HttpsError("not-found", "Booking payment could not be matched.");
    }
    if (bookingSnapshot.data().authUid !== request.auth.uid) {
      throw new HttpsError("permission-denied", "This booking belongs to another account.");
    }
    const expectedSignature = crypto
      .createHmac("sha256", RAZORPAY_KEY_SECRET.value())
      .update(`${orderId}|${paymentId}`)
      .digest("hex");
    if (!safeCompareHex(expectedSignature, signature)) {
      throw new HttpsError("permission-denied", "Payment signature could not be verified.");
    }

    let payment;
    try {
      payment = await getRazorpay().payments.fetch(paymentId);
    } catch (error) {
      logger.error("Could not fetch Razorpay payment", { bookingId, paymentId, error });
      throw new HttpsError("unavailable", "Payment status is not available yet. Please try verification again.");
    }
    if (payment.order_id !== orderId || payment.status !== "captured") {
      throw new HttpsError("failed-precondition", "Payment has not been captured yet.");
    }

    const result = await confirmCapturedPayment({
      orderId,
      paymentId,
      amount: payment.amount,
      currency: payment.currency,
      capturedAt: getCapturedAtMillis(payment)
    });
    return result;
  }
);

exports.razorpayWebhook = onRequest(
  {
    region: REGION,
    secrets: [RAZORPAY_WEBHOOK_SECRET],
    timeoutSeconds: 60
  },
  async (request, response) => {
    const signature = request.get("x-razorpay-signature");
    const expectedSignature = crypto
      .createHmac("sha256", RAZORPAY_WEBHOOK_SECRET.value())
      .update(request.rawBody)
      .digest("hex");
    if (!safeCompareHex(expectedSignature, signature)) {
      response.status(400).send("Invalid webhook signature.");
      return;
    }

    const payment = request.body
      && request.body.payload
      && request.body.payload.payment
      && request.body.payload.payment.entity;
    if (!request.body || request.body.event !== "payment.captured" || !payment) {
      response.status(200).json({ received: true, ignored: true });
      return;
    }

    try {
      const result = await confirmCapturedPayment({
        orderId: payment.order_id,
        paymentId: payment.id,
        amount: payment.amount,
        currency: payment.currency,
        capturedAt: getCapturedAtMillis(payment)
      });
      response.status(200).json({ received: true, status: result.status });
    } catch (error) {
      logger.error("Razorpay webhook processing failed", { paymentId: payment.id, error });
      response.status(500).send("Webhook processing failed.");
    }
  }
);

async function expireBookingHold(bookingId) {
  await releaseBookingHold(bookingId, "expired");
}

exports.expireRoomBookingHolds = onSchedule(
  {
    region: REGION,
    schedule: "every 5 minutes",
    timeZone: "Asia/Kolkata"
  },
  async () => {
    const now = admin.firestore.Timestamp.now();
    const expired = await db.collection("roomBookings")
      .where("status", "==", "awaiting_payment")
      .where("holdExpiresAt", "<=", now)
      .limit(100)
      .get();
    await Promise.all(expired.docs.map((snapshot) => expireBookingHold(snapshot.id)));
  }
);
