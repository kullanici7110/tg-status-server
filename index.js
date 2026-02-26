import express from "express";
import admin from "firebase-admin";

const app = express();
app.use(express.json({ limit: "1mb" }));

// ===== ENV =====
const TG_SECRET = process.env.TG_SECRET || "x";
const TG_CHAT_ID = process.env.TG_CHAT_ID ? Number(process.env.TG_CHAT_ID) : null;

const FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID;
const FIREBASE_SA_JSON = process.env.FIREBASE_SA_JSON;
// ==============

// Firebase init
try {
  if (!FIREBASE_SA_JSON) throw new Error("FIREBASE_SA_JSON missing");
  if (!FIREBASE_PROJECT_ID) throw new Error("FIREBASE_PROJECT_ID missing");

  const serviceAccount = JSON.parse(FIREBASE_SA_JSON);
  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount),
    projectId: FIREBASE_PROJECT_ID,
  });

  console.log("Firebase admin initialized.");
} catch (e) {
  console.log("Firebase init error:", String(e));
}

// Basit token store (şimdilik tek cihaz)
let DEVICE_FCM_TOKEN = null;

// spam/dedupe
let lastStatus = null;      // "online" | "offline"
let lastNotifKey = null;    // `${status}:${message_id}:${edit_date_or_date}`

app.get("/", (req, res) => res.send("ok"));

// Android uygulama buraya FCM token yollayacak
app.post("/register", (req, res) => {
  const { token } = req.body || {};
  if (!token) return res.status(400).json({ ok: false, err: "token missing" });

  DEVICE_FCM_TOKEN = token;
  console.log("FCM token registered:", token.slice(0, 24) + "...");
  res.json({ ok: true });
});

// ---- Helpers ----
function pickMessageAndKind(update) {
  if (update?.edited_message) return { msg: update.edited_message, kind: "edited_message" };
  if (update?.message) return { msg: update.message, kind: "message" };
  if (update?.edited_channel_post) return { msg: update.edited_channel_post, kind: "edited_channel_post" };
  if (update?.channel_post) return { msg: update.channel_post, kind: "channel_post" };
  return { msg: null, kind: "unknown" };
}

function detectStatus(text) {
  // Offline mesajı çoğu zaman online satırlarını da içerir -> OFFLINE ÖNCELİK
  const t = String(text || "");
  if (/🔴\s*ÇEVRİM\s*DIŞI/i.test(t) || t.includes("🔴")) return "offline";
  if (/🟢\s*ÇEVRİM\s*İÇİ/i.test(t) || t.includes("🟢")) return "online";
  return null;
}

function parseDurationToSeconds(text) {
  // Örn:
  // ⏱ 46 sn
  // ⏱ 4 dk
  // ⏱ 1 dk 30 sn
  // ⏱ 1 saat 5 dk 10 sn
  const t = String(text || "");

  const h = t.match(/⏱[^0-9]*?(\d+)\s*saat/i);
  const m = t.match(/⏱.*?(\d+)\s*dk/i);
  const s = t.match(/⏱.*?(\d+)\s*sn/i);

  let sec = 0;
  if (h) sec += parseInt(h[1], 10) * 3600;
  if (m) sec += parseInt(m[1], 10) * 60;
  if (s) sec += parseInt(s[1], 10);

  return sec > 0 ? sec : null;
}

function formatDuration(sec) {
  if (sec == null) return null;
  if (sec < 60) return `${sec} sn`;

  const h = Math.floor(sec / 3600);
  const remH = sec % 3600;
  const m = Math.floor(remH / 60);
  const s = remH % 60;

  if (h > 0 && s > 0) return `${h} saat ${m} dk ${s} sn`;
  if (h > 0) return `${h} saat ${m} dk`;
  if (s === 0) return `${m} dk`;
  return `${m} dk ${s} sn`;
}

// Telegram webhook
app.post(`/tg/${TG_SECRET}`, async (req, res) => {
  // Telegram hızlı 200 ister
  res.json({ ok: true });

  try {
    const upd = req.body;
    const { msg, kind } = pickMessageAndKind(upd);

    if (!msg) {
      console.log("WEBHOOK HIT but no msg. keys=", Object.keys(upd || {}));
      return;
    }

    const chatId = msg?.chat?.id;
    const text = msg?.text || msg?.caption || "";
    const messageId = msg?.message_id;
    const date = msg?.date || 0;
    const editDate = msg?.edit_date || 0;

    // LOG: edit geliyor mu net gör
    console.log("WEBHOOK HIT:", {
      kind,
      update_id: upd?.update_id,
      chat_id: chatId,
      message_id: messageId,
      date,
      edit_date: editDate,
      text_preview: String(text).slice(0, 60).replace(/\n/g, " | "),
    });

    // sadece hedef chat
    if (TG_CHAT_ID && chatId !== TG_CHAT_ID) return;

    if (!text) return;

    const status = detectStatus(text);
    if (!status) return;

    // dedupe: aynı mesaj aynı edit_date tekrar gelmesin
    const key = `${status}:${messageId}:${editDate || date || 0}`;
    if (key === lastNotifKey) return;

    // status aynıysa spam olmasın
    if (status === lastStatus) {
      lastNotifKey = key;
      return;
    }

    lastStatus = status;
    lastNotifKey = key;

    const durSec = status === "offline" ? parseDurationToSeconds(text) : null;
    const durText = formatDuration(durSec);

    console.log("STATUS:", status, "duration:", durText || "-");

    if (!DEVICE_FCM_TOKEN) {
      console.log("No DEVICE_FCM_TOKEN yet (skip push).");
      return;
    }

    const title = status === "online" ? "🟢 Online" : "🔴 Offline";
    let body = status === "online" ? "ÇEVRİM İÇİ" : "ÇEVRİM DIŞI";
    if (status === "offline" && durText) body += ` • ${durText}`;

    await admin.messaging().send({
      token: DEVICE_FCM_TOKEN,
      notification: { title, body },
      data: {
        status,
        duration: durText || "",
        kind,
        chat_id: String(chatId ?? ""),
      },
      android: { priority: "high" },
    });

    console.log("FCM sent:", status);
  } catch (e) {
    console.log("Webhook handler error:", String(e));
  }
});

const port = process.env.PORT || 10000;
app.listen(port, () => console.log("Server running on", port));
