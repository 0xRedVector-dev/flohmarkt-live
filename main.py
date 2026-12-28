import asyncio, os, sqlite3, time, io, base64, logging, uuid, json, collections
from pathlib import Path
from urllib.parse import urlencode
from contextlib import contextmanager, asynccontextmanager, closing
import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, Request, HTTPException, Query
from fastapi.responses import JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from PIL import Image, ImageOps
from domain import Scan, Multi, Deep, Base, Cash, Field, Literal, parse, prompt, links, sales

ROOT = Path(__file__).resolve().parent
load_dotenv(ROOT / '.env')
def env(k, d=''): return os.getenv(k, '').strip() or d

DB = Path(env('DB_PATH', str(ROOT / 'scans.sqlite3')))
KEY = env('VISION_API_KEY')
URL = env('VISION_URL', 'https://openrouter.ai/api/v1/chat/completions')
MODEL = env('VISION_MODEL', 'google/gemini-2.5-flash')
SERP = env('SERPAPI_KEY')
KEEP = max(1, int(env('MAX_SCAN_IMAGES', '30')))

logging.basicConfig(level=env('LOG_LEVEL', 'INFO'))
log = logging.getLogger('floh')
for k in ['httpx', 'httpcore']:
    logging.getLogger(k).setLevel(logging.WARNING)

def config(deep=False):
    return tuple(env('DEEP_VISION_' + n, v) if deep else v for n, v in [('API_KEY', KEY), ('URL', URL), ('MODEL', MODEL)])

now = lambda: int(time.time())
dump = lambda x: json.dumps(x, ensure_ascii=False, allow_nan=False)

class Settings(Base):
    currency: Literal['EUR', 'PLN'] = 'EUR'
    rate: float = Field(4.3, gt=0, le=100)
    threshold: Literal['ROI', 'EUR'] = 'ROI'
    minimum: Cash = 100
    commission: float = Field(12, ge=0, le=100)
    costs: Cash = 3
    budget: Cash = 0
    mode: Literal['single', 'multi'] = 'single'
    audio: bool = False
    full: bool = False
    wishlist: list[str] = Field(default_factory=list, max_length=100)

class Change(Base):
    note: str | None = None
    starred: bool | None = None
    checked: list[int] | None = Field(None, max_length=6)
    name: str | None = Field(None, min_length=1, max_length=200)
    ebay_query: str | None = Field(None, max_length=180)

class Purchase(Base):
    history_id: int | None = None
    item_index: int = Field(0, ge=0, le=4)
    ts_bought: int = Field(ge=0, le=4102444800)
    ts_sold: int | None = Field(None, ge=0, le=4102444800)
    name: str = Field(min_length=1)
    category: str = 'other'
    location: str = ''
    notes: str = ''
    condition: str = 'Nieznany'
    buy_price: Cash
    buy_currency: Literal['EUR', 'PLN'] = 'EUR'
    buy_rate: float = Field(gt=0, le=100)
    est_low_eur: Cash = 0
    est_high_eur: Cash = 0
    sell_price: Cash = 0
    sell_currency: Literal['EUR', 'PLN'] = 'EUR'
    sell_rate: float = Field(gt=0, le=100)
    fees: Cash = 0
    shipping: Cash = 0
    extra: Cash = 0
    platform: str = ''
    uid: str = Field(default_factory=lambda: uuid.uuid4().hex, max_length=64, min_length=8)

@contextmanager
def db(write=False):
    with closing(sqlite3.connect(DB, timeout=3)) as c, c:
        c.row_factory = sqlite3.Row
        c.execute('PRAGMA foreign_keys=ON')
        if write:
            c.execute('BEGIN IMMEDIATE')
        yield c

