/* Indicador LION - app da TV.
   ES5 puro (TVs antigas): sem arrow, template literal, classes, Promise ou fetch.
   Contrato com a Edge Function `tv`: ver CONTRATO.md. */
var EDGE = 'https://nzrclbiypjexstlepiby.supabase.co/functions/v1/tv';

var VERSAO = window.APP_VERSAO || '';   // versao carregada (definida pelo carregador do index.html)
var DIAS = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'];
var MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

var token = ler('indicador_token');
var dados = null;         // ultima resposta 'ativa' em exibicao
var offset = 0;           // relogio do servidor - relogio local (ms)
var recarregarBase;       // recarregar_em visto na 1a resposta desta carga (undefined = ainda nao visto)
var pendente = null;      // {expira: ms} enquanto mostra o codigo de pareamento
var idx = 0;              // tela atual da rotacao
var tRotacao = null, tCiclo = null;
var semRedeDesde = null;
var emEspera = false;     // tela de espera ligada pelo PCP
var baixando = false;     // download da imagem de espera em andamento
var IMG_OK = /^data:image\/(jpeg|png);base64,[A-Za-z0-9+\/]+={0,2}$/;
var imgEspera = null;     // {versao, imagem} salvo na TV (so baixa de novo quando a versao muda)
try { imgEspera = JSON.parse(ler('indicador_espera')); } catch (e) {}
var fotos = {};           // id -> imagem das telas do tipo "imagem" (cache em memoria)
var baixandoFoto = {};    // id -> true enquanto baixa
var molduraUlt = null;    // html do topo da moldura em exibicao (so redesenha se mudar)

/* ---------- utilitarios ---------- */
function $(id) { return document.getElementById(id); }
function ler(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
function gravar(k, v) {
  try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {}
}
function esc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function dois(n) { return (n < 10 ? '0' : '') + n; }
/* A moldura (topo + rodape) esta em TODAS as telas: so a classe 'espera' varia. */
function classeBody() { document.body.className = 'moldura' + (emEspera ? ' espera' : ''); }
function fmt(n) { return String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, '.'); }

/* ISO 8601 -> ms. Date.parse de TV antiga falha com microssegundos e "+00:00". */
function iso(s) {
  var m = /^(\d{4})-(\d\d)-(\d\d)[T ](\d\d):(\d\d):(\d\d)(\.\d+)?(Z|([+-])(\d\d):?(\d\d))?$/.exec(s || '');
  if (!m) return NaN;
  var t = Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6], m[7] ? Math.round(parseFloat(m[7]) * 1000) : 0);
  if (m[9]) t -= (m[9] === '-' ? -1 : 1) * (m[10] * 60 + +m[11]) * 60000;
  return t;
}

/* Hora de Sao Paulo a partir do relogio corrigido pelo servidor (independe do fuso da TV).
   ponytail: UTC-3 fixo (Brasil sem horario de verao desde 2019); se voltar, trocar por Intl. */
function agoraSP() { return new Date(Date.now() + offset - 3 * 3600000); }
function hhmm(d) { return dois(d.getUTCHours()) + ':' + dois(d.getUTCMinutes()); }

/* XHR com timeout manual (padrao 10 s; xhr.timeout nao existe em navegador antigo). cb(erro, json) */
function xhr(metodo, url, corpo, cb, ms) {
  var x = new XMLHttpRequest(), fim = false;
  var t = setTimeout(function () { acabar('timeout'); try { x.abort(); } catch (e) {} }, ms || 10000);
  function acabar(err, d) {
    if (fim) return;
    fim = true;
    clearTimeout(t);
    cb(err, d);
  }
  x.onreadystatechange = function () {
    if (x.readyState !== 4) return;
    var d = null;
    try { d = JSON.parse(x.responseText); } catch (e) {}
    if (x.status >= 200 && x.status < 300 && d) acabar(null, d);
    else acabar((d && d.erro) || ('http ' + x.status));
  };
  try {
    x.open(metodo, url, true);
    /* text/plain = requisicao "simples", sem preflight CORS */
    if (corpo) x.setRequestHeader('Content-Type', 'text/plain');
    x.send(corpo ? JSON.stringify(corpo) : null);
  } catch (e) { acabar(e.message || 'erro'); }
}

