import crypto from "crypto";
import https from "https";
import axios from "axios";
import { validateImageBuffer, bufferToDataUrl } from "./image.js";

const GRAPH_URL = "https://graph.facebook.com/v21.0";
const META_TIMEOUT_MS = Number(process.env.META_TIMEOUT_MS) || 15000;
const MAX_BYTES = (Number(process.env.META_MEDIA_MAX_MB) || 5) * 1024 * 1024;
const keepAliveAgent = new https.Agent({ keepAlive: true, maxSockets: 25 });

/**
 * Safely clip a string by Unicode codepoint count so Meta's strict interactive
 * limits (20-char button, 24-char list title, 72-char list description, 1024-char body)
 * are never exceeded.
 */
export function clipMetaText(value, maxChars, { singleLine = false, ellipsis = true } = {}) {
  let clean = String(value ?? "");
  if (singleLine) {
    clean = clean.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ");
  }
  clean = clean.trim();
  const chars = Array.from(clean);
  if (chars.length <= maxChars) return clean;
  if (!ellipsis || maxChars <= 3) {
    return chars.slice(0, maxChars).join("").trimEnd();
  }
  return `${chars.slice(0, maxChars - 1).join("").trimEnd()}…`;
}

export function handleVerification(req) {
  const expected = process.env.META_WEBHOOK_VERIFY_TOKEN;
  if (!expected) return null;
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];
  if (mode === "subscribe" && token === expected && challenge) return challenge;
  return null;
}

export function verifySignature(req) {
  const secret = process.env.META_APP_SECRET;
  if (!secret) throw new Error("META_APP_SECRET is not set");
  const provided = (req.get("X-Hub-Signature-256") || "").replace(/^sha256=/, "");
  const computed = crypto
    .createHmac("sha256", secret)
    .update(req.rawBody || Buffer.alloc(0))
    .digest("hex");
  if (
    provided.length !== computed.length ||
    !crypto.timingSafeEqual(Buffer.from(provided, "hex"), Buffer.from(computed, "hex"))
  ) {
    throw new Error("Signature mismatch");
  }
}

export function extractMessage(update) {
  for (const entry of update?.entry || []) {
    for (const change of entry.changes || []) {
      const value = change?.value || {};
      for (const message of Array.isArray(value.messages) ? value.messages : []) {
        const from = message?.from || value.contacts?.[0]?.wa_id || null;
        if (!from) continue;
        const type = message?.type;

        if (type === "interactive") {
          const inter = message?.interactive || {};
          if (inter.type === "button_reply") {
            return {
              from,
              type,
              text: String(inter.button_reply?.title || "").trim(),
              actionId: String(inter.button_reply?.id || "").trim(),
              imageId: null,
              caption: "",
              messageId: message?.id || "",
            };
          }
          if (inter.type === "list_reply") {
            return {
              from,
              type,
              text: String(inter.list_reply?.title || "").trim(),
              actionId: String(inter.list_reply?.id || "").trim(),
              imageId: null,
              caption: "",
              messageId: message?.id || "",
            };
          }
        }

        if (type === "button") {
          return {
            from,
            type,
            text: String(message?.button?.text || "").trim(),
            actionId: String(message?.button?.payload || "").trim(),
            imageId: null,
            caption: "",
            messageId: message?.id || "",
          };
        }

        return {
          from,
          type,
          text: String(message?.text?.body || "").trim(),
          imageId: type === "image" ? message?.image?.id : null,
          caption: type === "image" ? String(message?.image?.caption || "").trim() : "",
          messageId: message?.id || "",
        };
      }
    }
  }
  return null;
}

export function buildTextPayload(to, body, { replyToMessageId } = {}) {
  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to,
    type: "text",
    text: { body, preview_url: false },
    ...(replyToMessageId ? { context: { message_id: replyToMessageId } } : {}),
  };
}