def migrate():
    DB.parent.mkdir(parents=True, exist_ok=True)
    with db() as c:
        c.execute('PRAGMA journal_mode=WAL')
    with db(True) as c:
        c.execute('CREATE TABLE IF NOT EXISTS history(id INTEGER PRIMARY KEY AUTOINCREMENT,ts INTEGER,payload TEXT)')
        c.execute('CREATE TABLE IF NOT EXISTS prices(q TEXT PRIMARY KEY,expires INTEGER,payload TEXT)')
        c.execute('CREATE TABLE IF NOT EXISTS inventory(id INTEGER PRIMARY KEY AUTOINCREMENT,history_id INTEGER REFERENCES history(id) ON DELETE SET NULL)')
        c.execute('CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT)')
        c.execute('CREATE TABLE IF NOT EXISTS scan_images(id INTEGER PRIMARY KEY REFERENCES history(id) ON DELETE CASCADE,jpeg BLOB)')
        def add(t, fields):
            found = {r[1] for r in c.execute('PRAGMA table_info(' + t + ')')}
            for k, v in fields.items():
                if k not in found:
                    c.execute(f'ALTER TABLE {t} ADD COLUMN {k} {v}')
        add('history', dict(kind="TEXT DEFAULT 'single'", thumb='TEXT', deep_check='TEXT', note="TEXT DEFAULT ''", starred='INTEGER DEFAULT 0', wishlist_hit='INTEGER DEFAULT 0', uid='TEXT'))
        add('prices', dict(expires='INTEGER DEFAULT 0', payload='TEXT'))
        add('inventory', {k: 'INTEGER' if k in ('ts_bought', 'ts_sold', 'item_index') else 'REAL' if k in 'buy_price sell_price fees shipping extra buy_rate sell_rate est_low_eur est_high_eur'.split() else 'TEXT' for k in [*Purchase.model_fields, 'status', 'thumb'] if k != 'history_id'})
        for t in ['history', 'inventory']:
            c.execute(f'CREATE UNIQUE INDEX IF NOT EXISTS {t}_uid ON {t}(uid)')
        c.execute('CREATE INDEX IF NOT EXISTS inv_hist ON inventory(history_id)')
        c.execute('CREATE INDEX IF NOT EXISTS expiry ON prices(expires)')
        c.execute('PRAGMA user_version=2')

@asynccontextmanager
async def life(app):
    migrate()
    app.state.slots = asyncio.Semaphore(3)
    app.state.calls = collections.deque()
    app.state.locks = [asyncio.Lock() for _ in range(64)]
    async with httpx.AsyncClient(timeout=35.0) as client:
        app.state.client = client
        yield

app = FastAPI(lifespan=life, docs_url=None, redoc_url=None, openapi_url=None)

@app.middleware('http')
async def headers(req, call_next):
    if req.method not in ('GET', 'HEAD'):
        if req.headers.get('sec-fetch-site') == 'cross-site' or (req.headers.get('origin') and req.headers['origin'] not in ('https://' + req.headers['host'], 'http://' + req.headers['host'])):
            return Response(status_code=403)
        if req.headers.get('content-length', '0').isdigit() and int(req.headers.get('content-length', '0')) > 3000000:
            return Response(status_code=413)
    r = await call_next(req)
    r.headers.update({
        'Cache-Control': 'no-store' if req.url.path.startswith('/api') else 'no-cache',
        'X-Content-Type-Options': 'nosniff',
        'Permissions-Policy': 'camera=(self), microphone=(self)',
        'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'"
    })
    return r

@app.exception_handler(sqlite3.Error)
async def sqlerror(req, exc):
    log.error('SQLite %s', type(exc).__name__)
    return JSONResponse({'detail': 'Błąd SQLite. Sprawdź miejsce i uprawnienia.'}, 503)

@app.get('/health')
def health():
    with db() as c:
        c.execute('SELECT 1 FROM history LIMIT 1')
    return {'ok': True}

@app.get('/api/diagnostics')
def diagnostics():
    with db() as c:
        return dict(ok=True, vision=bool(KEY), model=MODEL, deep=config(True)[2], serp=bool(SERP), **{t: c.execute('SELECT count(*) FROM ' + t + (' WHERE expires>unixepoch()' if t == 'prices' else '')).fetchone()[0] for t in ['history', 'inventory', 'prices', 'scan_images']})

