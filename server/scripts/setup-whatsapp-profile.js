import dotenv from "dotenv";
dotenv.config();
import axios from "axios";

const GRAPH_URL = "https://graph.facebook.com/v21.0";
const token = process.env.META_WHATSAPP_TOKEN;
const phoneNumberId = process.env.META_WHATSAPP_PHONE_NUMBER_ID;

if (!token || !phoneNumberId) {
  console.error("Missing META_WHATSAPP_TOKEN or META_WHATSAPP_PHONE_NUMBER_ID in .env");
  process.exit(1);
}

const profileData = {
  messaging_product: "whatsapp",
  about: "CivicSense: AI-powered civic & election fact-checking for Nigeria.",
  description:
    "CivicSense is an independent, non-partisan Nigerian civic fact-checking platform. Verify political claims, general election dates, and public records.",
  email: "contact@civicsense.fyi",
  websites: ["https://civicsense.fyi"],
  vertical: "GOVERNMENT_AND_PUBLIC_SERVICES",
};

async function syncProfile() {
  console.log(`[Meta] Syncing WhatsApp Business Profile for Phone Number ID: ${phoneNumberId}...`);
  try {
    const postRes = await axios.post(
      `${GRAPH_URL}/${phoneNumberId}/whatsapp_business_profile`,
      profileData,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
      }
    );
    console.log("[Meta] Profile updated successfully:", postRes.data);

    // Retrieve and print current live profile
    const getRes = await axios.get(
      `${GRAPH_URL}/${phoneNumberId}/whatsapp_business_profile?fields=about,address,description,email,profile_picture_url,websites,vertical`,
      {
        headers: { Authorization: `Bearer ${token}` },
      }
    );
    console.log("\n[Meta] Current Live WhatsApp Business Profile:");
    console.log(JSON.stringify(getRes.data, null, 2));
  } catch (err) {
    console.error("[Meta] Failed to sync WhatsApp profile:", err.response?.data || err.message);
    process.exit(1);
  }
}

syncProfile();
