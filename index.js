import express from "express";
import admin from "firebase-admin";

const app = express();
app.use(express.json({ limit: "1mb" }));

// ===== ENV =====
const BOT_TOKEN = process.env.BOT_TOKEN;
const TG_SECRET = process.env.TG_SECRET;
const FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID;
const FIREBASE_SA_JSON = process.env.FIREBASE_SA_JSON;
// =================

// Firebase init
const serviceAccount = JSON.parse(FIREBASE_SA_JSON);

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
  projectId: FIREBASE_PROJECT_ID
});

let DEVICE_TOKEN = null;
let lastStatus = null;

// Health
app.get("/", (req, res) => res.send("ok"));

// Android token kaydı
app.post("/register", (req, res) => {
  const { token } = req.body;
  if (!token) return res.status(400).json({ ok: false });

  DEVICE_TOKEN = token;
  console.log("Token registered.");
  res.json({ ok: true });
});

// Telegram webhook
app.post(`/tg/${TG_SECRET}`, async (req, res) => {
  try {
    const upd = req.body;

    const msg =
      upd?.message ||
      upd?.edited_message ||
      upd?.channel_post ||
      upd?.edited_channel_post;

    const text = msg?.text || "";
    if (!text) return res.json({ ok: true });

    let status = null;
    if (text.includes("🟢")) status = "online";
    if (text.includes("🔴")) status = "offline";

    if (!status) return res.json({ ok: true });

    if (status === lastStatus) return res.json({ ok: true });
    lastStatus = status;

    if (!DEVICE_TOKEN) return res.json({ ok: true });

    await admin.messaging().send({
      token: DEVICE_TOKEN,
      notification: {
        title: status === "online" ? "🟢 Online" : "🔴 Offline",
        body: status === "online" ? "ÇEVRİM İÇİ" : "ÇEVRİM DIŞI"
      },
      android: { priority: "high" }
    });

    console.log("Push sent:", status);

    res.json({ ok: true });
  } catch (e) {
    console.log("Error:", e);
    res.status(500).json({ ok: false });
  }
});

const port = process.env.PORT || 3000;
app.listen(port, () => console.log("Server running on", port));
