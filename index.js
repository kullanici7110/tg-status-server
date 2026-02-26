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

let DEVICE_FCM_TOKEN = null;

// Dedupe: aynı mesaj edit'i tekrar tekrar gelmesin
let lastKey = null;

app.get("/", (req, res) => res.send("ok"));

app.post("/register", (req, res) => {
  const { token } = req.body || {};
  if (!token) return res.status(400).json({ ok: false, err: "token missing" });
  DEVICE_FCM_TOKEN = token;
  console.log("FCM token registered:", token.slice(0, 24) + "...");
  res.json({ ok: true });
});

function formatDurationFromText(text) {
  const t = String(text || "");

  const h = t.match(/⏱[^0-9]*?(\d+)\s*saat/i);
  const m = t.match(/⏱.*?(\d+)\s*dk/i);
  const s = t.match(/⏱.*?(\d+)\s*sn/i);

  let sec = 0;
  if (h) sec += parseInt(h[1], 10) * 3600;
  if (m) sec += parseInt(m[1], 10) * 60;
  if (s) sec += parseInt(s[1], 10);

  if (sec <= 0) return null;

  if (sec < 60) return `${sec} sn`;
  const hh = Math.floor(sec / 3600);
  const rem = sec % 3600;
  const mm = Math.floor(rem / 60);
  const ss = rem % 60;

  if (hh > 0 && ss > 0) return `${hh} saat ${mm} dk ${ss} sn`;
  if (hh > 0) return `${hh} saat ${mm} dk`;
  if (ss === 0) return `${mm} dk`;
  return `${mm} dk ${ss} sn`;
}

function buildKind(update) {
  if (update?.edited_message) return "edited_message";
  if (update?.message) return "message";
  if (update?.edited_channel_post) return "edited_channel_post";
  if (update?.channel_post) return "channel_post";
  return "unknown";
}

function pickMsg(update) {
  return (
    update?.edited_message ||
    update?.message ||
    update?.edited_channel_post ||
    update?.channel_post ||
    null
  );
}

app.post(`/tg/${TG_SECRET}`, async (req, res) => {
  res.json({ ok: true });

  try {
    const upd = req.body;
    const kind = buildKind(upd);
    const msg = pickMsg(upd);
    if (!msg) return;

    const chatId = msg?.chat?.id;
    const messageId = msg?.message_id;
    const date = msg?.date || 0;
    const editDate = msg?.edit_date || 0;

    const text = msg?.text || msg?.caption || "";

    // LOG: online/offline eventleri net gör
    console.log("WEBHOOK:", {
      kind,
      chat_id: chatId,
      message_id: messageId,
      date,
      edit_date: editDate,
      preview: String(text).slice(0, 80).replace(/\n/g, " | "),
    });

    if (TG_CHAT_ID && chatId !== TG_CHAT_ID) return;
    if (!text) return;

    // Dedupe: aynı update tekrar gelirse spam olmasın
    const key = `${kind}:${messageId}:${editDate || date}`;
    if (key === lastKey) return;
    lastKey = key;

    // === BURADA ANA MANTIK ===
    // message -> ONLINE
    // edited_message -> OFFLINE
    // (Yine de text kontrolü yapıyoruz)
    let status = null;

    if (kind === "message") {
      if (text.includes("🟢") || /ÇEVRİM\s*İÇİ/i.test(text)) status = "online";
    } else if (kind === "edited_message") {
      if (text.includes("🔴") || /ÇEVRİM\s*DIŞI/i.test(text)) status = "offline";
    } else {
      // kanal vs gelirse fallback
      if (text.includes("🔴") || /ÇEVRİM\s*DIŞI/i.test(text)) status = "offline";
      else if (text.includes("🟢") || /ÇEVRİM\s*İÇİ/i.test(text)) status = "online";
    }

    if (!status) return;

    const dur = status === "offline" ? formatDurationFromText(text) : null;

    console.log("EVENT:", status, dur ? `(${dur})` : "");

    if (!DEVICE_FCM_TOKEN) {
      console.log("No DEVICE_FCM_TOKEN yet (skip push).");
      return;
    }

    const title = status === "online" ? "🟢 Online" : "🔴 Offline";
    const body =
      status === "online"
        ? "ÇEVRİM İÇİ"
        : dur
          ? `ÇEVRİM DIŞI • ${dur}`
          : "ÇEVRİM DIŞI";

    await admin.messaging().send({
      token: DEVICE_FCM_TOKEN,
      notification: { title, body },
      data: {
        status,
        duration: dur || "",
        kind,
        chat_id: String(chatId ?? ""),
        message_id: String(messageId ?? ""),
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
