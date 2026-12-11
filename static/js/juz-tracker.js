/*
 * Daily Juz notice + progress.
 *
 * The index shows a card for the Juz matching today's Islamic (Hijri) day:
 * day 1-30 -> Juz 1-30. The Islamic day follows Prayer Time settings
 * (prayer-times-v1: hijriAdj, hijriMaghrib) and starts at local Maghrib.
 *
 * Maghrib time source (first available): Prayer Time offline cache
 * (prayer-times-offline-v1), then our cached IP/Aladhan maghrib times
 * (aayatun_juz_maghrib_v1, fetched once in background), then a rough
 * month-based local-time heuristic. Hijri day comes from Intl
 * islamic-umalqura for the effective date; if unavailable, a tabular
 * Gregorian->Hijri approximation is used (may differ by ~0-1 day).
 *
 * Only the current Islamic day is kept:
 *   localStorage['aayatun_juz_day_v1'] = { d: 14471203, b: 1, p: 44, v: '2:20' }
 *     d = Islamic day key as Hijri YYYYMMDD
 *     b = bitfield, bit 0 = the Juz's first page, bit 22 = its 23rd page
 *     p = furthest printed page reached today (optional)
 *     v = first verse at the top of that page, as "surah:verse" (optional)
 * A state from another day is deleted on first read. The Juz number and
 * page count are derived, never stored. The p/v anchor only moves forward
 * and only exists once the reader actually opens a page of today's Juz, so
 * a plain /page/<n> visit never invents one.
 *
 * The mushaf page renders <meta name="aayatun-page-juz" content="juz|pos|total">
 * so this script knows where the page sits inside its Juz.
 */
