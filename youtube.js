// ── VİDEO SENKRON (YouTube, mp4, m3u8) ──
// Odanın ortak hedefi (_yt.target) tutulur; her istemci yarım saniyede bir kendini onunla karşılaştırır.
// Kullanıcı oynatır/durdurur/sararsa hedef değişir ve yayınlanır; takılma veya reklam yüzünden
// geri kalan istemci ise kimseyi etkilemeden kendisi hedefe yetişir.
const YT_DRIFT=1.2;
let _yt=null,_ytApi=null;

function ytApi(){
  if(_ytApi)return _ytApi;
  _ytApi=new Promise((ok,fail)=>{
    window.onYouTubeIframeAPIReady=ok;
    const s=document.createElement('script');
    s.src='https://www.youtube.com/iframe_api';
    s.onerror=()=>{_ytApi=null;s.remove();fail();};
    document.head.appendChild(s);
  });
  return _ytApi;
}

// origin: videoyu yükleyen kişi — video onda gerçekten başladığı an odanın sıfır noktası olur
function ytLoad(vid,target,origin){
  ytStop();
  const y=_yt={p:null,target,origin,started:false,settle:0,lastFix:0,last:null,timer:null,born:Date.now(),mutedTry:false,hinted:false};
  const box=document.createElement('div');
  document.getElementById('vcont').replaceChildren(box);
  ytApi().then(()=>{
    if(_yt!==y||!box.isConnected)return;
    const p=new YT.Player(box,{
      host:'https://www.youtube-nocookie.com',videoId:vid,width:'100%',height:'100%',
      playerVars:{autoplay:target.playing?1:0,rel:0,playsinline:1,origin:location.origin,start:Math.floor(ytExpected(target))},
      events:{
        onReady:()=>{
          if(_yt!==y)return;
          y.p=p;y.born=Date.now();
          if(target.playing)p.playVideo();
          y.timer=setInterval(ytTick,500);
        },
        onError:e=>toast(e.data===101||e.data===150?'Bu video site dışında oynatmaya kapalı':'YouTube videosu açılamadı')
      }
    });
  }).catch(()=>toast('YouTube yüklenemedi — internetini veya reklam engelleyiciyi kontrol et'));
}
// mp4/m3u8: <video> öğesini YouTube oynatıcısıyla aynı arayüze sar, aynı senkron döngüsünü kullan
function ytAttach(video,target,origin){
  ytStop();
  const p={
    getPlayerState:()=>video.ended?0:video.readyState<2||(!video.paused&&video.readyState<3)?3:video.paused?2:1,
    getCurrentTime:()=>video.currentTime,getDuration:()=>video.duration,
    getPlaybackRate:()=>video.playbackRate,setPlaybackRate:r=>{video.playbackRate=r;},
    seekTo:t=>{video.currentTime=t;},
    playVideo:()=>video.play().catch(()=>{}),pauseVideo:()=>video.pause(),
    mute:()=>{video.muted=true;},isMuted:()=>video.muted,
    unMute:()=>{if(S._hasExtAudio)S._audioEl.play().catch(()=>{});else video.muted=false;},
    setVolume:()=>pVol(document.getElementById('vol-sl').value),
    getIframe:()=>video,destroy:()=>{}
  };
  _yt={p,native:true,target,origin,started:false,settle:0,lastFix:0,last:null,born:Date.now(),mutedTry:false,hinted:false};
  _yt.timer=setInterval(ytTick,500);
}
// Kullanıcı kendi düğmelerimize bastı: bekleme süresini atla
function ytUser(){if(_yt)_yt.settle=0;}
function ytStop(){
  if(!_yt)return;
  const y=_yt;_yt=null;
  clearInterval(y.timer);ytHint(null);
  try{y.p&&y.p.destroy();}catch(e){}
}
function ytExpected(t){return t.playing?t.t+Math.max(0,serverNow()-t.at)/1000*(t.rate||1):t.t;}

function ytBroadcast(playing,t,rate){
  _yt.target={playing,t,rate,at:serverNow()};
  fbSync({cmd:'yt',playing,t,rate});
  if(S.fbReady)S.db.ref('rooms/'+S.room+'/state').update({playing,currentTime:t,rate,ts:_yt.target.at});
}
// Küçük kaymayı sarmadan, hızı kısa süre değiştirerek kapat: sarmak yavaş internette yeniden yükleme ve donma demek
function ytNudge(dir){
  const y=_yt,tr=y.target.rate||1;
  y.dir=dir;y.nudge=dir?tr*(y.native?1+dir*.08:1+dir*.25):0;y.rateAt=Date.now();
  y.p.setPlaybackRate(y.nudge||tr);
}
// Oynatıcıyı odanın hedefine getir
function ytAlign(){
  const y=_yt;if(!y||!y.p)return;
  const e=ytExpected(y.target),dur=y.p.getDuration()||0;
  y.settle=Date.now()+2000;y.lastFix=Date.now();
  const live=dur===Infinity;
  if(dur&&!live&&e>=dur-1)return;
  y.nudge=0;
  if(y.p.getPlaybackRate()!==(y.target.rate||1)){y.rateAt=Date.now();y.p.setPlaybackRate(y.target.rate||1);}
  if(!live&&Math.abs(y.p.getCurrentTime()-e)>1)y.p.seekTo(e,true);
  if(y.target.playing)y.p.playVideo();else y.p.pauseVideo();
}
function ytRemote(d){
  if(!_yt)return;
  _yt.target={playing:!!d.playing,t:d.t||0,rate:d.rate||1,at:d.ts};
  _yt.origin=false;
  ytAlign();
  showSyncBar(d.playing?'Oynatma sync edildi → '+fmt(d.t||0):'Durdurma sync edildi');
}
function ytSyncNow(){
  if(!_yt||!_yt.p)return;
  if(S.isHost){
    ytBroadcast(_yt.p.getPlayerState()===1,_yt.p.getCurrentTime(),_yt.p.getPlaybackRate());
    toast('Sync gönderildi →');
  } else {ytAlign();toast('Odanın konumuna gelindi');}
}

