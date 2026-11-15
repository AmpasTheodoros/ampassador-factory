/**
 * The Visual Composer page. Every pixel is a pure function of setT(t) (seek-safe, deterministic). All text arrives as
 * JSON in window.COMP and is rendered with textContent only. Kept free of backticks and dollar-brace so it can live in
 * a template literal. Layout follows AAF_DESIGN.zones: content stays between y=210 and y=1270, captions live in
 * 1330-1500, platform UI margins are left empty.
 */
export const COMPOSER_PAGE = `<!doctype html>
<html><head><meta charset="utf-8">
<style>
*{box-sizing:border-box;margin:0;padding:0}
html,body{width:100%;height:100%;overflow:hidden;background:#0c0f14}
#stage{position:relative;width:1080px;height:1920px;overflow:hidden;font-family:"Segoe UI",Arial,sans-serif;-webkit-font-smoothing:antialiased}
#bg{position:absolute;inset:0}
#vig{position:absolute;inset:0;pointer-events:none;background:radial-gradient(ellipse at 50% 40%,rgba(0,0,0,0) 45%,rgba(0,0,0,.55) 100%)}
#grain{position:absolute;inset:0;opacity:.05;pointer-events:none;background-image:radial-gradient(rgba(255,255,255,.9) .7px,transparent .9px);background-size:5px 5px}
#prog{position:absolute;left:72px;right:72px;top:150px;height:4px;border-radius:2px;background:rgba(255,255,255,.08);overflow:hidden}
#prog i{display:block;height:100%;width:0}
.scene{position:absolute;inset:0;opacity:0;will-change:transform,opacity}
.head{position:absolute;left:72px;right:72px;top:210px;font-size:76px;line-height:1.04;font-weight:700;letter-spacing:-.025em}
.head span,.kin span{display:inline-block;white-space:pre;will-change:transform,opacity}
.disc{position:absolute;right:72px;top:172px;font-size:28px;font-weight:600;letter-spacing:.02em;padding:6px 14px;border-radius:999px;border:1.5px solid;opacity:.85}
.kin{position:absolute;left:72px;right:72px;font-size:100px;line-height:1.02;font-weight:800;letter-spacing:-.035em}
.kin .ln{display:block;margin-bottom:22px}
.kin .em{position:relative}
.kin .ul{position:absolute;left:0;bottom:-6px;height:12px;border-radius:6px;width:0}
.rows{position:absolute;left:72px;right:72px;top:420px}
.row{position:absolute;left:0;right:0;height:30px;border-radius:9px;display:flex;align-items:center;gap:16px;padding:0 14px;overflow:hidden}
.row .ix{font-family:Bahnschrift,"Segoe UI";font-size:20px;width:30px;opacity:.7}
.row .sk{height:9px;border-radius:5px;opacity:.55}
.row .dot{margin-left:auto;width:12px;height:12px;border-radius:50%}
.cnt{position:absolute;right:72px;top:1210px;text-align:right}
.cnt .n{font-family:Bahnschrift,"Segoe UI";font-size:96px;font-weight:700;line-height:1;letter-spacing:-.02em}
.cnt .l{font-size:30px;font-weight:600;opacity:.8;margin-top:6px}
.statv{position:absolute;left:72px;right:72px;top:560px;text-align:center;font-family:Bahnschrift,"Segoe UI";font-weight:700;line-height:.9;letter-spacing:-.04em}
.statv .v{font-size:330px}
.statv .o{font-size:120px;opacity:.55}
.statc{position:absolute;left:110px;right:110px;top:1000px;text-align:center;font-size:46px;font-weight:600;line-height:1.2}
.shot{position:absolute;left:72px;width:936px;border-radius:26px;overflow:hidden}
.shot .cam{position:absolute;left:0;top:0;transform-origin:0 0}
.shot .cam img{display:block}
.shot .dim{position:absolute;inset:0;pointer-events:none}
.shot .ring{position:absolute;border-radius:14px;pointer-events:none}
.tag{position:absolute;font-size:24px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;padding:8px 16px;border-radius:999px}
.card{position:absolute;left:72px;right:72px;height:380px;border-radius:28px;padding:40px 48px;border:2px solid}
.card .t{font-size:30px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;opacity:.75}
.card .v{font-family:Bahnschrift,"Segoe UI";font-size:160px;font-weight:700;line-height:1;margin-top:18px;letter-spacing:-.03em}
.card .nt{font-size:34px;font-weight:600;margin-top:14px;opacity:.85}
.arrow{position:absolute;left:50%;width:6px;margin-left:-3px;border-radius:3px}
.proc{position:absolute;left:72px;right:72px;top:520px;height:640px}
.node{position:absolute;left:0;right:0;height:120px;border-radius:24px;border:2px solid;display:flex;align-items:center;padding:0 40px;font-size:44px;font-weight:700}
.node b{font-family:Bahnschrift;font-size:40px;margin-right:28px;opacity:.6}
.end{position:absolute;left:72px;right:72px;top:560px;text-align:center}
.end .ln{display:block;font-size:96px;line-height:1.04;font-weight:800;letter-spacing:-.03em}
.end .btn{display:inline-block;margin-top:70px;font-size:40px;font-weight:700;padding:26px 54px;border-radius:999px}
#caps{position:absolute;left:72px;right:72px;top:1330px;height:170px;display:flex;align-items:center;justify-content:center;text-align:center;font-size:52px;font-weight:700;line-height:1.22}
#caps span{display:inline-block;white-space:pre;padding:2px 8px;border-radius:10px;text-shadow:0 2px 16px rgba(0,0,0,.6)}
</style></head>
<body><div id="stage"><div id="bg"></div><div id="scenes"></div><div id="vig"></div><div id="grain"></div><div id="prog"><i></i></div><div id="caps"></div></div>
<script src="comp-data.js"></script>
<script>
(function(){
var C = window.COMP, D = C.design, $ = function(id){ return document.getElementById(id); };
function el(tag, cls, parent){ var e = document.createElement(tag); if (cls) e.className = cls; if (parent) parent.appendChild(e); return e; }
function cl(x){ return x < 0 ? 0 : x > 1 ? 1 : x; }
function out(x){ x = cl(x); return 1 - Math.pow(1 - x, 3); }
function io(x){ x = cl(x); return x < .5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; }
function back(x){ x = cl(x); var c = 1.4, c3 = c + 1; return 1 + c3 * Math.pow(x - 1, 3) + c * Math.pow(x - 1, 2); }
function lerp(a, b, k){ return a + (b - a) * k; }
function tone(n){ return n === "kept" ? D.kept : n === "lost" ? D.lost : n === "signal" ? D.signal : n === "muted" ? D.muted : D.paper; }
function rnd(i){ var x = Math.sin(i * 12.9898 + 78.233) * 43758.5453; return x - Math.floor(x); }
$("bg").style.background = "radial-gradient(ellipse at 30% 18%, " + D.panel + " 0%, " + D.ink + " 60%)";
$("prog").firstChild.style.background = D.signal;
$("caps").style.color = D.paper;

// words of a headline / line; *word* marks emphasis
function words(text){ return text.split(/\\s+/).filter(Boolean).map(function(w){ var em = /^\\*.*\\*[.,!?]?$/.test(w); return { w: w.replace(/\\*/g, ""), em: em }; }); }
function addWords(parent, text, color){
  var spans = [];
  // the space between words is its own text node, so an emphasis underline starts at the word, not at the space
  words(text).forEach(function(x, k){ if (k) parent.appendChild(document.createTextNode(" ")); var s = el("span", x.em ? "em" : "", parent); s.textContent = x.w; s.style.color = x.em ? D.signal : color; spans.push(s); });
  return spans;
}
function animWords(spans, lt, delay, step, motion){
  spans.forEach(function(s, k){
    var p = out((lt - delay - k * step) / .45);
    s.style.opacity = p;
    s.style.transform = motion === "slide" ? "translateX(" + (1 - p) * 60 + "px)" : motion === "scale" ? "scale(" + lerp(.85, 1, p) + ")" : motion === "none" ? "none" : "translateY(" + (1 - p) * 46 + "px)";
  });
}

var SC = C.scenes.map(function(s){
  var root = el("div", "scene", $("scenes")), acc = tone(s.accent), o = { s: s, root: root, acc: acc };
  if (s.message) { o.head = el("div", "head", root); o.headSpans = addWords(o.head, s.message, D.paper); if (s.layout === "center") o.head.style.top = "420px"; }
  if (s.disclosure !== "none") {
    var d = el("div", "disc", root);
    d.textContent = s.disclosureText || (s.disclosure === "real" ? "Real screen" : s.disclosure === "illustrative" ? "Illustration of real counts" : "Concept");
    d.style.color = s.disclosure === "real" ? D.kept : D.muted; d.style.borderColor = d.style.color;
  }
  var p = s.params || {};
  if (s.type === "kinetic") {
    var k = el("div", "kin", root); o.lines = [];
    (p.lines || []).forEach(function(line, i){ var ln = el("div", "ln", k); var spans = addWords(ln, line, tone((p.tones || [])[i] || "paper")); var ul = null;
      spans.forEach(function(sp){ if (sp.className === "em") { ul = el("i", "ul", sp); ul.style.background = D.signal; } });
      o.lines.push({ spans: spans, ul: ul }); });
    o.kin = k;
  }
  if (s.type === "rows") {
    var box = el("div", "rows", root), n = p.total || 0, lost = p.lost || 0, picks = [];
    var order = []; for (var i = 0; i < n; i++) order.push(i);
    order.sort(function(a, b){ return rnd(a + 7) - rnd(b + 7); });
    var lostSet = {}; order.slice(0, lost).forEach(function(i){ lostSet[i] = 1; });
    o.rows = [];
    for (var r = 0; r < n; r++) {
      var row = el("div", "row", box); row.style.background = D.panel; row.style.border = "1.5px solid " + D.line;
      var ix = el("span", "ix", row); ix.textContent = (r < 9 ? "0" : "") + (r + 1); ix.style.color = D.muted;
      var sk = el("span", "sk", row); sk.style.width = Math.round(260 + rnd(r) * 420) + "px"; sk.style.background = D.muted;
      var dot = el("span", "dot", row); dot.style.background = D.muted;
      o.rows.push({ el: row, dot: dot, sk: sk, lost: !!lostSet[r] });
    }
    var cnt = el("div", "cnt", root); o.cntN = el("div", "n", cnt); o.cntL = el("div", "l", cnt); o.cntL.textContent = p.rowLabel || "lines";
  }
  if (s.type === "stat") {
    var sv = el("div", "statv", root); o.sv = el("span", "v", sv); o.so = el("span", "o", sv); o.so.textContent = p.of ? " / " + p.of : "";
    o.sv.style.color = acc; o.target = p.value || "";
    if (p.caption) { var c2 = el("div", "statc", root); c2.textContent = p.caption; c2.style.color = D.paper; o.cap = c2; }
  }
  if (s.type === "screenshot") {
    var sc = C.screens[p.screen || 0]; var crop = p.crop || { x: 0, y: 0, w: 1, h: 1 };
    var cw = crop.w * sc.width, ch = crop.h * sc.height, scale = 936 / cw, h = Math.min(780, Math.round(ch * scale));
    var top = s.message ? 450 : 330;
    var card = el("div", "shot", root); card.style.top = top + "px"; card.style.height = h + "px"; card.style.boxShadow = "0 60px 140px rgba(0,0,0,.6), 0 0 0 2px " + D.line;
    var cam = el("div", "cam", card); var img = el("img", "", cam); img.src = sc.src; img.style.width = sc.width + "px"; img.style.height = sc.height + "px";
    var dim = el("div", "dim", card); var ring = el("div", "ring", card); ring.style.border = "5px solid " + D.signal;
    o.shot = { card: card, cam: cam, dim: dim, ring: ring, crop: crop, scale: scale, h: h, top: top, sc: sc, focus: p.focus || null };
  }
  if (s.type === "compare") {
    var b = el("div", "card", root), a = el("div", "card", root), ar = el("div", "arrow", root);
    [[b, p.before, D.lost], [a, p.after, D.kept]].forEach(function(x){ var c = x[0], d = x[1] || {};
      c.style.borderColor = x[2]; c.style.background = "linear-gradient(160deg," + D.panel + "," + D.ink + ")";
      var t = el("div", "t", c); t.textContent = d.title || ""; t.style.color = x[2];
      var v = el("div", "v", c); v.textContent = d.value || ""; v.style.color = D.paper;
      var nt = el("div", "nt", c); nt.textContent = d.note || ""; nt.style.color = D.paper; });
    b.style.top = "450px"; a.style.top = "900px"; ar.style.top = "836px"; ar.style.height = "56px"; ar.style.background = D.muted;
    o.cmp = { b: b, a: a, ar: ar };
  }
  if (s.type === "process") {
    var pr = el("div", "proc", root); o.nodes = [];
    (p.steps || []).forEach(function(st, i){ var nd = el("div", "node", pr); var bi = el("b", "", nd); bi.textContent = "0" + (i + 1); var tx = el("span", "", nd); tx.textContent = st;
      nd.style.top = (i * 170) + "px"; nd.style.color = D.paper; o.nodes.push(nd); });
  }
  if (s.type === "endcard") {
    var e = el("div", "end", root); o.endLines = [];
    (p.lines || []).forEach(function(line){ var ln = el("span", "ln", e); o.endLines.push(addWords(ln, line, D.paper)); });
    if (p.button) { var bt = el("span", "btn", e); bt.textContent = p.button; bt.style.background = D.signal; bt.style.color = D.ink; o.btn = bt; }
  }
  return o;
});

function sceneAt(t){ for (var i = C.scenes.length - 1; i >= 0; i--) if (t >= C.scenes[i].start - 1e-6) return i; return 0; }

function draw(o, lt, dur){
  var s = o.s, p = s.params || {};
  if (o.headSpans) animWords(o.headSpans, lt, .05, .06, s.motion);
  if (s.type === "kinetic") {
    var total = 0; o.lines.forEach(function(l){ total += l.spans.length; });
    var hgt = o.kin.offsetHeight; o.kin.style.top = Math.round(210 + (1060 - hgt) / 2) + "px";
    var k = 0;
    o.lines.forEach(function(l, li){
      var delay = .05 + li * Math.min(.9, dur * .35);
      animWords(l.spans, lt, delay, .07, s.motion);
      if (l.ul) l.ul.style.width = (100 * out((lt - delay - .5) / .5)) + "%";
    });
  }
  if (s.type === "rows") {
    var n = o.rows.length, phase = p.phase || "arrive", lostK = 0, backK = 0, y = 0;
    var arriveK = phase === "arrive" ? 1 : 0;
    if (phase === "lose") lostK = io((lt - .35) / Math.max(.8, dur * .55));
    if (phase === "restore") backK = io((lt - .25) / Math.max(.8, dur * .5));
    var lostNow = 0;
    o.rows.forEach(function(r, i){
      var a = arriveK ? out((lt - i * Math.min(.06, dur * .7 / n)) / .35) : 1;
      var gone = r.lost ? (phase === "lose" ? lostK : phase === "restore" ? 1 - backK : 0) : 0;
      var flash = r.lost && phase === "lose" ? cl(lostK * 3) : 0;
      var h = 30 * (1 - io(cl((gone - .35) / .65)));
      r.el.style.top = y + "px"; r.el.style.height = h + "px";
      r.el.style.opacity = a * (1 - cl((gone - .3) / .5));
      r.el.style.transform = "translateX(" + ((1 - a) * -80 + (r.lost ? gone * 60 : 0)) + "px)";
      var c = r.lost && phase === "lose" && flash > 0 ? D.lost : phase === "restore" ? (r.lost ? D.kept : D.kept) : D.muted;
      r.el.style.borderColor = r.lost && phase !== "arrive" ? (phase === "restore" ? D.kept : D.lost) : D.line;
      r.dot.style.background = c; r.sk.style.background = r.lost && phase === "lose" ? D.lost : D.muted;
      y += h + 8 * (1 - io(cl((gone - .35) / .65)));
      if (r.lost) lostNow += phase === "lose" ? lostK : phase === "restore" ? 1 - backK : 0;
    });
    var shown = phase === "arrive" ? Math.round(n * cl(lt / Math.max(.5, dur * .75))) : Math.round(n - lostNow);
    o.cntN.textContent = String(shown) + (phase === "arrive" ? "" : " / " + n);
    o.cntN.style.color = phase === "lose" && lostK > .1 ? D.lost : phase === "restore" ? D.kept : D.paper;
    o.cntL.textContent = phase === "arrive" ? (p.rowLabel || "lines") + " in" : (p.rowLabel || "lines") + " kept";
    o.cntL.style.color = D.paper;
  }
  if (s.type === "stat") {
    var tgt = parseFloat(String(o.target).replace(/[^0-9.]/g, "")) || 0, suffix = String(o.target).replace(/[0-9.,]/g, "");
    var v = Math.round(tgt * out(lt / Math.min(1.2, dur * .6)));
    o.sv.textContent = String(v) + suffix;
    o.sv.parentNode.style.transform = "scale(" + lerp(.92, 1, out(lt / .6)) + ")"; o.sv.parentNode.style.opacity = out(lt / .3);
    if (o.cap) { o.cap.style.opacity = out((lt - .5) / .5); o.cap.style.transform = "translateY(" + (1 - out((lt - .5) / .5)) * 30 + "px)"; }
  }
  if (s.type === "screenshot") {
    var sh = o.shot, k1 = out(lt / .8), push = 1 + .06 * io(lt / dur);
    sh.card.style.transform = "perspective(2200px) rotateX(" + (1 - k1) * 10 + "deg) translateY(" + (1 - k1) * 80 + "px) scale(" + lerp(.94, 1, k1) + ")";
    sh.card.style.opacity = cl(lt / .35);
    var z = sh.scale * push, cr = sh.crop, sc = sh.sc;
    var cx = (cr.x + cr.w / 2) * sc.width, cy = (cr.y + cr.h / 2) * sc.height;
    var tx = 468 - cx * z, ty = sh.h / 2 - cy * z;
    sh.cam.style.transform = "translate(" + tx + "px," + ty + "px) scale(" + z + ")";
    if (sh.focus) {
      var f = sh.focus, rk = out((lt - .7) / .5);
      var fx = f.x * sc.width * z + tx, fy = f.y * sc.height * z + ty, fw = f.w * sc.width * z, fh = f.h * sc.height * z;
      sh.ring.style.left = (fx - 10) + "px"; sh.ring.style.top = (fy - 10) + "px"; sh.ring.style.width = (fw + 20) + "px"; sh.ring.style.height = (fh + 20) + "px";
      sh.ring.style.opacity = rk; sh.ring.style.transform = "scale(" + lerp(1.08, 1, rk) + ")";
      sh.dim.style.background = "rgba(8,10,14," + (.42 * rk) + ")";
      sh.dim.style.clipPath = "polygon(0 0,100% 0,100% 100%,0 100%,0 " + fy + "px," + fx + "px " + fy + "px," + fx + "px " + (fy + fh) + "px," + (fx + fw) + "px " + (fy + fh) + "px," + (fx + fw) + "px " + fy + "px,0 " + fy + "px)";
    } else { sh.ring.style.opacity = 0; }
  }
  if (s.type === "compare") {
    var bk = out(lt / .5), ak = back((lt - Math.min(1.1, dur * .4)) / .6), rk2 = out((lt - Math.min(.8, dur * .3)) / .4);
    o.cmp.b.style.opacity = bk; o.cmp.b.style.transform = "translateY(" + (1 - bk) * 50 + "px)";
    o.cmp.a.style.opacity = cl(ak); o.cmp.a.style.transform = "translateY(" + (1 - ak) * 80 + "px) scale(" + lerp(.96, 1, cl(ak)) + ")";
    o.cmp.ar.style.opacity = rk2; o.cmp.ar.style.transform = "scaleY(" + rk2 + ")";
    o.cmp.b.style.filter = "saturate(" + lerp(1, .5, cl(ak)) + ")";
  }
  if (s.type === "process") {
    o.nodes.forEach(function(nd, i){ var k = out((lt - i * Math.min(.5, dur * .2)) / .45), act = i === (p.active || 0);
      nd.style.opacity = k; nd.style.transform = "translateX(" + (1 - k) * 70 + "px)";
      nd.style.borderColor = act ? D.signal : D.line; nd.style.background = act ? "rgba(244,183,64,.10)" : D.panel; });
  }
  if (s.type === "endcard") {
    o.endLines.forEach(function(sp, i){ animWords(sp, lt, .05 + i * .35, .06, "rise"); });
    if (o.btn) { var bk2 = back((lt - .7) / .5); o.btn.style.opacity = cl(bk2); o.btn.style.transform = "scale(" + lerp(.7, 1, cl(bk2)) + ")"; }
  }
}

// captions: phrase of up to 4 words in the caption band, the spoken word lit
var lastCap = "";
function caption(t, s){
  var box = $("caps");
  if (!C.captions || !s.captions) { box.textContent = ""; lastCap = ""; return; }
  var ws = C.words.filter(function(w){ return t >= w.chunkStart - .02 && t < w.chunkEnd + .02; });
  if (!ws.length) { box.textContent = ""; lastCap = ""; return; }
  var chunk = ws[0].chunk, key = String(chunk);
  var words_ = C.words.filter(function(w){ return w.chunk === chunk; });
  if (key !== lastCap) { box.textContent = ""; words_.forEach(function(w, k){ var sp = el("span", "", box); sp.textContent = (k ? " " : "") + w.w; }); lastCap = key; }
  var spans = box.children;
  words_.forEach(function(w, k){ var on = t >= w.a && t < w.b + .05; spans[k].style.color = on ? D.signal : D.paper; });
}

window.setT = function(t){
  var i = sceneAt(t), s = C.scenes[i], dur = s.end - s.start, lt = t - s.start;
  $("prog").firstChild.style.width = (100 * t / C.total) + "%";
  var tr = s.transition === "cut" ? 0 : .38;
  SC.forEach(function(o, j){ if (j !== i && j !== i - 1) o.root.style.opacity = 0; });
  var cur = SC[i], prev = i > 0 ? SC[i - 1] : null, k = tr ? io(lt / tr) : 1;
  draw(cur, lt, dur);
  cur.root.style.opacity = s.transition === "fade" || s.transition === "cut" ? k : 1;
  cur.root.style.transform = s.transition === "push" ? "translateX(" + (1 - k) * 1080 + "px)" : "none";
  cur.root.style.clipPath = s.transition === "wipe" ? "inset(0 " + (1 - k) * 100 + "% 0 0)" : "none";
  if (prev) {
    if (k < 1) { draw(prev, prev.s.end - prev.s.start, prev.s.end - prev.s.start); prev.root.style.opacity = s.transition === "push" ? 1 : 1 - k; prev.root.style.transform = s.transition === "push" ? "translateX(" + (-k * 1080) + "px)" : "none"; prev.root.style.clipPath = "none"; }
    else prev.root.style.opacity = 0;
  }
  caption(t, s);
};
window.setT(0);
window.ready = true;
})();
</script></body></html>`;
