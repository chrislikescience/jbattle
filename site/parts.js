// parts.js -- serve content.zip from several smaller part files.
// Hosts that cap file size (GitHub: 100 MB) get content.zip split into
// content.zip.000, .001, ... plus content.parts.json {total, partSize, parts}.
// This wraps fetch() so a Range request for content.zip is answered by Range
// requests on the right part files, joined into one 206 response. fs-shim.js
// and loader.js keep working unchanged.
(function () {
	const realFetch = window.fetch.bind(window);
	let manifest = null;

	function getManifest() {
		if (!manifest) {
			manifest = realFetch("content.parts.json", { cache: "no-cache" })
				.then((r) => (r.ok ? r.json() : null))
				.catch(() => null);
		}
		return manifest;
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
		for (let attempt = 0; ; attempt++) {
			try {
				const r = await realFetch(url, { headers: { Range: "bytes=" + s + "-" + e } });
				if (!r.ok) throw new Error(url + ": HTTP " + r.status);
				const buf = new Uint8Array(await r.arrayBuffer());
				if (r.status === 206) return buf;
				return buf.subarray(s, e + 1); // host ignored Range
			} catch (err) {
				if (attempt >= 2) throw err;
				await new Promise((res) => setTimeout(res, 500 * (attempt + 1)));
			}
		}
	}

	window.fetch = async function (input, init) {
		const url = typeof input === "string" ? input : input.url;
		if (!/(^|\/)content\.zip(\?.*)?$/.test(url)) return realFetch(input, init);
		const man = await getManifest();
		if (!man) return realFetch(input, init);
		const total = man.total, ps = man.partSize;
		const hdrs = new Headers((init && init.headers) || {});
		const [s, e] = parseRange(hdrs.get("Range"), total);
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
		return new Response(out, {
			status: 206,
			headers: {
				"Content-Range": "bytes " + s + "-" + e + "/" + total,
				"Content-Length": String(out.length),
				"ETag": man.etag || "",
			},
		});
	};
})();
