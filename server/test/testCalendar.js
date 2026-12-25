import assert from "node:assert/strict";
import { generateIcsCalendar } from "../services/calendarService.js";
import { ELECTION_CALENDAR_2027 } from "../data/electionCalendar2027.js";
import { buildCalendarEmailHtml } from "../services/mailer.js";

const ics = generateIcsCalendar(ELECTION_CALENDAR_2027);

// 1. CRLF line endings only
assert.ok(!/(?<!\r)\n/.test(ics), "ICS must use CRLF line endings only");

// 2. VTIMEZONE block present for Africa/Lagos before first VEVENT
const vtzStart = ics.indexOf("BEGIN:VTIMEZONE\r\n");
const vtzEnd = ics.indexOf("END:VTIMEZONE\r\n");
const firstEvent = ics.indexOf("BEGIN:VEVENT\r\n");

assert.ok(vtzStart !== -1, "ICS must include BEGIN:VTIMEZONE");
assert.ok(vtzEnd > vtzStart, "ICS must include END:VTIMEZONE after BEGIN:VTIMEZONE");
assert.ok(firstEvent > vtzEnd, "VTIMEZONE must appear before the first VEVENT");
assert.ok(ics.includes("TZID:Africa/Lagos\r\n"), "ICS must define TZID:Africa/Lagos");
assert.ok(ics.includes("TZOFFSETFROM:+0100\r\n"), "ICS must include TZOFFSETFROM:+0100");
assert.ok(ics.includes("TZOFFSETTO:+0100\r\n"), "ICS must include TZOFFSETTO:+0100");
assert.ok(ics.includes("TZNAME:WAT\r\n"), "ICS must include TZNAME:WAT");

// 3. Line length <= 75 chars (RFC 5545 folding)
const lines = ics.split("\r\n");
for (const line of lines) {
  assert.ok(line.length <= 75, `ICS line exceeds 75 chars (${line.length}): ${line}`);
}

// 4. All events included
const eventCount = (ics.match(/BEGIN:VEVENT\r\n/g) || []).length;
assert.equal(eventCount, ELECTION_CALENDAR_2027.length, "ICS must contain all 2027 election events");

// 5. Email HTML links point to Render API URL, not Vercel static domain
const apiUrl = "https://civic-sense-bot-server-pb5w.onrender.com";
const feedUrl = `${apiUrl}/api/calendar/2027.ics`;
const html = buildCalendarEmailHtml({
  siteUrl: "https://civicsense.fyi",
  calendarUrl: `${feedUrl}?download=1`,
  webcalUrl: feedUrl.replace(/^https?:/, "webcal:"),
});

assert.ok(
  html.includes(`href="webcal://civic-sense-bot-server-pb5w.onrender.com/api/calendar/2027.ics"`),
  "Email HTML must link webcal to Render API URL without ?download=1"
);
assert.ok(
  html.includes(`href="https://civic-sense-bot-server-pb5w.onrender.com/api/calendar/2027.ics?download=1"`),
  "Email HTML must link ICS download to Render API URL with ?download=1"
);
assert.ok(
  !html.includes("civicsense.fyi/api/calendar/2027.ics"),
  "Email HTML must not point calendar links to civicsense.fyi"
);

console.log(`testCalendar.js passed (${eventCount} events verified)`);
