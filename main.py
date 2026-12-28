import asyncio,base64,io,json,os,secrets,sqlite3,time,logging
from contextlib import asynccontextmanager,closing
from pathlib import Path
import httpx
from dotenv import load_dotenv
from fastapi import FastAPI,Request,HTTPException,Depends
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from PIL import Image
from domain import PROMPT,parse,links,sales

ROOT=Path(__file__).resolve().parent
load_dotenv(ROOT/'.env')
DB=ROOT/'scans.sqlite3'
URL=os.getenv('VISION_URL','https://openrouter.ai/api/v1/chat/completions')
MODEL=os.getenv('VISION_MODEL','google/gemini-2.5-flash')
KEY=os.getenv('VISION_API_KEY','').strip()
SERP=os.getenv('SERPAPI_KEY','').strip()
TOKEN=os.getenv('APP_TOKEN','').strip()
logging.getLogger('httpx').setLevel(logging.WARNING)

def sql(query,*args):
    with closing(sqlite3.connect(DB,timeout=2)) as db,db:
        c=db.execute(query,args)
        return c.fetchall() if c.description else c.lastrowid

@asynccontextmanager
async def lifespan(app):
    sql('PRAGMA journal_mode=WAL')
    sql('CREATE TABLE IF NOT EXISTS history(id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, payload TEXT)')
    sql('CREATE TABLE IF NOT EXISTS prices(q TEXT PRIMARY KEY, expires INTEGER, payload TEXT)')
    app.state.slots=asyncio.Semaphore(3)
    async with httpx.AsyncClient(timeout=25.0) as client:
        app.state.client=client
        yield
app=FastAPI(lifespan=lifespan,docs_url=None,redoc_url=None,openapi_url=None)

@app.middleware('http')
async def headers(req,call_next):
    res=await call_next(req)
    res.headers['X-Content-Type-Options']='nosniff'
    res.headers['Permissions-Policy']='camera=(self), microphone=()'
    res.headers['Content-Security-Policy']="default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'"
    res.headers['Cache-Control']='no-store' if req.url.path.startswith('/api/') else 'no-cache'
    return res

@app.exception_handler(sqlite3.Error)
async def db_error(req,exc): return JSONResponse({'detail':'Błąd lokalnej bazy SQLite. Sprawdź uprawnienia i miejsce.'},503)

async def auth(req:Request):
    if req.headers.get('x-scanner')!='1': raise HTTPException(403,'Brak nagłówka aplikacji')
    if TOKEN and not secrets.compare_digest(req.headers.get('authorization','').encode(),('Bearer '+TOKEN).encode()):
        raise HTTPException(401,'Wymagany poprawny APP_TOKEN')
protected=[Depends(auth)]

async def guarded(req,work):
    task=asyncio.create_task(work)
    try:
        while not task.done():
            await asyncio.wait({task},timeout=.15)
            if await req.is_disconnected(): raise HTTPException(499,'Rozłączono')
        return task.result()
    finally:
        if not task.done(): task.cancel()
        await asyncio.gather(task,return_exceptions=True)

def validate(raw):
    try:
        with Image.open(io.BytesIO(raw),formats=['JPEG']) as im:
            if max(im.size)>1280 or min(im.size)<32: raise ValueError()
            im.load()
    except Exception: raise HTTPException(422,'Wymagany poprawny JPEG do 1280 px')

async def vision(raw):
    image='data:image/jpeg;base64,'+base64.b64encode(raw).decode('ascii')
    body={'model':MODEL,'response_format':{'type':'json_object'},'temperature':0.1,
          'messages':[{'role':'system','content':PROMPT},{'role':'user','content':[
              {'type':'text','text':'Rozpoznaj i wyceń. Zwróć JSON.'},
              {'type':'image_url','image_url':{'url':image}}]}]}
    async with app.state.slots:
        resp=await app.state.client.post(URL,json=body,headers={'Authorization':'Bearer '+KEY})
    if resp.status_code==429: raise HTTPException(429,'Limit Vision. Odczekaj chwilę.')
    if resp.status_code in (401,403,402): raise HTTPException(503,'Sprawdź klucz, dostęp i saldo Vision.')
    resp.raise_for_status()
    return parse(resp.json()['choices'][0]['message']['content'])

