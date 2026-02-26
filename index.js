import express from "express";
import admin from "firebase-admin";

const app = express();
app.use(express.json({ limit: "1mb" }));

// ===== ENV =====
const TG_SECRET = process.env.TG_SECRET || "x";
const FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID;
const FIREBASE_SA_JSON = process.env.FIREBASE_SA_JSON; // JSON'un TAM METNİ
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

// Son bildirim dedupe
let lastStatus = null;          // "online" | "offline"
let lastNotifKey = null;        // `${status}:${message_id}:${edit_date_or_date}`

// Health
app.get("/", (req, res) => res.send("ok"));

// Android token kaydı (sonra uygulamadan çağıracağız)
app.post("/register", (req, res) => {
  const { token } = req.body || {};
  if (!token) return res.status(400).json({ ok: false, err: "token missing" });
  DEVICE_FCM_TOKEN = token;
  console.log("FCM token registered:", token.slice(0, 20) + "...");
  res.json({ ok: true });
});

// ---- Helpers ----
function pickMessage(update) {
  return (
    update?.message ||
    update?.edited_message ||          // <<<< EN ÖNEMLİSİ
    update?.channel_post ||
    update?.edited_channel_post ||
    null
  );
}

function detectStatus(text) {
  // Offline mesajının içinde 🟢 satırı da olabiliyor -> OFFLINE ÖNCELİK
  const t = String(text || "");

  if (/🔴\s*ÇEVRİM\s*DIŞI/i.test(t) || t.includes("🔴")) return "offline";
  if (/🟢\s*ÇEVRİM\s*İÇİ/i.test(t) || t.includes("🟢")) return "online";
  return null;
}

function parseDurationToSeconds(text) {
  // Örn: "⏱ 46 sn" / "⏱ 4 dk" / "⏱ 1 saat" / "⏱ 1 dk 30 sn"
  const t = String(text || "");

  // dk + sn beraber yakala
  const minMatch = t.match(/⏱\s*(\d+)\s*dk/i);
  const secMatch = t.match(/⏱.*?(\d+)\s*sn/i);
  const hourMatch = t.match(/⏱\s*(\d+)\s*saat/i);

  let sec = 0;
  if (hourMatch) sec += parseInt(hourMatch[1], 10) * 3600;
  if (minMatch) sec += parseInt(minMatch[1], 10) * 60;
  if (secMatch) sec += parseInt(secMatch[1], 10);

  return sec > 0 ? sec : null;
}

function formatDuration(sec) {
  if (sec == null) return null;
  if (sec < 60) return `${sec} sn`;
  const m = Math.floor(sec / 60);
  const r = sec % 60;
  if (r === 0) return `${m} dk`;
  return `${m} dk ${r} sn`;
}

// Telegram webhook
app.post(`/tg/${TG_SECRET}`, async (req, res) => {
  try {
    // Telegram hemen 200 bekler, geciktirmeyelim:
    res.json({ ok: true });

    const upd = req.body;

    const msg = pickMessage(upd);
    if (!msg) return;

    const text = msg.text || msg.caption || "";
    if (!text) return;

    // Log: webhook vuruyor mu
    console.log("WEBHOOK HIT:", {
      update_id: upd.update_id,
      has_message: !!upd.message,
      has_edited_message: !!upd.edited_message,
      message_id: msg.message_id,
      date: msg.date,
      edit_date: msg.edit_date,
    });

    const status = detectStatus(text);
    if (!status) return;

    const dedupeKey = `${status}:${msg.message_id}:${msg.edit_date || msg.date || 0}`;
    if (dedupeKey === lastNotifKey) return;

    // status değişmediyse bile (online->online edit vs) istemiyorsan burada kesebilirsin
    // Ama senin senaryoda online -> offline edit var. O yüzden status aynıysa keselim:
    if (status === lastStatus) {
      // yine de aynı status editleri spam olmasın
      lastNotifKey = dedupeKey;
      return;
    }

    lastStatus = status;
    lastNotifKey = dedupeKey;

    const durSec = status === "offline" ? parseDurationToSeconds(text) : null;
    const durText = formatDuration(durSec);

    console.log("STATUS:", status, "duration:", durText || "-");
    console.log("TEXT:", String(text).replace(/\n/g, " | "));

    // Token yoksa push atamayız (app bağlanınca gelecek)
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
      },
      android: { priority: "high" },
    });

    console.log("FCM sent:", status);
  } catch (e) {
    console.log("Webhook handler error:", String(e));
    // res zaten döndü; sadece log
  }
});

const port = process.env.PORT || 10000;
app.listen(port, () => console.log("Server running on", port));
