'use strict';
const $=s=>document.querySelector(s), v=$('#camera'),sheet=$('#sheet'),article=$('article'),card=$('#card'),torch=$('#torch'),live=$('#live');
const statusText=s=>$('#status').textContent=s;
const waiting='Szukam aparatu / zegarka…';
let track,caps={},lamp=false,auto=false,digital=1,seq=0,session=0,req=null,busy=false,last=null,prev=null,latest=null,next=0,settle=0,stable=0,view=0,changing=false;
const tiny=document.createElement('canvas'),full=document.createElement('canvas');
tiny.width=48;tiny.height=48;
const ctx=tiny.getContext('2d',{willReadFrequently:true});
const money=n=>n.toLocaleString('pl-PL',{maximumFractionDigits:2})+' €';
const range=a=>a[0]+'–'+money(a[1]);
const stamp=t=>new Date(t*1000).toLocaleString('pl-PL');
function node(parent,tag,text,action){const el=document.createElement(tag);el.textContent=text;if(action)el.onclick=action;parent.append(el);return el}
async function api(path,options={},controller=new AbortController()){
 const timer=setTimeout(()=>controller.abort(),30000);
 try{
  const token=$('#token').value.trim();
  const r=await fetch('/api/'+path,{...options,signal:controller.signal,headers:{'X-Scanner':'1',...(token?{Authorization:'Bearer '+token}:{}),...options.headers}});
  const obj=await r.json().catch(()=>null);
  if(!r.ok||!obj){const e=new Error(typeof obj?.detail==='string'?obj.detail:'Błąd serwera '+r.status);e.code=r.status;throw e}
  return obj;
 }catch(e){if(e.name==='AbortError')throw new Error('Limit 30 s. Spróbuj ponownie.');if(e instanceof TypeError)throw new Error('Brak połączenia z serwerem.');throw e}
 finally{clearTimeout(timer)}
}
function cancel(){seq++;req?.abort();req=null;busy=false}
function reset(){cancel();last=prev=null;stable=0;settle=performance.now()+280;next=0;card.hidden=true;latest=null}
function mode(active){auto=active;live.textContent=auto?'Ⅱ LIVE':'▶ LIVE';live.classList.toggle('hot',auto);if(!auto)cancel();statusText(auto?waiting:'Pauza · dotknij, aby skanować')}
function off(message='Aparat wyłączony'){
 session++;reset();auto=false;changing=false;track=null;v.srcObject?.getTracks().forEach(t=>t.stop());v.srcObject=null;digital=1;v.style.transform='none';lamp=false;torch.hidden=true;torch.classList.remove('on');$('footer').hidden=true;$('#intro').hidden=false;$('#start').disabled=false;statusText(message);
}
async function configure(item){
 const t=track;if(!t)return false;
 try{await t.applyConstraints({advanced:[item]});return track===t}catch{return false}
}
async function zoom(z){
 if(!track||changing)return;
 const t=track;changing=true;reset();
 let factor=1;
 try{
  if(caps.zoom){
   const {min=1,max=1,step=.01}=caps.zoom;
   const target=Math.min(max,Math.max(min,min+Math.round((z-min)/(step||.01))*(step||.01)));
   await configure({zoom:target});factor=t.getSettings().zoom||1;
  }
  if(t!==track)return;
  digital=Math.max(1,z/factor);v.style.transform=`scale(${digital})`;
  document.querySelectorAll('[data-z]').forEach(b=>b.classList.toggle('on',+b.dataset.z===z));
 }finally{if(t===track){changing=false;settle=performance.now()+300}}
}
$('#zoom').onclick=e=>{if(e.target.dataset.z)zoom(+e.target.dataset.z)};
torch.onclick=async()=>{
 if(!track)return;torch.disabled=true;
 const target=!lamp;
 if(await configure({torch:target})){lamp=track.getSettings().torch??target;torch.classList.toggle('on',lamp);reset()}
 else statusText('Latarka niedostępna');torch.disabled=false;
};
$('#start').onclick=async()=>{
 if(!isSecureContext||!navigator.mediaDevices?.getUserMedia){statusText('Aparat wymaga zaufanego HTTPS lub localhost.');return}
 const id=++session;$('#start').disabled=true;statusText('Uruchamiam aparat…');
 try{
  const stream=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:'environment'},width:{ideal:1920},height:{ideal:1080},frameRate:{ideal:60,max:60}}});
  if(session!==id){stream.getTracks().forEach(t=>t.stop());return}
  v.srcObject=stream;track=stream.getVideoTracks()[0];
  if(track.getSettings().facingMode==='user')throw new Error('Nie wykryto tylnej kamery.');
  track.onended=()=>{if(id===session)off('Utracono dostęp do kamery.')};
  await v.play();if(id!==session)return;
  caps=track.getCapabilities?.()||{};
  if(caps.focusMode?.includes('continuous'))await configure({focusMode:'continuous'});
  if(id!==session)return;
  await zoom(1);if(id!==session)return;
  torch.hidden=!caps.torch;$('#intro').hidden=true;$('footer').hidden=false;mode(false);
 }catch(e){if(id===session)off(({NotAllowedError:'Zezwól na dostęp do aparatu.',NotFoundError:'Nie znaleziono kamery.',NotReadableError:'Kamera jest zajęta.',OverconstrainedError:'Brak zgodnej kamery.'})[e.name]||e.message)}
};
$('#stop').onclick=()=>off();live.onclick=()=>{mode(!auto);if(auto){last=null;next=0}};
document.addEventListener('visibilitychange',()=>{if(document.hidden)off('Dotknij, by wrócić do aparatu.')});
window.addEventListener('pagehide',()=>off());
window.addEventListener('resize',()=>{if(track)reset()});
function crop(){
 const w=v.videoWidth,h=v.videoHeight,scale=Math.max(v.clientWidth/w,v.clientHeight/h)*digital;
 const cw=v.clientWidth/scale,ch=v.clientHeight/scale;
 return [(w-cw)/2,(h-ch)/2,cw,ch];
}
function sample(){
 ctx.drawImage(v,...crop(),0,0,48,48);
 const pix=ctx.getImageData(0,0,48,48).data,a=new Uint8Array(2304);
 for(let i=0;i<a.length;i++)a[i]=(pix[4*i]+2*pix[4*i+1]+pix[4*i+2])>>2;
 return a;
}
function mad(a,b){if(!b)return 255;let sum=0;for(let i=0;i<a.length;i++)sum+=Math.abs(a[i]-b[i]);return sum/a.length}
function jpeg(){
 const c=crop(),scale=Math.min(1,1280/Math.max(c[2],c[3]));
 full.width=Math.round(c[2]*scale);full.height=Math.round(c[3]*scale);
 const g=full.getContext('2d');g.imageSmoothingQuality='high';g.drawImage(v,...c,0,0,full.width,full.height);
 return new Promise((resolve,reject)=>full.toBlob(b=>b?resolve(b):reject(new Error('Błąd JPEG')),'image/jpeg',.85));
}
function summary(parent,o){
 parent.replaceChildren();node(parent,'small',`${o.source} · ${o.confidence}% · ${o.category}`);
 node(parent,'div',o.title);node(parent,'strong',o.market?'Mediana '+money(o.market.median):range(o.total_working_eur));
 node(parent,'small',`${o.verdict.replaceAll('_',' ')} · Limit AI ${money(o.max_buy_eur)} ›`);
}
function display(o){latest=o;summary(card,o);card.hidden=false;statusText(o.pending?'Sprawdzam sprzedaże…':auto?'Dotknij wyniku po szczegóły':'Pauza')}
async function scan(frame,force){
 cancel();const id=seq;busy=true;next=performance.now()+1750;statusText('Rozpoznaję…');card.hidden=true;
 try{
  const body=await jpeg();if(id!==seq)return;
  req=new AbortController();const result=await api('scan',{method:'POST',body,headers:{'Content-Type':'image/jpeg'}},req);
  if(id!==seq)return;
  if(!force&&mad(sample(),frame)>19){statusText(waiting);return}
  last=frame;
  if(result.category==='NONE'){latest=null;card.hidden=true;statusText(auto?waiting:'Poza zakresem resell ? dotknij ekranu');return}
  display(result);
  if(result.pending){
   req=new AbortController();
   try{const enriched=await api('market/'+result.id,{method:'POST'},req);if(id===seq)display(enriched)}
   catch{if(id===seq)statusText('Brak danych eBay · EST. AI')}
  }
 }catch(e){if(id!==seq)return;
  if(e.code===401){off(e.message);return}
  if([429,503].includes(e.code))mode(false);
  next=performance.now()+5000;statusText(e.message);
 }finally{if(id===seq){busy=false;req=null}}
}
function ready(){return track&&v.readyState>=2&&v.videoWidth&&!sheet.open&&!changing&&!document.hidden&&!$('footer').hidden}
setInterval(()=>{
 if(!auto||!ready()||performance.now()<settle)return;
 try{
  const a=sample(),motion=mad(a,prev);prev=a;
  stable=motion<6?stable+1:0;
  if(last&&mad(a,last)>18&&!card.hidden){card.hidden=true;if(busy)cancel();statusText(waiting)}
  if(busy||performance.now()<next)return;
  if(stable<2){if(motion>12)statusText('Przytrzymaj telefon…');return}
  if(mad(a,last)<11){if(latest&&card.hidden)display({...latest,pending:false});else if(!latest)statusText(waiting);return}
  scan(a,false);
 }catch{statusText('Nie można odczytać obrazu.')}
},240);
v.onclick=e=>{
 if(!ready())return;const f=$('#focus');f.style.left=(e.clientX-32)+'px';f.style.top=(e.clientY-32)+'px';
 f.animate([{transform:'scale(1.6)',opacity:1},{transform:'scale(1)',opacity:1},{opacity:0}],{duration:520});
 try{scan(sample(),true)}catch{statusText('Kadr niedostępny.')}
};
function openSheet(title,back=false){
 view++;cancel();$('#heading').textContent=title;$('#back').hidden=!back;article.replaceChildren();if(!sheet.open)sheet.showModal();article.scrollTop=0;
}
function details(o,back=false){
 openSheet(o.source,back);const line=(s,t='p')=>node(article,t,s);
 line(o.title,'h2');line(`${stamp(o.ts)} · Pewność AI ${o.confidence}%`,'small');
 if(o.market){let m=o.market;line('Mediana '+money(m.median),'strong');line(`${m.query} · ${m.kept} z ${m.n} sprzedaży po obcięciu · ${range([m.low,m.high])} · pobrano ${stamp(m.ts)}`);line('Ceny widoczne bez dostawy. Stan i zgodność wariantu wymagają sprawdzenia.','small')}
 line('EST. AI · '+o.verdict.replaceAll('_',' '),'h3');
 line(`Sprawny: ${range(o.total_working_eur)} · Uszkodzony: ${range(o.total_defect_eur)}`);
 line('Limit zakupu AI: '+money(o.max_buy_eur),'strong');
 if(o.category==='WATCH'){
  const w=o.watch;line([w.brand,w.model_ref,w.movement].filter(Boolean).join(' · '));line('Ryzyko podróbki: '+w.fake_risk+' · '+(w.fake_note||'Zdjęcie nie potwierdza autentyczności.'));
 }else for(const p of [o.body,o.lens])if(p.name)line(`${p.name} ${p.specs||''} · sprawny ${range(p.working_eur)} · uszkodzony ${range(p.defect_eur)}`);
 line(o.inspection_tip,'h3');
 for(const [key,item] of Object.entries(o.links)){
  const a=line('Verkauft ↗ '+({body:'Korpus',lens:'Obiektyw',kit:'Zestaw',watch:'Zegarek'})[key]+' · '+item.query,'a');a.href=item.url;a.target='_blank';a.rel='noopener noreferrer';
 }
}
card.onclick=()=>{if(latest)details(latest)};
async function historyList(){
 openSheet('Historia');const id=view;
 const del=node(article,'button','Usuń historię i cache',async()=>{
  if(del.dataset.ask!=='yes'){del.dataset.ask='yes';del.textContent='Potwierdź trwałe usunięcie';return}
  try{await api('history',{method:'DELETE'});reset();if(id===view)historyList()}catch(e){if(id===view)del.textContent=e.message}
 });
 async function page(before){
  const loading=node(article,'p','Wczytuję…');
  try{const list=await api('history?before='+before);if(view!==id)return;loading.remove();
   if(!list.length)node(article,'p',before?'Koniec historii':'Brak skanów.');
   for(const o of list){const b=node(article,'button','',()=>details(o,true));summary(b,o);node(b,'small',stamp(o.ts))}
   if(list.length===30){const more=node(article,'button','Pokaż starsze',()=>{more.remove();page(list.at(-1).id)})}
  }catch(e){loading.textContent=e.message}
 }
 await page(0);
}
$('#historyBtn').onclick=historyList;$('#back').onclick=historyList;$('#close').onclick=()=>sheet.close();sheet.onclose=()=>{view++;prev=null;stable=0;if(track)statusText(auto?waiting:'Dotknij ekranu, aby skanowa?')};
if('serviceWorker' in navigator)navigator.serviceWorker.register('/sw.js').catch(()=>statusText('Tryb offline niedostępny'));