def prefs(c):
    row = c.execute("SELECT value FROM settings WHERE key='prefs'").fetchone()
    return Settings.model_validate_json(row[0]) if row else Settings()

@app.get('/api/settings')
def settings():
    with db() as c:
        return prefs(c)

@app.patch('/api/settings')
def saveprefs(s: Settings):
    with db(True) as c:
        c.execute("INSERT OR REPLACE INTO settings VALUES ('prefs',?)", (s.model_dump_json(),))
    return s

def read(r):
    try:
        d = json.loads(r['payload'])
        if 'items' not in d:
            s = Scan.model_validate(d)
            d = {'items': [{**d, **s.model_dump(), 'links': links(s), 'item_id': str(r['id']) + '-0', 'note': r['note'], 'starred': bool(r['starred'])}]}
        if not isinstance(d['items'], list) or not d['items']:
            raise ValueError()
    except (ValueError, TypeError, AttributeError):
        log.warning('Nieczytelny rekord %s', r['id'])
        d = {'items': [dict(name='Nieczytelny wpis', category='NONE', confidence=0, verdict='ODPAD', est_low_eur=0, est_high_eur=0, max_buy_eur=0, links={})], 'damaged': True}
    d.update(id=r['id'], ts=r['ts'], thumb=r['thumb'], kind=r['kind'], wishlist_hit=bool(r['wishlist_hit']))
    if d['kind'] == 'single':
        return {**d['items'][0], **d}
    return d

def get(c, sid):
    r = c.execute('SELECT * FROM history WHERE id=?', (sid,)).fetchone()
    if not r:
        raise HTTPException(404, 'Nie ma takiego skanu')
    return read(r)

def pick(d, i):
    if d.get('damaged') or not 0 <= i < len(d['items']):
        raise HTTPException(422, 'Nieprawidłowe trafienie')
    return d['items'][i]

def patch(sid, i, fields):
    with db(True) as c:
        d = get(c, sid)
        a = pick(d, i)
        a.update(fields)
        items = d['items']
        c.execute('UPDATE history SET payload=?,deep_check=?,starred=?,note=? WHERE id=?', (dump(dict(items=items)), dump({x['item_id']: x['deep_check'] for x in items if x.get('deep_check')}), int(any(x.get('starred') for x in items)), '\n'.join(x.get('note') or '' for x in items), sid))
        return get(c, sid)

@app.get('/api/history')
def history(before: int = 0):
    with db() as c:
        return [read(r) for r in c.execute('SELECT * FROM history WHERE id<? ORDER BY id DESC LIMIT 30', (before or 2**63 - 1,))]

@app.get('/api/history/{sid}')
def record(sid: int):
    with db() as c:
        return get(c, sid)

@app.get('/api/scans/{sid}/image')
def image(sid: int):
    with db() as c:
        r = c.execute('SELECT jpeg FROM scan_images WHERE id=?', (sid,)).fetchone()
    if not r:
        raise HTTPException(410, 'Pełny kadr wygasł. Wykonaj nowy skan.')
    return Response(r[0], media_type='image/jpeg')

@app.patch('/api/history/{sid}')
def change(sid: int, x: Change, item_index: int = 0):
    fields = x.model_dump(exclude_none=True)
    if 'name' in fields or 'ebay_query' in fields:
        q = (fields.get('ebay_query') or fields.get('name') or '').strip()[:180]
        if 'name' in fields:
            fields['title'] = fields['name']
        if q:
            fields['ebay_query'] = q
            fields['links'] = {
                'ebay': dict(
                    query=q,
                    url='https://www.ebay.de/sch/i.html?' + urlencode({'_nkw': q, 'LH_Sold': 1, 'LH_Complete': 1}),
                )
            }
            fields['market'] = None
            fields['source'] = 'EST. AI'
    return patch(sid, item_index, fields)

@app.delete('/api/history/{sid}')
def delete(sid: int):
    with db(True) as c:
        c.execute('DELETE FROM history WHERE id=?', (sid,))
    return {'ok': True}

@app.delete('/api/history')
def clear():
    with db(True) as c:
        c.execute('DELETE FROM history')
    return {'ok': True}

