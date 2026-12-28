import re, json, statistics
from urllib.parse import urlencode
from typing import Literal, Annotated
from pydantic import BaseModel, Field, ConfigDict, model_validator

class Base(BaseModel):
    model_config = ConfigDict(extra='ignore', allow_inf_nan=False, str_strip_whitespace=True, str_max_length=600)

Cash = Annotated[float, Field(ge=0, le=1e8)]
Score = Annotated[int, Field(ge=0, le=100)]

class Part(Base):
    name: str | None = None
    working_eur: list[Cash] = [0, 0]
    defect_eur: list[Cash] = [0, 0]
    specs: str = ''
    ebay_query: str = ''

    @model_validator(mode='after')
    def check(self):
        for a in (self.working_eur, self.defect_eur):
            if len(a) != 2 or a[0] > a[1]:
                raise ValueError('range')
        return self

class Watch(Base):
    brand: str | None = None
    model_ref: str = ''
    movement: str = 'Unknown'
    fake_risk: Literal['LOW', 'MEDIUM', 'HIGH'] = 'LOW'
    fake_note: str | None = None
    ebay_query: str = ''

class Hit(Base):
    name: str = ''
    category: str = 'ELECTRONICS'
    confidence: Score = 0
    rank: int = Field(default=1, ge=1, le=5)
    est_low_eur: Cash = 0
    est_high_eur: Cash = 0
    max_buy_eur: Cash = 0
    verdict: Literal['PERELKA', 'SREDNIAK', 'ODPAD', 'UWAGA_PODROBKA'] = 'ODPAD'
    liquidity: Literal['SZYBKA', 'SREDNIA', 'NISZOWA'] = 'SREDNIA'
    best_platform: str = 'eBay.de'
    reason: str = ''
    inspection_tip: str = 'Sprawdź model i stan.'
    negotiation_hint: str = ''
    arguments: list[str] = Field(default_factory=list, max_length=3)
    ebay_query: str = ''
    bbox: list[float] | None = None
    parts: str = ''
    title_de: str = ''
    condition_de: str = 'Funktion nicht geprüft. Zustand siehe Fotos.'
    condition_pl: str = 'Sprawność niepotwierdzona. Stan jak na zdjęciach.'

    @model_validator(mode='before')
    @classmethod
    def coerce_hit(cls, d):
        if not isinstance(d, dict):
            return d
        d = dict(d)
        if 'verdict' in d:
            d['verdict'] = {'OKAZJA': 'SREDNIAK', 'MASOWKA': 'ODPAD'}.get(d['verdict'], d['verdict'])
        if 'est_low_eur' in d and 'est_high_eur' in d:
            try:
                lo, hi = float(d['est_low_eur']), float(d['est_high_eur'])
                if lo > hi:
                    d['est_low_eur'], d['est_high_eur'] = hi, lo
            except (TypeError, ValueError):
                pass
        if isinstance(d.get('arguments'), list):
            d['arguments'] = [str(x)[:200] for x in d['arguments'][:3] if x]
        return d

    @model_validator(mode='after')
    def validate_hit(self):
        if self.est_low_eur > self.est_high_eur:
            raise ValueError('range')
        if self.bbox is not None:
            if len(self.bbox) != 4:
                self.bbox = None
            else:
                x, y, w, h = self.bbox
                if min(x, y) < 0 or min(w, h) <= 0 or x + w > 1.00001 or y + h > 1.00001:
                    self.bbox = None
        self.max_buy_eur = min(self.max_buy_eur, self.est_low_eur)
        if self.verdict == 'UWAGA_PODROBKA':
            self.max_buy_eur = 0
        return self

