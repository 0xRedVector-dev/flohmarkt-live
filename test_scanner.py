import unittest,io,tempfile,sqlite3,json
from pathlib import Path
from unittest.mock import patch,AsyncMock
from PIL import Image
from fastapi.testclient import TestClient
import main
from domain import parse,sales,links,Multi,Deep
class Tests(unittest.TestCase):
    def test_parse(self):
        d=dict(title='Test 123',category='WATCH',watch=dict(fake_risk='HIGH'),max_buy_eur=40,est_low_eur=45,est_high_eur=60)
        x=parse('wynik ```json\n'+json.dumps(d)+'\n```');self.assertEqual(x.max_buy_eur,0);self.assertIn('LH_Sold=1',links(x)['watch']['url'])
        with self.assertRaises(ValueError):parse(json.dumps(dict(d,total_working_eur=[8,2])))
    def test_sales(self):
        rows=[dict(product_id=i,title='Test 123',sold_date='2025',price={'raw':f'{i},00 €'}) for i in range(1,11)]
        p=sales(dict(organic_results=rows),'Test 123');self.assertEqual((p['median'],p['kept'],p['low'],p['high']),(5.5,8,2,9))
        for r in rows:r.pop('sold_date')
        self.assertIsNone(sales(dict(organic_results=rows),'Test 123'))
    def test_migration(self):
        with tempfile.TemporaryDirectory() as tmp,patch.multiple(main,DB=Path(tmp)/'test.db',SERP='test',KEEP=1):
            c=sqlite3.connect(main.DB);c.executescript('CREATE TABLE history(id INTEGER PRIMARY KEY AUTOINCREMENT,ts INTEGER,payload TEXT);CREATE TABLE prices(q TEXT PRIMARY KEY,expires INTEGER,payload TEXT);');c.execute('INSERT INTO history(ts,payload) VALUES (?,?)',(1,json.dumps(dict(title='Old',category='AUDIO',verdict='MASOWKA'))));c.commit();c.close();main.migrate()
            with TestClient(main.app) as api:
                self.assertEqual(api.get('/api/history').json()[0]['title'],'Old');b=io.BytesIO();Image.new('RGB',(64,64)).save(b,'JPEG');headers={'Content-Type':'image/jpeg'}
                self.assertEqual(api.post('/api/scan',content=b'bad',headers=headers).status_code,422)
                multi=Multi(items=[dict(name='Test '+str(i),confidence=90,bbox=[0,0,.2,.3]) for i in range(3)])
                with patch.object(main,'vision',AsyncMock(return_value=multi)) as stub:
                    for _ in range(2):d=api.post('/api/scan-multi?uid=abc',content=b.getvalue(),headers=headers).json()
                    self.assertEqual(stub.await_count,1);sid=d['id'];self.assertEqual(len(d['items']),3)
                    api.post('/api/scan-multi?uid=def',content=b.getvalue(),headers=headers)
                    self.assertEqual(api.get(f'/api/scans/{sid}/image').status_code,410)
                sid=api.get('/api/history').json()[0]['id']
                with patch.object(main,'vision',AsyncMock(return_value=Deep(summary='OK'))) as stub:
                    z=api.post(f'/api/deep-check?scan_id={sid}&item_index=1',content=b.getvalue(),headers=headers).json();self.assertEqual(z['items'][1]['deep_check']['summary'],'OK');self.assertNotIn('deep_check',z['items'][0]);self.assertEqual(len(stub.await_args.args[1]),2)
                with patch.object(main,'lookup',AsyncMock(return_value=dict(median=50,n=4,low=20,high=70,kept=4))) as lookup:
                    for _ in range(2):self.assertEqual(api.post(f'/api/market/{sid}').json()['items'][0]['market']['median'],50)
                    self.assertEqual(lookup.await_count,1)
                p=dict(name='Test',history_id=sid,buy_price=10,ts_bought=1,buy_rate=4,sell_rate=4,uid='abcdefgh')
                for _ in range(2):self.assertEqual(api.post('/api/inventory',json=p).status_code,200)
                api.delete('/api/history');rows=api.get('/api/inventory').json();self.assertEqual(len(rows),1);self.assertIsNone(rows[0]['history_id']);self.assertEqual(api.get('/api/history').json(),[])
if __name__=='__main__':unittest.main()
