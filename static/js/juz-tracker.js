/*
 * Daily Juz notice + progress.
 *
 * The index shows a card for the Juz matching today's day of the month
 * (day 31 uses a stable hash of the date). Clicking it opens the mushaf
 * page where that Juz starts with ?juz=N&day=YYYYMMDD, which activates a
 * session for the day. Every /page/<n> visit in that Juz then sets one bit
 * in a 23-bit page field.
 *
 * Only the current date is kept:
 *   localStorage['aayatun_juz_day_v1'] = { d: 20261205, b: 1 }
 *     d = local date as YYYYMMDD
 *     b = bitfield, bit 0 = the Juz's first page, bit 22 = its 23rd page
 * A state from another day is deleted on first read. The Juz number and
 * page count are derived, never stored.
 *
 * The mushaf page renders <meta name="aayatun-page-juz" content="juz|pos|total">
 * so this script knows where the page sits inside its Juz.
 */
(function () {
	var KEY = 'aayatun_juz_day_v1';
	var BITS = 23;

	function dateInt(d)
	{
		return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
	}

	function todayInt()
	{
		return dateInt(new Date());
	}

	// Day 1-30 maps to Juz 1-30. The 31st gets a stable pseudo-random Juz
	// from a hash of YYYYMMDD, so no pick has to be stored.
	function juzForDate(d)
	{
		var day = d.getDate();
		if (day <= 30) return day;
		var s = String(dateInt(d));
		var h = 2166136261;
		for (var i = 0; i < s.length; i++) {
			h ^= s.charCodeAt(i);
			h = Math.imul(h, 16777619);
		}
		return ((h >>> 0) % 30) + 1;
	}

	function todayJuz()
	{
		return juzForDate(new Date());
	}

	function clearState()
	{
		try { localStorage.removeItem(KEY); } catch (e) {}
	}

	// Returns { d, b } only when the stored date is today; anything older is
	// removed so only the current day's progress survives.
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
		return { d: s.d, b: s.b | 0 };
	}

	function writeState(b)
	{
		try {
			localStorage.setItem(KEY, JSON.stringify({ d: todayInt(), b: b | 0 }));
		} catch (e) {}
	}

	function countBits(b, total)
	{
		var n = 0;
		for (var i = 0; i < total; i++) {
			if (b & (1 << i)) n++;
		}
		return n;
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
			writeState(state.b);
		}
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
				writeState(1); // page 1
			} else {
				markPage(state, 1, pj.pages);
			}
			return;
		}
		if (!state) return;
		markPage(state, pj.page, pj.pages);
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
		var done = document.getElementById('juz-done');
		var state = readState();
		var origin = window.location.origin || '';
		var href;

		if (!state) {
			if (title) title.textContent = 'Start reading Juz ' + n + ' today';
			if (sub) sub.textContent = 'Juz ' + n + ' begins on page ' + start + '. Tap to begin.';
			href = origin + '/page/' + start + '?juz=' + n + '&day=' + todayInt();
			if (ring) ring.style.display = 'none';
			if (done) done.style.display = 'none';
		} else {
			var k = countBits(state.b, total);
			if (k > total) k = total;
			if (k >= total) {
				if (title) title.textContent = 'Great job! You completed Juz ' + n + ' today';
				if (sub) sub.textContent = 'All ' + total + ' pages read — tap to revisit.';
				href = origin + '/page/' + start;
				if (ring) ring.style.display = 'none';
				showConfetti(done);
			} else {
				var resume = firstUnread(state.b, total) || 1;
				if (title) title.textContent = 'Great! You started Juz ' + n + ' today';
				if (sub) sub.textContent = k + ' of ' + total + ' pages read — tap to resume reading.';
				href = origin + '/page/' + (start + resume - 1);
				if (ring) ring.style.display = 'grid';
				if (done) done.style.display = 'none';
				setRing(ringBar, ringText, k, total);
			}
		}

		el.setAttribute('href', href);
		el.style.display = 'flex';
	}

	function init()
	{
		// Any page drops a state left behind on an earlier day, so the key
		// never survives past the day it belongs to.
		readState();
		trackPage();
		renderNotice();

		// Only the index carries the card, so only it needs repainting
		// after bfcache returns, a tab becomes visible at midnight, or
		// another tab updates the day's state.
		if (!document.getElementById('juz-notice')) return;
		window.addEventListener('pageshow', renderNotice);
		document.addEventListener('visibilitychange', function () {
			if (!document.hidden) renderNotice();
		});
		window.addEventListener('storage', function (evt) {
			if (evt.key === KEY) renderNotice();
		});
	}

	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', init);
	} else {
		init();
	}
})();
