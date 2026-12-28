const version='floh-scanner-v1-r2-t30',assets=['/','/index.html','/app.css','/app.js','/manifest.json','/192.png','/512.png'];
self.addEventListener('install',e=>e.waitUntil(caches.open(version).then(c=>c.addAll(assets)).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil((async()=>{for(const k of await caches.keys())if(k.startsWith('floh-scanner-')&&k!==version)await caches.delete(k);await self.clients.claim()})()));
self.addEventListener('fetch',e=>{
 const u=new URL(e.request.url);if(e.request.method!=='GET'||u.origin!==location.origin||!assets.includes(u.pathname))return;
 e.respondWith((async()=>{const cache=await caches.open(version);try{const res=await fetch(e.request);if(res.ok)await cache.put(u.pathname,res.clone());return res}catch{return await cache.match(u.pathname)||Response.error()}})());
});