function gerarSegredo() {
  var b = [], i, h = '', c = window.crypto || window.msCrypto;
  if (c && c.getRandomValues && window.Uint8Array) {
    var a = new Uint8Array(32);
    c.getRandomValues(a);
    for (i = 0; i < 32; i++) b.push(a[i]);
  } else {
    for (i = 0; i < 32; i++) b.push(Math.floor(Math.random() * 256));
  }
  for (i = 0; i < 32; i++) h += (b[i] < 16 ? '0' : '') + b[i].toString(16);
  return h;
}

/* ---------- conexao ---------- */
function semRede() {
  if (semRedeDesde) return;
  semRedeDesde = hhmm(agoraSP());
  $('aviso').innerHTML = 'Sem conexão desde ' + semRedeDesde;
  $('aviso').style.display = 'block';
}
function comRede() {
  semRedeDesde = null;
  $('aviso').style.display = 'none';
}

function agendar(ms) {
  clearTimeout(tCiclo);
  tCiclo = setTimeout(ciclo, ms);
}

/* Ciclo principal: pergunta o estado da TV (3 s pareando, 60 s ativa).
   A resposta ja traz os dados das telas, entao numero novo aparece em ate 1 min.
   PCP > TVs considera online quem foi visto nos ultimos 150 s (ONLINE_MS em js/tvs.js). */
var CICLO_ATIVA_MS = 60000;
function ciclo() {
  /* token ausente ou corrompido (a Edge recusaria com 400 para sempre) -> novo pareamento */
  if (!token || !/^[0-9a-f]{64}$/i.test(token)) { parear(); return; }
  /* horario de funcionamento: fora das 4h-20h (SP) nao consulta o servidor; confere de novo em 1 min */
  var h = agoraSP().getUTCHours();
  if (h < 4 || h >= 20) { agendar(60000); return; }
  xhr('POST', EDGE, { acao: 'estado', token: token, app_versao: VERSAO }, function (err, r) {
    if (err) { semRede(); agendar(pendente ? 3000 : CICLO_ATIVA_MS); return; }
    comRede();
    var ag = iso(r.agora);
    if (!isNaN(ag)) offset = ag - Date.now();
    if (r.status === 'ativa') { ativa(r); agendar(CICLO_ATIVA_MS); }
    else if (r.status === 'pendente') { mostrarCodigo(r.codigo, r.expira_em); agendar(3000); }
    else if (r.status === 'expirado') parear();
    else if (r.status === 'revogada') { gravar('indicador_ultimo', null); parear(); }
    else agendar(CICLO_ATIVA_MS);
  });
}

/* Novo segredo -> `iniciar` -> mostra o codigo. O segredo so vira token depois que o servidor aceitou. */
function parear() {
  token = null;
  gravar('indicador_token', null);
  if (!pendente) mostrarCodigo('', '');
  var segredo = gerarSegredo();
  xhr('POST', EDGE, { acao: 'iniciar', segredo: segredo }, function (err, r) {
    if (err || !r.codigo) { semRede(); agendar(3000); return; }   // ciclo sem token tenta de novo
    comRede();
    token = segredo;
    gravar('indicador_token', token);
    mostrarCodigo(r.codigo, r.expira_em);
    agendar(3000);
  });
}

function mostrarCodigo(codigo, expira) {
  sairEspera();
  classeBody();
  clearTimeout(tRotacao);
  tRotacao = null;
  dados = null;
  pendente = { expira: iso(expira) };
  codigo = String(codigo || '');
  $('mNome').innerHTML = 'Indicador LION';
  $('mPontos').innerHTML = '';
  moldura(null);
  $('tela').innerHTML = '<div class="parear">' +
    '<div class="par-inst">Aprove este código no <b>PCP &gt; TVs</b></div>' +
    '<div class="par-cod">' + (codigo ? esc(codigo.slice(0, 3)) + ' ' + esc(codigo.slice(3)) : '&middot; &middot; &middot;') + '</div>' +
    '<div class="par-exp" id="expira"></div></div>';
  tique();
}

/* ---------- TV ativa ---------- */
function ativa(r) {
  gravar('indicador_ultimo', JSON.stringify(r));
  var rec = r.recarregar_em || null;
  if (recarregarBase === undefined) recarregarBase = rec;
  else if (rec !== recarregarBase) { location.reload(); return; }
  aplicar(r);
}