@app.delete('/api/cache/prices')
def cacheclear():
    with db(True) as c:
        c.execute('DELETE FROM prices')
    return {'ok': True}

@app.get('/api/inventory')
def inventory():
    with db() as c:
        return [dict(r) for r in c.execute('SELECT * FROM inventory ORDER BY ts_bought DESC,id DESC')]

@app.post('/api/inventory')
@app.put('/api/inventory/{iid}')
def purchase(x: Purchase, iid: int | None = None):
    if x.est_low_eur > x.est_high_eur or (x.ts_sold is not None and x.ts_sold < x.ts_bought):
        raise HTTPException(422, 'Sprawdź daty i widełki cen.')
    p = x.model_dump()
    p['status'] = 'sold' if x.ts_sold is not None else 'stock'
    with db(True) as c:
        if iid is None:
            old = c.execute('SELECT * FROM inventory WHERE uid=?', (x.uid,)).fetchone()
            if old:
                return dict(old)
            if x.history_id is not None:
                h = get(c, x.history_id)
                pick(h, x.item_index)
                p['thumb'] = h['thumb']
            iid = c.execute('INSERT INTO inventory(' + ','.join(p) + ') VALUES (' + ','.join('?' for _ in p) + ')', tuple(p.values())).lastrowid
        else:
            for k in ['history_id', 'item_index', 'uid']:
                p.pop(k)
            if not c.execute('UPDATE inventory SET ' + ','.join(k + '=?' for k in p) + ' WHERE id=?', (*p.values(), iid)).rowcount:
                raise HTTPException(404, 'Nie ma zakupu')
        return dict(c.execute('SELECT * FROM inventory WHERE id=?', (iid,)).fetchone())

@app.delete('/api/inventory/{iid}')
def remove(iid: int):
    with db(True) as c:
        c.execute('DELETE FROM inventory WHERE id=?', (iid,))
    return {'ok': True}

def clean(raw, size, target_dim=896, quality=78):
    try:
        with Image.open(io.BytesIO(raw), formats=['JPEG']) as im:
            if max(im.size) > size or min(im.size) < 32:
                raise ValueError()
            im = ImageOps.exif_transpose(im).convert('RGB')
            im.info.clear()
            if max(im.size) > target_dim:
                im.thumbnail((target_dim, target_dim), Image.Resampling.LANCZOS)
            b = io.BytesIO()
            im.save(b, 'JPEG', quality=quality, optimize=True)
            im.thumbnail((240, 240))
            t = io.BytesIO()
            im.save(t, 'JPEG', quality=60)
            return b.getvalue(), 'data:image/jpeg;base64,' + base64.b64encode(t.getvalue()).decode()
    except Exception:
        raise HTTPException(422, f'Wymagany JPEG 32–{size} px')

async def upload(req, size, optional=False, target_dim=896, quality=78):
    raw = bytearray()
    async for b in req.stream():
        if len(raw) + len(b) > 3000000:
            raise HTTPException(413, 'Zdjęcie za duże')
        raw.extend(b)
    if not raw and optional:
        return None, None
    if req.headers.get('content-type', '').split(';')[0] != 'image/jpeg':
        raise HTTPException(415, 'Tylko JPEG')
    return await asyncio.to_thread(clean, raw, size, target_dim, quality)

def limit():
    q = app.state.calls
    t = time.monotonic()
    while q and t - q[0] > 60:
        q.popleft()
    if len(q) >= 40:
        raise HTTPException(429, 'Limit 40 analiz/min. Odczekaj chwilę.')
    q.append(t)

async def guarded(req, coro, seconds):
    task = asyncio.create_task(asyncio.wait_for(coro, seconds))
    try:
        while not task.done():
            await asyncio.wait({task}, timeout=.2)
            if not task.done() and await req.is_disconnected():
                raise HTTPException(499, 'Anulowano')
        return task.result()
    finally:
        if not task.done():
            task.cancel()
        await asyncio.gather(task, return_exceptions=True)