export function buildButtonPayload(
  to,
  { header, body, footer, buttons = [] },
  { replyToMessageId } = {}
) {
  if (!Array.isArray(buttons) || buttons.length === 0 || buttons.length > 3) {
    throw new Error("WhatsApp reply-button messages require between 1 and 3 buttons");
  }

  const interactive = {
    type: "button",
    body: { text: clipMetaText(body, 1024) },
    action: {
      buttons: buttons.map((btn) => ({
        type: "reply",
        reply: {
          id: clipMetaText(btn.id, 256, { singleLine: true, ellipsis: false }),
          title: clipMetaText(btn.title, 20, { singleLine: true }),
        },
      })),
    },
  };

  if (header) {
    interactive.header = {
      type: "text",
      text: clipMetaText(header, 60, { singleLine: true }),
    };
  }
  if (footer) {
    interactive.footer = {
      text: clipMetaText(footer, 60, { singleLine: true }),
    };
  }

  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to,
    type: "interactive",
    interactive,
    ...(replyToMessageId ? { context: { message_id: replyToMessageId } } : {}),
  };
}

export function buildListPayload(
  to,
  {
    header,
    body,
    footer,
    buttonText = "Choose option",
    sectionTitle = "Options",
    rows = [],
  },
  { replyToMessageId } = {}
) {
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > 10) {
    throw new Error("WhatsApp interactive lists require between 1 and 10 rows");
  }

  const interactive = {
    type: "list",
    body: { text: clipMetaText(body, 1024) },
    action: {
      button: clipMetaText(buttonText, 20, { singleLine: true }),
      sections: [
        {
          title: clipMetaText(sectionTitle, 24, { singleLine: true }),
          rows: rows.map((row) => {
            const built = {
              id: clipMetaText(row.id, 200, { singleLine: true, ellipsis: false }),
              title: clipMetaText(row.title, 24, { singleLine: true }),
            };
            if (row.description) {
              built.description = clipMetaText(row.description, 72, { singleLine: true });
            }
            return built;
          }),
        },
      ],
    },
  };

  if (header) {
    interactive.header = {
      type: "text",
      text: clipMetaText(header, 60, { singleLine: true }),
    };
  }
  if (footer) {
    interactive.footer = {
      text: clipMetaText(footer, 60, { singleLine: true }),
    };
  }

  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to,
    type: "interactive",
    interactive,
    ...(replyToMessageId ? { context: { message_id: replyToMessageId } } : {}),
  };
}

export function buildReadAndTypingPayload(messageId, { includeTyping = true } = {}) {
  return {
    messaging_product: "whatsapp",
    status: "read",
    message_id: messageId,
    ...(includeTyping ? { typing_indicator: { type: "text" } } : {}),
  };
}

/**
 * Non-blocking read receipt + native WhatsApp typing bubble.
 * Gives the user instant visual feedback (<150ms) while the pipeline works.
 */
export async function markReadAndTyping(messageId) {
  const token = process.env.META_WHATSAPP_TOKEN;
  const phoneNumberId = process.env.META_WHATSAPP_PHONE_NUMBER_ID;
  if (!messageId || !token || !phoneNumberId) return null;

  const url = `${GRAPH_URL}/${phoneNumberId}/messages`;
  const config = {
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    timeout: 4000,
    httpsAgent: keepAliveAgent,
  };

  try {
    const res = await axios.post(url, buildReadAndTypingPayload(messageId, { includeTyping: true }), config);
    return res.data;
  } catch (err) {
    // Fallback to plain read receipt if typing_indicator is unsupported on a tier
    if (err.response?.status === 400) {
      try {
        const fallbackRes = await axios.post(url, buildReadAndTypingPayload(messageId, { includeTyping: false }), config);
        return fallbackRes.data;
      } catch {
        return null;
      }
    }
    return null;
  }
}

