import assert from "assert/strict";
import crypto from "crypto";
import {
  extractMessage,
  handleVerification,
  verifySignature,
  buildTextPayload,
  buildButtonPayload,
  buildListPayload,
  buildReadAndTypingPayload,
} from "../services/metaWhatsapp.js";
import {
  cleanUrl,
  formatOutletName,
  stripUrlsForSearch,
  formatWhatsAppVerdict,
} from "../services/messageFormatter.js";

process.env.META_WEBHOOK_VERIFY_TOKEN = "test-verify-token";
process.env.META_APP_SECRET = "test-app-secret";

const verificationRequest = {
  query: {
    "hub.mode": "subscribe",
    "hub.verify_token": "test-verify-token",
    "hub.challenge": "challenge-123",
  },
};
assert.equal(handleVerification(verificationRequest), "challenge-123");
assert.equal(
  handleVerification({ query: { ...verificationRequest.query, "hub.verify_token": "wrong" } }),
  null
);

const payload = JSON.stringify({
  entry: [{ changes: [{ value: { messages: [{
    from: "2348000000000",
    id: "wamid.test",
    type: "text",
    text: { body: "A claim" },
  }] } }] }],
});
const signature = crypto.createHmac("sha256", process.env.META_APP_SECRET).update(payload).digest("hex");
const signedRequest = {
  rawBody: Buffer.from(payload),
  get: (header) => header === "X-Hub-Signature-256" ? `sha256=${signature}` : "",
};
assert.doesNotThrow(() => verifySignature(signedRequest));
assert.throws(() => verifySignature({ ...signedRequest, rawBody: Buffer.from(`${payload}x`) }));

assert.deepEqual(extractMessage(JSON.parse(payload)), {
  from: "2348000000000",
  type: "text",
  text: "A claim",
  imageId: null,
  caption: "",
  messageId: "wamid.test",
});

// Read receipt + native typing indicator payload
assert.deepEqual(buildReadAndTypingPayload("wamid.test"), {
  messaging_product: "whatsapp",
  status: "read",
  message_id: "wamid.test",
  typing_indicator: { type: "text" },
});
assert.deepEqual(buildReadAndTypingPayload("wamid.test", { includeTyping: false }), {
  messaging_product: "whatsapp",
  status: "read",
  message_id: "wamid.test",
});

// Outgoing quoted reply payload
assert.deepEqual(buildTextPayload("2348000000000", "Hello", { replyToMessageId: "wamid.test" }), {
  messaging_product: "whatsapp",
  recipient_type: "individual",
  to: "2348000000000",
  type: "text",
  text: { body: "Hello", preview_url: false },
  context: { message_id: "wamid.test" },
});

// URL cleanup & outlet naming
assert.equal(
  cleanUrl("https://x.com/papichulo4224/status/2084976241287786612?a=fo5nb0OozeEYsamxP9I&s=19"),
  "https://x.com/papichulo4224/status/2084976241287786612"
);
assert.equal(
  cleanUrl("https://www.premiumtimesng.com/news/top-news/fuel-subsidy/?utm_source=whatsapp&fbclid=123"),
  "https://www.premiumtimesng.com/news/top-news/fuel-subsidy"
);
assert.equal(formatOutletName("https://www.thecable.ng/some-story"), "TheCable");
assert.equal(formatOutletName("https://businessday.ng/news/article"), "BusinessDay");

// Strip URL noise for search while keeping claim text
assert.equal(
  stripUrlsForSearch(
    "- Peter Obi, NDC Presidential Candidate. https://x.com/papichulo4224/status/2084976?s=19 Fact check this for me."
  ),
  "- Peter Obi, NDC Presidential Candidate. Fact check this for me."
);
// Extract slug when user sends ONLY a bare article URL
assert.equal(
  stripUrlsForSearch("https://www.thecable.ng/tinubu-signs-new-minimum-wage-bill/"),
  "tinubu signs new minimum wage bill"
);

// Standardized WhatsApp verdict formatting (clean, zero emojis, no heavy bars)
const formattedVerified = formatWhatsAppVerdict({
  verdict: "VERIFIED",
  confidence: 95,
  whatWeFound: "Yes, President Bola Tinubu announced the removal of the petrol subsidy on May 29, 2023.",
  sources: [
    { url: "https://www.premiumtimesng.com/news/fuel-subsidy/?utm_source=tw", site: "premiumtimesng.com" },
    { url: "https://www.thecable.ng/tinubu-fuel-subsidy", site: "thecable.ng" },
  ],
});
assert.ok(formattedVerified.includes("*CIVICSENSE FACT-CHECK*"));
assert.ok(formattedVerified.includes("*VERDICT: VERIFIED* · 95% confidence"));
assert.ok(!formattedVerified.includes("━"));
assert.ok(formattedVerified.includes("• Premium Times — https://www.premiumtimesng.com/news/fuel-subsidy"));
assert.ok(formattedVerified.includes("_CivicSense · civicsense.fyi_"));

const formattedUnverified = formatWhatsAppVerdict({
  verdict: "UNVERIFIED",
  confidence: 65,
  whatWeFound: "No verifiable record shows this statement was made.",
  source: "Multiple Nigerian news sources",
  sources: [],
});
assert.ok(formattedUnverified.includes("Checked across Premium Times, Punch, TheCable, Channels TV & Dubawa"));

// Interactive button_reply & list_reply extraction + payload limits
const interactivePayload = {
  entry: [{ changes: [{ value: { messages: [{
    from: "2348000000000",
    id: "wamid.btn1",
    type: "interactive",
    interactive: {
      type: "button_reply",
      button_reply: { id: "menu:pu", title: "Find my polling unit" },
    },
  }] } }] }],
};
assert.deepEqual(extractMessage(interactivePayload), {
  from: "2348000000000",
  type: "interactive",
  text: "Find my polling unit",
  actionId: "menu:pu",
  imageId: null,
  caption: "",
  messageId: "wamid.btn1",
});

const btnOut = buildButtonPayload("2348000000000", {
  body: "Welcome",
  buttons: [
    { id: "menu:claim", title: "Check a claim" },
    { id: "menu:pu", title: "Find my polling unit" },
    { id: "menu:ballot", title: "Who’s on my ballot?" },
  ],
});
assert.equal(btnOut.interactive.action.buttons.length, 3);
assert.equal(btnOut.interactive.action.buttons[1].reply.title, "Find my polling unit");

const listOut = buildListPayload("2348000000000", {
  body: "Select your polling unit",
  buttonText: "Choose unit",
  sectionTitle: "Polling units",
  rows: [
    {
      id: "pu:unit:24-01-04-019",
      title: "19, KAREEM-BABATUNDE STREET",
      description: "Code: 24-01-04-019 · 19, KAREEM-BABATUNDE STREET",
    },
  ],
});
assert.ok(listOut.interactive.action.sections[0].rows[0].title.length <= 24);
assert.ok(listOut.interactive.action.sections[0].rows[0].description.length <= 72);

console.log("Meta WhatsApp adapter & formatter tests passed.");
