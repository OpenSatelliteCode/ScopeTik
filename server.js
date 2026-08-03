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
  if (start === -1) return null;

  const jsonStart = start + marker.length;
  const jsonEnd = html.indexOf("</script>", jsonStart);
  if (jsonEnd === -1) return null;

  const raw = html.slice(jsonStart, jsonEnd);

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    return null;
  }

  const scope = parsed?.__DEFAULT_SCOPE__?.["webapp.user-detail"];
  if (!scope || !scope.userInfo) return null;

  return scope.userInfo;
}

// ---- Plan B: TikTok ya no muestra la región en el perfil, pero
// sigue viajando escondida dentro de los datos de los videos (el
// campo "region" del autor). La buscamos directo en el HTML crudo. ----
function findHiddenRegion(html) {
  const matches = html.match(/"region":"([A-Z]{2})"/g);
  if (!matches || matches.length === 0) return null;

  const counts = {};
  for (const m of matches) {
    const code = m.match(/"([A-Z]{2})"$/)[1];
    counts[code] = (counts[code] || 0) + 1;
  }
  // el código que más se repite es el más confiable
  return Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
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
    const userInfo = extractUserData(html);

    if (!userInfo || !userInfo.user) {
      return res.status(404).json({ error: "Usuario no encontrado o perfil privado/eliminado." });
    }

    const { user, stats } = userInfo;
    const region = user.region || findHiddenRegion(html);

    return res.json({
      username: user.uniqueId,
      nickname: user.nickname,
      avatar: user.avatarLarger || user.avatarMedium || user.avatarThumb,
      signature: user.signature || "",
      verified: !!user.verified,
      privateAccount: !!user.privateAccount,
      region: region || "Desconocida",
      regionSource: user.region ? "directa" : (region ? "inferida de sus videos" : null),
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