class Scan(Hit):
    title: str = ''
    body: Part = Field(default_factory=Part)
    lens: Part = Field(default_factory=Part)
    watch: Watch = Field(default_factory=Watch)
    total_working_eur: list[Cash] = [0, 0]
    total_defect_eur: list[Cash] = [0, 0]

    @model_validator(mode='before')
    @classmethod
    def legacy(cls, d):
        if not isinstance(d, dict):
            return d
        d = dict(d)
        d['name'] = d.get('name') or d.get('title', '')
        d['title'] = d.get('title') or d['name']
        d['verdict'] = {'OKAZJA': 'SREDNIAK', 'MASOWKA': 'ODPAD'}.get(d.get('verdict'), d.get('verdict', 'ODPAD'))
        if 'est_low_eur' not in d:
            a = d.get('total_working_eur', [0, 0])
            if isinstance(a, list) and len(a) == 2:
                d.update(est_low_eur=a[0], est_high_eur=a[1])
        return d

    @model_validator(mode='after')
    def check(self):
        for a in (self.total_working_eur, self.total_defect_eur):
            if len(a) != 2 or a[0] > a[1]:
                raise ValueError('range')
        if not self.name and self.category.upper() != 'NONE':
            raise ValueError('name')
        if self.category.upper() == 'WATCH' and self.watch.fake_risk == 'HIGH':
            self.verdict = 'UWAGA_PODROBKA'
            self.max_buy_eur = 0
        return self

class Multi(Base):
    items: list[Hit] = Field(max_length=5)

class Deep(Base):
    authenticity_status: Literal['PRAWDOPODOBNIE_ORYGINAL', 'WYMAGA_WERYFIKACJI', 'WYSOKIE_RYZYKO_PODROBKI', 'NIE_DOTYCZY'] = 'WYMAGA_WERYFIKACJI'
    authenticity_score: Score = 0
    exact_model_guess: str = 'Nie ustalono'
    rarity_level: Literal['POSPOLITY', 'RZADKI', 'KOLEKCJONERSKI', 'UNIKAT'] | None = None
    on_site_checklist: list[str] = Field(default_factory=list, max_length=6)
    red_flags: list[str] = Field(default_factory=list, max_length=12)
    part_out_advice: str = 'Brak oceny'
    missing_photo_request: str = 'Zrób zdjęcie oznaczeń modelu.'
    revised_est_low_eur: Cash | None = None
    revised_est_high_eur: Cash | None = None
    revised_max_buy_eur: Cash | None = None
    negotiation_script_pl: str = ''
    negotiation_script_de: str = ''
    summary: str = ''

    @model_validator(mode='after')
    def check(self):
        if self.revised_est_low_eur is not None and self.revised_est_high_eur is not None and self.revised_est_low_eur > self.revised_est_high_eur:
            raise ValueError('range')
        if self.authenticity_status == 'WYSOKIE_RYZYKO_PODROBKI':
            self.revised_max_buy_eur = 0
        return self

RULES = (
    "Jesteś szybkim ekspertem wyceny rzeczy z pchlich targów (eBay.de). "
    "Zwróć WYŁĄCZNIE poprawny obiekt JSON bez tekstu wokół. Pisz po polsku (oprócz ebay_query: krótka fraza DE/EN: marka + model). "
    "ZASADA KRYTYCZNA: Najpierw dokładnie rozpoznaj fizyczny przedmiot na zdjęciu po kształcie, logo, przyciskach i złączach (np. myszka komputerowa, aparat, telefon, pad, słuchawki, zegarek, porcelana). "
    "NIGDY nie dopasowuj obiektu na siłę do innej kategorii i NIE zmyślaj — jeśli nie widać symbolu modelu, wpisz prawdziwy typ i markę (np. 'Myszka gamingowa Razer') z niższym confidence (50-75). "
    "Kategorie: CAMERA, LENS, WATCH, GAMING (konsole, gry, myszki/klawiatury gamingowe, pady), AUDIO, ELECTRONICS (telefony, sprzęt PC/RTV/AGD), PORCELAIN, VINYL, COLLECTIBLE, NONE (puste tło, śmieci, odzież, zwykłe narzędzia). "
    "Wycena w EUR (bez wysyłki): est_low_eur i est_high_eur to realna cena SPRAWNEJ używki na eBay.de. "
    "Obniż wycenę o 50% TYLKO gdy na zdjęciu widać wyraźne uszkodzenie (pęknięcie, braki, silne zniszczenie). "
    "max_buy_eur to bezpieczny limit zakupu na targu (ok. 30-45% est_low_eur, dla podróbek 0). "
    "Każdy opis (reason, inspection_tip, negotiation_hint) to MAKSYMALNIE 1 krótkie zdanie (do 12 słów)."
)

