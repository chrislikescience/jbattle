# JBattle

JoJo's Bizarre Adventure M.U.G.E.N in the browser, with online rooms.

- `site/` - the game page (Render **Static Site**, publish directory `site`). Engine: Ikemen GO compiled to WebAssembly; game content is `content.zip`, split into `content.zip.000`... parts (GitHub's 100 MB file limit) and stitched back together in the browser by `parts.js`.
- `server.js` + `relay.js` - Render **Web Service**: `/healthz` for the wake-up screen and the `/relay` WebSocket that pairs two players by room code.