(function () {
	var KEY = 'aayatun_juz_day_v1';
	var HISTORY_KEY = 'aayatun_juz_history_v1';
	var HISTORY_KEEP = 365;
	var BITS = 23;
	var PREFS_KEY = 'prayer-times-v1';
	var PRAYER_OFFLINE_KEY = 'prayer-times-offline-v1';
	var MAGHRIB_CACHE_KEY = 'aayatun_juz_maghrib_v1';
	var maghribFetchStarted = false;

	function pad2(n) { return String(n).padStart(2, '0'); }

	function readPrefs()
	{
		try {
			var p = JSON.parse(localStorage.getItem(PREFS_KEY)) || {};
			return {
				hijriAdj: Number(p.hijriAdj) || 0,
				hijriMaghrib: p.hijriMaghrib !== false
			};
		} catch (e) {
			return { hijriAdj: 0, hijriMaghrib: true };
		}
	}

	function readPrayerOffline()
	{
		try { return JSON.parse(localStorage.getItem(PRAYER_OFFLINE_KEY)); }
		catch (e) { return null; }
	}

	function readMaghribCache()
	{
		try { return JSON.parse(localStorage.getItem(MAGHRIB_CACHE_KEY)); }
		catch (e) { return null; }
	}

	function writeMaghribCache(obj)
	{
		try { localStorage.setItem(MAGHRIB_CACHE_KEY, JSON.stringify(obj)); } catch (e) {}
	}

	function resolveTz()
	{
		var off = readPrayerOffline();
		if (off && off.tz) return off.tz;
		var mc = readMaghribCache();
		if (mc && mc.tz) return mc.tz;
		try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; }
		catch (e) { return 'UTC'; }
	}

	function partsInTz(ms, tz)
	{
		var fmt = new Intl.DateTimeFormat('en-US', {
			timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric',
			hour: 'numeric', minute: 'numeric', hour12: false
		});
		var o = {};
		fmt.formatToParts(new Date(ms)).forEach(function (p) { o[p.type] = p.value; });
		var h = parseInt(o.hour, 10);
		if (h === 24) h = 0;
		return { y: +o.year, m: +o.month, d: +o.day, h: h, min: +o.minute };
	}

	function ymdKey(y, m, d) { return y + '-' + pad2(m) + '-' + pad2(d); }
	function monthKey(y, m) { return y + '-' + pad2(m); }

	function parseHM(s)
	{
		var m = /(\d{1,2}):(\d{2})/.exec(s || '');
		return m ? (+m[1] * 60 + +m[2]) : null;
	}

	// Rough last-resort Maghrib (local minutes) by Gregorian month when no
	// location/timing cache exists. Northern-mid-latitude bias; replaced by
	// real timings once prayer-time or IP+Aladhan cache is available.
	function heuristicMaghribMinutes(month)
	{
		var offsets = { 1: -45, 2: -25, 3: 0, 4: 25, 5: 50, 6: 65, 7: 60, 8: 35, 9: 5, 10: -20, 11: -40, 12: -55 };
		return 18 * 60 + (offsets[month] || 0);
	}

	function maghribMinutesFor(ymd, tz)
	{
		var key = ymdKey(ymd.y, ymd.m, ymd.d);
		var mk = monthKey(ymd.y, ymd.m);
		// 1) prayer-time offline cache (same source as Prayer Time page)
		var off = readPrayerOffline();
		if (off && off.tz === tz && off.months && off.months[mk] && off.months[mk][key] &&
				off.months[mk][key].timings) {
			var mm = parseHM(off.months[mk][key].timings.Maghrib);
			if (mm != null) return mm;
		}
		// 2) our own cached IP/Aladhan maghrib times
		var mc = readMaghribCache();
		if (mc && mc.tz === tz && mc.months && mc.months[mk] && mc.months[mk][key]) {
			var mm2 = parseHM(mc.months[mk][key]);
			if (mm2 != null) return mm2;
		}
		return null;
	}

	function hasPrayerMaghribFor(ymd, tz)
	{
		var off = readPrayerOffline();
		if (!off || off.tz !== tz || !off.months) return false;
		var key = ymdKey(ymd.y, ymd.m, ymd.d);
		var mk = monthKey(ymd.y, ymd.m);
		return !!(off.months[mk] && off.months[mk][key] && off.months[mk][key].timings &&
			parseHM(off.months[mk][key].timings.Maghrib) != null);
	}

	function hasMaghribCacheFor(ymd, tz)
	{
		var mc = readMaghribCache();
		if (!mc || mc.tz !== tz || !mc.months) return false;
		var key = ymdKey(ymd.y, ymd.m, ymd.d);
		var mk = monthKey(ymd.y, ymd.m);
		return !!(mc.months[mk] && parseHM(mc.months[mk][key]) != null);
	}

	function fetchJson(url, timeoutMs)
	{
		if (typeof AbortController === 'undefined') {
			return fetch(url).then(function (r) { return r.ok ? r.json() : Promise.reject(); });
		}
		var ctl = new AbortController();
		var t = setTimeout(function () { try { ctl.abort(); } catch (e) {} }, timeoutMs || 6000);
		return fetch(url, { signal: ctl.signal }).then(function (r) {
			clearTimeout(t);
			return r.ok ? r.json() : Promise.reject();
		}, function (e) { clearTimeout(t); throw e; });
	}

	// One-time background fetch: approximate location by IP, then Aladhan
	// calendar Maghrib times for current+next month. Cached for offline use.
	// Runs only when prayer-time cache has no maghrib and our cache is missing.
	function ensureMaghribCache(nowMs, tz)
	{
		if (maghribFetchStarted || typeof fetch !== 'function') return;
		if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
		var p = partsInTz(nowMs, tz);
		if (hasPrayerMaghribFor(p, tz) || hasMaghribCacheFor(p, tz)) return;
		// Prayer-time is configured but missing this day: don't guess a different
		// location via IP; the heuristic fallback is safer until prayer-time refreshes.
		var off = readPrayerOffline();
		if (off && off.tz) return;
		maghribFetchStarted = true;

		var prefs = readPrefs();
		var method = 2;
		var school = 0;
		try {
			var pr = JSON.parse(localStorage.getItem(PREFS_KEY)) || {};
			if (pr.method != null) method = pr.method;
			if (pr.school != null) school = pr.school;
		} catch (e) {}

		fetchJson('https://ipwho.is/?fields=success,latitude,longitude,timezone&output=json', 5000)
			.then(function (ip) {
				if (!ip || !ip.success) throw new Error('ip');
				var lat = +ip.latitude, lng = +ip.longitude;
				var itz = (ip.timezone && (ip.timezone.id || ip.timezone)) || tz;
				if (typeof itz !== 'string') itz = tz;
				if (!isFinite(lat) || !isFinite(lng)) throw new Error('loc');
				var pp = partsInTz(nowMs, itz);
				var y = pp.y, m = pp.m;
				var nextY = (m === 12) ? y + 1 : y;
				var nextM = (m === 12) ? 1 : m + 1;
				function fetchMonth(yy, mm) {
					var url = 'https://api.aladhan.com/v1/calendar/' + yy + '/' + mm +
						'?latitude=' + encodeURIComponent(lat) +
						'&longitude=' + encodeURIComponent(lng) +
						'&method=' + encodeURIComponent(method) +
						'&school=' + encodeURIComponent(school);
					return fetchJson(url, 7000).then(function (j) {
						var out = {};
						var arr = (j && j.data) || [];
						for (var i = 0; i < arr.length; i++) {
							var row = arr[i];
							var g = row && row.date && row.date.gregorian;
							var t = row && row.timings && row.timings.Maghrib;
							var hm = parseHM(t);
							if (g && g.date && hm != null) {
								// g.date is DD-MM-YYYY
								var parts = String(g.date).split('-');
								if (parts.length === 3) {
									out[parts[2] + '-' + parts[1] + '-' + parts[0]] = pad2(Math.floor(hm / 60)) + ':' + pad2(hm % 60);
								}
							}
						}
						return out;
					});
				}
				return Promise.all([fetchMonth(y, m), fetchMonth(nextY, nextM)]).then(function (res) {
					var months = {};
					months[monthKey(y, m)] = res[0] || {};
					months[monthKey(nextY, nextM)] = res[1] || {};
					writeMaghribCache({ v: 1, tz: itz, lat: lat, lng: lng, method: method, school: school, months: months, savedAt: Date.now() });
					renderNotice();
				});
			})
			.catch(function () { /* offline/blocked: heuristic remains */ });
	}

	function hijriParts(ms, tz)
	{
		try {
			var fmt = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura-nu-latn', {
				timeZone: tz, day: 'numeric', month: 'numeric', year: 'numeric'
			});
			if (fmt.resolvedOptions().calendar !== 'islamic-umalqura') return null;
			var o = {};
			fmt.formatToParts(new Date(ms)).forEach(function (p) { o[p.type] = p.value; });
			var d = parseInt(o.day, 10);
			var m = parseInt(o.month, 10);
			var y = parseInt(o.year, 10);
			if (d >= 1 && d <= 30 && m >= 1 && m <= 12 && y > 0) return { d: d, m: m, y: y };
		} catch (e) {}
		return null;
	}

	function gregorianToJdn(y, m, d)
	{
		var a = Math.floor((14 - m) / 12);
		var yy = y + 4800 - a;
		var mm = m + 12 * a - 3;
		return d + Math.floor((153 * mm + 2) / 5) + 365 * yy + Math.floor(yy / 4) - Math.floor(yy / 100) + Math.floor(yy / 400) - 32045;
	}

	// Tabular Islamic civil approximation (offline last resort when Intl
	// islamic-umalqura is unavailable). May differ from Umm al-Qura by ~0-1 day.
	function gregorianToHijriParts(y, m, d)
	{
		var l = gregorianToJdn(y, m, d) - 1948440 + 10632;
		var n = Math.floor((l - 1) / 10631);
		l = l - 10631 * n + 354;
		var j = (Math.floor((10985 - l) / 5316)) * (Math.floor((50 * l) / 17719)) + (Math.floor(l / 5670)) * (Math.floor((43 * l) / 15238));
		l = l - (Math.floor((30 - j) / 15)) * (Math.floor((17719 * j) / 50)) - (Math.floor(j / 16)) * (Math.floor((15238 * j) / 43)) + 29;
		var hm = Math.floor((24 * l) / 709);
		var hd = l - Math.floor((709 * hm) / 24);
		var hy = 30 * n + j - 30;
		return { y: hy, m: hm, d: hd };
	}

	function effectiveHijri(ms, tz)
	{
		var h = hijriParts(ms, tz);
		if (h) return h;
		var p = partsInTz(ms, tz);
		return gregorianToHijriParts(p.y, p.m, p.d);
	}

	// Current Islamic day: Maghrib starts the day (like Prayer Time), adjusted
	// by the Prayer Time Hijri settings. Key is Hijri YYYYMMDD.
	function islamicDay(nowMs)
	{
		var prefs = readPrefs();
		var tz = resolveTz();
		var p = partsInTz(nowMs, tz);
		var maghribMin = maghribMinutesFor(p, tz);
		var afterMaghrib = false;
		if (prefs.hijriMaghrib) {
			var boundary = (maghribMin != null) ? maghribMin : heuristicMaghribMinutes(p.m);
			afterMaghrib = (p.h * 60 + p.min) >= boundary;
		}
		var effectiveMs = nowMs + (afterMaghrib ? 86400000 : 0) + (prefs.hijriAdj * 86400000);
		var h = effectiveHijri(effectiveMs, tz);
		var day = (h && h.d >= 1 && h.d <= 30) ? h.d : 1;
		var key = (h && h.y) ? (h.y * 10000 + h.m * 100 + h.d) : 0;
		return { key: key, day: day, tz: tz, maghribKnown: maghribMin != null, afterMaghrib: afterMaghrib };
	}

	function todayInt()
	{
		return islamicDay(Date.now()).key;
	}

	// Hijri day 1-30 maps to Juz 1-30.
	function todayJuz()
	{
		return islamicDay(Date.now()).day;
	}

	function clearState()
	{
		try { localStorage.removeItem(KEY); } catch (e) {}
	}

	function verseKey(surah, verse)
	{
		var s = parseInt(surah, 10);
		var v = parseInt(verse, 10);
		if (!(s >= 1 && s <= 114) || !(v >= 1)) return '';
		return s + ':' + v;
	}

	function validVerseKey(v)
	{
		return /^\d{1,3}:\d{1,3}$/.test(String(v == null ? '' : v));
	}

	// Canonical mushaf order is (surah, verse), so lexicographic comparison
	// on the parsed pair says whether a verse lies further into the Quran.
	function verseAfter(current, surah, verse)
	{
		if (!validVerseKey(current)) return true;
		var p = String(current).split(':');
		var cs = parseInt(p[0], 10), cv = parseInt(p[1], 10);
		var s = parseInt(surah, 10), v = parseInt(verse, 10);
		if (!(s >= 1 && s <= 114) || !(v >= 1)) return false;
		if (s !== cs) return s > cs;
		return v > cv;
	}

	function validPageNo(p)
	{
		p = parseInt(p, 10);
		return (p >= 1 && p <= 604) ? p : 0;
	}

	// Where the anchor sat on screen (px from the top of the viewport) when
	// the reader paused, so resume can restore that exact view. Anything
	// wild is dropped and resume falls back to the verse alone.
	function validOffset(y)
	{
		y = parseInt(y, 10);
		if (y !== y || y < -10000 || y > 20000) return null;
		return y;
	}

	// Returns { d, b, p, v, y } only when the stored date is today; anything
	// older is removed so only the current day's progress survives.
	function readState()
	{
		var raw = null;
		try { raw = localStorage.getItem(KEY); } catch (e) { return null; }
		if (!raw) return null;

		var s = null;
		try { s = JSON.parse(raw); } catch (e) { s = null; }
		if (!s || typeof s !== 'object' || s.d !== todayInt() ||
				typeof s.b !== 'number' || !(s.b >= 0) || s.b > ((1 << BITS) - 1)) {
			clearState();
			return null;
		}
		return {
			d: s.d, b: s.b | 0,
			p: validPageNo(s.p),
			v: validVerseKey(s.v) ? String(s.v) : '',
			y: validOffset(s.y)
		};
	}

	function writeState(state)
	{
		var out = { d: todayInt(), b: (state && state.b) | 0 };
		var p = validPageNo(state && state.p);
		var v = validVerseKey(state && state.v) ? String(state.v) : '';
		var y = state ? validOffset(state.y) : null;
		if (p) out.p = p;
		if (v) out.v = v;
		if (p && v && y != null) out.y = y;
		try { localStorage.setItem(KEY, JSON.stringify(out)); } catch (e) {}
	}

	function countBits(b, total)
	{
		var n = 0;
		for (var i = 0; i < total; i++) {
			if (b & (1 << i)) n++;
		}
		return n;
	}

	function readHistory()
	{
		try {
			var raw = localStorage.getItem(HISTORY_KEY);
			if (!raw) return { v: 1, days: {} };
			var obj = JSON.parse(raw);
			if (!obj || typeof obj !== 'object' || !obj.days || typeof obj.days !== 'object') return { v: 1, days: {} };
			return { v: 1, days: obj.days };
		} catch (e) {
			return { v: 1, days: {} };
		}
	}

	function pruneHistoryDays(days)
	{
		var keys = Object.keys(days).filter(function (k) { return /^\d+$/.test(k); }).sort();
		if (keys.length <= HISTORY_KEEP) return days;
		var out = {};
		keys.slice(keys.length - HISTORY_KEEP).forEach(function (k) { out[k] = days[k]; });
		return out;
	}

	function recordHistory(dayKey, count, total)
	{
		if (!dayKey || !(total >= 1)) return;
		var h = readHistory();
		var c = Math.max(0, Math.min(+count || 0, total));
		h.days[String(dayKey)] = c;
		h.days = pruneHistoryDays(h.days);
		try { localStorage.setItem(HISTORY_KEY, JSON.stringify(h)); } catch (e) {}
	}

	function firstUnread(b, total)
	{
		for (var i = 0; i < total; i++) {
			if (!(b & (1 << i))) return i + 1;
		}
		return 0;
	}

	function markPage(state, pos, total)
	{
		pos = parseInt(pos, 10);
		total = parseInt(total, 10);
		if (!state || !(pos >= 1) || !(total >= 1 && total <= BITS) || pos > total) {
			return state;
		}
		var bit = 1 << (pos - 1);
		if (!(state.b & bit)) {
			state.b = (state.b | bit) | 0;
			writeState(state);
		}
		recordHistory(state.d || todayInt(), countBits(state.b, total), total);
		return state;
	}

	function pageJuz()
	{
		var el = document.querySelector('meta[name="aayatun-page-juz"]');
		if (!el) return null;
		var parts = (el.getAttribute('content') || '').split('|');
		if (parts.length < 3) return null;
		var juz = parseInt(parts[0], 10);
		var pos = parseInt(parts[1], 10);
		var total = parseInt(parts[2], 10);
		if (!(juz >= 1 && juz <= 30) || !(pos >= 1) ||
				!(total >= 1 && total <= BITS)) {
			return null;
		}
		return { juz: juz, page: pos, pages: total };
	}

	function activationParams()
	{
		var search = window.location.search || '';
		var jm = /[?&]juz=(\d+)/.exec(search);
		var dm = /[?&]day=(\d+)/.exec(search);
		return {
			juz: jm ? parseInt(jm[1], 10) : 0,
			day: dm ? parseInt(dm[1], 10) : 0
		};
	}

	// Opening the Juz start page from the index card starts the day's
	// session. Any later page in that Juz sets its bit; pages from another
	// Juz are ignored.
	function trackPage()
	{
		var pj = pageJuz();
		if (!pj) return;

		// Read first so a state left from another day is removed on any
		// mushaf page, even one outside today's Juz.
		var state = readState();
		if (pj.juz !== todayJuz()) return;

		var params = activationParams();
		var activating = params.juz === pj.juz &&
			params.day === todayInt() &&
			pj.page === 1;

		if (activating) {
			if (!state) {
				state = { b: 1 }; // page 1
				writeState(state);
				recordHistory(todayInt(), 1, pj.pages);
			} else {
				markPage(state, 1, pj.pages);
			}
			return;
		}
		if (!state) return;
		markPage(state, pj.page, pj.pages);
	}

	// The mushaf page calls this after the reader has rested on a screen for
	// a few seconds (a dwell, i.e. they actually read it), with the furthest
	// verse on screen and where it sat. Only today's Juz session listens, and
	// the anchor only moves forward (furthest page first, then furthest verse
	// on that page), so re-reading never rewinds it.
	function rememberVerse(page, surah, verse, offset)
	{
		page = validPageNo(page);
		var key = verseKey(surah, verse);
		if (!page || !key) return;

		var pj = pageJuz();
		if (!pj || pj.juz !== todayJuz()) return;
		// Derive the Juz's first page from this page's position, so the
		// tracker needs no page table on the mushaf page.
		var start = page - pj.page + 1;
		if (start < 1) return;

		var state = readState();
		if (!state) return; // no session started from today's card

		var y = validOffset(offset);
		var wasPage = state.p | 0;
		var wasKey = state.v || '';
		if (wasPage > page) return;
		if (wasPage === page && wasKey) {
			if (wasKey === key) {
				// The same verse paused on again: keep it and refresh where
				// it sat, so resume lands on the latest pause.
				if (y != null && y !== state.y) {
					state.y = y;
					writeState(state);
				}
				return;
			}
			if (!verseAfter(wasKey, surah, verse)) return;
		}

		state.p = page;
		state.v = key;
		state.y = y;
		writeState(state);
	}

	function setRing(bar, text, k, total)
	{
		if (bar) {
			var c = 2 * Math.PI * 18;
			bar.setAttribute('stroke-dasharray', c.toFixed(2));
			bar.setAttribute('stroke-dashoffset',
				(c * (1 - (total ? k / total : 0))).toFixed(2));
		}
		if (text) text.textContent = k + '/' + total;
	}

	/*
	// Completing the day's Juz replaces the ring with a tiny party popper:
	// the cone points top right and a thin stream of confetti/ribbon bits
	// keeps looping out of it. The pieces are built once, so re-renders
	// (pageshow, storage, visibilitychange) never restart the stream.
	function showConfetti(el)
	{
		if (!el) return;
		if (el.dataset.ready !== '1') {
			var pieces = 9;
			for (var i = 0; i < pieces; i++) {
				var p = document.createElement('i');
				if (i % 3 === 1) p.className = 'ribbon';
				var angle = -0.3 - (i % 4) * 0.22;   // fan between right and up
				var dist = 14 + (i % 5) * 3;
				p.style.setProperty('--x', (Math.cos(angle) * dist).toFixed(1) + 'px');
				p.style.setProperty('--y', (Math.sin(angle) * dist).toFixed(1) + 'px');
				p.style.setProperty('--r', ((i * 73) % 240 - 120) + 'deg');
				p.style.setProperty('--d', (i * 0.19).toFixed(2) + 's');
				p.style.setProperty('--t', (1.6 + (i % 3) * 0.2).toFixed(2) + 's');
				p.style.setProperty('--c', 'var(--juz-confetti-' + (i % 4 + 1) + ')');
				el.appendChild(p);
			}
			el.dataset.ready = '1';
		}
		el.style.display = 'block';
	}
	*/

	function renderNotice()
	{
		var el = document.getElementById('juz-notice');
		if (!el) return;

		var pages = Array.isArray(window.AAYATUN_JUZ_PAGES) ? window.AAYATUN_JUZ_PAGES : [];
		var n = todayJuz();
		var start = pages[n - 1];
		if (!(start >= 1 && start <= 604)) {
			el.style.display = 'none';
			return;
		}
		var next = n < 30 ? pages[n] : 605;
		var total = next - start;
		if (!(total >= 1 && total <= BITS)) {
			el.style.display = 'none';
			return;
		}

		var title = document.getElementById('juz-notice-title');
		var sub = document.getElementById('juz-notice-sub');
		var ring = document.getElementById('juz-progress');
		var ringBar = document.getElementById('juz-ring-bar');
		var ringText = document.getElementById('juz-progress-text');
		var bell = document.getElementById('juz-notice-bell');
		// var done = document.getElementById('juz-done'); // confetti disabled
		var state = readState();
		var origin = window.location.origin || '';
		var href;

		if (!state) {
			if (title) title.textContent = 'Start reading Juz ' + n + ' today';
			if (sub) sub.innerHTML = 'Just 4 pages after each of the 5 daily prayers — and you’ll complete a Juz! <strong>Tap to begin.</strong>';
			href = resumeHref({ start: start, total: total, juz: n, key: todayInt(), state: null });
			if (ring) ring.style.display = 'none';
			if (bell) bell.style.display = '';
			// if (done) done.style.display = 'none';
		} else {
			var k = countBits(state.b, total);
			if (k > total) k = total;
			if (k >= total) {
				if (title) title.textContent = 'Great job! You completed Juz ' + n + ' today';
				if (sub) sub.textContent = total + ' of ' + total + ' pages read — tap to revisit.';
				href = origin + '/page/' + start;
			} else {
				if (title) title.textContent = 'Great! You started Juz ' + n + ' today';
				if (sub) sub.innerHTML = k + ' of ' + total + ' pages read — <strong>Tap to resume reading.</strong>';
				href = resumeHref({ start: start, total: total, juz: n, key: todayInt(), state: state });
			}
			if (ring) ring.style.display = 'grid';
			if (bell) bell.style.display = 'none';
			// if (done) done.style.display = 'none';
			setRing(ringBar, ringText, k, total);
		}

		el.setAttribute('href', href);
		el.style.display = 'flex';
	}

	function juzPagesArray()
	{
		return Array.isArray(window.AAYATUN_JUZ_PAGES) ? window.AAYATUN_JUZ_PAGES : null;
	}

	function juzTotal(n)
	{
		var pages = juzPagesArray();
		if (!pages) return 0;
		var start = pages[n - 1];
		var next = n < 30 ? pages[n] : 605;
		var total = next - start;
		return (total >= 1 && total <= BITS) ? total : 0;
	}

	function juzStart(n)
	{
		var pages = juzPagesArray();
		if (!pages) return 0;
		var start = pages[n - 1];
		return (start >= 1 && start <= 604) ? start : 0;
	}

	function todayInfo()
	{
		var d = islamicDay(Date.now());
		var n = d.day;
		var total = juzTotal(n);
		var start = juzStart(n);
		var state = readState();
		var count = (state && total) ? Math.min(countBits(state.b, total), total) : 0;
		return { key: d.key, juz: n, total: total, start: start, count: count, state: state, afterMaghrib: d.afterMaghrib };
	}

	function resumeHref(info)
	{
		if (!info || !info.start) return '/';
		var origin = window.location.origin || '';
		var start = info.start;
		var total = info.total || 0;
		var juz = info.juz || 0;
		var day = info.key || 0;
		if (!info.state) {
			return origin + '/page/' + start + '?juz=' + juz + '&day=' + day;
		}
		// Resume at the furthest point reached today, quietly: the same verse
		// at the same on-screen offset, with no highlight.
		var p = validPageNo(info.state.p);
		var v = info.state.v;
		if (p && total && p >= start && p < start + total && validVerseKey(v)) {
			var url = origin + '/page/' + p + '?juz=' + juz + '&day=' + day + '&resume=' + v;
			var y = validOffset(info.state.y);
			if (y != null) url += '&y=' + y;
			return url;
		}
		var unread = firstUnread(info.state.b, total);
		if (!unread) return origin + '/page/' + start;
		return origin + '/page/' + (start + unread - 1);
	}

	function infoForKey(dayKey)
	{
		var key = parseInt(dayKey, 10);
		if (!key) return null;
		var day = key % 100;
		var juz = (day >= 1 && day <= 30) ? day : 0;
		var total = juz ? juzTotal(juz) : 0;
		var start = juz ? juzStart(juz) : 0;
		var h = readHistory();
		var count = Math.max(0, Math.min(+((h.days || {})[String(key)] || 0), total || 99));
		return { key: key, day: day, juz: juz, total: total, start: start, count: total ? Math.min(count, total) : count };
	}

	function infoForMs(ms)
	{
		var d = islamicDay(ms);
		return infoForKey(d.key);
	}

	function recentDayInfos(n)
	{
		var out = [];
		var seen = {};
		var now = Date.now();
		for (var i = n - 1; i >= 0; i--) {
			var info = infoForMs(now - i * 86400000);
			var k = String(info && info.key);
			if (!info || !info.key || seen[k]) continue;
			seen[k] = true;
			out.push({ info: info, daysAgo: i });
		}
		return out;
	}

	window.AayatunJuz = {
		history: readHistory,
		today: todayInfo,
		resumeHref: resumeHref,
		juzTotal: juzTotal,
		juzStart: juzStart,
		infoForKey: infoForKey,
		infoForMs: infoForMs,
		recentDayInfos: recentDayInfos,
		// The mushaf page turns client-side, so it calls this after updating
		// its <meta name="aayatun-page-juz"> instead of reloading.
		trackPage: trackPage,
		// Similarly, the mushaf page reports the first verse at the top of
		// the screen so the day's card can resume exactly there.
		rememberVerse: rememberVerse
	};

	function init()
	{
		// Any page drops a state left behind on an earlier day, so the key
		// never survives past the day it belongs to.
		readState();
		trackPage();
		renderNotice();

		// If Maghrib time is unknown (no prayer-time cache, no local cache),
		// fetch an approximate location + Maghrib calendar once and cache it.
		var prefs = readPrefs();
		if (prefs.hijriMaghrib) {
			ensureMaghribCache(Date.now(), resolveTz());
		}

		// Only the index carries the card, so only it needs repainting
		// after bfcache returns, a tab becomes visible at midnight, or
		// another tab updates the day's state.
		if (!document.getElementById('juz-notice')) return;
		window.addEventListener('pageshow', renderNotice);
		document.addEventListener('visibilitychange', function () {
			if (!document.hidden) renderNotice();
		});
		window.addEventListener('storage', function (evt) {
			if (evt.key === KEY || evt.key === MAGHRIB_CACHE_KEY || evt.key === PRAYER_OFFLINE_KEY) renderNotice();
		});
	}

	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', init);
	} else {
		init();
	}
})();
