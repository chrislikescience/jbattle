// JBattle relay server (Render web service).
// - /healthz : wake-up check used by the game page's loading screen
// - /claim   : which seat a typed room code gets (first one in hosts)
// - /relay   : WebSocket relay that pairs two players by room code
// - /        : sends visitors to the game page (static site)
const http = require("http");
const { attachRelay, claimRole } = require("./relay");

const PORT = process.env.PORT || 10000;
const GAME_URL = process.env.GAME_URL || "https://jbattle-game.onrender.com";

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/healthz") {
    res.writeHead(200, { "Content-Type": "text/plain", "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" });
    return res.end("ok");
  }
  if (url.pathname === "/claim") {
    // which seat a player who typed this code gets: "host", "guest" or "full"
    const role = claimRole(url.searchParams.get("room"));
    res.writeHead(role ? 200 : 400, { "Content-Type": "text/plain", "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" });
    return res.end(role || "bad room");
  }
  res.writeHead(302, { Location: GAME_URL + (url.search || "") });
  res.end();
});

attachRelay(server, "/relay");
server.listen(PORT, () => console.log("jbattle relay listening on " + PORT));
