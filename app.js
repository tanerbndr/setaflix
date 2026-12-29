// ── STATE ──
const S={
  user:'',room:'',isHost:false,mode:'youtube',members:{},fbReady:false,
  myId:'u_'+Math.random().toString(36).substr(2,8),
  db:null,hls:null,pendingCookies:null,_autoloadPending:null,_hasAutoload:false,
  _directLoad:false,_audioUrl:null,_subtitleUrl:null,
  _audioHls:null,_audioEl:null,_audioSync:null,_hasExtAudio:false,
  hostCtrlLocked:false,
  allowedIds:{},
  _reconnectTimer:null,_pendingSeek:null,_stateLoaded:false
};
const SPEEDS=[0.5,0.75,1,1.25,1.5,2];
let _spdIdx=2;
const COLORS=['#6c47ff','#a78bfa','#38bdf8','#22d3a0','#fbbf24','#f87171','#fb923c','#e879f9'];

// ── AUTOLOAD ──
function checkAutoload(){
  const p=new URLSearchParams(window.location.search),al=p.get('autoload');
  if(!al)return;
  S._directLoad=p.get('direct')==='1';
  S._audioUrl=p.get('audio')?decodeURIComponent(p.get('audio')):null;
  S._subtitleUrl=p.get('subtitle')?decodeURIComponent(p.get('subtitle')):null;
  S.pendingCookies=p.get('cookies')?decodeURIComponent(p.get('cookies')):null;
  if(p.get('proxyBase'))localStorage.setItem('sf_proxy_base',decodeURIComponent(p.get('proxyBase')));
  if(p.get('proxyKey'))localStorage.setItem('sf_proxy_key',decodeURIComponent(p.get('proxyKey')));
  window.history.replaceState({},'',window.location.pathname);
  const doLoad=()=>{S._hasAutoload=false;document.getElementById('vurl').value=decodeURIComponent(al);srcMode('url');loadVideo();};
  if(document.getElementById('room').classList.contains('on'))doLoad();
  else{
    S._autoloadPending=doLoad;S._hasAutoload=true;
    document.getElementById('cn').value=localStorage.getItem('sf_last_name')||'Taner';
    createRoom();
  }
}
window.addEventListener('load',checkAutoload);

// Davet linki: ?oda=KOD — kodu doldurur, kişi yalnızca adını yazar
window.addEventListener('load',()=>{
  const code=new URLSearchParams(location.search).get('oda');
  if(!code)return;
  history.replaceState({},'',location.pathname);
  ltab('join');
  document.getElementById('rc').value=code.trim().toUpperCase().slice(0,8);
  document.getElementById('jn').value=localStorage.getItem('sf_last_name')||'';
});

// Oda sahibi sayfayı yenileyip dönünce yetkisini korusun
function myRooms(){try{return JSON.parse(localStorage.getItem('sf_my_rooms'))||[];}catch(e){return [];}}

