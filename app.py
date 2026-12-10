from flask import Flask, render_template, send_from_directory
from werkzeug.exceptions import abort
import pandas as pd
import library as lib
import random
import ast
import gzip
import hmac
import json
import os
import secrets
import time
from functools import lru_cache
from datetime import datetime
from urllib.parse import urlparse
from flask import request, redirect, session, jsonify, make_response, url_for
import re
import searchtool as st
from features import meaning_search

@lru_cache(maxsize=1)
def getVerseMaps():
	x = pd.read_json('db/quran_stat.json')
	return tuple({'surah': i, 'verse_count': j, 'surah_no': k} for i, j, k in zip(list(x['Surah']), list(x['Verses']), range(1, 115)))

def getRukuList():
	with open('db/ruku_index.txt') as f:
		return ast.literal_eval(f.read())

RUKU_LIST = getRukuList()

app = Flask(__name__)
meaning_search.register(app)

# Session signing key for the nav API token. Prefer an env var; otherwise keep
# a generated key in a gitignored file so sessions survive reloads/restarts and
# stay valid across the workers on one host.
def load_secret_key():
	key = os.environ.get('AAYATUN_SECRET_KEY')
	if key:
		return key
	path = 'db/.secret_key'
	# Several workers may start at once: create the file atomically, then let
	# the losers read the winner's key instead of generating a different one.
	for _ in range(10):
		try:
			with open(path) as f:
				key = f.read().strip()
			if key:
				return key
		except OSError:
			pass
		try:
			fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
		except FileExistsError:
			time.sleep(0.05)
			continue
		except OSError:
			break
		key = secrets.token_hex(32)
		with os.fdopen(fd, 'w') as f:
			f.write(key)
		return key
	try:
		with open(path) as f:
			key = f.read().strip()
		if key:
			return key
	except OSError:
		pass
	# Read-only deploy without AAYATUN_SECRET_KEY set: sessions will not be
	# shared between workers, but the page still works via full navigations.
	return secrets.token_hex(32)

app.secret_key = load_secret_key()
app.config.update(
	SESSION_COOKIE_HTTPONLY=True,
	SESSION_COOKIE_SAMESITE='Lax',
	# Set AAYATUN_HTTPS=1 in production so the cookie is only sent over TLS.
	SESSION_COOKIE_SECURE=os.environ.get('AAYATUN_HTTPS') == '1',
)

# The verse nav API is for this site's own pages only. A browser token cannot
# be truly secret (it ships in the page), so the goal is narrower: block
# third-party sites/hotlinking, bind requests to a session, and keep the token
# revocable. Cross-origin reads are additionally blocked because no CORS
# headers are sent.
def api_token():
	tok = session.get('api_token')
	if not tok:
		tok = secrets.token_urlsafe(32)
		session['api_token'] = tok
	return tok

def same_site_request():
	site = request.headers.get('Sec-Fetch-Site')
	if site and site not in ('same-origin', 'same-site'):
		return False
	ref = request.headers.get('Origin') or request.headers.get('Referer')
	if ref:
		if urlparse(ref).netloc != request.host:
			return False
	return True

def require_api_token():
	tok = session.get('api_token')
	sent = request.headers.get('X-Aayatun-Token', '')
	if not tok or not sent or not hmac.compare_digest(tok, sent):
		abort(403)
	if not same_site_request():
		abort(403)

def no_store(resp):
	resp.headers['Cache-Control'] = 'private, no-store'
	return resp

def private_page(resp):
	# The verse HTML now carries the per-session API token, so shared caches
	# must never store it (a cached page would hand one session's token to
	# another, and its API calls would then be rejected).
	resp.headers['Cache-Control'] = 'private, max-age=0, must-revalidate'
	return resp


@app.route('/service-worker.js', methods=['GET'])
def sw():
    return app.send_static_file('service-worker.js'), 200, {'Content-Type': 'text/javascript'}

