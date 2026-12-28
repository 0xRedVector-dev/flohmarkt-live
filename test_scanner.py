import unittest,tempfile,json,io,os
from pathlib import Path
from unittest.mock import patch
from fastapi.testclient import TestClient
from PIL import Image
import httpx,main
from domain import parse,sales,links

def item():
    body=dict(name=None,working_eur=[0,0],defect_eur=[0,0],ebay_query='')
    return dict(category='WATCH',confidence=88,title='Test 123',body=body,lens=dict(body,specs=''),watch=dict(brand='Test',model_ref='123',movement='Quartz',fake_risk='LOW',fake_note=None,ebay_query='Test 123'),total_working_eur=[30,50],total_defect_eur=[5,10],max_buy_eur=15,verdict='SREDNIAK',inspection_tip='Sprawdź koronkę.')

def data():
    return {'organic_results':[dict(title='Test 123',product_id=str(i),sold_date='2025-01-01',price={'raw':f'EUR {i},00'}) for i in range(1,11)]}

class Tests(unittest.TestCase):
    def test_markdown(self):
        obj=parse('wynik ```json\n'+json.dumps(item())+'\n```')
        self.assertIn('_nkw=Test+123&LH_Sold=1&LH_Complete=1',links(obj)['watch']['url'])
    def test_invalid(self):
        with self.assertRaises(ValueError): parse(json.dumps(dict(item(),total_working_eur=[40,2])))
    def test_trim(self):
        p=sales(data(),'Test 123');self.assertEqual((p['median'],p['kept'],p['low'],p['high']),(5.5,8,2,9))
    def test_no_sales(self):
        d=data()
        for row in d['organic_results']:row.pop('sold_date')
        self.assertIsNone(sales(d,'Test 123'))
    def test_api(self):
        async def stub(url,**kwargs):
            return httpx.Response(200,json={'choices':[{'message':{'content':json.dumps(item())}}]},request=httpx.Request('POST','https://example.invalid'))
        with tempfile.TemporaryDirectory() as tmp,patch.multiple(main,DB=Path(tmp)/'test.sqlite',KEY='test',TOKEN='',SERP='',URL='https://example.invalid'),TestClient(main.app) as c:
            c.headers.update({'X-Scanner':'1'})
            buf=io.BytesIO();Image.new('RGB',(64,64)).save(buf,'JPEG')
            def send(raw):return c.post('/api/scan',content=raw,headers={'Content-Type':'image/jpeg'})
            with patch.object(main.app.state.client,'post',new=stub):
                self.assertEqual(send(b'bad').status_code,422)
                first=send(buf.getvalue()).json();self.assertEqual(first['source'],'EST. AI');self.assertFalse(first['pending'])
                with patch.object(main,'SERP','test'),patch.object(main,'lookup',return_value=sales(data(),'Test 123')) as lookup:
                    for i in range(2):
                        obj=send(buf.getvalue()).json();result=c.post('/api/market/'+str(obj['id'])).json();self.assertEqual(result['source'],'LIVE eBay.de')
                    self.assertEqual(lookup.await_count,1)
                self.assertEqual(len(c.get('/api/history').json()),3)
                c.delete('/api/history');self.assertEqual(c.get('/api/history').json(),[])
