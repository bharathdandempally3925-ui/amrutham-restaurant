const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_NIGHTS = 180;

function isValidDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(0);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCFullYear(year, month - 1, day);
  return date.toISOString().slice(0, 10) === value;
}

function getIndiaParts(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  }).formatToParts(now);
  return Object.fromEntries(parts.map(({ type, value }) => [type, value]));
}

function getIndiaDate(now = new Date()) {
  const values = getIndiaParts(now);
  return `${values.year}-${values.month}-${values.day}`;
}

function getStayDetails(checkIn, checkOut, now = new Date()) {
  if (!isValidDate(checkIn) || !isValidDate(checkOut)) {
    throw new Error("Enter valid check-in and check-out dates.");
  }
  if (checkIn < getIndiaDate(now)) {
    throw new Error("Check-in date cannot be in the past.");
  }
  const indiaNow = getIndiaParts(now);
  const currentHour = Number(indiaNow.hour);
  if (checkIn === getIndiaDate(now) && currentHour >= 12) {
    throw new Error("Check-in for today is no longer available after 12:00 PM IST.");
  }

  const start = Date.parse(`${checkIn}T00:00:00.000Z`);
  const end = Date.parse(`${checkOut}T00:00:00.000Z`);
  const nights = (end - start) / DAY_MS;
  if (!Number.isInteger(nights) || nights < 1) {
    throw new Error("Check-out must be at least one 24-hour period after check-in.");
  }
  if (nights > MAX_NIGHTS) {
    throw new Error(`A booking cannot exceed ${MAX_NIGHTS} 24-hour periods.`);
  }

  const nightDates = Array.from({ length: nights }, (_, index) =>
    new Date(start + index * DAY_MS).toISOString().slice(0, 10)
  );
  return { nights, nightDates };
}

module.exports = { getIndiaDate, getStayDetails, isValidDate, MAX_NIGHTS };
