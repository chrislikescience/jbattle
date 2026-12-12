// JBattle relay: pairs a host and a guest by room code and forwards the
// engine's netplay byte stream between their browsers over WebSockets.
// Text frames to clients: "PEER" (both players present), "LEFT" (other left),
// "FULL" (that seat is taken). Binary frames are passed through unchanged.
const { WebSocketServer } = require("ws");

const ROOM_RE = /^[A-Z0-9]{4,8}$/;
const rooms = new Map(); // code -> { host, guest }
// Seat claims for typed codes: the first person to enter a code becomes the
// host (the room is created), the next one joins it. A claim holds the host
// seat until that player's game connects (it can take a while to start).
const claims = new Map(); // code -> expiry time (ms)
const CLAIM_MS = 120000;

function claimRole(code) {
  code = (code || "").toUpperCase();
  if (!ROOM_RE.test(code)) return null;
  const r = rooms.get(code);
  const now = Date.now();
  for (const [k, t] of claims) if (t < now) claims.delete(k);
  if (r && r.host && r.guest) return "full";
  if ((r && r.host) || claims.has(code)) return "guest";
  claims.set(code, now + CLAIM_MS);
  return "host";
}

function attachRelay(server, path = "/relay") {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1 << 20 });

  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url, "http://x");
    if (url.pathname !== path) return socket.destroy();
    const room = (url.searchParams.get("room") || "").toUpperCase();
    const role = url.searchParams.get("role");
    if (!ROOM_RE.test(room) || (role !== "host" && role !== "guest")) return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => join(ws, room, role));
  });

  // keep connections alive through proxies
  setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) { ws.terminate(); continue; }
      ws.isAlive = false;
      try { ws.ping(); } catch {}
    }
  }, 25000).unref();
  return wss;
}

function join(ws, code, role) {
  ws.isAlive = true;
  ws.on("pong", () => (ws.isAlive = true));
  let r = rooms.get(code);
  if (!r) { r = { host: null, guest: null }; rooms.set(code, r); }
  if (r[role]) { ws.send("FULL"); ws.close(); return; }
  r[role] = ws;
  if (role === "host") claims.delete(code);
  const other = role === "host" ? "guest" : "host";
  if (r[other]) { r.host.send("PEER"); r.guest.send("PEER"); }

  ws.on("message", (data, isBinary) => {
    const peer = r[other];
    if (isBinary && peer && peer.readyState === 1) peer.send(data, { binary: true });
  });
  ws.on("close", () => {
    if (r[role] === ws) r[role] = null;
    const peer = r[other];
    if (peer && peer.readyState === 1) { try { peer.send("LEFT"); } catch {} peer.close(); }
    if (!r.host && !r.guest) rooms.delete(code);
  });
}

function roomStatus(code) {
  const r = rooms.get((code || "").toUpperCase());
  return { exists: !!r, host: !!(r && r.host), guest: !!(r && r.guest) };
}

module.exports = { attachRelay, roomStatus, claimRole };
