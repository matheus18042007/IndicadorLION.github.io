/* Service worker do Indicador LION.
   Network-first para tudo do mesmo origin: com rede sempre vem o arquivo novo
   (por isso o nome do cache nunca muda); sem rede entrega a ultima copia,
   para a TV abrir offline depois de reiniciar. A chave ignora ?v= / ?t=,
   assim fica uma copia so por arquivo. Requisicoes para a Edge (outro origin) passam direto. */
var CACHE = 'indicador-lion';

function chave(u) {
  var x = new URL(u);
  return x.origin + x.pathname;
}

self.addEventListener('install', function (e) {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(function (c) {
    return c.addAll(['./', 'index.html', 'app.js', 'app.css', 'version.json']).catch(function () {});
  }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  var k = chave(req.url);
  e.respondWith(fetch(req).then(function (r) {
    if (r.ok) {
      var copia = r.clone();
      caches.open(CACHE).then(function (c) { return c.put(k, copia); }).catch(function () {});
    }
    return r;
  }).catch(function () {
    return caches.match(k).then(function (r) { return r || Response.error(); });
  }));
});