SCAN_FMT = (
    ' Format JSON: {"name":"Marka i model","category":"ELECTRONICS","confidence":85,'
    '"est_low_eur":25,"est_high_eur":45,"max_buy_eur":12,'
    '"verdict":"PERELKA|SREDNIAK|ODPAD|UWAGA_PODROBKA","liquidity":"SZYBKA|SREDNIA|NISZOWA",'
    '"best_platform":"eBay.de|OLX|Vinted","ebay_query":"Brand Model",'
    '"reason":"1 krótkie zdanie","inspection_tip":"1 krótki test w ręce","negotiation_hint":"1 krótki argument"}.'
    ' Dla WATCH dodaj "watch":{"brand":"...","model_ref":"...","movement":"Quartz|Automatic|Manual|Unknown","fake_risk":"LOW|MEDIUM|HIGH","fake_note":"...","ebay_query":"..."}.'
    ' Dla CAMERA z wymiennym obiektywem opcjonalnie dodaj "body" i "lens".'
)

MULTI_FMT = (
    ' Wybierz 3-5 najciekawszych RÓŻNYCH przedmiotów widocznych na stole (mniej jeśli jest ich mniej; pusty kadr -> {"items":[]}). '
    'Posortuj od najbardziej opłacalnego (rank od 1). Każdy obiekt MUSI mieć dokładny bbox [x,y,w,h] (0..1, lewy górny róg + szerokość i wysokość). '
    'Format JSON: {"items":[{"rank":1,"name":"...","category":"ELECTRONICS","confidence":80,'
    '"est_low_eur":20,"est_high_eur":40,"max_buy_eur":10,"verdict":"PERELKA|SREDNIAK|ODPAD|UWAGA_PODROBKA",'
    '"liquidity":"SZYBKA|SREDNIA|NISZOWA","best_platform":"eBay.de","ebay_query":"Brand Model",'
    '"reason":"max 10 słów","negotiation_hint":"max 10 słów","bbox":[0.1,0.2,0.3,0.4]}]}.'
)

DEEP_FMT = (
    "Wykonaj dokładny Legit Check i analizę ekspercką wskazanego przedmiotu z pierwszego zdjęcia (drugie zdjęcie, jeśli jest, to zbliżenie detalu). "
    "Zwróć WYŁĄCZNIE JSON po polsku (oprócz negotiation_script_de po niemiecku). Nie certyfikuj autentyczności ze zdjęcia. "
    "Format JSON: "
    '{"authenticity_status":"PRAWDOPODOBNIE_ORYGINAL|WYMAGA_WERYFIKACJI|WYSOKIE_RYZYKO_PODROBKI|NIE_DOTYCZY",'
    '"authenticity_score":75,"exact_model_guess":"dokładny model i rocznik",'
    '"rarity_level":"POSPOLITY|RZADKI|KOLEKCJONERSKI|UNIKAT",'
    '"on_site_checklist":["4-6 konkretnych testów do wykonania w ręce"],'
    '"red_flags":["widoczne wady, braki lub podejrzane detale"],'
    '"part_out_advice":"czy lepiej sprzedać w całości czy na części",'
    '"missing_photo_request":"jakie 1 zbliżenie zrobić dla pewności",'
    '"revised_est_low_eur":30,"revised_est_high_eur":55,"revised_max_buy_eur":15,'
    '"negotiation_script_pl":"2 krótkie naturalne zdania po polsku",'
    '"negotiation_script_de":"2 krótkie naturalne zdania po niemiecku",'
    '"summary":"2-3 konkretne zdania podsumowania"}.'
)