@app.post('/api/scan',dependencies=protected)
async def scan(req:Request):
    if not KEY or not URL.startswith('https://'): raise HTTPException(503,'Ustaw VISION_API_KEY i adres HTTPS w .env, zrestartuj serwer.')
    if req.headers.get('content-type')!='image/jpeg': raise HTTPException(415,'Tylko JPEG')
    raw=bytearray()
    async for block in req.stream():
        if len(raw)+len(block)>3000000: raise HTTPException(413,'Zbyt duży plik')
        raw.extend(block)
    await asyncio.to_thread(validate,raw)
    try: result=await guarded(req,asyncio.wait_for(vision(raw),26.0))
    except (asyncio.TimeoutError,httpx.TimeoutException): raise HTTPException(504,'Vision nie zdążyło odpowiedzieć.')
    except httpx.HTTPError as e:
        print("VISION_HTTP_ERROR:", getattr(getattr(e, "response", None), "text", repr(e)), flush=True)
        raise HTTPException(502,'Błąd połączenia lub konfiguracji Vision.')
    except (ValueError,KeyError,IndexError,TypeError,RecursionError): raise HTTPException(502,'Vision zwróciło błędny format. Spróbuj ponownie.')
    out=result.model_dump()
    if result.category=='NONE': return out
    out.update(links=links(result),ts=int(time.time()),source='EST. AI',market=None)
    out['pending']=bool(SERP and out['links'] and result.confidence>=60 and result.verdict!='UWAGA_PODROBKA')
    out['id']=await asyncio.to_thread(sql,'INSERT INTO history(ts,payload) VALUES (?,?)',out['ts'],json.dumps(out))
    return out

async def lookup(q):
    params={'engine':'ebay','ebay_domain':'ebay.de','_nkw':q,'show_only':'Sold','api_key':SERP}
    async with app.state.slots:
        r=await app.state.client.get('https://serpapi.com/search.json',params=params)
    r.raise_for_status()
    return sales(r.json(),q)

@app.post('/api/market/{sid}',dependencies=protected)
async def market(sid:int,req:Request):
    rows=await asyncio.to_thread(sql,'SELECT payload FROM history WHERE id=?',sid)
    if not rows: raise HTTPException(404,'Skan usunięty')
    out=json.loads(rows[0][0]); out['id']=sid
    if not out['pending'] or not SERP: return out
    q=list(out['links'].values())[-1]['query']; now=int(time.time())
    cache=await asyncio.to_thread(sql,'SELECT payload FROM prices WHERE q=? AND expires>?',q.casefold(),now)
    if cache: price=json.loads(cache[0][0])
    else:
        try:
            price=await guarded(req,asyncio.wait_for(lookup(q),7.6))
            if price: price.update(ts=now,query=q)
            await asyncio.to_thread(sql,'INSERT OR REPLACE INTO prices VALUES (?,?,?)',q.casefold(),now+(21600 if price else 900),json.dumps(price))
            await asyncio.to_thread(sql,'DELETE FROM prices WHERE expires<=?',now)
        except (httpx.HTTPError,asyncio.TimeoutError,ValueError,TypeError,AttributeError,OverflowError): price=None
    out.update(pending=False,market=price,source='LIVE eBay.de' if price else 'EST. AI')
    await asyncio.to_thread(sql,'UPDATE history SET payload=? WHERE id=?',json.dumps(out),sid)
    return out

@app.get('/api/history',dependencies=protected)
async def history(before:int=0):
    rows=await asyncio.to_thread(sql,'SELECT id,payload FROM history WHERE id<? ORDER BY id DESC LIMIT 30',before or 9223372036854775807)
    return [dict(json.loads(p),id=i) for i,p in rows]

@app.delete('/api/history',dependencies=protected)
async def clear():
    await asyncio.to_thread(sql,'DELETE FROM history')
    await asyncio.to_thread(sql,'DELETE FROM prices')
    return {'ok':True}

app.mount('/',StaticFiles(directory=ROOT/'static',html=True),name='static')