/* Telas novas (versao_config mudou) reiniciam a rotacao; senao so atualiza os numeros. */
function aplicar(r) {
  if (!r.telas) r.telas = [];
  var nova = emEspera || !dados || r.versao_config !== dados.versao_config || r.telas.length !== dados.telas.length;
  dados = r;
  pendente = null;
  $('mNome').innerHTML = esc(r.nome);
  moldura(r.topo);
  if (r.espera) { entrarEspera(r); return; }
  sairEspera();
  if (nova || !tRotacao) { prepararFotos(r.telas); idx = 0; mostrar(); } else desenhar();
}

/* ---------- tela de espera: so a imagem e, embaixo, data e hora ---------- */
function entrarEspera(r) {
  clearTimeout(tRotacao);
  tRotacao = null;
  if (!emEspera) {
    emEspera = true;
    classeBody();
    desenharEspera();
  }
  if (r.espera_versao != null && (!imgEspera || imgEspera.versao !== r.espera_versao)) baixarImagem();
}

function sairEspera() {
  if (!emEspera) return;
  emEspera = false;
  classeBody();
}

function desenharEspera() {
  var img = imgEspera && typeof imgEspera.imagem === 'string' && IMG_OK.test(imgEspera.imagem) ? imgEspera.imagem : null;
  $('mPontos').innerHTML = '';
  $('tela').innerHTML = '<div class="esp-img" id="espImg">' + (img ? '' : 'LION') + '</div>' +
    '<div class="esp-rel"><span class="esp-hora" id="relHora"></span><span class="esp-data" id="relData"></span></div>';
  if (img) $('espImg').style.backgroundImage = 'url("' + img + '")';
  tique();
}

/* Baixa a imagem so quando a versao mudou; se falhar, tenta no proximo ciclo (15 s). */
function baixarImagem() {
  if (baixando) return;
  baixando = true;
  xhr('POST', EDGE, { acao: 'imagem', token: token }, function (err, r) {
    baixando = false;
    if (err || !r || r.versao == null) return;
    imgEspera = { versao: r.versao, imagem: typeof r.imagem === 'string' && IMG_OK.test(r.imagem) ? r.imagem : null };
    gravar('indicador_espera', JSON.stringify(imgEspera));
    if (emEspera) desenharEspera();
  }, 60000);
}

/* ---------- telas de imagem (avisos) ----------
   A imagem de um id nunca muda (trocar no PCP = enviar outra, com outro id), entao
   fica em cache: memoria + localStorage (se couber; se nao couber, so memoria). */
function fotoGuardada(id) {
  if (fotos[id]) return fotos[id];
  var v = ler('indicador_foto_' + id);
  if (v && IMG_OK.test(v)) { fotos[id] = v; return v; }
  return null;
}

/* Se falhar, a tela mostra "Carregando" e tenta de novo na proxima vez que aparecer. */
function baixarFoto(id) {
  if (!id || baixandoFoto[id] || !token) return;
  baixandoFoto[id] = true;
  xhr('POST', EDGE, { acao: 'foto', token: token, id: id }, function (err, r) {
    baixandoFoto[id] = false;
    if (err || !r || typeof r.imagem !== 'string' || !IMG_OK.test(r.imagem)) return;
    fotos[id] = r.imagem;
    gravar('indicador_foto_' + id, r.imagem);
    var t = dados && !emEspera && dados.telas[idx];
    if (t && t.tipo === 'imagem' && t.imagem === id) desenhar();
  }, 60000);
}

/* Telas novas: apaga do cache as imagens que sairam e ja baixa as que entraram. */
function prepararFotos(telas) {
  var usadas = {}, i, k;
  for (i = 0; i < telas.length; i++) if (telas[i].tipo === 'imagem' && telas[i].imagem) usadas[telas[i].imagem] = true;
  for (k in fotos) if (!usadas[k]) delete fotos[k];
  try {
    for (i = localStorage.length - 1; i >= 0; i--) {
      k = localStorage.key(i);
      if (k && k.indexOf('indicador_foto_') === 0 && !usadas[k.slice(15)]) localStorage.removeItem(k);
    }
  } catch (e) {}
  for (k in usadas) if (!fotoGuardada(k)) baixarFoto(k);
}

