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
    "CivicSense is an independent, non-partisan Nigerian civic fact-checking platform. Verify political claims, find your polling unit, and see who is on your ballot.",
  email: "contact@civicsense.fyi",
  websites: ["https://civicsense.fyi", "https://gotomypu.ng/v1"],
  vertical: "GOVERNMENT_AND_PUBLIC_SERVICES",
};

// First-chat prompts (Ice Breakers) & native `/` composer commands
const conversationalAutomation = {
  prompts: [
    "Check a claim",
    "Find my polling unit",
    "Who's on my ballot?",
  ],
  commands: [
    { command_name: "menu", command_description: "Show CivicSense main menu and options" },
    { command_name: "claim", command_description: "Fact-check a Nigerian civic claim or screenshot" },
    { command_name: "pu", command_description: "Find a polling unit with EiE GoToMyPU" },
    { command_name: "ballot", command_description: "See who is on the ballot for a polling unit" },
  ],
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

  console.log(`\n[Meta] Configuring 3 first-chat Ice Breaker prompts and 4 '/' menu commands...`);
  try {
    const iceRes = await axios.post(
      `${GRAPH_URL}/${phoneNumberId}/conversational_automation`,
      conversationalAutomation,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
      }
    );
    console.log("[Meta] Ice Breakers & Commands configured successfully:", iceRes.data);

    const verifyRes = await axios.get(
      `${GRAPH_URL}/${phoneNumberId}?fields=conversational_automation`,
      {
        headers: { Authorization: `Bearer ${token}` },
      }
    );
    console.log("[Meta] Active conversational_automation on Meta:");
    console.log(JSON.stringify(verifyRes.data, null, 2));
  } catch (err) {
    console.warn(
      "[Meta] Could not set Ice Breakers/Commands via API (configure manually in WhatsApp Manager -> Phone Numbers -> Settings -> Automations):",
      err.response?.data || err.message
    );
  }
}

syncProfile();