@app.route('/')
def index():
	i, j = random.choice(RUKU_LIST)
	return render_template('index.html', surahs=getVerseMaps(), rand_surah=(i, j),
		page_bounds=lib.get_page_bounds(), surah_starts=lib.surah_starts(),
		juz_pages=lib.get_juz_pages())

@app.route('/map')
def reading_map():
	return render_template('map.html', surahs=getVerseMaps(),
		page_bounds=lib.get_page_bounds(), theme_data=lib.get_ayah_themes(),
		juz_pages=lib.get_juz_pages(),
		api_token=api_token())

def _forced_verse(value):
	m = re.match(r'^\s*(\d{1,3})[:/.\-](\d{1,3})\s*$', str(value or ''))
	if not m:
		return None
	try:
		return int(m.group(1)), int(m.group(2))
	except ValueError:
		return None

@app.route('/quiz')
def quiz():
	forced = _forced_verse(request.args.get('verse'))
	forced_ok = bool(forced and lib.quiz_bank_verse_available(*forced))
	return render_template('quiz.html', api_token=api_token(), bank_size=lib.quiz_session_count(),
		page_bounds=lib.get_page_bounds(), surah_starts=lib.surah_starts(),
		forced_verse=('%d:%d' % forced if forced else None),
		forced_ok=forced_ok)

@app.route('/quiz/stats')
def quiz_stats():
	return render_template('quiz_stats.html', stats=lib.quiz_bank_stats())

@app.route('/<int:surah>/', strict_slashes=False)
def details2(surah):
	return private_page(make_response(render_template('versedetails.html',
		details=lib.get_verse_details(surah, 1), read_index=lib.verse_index(surah, 1),
		surah_starts=lib.surah_starts(), api_token=api_token(),
		surah_themes=lib.get_surah_themes(surah), verse_quiz=lib.quiz_bank_verse_available(surah, 1),
		quiz_bank=lib.quiz_bank_bitset())))

# "2:255" / "2/255" / "2.255" / "2-255" / "2 255" -> jump straight to the verse.
_ref_re = re.compile(r'^\s*(\d{1,3})\s*[:/.\-\s]\s*(\d{1,3})\s*$')
# "2" alone -> jump to the surah's Arabic view.
_surah_re = re.compile(r'^\s*(\d{1,3})\s*$')
_search_fields = ('all', 'ayah', 'translation', 'en_tafsir', 'bn_tafsir', 'ai')

@app.route('/search/', strict_slashes=False, methods = ['POST'])
def search():
	query_str = request.form['query_str']
	if request.form.get('search_mode') == 'meaning':
		return meaning_search.render_results(query_str)
	n = 25
	field = 'all'

	ref = _ref_re.match(query_str)
	if ref:
		rs, rv = int(ref.group(1)), int(ref.group(2))
		if lib.validate(rs, rv):
			return redirect(url_for('details', surah=rs, verse=rv))

	surah_ref = _surah_re.match(query_str)
	if surah_ref:
		rsurah = int(surah_ref.group(1))
		if lib.validate(rsurah, 1):
			return redirect(url_for('arabic_fulltext', surah=rsurah))

	m = request.form.get('target_field')
	if m:
		f = m.split(':')[0].lower()
		if f in _search_fields:
			field = f

	try:
		limit = request.form.get('limit')
		if limit == "-1":
			n = None
		elif limit is not None:
			n = int(limit)
	except Exception:
		pass

	results_dict, meta = st.index_search(query_str.strip(), n, field=field)
	if n is None:
		n = -1

	return render_template('search.html', query=query_str, results=results_dict,
		suggestions=meta['suggestions'], corrected=meta['corrected'],
		limit_label=n, filter_value=field + ':', truncated=meta['truncated'],
		search_error=meta.get('error'))

# @app.route('/search/<query_str>', strict_slashes=False, methods = ['POST'])
# def search2(query_str):
# 	query_str = request.form['query_str']
# 	return render_template('search.html', query=query_str)