def prompt(cls):
    if cls is Scan:
        return RULES + SCAN_FMT
    if cls is Multi:
        return RULES + MULTI_FMT
    return DEEP_FMT

PROMPT = prompt(Scan)

def parse(text, cls=Scan):
    if not isinstance(text, str) or len(text) > 60000:
        raise ValueError('format')
    pos = 0
    for _ in range(32):
        pos = text.find('{', pos)
        if pos < 0:
            break
        try:
            d, pos = json.JSONDecoder().raw_decode(text, pos)
        except ValueError:
            pos += 1
            continue
        if not isinstance(d, dict) or not d.keys() & cls.model_fields.keys():
            continue
        if cls is Deep and not any(d.get(k) for k in ('summary', 'on_site_checklist', 'exact_model_guess', 'authenticity_status')):
            continue
        return cls.model_validate({k: v for k, v in d.items() if v is not None})
    raise ValueError('format')

def links(s):
    q = {}
    cat = s.category.upper()
    if cat == 'NONE':
        return {}
    if isinstance(s, Scan):
        for k in {'CAMERA': ['body', 'lens'], 'LENS': ['lens'], 'WATCH': ['watch']}.get(cat, []):
            p = getattr(s, k)
            if cat == 'CAMERA' and k == 'lens' and not p.name:
                continue
            q[k] = p.ebay_query or getattr(p, 'name', None) or s.ebay_query or s.name
    if len(q) == 2:
        q['kit'] = s.ebay_query or ' '.join(q.values())
    if not q:
        q['ebay'] = s.ebay_query or s.name
    return {
        k: dict(query=v[:180], url='https://www.ebay.de/sch/i.html?' + urlencode({'_nkw': v[:180], 'LH_Sold': 1, 'LH_Complete': 1}))
        for k, v in q.items()
    }

def sales(data, q):
    norm = lambda s: re.sub(r'[^a-z0-9]', '', s.lower())
    terms = [norm(x) for x in q.split() if len(norm(x)) >= 2]
    if len(terms) < 2 or data.get('error'):
        return None
    vals = {}
    for r in data.get('organic_results') or []:
        if not isinstance(r, dict) or not r.get('sold_date') or r.get('sponsored'):
            continue
        key = str(r.get('product_id') or r.get('link') or '').split('?')[0]
        t = str(r.get('title', ''))
        if not key or not all(x in norm(t) for x in terms):
            continue
        if re.search(r'defekt|bastler|ungepr.ft|ersatzteil|parts only|untested|broken|replica|nachbau|preisvorschlag akzeptiert|best offer accepted', t + ' ' + str(r.get('condition')) + ' ' + str(r.get('extensions')), re.I):
            continue
        if any(re.search(r'\b' + x + r'\b', t, re.I) and not re.search(r'\b' + x + r'\b', q, re.I) for x in ['case', 'tasche', 'akku', 'charger', 'ladegerät', 'bundle', 'konvolut', 'manual', 'anleitung', 'cover']):
            continue
        p = r.get('price')
        raw = str(p.get('raw', '')) if isinstance(p, dict) else ''
        if not re.search('EUR|€', raw, re.I):
            continue
        a = re.sub(r'EUR|€|\s', '', raw, flags=re.I)
        if not re.fullmatch(r'\d+(?:[.,]\d{3})*(?:[.,]\d{1,2})?', a) or len(a) > 20:
            continue
        m = re.search(r'[.,](\d{1,2})$', a)
        v = float(re.sub('[.,]', '', a)) / (10 ** len(m[1]) if m else 1)
        if 0 < v <= 1e8:
            vals[key] = v
    n = len(vals)
    cut = int(n * .15)
    if n < 3:
        return None
    core = sorted(vals.values())[cut:n - cut]
    return dict(median=round(statistics.median(core), 2), mean=round(statistics.mean(core), 2), n=n, kept=len(core), low=min(core), high=max(core))
