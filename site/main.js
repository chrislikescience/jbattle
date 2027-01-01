// JBattle background clock: while the tab is hidden, browsers stop
// requestAnimationFrame and throttle setTimeout to once a second or less.
// A worker's timers keep running, so it ticks the engine at ~60 fps instead.
(function () {
	let worker = null;
	const waiting = [];
	function getWorker() {
		if (worker) return worker;
		const src = "onmessage=()=>setTimeout(()=>postMessage(0),16);";
		worker = new Worker(URL.createObjectURL(new Blob([src], { type: "text/javascript" })));
		worker.onmessage = () => { const cb = waiting.shift(); if (cb) cb(); };
		return worker;
	}
	// Browsers also stop animation frames for windows that are covered or
	// off-screen without reporting the page as hidden, so watch for that too.
	let lastRaf = performance.now();
	// __jbRefresh: the screen's refresh interval in ms (0 until known), which the
	// engine uses to draw in step with the screen instead of its own timer.
	window.__jbRefresh = 0;
	const gaps = []; let prevTs = 0;
	(function watch() { requestAnimationFrame((ts) => {
		lastRaf = performance.now();
		const g = ts - prevTs; prevTs = ts;
		if (g > 2 && g < 120) gaps.push(g);
		if (gaps.length >= 40) { gaps.sort((a, b) => a - b); window.__jbRefresh = gaps[14]; gaps.length = 0; }
		watch();
	}); })();
	window.__jbTick = function (cb) {
		if (!document.hidden && performance.now() - lastRaf < 120) return setTimeout(cb, 250);
		try { waiting.push(cb); getWorker().postMessage(0); } catch (e) { return setTimeout(cb, 250); }
		return undefined;
	};
})();
// main.js -- boot sequence: mount content.zip into the in-memory fs (lazily
// via its central directory when the host supports Range requests, else in
// full), prefetch the boot-critical prefixes, chdir, then instantiate and
// run ikemen.wasm.
"use strict";

// Captures every stdout/stderr line emitted through fs-shim (see emitLine),
// used by test automation and for surfacing panics.
window.__ikemenBootLog = [];