@app.route('/<int:surah>/<int:verse>', strict_slashes=False)
def details(surah, verse):
	# Only the core payload: the accordion sections are fetched when opened,
	# which keeps this page at a few KB instead of the whole tafsir/morphology.
	return private_page(make_response(render_template('versedetails.html',
		details=lib.get_verse_core(surah, verse), read_index=lib.verse_index(surah, verse),
		surah_starts=lib.surah_starts(), api_token=api_token(),
		surah_themes=lib.get_surah_themes(surah), verse_quiz=lib.quiz_bank_verse_available(surah, verse),
		quiz_bank=lib.quiz_bank_bitset())))


@app.route('/og/verse/<int:surah>/<int:verse>.png', strict_slashes=False)
def verse_og_image(surah, verse):
	details = lib.get_verse_core(surah, verse)
	if details is None:
		return ('Not found', 404)
	from io import BytesIO
	from PIL import Image, ImageDraw, ImageFont

	W, H = 1200, 630
	bg = (250, 250, 248)
	ink = (31, 31, 31)
	muted = (102, 102, 102)
	brand = (65, 131, 196)
	img = Image.new('RGB', (W, H), bg)
	d = ImageDraw.Draw(img)

	def load_font(path, size):
		try:
			return ImageFont.truetype(path, size)
		except Exception:
			return ImageFont.load_default()

	font_dir = os.path.join(app.static_folder, 'fonts')
	title_font = load_font(os.path.join(font_dir, 'merriweather-700-latin.woff2'), 44)
	ar_font = load_font(os.path.join(font_dir, 'ScheherazadeNew-Regular.ttf'), 64)
	body_font = load_font('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', 30)
	small_font = load_font('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', 24)

	pad = 72
	x = pad
	y = 56

	# title
	ref = str(details.get('surah_name', '')).replace('_', ' ').strip() + ' ' + str(surah) + ':' + str(verse)
	d.text((x, y), ref, font=title_font, fill=brand)
	y += 72

	# Arabic (wrapped RTL)
	arabic = (details.get('ayah') or '').strip()
	max_w = W - pad * 2
	words = arabic.split()
	lines = []
	line = ''
	for w in words:
		test = (line + ' ' + w).strip()
		bbox = d.textbbox((0, 0), test, font=ar_font, direction='rtl', language='ar')
		if bbox[2] - bbox[0] <= max_w or not line:
			line = test
		else:
			lines.append(line)
			line = w
	if line:
		lines.append(line)
	max_ar_lines = 3
	if len(lines) > max_ar_lines:
		lines = lines[:max_ar_lines]
		lines[-1] = lines[-1] + ' …'
	for ln in lines:
		bbox = d.textbbox((0, 0), ln, font=ar_font, direction='rtl', language='ar')
		lw = bbox[2] - bbox[0]
		d.text((W - pad - lw, y), ln, font=ar_font, fill=ink, direction='rtl', language='ar')
		y += 82
	y += 10

	# translation
	trans = (details.get('translation') or '').strip()
	t_words = trans.split()
	t_lines = []
	line = ''
	for w in t_words:
		test = (line + ' ' + w).strip()
		bbox = d.textbbox((0, 0), test, font=body_font)
		if bbox[2] - bbox[0] <= max_w or not line:
			line = test
		else:
			t_lines.append(line)
			line = w
	if line:
		t_lines.append(line)
	max_t_lines = 4
	if len(t_lines) > max_t_lines:
		t_lines = t_lines[:max_t_lines]
		t_lines[-1] = t_lines[-1].rstrip(' .') + '…'
	for ln in t_lines:
		d.text((x, y), ln, font=body_font, fill=muted)
		y += 42
		if y > H - 100:
			break

	# footer
	d.line([(pad, H - 72), (W - pad, H - 72)], fill=(220, 220, 220), width=1)
	d.text((pad, H - 56), 'aayatun.com', font=small_font, fill=brand)
	ref_url = 'aayatun.com/' + str(surah) + '/' + str(verse)
	bbox = d.textbbox((0, 0), ref_url, font=small_font)
	d.text((W - pad - (bbox[2] - bbox[0]), H - 56), ref_url, font=small_font, fill=(140, 140, 140))

	buf = BytesIO()
	img.save(buf, format='PNG', optimize=True)
	buf.seek(0)
	resp = app.response_class(buf.read(), mimetype='image/png')
	resp.headers['Cache-Control'] = 'public, max-age=86400'
	return resp