async function postWhatsappPayload(to, buildFn, previewLabel, options = {}) {
  const token = process.env.META_WHATSAPP_TOKEN;
  const phoneNumberId = process.env.META_WHATSAPP_PHONE_NUMBER_ID;
  if (!token) throw new Error("META_WHATSAPP_TOKEN is not set");
  if (!phoneNumberId) throw new Error("META_WHATSAPP_PHONE_NUMBER_ID is not set");

  const { replyToMessageId } = options;
  const url = `${GRAPH_URL}/${phoneNumberId}/messages`;
  const config = {
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    timeout: META_TIMEOUT_MS,
    httpsAgent: keepAliveAgent,
  };

  const shortPreview = previewLabel
    ? `${previewLabel.substring(0, 100)}${previewLabel.length > 100 ? "..." : ""}`
    : "EMPTY";
  console.log(`[Meta] Sending to=${to} body="${shortPreview}"`);

  try {
    const response = await axios.post(url, buildFn({ replyToMessageId }), config);
    console.log(`[Meta] Send OK to=${to}`);
    return response.data;
  } catch (err) {
    // If Meta rejects the quote context (e.g. deleted/expired message_id), retry once without context
    if (replyToMessageId && err.response?.status === 400) {
      try {
        const retryResponse = await axios.post(url, buildFn({}), config);
        console.log(`[Meta] Send OK (without quote context) to=${to}`);
        return retryResponse.data;
      } catch (retryErr) {
        err = retryErr;
      }
    }

    const metaError = err.response?.data || {};
    const status = err.response?.status || "no-response";
    console.error(`[Meta] Send FAILED status=${status} to=${to}`);
    console.error(`[Meta] Error details:`, JSON.stringify(metaError, null, 2));
    if (err.response?.data?.error) {
      console.error(`[Meta] Error message: ${err.response.data.error.message || "unknown"}`);
      console.error(`[Meta] Error code: ${err.response.data.error.code || "unknown"}`);
      console.error(`[Meta] Error type: ${err.response.data.error.type || "unknown"}`);
    }
    throw err;
  }
}

export async function sendTextMessage(to, body, options = {}) {
  return postWhatsappPayload(
    to,
    (ctx) => buildTextPayload(to, body, ctx),
    body,
    options
  );
}

export async function sendButtonMessage(to, spec, options = {}) {
  return postWhatsappPayload(
    to,
    (ctx) => buildButtonPayload(to, spec, ctx),
    `[Buttons] ${spec?.body || ""}`,
    options
  );
}

export async function sendListMessage(to, spec, options = {}) {
  return postWhatsappPayload(
    to,
    (ctx) => buildListPayload(to, spec, ctx),
    `[List:${spec?.rows?.length || 0}] ${spec?.body || ""}`,
    options
  );
}

export async function sendWhatsappReply(to, reply, options = {}) {
  if (!reply) return null;
  if (typeof reply === "string") {
    return sendTextMessage(to, reply, options);
  }
  // Multi-chunk text list (e.g. a ward with 100+ polling units exceeding 3,800 chars)
  if (Array.isArray(reply.chunks) && reply.chunks.length > 0) {
    let lastRes = null;
    for (let i = 0; i < reply.chunks.length; i++) {
      lastRes = await sendTextMessage(to, reply.chunks[i], i === 0 ? options : {});
    }
    return lastRes;
  }
  // Long content (e.g. full candidate lists) goes first as plain text (4096-char limit),
  // then the short interactive message with buttons/list follows.
  if (reply.preText) {
    await sendTextMessage(to, reply.preText, options);
    const { preText, ...rest } = reply;
    return sendWhatsappReply(to, rest, {});
  }
  if (reply.kind === "buttons") {
    return sendButtonMessage(to, reply, options);
  }
  if (reply.kind === "list") {
    return sendListMessage(to, reply, options);
  }
  return sendTextMessage(to, reply.body || "", options);
}

export async function downloadMedia(mediaId) {
  const token = process.env.META_WHATSAPP_TOKEN;
  if (!token) throw new Error("META_WHATSAPP_TOKEN is not set");
  const media = await axios.get(`${GRAPH_URL}/${mediaId}`, {
    headers: { Authorization: `Bearer ${token}` },
    timeout: META_TIMEOUT_MS,
    httpsAgent: keepAliveAgent,
  });
  const url = media.data?.url;
  if (!url) throw new Error("Meta media response has no download URL");
  const response = await axios.get(url, {
    responseType: "arraybuffer",
    headers: { Authorization: `Bearer ${token}` },
    timeout: META_TIMEOUT_MS,
    maxContentLength: MAX_BYTES,
    httpsAgent: keepAliveAgent,
  });
  const buffer = Buffer.from(response.data);
  const mime = validateImageBuffer(buffer);
  return { dataUrl: bufferToDataUrl(buffer, mime), mime, bytes: buffer.length };
}