// ── LOBBY ──
function ltab(t){
  document.querySelectorAll('.tab').forEach((b,i)=>b.classList.toggle('on',(i===0&&t==='create')||(i===1&&t==='join')));
  document.getElementById('p-create').classList.toggle('on',t==='create');
  document.getElementById('p-join').classList.toggle('on',t==='join');
}
function createRoom(){
  const name=v('cn')||'Misafir';
  S.user=name;S.room=genCode();S.isHost=true;
  localStorage.setItem('sf_my_rooms',JSON.stringify([S.room,...myRooms()].slice(0,20)));
  enterRoom();
  if(S.fbReady)fbJoin();
  sysmsg('Oda oluşturuldu: '+S.room);
  sysmsg(name+' odaya katıldı.');
  toast('Oda hazır! Kodu paylaş: '+S.room);
}
let _joining=false;
async function joinRoom(){
  if(_joining)return;
  const name=v('jn')||'Misafir';
  const code=v('rc').toUpperCase();
  if(!code){toast('Oda kodu gir!');return;}
  if(!S.fbReady){toast('Bağlantı kuruluyor, birkaç saniye sonra tekrar dene');return;}
  _joining=true;
  try{
    const r=S.db.ref('rooms/'+code.replace(/[.#$\[\]\/]/g,'_'));
    const has=Promise.all([r.child('members').once('value'),r.child('chat').limitToLast(1).once('value')]).then(a=>a.some(s=>s.exists()));
    const found=await Promise.race([has,new Promise((_,no)=>setTimeout(no,10000))]);
    if(!found){toast('Bu kodla oda yok — kodu kontrol et (0 ile O karışabilir)');return;}
  }catch(e){toast('Odaya ulaşılamadı — internetini kontrol et');return;}
  finally{_joining=false;}
  S.user=name;S.room=code;S.isHost=myRooms().includes(code);
  enterRoom();
  if(S.fbReady)fbJoin();
  sysmsg(name+' odaya katıldı.');
  toast('Odaya katıldın!');
}
function enterRoom(){
  localStorage.setItem('sf_last_room',S.room);
  localStorage.setItem('sf_last_name',S.user);
  show('room');hide('lobby');
  document.getElementById('dcode').textContent=S.room;
  addMember(S.myId,S.user,S.isHost);
  renderMembers();
  if(window.innerWidth<=640)document.getElementById('mob-tog').style.display='flex';
  if(S.isHost){document.getElementById('btn-hostctrl').style.display='';}

  if(S._autoloadPending){setTimeout(S._autoloadPending,400);S._autoloadPending=null;}
}

// ── HOST KONTROL ──
function toggleHostControl(){
  if(!S.isHost)return;
  S.hostCtrlLocked=!S.hostCtrlLocked;
  if(S.fbReady)S.db.ref('rooms/'+S.room+'/hostctrl').set({locked:S.hostCtrlLocked,allowed:S.allowedIds});
  updateCtrlLock();
  toast(S.hostCtrlLocked?'Kontrol kilitlendi — sadece sen yönetiyorsun':'Kontrol serbest bırakıldı');
}
function toggleMemberPerm(memberId){
  if(!S.isHost||!S.members[memberId])return;
  const memberName=S.members[memberId].name;
  if(S.allowedIds[memberId])delete S.allowedIds[memberId];
  else S.allowedIds[memberId]=true;
  if(S.fbReady)S.db.ref('rooms/'+S.room+'/hostctrl').set({locked:S.hostCtrlLocked,allowed:S.allowedIds});
  renderMembers();
  toast(S.allowedIds[memberId]?memberName+' kontrol yetkisi aldı':memberName+' yetkisi alındı');
}
function canControl(){
  if(S.isHost)return true;
  if(!S.hostCtrlLocked)return true;
  return !!S.allowedIds[S.myId];
}
function updateCtrlLock(){
  const btn=document.getElementById('btn-hostctrl');
  if(S.isHost){
    btn.textContent=S.hostCtrlLocked?'🔒 Kilitli':'🔓 Serbest';
    btn.classList.toggle('locked',S.hostCtrlLocked);
  }
  const player=document.getElementById('player');
  if(!canControl())player.classList.add('ctrl-locked');
  else player.classList.remove('ctrl-locked');
  renderMembers();
}

// ── SYNC ──
function applySyncCmd(d){
  if(d.cmd==='load'){
    if(!S._stateLoaded)return;
    if(d.audioUrl)S._audioUrl=d.audioUrl;
    if(d.subtitleUrl)S._subtitleUrl=d.subtitleUrl;
    S._directLoad=!!d.direct;
    S._pendingSeek={time:0,playing:true,at:d.ts};
    loadVideoUrl(d.url,d.type,false);
    showSyncBar((d.name||'Birisi')+' video yükledi');
  }
  if(d.cmd==='yt')ytRemote(d);
  if(d.cmd==='subtitle'&&d.url){
    document.getElementById('suburl').value=d.url;
    setTimeout(()=>loadSubtitle(false),100);
    showSyncBar((d.name||'Birisi')+' altyazı ekledi');
  }
}
function syncNow(){
  if(_yt)ytSyncNow();
  else toast('Önce video yükle');
}
function showSyncBar(txt){
  const bar=document.getElementById('syncbar');
  bar.classList.remove('hidden');
  document.getElementById('sync-txt').textContent=txt;
  clearTimeout(bar._t);
  bar._t=setTimeout(()=>bar.classList.add('hidden'),3000);
}

// ── ODA KONTROL ──
function leaveRoom(){
  destroyHls();ytStop();
  if(typeof cleanupWebRTC==='function')cleanupWebRTC();
  if(S.fbReady&&S.db)S.db.ref('rooms/'+S.room+'/members/'+S.myId).remove();
  fbLeave();S.room='';
  hide('room');show('lobby');
  document.getElementById('vcont').innerHTML='<div class="vph" id="vph"><div class="vph-icon">▶</div><p>Video bekleniyor</p><small>Aşağıdan YouTube, m3u8 veya direkt URL ekle</small></div>';
  document.getElementById('msgs').innerHTML='';
  S.members={};S.hostCtrlLocked=false;S.allowedIds={};S._stateLoaded=false;
  document.getElementById('mob-tog').style.display='none';
  document.getElementById('sidebar').classList.remove('mob-open');
  document.getElementById('btn-hostctrl').style.display='none';
}
function copyCode(){navigator.clipboard?.writeText(location.origin+'/?oda='+S.room).catch(()=>{});toast('Davet linki kopyalandı 📋 Kod: '+S.room);}
function swtab(t){
  document.getElementById('st-chat').classList.toggle('on',t==='chat');
  document.getElementById('st-mem').classList.toggle('on',t==='members');
  document.getElementById('sp-chat').classList.toggle('on',t==='chat');
  document.getElementById('sp-mem').classList.toggle('on',t==='members');
}
function toggleMobSidebar(){document.getElementById('sidebar').classList.toggle('mob-open');}

// ── UTILS ──
function setProxyBase(){
  const cur=localStorage.getItem('sf_proxy_base')||'';
  const val=prompt('Tunnel URL gir:',cur);
  if(val!==null&&val.trim()){localStorage.setItem('sf_proxy_base',val.trim().replace(/\/$/,''));toast('Proxy URL kaydedildi ✓');}
}
function ytId(url){
  const pp=[/(?:youtube\.com\/watch\?v=)([a-zA-Z0-9_-]{11})/,/(?:youtu\.be\/)([a-zA-Z0-9_-]{11})/,/(?:youtube\.com\/embed\/)([a-zA-Z0-9_-]{11})/,/^([a-zA-Z0-9_-]{11})$/];
  for(const p of pp){const m=url.match(p);if(m)return m[1];}
  return null;
}
function v(id){return document.getElementById(id).value.trim();}
function show(id){document.getElementById(id).classList.add('on');}
function hide(id){document.getElementById(id).classList.remove('on');}
// Birbirine karışan 0/O ve 1/I/L kullanılmaz
function genCode(){const a='ABCDEFGHJKMNPQRSTUVWXYZ23456789';return Array.from(crypto.getRandomValues(new Uint32Array(6)),n=>a[n%a.length]).join('');}
function esc(s){return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');}
function fmt(s){if(isNaN(s)||!s)return'0:00';const m=Math.floor(s/60),sc=Math.floor(s%60);return m+':'+(sc<10?'0':'')+sc;}
let _tt;
function toast(msg){
  const t=document.getElementById('toast');
  t.textContent=msg;t.classList.add('on');
  clearTimeout(_tt);_tt=setTimeout(()=>t.classList.remove('on'),2800);
}
// ── PROXY WAKE ──
function wakeProxy(){
  const base=localStorage.getItem('sf_proxy_base')||'https://setaflix-proxy.onrender.com';
  const el=document.getElementById('proxy-ping');
  const dot=document.getElementById('proxy-ping-dot');
  const txt=document.getElementById('proxy-ping-txt');
  if(!el)return;
  el.style.display='flex';
  dot.className='pp-dot pulsing';
  txt.textContent='Proxy uyandırılıyor...';
  const t=Date.now();
  const ctrl=new AbortController();
  const tid=setTimeout(()=>ctrl.abort(),38000);
  const wkey=localStorage.getItem('sf_proxy_key')||'';
  fetch(base+'/proxy?key='+encodeURIComponent(wkey)+'&url=https://www.google.com/favicon.ico',{mode:'no-cors',signal:ctrl.signal})
    .then(()=>{
      clearTimeout(tid);
      const sec=Math.round((Date.now()-t)/1000);
      dot.className='pp-dot ready';
      txt.textContent=sec>4?'Proxy uyandı ('+sec+'s) ✓':'Proxy hazır ✓';
      setTimeout(()=>{el.classList.add('fade');setTimeout(()=>{el.style.display='none';},1200);},3500);
    })
    .catch(err=>{
      clearTimeout(tid);
      dot.className='pp-dot error';
      txt.textContent=err.name==='AbortError'?'Proxy zaman aşımı (>38s)':'Proxy yanıt vermedi';
    });
}
window.addEventListener('load',wakeProxy);

document.addEventListener('keydown',e=>{
  // Yalnızca lobi kutuları: şifre ekranında Enter arkada oda açmasın
  if(e.key==='Enter'&&e.target.matches('#lobby-card input')){
    const lob=document.getElementById('lobby');
    if(lob.classList.contains('on')){
      const cr=document.getElementById('p-create');
      if(cr.classList.contains('on'))createRoom();else joinRoom();
    }
  }
});