# Lightweight payload used by next/prev navigation. Only the parts that change
# on screen are sent; accordion sections are fetched on demand.
@app.route('/api/v1/verse/<int:surah>/<int:verse>', strict_slashes=False)
def verse_api(surah, verse):
	require_api_token()
	return no_store(jsonify(lib.get_verse_core(surah, verse)))

# Whole-surah text (Arabic + translation + QCF data) for the swipe carousel:
# one request per surah, then next/prev need no further round trip. Public
# text, so no token; no-store keeps the cache in verse-nav.js memory only
# (the service worker already skips /api/).
@lru_cache(maxsize=8)
def _surah_payload(surah, gzipped):
	body = json.dumps(lib.get_surah_core(surah), ensure_ascii=False,
		separators=(',', ':')).encode('utf-8')
	return gzip.compress(body, 6) if gzipped else body

@app.route('/api/v1/surah/<int:surah>', strict_slashes=False)
def surah_api(surah):
	gz = 'gzip' in (request.headers.get('Accept-Encoding') or '').lower()
	resp = app.response_class(_surah_payload(surah, gz), mimetype='application/json')
	resp.headers['Cache-Control'] = 'no-store'
	resp.headers['Vary'] = 'Accept-Encoding'
	# Read-only public data with no token; prayer-time.html (a standalone page) fetches
	# this cross-origin when opened from outside aayatun.com.
	resp.headers['Access-Control-Allow-Origin'] = '*'
	if gz:
		resp.headers['Content-Encoding'] = 'gzip'
	return resp

# One random verse's five-question quiz session for /quiz. The client POSTs
# the IDs of the questions it has already shown (last ~400) so the pool skips
# anything the user has recently seen (falling back to recycling a verse's
# bank when it is exhausted). Token-protected like the verse API; no-store.
@app.route('/api/v1/quiz/session', strict_slashes=False, methods=['POST'])
def quiz_api():
	require_api_token()
	try:
		body = request.get_json(silent=True) or {}
	except Exception:
		body = {}
	seen = body.get('seen') if isinstance(body, dict) else None
	if isinstance(seen, list):
		seen = [str(s)[:80] for s in seen[:2000]]
	else:
		seen = []
	session = lib.get_random_session(
		exclude=seen,
		explored=body.get('explored'),
		done=body.get('done'),
		retake_ids=body.get('ids') if isinstance(body.get('ids'), list) else (),
		forced_verse=_forced_verse(body.get('verse')),
	)
	if session is None:
		return no_store(jsonify({'error': 'bank-unavailable'}))
	return no_store(jsonify(session))

# Server-rendered accordion content, so the markup has a single source of truth
# (the Jinja partials) instead of being rebuilt in JavaScript.
@app.route('/api/v1/verse/<int:surah>/<int:verse>/<section>', strict_slashes=False)
def verse_section_api(surah, verse, section):
	require_api_token()
	if section not in lib.VERSE_SECTIONS:
		abort(404)
	html = render_template('partials/_section_%s.html' % section,
		details=lib.get_verse_details(surah, verse))
	resp = make_response(html)
	resp.headers['Content-Type'] = 'text/html; charset=utf-8'
	return no_store(resp)


# Word-by-word reel: one verse unpacked and animated. Public page carries the
# per-session API token (private, no shared cache); the JSON endpoint feeds
# swipe prefetch and is token-protected like the verse nav API.
@app.route('/reel/<int:surah>/<int:verse>', strict_slashes=False)
def reel(surah, verse):
	data = lib.get_reel_verse(surah, verse)
	return private_page(make_response(render_template('reel.html',
		data=data, read_index=lib.verse_index(surah, verse),
		surah_starts=lib.surah_starts(), api_token=api_token())))