async def vision(cls, images, info):
    deep = cls is Deep
    multi = cls is Multi
    key, url, model = config(deep)
    if not key or not url.startswith('https://'):
        raise HTTPException(503, 'Sprawdź klucz i adres HTTPS Vision.')
    imgs = [dict(type='image_url', image_url=dict(url='data:image/jpeg;base64,' + base64.b64encode(raw).decode())) for raw in images if raw]
    if deep:
        txt = 'Przeanalizuj obiekt: ' + dump(info) + '. Zwróć wyłącznie JSON.'
    elif multi:
        txt = 'Rozpoznaj 3-5 najciekawszych przedmiotów na stole i zwróć wyłącznie JSON.'
    else:
        txt = 'Rozpoznaj główny przedmiot w centrum zdjęcia (najpierw kształt i markę) i zwróć wyłącznie JSON.'
    body = dict(
        model=model,
        temperature=0.1,
        max_tokens=1400 if deep else (950 if multi else 420),
        response_format={'type': 'json_object'},
        messages=[
            dict(role='system', content=prompt(cls)),
            dict(role='user', content=imgs + [dict(type='text', text=txt)])
        ]
    )
    t0 = time.monotonic()
    kb = sum(len(raw) for raw in images if raw) // 1024
    for attempt in range(2):
        try:
            async with app.state.slots:
                r = await app.state.client.post(url, json=body, headers={'Authorization': 'Bearer ' + key}, timeout=55.0 if deep else (34.0 if multi else 24.0))
            if r.status_code not in (429, 502, 503) or attempt:
                if r.is_error:
                    log.warning('Vision HTTP %s (%s)', r.status_code, model)
                    raise HTTPException(429 if r.status_code == 429 else 503, 'Vision niedostępne. Sprawdź limit, saldo i konfigurację modelu.')
                out = parse(r.json()['choices'][0]['message']['content'], cls)
                log.info('Vision %s [%s] %.2fs (%d KB)', cls.__name__, model, time.monotonic() - t0, kb)
                return out
        except httpx.ConnectError:
            if attempt:
                raise
        log.warning('Retry %s', cls.__name__)
        await asyncio.sleep(1.0)

async def analyze(req, cls, images, info=None):
    limit()
    sec = 58 if cls is Deep else (37 if cls is Multi else 26)
    try:
        return await guarded(req, vision(cls, images, info), sec)
    except HTTPException:
        raise
    except (asyncio.TimeoutError, httpx.TimeoutException):
        log.warning('Timeout %s', cls.__name__)
        raise HTTPException(504, 'Przekroczono czas Vision.')
    except Exception as e:
        log.warning('%s %s', cls.__name__, type(e).__name__)
        raise HTTPException(503, 'Nie udało się odczytać odpowiedzi Vision. Spróbuj ponownie.')

def saved(uid):
    with db() as c:
        r = c.execute('SELECT * FROM history WHERE uid=?', (uid,)).fetchone()
        return read(r) if r else None

def store(uid, kind, hits, raw, thumb):
    with db(True) as c:
        s = prefs(c)
        items = []
        for i, h in enumerate(hits):
            a = h.model_dump()
            a.update(item_id=uuid.uuid4().hex, rank=i + 1, links=links(h), source='EST. AI', market=None, pending=bool(kind == 'single' and SERP and h.confidence >= 35 and h.verdict != 'UWAGA_PODROBKA'), starred=False, note='', checked=[])
            a['wishlist_hit'] = any(w and w.casefold() in (' '.join([h.name, h.category, h.ebay_query, str(a.get('watch', {}).get('brand') or '')])).casefold() for w in s.wishlist)
            items.append(a)
        sid = c.execute('INSERT INTO history(ts,payload,kind,thumb,wishlist_hit,uid) VALUES (?,?,?,?,?,?)', (now(), dump(dict(items=items)), kind, thumb, int(any(x['wishlist_hit'] for x in items)), uid)).lastrowid
        c.execute('INSERT INTO scan_images VALUES (?,?)', (sid, raw))
        c.execute('DELETE FROM scan_images WHERE id NOT IN (SELECT id FROM scan_images ORDER BY id DESC LIMIT ?)', (KEEP,))
        return get(c, sid)

