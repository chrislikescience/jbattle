// jbattle: password-protected lobby codes for JoJo MUGEN (Ikemen GO netplay)
const http = require("http");
const crypto = require("crypto");

const PORT = process.env.PORT || 10000;
const PASSWORD = process.env.APP_PASSWORD || "";
const GAME_PORT = process.env.GAME_PORT || "7500";
const TTL_MS = 2 * 60 * 60 * 1000; // lobbies expire after 2 hours
const lobbies = new Map(); // code -> { addr, name, created }

function sweep() {
  const now = Date.now();
  for (const [c, l] of lobbies) if (now - l.created > TTL_MS) lobbies.delete(c);
}
setInterval(sweep, 60 * 1000).unref();

function newCode() {
  const abc = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let c;
  do {
    c = Array.from(crypto.randomBytes(4), (b) => abc[b % abc.length]).join("");
  } while (lobbies.has(c));
  return c;
}

function authed(req) {
  if (!PASSWORD) return false;
  const h = req.headers.authorization || "";
  if (!h.startsWith("Basic ")) return false;
  const pass = Buffer.from(h.slice(6), "base64").toString().split(":").slice(1).join(":");
  const a = Buffer.from(pass), b = Buffer.from(PASSWORD);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function clientIp(req) {
  const xf = (req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return xf || req.socket.remoteAddress || "";
}

function send(res, code, type, body) {
  res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store" });
  res.end(body);
}
const json = (res, code, obj) => send(res, code, "application/json", JSON.stringify(obj));

function readBody(req) {
  return new Promise((resolve) => {
    let d = "";
    req.on("data", (c) => { d += c; if (d.length > 4096) req.destroy(); });
    req.on("end", () => { try { resolve(JSON.parse(d || "{}")); } catch { resolve({}); } });
  });
}

const clean = (s, n) => String(s || "").replace(/[^\w.:\-\[\] ]/g, "").slice(0, n);

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/healthz") return send(res, 200, "text/plain", "ok");

  if (!authed(req)) {
    res.writeHead(401, { "WWW-Authenticate": 'Basic realm="jbattle", charset="UTF-8"' });
    return res.end("Password required (any username).");
  }

  if (url.pathname === "/" && req.method === "GET") return send(res, 200, "text/html; charset=utf-8", PAGE);

  if (url.pathname === "/api/whoami") return json(res, 200, { ip: clientIp(req), port: GAME_PORT });

  if (url.pathname === "/api/lobby" && req.method === "POST") {
    sweep();
    if (lobbies.size > 500) return json(res, 429, { error: "Too many open lobbies, try later." });
    const b = await readBody(req);
    const ip = clean(b.ip, 64) || clientIp(req);
    const port = clean(b.port, 6) || GAME_PORT;
    const code = newCode();
    lobbies.set(code, { addr: ip + ":" + port, ip, port, name: clean(b.name, 24), created: Date.now() });
    return json(res, 200, { code, ip, port });
  }

  const m = url.pathname.match(/^\/api\/lobby\/([A-Za-z0-9]{4})$/);
  if (m) {
    const code = m[1].toUpperCase();
    const l = lobbies.get(code);
    if (req.method === "DELETE") { lobbies.delete(code); return json(res, 200, { ok: true }); }
    if (!l) return json(res, 404, { error: "No lobby with that code. It may have expired or the site restarted." });
    return json(res, 200, l);
  }

  send(res, 404, "text/plain", "Not found");
});
server.listen(PORT, () => console.log("jbattle listening on " + PORT));

const PAGE = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>JBattle</title>
<style>
body{margin:0;font-family:system-ui,sans-serif;background:#1b1030;color:#f3eefc}
main{max-width:640px;margin:0 auto;padding:24px}
h1{font-size:40px;margin:8px 0;color:#ffd23f;letter-spacing:2px}
.card{background:#2a1a49;border-radius:12px;padding:18px;margin:16px 0}
h2{margin:0 0 10px;font-size:20px}
input{font-size:18px;padding:8px;border-radius:8px;border:1px solid #6b4fa3;background:#140b26;color:#fff;width:100%;box-sizing:border-box;margin:4px 0 10px}
button{font-size:18px;padding:10px 16px;border:0;border-radius:8px;background:#ffd23f;color:#1b1030;font-weight:700;cursor:pointer}
.code{font-size:48px;font-weight:800;letter-spacing:8px;color:#ffd23f}
.addr{font-family:monospace;font-size:20px;background:#140b26;padding:6px 10px;border-radius:6px}
small,li{color:#cbbfe6;line-height:1.5}
label{font-size:14px;color:#cbbfe6}
</style></head><body><main>
<h1>JBATTLE</h1><p>JoJo's Bizarre Adventure M.U.G.E.N, online versus through Ikemen GO.</p>

<div class="card"><h2>Host a match</h2>
<label>Your address (auto-filled with your public IP; if you use Radmin VPN / ZeroTier / Tailscale, put that IP instead)</label>
<input id="ip"><label>Port</label><input id="port">
<button onclick="host()">Create lobby</button>
<div id="hostout"></div></div>

<div class="card"><h2>Join a match</h2>
<label>Lobby code</label><input id="code" maxlength="4" style="text-transform:uppercase">
<button onclick="join()">Join</button><div id="joinout"></div></div>

<div class="card"><h2>How it works</h2><ol>
<li>Everyone needs the same JoJo Ikemen GO setup (see the kit's README).</li>
<li><b>Host:</b> press Create lobby, send the 4-letter code to your friend, then in Ikemen GO pick <b>NETWORK &rarr; HOST GAME</b> and wait.</li>
<li><b>Friend:</b> enter the code here, then in Ikemen GO pick <b>NETWORK &rarr; JOIN GAME &rarr; NEW ADDRESS</b>, type the IP shown, connect, then choose <b>VERSUS 2P</b>.</li>
<li>The host must either forward port 7500 (TCP and UDP) on their router, or both players join the same free virtual network (Radmin VPN, ZeroTier or Tailscale) and the host puts that app's IP in the box above. This is the #1 reason a connection fails.</li>
</ol><small>Lobbies expire after 2 hours. The free server sleeps when unused and forgets open lobbies when it wakes up; if a code stops working, just make a new one.</small></div>
</main><script>
const $=id=>document.getElementById(id);
fetch('/api/whoami').then(r=>r.json()).then(d=>{$('ip').value=d.ip;$('port').value=d.port});
async function host(){
 const r=await fetch('/api/lobby',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ip:$('ip').value,port:$('port').value})});
 const d=await r.json(); if(!r.ok){$('hostout').textContent=d.error;return}
 $('hostout').innerHTML='<p>Your code:</p><div class="code">'+d.code+'</div><p>Send it to your friend, then in Ikemen GO pick NETWORK &rarr; HOST GAME. Your address: <span class="addr">'+d.ip+':'+d.port+'</span></p>';
}
async function join(){
 const c=$('code').value.trim().toUpperCase(); if(c.length!==4){$('joinout').textContent='Codes are 4 characters.';return}
 const r=await fetch('/api/lobby/'+c); const d=await r.json();
 if(!r.ok){$('joinout').textContent=d.error;return}
 $('joinout').innerHTML='<p>Host address:</p><p class="addr">'+d.ip+'</p><p>Port: <span class="addr">'+d.port+'</span></p><p>In Ikemen GO: NETWORK &rarr; JOIN GAME &rarr; NEW ADDRESS, type the IP above, then connect and pick VERSUS 2P.</p>';
}
</script></body></html>`;