@app.route('/api/v1/reel/<int:surah>/<int:verse>', strict_slashes=False)
def reel_api(surah, verse):
	require_api_token()
	return no_store(jsonify(lib.get_reel_verse(surah, verse)))


@app.route('/font/v4/<int:page>.woff2', strict_slashes=False)
def qcf_font(page):
	# quran.com's per-page TajweedV4 (colrv1) mushaf fonts, cached on disk;
	# immutable per page, so they cache hard in the browser + service worker.
	if not (1 <= page <= 604):
		abort(404)
	b = lib.get_qcf_font(page)
	if not b:
		abort(404)
	resp = app.response_class(b, mimetype='font/woff2')
	resp.headers['Cache-Control'] = 'public, max-age=31536000, immutable'
	return resp

@app.route('/translation/<int:surah>', strict_slashes=False)
def translation(surah):
	a, b = lib.get_full_tranlation(surah)
	_, arabic = lib.get_full_arabic(surah)
	prev_ = surah - 1 if surah != 1 else 114
	next_ = surah + 1 if surah != 114 else 1
	# The share card needs both scripts; the page itself only shows Lora.
	share_card = [[surah, v, ar, tr] for (v, ar), (_, tr) in zip(arabic, b)][:5]
	return render_template('translation.html', surah_name=a, surah_no=surah, verses=b,
		share_card=share_card, share_more=len(b) > 5, prev=prev_, nxt=next_,
		page_subtitle='English Translation of Surah %d' % surah,
		surah_overview=lib.get_surah_overview(surah))

@app.route('/tafsir/bn/<int:surah>', strict_slashes=False)
def bn_tafsir(surah):
	a, b = lib.get_full_bn_tafsir(surah)
	prev_ = surah - 1 if surah != 1 else 114
	next_ = surah + 1 if surah != 114 else 1
	return render_template('bn_tafsir.html', surah_name=a, surah_no=surah, verses=b, prev=prev_, nxt=next_,
		page_subtitle='Bangla Tafsir of Surah %d' % surah,
		surah_overview=lib.get_surah_overview(surah))

@app.route('/tafsir/en/<int:surah>', strict_slashes=False)
def en_tafsir(surah):
	a, b = lib.get_full_en_tafsir(surah)
	prev_ = surah - 1 if surah != 1 else 114
	next_ = surah + 1 if surah != 114 else 1
	return render_template('en_tafsir.html', surah_name=a, surah_no=surah, verses=b, prev=prev_, nxt=next_,
		page_subtitle='Tafsir Ibn Kathir of Surah %d' % surah,
		surah_overview=lib.get_surah_overview(surah))

@app.route('/arabic/<int:surah>', strict_slashes=False)
def arabic_fulltext(surah):
	a, b = lib.get_full_arabic(surah)
	c, d = lib.get_full_tranlation(surah)
	prev_ = surah - 1 if surah != 1 else 114
	next_ = surah + 1 if surah != 114 else 1
	share_card = [[surah, v, ar, tr] for (v, ar), (_, tr) in zip(b, d)][:5]
	return render_template('arabic_fulltext.html', surah_name=a, surah_no=surah, verses=b,
		translation=list(d), qcf=lib.get_surah_qcf(surah), share_card=share_card,
		share_more=len(b) > 5, prev=prev_, nxt=next_, mushaf='1',
		page_subtitle='Arabic Text of Surah %d' % surah,
		surah_overview=lib.get_surah_overview(surah))

# The Arabic view used to live at /mushaf/<surah>; keep old links and shares
# working. Mushaf pages themselves stay on /page/<n>.
@app.route('/mushaf/<int:surah>', strict_slashes=False)
def arabic_fulltext_legacy(surah):
	extra = {k: v for k, v in request.args.items()
		if k != 'surah' and not k.startswith('_')}
	return redirect(url_for('arabic_fulltext', surah=surah, **extra), code=301)