@app.post('/api/scan')
@app.post('/api/scan-multi')
async def scan(req: Request, uid: str = Query('', max_length=64)):
    multi = req.url.path.endswith('-multi')
    raw, thumb = await upload(req, 1280 if multi else 1024, target_dim=1152 if multi else 896, quality=78 if multi else 76)
    uid = uid or uuid.uuid4().hex
    async with app.state.locks[hash(uid) % 64]:
        old = await asyncio.to_thread(saved, uid)
        if old:
            return old
        result = await analyze(req, Multi if multi else Scan, [raw])
        hits = [x for x in (result.items if multi else [result]) if x.name and x.category.upper() != 'NONE']
        if not hits:
            return dict(category='NONE', items=[])
        hits.sort(key=lambda x: (x.verdict != 'UWAGA_PODROBKA', x.est_low_eur - x.max_buy_eur, -x.rank), reverse=True)
        return await asyncio.to_thread(store, uid, 'multi' if multi else 'single', hits, raw, thumb)

@app.post('/api/deep-check')
async def deep(req: Request, scan_id: int, item_index: int = 0):
    detail, _ = await upload(req, 1280, optional=True, target_dim=1280, quality=82)
    a = pick(await asyncio.to_thread(record, scan_id), item_index)
    raw = (await asyncio.to_thread(image, scan_id)).body
    result = await analyze(req, Deep, [raw, detail], dict(name=a['name'], bbox=a.get('bbox'), category=a['category']))
    return await asyncio.to_thread(patch, scan_id, item_index, dict(deep_check=result.model_dump(), checked=[]))

async def lookup(q):
    async with app.state.slots:
        r = await app.state.client.get('https://serpapi.com/search.json', params=dict(engine='ebay', ebay_domain='ebay.de', _nkw=q, show_only='Sold', api_key=SERP), timeout=12.0)
    r.raise_for_status()
    data = r.json()
    if data.get('error') or not isinstance(data.get('organic_results'), list):
        raise ValueError()
    return sales(data, q)

def cached(q):
    with db() as c:
        r = c.execute('SELECT payload FROM prices WHERE q=? AND expires>?', (q.casefold(), now())).fetchone()
    if r:
        try:
            p = json.loads(r[0])
            return (True, p) if p is None or isinstance(p, dict) and 'median' in p else (False, None)
        except ValueError:
            pass
    return False, None

def cacheprice(q, p):
    with db(True) as c:
        c.execute('DELETE FROM prices WHERE expires<=?', (now(),))
        c.execute('INSERT OR REPLACE INTO prices(q,expires,payload) VALUES (?,?,?)', (q.casefold(), now() + (21600 if p else 900), dump(p)))

@app.post('/api/market/{sid}')
async def market(req: Request, sid: int, item_index: int = 0):
    d = await asyncio.to_thread(record, sid)
    a = pick(d, item_index)
    if not SERP:
        raise HTTPException(422, 'Brak klucza SERPAPI_KEY na Renderze.')
    if not a.get('links'):
        raise HTTPException(422, 'Brak frazy do wyszukania na eBay.')
    q = list(a['links'].values())[-1]['query']
    async with app.state.locks[hash(q.casefold()) % 64]:
        found, p = await asyncio.to_thread(cached, q)
        if not found:
            limit()
            try:
                p = await guarded(req, lookup(q), 12)
            except HTTPException:
                raise
            except Exception as e:
                log.warning('SerpApi %s', type(e).__name__)
                return dict(d, warning='eBay niedostępne. Zachowano poprzednią wycenę.')
            if p:
                p.update(ts=now(), query=q)
            await asyncio.to_thread(cacheprice, q, p)
    d = await asyncio.to_thread(patch, sid, item_index, dict(market=p, pending=False, source='LIVE eBay.de' if p else 'EST. AI'))
    if not p:
        d['warning'] = 'Mniej niż 3 porównywalne sprzedaże EUR.'
    return d

app.mount('/', StaticFiles(directory=ROOT / 'static', html=True), name='static')