function ytTick(){
  const y=_yt;if(!y)return;
  // Ekran paylaşımı vb. oynatıcıyı kaldırdıysa bırak
  if(!y.p.getIframe().isConnected){ytStop();return;}
  const now=Date.now(),st=y.p.getPlayerState(),cur=y.p.getCurrentTime()||0;
  const rate=y.p.getPlaybackRate()||1,playing=st===1||(st===3&&y.started&&y.target.playing); // sararken tampon dolar, oynuyor say

  if(!y.started){
    if(st===3)y.born=now;                             // hâlâ yükleniyor, engellenmiş sayma
    if(playing){
      y.started=true;ytHint(y.mutedTry?'🔇 Sesi Aç':null);
      if(y.origin){y.origin=false;ytBroadcast(true,cur,rate);}
      else if(!y.target.playing||Math.abs(cur-ytExpected(y.target))>1)ytAlign();
    } else if(y.target.playing&&st!==3){
      // Tarayıcı sesli otomatik oynatmayı engelledi: önce sessiz dene, olmazsa dokunmasını iste
      if(!y.mutedTry&&now-y.born>4000){y.mutedTry=true;y.p.mute();y.p.playVideo();}
      else if(y.mutedTry&&!y.hinted&&now-y.born>9000){y.hinted=true;ytHint('▶ Başlatmak için dokun');}
    } else if(!y.target.playing&&(st===2||st===5)){y.started=true;if(st===2)ytAlign();}
    y.last={cur,now,playing};return;
  }

  const l=y.last;y.last={cur,now,playing};
  if(now<y.settle||(st!==1&&st!==2&&st!==3))return; // başlamadı/bitti
  if(document.hidden&&!playing)return;                // telefon arka planda durdurdu, odayı durdurma
  if(!playing&&y.target.playing&&now-(y.unmutedAt||0)<5000){
    // Safari gibi tarayıcılar sesi dışarıdan açınca videoyu durdurur: odayı durdurma, sessiz devam et
    y.unmutedAt=0;y.p.mute();ytAlign();toast(y.native?'Tarayıcı sesi engelledi — hoparlör düğmesine dokun':'Sesi videonun üzerindeki hoparlörden aç');return;
  }
  const exp=ytExpected(y.target),drift=Math.abs(cur-exp),dt=(now-l.now)/1000*rate;
  const dur=y.p.getDuration()||0,live=dur===Infinity;
  const jumped=!live&&(cur<l.cur-1||cur>l.cur+(l.playing||playing?dt:0)+1.5);
  if(!playing&&dur&&cur>=dur-1)return;

  const tr=y.target.rate||1,rateSettled=now-(y.rateAt||0)>1500;
  if(y.nudge&&rateSettled&&rate===tr){y.nudge=0;y.noNudge=true;}   // oynatıcı ara hızı desteklemiyor
  const userRate=rateSettled&&rate!==(y.nudge||tr);
  if(playing!==y.target.playing||(jumped&&drift>1.5)||userRate){
    const r=userRate?rate:tr;
    if(y.nudge)ytNudge(0);
    if(canControl())ytBroadcast(playing,cur,r);
    else {toast('Host kontrolü aktif');ytAlign();}
  } else if(st===3){
    // Hızlanırken takıldı: internet yetişmiyor, zorlama
    if(y.nudge){ytNudge(0);y.hold=now+20000;}
  } else if(st===1&&!live){
    const off=exp-cur;
    if(drift<=YT_DRIFT&&now-y.lastFix>60000)y.gap=0;
    if(drift>(y.noNudge?3:6)){
      // Büyük fark: sar, ama her denemede arayı aç ki sürekli yeniden yüklemesin
      if(now-y.lastFix>(y.gap||5000)){y.gap=Math.min((y.gap||5000)*2,120000);ytAlign();}
    } else if(y.nudge){if(off*y.dir<.25)ytNudge(0);}
    else if(drift>YT_DRIFT&&!y.noNudge&&now>(y.hold||0))ytNudge(off>0?1:-1);
  }
}

function ytHint(txt){
  document.getElementById('yt-hint')?.remove();
  if(!txt)return;
  const b=document.createElement('button');
  b.id='yt-hint';b.className='webrtc-unmute';b.textContent=txt;
  b.onclick=()=>{
    if(!_yt||!_yt.p)return;
    _yt.settle=Date.now()+1000;_yt.unmutedAt=Date.now();
    _yt.p.unMute();_yt.p.setVolume(100);_yt.p.playVideo();
    b.remove();
  };
  document.getElementById('vwrap').appendChild(b);
}
// Telefon arka plandan dönünce odanın konumuna yetiş
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&_yt&&_yt.started)ytAlign();});
