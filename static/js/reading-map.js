/*
 * Quran exploration map: a GitHub-contribution-style grid of all 6,236 verses.
 *
 * One square per verse in canonical mushaf order. The map data comes from
 * recent.js (localStorage bitsets), so it needs no network: a verse is deep
 * green when its detail page has been opened, light green when it sits on a
 * printed mushaf page that was opened, and white otherwise. Deep always wins.
 *
 * The verse -> page mapping is a 604-entry start-offset array rendered by the
 * map route (window.AAYATUN_PAGE_BOUNDS); page membership in db/qcf_verses
 * .json is contiguous, so the client can fill it in a single pass. Surah names
 * and verse counts come from the picker options already in the page.
 */
(function () {
	var VERSE_COUNT = 6236;
	var PAGE_COUNT = 604;

	var bounds = Array.isArray(window.AAYATUN_PAGE_BOUNDS)
		? window.AAYATUN_PAGE_BOUNDS : [];
	var hasPageMap = bounds.length === PAGE_COUNT;

	// Per-ayah theme tags (db/ayah_themes.db, inlined by the index route).
	// The map popup is the only surface that shows them; the share card
	// deliberately keeps its reading-only colours. In theme mode the cell
	// fill carries the theme and the border carries the reading level.
	var themeData = window.AAYATUN_THEMES || {};
	var themes = Array.isArray(themeData.themes) ? themeData.themes : [];
	var themeVerse = Array.isArray(themeData.verses) ? themeData.verses : [];
	var hasThemes = themes.length === 12 && themeVerse.length === VERSE_COUNT;
	var themesOn = false;
	var themeFocus = null;
	// Precomputed DOM cells per theme for instant focus highlighting.
	var themeCells = null;
	var quizOn = false;

	// Capture the surah table before the dropdown plugin touches the select.
	var surahs = [];
	var options = document.querySelectorAll('#surah option');
	for (var o = 0; o < options.length; o++) {
		// The picker reads "2. Al-Baqarah (the Cow)"; labels want the same
		// short name the share cards use.
		var name = (options[o].textContent || '').trim()
			.replace(/^\d+\.\s*/, '')
			.replace(/\s*\([^)]*\)\s*$/, '');
		surahs.push({
			no: parseInt(options[o].value, 10),
			name: name,
			count: parseInt(options[o].getAttribute('verse_count'), 10) || 0
		});
	}
	var surahStart = [];
	var total = 0;
	for (var s = 0; s < surahs.length; s++) {
		surahStart.push(total);
		total += surahs[s].count;
	}
	// First verse of each surah, so the map can leave a blank square there.
	var starts = {};
	for (var k = 0; k < surahStart.length; k++) starts[surahStart[k]] = 1;

	// A blank square is inserted before each surah, so a verse's cell index is
	// its own index plus every break at or before it.
	var breakBefore = new Uint16Array(VERSE_COUNT);
	(function () {
		var running = 0;
		for (var b = 0; b < VERSE_COUNT; b++) {
			if (b && starts[b]) running++;
			breakBefore[b] = running;
		}
	})();

	// verse index -> 0-based page
	var pageOf = new Uint16Array(VERSE_COUNT);
	if (hasPageMap) {
		for (var p = 0; p < PAGE_COUNT; p++) {
			var end = p + 1 < PAGE_COUNT ? bounds[p + 1] : VERSE_COUNT;
			for (var i = bounds[p]; i < end && i < VERSE_COUNT; i++) pageOf[i] = p;
		}
	}

	var grid = document.getElementById('reading-map-grid');
	var scroll = document.getElementById('reading-map-scroll');
	var axis = document.getElementById('reading-map-axis');
	var xBar = document.getElementById('reading-map-x');
	var xThumb = xBar ? xBar.querySelector('.reading-map-scrollbar-thumb') : null;
	var hint = document.getElementById('reading-map-hint');
	var openLink = document.getElementById('reading-map-open');
	var nextBox = document.getElementById('reading-map-next');
	var verseNav = document.getElementById('reading-map-verse-nav');
	var versePrev = document.getElementById('reading-map-verse-prev');
	var verseNext = document.getElementById('reading-map-verse-next');
	var translationEl = document.getElementById('reading-map-translation');
	var translationText = document.getElementById('reading-map-translation-text');
	var translationToggle = document.getElementById('reading-map-translation-toggle');
	var translationCache = {};
	var translationKey = null;
	var apiToken = (document.querySelector('meta[name="aayatun-api-token"]') || {}).content || '';

	// The translation row keeps its reserved two-line box, so selecting a
	// verse never resizes the tile. The "more" button appears only when the
	// two-line clamp actually hides text; the tile grows only on expand.

	function resetTranslationExpand()
	{
		if (!translationEl || !translationToggle) return;
		translationEl.classList.remove('is-expanded');
		translationToggle.textContent = 'more';
		translationToggle.setAttribute('aria-expanded', 'false');
	}

	function syncTranslationToggle()
	{
		if (!translationEl || !translationToggle) return;
		var expanded = translationEl.classList.contains('is-expanded');
		var hasText = (translationText.textContent || '').length > 0;
		translationToggle.hidden = expanded || !hasText ||
			translationEl.scrollHeight <= translationEl.clientHeight + 1;
	}

	if (translationEl && translationToggle) {
		translationToggle.addEventListener('click', function (evt) {
			evt.preventDefault();
			evt.stopPropagation();
			var expanded = translationEl.classList.toggle('is-expanded');
			translationToggle.textContent = expanded ? 'less' : 'more';
			translationToggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
			if (!expanded) syncTranslationToggle();
		});
	}

	// Clear the two-line translation box (keeps its reserved height).
	function hideTranslation()
	{
		translationKey = null;
		if (translationEl) translationText.textContent = '';
		resetTranslationExpand();
		if (translationToggle) translationToggle.hidden = true;
	}

	// Cross-fade a small text swap (translation / suggestion): drop the
	// opacity, swap the text under cover of it, fade back in.
	function fadeSwap(el, apply)
	{
		if (!el) { apply(); return; }
		el.classList.add('is-fading');
		window.requestAnimationFrame(function () {
			window.requestAnimationFrame(function () {
				apply();
				el.classList.remove('is-fading');
			});
		});
	}

	function showTranslation(i)
	{
		if (!translationEl || !window.fetch || i === undefined || i === null || i < 0) return;
		var loc = locate(i);
		var key = loc.s.no + ':' + loc.verse;
		translationKey = key;
		// The cached-verse path below fills it in synchronously; the fetch
		// path shows a placeholder until the response lands.
		if (Object.prototype.hasOwnProperty.call(translationCache, key)) {
			var cached = translationCache[key];
			resetTranslationExpand();
			fadeSwap(translationEl, function () {
				translationText.textContent = cached ? '“' + cached + '”' : '';
				syncTranslationToggle();
			});
			return;
		}
		fadeSwap(translationEl, function () {
			translationText.textContent = '…';
			if (translationToggle) translationToggle.hidden = true;
		});
		window.fetch('/api/v1/verse/' + loc.s.no + '/' + loc.verse, {
			headers: { 'X-Aayatun-Token': apiToken }
		}).then(function (resp) {
			if (!resp.ok) throw new Error('verse ' + resp.status);
			return resp.json();
		}).then(function (data) {
			var t = (data && data.translation) || '';
			translationCache[key] = t;
			if (translationKey === key) {
				resetTranslationExpand();
				fadeSwap(translationEl, function () {
					translationText.textContent = t ? '“' + t + '”' : '';
					syncTranslationToggle();
				});
			}
		}).catch(function () {
			translationCache[key] = '';
			if (translationKey === key) {
				resetTranslationExpand();
				fadeSwap(translationEl, function () {
					translationText.textContent = '';
					syncTranslationToggle();
				});
			}
		});
	}
	var shareBtn = document.getElementById('reading-map-share');
	var pagesRing = document.getElementById('reading-map-pages-ring');
	var pagesPctEl = document.getElementById('reading-map-pages-pct');
	var pagesNote = document.getElementById('reading-map-pages-note');
	var versesRing = document.getElementById('reading-map-verses-ring');
	var versesPctEl = document.getElementById('reading-map-verses-pct');
	var versesNote = document.getElementById('reading-map-verses-note');
	var themeToggle = document.getElementById('reading-map-themes');
	var themeSwitchInput = themeToggle ? themeToggle.querySelector('input') : null;
	// The popup carries its own copy of the theme switch: it stays visible
	// and enabled in every mode, even when quiz attendance hides the main
	// page's switch (quiz and theme mode are mutually exclusive).
	var fsThemes = document.getElementById('map-fs-themes');
	var fsThemesInput = fsThemes ? fsThemes.querySelector('input') : null;
	var themeLegend = document.getElementById('reading-map-theme-legend');
	var themeAttribution = document.getElementById('reading-map-theme-attribution');
	var quizToggle = document.getElementById('reading-map-attendance');
	var quizSwitchInput = quizToggle ? quizToggle.querySelector('input') : null;
	var legendUnattended = document.getElementById('reading-map-legend-unattended');
	var legendAttended = document.getElementById('reading-map-legend-attended');
	var visitedKey = document.getElementById('map-fs-visited-key');
	var fsReadKey = document.getElementById('map-fs-read-key');
	var legendUnread = document.getElementById('reading-map-legend-unread');
	var legendRead = document.getElementById('reading-map-legend-read');
	var legendStats = document.getElementById('reading-map-legend-stats');
	var readingLegend = document.querySelector('.reading-map-legend');
	var legendPage = document.getElementById('reading-map-legend-page');
	var legendScale = document.getElementById('reading-map-legend-scale');

	if (!grid || surahs.length !== 114) return;

	initThemes();
	initQuiz();

	var built = false;
	var currentMap = null;
	// Clicking a square selects it: the readout and border stay on that verse
	// until another square is clicked. Hovering only previews its label.
	var selected = -1;

	function hasBit(bits, i)
	{
		return i >= 0 && i < bits.length * 8 &&
			(bits[i >> 3] & (1 << (i & 7))) !== 0;
	}

	// Binary search: index -> { surah, verse }.
	function locate(i)
	{
		var lo = 0;
		var hi = surahs.length - 1;
		while (lo < hi) {
			var mid = (lo + hi + 1) >> 1;
			if (surahStart[mid] <= i) lo = mid;
			else hi = mid - 1;
		}
		return { s: surahs[lo], verse: i - surahStart[lo] + 1 };
	}

	// 0 not yet, 1 seen on a visited page, 2/3/4 opened 1x/2x/3+x. The share
	// card draws from the same numbers, so both views shade identically.
	function stateOf(m, i)
	{
		if (!m) return 0;
		var level = m.level[i];
		if (level) return level + 1;
		if (hasPageMap && hasBit(m.p, pageOf[i])) return 1;
		return 0;
	}

	var STATE_CLASS = ['', 'light', 'deep-1', 'deep-2', 'deep-3'];

	// Column-major order, like GitHub's contribution grid: each column holds
	// the verses for one column of rows, so scrolling right walks the mushaf
	// forward and every row stays visible at once. A blank square before each
	// surah keeps the blocks apart, the way the row-major grid did.
	function build()
	{
		var frag = document.createDocumentFragment();
		if (hasThemes) {
			themeCells = [];
			for (var t = 0; t < themes.length; t++) themeCells.push([]);
		}
		for (var i = 0; i < VERSE_COUNT; i++) {
			if (i && starts[i]) {
				var brk = document.createElement('span');
				brk.className = 'rg-break';
				frag.appendChild(brk);
			}
			var cell = document.createElement('span');
			cell.className = 'rg-cell' + (hasThemes ? ' t' + themeVerse[i] : '');
			cell.setAttribute('data-i', i);
			frag.appendChild(cell);
			if (themeCells) themeCells[themeVerse[i]].push(cell);
		}
		grid.appendChild(frag);
		built = true;
	}

	var stats = { deep: 0, pages: 0 };

	function percent(n, total)
	{
		return total ? (n / total) * 100 : 0;
	}

	function pctLabel(p)
	{
		if (!p) return '0%';
		if (p >= 99.95) return '100%';
		if (p < 1) return p.toFixed(2) + '%';
		if (p < 10) return p.toFixed(1) + '%';
		return Math.round(p) + '%';
	}

	// The rings use r=20 (viewBox 48), so the dash length is the circumference.
	var RING_C = 2 * Math.PI * 20;

	function setRing(el, pct)
	{
		if (!el) return;
		var p = Math.min(100, Math.max(0, pct));
		el.style.strokeDashoffset = (RING_C * (1 - p / 100)).toFixed(2);
	}

	function paint()
	{
		currentMap = (window.AayatunRecent && window.AayatunRecent.map)
			? window.AayatunRecent.map() : null;
		var quizBits = (quizOn && window.AayatunQuizAttend && window.AayatunQuizAttend.load)
			? window.AayatunQuizAttend.load() : null;
		var attended = 0;
		var deep = 0;
		var children = grid.children;
		for (var n = 0; n < children.length; n++) {
			var cell = children[n];
			var raw = cell.getAttribute('data-i');
			if (raw === null) continue;
			var i = +raw;
			// The reading tally (verses studied) must not move in quiz
			// attendance mode — count it before the attendance branch.
			var state = stateOf(currentMap, i);
			if (state > 1) deep++;
			if (quizOn) {
				var on = quizBits && window.AayatunQuizAttend && window.AayatunQuizAttend.isSet(quizBits, i);
				if (on) attended++;
				cell.className = 'rg-cell' +
					(on ? ' is-attended' : '') +
					(i === selected ? ' is-selected' : '');
				continue;
			}
			cell.className = 'rg-cell' +
				(hasThemes ? ' t' + themeVerse[i] : '') +
				(themeFocus !== null && themeVerse[i] !== themeFocus ? ' rg-dim' : '') +
				(state ? ' is-' + STATE_CLASS[state] : '') +
				(i === selected ? ' is-selected' : '');
		}

		var pages = 0;
		if (currentMap && hasPageMap) {
			for (var b = 0; b < PAGE_COUNT; b++) {
				if (hasBit(currentMap.p, b)) pages++;
			}
		}

		grid.setAttribute('aria-label', quizOn
			? 'Quran Quiz attendance: ' + attended + ' of 6,236 verses attended.'
			: 'Quran Exploration Map: ' + deep + ' of 6,236 verses studied, ' + pages + ' of 604 pages visited.');
		stats.deep = deep;
		stats.pages = pages;

		var pagesPct = percent(pages, PAGE_COUNT);
		var versesPct = percent(deep, VERSE_COUNT);
		setRing(pagesRing, pagesPct);
		setRing(versesRing, versesPct);
		if (pagesPctEl) pagesPctEl.textContent = pctLabel(pagesPct);
		if (versesPctEl) versesPctEl.textContent = pctLabel(versesPct);
		if (pagesNote) pagesNote.textContent = pages + ' of 604';
		if (versesNote) versesNote.textContent = deep.toLocaleString() + ' of 6,236';
		if (pagesRing && pagesRing.ownerSVGElement)
			pagesRing.ownerSVGElement.setAttribute('aria-valuenow', pages);
		if (versesRing && versesRing.ownerSVGElement)
			versesRing.ownerSVGElement.setAttribute('aria-valuenow', deep);

		suggest(currentMap);
		renderReadout(selected);
	}

	// Theme mode (popup only): the cell fill carries the theme and the
	// border carries the reading level. The switch is remembered, so the map
	// opens the way the reader left it; the share card stays reading-only.
	// Selecting a theme in the legend highlights it temporarily: every other
	// theme's cells drop to a low opacity until the selection is cleared.
	function themeCounts()
	{
		var counts = [];
		for (var t = 0; t < themes.length; t++) counts.push(0);
		for (var i = 0; i < themeVerse.length; i++) counts[themeVerse[i]]++;
		return counts;
	}

	function setThemeFocus(id)
	{
		var next = (id === null || id === undefined) ? null : Number(id);
		if (next === themeFocus) return;
		var prev = themeFocus;
		themeFocus = next;
		if (themeCells) {
			var bulk = prev === null || next === null;
			if (bulk && grid) grid.classList.add('rg-focus-bulk');
			if (prev === null) {
				for (var t = 0; t < themeCells.length; t++) {
					if (t === next) continue;
					var arr = themeCells[t];
					for (var i = 0; i < arr.length; i++) arr[i].classList.add('rg-dim');
				}
			} else if (next === null) {
				for (var t = 0; t < themeCells.length; t++) {
					if (t === prev) continue;
					var arr = themeCells[t];
					for (var i = 0; i < arr.length; i++) arr[i].classList.remove('rg-dim');
				}
			} else {
				var prevCells = themeCells[prev];
				var nextCells = themeCells[next];
				for (var i = 0; i < prevCells.length; i++) prevCells[i].classList.add('rg-dim');
				for (var j = 0; j < nextCells.length; j++) nextCells[j].classList.remove('rg-dim');
			}
			if (bulk && grid) {
				grid.offsetHeight;
				grid.classList.remove('rg-focus-bulk');
			}
		}
		if (themeLegend) {
			themeLegend.classList.toggle('has-selection', themeFocus !== null);
			var buttons = themeLegend.querySelectorAll('.rg-theme-key');
			for (var b = 0; b < buttons.length; b++) {
				var onBtn = themeFocus !== null &&
					Number(buttons[b].getAttribute('data-theme')) === themeFocus;
				buttons[b].classList.toggle('is-selected', onBtn);
				buttons[b].setAttribute('aria-pressed', onBtn ? 'true' : 'false');
			}
		}
	}

	function clearThemeFocus()
	{
		setThemeFocus(null);
	}

	function renderThemeLegend()
	{
		if (!themeLegend || !hasThemes) return;
		var counts = themeCounts();
		// Most used themes first; the id keeps the order stable on ties.
		var order = [];
		for (var t = 0; t < themes.length; t++) order.push(t);
		order.sort(function (a, b) {
			return counts[b] - counts[a] || a - b;
		});
		themeLegend.textContent = '';
		for (var oi = 0; oi < order.length; oi++) {
			var t = order[oi];
			var item = document.createElement('button');
			item.type = 'button';
			item.className = 'rg-theme-key';
			item.setAttribute('data-theme', String(t));
			item.setAttribute('aria-pressed', 'false');
			var swatch = document.createElement('i');
			swatch.className = 'rg-theme-swatch';
			swatch.style.background = themes[t].color || '';
			swatch.setAttribute('aria-hidden', 'true');
			var label = document.createElement('span');
			label.className = 'rg-theme-name';
			label.textContent = themes[t].name;
			var num = document.createElement('b');
			num.textContent = counts[t].toLocaleString();
			item.appendChild(swatch);
			item.appendChild(label);
			item.appendChild(num);
			themeLegend.appendChild(item);
		}
		// Temporary chip that clears the theme highlight; visible only
		// while a theme is selected (the legend carries has-selection then).
		var clearBtn = document.createElement('button');
		clearBtn.type = 'button';
		clearBtn.className = 'rg-theme-clear';
		clearBtn.setAttribute('aria-label', 'Clear the theme highlight');
		clearBtn.textContent = '× Clear';
		themeLegend.appendChild(clearBtn);
	}

	// Show the loading bar, let it paint, then run the 6,236-cell repaint
	// and hide once the new frame has painted. The repaint is a heavy
	// style recalc, so running it synchronously right after nav.loading()
	// would coalesce both into one frame and the bar would never appear;
	// yielding a frame first lets it paint before the work starts.
	function withThemeSwap(fn)
	{
		var nav = window.AayatunNav;
		if (nav && nav.loading) nav.loading();
		else if (window.showLoading) window.showLoading();
		window.requestAnimationFrame(function () {
			window.setTimeout(function () {
				try {
					fn();
				} finally {
					window.requestAnimationFrame(function () {
						window.requestAnimationFrame(function () {
							if (nav && nav.done) nav.done();
							else if (window.hideLoading) window.hideLoading();
						});
					});
				}
			}, 0);
		});
	}

	function setThemes(on)
	{
		withThemeSwap(function () { applyThemeMode(on); });
	}

	// Show/hide with a gentle fade (jQuery). The hidden attribute is only
	// applied at the end of the fade-out so layoutMap() can still measure
	// the fading element.
	function showFade(el, show)
	{
		if (!el) return;
		if (show) {
			el.removeAttribute('hidden');
			jQuery(el).stop(true, true).fadeIn(180);
		} else {
			jQuery(el).stop(true, true).fadeOut(180, function () {
				el.setAttribute('hidden', '');
			});
		}
	}

	function applyThemeMode(on)
	{
		themesOn = !!on;
		// Theme mode and quiz attendance are mutually exclusive: turning
		// themes on switches the quiz map back off (the main page hides
		// its theme switch in quiz mode; the popup's switch always works).
		if (themesOn && quizOn) applyQuizMode(false);
		if (grid) grid.classList.toggle('themes-on', themesOn);
		if (readingLegend) readingLegend.classList.toggle('themes-on', themesOn);
		if (fsReadKey) fsReadKey.classList.toggle('themes-on', themesOn);
		showFade(legendPage, !themesOn);
		showFade(legendScale, !themesOn);
		showFade(legendRead, themesOn);
		showFade(legendStats, themesOn);
		if (themeSwitchInput) themeSwitchInput.checked = themesOn;
		if (themeToggle) themeToggle.classList.toggle('is-on', themesOn);
		if (fsThemesInput) fsThemesInput.checked = themesOn;
		if (fsThemes) fsThemes.classList.toggle('is-on', themesOn);
		showFade(themeLegend, themesOn);
		showFade(themeAttribution, themesOn);
		// The highlight is temporary, so leaving theme mode drops it.
		if (!themesOn) clearThemeFocus();
		try {
			localStorage.setItem('aayatun_read_map_themes_v1', themesOn ? '1' : '0');
		} catch (e) {}
		// The visited key shows only in plain reading mode.
		if (visitedKey) showFade(visitedKey, !themesOn && !quizOn);
		if (fsReadKey) showFade(fsReadKey, themesOn && !quizOn);
		if (grid && grid.getBoundingClientRect().width > 0) layoutMap();
	}

	/* Quiz-attendance mode: the takeaway twin of theme mode — the cell fill
	   carries whether the verse's quiz has been attended (bit set on round
	   completion in the quiz), the legend collapses to the two attendance
	   rows and the theme switch hides. Remembered per device, mutually
	   exclusive with theme mode. */
	function applyQuizMode(on, immediate)
	{
		quizOn = !!on;
		// Quiz mode wins: theme mode switches itself off.
		if (quizOn && themesOn) applyThemeMode(false);
		if (grid) grid.classList.toggle('quiz-on', quizOn);
		if (readingLegend) readingLegend.classList.toggle('quiz-on', quizOn);
		if (quizSwitchInput) quizSwitchInput.checked = quizOn;
		if (quizToggle) {
			quizToggle.classList.toggle('is-on', quizOn);
			quizToggle.removeAttribute('hidden');
		}
		showFade(legendUnattended, quizOn);
		showFade(legendAttended, quizOn);
		showFade(legendUnread, !quizOn);
		showFade(legendPage, !quizOn && !themesOn);
		showFade(legendScale, !quizOn && !themesOn);
		showFade(visitedKey, !quizOn && !themesOn);
		if (fsReadKey) showFade(fsReadKey, !quizOn && themesOn);
		showFade(themeToggle, !quizOn);
		if (quizOn) {
			showFade(themeLegend, false);
			showFade(themeAttribution, false);
		}
		try {
			localStorage.setItem('aayatun_quiz_attend_map_v1', quizOn ? '1' : '0');
		} catch (e) {}
		if (grid && grid.getBoundingClientRect().width > 0) layoutMap();
		if (typeof built !== 'undefined' && built) paint();
	}

	function setQuiz(on)
	{
		withThemeSwap(function () { applyQuizMode(on); });
	}

	function initQuiz()
	{
		if (!quizToggle) return;
		var saved = null;
		try { saved = localStorage.getItem('aayatun_quiz_attend_map_v1'); } catch (e) {}
		if (saved === '1') applyQuizMode(true, true);
		quizToggle.removeAttribute('hidden');
		if (quizSwitchInput) {
			quizSwitchInput.addEventListener('change', function () {
				setQuiz(quizSwitchInput.checked);
			});
		}
	}

	function initThemes()
	{
		if (!hasThemes) {
			if (themeToggle) themeToggle.hidden = true;
			if (themeLegend) themeLegend.hidden = true;
			if (themeAttribution) themeAttribution.hidden = true;
			return;
		}
		renderThemeLegend();
		var saved = null;
		try { saved = localStorage.getItem('aayatun_read_map_themes_v1'); } catch (e) {}
		applyThemeMode(saved === '1');
		if (themeToggle && themeSwitchInput) {
			showFade(themeToggle, true);
			themeSwitchInput.addEventListener('change', function () {
				setThemes(themeSwitchInput.checked);
			});
		}
		// A selected theme is a temporary highlight, not a filter: tapping a
		// legend swatch again (or switching themes off) restores every colour.
		// Theme focus uses precomputed per-theme cell lists, so the delta
		// update is immediate (same DOM in the fullscreen popup).
		if (themeLegend) {
			themeLegend.addEventListener('click', function (evt) {
				var clearBtn = evt.target && evt.target.closest
					? evt.target.closest('.rg-theme-clear') : null;
				if (clearBtn) {
					setThemeFocus(null);
					return;
				}
				var btn = evt.target && evt.target.closest
					? evt.target.closest('.rg-theme-key') : null;
				if (!btn) return;
				var id = Number(btn.getAttribute('data-theme'));
				setThemeFocus(themeFocus === id ? null : id);
			});
		}
	}

	// Box-size zoom for the grid itself: 100 %–200 % in 25 % steps, so the
	// boxes stay readable on big screens. The pitch, the rows that fit,
	// the axis ticks and the column flow all follow the zoom, and the step
	// is remembered between visits.
	var MAP_ZOOM = [100, 125, 150, 175, 200];
	var mapZoomIndex = 0;
	try {
		var storedZoom = parseInt(localStorage.getItem('aayatun_map_zoom_v1'), 10);
		if (storedZoom >= 0 && storedZoom < MAP_ZOOM.length) mapZoomIndex = storedZoom;
	} catch (e) {}

	function mapZoomFactor() { return MAP_ZOOM[mapZoomIndex] / 100; }
	function pitch() { return 13 * mapZoomFactor(); }

	var mapZoomOut = document.getElementById('map-zoom-out');
	var mapZoomIn = document.getElementById('map-zoom-in');
	var mapZoomLevel = document.getElementById('map-zoom-level');

	function paintZoom(fit)
	{
		if (grid) grid.style.setProperty('--map-zoom', String(mapZoomFactor()));
		if (mapZoomLevel) {
			mapZoomLevel.textContent = MAP_ZOOM[mapZoomIndex] + '%';
			mapZoomLevel.setAttribute('title', 'Zoom level: ' + MAP_ZOOM[mapZoomIndex] + '%');
		}
		if (mapZoomOut) mapZoomOut.disabled = mapZoomIndex === 0;
		if (mapZoomIn) mapZoomIn.disabled = mapZoomIndex === MAP_ZOOM.length - 1;
		try { localStorage.setItem('aayatun_map_zoom_v1', String(mapZoomIndex)); } catch (e) {}
		if (fit && grid && grid.getBoundingClientRect().width > 0) layoutMap();
	}

	function stepZoom(delta)
	{
		var next = mapZoomIndex + delta;
		if (next < 0 || next >= MAP_ZOOM.length) return;
		mapZoomIndex = next;
		paintZoom(true);
	}

	if (mapZoomOut) mapZoomOut.addEventListener('click', function () { stepZoom(-1); });
	if (mapZoomIn) mapZoomIn.addEventListener('click', function () { stepZoom(1); });
	paintZoom(false);

	// One way only: the map takes whatever height is left in the viewport,
	// and the resulting number of rows fixes how many columns 6,236 verses
	// need. The columns then run off to the right and only the width scrolls.
	var mapRows = 0;

	// The frame keeps a fixed height across the zoom steps; the boxes
	// rewrap inside it, so the popup itself never resizes.
	var fixedFrameH = 0;

	function layoutMap()
	{
		if (!grid || !scroll) return;
		// The fullscreen popup refits the same grid bitmap-style to one
		// screen; the main one-way scroll fit doesn't apply there.
		if (fsOpen) {
			layoutFullscreen();
			// Theme/quiz switches fade the legend in or out; re-fit
			// once the fade settles.
			window.setTimeout(layoutFullscreen, 240);
			return;
		}
		var top = scroll.getBoundingClientRect().top;
		var zoom = mapZoomFactor();
		// Leave room for the page ticks, the reading legend, the theme
		// legend and the attribution line (when themes are on), the
		// native horizontal scrollbar and the frame padding, so the whole
		// map block fits without scrolling.
		var reserved = 96;
		if (themeLegend && !themeLegend.hidden) reserved += themeLegend.offsetHeight;
		if (themeAttribution && !themeAttribution.hidden) reserved += themeAttribution.offsetHeight;
		if (!fixedFrameH) {
			var avail = window.innerHeight - top - reserved;
			avail = Math.max(126,
				Math.min(avail, Math.round(window.innerHeight * 0.7)));
			fixedFrameH = avail;
		}
		// Don't force a minimum that the fixed frame cannot hold — a
		// 200 % zoom at a short window can only fit ~10 rows, and forcing
		// 12 clipped the bottom rows under the frame.
		// 26 = axis (18px) + scroll padding (8px). 17 ~= native horizontal
		// scrollbar height (classic desktop); keeps it from overlapping cells.
		var rows = Math.max(4, Math.floor((fixedFrameH - 43 + 3 * zoom) / pitch()));
		mapRows = rows;
		grid.style.setProperty('--map-rows', String(rows));
		scroll.style.height = fixedFrameH + 'px';
		renderAxis();
		// Zoom rewraps the columns, so the bar width and position must
		// follow (zoom changes grid width without any scroll event).
		syncX();
	}

	// Sparse page ticks over the columns: one label where each 50th printed
	// page begins, plus the first, dropped when it would crowd the previous
	// one. They live in the scroller, so they pan with the verses.
	function renderAxis()
	{
		if (!axis || !mapRows || !hasPageMap || !built) return;
		var cells = grid.childElementCount;
		if (!cells) return;
		var width = Math.ceil(cells / mapRows) * pitch();
		axis.style.width = width + 'px';

		while (axis.firstChild) axis.removeChild(axis.firstChild);
		var lastX = -1000;
		var last = null;
		for (var page = 0; page < PAGE_COUNT; page++) {
			var no = page + 1;
			if (no !== 1 && no % 50 !== 0) continue;
			var verse = bounds[page];
			if (!(verse >= 0) || verse >= VERSE_COUNT) continue;
			var x = Math.floor((verse + breakBefore[verse]) / mapRows) * pitch();
			if (x - lastX < 90) continue;
			var tick = document.createElement('span');
			tick.style.left = x + 'px';
			tick.textContent = 'Page ' + no;
			axis.appendChild(tick);
			// The final label may not fit inside the strip; pull it back so it
			// stays whole instead of being clipped by the edge.
			var over = x + tick.offsetWidth - width;
			if (over > 0 && x - over - lastX >= 90) {
				tick.style.left = (x - over) + 'px';
			}
			lastX = tick.offsetLeft;
			last = tick;
		}
		if (last && last.offsetLeft + last.offsetWidth > width) {
			axis.removeChild(last);
		}
	}

	// The scrollbar mirrors the map position and is its only visible scroll
	// affordance: the native one is hidden because phones never show it.
	function syncX()
	{
		if (fsOpen) return;
		if (!scroll || !xBar || !xThumb) return;
		var max = Math.max(0, scroll.scrollWidth - scroll.clientWidth);
		if (max <= 1) {
			xBar.hidden = true;
			return;
		}
		xBar.hidden = false;
		var track = xBar.clientWidth;
		var w = Math.max(40,
			Math.round(track * scroll.clientWidth / scroll.scrollWidth));
		xThumb.style.width = w + 'px';
		xThumb.style.transform = 'translateX(' +
			Math.round(Math.max(1, track - w) * (scroll.scrollLeft / max)) + 'px)';
		xBar.setAttribute('aria-valuenow',
			String(Math.round((scroll.scrollLeft / max) * 100)));
	}

	// The map always opens at its start (Al-Fatihah at the top left), so the
	// scrollbar thumb begins at the left edge and the map reads forwards.

	if (xBar && xThumb && scroll) {
		// Drag the thumb, or click the track to jump there.
		var dragging = false;
		var dragX = 0;
		var dragLeft = 0;

		function barJump(evt)
		{
			var rect = xBar.getBoundingClientRect();
			var span = Math.max(1, rect.width - xThumb.offsetWidth);
			var max = Math.max(0, scroll.scrollWidth - scroll.clientWidth);
			scroll.scrollLeft = Math.max(0, Math.min(max,
				(evt.clientX - rect.left - xThumb.offsetWidth / 2) / span * max));
			syncX();
		}

		xBar.addEventListener('pointerdown', function (evt) {
			if (evt.button !== undefined && evt.button !== 0) return;
			if (evt.target !== xThumb) {
				barJump(evt);
				return;
			}
			dragging = true;
			dragX = evt.clientX;
			dragLeft = scroll.scrollLeft;
			xBar.setPointerCapture(evt.pointerId);
			evt.preventDefault();
		});

		xBar.addEventListener('pointermove', function (evt) {
			if (!dragging) return;
			var span = Math.max(1, xBar.clientWidth - xThumb.offsetWidth);
			var max = scroll.scrollWidth - scroll.clientWidth;
			scroll.scrollLeft = dragLeft + (evt.clientX - dragX) * (max / span);
		});

		function endDrag(evt)
		{
			dragging = false;
			if (xBar.hasPointerCapture && xBar.hasPointerCapture(evt.pointerId)) {
				xBar.releasePointerCapture(evt.pointerId);
			}
		}
		xBar.addEventListener('pointerup', endDrag);
		xBar.addEventListener('pointercancel', endDrag);

		xBar.addEventListener('keydown', function (evt) {
			var max = Math.max(0, scroll.scrollWidth - scroll.clientWidth);
			var step = Math.max(80, scroll.clientWidth * 0.8);
			if (evt.key === 'ArrowRight') scroll.scrollLeft += step;
			else if (evt.key === 'ArrowLeft') scroll.scrollLeft -= step;
			else if (evt.key === 'Home') scroll.scrollLeft = 0;
			else if (evt.key === 'End') scroll.scrollLeft = max;
			else return;
			evt.preventDefault();
		});

		scroll.addEventListener('scroll', syncX, { passive: true });
		window.addEventListener('resize', function () {
			fixedFrameH = 0;
			layoutMap();
			syncX();
		});
	}

	// Fullscreen overview mode: the same grid, bitmap-fitted to one screen
	// inside the #map-fullscreen-modal popup. Opened by the fullscreen
	// button next to the zoom stepper. The grid goes inert (viewing only);
	// the two switches and the theme legend move into the popup so their
	// state stays shared with the main page.
	var fsOpen = false;
	var fsMoved = [];
	var fsModalEl = document.getElementById('map-fullscreen-modal');
	var fsStage = document.getElementById('map-fs-stage');
	var fsLegendRow = document.getElementById('map-fs-legend-row');
	var fullscreenBtn = document.getElementById('map-fullscreen');
	var fsKey = document.getElementById('map-fs-key');

	// Fit the whole map (verses + surah breaks) into one screen with no
	// scroll and no gap: square whole-pixel cells in the same column-major
	// flow. Largest whole-pixel cell that fits, capped so 4K screens don't
	// inflate the squares absurdly; anything smaller than 1 px clips.
	function layoutFullscreen()
	{
		if (!grid || !fsStage) return;
		// The map is a 10:6 landscape rectangle filling the popup's inner
		// width; height follows the 10:6 ratio. Fractional cells, no gap.
		var mapW = Math.max(150, Math.min(
			Math.min(window.innerWidth * 0.94, 440) - 40,
			(window.innerHeight - 260) * 10 / 6
		));
		var mapH = Math.round(mapW * 6 / 10);
		fsStage.style.height = (mapH + 26) + 'px';
		var N = grid.childElementCount || (VERSE_COUNT + 113);
		var rows = Math.ceil(Math.sqrt(N * 6 / 10));
		var cols = Math.ceil(N / rows);
		var cell = mapW / cols;
		grid.style.setProperty('--map-cell', cell + 'px');
		grid.style.setProperty('--map-rows', String(rows));
	}

	function fsRememberMove(node, target, before)
	{
		if (!node || !target) return;
		fsMoved.push({ node: node, parent: node.parentNode, next: node.nextSibling });
		if (before) target.insertBefore(node, before);
		else target.appendChild(node);
	}

	function fsRestoreMoved()
	{
		for (var i = fsMoved.length - 1; i >= 0; i--) {
			var m = fsMoved[i];
			if (m.next && m.next.parentNode === m.parent) {
				m.parent.insertBefore(m.node, m.next);
			} else {
				m.parent.appendChild(m.node);
			}
		}
		fsMoved = [];
	}

	// The popup initializes itself on first open (Fomantic attaches its
	// listeners in the settings call); doing it lazily keeps the button
	// working even when jQuery is not ready yet at script-eval time.
	var fsModalInited = false;

	function openFullscreen()
	{
		if (!fsModalEl || !fsStage || !grid || !scroll) return;
		if (!built) { build(); paint(); }
		fsMoved = [];
		fsRememberMove(scroll, fsStage);
		// Attribution stands in for the visited-verse key on the toggle's
		// line; pills wrap full-width below it.
		if (themeAttribution && fsLegendRow) fsRememberMove(themeAttribution, fsLegendRow, fsThemes);
		if (themeLegend && fsLegendRow) fsRememberMove(themeLegend, fsLegendRow);
		// The popup keeps its own theme switch; the quiz knob stays on the
		// main page. The attendance chips travel along so the reserved key
		// row shows something meaningful in quiz mode.
		if (fsKey) {
			if (legendUnattended) fsRememberMove(legendUnattended, fsKey);
			if (legendAttended) fsRememberMove(legendAttended, fsKey);
		}
		if (xBar) xBar.hidden = true;
		grid.classList.add('is-fs');
		fsOpen = true;
		if (!fsModalInited && window.jQuery) {
			window.jQuery(fsModalEl).modal({
				closable: true,
				onVisible: function () {
					layoutFullscreen();
					// Remove focus from the theme toggle when the fullscreen popup opens.
					if (fsThemesInput) { try { fsThemesInput.blur(); } catch (e) {} }
					// Close instantly instead of the default scale-out;
					// the show animation is kept.
					window.jQuery(fsModalEl).modal('setting', 'duration', 0);
				},
				onHidden: closeFullscreen
			});
			fsModalInited = true;
		}
		if (window.jQuery && fsModalInited) window.jQuery(fsModalEl).modal('show');
		// Fomantic sets display before the transition starts, so a double
		// rAF is enough for the first fit even before onVisible fires.
		window.requestAnimationFrame(function () {
			window.requestAnimationFrame(layoutFullscreen);
		});
	}

	function closeFullscreen()
	{
		fsOpen = false;
		if (grid) grid.classList.remove('is-fs');
		fsRestoreMoved();
		if (xBar) xBar.hidden = false;
		// The main one-way scroll fit owns the layout again.
		fixedFrameH = 0;
		layoutMap();
		syncX();
	}

	if (fullscreenBtn) {
		fullscreenBtn.addEventListener('click', openFullscreen);
	}
	if (fsThemesInput) {
		fsThemesInput.addEventListener('change', function () {
			setThemes(fsThemesInput.checked);
		});
	}

	// Walk forward from the last read verse (wrapping), preferring the first
	// white verse; when every verse is coloured, fall back to page-only, then
	// to any opened verse.
	function suggest(m)
	{
		var start = m && m.last >= 0 ? m.last : -1;
		function nearest(match)
		{
			for (var n = 1; n <= VERSE_COUNT; n++) {
				var i = (start + n) % VERSE_COUNT;
				if (match(stateOf(m, i))) return i;
			}
			return -1;
		}

		var idx = nearest(function (st) { return st === 0; });
		var kind = 'none';
		if (idx < 0) {
			idx = nearest(function (st) { return st === 1; });
			kind = 'light';
		}
		if (idx < 0) {
			idx = nearest(function (st) { return st > 1; });
			kind = 'deep';
		}

		fadeSwap(nextBox, function () {
			nextBox.textContent = '';
			if (idx < 0) return;

			var loc = locate(idx);
			var label = loc.s.name + ' ' + loc.s.no + ':' + loc.verse;
			var prefix = kind === 'none' ? 'Suggested next unread: '
				: kind === 'light' ? 'Suggested next to study: ' : 'All verses opened — revisit ';
			var a = document.createElement('a');
			a.href = '/' + loc.s.no + '/' + loc.verse;
			a.textContent = label;
			nextBox.appendChild(document.createTextNode(prefix));
			nextBox.appendChild(a);
			if (kind === 'light') {
				nextBox.appendChild(document.createTextNode(' (seen on a visited page)'));
			}
		});
	}

	function renderReadout(i)
	{
		if (!openLink || !hint) return;
		if (!(i >= 0) || i >= VERSE_COUNT) {
			showFade(openLink, false);
			showFade(hint, true);
			return;
		}
		var loc = locate(i);
		var state = stateOf(currentMap, i);
		// The selected-verse card mirrors the map: surah, verse and the
		// verse's theme, then the reading state.
		openLink.textContent = '';
		if (hasThemes && themes[themeVerse[i]]) {
			var t = themes[themeVerse[i]];
			var chip = document.createElement('i');
			chip.className = 'reading-map-theme-chip';
			chip.style.background = t.color || '';
			chip.setAttribute('aria-hidden', 'true');
			openLink.appendChild(chip);
			var tname = document.createElement('span');
			tname.className = 'reading-map-theme-chip-name';
			tname.textContent = t.name + ' · ';
			openLink.appendChild(tname);
		}
		openLink.appendChild(document.createTextNode(
			loc.s.name + ' ' + loc.s.no + ':' + loc.verse +
			(state === 0 ? ' — Unread'
				: state === 1 ? ' — seen on page'
				: state === 2 ? ' — opened once'
				: state === 3 ? ' — opened twice'
				: ' — opened 3+ times')));
		openLink.href = '/' + loc.s.no + '/' + loc.verse;
		showFade(openLink, true);
		showFade(hint, false);
	}

	function syncVerseNav()
	{
		var has = selected >= 0;
		if (verseNav) showFade(verseNav, has);
		if (has && versePrev && verseNext) {
			versePrev.disabled = selected <= 0;
			verseNext.disabled = selected >= VERSE_COUNT - 1;
		}
	}

	function scrollSelectedIntoView()
	{
		if (selected < 0 || !scroll) return;
		var cell = grid.querySelector('.rg-cell[data-i="' + selected + '"]');
		if (!cell) return;
		var left = cell.offsetLeft;
		var right = left + cell.offsetWidth;
		var viewL = scroll.scrollLeft;
		var viewR = viewL + scroll.clientWidth;
		if (left >= viewL + 8 && right <= viewR - 8) return;
		var target = left - Math.max(0, (scroll.clientWidth - cell.offsetWidth) / 2);
		scroll.scrollLeft = Math.max(0, target);
		syncX();
	}

	function selectAt(i)
	{
		if (!(i >= 0) || i >= VERSE_COUNT) return;
		if (selected >= 0) {
			var prev = grid.querySelector('.rg-cell.is-selected');
			if (prev) prev.classList.remove('is-selected');
		}
		selected = i;
		var node = grid.querySelector('.rg-cell[data-i="' + i + '"]');
		if (node) node.classList.add('is-selected');
		renderReadout(i);
		showTranslation(i);
		syncVerseNav();
		scrollSelectedIntoView();
	}

	function cellOf(evt)
	{
		var node = evt.target;
		while (node && node !== grid && !(node.getAttribute && node.getAttribute('data-i'))) {
			node = node.parentNode;
		}
		return (node && node !== grid) ? node : null;
	}

	function hoverCell(evt)
	{
		// Touch has no hover: a tap goes straight to the click selection.
		if (evt.pointerType && evt.pointerType !== 'mouse') return;
		var node = cellOf(evt);
		renderReadout(node ? +node.getAttribute('data-i') : selected);
	}

	function selectCell(evt)
	{
		var node = cellOf(evt);
		if (!node) return;
		selectAt(+node.getAttribute('data-i'));
	}

	function leaveGrid(evt)
	{
		if (evt.pointerType && evt.pointerType !== 'mouse') return;
		renderReadout(selected);
	}

	grid.addEventListener('pointermove', hoverCell);
	grid.addEventListener('click', selectCell);
	grid.addEventListener('pointerleave', leaveGrid);

	if (versePrev) versePrev.addEventListener('click', function () {
		if (selected > 0) selectAt(selected - 1);
	});
	if (verseNext) verseNext.addEventListener('click', function () {
		if (selected < VERSE_COUNT - 1) selectAt(selected + 1);
	});


	// Clicking anywhere outside the map itself (the readout cards, the
	// legend, the page or the dimmer) drops the selection, so the readout
	// returns to its hint and no square stays highlighted.
	document.addEventListener('click', function (evt) {
		if (selected < 0 || grid.contains(evt.target)) return;
		// Clicks anywhere inside the lead tile (readout, translation
		// expander, prev/next buttons) must not clear the selection.
		var inside = evt.target && evt.target.closest
			? evt.target.closest('.reading-map-card-lead') : null;
		if (inside) return;
		selected = -1;
		var prev = grid.querySelector('.rg-cell.is-selected');
		if (prev) prev.classList.remove('is-selected');
		renderReadout(-1);
		hideTranslation();
		syncVerseNav();
	});

	// 0 = not yet, 1 = seen on a visited page, 2..4 = verse opened 1x/2x/3+x.
	// The share card draws from this array so it never re-derives the bitsets.
	// stateHash signs the positions too, so the cached share card is thrown
	// away when a different verse is read rather than only when a count moves.
	var stateHash = 0;

	function mapStates()
	{
		var out = new Uint8Array(VERSE_COUNT);
		var hash = 0;
		for (var i = 0; i < VERSE_COUNT; i++) {
			var state = stateOf(currentMap, i);
			out[i] = state;
			hash = (hash * 31 + state * (i + 1)) | 0;
		}
		stateHash = hash;
		return out;
	}

	function shareData()
	{
		return {
			deep: stats.deep, pages: stats.pages,
			states: mapStates(), hash: stateHash, starts: surahStart
		};
	}

	// Draw and encode the share card off the tap path: the tap itself only
	// has to open the share sheet.
	function warmShare()
	{
		if (window.AayatunShare && window.AayatunShare.warmMapShare) {
			window.AayatunShare.warmMapShare(shareData());
		}
	}

	function shareMap()
	{
		if (window.AayatunShare && window.AayatunShare.shareMap) {
			window.AayatunShare.shareMap(shareData(), shareBtn);
		}
	}

	if (shareBtn) {
		shareBtn.addEventListener('click', function (evt) {
			evt.preventDefault();
			shareMap();
		});
	}

	function refresh()
	{
		selected = -1;
		hideTranslation();
		syncVerseNav();
		paint();
		window.setTimeout(warmShare, 400);
	}

	window.AayatunReadingMap = {
		states: mapStates,
		shareData: shareData,
		share: shareMap,
		refresh: refresh,
		clearThemeFocus: clearThemeFocus
	};

	// Building all 6,236 cells blocks the main thread, so the first build
	// shows the site's loading bar. Let it paint before the build starts.
	function openMap()
	{
		var nav = window.AayatunNav;
		if (built) return;
		if (nav && nav.loading) nav.loading();

		function done() {
			if (nav && nav.done) nav.done();
			else if (window.hideLoading) window.hideLoading();
		}

		window.requestAnimationFrame(function () {
			window.setTimeout(function () {
				if (!built) build();
				paint();
				window.requestAnimationFrame(function () {
					layoutMap();
					scroll.scrollLeft = 0;
					syncX();
					done();
				});
				// Re-fit once layout has settled.
				window.setTimeout(function () {
					layoutMap();
					syncX();
				}, 200);
				// Let the page settle before the card is drawn.
				window.setTimeout(warmShare, 450);
			}, 0);
		});
	}

	// The standalone /map page builds itself on load.
	if (window.AAYATUN_MAP_INPAGE) openMap();
})();
