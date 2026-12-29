// ── FIREBASE CONFIG ──
const FB_CFG={
  apiKey:"AIzaSyCbK26N5Nflnbm5266Ik3y5IWuYnlFlvig",
  authDomain:"watchtogether-c2963.firebaseapp.com",
  databaseURL:"https://watchtogether-c2963-default-rtdb.europe-west1.firebasedatabase.app",
  projectId:"watchtogether-c2963",
  appId:"1:906945713812:web:91b37199b40280da160681"
};

function initFB(cfg){
  try{
    if(firebase.apps.length)firebase.apps.forEach(a=>a.delete());
    firebase.initializeApp(cfg);
    S.db=firebase.database();S.fbReady=true;
    S.db.ref('.info/serverTimeOffset').on('value',s=>{S.timeOffset=s.val()||0;});
    toast('Firebase bağlandı ✓');return true;
  }catch(e){toast('Firebase hatası: '+e.message);return false;}
}
// Cihaz saatleri farklı olabilir; konum hesabı sunucu saatiyle yapılır
function serverNow(){return Date.now()+(S.timeOffset||0);}
function saveFirebase(){
  const cfg={apiKey:v('fb-apikey'),authDomain:v('fb-authdomain'),databaseURL:v('fb-dburl'),projectId:v('fb-projectid')};
  if(!cfg.apiKey||!cfg.databaseURL){toast('API Key ve Database URL zorunlu!');return;}
  localStorage.setItem('wt_fb',JSON.stringify(cfg));
  if(initFB(cfg)){document.getElementById('fb-modal').classList.add('hidden');if(S.room)fbJoin();}
}
function skipFirebase(){document.getElementById('fb-modal').classList.add('hidden');toast('Demo modda çalışıyor');}
function tryInitFB(n){
  if(typeof firebase!=='undefined'&&firebase.initializeApp){
    if(initFB(FB_CFG)&&S.room)fbJoin();
  }
  else if(n>0)setTimeout(()=>tryInitFB(n-1),500);
  else toast('Firebase SDK yüklenemedi');
}

window.addEventListener('load',()=>tryInitFB(10));

// ── FIREBASE ROOM ──
function fbLeave(){(S._offs||[]).forEach(f=>f());S._offs=[];}
function fbJoin(){
  fbLeave();
  const ref=S.db.ref('rooms/'+S.room);
  const on=(q,ev,fn)=>{q.on(ev,fn);S._offs.push(()=>q.off(ev,fn));};
  // Bağlantı kopunca sunucu üyeyi siler; bu yüzden her (yeniden) bağlantıda tekrar kaydol
  const me=ref.child('members/'+S.myId),conn=S.db.ref('.info/connected');
  const info={name:S.user,host:S.isHost,color:COLORS[Object.keys(S.members).length%COLORS.length],ts:Date.now()};
  on(conn,'value',snap=>{
    if(snap.val()!==true)return;
    me.onDisconnect().remove();
    me.set(info);
  });

  on(ref.child('members'),'value',snap=>{
    const d=snap.val()||{};
    S.members={};
    Object.entries(d).forEach(([id,m])=>addMember(id,m.name,m.host,m.color));
    renderMembers();
    document.getElementById('vcnt-txt').textContent=Object.keys(S.members).length+' kişi';
  });

  on(ref.child('chat').limitToLast(50),'child_added',snap=>{
    const d=snap.val();
    if(d.uid===S.myId)return;
    addMsgEl(d.name,d.text,false,d.sys,d.color);
  });
  on(ref.child('sync'),'value',snap=>{
    const d=snap.val();
    if(!d||d.uid===S.myId)return;
    applySyncCmd(d);
  });
  const joinedAt=serverNow();
  on(ref.child('react').limitToLast(10),'child_added',snap=>{
    const d=snap.val();
    if(d.ts<joinedAt-10000)return; // eski tepkiler girişte topluca uçuşmasın
    if(d.uid===S.myId)return;
    floatReact(d.emoji);
  });

  on(ref.child('webrtc/active'),'value',snap=>{
    if(typeof onWebRTCActive==='function')onWebRTCActive(snap.val());
  });

  on(ref.child('hostctrl'),'value',snap=>{
    const d=snap.val();
    if(!d)return;
    S.hostCtrlLocked=d.locked||false;
    S.allowedIds=d.allowed||{};
    updateCtrlLock();
  });

  const room=S.room;
  ref.child('state').once('value',snap=>{
    if(S.room!==room)return;
    S._stateLoaded=true;
    if(S._hasAutoload)return;
    const d=snap.val();
    if(!d||!d.url)return;
    if(d.audioUrl)S._audioUrl=d.audioUrl;
    S._directLoad=!!d.direct;
    S._pendingSeek={time:d.currentTime||0,playing:d.playing,rate:d.rate,at:d.ts};
    loadVideoUrl(d.url,d.type||'url',false);
  });

  on(conn,'value',snap=>{
    clearTimeout(S._reconnectTimer);
    if(snap.val()===true){
      if(S._wasOffline){S._wasOffline=false;ytAlign();toast('Bağlantı yenilendi ✓');}
    } else S._reconnectTimer=setTimeout(()=>{S._wasOffline=true;toast('Bağlantı kesildi, yeniden bağlanıyor...');},2000);
  });
  S._offs.push(()=>clearTimeout(S._reconnectTimer));
}

function fbChat(text,sys=false){
  if(!S.fbReady)return;
  S.db.ref('rooms/'+S.room+'/chat').push({uid:S.myId,name:S.user,text,sys,color:memberColor(S.myId),ts:Date.now()});
}
function fbSync(cmd){
  if(!S.fbReady)return;
  S.db.ref('rooms/'+S.room+'/sync').set({uid:S.myId,...cmd,ts:serverNow()});
}
function fbReact(emoji){
  if(!S.fbReady)return;
  S.db.ref('rooms/'+S.room+'/react').push({uid:S.myId,emoji,ts:Date.now()});
}
function fbSaveState(url,type,audioUrl,currentTime,playing,direct){
  if(!S.fbReady)return;
  S.db.ref('rooms/'+S.room+'/state').set({url,type:type||'url',audioUrl:audioUrl||null,currentTime:currentTime||0,playing:!!playing,direct:!!direct,ts:serverNow()});
}
