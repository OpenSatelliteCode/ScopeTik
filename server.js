const express = require("express");
const rateLimit = require("express-rate-limit");
const fetch = require("node-fetch");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;

app.set("trust proxy", 1);
app.use(express.static(__dirname));

// ---- Rate limit: evita que bots/scripts te truenen la cuenta gratis ----
const limiter = rateLimit({
  windowMs: 60 * 1000, // 1 minuto
  max: 12,             // 12 búsquedas por minuto por IP
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Muchas búsquedas seguidas. Espera un momento." },
});
app.use("/api/", limiter);

// ---- Helper: saca el JSON escondido en el HTML del perfil ----
function extractUserData(html) {
  const marker = '<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">';
  const start = html.indexOf(marker);
  if (start === -1) return { userInfo: null, raw: null };

  const jsonStart = start + marker.length;
  const jsonEnd = html.indexOf("</script>", jsonStart);
  if (jsonEnd === -1) return { userInfo: null, raw: null };

  const raw = html.slice(jsonStart, jsonEnd);

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    return { userInfo: null, raw: null };
  }

  const scope = parsed?.__DEFAULT_SCOPE__?.["webapp.user-detail"];
  if (!scope || !scope.userInfo) return { userInfo: null, raw };

  return { userInfo: scope.userInfo, raw };
}

// ---- Plan B real: la región no viene en el perfil, pero SÍ viene en
// los datos de cada video individual (el "author.region" del video).
// Sacamos el ID de su video más reciente del propio HTML del perfil,
// y le pegamos a esa página de video para sacar la región de ahí. ----
function findFirstVideoId(html, username) {
  const re = new RegExp(`/@${username}/video/(\\d+)`, "i");
  const match = html.match(re);
  return match ? match[1] : null;
}

async function fetchRegionFromVideo(username, videoId) {
  const url = `https://www.tiktok.com/@${encodeURIComponent(username)}/video/${videoId}`;
  const response = await fetch(url, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
      "Accept-Language": "en-US,en;q=0.9",
    },
  });
  if (!response.ok) return null;

  const html = await response.text();
  const marker = '<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">';
  const start = html.indexOf(marker);
  if (start === -1) return null;

  const jsonStart = start + marker.length;
  const jsonEnd = html.indexOf("</script>", jsonStart);
  if (jsonEnd === -1) return null;

  let parsed;
  try {
    parsed = JSON.parse(html.slice(jsonStart, jsonEnd));
  } catch (e) {
    return null;
  }

  const itemStruct = parsed?.__DEFAULT_SCOPE__?.["webapp.video-detail"]?.itemInfo?.itemStruct;
  return itemStruct?.author?.region || null;
}

app.get("/api/profile", async (req, res) => {
  const username = (req.query.username || "").trim().replace(/^@/, "");

  if (!username || !/^[a-zA-Z0-9._]{1,24}$/.test(username)) {
    return res.status(400).json({ error: "Username inválido." });
  }

  try {
    const response = await fetch(`https://www.tiktok.com/@${encodeURIComponent(username)}`, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        "Accept-Language": "en-US,en;q=0.9",
      },
    });

    if (!response.ok) {
      return res.status(502).json({ error: "TikTok no respondió bien. Intenta más tarde." });
    }

    const html = await response.text();
    const { userInfo, raw } = extractUserData(html);

    if (!userInfo || !userInfo.user) {
      return res.status(404).json({ error: "Usuario no encontrado o perfil privado/eliminado." });
    }

    const { user, stats } = userInfo;

    let region = user.region || null;
    let regionSource = region ? "directa" : null;

    if (!region) {
      const videoId = findFirstVideoId(html, username);
      if (videoId) {
        region = await fetchRegionFromVideo(username, videoId);
        if (region) regionSource = "inferida de sus videos";
      }
    }

    return res.json({
      username: user.uniqueId,
      nickname: user.nickname,
      avatar: user.avatarLarger || user.avatarMedium || user.avatarThumb,
      signature: user.signature || "",
      verified: !!user.verified,
      privateAccount: !!user.privateAccount,
      region: region || "Desconocida",
      regionSource: regionSource,
      language: user.language || "-",
      createTime: user.createTime || null,
      secUid: user.secUid || null,
      stats: {
        followers: stats?.followerCount ?? 0,
        following: stats?.followingCount ?? 0,
        hearts: stats?.heartCount ?? 0,
        videos: stats?.videoCount ?? 0,
        friends: stats?.friendCount ?? 0,
      },
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: "Error interno buscando el perfil." });
  }
});

app.get("/health", (req, res) => res.json({ ok: true }));

app.listen(PORT, () => {
  console.log(`ScopeTik corriendo en el puerto ${PORT}`);
});
