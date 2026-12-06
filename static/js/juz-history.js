/*
 * Daily Juz history section on the Quran Exploration Map.
 * Shows last 7 days as circular progress rings and a 365-day heatmap.
 * Depends on window.AayatunJuz (from juz-tracker.js) and
 * window.AAYATUN_JUZ_PAGES.
 */
(function () {
	'use strict';

	function q(id) { return document.getElementById(id); }

	function escapeHtml(s) {
		return String(s).replace(/[&<>"']/g, function (c) {
			return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
		});
	}

	function dayShiftMs() {
		if (!window.AayatunJuz || !window.AayatunJuz.today) return 0;
		var t = window.AayatunJuz.today();
		return (t && t.afterMaghrib) ? 0 : 86400000;
	}

	function dateForOffset(daysAgo) {
		return new Date(Date.now() - dayShiftMs() - daysAgo * 86400000);
	}

	function shortWeekday(daysAgo) {
		return dateForOffset(daysAgo).toLocaleDateString(undefined, { weekday: 'short' });
	}

	function fullDate(daysAgo) {
		return dateForOffset(daysAgo).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
	}

	var HIJRI_MONTHS_SHORT = ['Muh', 'Saf', 'Rab I', 'Rab II', 'Jum I', 'Jum II', 'Raj', 'Sha', 'Ram', 'Shaw', 'Dhu Q', 'Dhu H'];

	function hijriLabel(key) {
		key = parseInt(key, 10);
		if (!key) return '';
		var d = key % 100;
		var m = Math.floor((key % 10000) / 100);
		var name = HIJRI_MONTHS_SHORT[m - 1] || '';
		return name ? (name + ' ' + d) : String(d);
	}

	function ringSvg(count, total) {
		var c = 2 * Math.PI * 16;
		var pct = total > 0 ? Math.max(0, Math.min(1, count / total)) : 0;
		var off = c * (1 - pct);
		var label = total > 0 ? (count + '/' + total) : '0/0';
		return '<div class="juz-day-ring">' +
			'<svg viewBox="0 0 40 40" width="40" height="40" focusable="false" aria-hidden="true">' +
			'<circle class="juz-day-track" cx="20" cy="20" r="16" fill="none" stroke-width="4"></circle>' +
			'<circle class="juz-day-bar" cx="20" cy="20" r="16" fill="none" stroke-width="4" stroke-linecap="round"' +
			' stroke-dasharray="' + c.toFixed(2) + '" stroke-dashoffset="' + off.toFixed(2) + '"></circle>' +
			'</svg>' +
			'<span class="juz-day-pct">' + escapeHtml(label) + '</span>' +
			'</div>';
	}

	function renderWeek() {
		var week = q('juz-week');
		if (!week || !window.AayatunJuz) return;
		var todayInfo = window.AayatunJuz.today();
		var todayKey = String(todayInfo && todayInfo.key || '');
		// Keep weekday labels aligned with the Islamic day boundary (Maghrib),
		// not Gregorian midnight.
		var dayShift = (todayInfo && todayInfo.afterMaghrib) ? 0 : 86400000;
		var html = '';
		for (var i = 6; i >= 0; i--) {
			var info = window.AayatunJuz.infoForMs(Date.now() - i * 86400000);
			var count = info ? (+info.count || 0) : 0;
			var total = info ? (+info.total || 0) : 0;
			var juz = info ? info.juz : 0;
			var key = info ? String(info.key) : '';
			var isToday = key && key === todayKey;
			var complete = total > 0 && count >= total;
			var labelDate = new Date(Date.now() - dayShift - i * 86400000);
			var weekday = (i === 0) ? 'Today' : (i === 1 ? 'Yesterday' : labelDate.toLocaleDateString(undefined, { weekday: 'short' }));
			var title = labelDate.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) +
				(juz ? ' — Juz ' + juz : '') + ': ' + count + '/' + (total || '?') + ' pages';
			html += '<div class="juz-day' + (isToday ? ' is-today' : '') + (complete ? ' is-complete' : '') + '" title="' + escapeHtml(title) + '">' +
				'<div class="juz-day-juz">' + (juz ? ('Juz ' + juz) : '') + '</div>' +
				ringSvg(count, total) +
				'<div class="juz-day-name">' + escapeHtml(weekday) + '</div>' +
				'</div>';
		}
		week.innerHTML = html;
	}

	function levelFor(count, total) {
		if (!(total > 0) || !(count > 0)) return 0;
		if (count >= total) return 4;
		var r = count / total;
		if (r >= 0.75) return 3;
		if (r >= 0.4) return 2;
		return 1;
	}

	function renderHeat() {
		var grid = q('juz-heat-grid');
		var months = q('juz-heat-months');
		if (!grid || !months || !window.AayatunJuz) return;
		grid.replaceChildren();
		months.replaceChildren();

		var days = 365;
		var today = new Date();
		var startOffset = -(today.getDay() + (52 * 7));
		// Align to cover 365 days ending today.
		startOffset = -(364 + today.getDay());
		var totalCells = -startOffset + 1;
		var weeks = Math.ceil(totalCells / 7);
		grid.style.setProperty('--juz-weeks', String(weeks));
		months.style.setProperty('--juz-weeks', String(weeks));

		var todayKey = String(window.AayatunJuz.today().key || '');
		var labels = [];
		for (var i = 0; i < totalCells; i++) {
			var offsetDays = startOffset + i;
			var ago = -offsetDays;
			var cell = document.createElement('div');
			cell.className = 'juz-heat-cell';
			if (offsetDays > 0) {
				cell.classList.add('future');
				grid.appendChild(cell);
				continue;
			}
			var info = window.AayatunJuz.infoForMs(Date.now() - ago * 86400000);
			var count = info ? (+info.count || 0) : 0;
			var total = info ? (+info.total || 0) : 0;
			var juz = info ? info.juz : 0;
			var key = info ? String(info.key) : '';
			var level = levelFor(count, total);
			cell.dataset.l = String(level);
			cell.dataset.key = key;
			cell.dataset.ago = String(ago);
			cell.dataset.count = String(count);
			cell.dataset.total = String(total);
			cell.dataset.juz = String(juz);
			if (key && key === todayKey) cell.classList.add('today');
			var d = dateForOffset(ago);
			cell.title = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) +
				(juz ? ' — Juz ' + juz : '') + ': ' + count + '/' + (total || '?') + ' pages';
			grid.appendChild(cell);

			var weekIndex = Math.floor(i / 7);
			if (d.getDate() === 1) labels.push({ w: weekIndex, text: d.toLocaleDateString(undefined, { month: 'short' }) });
		}

		// Month labels (avoid crowding).
		var lastW = -3;
		labels.forEach(function (m) {
			if (m.w - lastW < 3) return;
			lastW = m.w;
			var sp = document.createElement('span');
			sp.textContent = m.text;
			sp.style.gridColumn = String(m.w + 1);
			months.appendChild(sp);
		});

		syncFooterWidth();
	}

	function wireHeat() {
		var grid = q('juz-heat-grid');
		var readout = q('juz-heat-readout');
		if (!grid) return;
		grid.addEventListener('click', function (e) {
			var cell = e.target.closest('.juz-heat-cell');
			if (!cell || !cell.dataset || !cell.dataset.key) return;
			var prev = grid.querySelector('.sel');
			if (prev) prev.classList.remove('sel');
			cell.classList.add('sel');
			if (readout) {
				var ago = +(cell.dataset.ago || 0);
				var d = dateForOffset(ago);
				var name = d.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' });
				readout.textContent = name + ' — Juz ' + (cell.dataset.juz || '?') + ': ' + (cell.dataset.count || '0') + '/' + (cell.dataset.total || '?') + ' pages read';
			}
		});
		document.addEventListener('click', function (e) {
			if (grid.contains(e.target)) return;
			var sel = grid.querySelector('.sel');
			if (!sel) return;
			sel.classList.remove('sel');
			if (readout) readout.textContent = 'Tap a day for details.';
		});
	}

	function renderAction() {
		var sub = q('juz-history-sub');
		if (!sub || !window.AayatunJuz) return;
		var info = window.AayatunJuz.today();
		if (!info || !info.start) return;
		var href = window.AayatunJuz.resumeHref(info);
		var count = +info.count || 0;
		var total = +info.total || 0;
		var linkText;
		if (!info.state) {
			linkText = 'Start Juz ' + info.juz;
		} else if (count >= total && total > 0) {
			linkText = 'Revisit Juz ' + info.juz;
		} else {
			linkText = 'Resume Juz ' + info.juz;
		}
		sub.innerHTML = 'Follows the Hijri calendar. ' + count + ' of ' + total + ' pages read today. <a href="' + escapeHtml(href) + '">' + escapeHtml(linkText) + '</a>';
	}

	function syncFooterWidth() {
		var footer = q('juz-heat-footer');
		var row = q('juz-heat-grid');
		if (!footer || !row) return;
		var r = row.closest('.juz-heat-row');
		if (!r) return;
		footer.style.width = r.offsetWidth + 'px';
		footer.style.maxWidth = '100%';
	}

	function scrollHeatToEnd() {
		var heat = q('juz-history-heat');
		var scroll = heat ? heat.querySelector('.juz-heat-scroll') : null;
		if (!scroll) return;
		scroll.scrollLeft = scroll.scrollWidth;
	}

	function renderPlot() {
		var svg = q('juz-plot-svg');
		var readout = q('juz-plot-readout');
		if (!svg || !window.AayatunJuz) return;
		while (svg.firstChild) svg.removeChild(svg.firstChild);

		// Up to 365 days, but start at the first recorded day.
		var maxDays = 365;
		var all = [];
		var todayInfo = window.AayatunJuz.today();
		var dayShift = (todayInfo && todayInfo.afterMaghrib) ? 0 : 86400000;
		for (var i = maxDays - 1; i >= 0; i--) {
			var info = window.AayatunJuz.infoForMs(Date.now() - i * 86400000);
			var count = info ? (+info.count || 0) : 0;
			var total = info ? (+info.total || 0) : 20;
			var juz = info ? info.juz : 0;
			var d = new Date(Date.now() - dayShift - i * 86400000);
			all.push({ ago: i, count: count, total: total, juz: juz, date: d, has: count > 0 });
		}
		var start = 0;
		var hasAny = false;
		for (var s = 0; s < all.length; s++) { if (all[s].has) { start = s; hasAny = true; break; } }
		// No history yet: show last 14 days so the plot isn't empty.
		var points = hasAny ? all.slice(start) : all.slice(all.length - 14);
		var days = points.length;
		if (days < 2) {
			points = all.slice(Math.max(0, all.length - 7));
			days = points.length;
		}
		for (var p = 0; p < points.length; p++) points[p].i = p;

		var titleEl = q('juz-plot-title');
		if (titleEl) {
			if (!hasAny) {
				titleEl.textContent = 'Last 14 days';
			} else {
				var startDate = points[0].date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
				titleEl.textContent = 'Since ' + startDate;
			}
		}

		var NS = 'http://www.w3.org/2000/svg';
		var rect = svg.getBoundingClientRect();
		var W = Math.max(320, Math.round(rect.width || 720));
		var H = Math.max(140, Math.round(rect.height || 220));
		svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
		svg.setAttribute('preserveAspectRatio', 'none');
		var L = 36, R = 14, T = 16, B = 34;
		var maxY = 0;
		for (var m = 0; m < points.length; m++) if (points[m].count > maxY) maxY = points[m].count;
		maxY = Math.max(5, Math.ceil(maxY / 5) * 5);
		var X = function (idx) { return L + idx / (days - 1) * (W - L - R); };
		var Y = function (v) { return T + (maxY - v) / maxY * (H - T - B); };
		function add(tag, attrs, text) {
			var el = document.createElementNS(NS, tag);
			for (var k in attrs) el.setAttribute(k, String(attrs[k]));
			if (text !== undefined) el.textContent = text;
			svg.appendChild(el);
			return el;
		}

		for (var g = 0; g <= 4; g++) {
			var v = Math.round(maxY * g / 4);
			var y = Y(v);
			add('line', { x1: L, x2: W - R, y1: y, y2: y, 'class': 'juz-plot-grid' });
			add('text', { x: 2, y: y + 4, 'class': 'juz-plot-label' }, String(v));
		}

		var coords = points.map(function (p) { return [X(p.i), Y(p.count)]; });
		var path = coords.map(function (xy, idx) { return (idx ? 'L' : 'M') + xy[0].toFixed(1) + ' ' + xy[1].toFixed(1); }).join(' ');
		add('path', { d: path + ' L' + X(days - 1).toFixed(1) + ' ' + (H - B).toFixed(1) + ' L' + L.toFixed(1) + ' ' + (H - B).toFixed(1) + ' Z', 'class': 'juz-plot-area' });
		add('path', { d: path, 'class': 'juz-plot-line' });

		// X labels: sparse for long ranges, denser for short ones.
		var step = days > 120 ? 30 : (days > 45 ? 14 : (days > 20 ? 7 : 5));
		for (var t = 0; t < days - 2; t += step) {
			var p0 = points[t];
			var lab = p0.date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
			add('text', { x: X(t), y: H - 8, 'text-anchor': t === 0 ? 'start' : 'middle', 'class': 'juz-plot-x' }, lab);
		}
		add('text', { x: X(days - 1), y: H - 8, 'text-anchor': 'end', 'class': 'juz-plot-x' }, 'Today');

		// Small dots (sparse) and interactive marker.
		points.forEach(function (p, idx) {
			if (idx % 5 !== 0 && idx !== days - 1) return;
			add('circle', { cx: X(p.i).toFixed(1), cy: Y(p.count).toFixed(1), r: 3.2, 'class': 'juz-plot-dot' + (p.ago === 0 ? ' is-today' : '') });
		});

		var marker = add('line', { x1: 0, x2: 0, y1: T, y2: H - B, 'class': 'juz-plot-marker' });
		var focusDot = add('circle', { cx: 0, cy: 0, r: 5, 'class': 'juz-plot-dot is-today' });

		function select(idx) {
			idx = Math.max(0, Math.min(days - 1, idx));
			var p = points[idx];
			var x = X(p.i);
			marker.setAttribute('x1', x.toFixed(1));
			marker.setAttribute('x2', x.toFixed(1));
			focusDot.setAttribute('cx', x.toFixed(1));
			focusDot.setAttribute('cy', Y(p.count).toFixed(1));
			if (readout) {
				var name = p.date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
				readout.textContent = name + ' — Juz ' + (p.juz || '?') + ': ' + p.count + '/' + (p.total || '?') + ' pages read';
			}
		}

		function pick(evt) {
			var rect = svg.getBoundingClientRect();
			if (!rect.width) return;
			var px = (evt.clientX - rect.left) / rect.width * W;
			var idx = Math.round((px - L) / (W - L - R) * (days - 1));
			select(idx);
		}

		svg.addEventListener('mousemove', pick);
		svg.addEventListener('click', pick);
		svg.addEventListener('touchmove', function (e) {
			if (e.touches && e.touches[0]) { pick(e.touches[0]); }
		}, { passive: true });
		svg.addEventListener('mouseleave', function () { select(days - 1); });

		select(days - 1);
	}

	function init() {
		if (!q('juz-history-card')) return;
		if (!window.AayatunJuz || !Array.isArray(window.AAYATUN_JUZ_PAGES)) return;
		renderWeek();
		renderAction();
		renderPlot();
		window.addEventListener('resize', function () { renderPlot(); });
		/*
		// Juz heatmap (365-day) — commented out in favor of the plot.
		// To re-enable: restore the heatmap markup in templates/map.html
		// and swap renderPlot() for the lines below.
		renderHeat();
		wireHeat();
		syncFooterWidth();
		scrollHeatToEnd();
		window.addEventListener('resize', syncFooterWidth);
		*/
	}

	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', init);
	} else {
		init();
	}
})();
