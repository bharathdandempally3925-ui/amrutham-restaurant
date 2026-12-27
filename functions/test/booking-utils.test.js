const assert = require("node:assert/strict");
const test = require("node:test");
const { getIndiaDate, getStayDetails, isValidDate } = require("../booking-utils");

const now = new Date("2026-12-14T20:00:00+05:30");

test("date-only bookings charge one 24-hour period per date span", () => {
  assert.deepEqual(getStayDetails("2026-12-15", "2026-12-17", now), {
    nights: 2,
    nightDates: ["2026-12-15", "2026-12-16"]
  });
});

test("checkout date is not occupied", () => {
  const stay = getStayDetails("2026-12-15", "2026-12-16", now);
  assert.deepEqual(stay.nightDates, ["2026-12-15"]);
});

test("India-local today is used when rejecting past check-ins", () => {
  assert.equal(getIndiaDate(now), "2026-12-14");
  assert.throws(() => getStayDetails("2026-12-13", "2026-12-14", now), /past/);
});

test("same-day check-in is rejected after the noon check-in time", () => {
  const beforeNoon = new Date("2026-12-14T06:00:00Z");
  const afterNoon = new Date("2026-12-14T07:00:00Z");
  assert.equal(getStayDetails("2026-12-14", "2026-12-15", beforeNoon).nights, 1);
  assert.throws(
    () => getStayDetails("2026-12-14", "2026-12-15", afterNoon),
    /after 12:00 PM/
  );
});

test("invalid calendar dates and zero-length stays are rejected", () => {
  assert.equal(isValidDate("2026-02-30"), false);
  assert.throws(() => getStayDetails("2026-12-15", "2026-12-15", now), /at least one/);
});

test("invalid date formats are rejected", () => {
  assert.throws(() => getStayDetails("15-12-2026", "2026-12-16", now), /valid/);
});