function mostrar() {
  clearTimeout(tRotacao);
  tRotacao = null;
  var telas = dados.telas;
  if (!telas.length) {
    classeBody();
    $('tela').innerHTML = '<div class="msg">Nenhuma tela configurada para ' + esc(dados.nome) + '</div>';
    $('mPontos').innerHTML = '';
    return;
  }
  if (idx >= telas.length) idx = 0;
  desenhar();
  tRotacao = setTimeout(function () {
    idx = (idx + 1) % dados.telas.length;
    mostrar();
  }, Math.max(5, Number(telas[idx].segundos) || 15) * 1000);
}

function desenhar() {
  var t = dados.telas[idx], i, p = '', img = null;
  classeBody();
  moldura(dados.topo);
  if (t.tipo.indexOf('ind_') === 0) {
    $('tela').innerHTML = '<div class="pn-corpo">' + corpoHtml(t) + '</div>';
  } else if (t.tipo === 'imagem') {
    img = fotoGuardada(t.imagem);
    if (!img) baixarFoto(t.imagem);
    $('tela').innerHTML = img ? '<div class="foto" id="foto"></div>' : '<div class="msg">Carregando imagem...</div>';
    if (img) $('foto').style.backgroundImage = 'url("' + img + '")';
  } else {
    $('tela').innerHTML = t.tipo === 'relogio'
      ? '<div class="relogio"><div class="rel-hora" id="relHora"></div><div class="rel-data" id="relData"></div></div>'
      : fluxo(t);
  }
  if (dados.telas.length > 1) {
    for (i = 0; i < dados.telas.length; i++) p += '<span class="ponto' + (i === idx ? ' on' : '') + '"></span>';
  }
  $('mPontos').innerHTML = p;
  tique();
}

/* Ranking ja vem agregado; aqui so a largura da barra relativa ao maior. */
function fluxo(t) {
  var itens = t.itens || [], max = 0, i, h = '';
  var titulo = t.titulo || (t.tipo === 'fluxo_maquinas' ? 'Produção por máquina' : 'Produção por operador');
  for (i = 0; i < itens.length; i++) if (Number(itens[i].qtd) > max) max = Number(itens[i].qtd);
  /* mais de 12 itens: duas colunas; altura da linha cabe em ~58vh */
  var porCol = itens.length > 12 ? Math.ceil(itens.length / 2) : itens.length;
  var alt = Math.min(9, 46 / Math.max(porCol, 1));
  var est = 'height:' + alt.toFixed(2) + 'vh;font-size:' + (alt * 0.58).toFixed(2) + 'vh';
  for (i = 0; i < itens.length; i++) {
    var w =max > 0 ? Math.max(1, Number(itens[i].qtd) / max * 100) : 0;
    if (i % porCol === 0) h += (i ? '</div>' : '') + '<div class="col">';
    h += '<div class="linha" style="' + est + '">' +
      '<div class="pos">' + (i + 1) + '</div>' +
      '<div class="nm">' + esc(itens[i].nome) + '</div>' +
      '<div class="trilho"><div class="barra" style="width:' + w.toFixed(1) + '%"></div></div>' +
      '<div class="qtd">' + fmt(itens[i].qtd) + '</div></div>';
  }
  h = itens.length ? h + '</div>' : '<div class="msg">Sem produção registrada hoje</div>';
  return '<div class="cab"><div class="titulo">' + esc(titulo) + '</div>' +
    '<div class="total"><div class="total-num">' + fmt(t.total) + '</div><div class="total-rot">Total do dia</div></div></div>' +
    '<div class="lista">' + h + '</div>';
}

/* ---------- painel de eficiencia ----------
   Faixa do topo e hora ficam fixas; o corpo mostra um indicador por vez (gira a cada
   segundos_corpo). Tudo chega pronto do banco; valor null = sem dado ainda (mostra "-"). */
var SINAIS = { verde: 'Verde', amarelo: 'Amarelo', laranja: 'Laranja', vermelho: 'Vermelho', sem_dados: 'Sem dados' };

function inteiroPct(v) { return v == null ? '-' : Math.round(Number(v)) + '%'; }
function dec1(v) { return String(Math.round((Number(v) || 0) * 10) / 10).replace('.', ','); }

