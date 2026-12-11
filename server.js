// JBattle relay server (Render web service).
// - /healthz : wake-up check used by the game page's loading screen
// - /relay   : WebSocket relay that pairs two players by room code
// - /        : sends visitors to the game page (static site)
const http = require("http");
const { attachRelay } = require("./relay");

const PORT = process.env.PORT || 10000;
const GAME_URL = process.env.GAME_URL || "https://jbattle-game.onrender.com";

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/healthz") {
    res.writeHead(200, { "Content-Type": "text/plain", "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" });
    return res.end("ok");
  }
  res.writeHead(302, { Location: GAME_URL + (url.search || "") });
  res.end();
});

attachRelay(server, "/relay");
server.listen(PORT, () => console.log("jbattle relay listening on " + PORT));