(() => {
	const overlay = document.getElementById("overlay");
	const bar = document.getElementById("progress-bar");
	const status = document.getElementById("status");
	const errorBox = document.getElementById("error");

	function setStatus(text) { status.textContent = text; }
	function setProgress(frac) { bar.style.width = Math.round(frac * 100) + "%"; }
	function showError(text) {
		overlay.classList.remove("hidden");
		errorBox.style.display = "block";
		errorBox.textContent = text;
		setStatus("Failed to start");
	}

	function fmtMB(n) { return (n / (1024 * 1024)).toFixed(1) + " MB"; }

	async function boot() {
		// JBattle: download + compile the engine in parallel with content prep.
		const modP = (async () => {
			try { return await WebAssembly.compileStreaming(fetch("ikemen.wasm")); }
			catch (e) { const r = await fetch("ikemen.wasm"); return await WebAssembly.compile(await r.arrayBuffer()); }
		})();
		modP.catch(() => {});
		const dlProgress = (loaded, total) => {
			if (total > 0) {
				setProgress(loaded / total);
				setStatus("Downloading content… " + fmtMB(loaded) + " / " + fmtMB(total));
			} else {
				setStatus("Downloading content… " + fmtMB(loaded));
			}
		};
		// Lazy mode (default): mount only content.zip's central directory and
		// stream file bodies on demand, so chars/stages/sound download when
		// first played. ?eager=1 forces the old full download (debug/escape
		// hatch); hosts without HTTP Range support fall back to it anyway.
		let mode = "eager";
		if (new URLSearchParams(location.search).get("eager") === "1") {
			setStatus("Downloading content…");
			await mountZip("content.zip", "/ikemen", dlProgress);
			console.log("fs: eager mode forced (?eager=1)");
		} else {
			setStatus("Fetching content index…");
			const res = await mountZipIndex("content.zip", "/ikemen", { onProgress: dlProgress });
			if (res.lazy) {
				mode = "lazy";
				console.log("fs: lazy index mounted, " + res.files + " files");
				// Boot-critical prefixes, prefetched in parallel so boot is
				// not a waterfall of tiny Range requests: data/ and font/
				// (motif, lifebar, fonts), external/ (the engine runs
				// external/script/*.lua at startup) and video/ (boot
				// storyboards, when the content ships them). chars/,
				// stages/ and sound/ stay lazy.
				setStatus("Downloading core data…");
				// JBattle: plus the per-character files the engine would otherwise
				// fetch one by one at startup (tools/bootfiles.py).
				let extra = [];
				try { extra = await (await fetch("bootfiles.json", { cache: "no-cache" })).json(); } catch (e) { /* optional */ }
				// (fetched alongside engine startup, not before it)
				if (extra.length) prefetchLazy("/ikemen", extra).catch(() => {});
				await prefetchLazy("/ikemen", ["data/", "font/", "external/", "video/"], (done, total) => {
					if (total > 0) {
						setProgress(done / total);
						setStatus("Downloading core data… " + fmtMB(done) + " / " + fmtMB(total));
					}
				});
				// select-screen portraits: fetched in parallel in the background
				const st = globalThis.__fsLazyStats;
				console.log("fs: boot prefetch done, " + st.hydrated + "/" + st.files + " files hydrated (" + fmtMB(st.hydratedBytes) + " of " + fmtMB(st.bytes) + ")");
			} else {
				console.log("fs: host lacks Range support, downloaded full bundle");
			}
		}
		setProgress(1);

		// JBattle: small files shipped next to the page replace their copies in
		// the content bundle, so a script fix doesn't mean re-uploading it all.
		for (const rel of ["external/script/main.lua"]) {
			try {
				const r = await fetch("override/" + rel + "?v=" + (window.JB_BUILD || ""), { cache: "no-cache" });
				if (!r.ok) continue;
				const buf = new Uint8Array(await r.arrayBuffer());
				const fs = globalThis.fs, c = fs.constants;
				await new Promise((res, rej) => fs.open("/ikemen/" + rel, c.O_WRONLY | c.O_CREAT | c.O_TRUNC, 0o644, (e, fd) => {
					if (e) return rej(e);
					fs.write(fd, buf, 0, buf.length, null, (e2) => fs.close(fd, () => (e2 ? rej(e2) : res())));
				}));
				console.log("fs: override " + rel + " (" + buf.length + " bytes)");
			} catch (e) { console.warn("override " + rel + " failed", e); }
		}

		// User-supplied game overlay (loader.js): mounts a zip stored in
		// IndexedDB over /ikemen. Catches its own errors; never blocks boot.
		if (window.__ikemenLoader) {
			await window.__ikemenLoader.applyStoredOverlay(setStatus, setProgress);
		}

		globalThis.process.chdir("/ikemen");

		setStatus("Loading engine… (" + (mode === "lazy" ? "streaming content on demand" : "full bundle downloaded") + ")");
		if (window.JB_DEFER && window.__jbModeChosen) {
			setStatus("Ready");
			window.__jbReady = true;
			if (window.__jbOnReady) window.__jbOnReady();
			await window.__jbModeChosen;
		}
		// JBattle test hook: ?jb=host|guest|training|versus&room=CODE
		{
			const q = new URLSearchParams(location.search);
			const jb = q.get("jb");
			if (jb && !window.IKEMEN_ARGS) {
				window.IKEMEN_ARGS = ["-jbmode", jb];
				if (jb === "host" || jb === "guest") {
					window.JBATTLE = Object.assign(window.JBATTLE || {}, {
						role: jb, room: (q.get("room") || "").toUpperCase(),
						relay: (location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/relay",
					});
				}
			}
		}
		const go = new Go();
		go.argv = ["ikemen"].concat(window.IKEMEN_ARGS || (new URLSearchParams(location.search).get("args") ? JSON.parse(new URLSearchParams(location.search).get("args")) : []));
		setStatus("Starting engine…");
		const result = { instance: await WebAssembly.instantiate(await modP, go.importObject) };

		overlay.classList.add("hidden");
		if (!window.JB_DEFER) showControlsHint();
		let exitCode = 0;
		go.exit = (code) => { exitCode = code; };
		await go.run(result.instance); // resolves on normal exit, throws on panic/trap
		if (exitCode === 0 && window.JBATTLE && typeof window.JBATTLE.onExit === "function") { window.JBATTLE.onExit(); return; }
		const msg = "Engine exited with code " + exitCode;
		window.__ikemenBootLog.push(msg);
		if (exitCode !== 0) showError(msg + "\n\nLast output:\n" + window.__ikemenBootLog.slice(-20).join("\n"));
		else setStatus(msg);
	}

	// Autoplay policy: resume WebAudio on the first user gesture. The Go side
	// (audio_js.go) registers window.__ikemenResumeAudio once audio is up.
	const resumeAudio = () => { if (window.__ikemenResumeAudio) window.__ikemenResumeAudio(); };
	window.addEventListener("pointerdown", resumeAudio);
	window.addEventListener("keydown", resumeAudio);

	// Build stamp (written by build/wasm/build_web.sh at package time): shown in the
	// footer; loader.js "Check for updates" compares it against a fresh fetch.
	fetch("version.txt").then((r) => (r.ok ? r.text() : null)).then((t) => {
		if (!t) return;
		window.__ikemenBuild = t.trim();
		const credit = document.getElementById("credit");
		if (credit) credit.append(" · build " + window.__ikemenBuild);
	}).catch(() => { /* stamp is optional (absent on bare static hosts) */ });

	const startBoot = () => boot().catch((err) => {
		const detail = (err && err.stack) ? err.stack : String(err);
		window.__ikemenBootLog.push("BOOT-ERROR: " + detail);
		console.error(err);
		showError(detail + "\n\nLast output:\n" + window.__ikemenBootLog.slice(-20).join("\n"));
	});
	// JBattle: the page boots the engine only after a mode is chosen.
	let booted = false;
	window.ikemenBoot = () => { if (!booted) { booted = true; startBoot(); } };
	if (!window.JB_DEFER) window.ikemenBoot();
})();

// Transient controls hint shown once the engine takes over; any keypress or
// 10 seconds dismisses it. Suppressed on touch devices (they get the overlay
// gamepad instead).
function showControlsHint() {
	if (window.matchMedia && window.matchMedia("(pointer: coarse)").matches) return;
	const el = document.createElement("div");
	el.textContent = "Enter = confirm/start · Arrows = move · Z X C / A S D = attack · Esc = back · F8 = load game";
	el.style.cssText = "position:fixed;left:50%;bottom:2.2rem;transform:translateX(-50%);" +
		"background:rgba(10,10,14,.85);color:#ddd;padding:.55em 1.1em;border-radius:2em;" +
		"font:14px/1.4 system-ui,sans-serif;z-index:40;pointer-events:none;transition:opacity .6s;white-space:nowrap";
	document.body.appendChild(el);
	const bye = () => {
		el.style.opacity = "0";
		setTimeout(() => el.remove(), 700);
		window.removeEventListener("keydown", bye);
	};
	window.addEventListener("keydown", bye);
	setTimeout(bye, 10000);
}