/* Moldura fixa: topo (eficiencia mensal, maquinas, entregues, sinal) e rodape (nome, pontos, hora)
   ficam na tela o tempo todo, em TODAS as telas (inclusive pareamento e espera). Os dados vem de
   `topo` na resposta de tv_estado; sem dados (pareamento, sem rede) tudo mostra "-" e sinal cinza. */
function moldura(tp) {
  var h = topoMoldura(tp || {});
  if (h === molduraUlt) return;
  molduraUlt = h;
  $('mTopo').innerHTML = h;
}

function topoMoldura(tp) {
  var st = tp.setor || {}, sn = SINAIS[tp.sinal] ? tp.sinal : 'sem_dados';
  var larg = st.pct == null ? 0 : Math.min(100, Math.max(0, Number(st.pct)));
  return '<div class="mc mc-efi"><div class="pn-rot">Eficiência mensal</div><div class="pn-val">' + inteiroPct(tp.eficiencia) + '</div></div>' +
    '<div class="mc"><div class="pn-rot">Finalizadas' + (st.chave && st.chave !== 'montagem_final' ? ' - ' + esc(st.nome || '') : '') + '</div><div class="pn-val">' + inteiroPct(st.pct) + '</div>' +
      '<div class="pn-mini"><div class="pn-mini-b" style="width:' + larg.toFixed(1) + '%"></div></div></div>' +
    '<div class="mc mc-sin"><div class="sinal sn-' + sn + '"></div></div>';
}

/* Cada indicador e uma tela da rotacao (ind_linha, ind_montador, ind_faltam, ind_media);
   o banco ja manda id, titulo e dados dentro da propria tela. */
function corpoHtml(b) {
  if (b.id === 'faltam_semana') return faltamSemana(b);
  if (b.id === 'media_setor') return produtividadeTabela(b);
  if (b.id === 'por_linha' || b.id === 'por_montador') return barrasPainel(b.titulo, b.itens, 'qtd', true);
  return '<div class="pn-vazio">Sem indicador</div>';
}

/* Lista de barras do corpo. itens null = dado ainda nao existe. rank: mostra a posicao. */
function barrasPainel(titulo, itens, chave, rank) {
  var h = '<div class="pn-bt">' + esc(titulo) + '</div>', max = 0, i, w, v;
  if (itens == null) return h + '<div class="pn-vazio">Aguardando dados</div>';
  if (!itens.length) return h + '<div class="pn-vazio">Sem produção registrada</div>';
  for (i = 0; i < itens.length; i++) if (Number(itens[i][chave]) > max) max = Number(itens[i][chave]);
  var porCol = itens.length > 6 ? Math.ceil(itens.length / 2) : itens.length;
  var alt = Math.min(8, 40 / Math.max(porCol, 1));
  var est = 'height:' + alt.toFixed(2) + 'vh;font-size:' + (alt * 0.58).toFixed(2) + 'vh';
  var l = '';
  for (i = 0; i < itens.length; i++) {
    w = max > 0 ? Math.max(1, Number(itens[i][chave]) / max * 100) : 0;
    v = chave === 'media' ? dec1(itens[i][chave]) : fmt(itens[i][chave]);
    if (i % porCol === 0) l += (i ? '</div>' : '') + '<div class="col">';
    l += '<div class="linha" style="' + est + '">' + (rank ? '<div class="pos">' + (i + 1) + '</div>' : '') +
      '<div class="nm">' + esc(itens[i].nome) + '</div>' +
      '<div class="trilho"><div class="barra" style="width:' + w.toFixed(1) + '%"></div></div>' +
      '<div class="qtd">' + v + '</div></div>';
  }
  return h + '<div class="lista' + (rank ? '' : ' sem-rank') + '">' + l + '</div></div>';
}

function faltamSemana(b) {
  var h = '<div class="pn-bt">' + esc(b.titulo) + '</div>';
  if (b.plano == null) return h + '<div class="pn-vazio">Aguardando plano da semana</div>';
  var p = Number(b.plano) > 0 ? Math.min(100, Number(b.feitas) / Number(b.plano) * 100) : 0;
  return h + '<div class="pn-falt"><div class="pn-falt-n">' + fmt(b.faltam) + '</div>' +
    '<div class="pn-falt-r">máquinas faltam</div>' +
    '<div class="trilho pn-falt-t"><div class="barra" style="width:' + p.toFixed(1) + '%"></div></div>' +
    '<div class="pn-falt-s">' + fmt(b.feitas) + ' feitas de ' + fmt(b.plano) + ' no plano da semana</div></div>';
}