def _mushaf_page_payload(page_no):
	data = lib.get_mushaf_page(page_no)
	# Share text: "Al-Baqarah 2:253-256" (one part per surah on the page).
	parts = []
	for g in data['groups']:
		first, last = g['rows'][0]['verse'], g['rows'][-1]['verse']
		label = g['name'].split(' (')[0]
		parts.append('%s %s' % (label, first) if first == last
			else '%s %s-%s' % (label, first, last))
	page_range = '; '.join(parts)
	# First five verses on the page for the share card (Arabic + translation).
	share_card = [[r['surah'], r['verse'], r['arabic'], r['translation']]
		for g in data['groups'] for r in g['rows']][:5]
	# The reading map records the page as seen and moves the "next unread"
	# cursor past its last verse.
	last_row = data['groups'][-1]['rows'][-1]
	read_index = lib.verse_index(last_row['surah'], last_row['verse'])
	return {
		'page': page_no,
		'prev': data['prev'],
		'next': data['next'],
		'groups': data['groups'],
		'surah_names': data['surah_names'],
		'lines': lib.get_mushaf_lines(page_no),
		'page_range': page_range,
		'overview': lib.get_page_overview(page_no),
		'share_card': share_card,
		'share_more': data['count'] > 5,
		'read_index': read_index,
		'verse_count': data['count'],
		'juz': lib.get_page_juz(page_no),
	}


@app.route('/page/<int:page_no>', strict_slashes=False)
def mushaf_page(page_no):
	# One Madani mushaf page (1-604), a row per verse; prev/next wrap so the
	# reading view is circular like the surah pages.
	if not (1 <= page_no <= 604):
		abort(404)
	p = _mushaf_page_payload(page_no)
	resp = make_response(render_template('mushaf_page.html', page_no=page_no,
		groups=p['groups'], surah_names=p['surah_names'],
		lines=p['lines'], page_range=p['page_range'],
		overview=p['overview'], share_card=p['share_card'],
		share_more=p['share_more'], read_index=p['read_index'],
		verse_count=p['verse_count'], prev=p['prev'], nxt=p['next'],
		juz=p['juz'], api_token=api_token(), page_payload=p))
	# The HTML carries a per-session API token, so never let a shared cache
	# store it (see details()/private_page). Page turns are data-driven now.
	return private_page(resp)


# Token-protected page payload for client-side mushaf navigation (3-pane
# swipe). Same shape the template renders so turns don't need a full reload.
@app.route('/api/v1/page/<int:page_no>', strict_slashes=False)
def page_api(page_no):
	require_api_token()
	if not (1 <= page_no <= 604):
		abort(404)
	return no_store(jsonify(_mushaf_page_payload(page_no)))

@app.route('/theme/<int:theme_id>', strict_slashes=False)
def theme_page(theme_id):
	# Every verse tagged with one of the 12 AI-assisted themes, as a flat
	# table like the reading views. Prev/next rotate through the themes.
	data = lib.get_theme_page(theme_id)
	if not data:
		abort(404)
	resp = make_response(render_template('theme.html',
		theme=data['theme'], theme_id=theme_id, rows=data['rows'],
		verse_count=data['count'], all_themes=data['all_themes'],
		prev=data['prev'], nxt=data['next']))
	# The content is static (the theme tagging is fixed), so a short private
	# cache makes the theme prev/next arrows instant.
	resp.headers['Cache-Control'] = 'private, max-age=300'
	return resp

@app.route("/prayer-time")
def prayer_time():
	return send_from_directory(".", "prayer-time.html")

# The habit tracker (daily counter) is a standalone page like prayer-time.html, so it has to
# stay at the repo root and is served verbatim.
@app.route("/daily-counter")
def daily_counter():
	return send_from_directory(".", "daily-counter.html")
