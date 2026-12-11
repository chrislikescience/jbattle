// parts.js -- serve content.zip from several smaller part files, with caching.
// Hosts that cap file size (GitHub: 100 MB) get content.zip split into
// content.zip.000, .001, ... plus content.parts.json {total, partSize, parts, etag}.
// This wraps fetch() so a Range request for content.zip is answered by Range
// requests on the right part files, joined into one 206 response.
// Every range the game downloads is also kept in the browser's Cache Storage
// (keyed by build + byte range), so later visits load from disk instantly.
// Slow or stuck requests time out and are retried.
(function () {
	const realFetch = window.fetch.bind(window);
	let manifest = null;
	let cachePromise = null;

	function getManifest() {
		if (!manifest) {
			manifest = (async () => {
				for (let i = 0; i < 4; i++) {
					try {
						const r = await timedFetch("content.parts.json?b=" + Date.now(), {}, 15000);
						if (r.ok) return await r.json();
					} catch (e) { /* retry */ }
				}
				return null;
			})();
		}
		return manifest;
	}

	function getCache(etag) {
		if (!cachePromise) {
			cachePromise = (async () => {
				if (!window.caches) return null;
				try {
					const name = "jbattle-content-" + etag;
					// drop caches from older builds
					for (const k of await caches.keys()) if (k.startsWith("jbattle-content-") && k !== name) caches.delete(k);
					return await caches.open(name);
				} catch (e) { return null; }
			})();
		}
		return cachePromise;
	}

	function timedFetch(url, init, ms) {
		const ctl = new AbortController();
		const t = setTimeout(() => ctl.abort(), ms);
		return realFetch(url, Object.assign({}, init, { signal: ctl.signal })).finally(() => clearTimeout(t));
	}

	function parseRange(h, total) {
		const m = /bytes=(\d*)-(\d*)/.exec(h || "");
		if (!m) return [0, total - 1];
		if (m[1] === "") { const n = Number(m[2]); return [Math.max(0, total - n), total - 1]; }
		const s = Number(m[1]);
		const e = m[2] === "" ? total - 1 : Math.min(Number(m[2]), total - 1);
		return [s, e];
	}

	async function fetchPartRange(url, s, e) {
		const size = e - s + 1;
		for (let attempt = 0; ; attempt++) {
			try {
				// generous timeout that grows with the request size and the attempt
				const ms = 20000 + size / 50 + attempt * 15000;
				const r = await timedFetch(url, { headers: { Range: "bytes=" + s + "-" + e } }, ms);
				if (!r.ok) throw new Error(url + ": HTTP " + r.status);
				const buf = new Uint8Array(await r.arrayBuffer());
				if (r.status === 206) { if (buf.length !== size) throw new Error("short read"); return buf; }
				return buf.subarray(s, e + 1); // host ignored Range
			} catch (err) {
				if (attempt >= 5) throw err;
				await new Promise((res) => setTimeout(res, 400 * (attempt + 1)));
			}
		}
	}

	async function getRange(man, s, e) {
		const cache = await getCache(man.etag);
		const key = "/__jbrange/" + s + "-" + e;
		if (cache) {
			try {
				const hit = await cache.match(key);
				if (hit) return new Uint8Array(await hit.arrayBuffer());
			} catch (err) { /* fall through to network */ }
		}
		const ps = man.partSize;
		const out = new Uint8Array(e - s + 1);
		const jobs = [];
		for (let p = Math.floor(s / ps); p <= Math.floor(e / ps); p++) {
			const ps0 = p * ps;
			const a = Math.max(s, ps0) - ps0;
			const b = Math.min(e, ps0 + ps - 1) - ps0;
			const dst = ps0 + a - s;
			jobs.push(fetchPartRange(man.parts[p], a, b).then((buf) => out.set(buf, dst)));
		}
		await Promise.all(jobs);
		if (cache) cache.put(key, new Response(out.slice())).catch(() => {});
		return out;
	}

	window.fetch = async function (input, init) {
		const url = typeof input === "string" ? input : input.url;
		if (!/(^|\/)content\.zip(\?.*)?$/.test(url)) return realFetch(input, init);
		const man = await getManifest();
		if (!man) return realFetch(input, init);
		const hdrs = new Headers((init && init.headers) || {});
		const [s, e] = parseRange(hdrs.get("Range"), man.total);
		const out = await getRange(man, s, e);
		return new Response(out, {
			status: 206,
			headers: {
				"Content-Range": "bytes " + s + "-" + e + "/" + man.total,
				"Content-Length": String(out.length),
			},
		});
	};
})();