/* Produtividade de UM setor (o escolhido na tela): media da semana grande a esquerda, dias em lista a direita.
   Verde = bateu a meta, vermelho = abaixo. Dia sem dado mostra "-". */
var DIAS3 = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

function diaSemanaIso(iso) {
  var p = iso.split('-');
  return new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])).getUTCDay();
}
function pct1(v) { return v == null ? '-' : dec1(v) + '%'; }
function pdClasse(v, meta) {
  if (v == null) return 'pd-nd';
  if (meta == null) return '';
  return Number(v) >= Number(meta) ? 'pd-ok' : 'pd-ruim';
}

function produtividadeTabela(b) {
  var h = '<div class="pn-bt">' + esc(b.titulo) +
    (b.semana ? ' <span class="pd-sem">semana de ' + b.semana.slice(8, 10) + '/' + b.semana.slice(5, 7) + '</span>' : '') + '</div>';
  var itens = b.itens, it, dias, i, l = '', v;
  if (itens == null) return h + '<div class="pn-vazio">Aguardando dados</div>';
  if (!itens.length) return h + '<div class="pn-vazio">Setor não encontrado na planilha</div>';
  if (itens.length > 1) return h + '<div class="pn-vazio">Escolha o setor na configuração da TV</div>';
  it = itens[0];
  dias = (it.dias || []).slice().sort(function (x, y) { return x.data < y.data ? -1 : x.data > y.data ? 1 : 0; });
  for (i = 0; i < dias.length; i++) {
    v = dias[i].prod;
    l += '<div class="pd-dia"><span>' + DIAS3[diaSemanaIso(dias[i].data)] + ' ' + dias[i].data.slice(8, 10) + '/' + dias[i].data.slice(5, 7) +
      '</span><b class="' + pdClasse(v, it.meta) + '">' + pct1(v) + '</b></div>';
  }
  return h + '<div class="pd-wrap"><div class="pd-med"><div class="pd-rot">Média da semana</div>' +
    '<div class="pd-big ' + pdClasse(it.media, it.meta) + '">' + pct1(it.media) + '</div>' +
    '<div class="pd-rot">Meta ' + pct1(it.meta) + '</div></div>' +
    '<div class="pd-lista">' + l + '</div></div>';
}

/* Relogio: cabecalho, tela relogio e contagem do pareamento (a cada 1 s). */
function tique() {
  var d = agoraSP(), hm = hhmm(d), e;
  $('mHora').innerHTML = hm;
  e = $('relHora');
  if (e) {
    e.innerHTML = hm;
    var dia = DIAS[d.getUTCDay()];
    $('relData').innerHTML = dia.charAt(0).toUpperCase() + dia.slice(1) + ', ' + d.getUTCDate() +
      ' de ' + MESES[d.getUTCMonth()] + ' de ' + d.getUTCFullYear();
  }
  e = $('expira');
  if (e) {
    if (!pendente || isNaN(pendente.expira)) { e.innerHTML = 'Gerando código...'; return; }
    var s = Math.max(0, Math.round((pendente.expira - Date.now() - offset) / 1000));
    e.innerHTML = s > 0 ? 'Expira em ' + Math.floor(s / 60) + ':' + dois(s % 60) : 'Código expirado, gerando outro...';
  }
}

/* Publicacao nova (version.json mudou) -> recarrega com os arquivos novos. */
function checarVersao() {
  xhr('GET', 'version.json?t=' + new Date().getTime(), null, function (err, r) {
    if (!err && r.versao != null && String(r.versao) !== VERSAO) location.reload();
  });
}

/* ---------- inicio ---------- */
(function () {
  /* sem internet ao abrir: mostra o ultimo dado salvo enquanto tenta */
  var u = ler('indicador_ultimo');
  if (token && u) { try { aplicar(JSON.parse(u)); } catch (e) {} }
  classeBody();
  if (!dados) { moldura(null); $('tela').innerHTML = '<div class="msg">Conectando...</div>'; }
  tique();
  setInterval(tique, 1000);
  setInterval(checarVersao, 15000);
  ciclo();
  if ('serviceWorker' in navigator) {
    try { navigator.serviceWorker.register('sw.js').then(null, function () {}); } catch (e) {}
  }
})();
