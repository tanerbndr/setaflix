// ── WEBRTC SCREEN SHARE ──
const ICE_CFG = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'turn:openrelay.metered.ca:80',              username: 'openrelayproject', credential: 'openrelayproject' },
    { urls: 'turn:openrelay.metered.ca:443',             username: 'openrelayproject', credential: 'openrelayproject' },
    { urls: 'turn:openrelay.metered.ca:443?transport=tcp', username: 'openrelayproject', credential: 'openrelayproject' },
  ]
};

let _peers = {};      // yayıncı: izleyici id → RTCPeerConnection
let _pc = null;       // izleyici bağlantısı
let _viewing = false;
let _wOffs = [];
let _retries = 0;
let _localStream = null;
let _liveStream = null;
let _wRef = null;

// DVR buffer
let _recorder = null;
let _recChunks = [];
let _recTimes = [];
let _recFirstChunk = null;
let _rewindUrl = null;
let _isViewerLive = true;

// ── HOST ──

function toggleScreenShare() {
  if (_localStream) stopScreenShare(); else startScreenShare();
}

function _wOn(q, ev, fn) { q.on(ev, fn); _wOffs.push(() => q.off(ev, fn)); }
function _wOff() { _wOffs.forEach(f => f()); _wOffs = []; }

// Karşı tarafın adayları, uzak açıklama ayarlanana kadar bekletilir
function _iceFrom(q, pc) {
  const wait = [];
  _wOn(q, 'child_added', s => {
    const c = s.val();
    if (pc.remoteDescription) pc.addIceCandidate(c).catch(() => {}); else wait.push(c);
  });
  return () => wait.splice(0).forEach(c => pc.addIceCandidate(c).catch(() => {}));
}

async function startScreenShare() {
  if (!S.isHost) { toast('Sadece oda sahibi ekran paylaşabilir'); return; }
  if (!S.fbReady) { toast('Firebase bağlı değil'); return; }
  if (!navigator.mediaDevices?.getDisplayMedia) { toast('Bu cihaz ekran paylaşımını desteklemiyor — bilgisayardan dene'); return; }

  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 30, max: 30 }, width: { max: 1280 }, height: { max: 720 } }, audio: true });
  } catch (e) {
    toast('Ekran erişimi reddedildi');
    return;
  }
  if (!S.room) { stream.getTracks().forEach(t => t.stop()); return; }
  _localStream = stream;

  destroyHls(); ytStop();
  // Eski video explicit durdur (çift ses önlemi)
  const _ov = document.querySelector('#vcont video');
  if (_ov) { _ov.pause(); _ov.srcObject = null; _ov.src = ''; }
  _wRef = S.db.ref('rooms/' + S.room + '/webrtc');
  const w = _wRef;
  S.db.ref('rooms/' + S.room + '/state').remove(); // sonradan girende eski video açılmasın
  await w.remove();
  if (_localStream !== stream) return;

  // Her izleyiciye ayrı bağlantı
  _wOn(w.child('viewers'), 'child_added', s => _hostOffer(w, s.key, stream));
  _wOn(w.child('viewers'), 'child_removed', s => { _peers[s.key]?.close(); delete _peers[s.key]; });
  // Yayıncı sekmeyi kapatırsa izleyiciler donuk ekranda kalmasın
  _wOn(S.db.ref('.info/connected'), 'value', s => {
    if (s.val() !== true) return;
    w.child('active').onDisconnect().remove();
    w.child('active').set({ hostId: S.myId, hostName: S.user, ts: Date.now() });
  });

  stream.getVideoTracks()[0].onended = () => { if (_localStream === stream) stopScreenShare(); };

  _showWebRTCLocal(stream);
  const btn = document.getElementById('btn-webrtc-share');
  btn.textContent = '⏹ Paylaşımı Durdur';
  btn.classList.add('active');
  toast('Ekran paylaşımı başladı');
}

async function _hostOffer(w, id, stream) {
  _peers[id]?.close();
  const pc = _peers[id] = new RTCPeerConnection(ICE_CFG);
  const ref = w.child('peers/' + id).push();
  stream.getTracks().forEach(t => {
    const snd = pc.addTrack(t, stream);
    if (t.kind !== 'video') return;
    // Film için akıcılık öncelikli: internet yetmezse donmak yerine netlik düşsün
    t.contentHint = 'motion';
    const p = snd.getParameters();
    p.degradationPreference = 'maintain-framerate';
    if (p.encodings?.length) p.encodings[0].maxBitrate = 2500000;
    snd.setParameters(p).catch(() => {});
  });
  const early = [];
  let sent = false;
  pc.onicecandidate = e => {
    if (!e.candidate) return;
    if (sent) ref.child('ice_host').push(e.candidate.toJSON()); else early.push(e.candidate.toJSON());
  };
  const flush = _iceFrom(ref.child('ice_viewer'), pc);
  _wOn(ref.child('answer'), 'value', async s => {
    if (!s.val() || pc.signalingState !== 'have-local-offer') return;
    try { await pc.setRemoteDescription(s.val()); flush(); } catch (e) {}
  });
  try {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    ref.child('offer').set({ sdp: offer.sdp, type: offer.type });
    sent = true;
    early.forEach(c => ref.child('ice_host').push(c));
  } catch (e) {}
}

function stopScreenShare() {
  if (!_localStream) return;
  const stream = _localStream;
  _localStream = null;
  stream.getTracks().forEach(t => t.stop());
  _wOff();
  Object.values(_peers).forEach(p => p.close());
  _peers = {};
  if (_wRef) { _wRef.child('active').onDisconnect().cancel(); _wRef.remove(); _wRef = null; }
  _hideWebRTC();
  const btn = document.getElementById('btn-webrtc-share');
  if (btn) { btn.textContent = '📺 Ekran Paylaşımı Başlat'; btn.classList.remove('active'); }
  toast('Ekran paylaşımı durduruldu');
}

// ── VIEWER ──

function _viewerJoinWebRTC(hostName) {
  if (_viewing) return;
  _viewing = true; _retries = 0;
  destroyHls(); ytStop();
  const w = _wRef = S.db.ref('rooms/' + S.room + '/webrtc');
  const me = w.child('viewers/' + S.myId), mine = w.child('peers/' + S.myId);
  mine.remove();
  _wOn(mine, 'child_added', s => {
    const ref = s.ref;
    const fn = async o => {
      if (!o.val()) return;
      ref.child('offer').off('value', fn);
      _viewerAnswer(ref, o.val(), hostName, me);
    };
    _wOn(ref.child('offer'), 'value', fn);
  });
  _wOn(S.db.ref('.info/connected'), 'value', s => {
    if (s.val() !== true) return;
    me.onDisconnect().remove();
    me.set(Date.now());
  });
}

async function _viewerAnswer(ref, offer, hostName, me) {
  if (_pc) _pc.close();
  const pc = _pc = new RTCPeerConnection(ICE_CFG);
  pc.ontrack = e => { if (_pc === pc && _liveStream !== e.streams[0]) _showWebRTCRemote(e.streams[0], hostName); };
  pc.onicecandidate = e => { if (e.candidate) ref.child('ice_viewer').push(e.candidate.toJSON()); };
  pc.onconnectionstatechange = () => {
    if (_pc !== pc) return;
    if (pc.connectionState === 'connected') _retries = 0;
    if (pc.connectionState !== 'failed') return;
    if (_retries++ < 3) { toast('Yayın koptu, yeniden bağlanıyor...'); me.remove(); me.set(Date.now()); }
    else toast('Yayına bağlanılamadı — farklı bir internet ağı dene');
  };
  const flush = _iceFrom(ref.child('ice_host'), pc);
  try {
    await pc.setRemoteDescription(offer);
    flush();
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    ref.child('answer').set({ sdp: answer.sdp, type: answer.type });
  } catch (e) {}
}

function _viewerLeaveWebRTC() {
  if (!_viewing) return; // yayın izlenmiyorsa ekrandaki videoya dokunma
  _viewing = false;
  _wOff();
  if (_pc) { _pc.close(); _pc = null; }
  if (_wRef) { _wRef.child('viewers/' + S.myId).remove(); _wRef = null; }
  _hideWebRTC();
}

// ── GENEL ──

function cleanupWebRTC() {
  if (_localStream) stopScreenShare();
  else _viewerLeaveWebRTC();
}

function onWebRTCActive(d) {
  if (!d) { _viewerLeaveWebRTC(); return; }
  if (d.hostId === S.myId) return;
  _viewerJoinWebRTC(d.hostName);
}

// ── PLAYER GÖSTER / GİZLE ──

function _showWebRTCLocal(stream) {
  const vcont = document.getElementById('vcont');
  vcont.innerHTML = '';
  const vid = document.createElement('video');
  vid.autoplay = true; vid.playsInline = true; vid.muted = true;
  vid.srcObject = stream;
  vid.style.cssText = 'width:100%;height:100%;object-fit:contain;background:#000';
  vcont.appendChild(vid);
  document.getElementById('player').style.display = '';
  _setBottomBars(true); // durdur düğmesi burada
  _lockPlayerForHost();
  _showWebRTCBadge(null, true);
}

function _showWebRTCRemote(stream, hostName) {
  _liveStream = stream;
  _isViewerLive = true;
  const vcont = document.getElementById('vcont');
  vcont.innerHTML = '';
  const vid = document.createElement('video');
  vid.autoplay = true; vid.playsInline = true; vid.muted = true;
  vid.srcObject = stream;
  vid.style.cssText = 'width:100%;height:100%;object-fit:contain;background:#000';
  vcont.appendChild(vid);
  vid.play().catch(() => {});
  _showUnmuteBtn(vid);
  document.getElementById('player').style.display = '';
  _setBottomBars(false);
  _lockPlayerForViewer();
  _showWebRTCBadge(hostName, false);
  _startBuffer(stream);
  showSyncBar(hostName + ' ekranı paylaşıyor');
}

function _hideWebRTC() {
  _stopBuffer();
  const _pw = document.getElementById('prog-wrap');
  if (_pw && _pw._bufCleanup) _pw._bufCleanup();
  _unlockPlayer();
  _liveStream = null;
  _isViewerLive = true;
  if (_rewindUrl) { URL.revokeObjectURL(_rewindUrl); _rewindUrl = null; }
  const vcont = document.getElementById('vcont');
  vcont.innerHTML = '<div class="vph" id="vph"><div class="vph-icon">▶</div><p>Video bekleniyor</p><small>Aşağıdan YouTube, m3u8 veya direkt URL ekle</small></div>';
  document.getElementById('player').style.display = '';
  _setBottomBars(true);
  _hideWebRTCBadge();
  document.getElementById('webrtc-unmute')?.remove();
  const glb = document.getElementById('webrtc-golive');
  if (glb) glb.remove();
  pReset();
}

function _setBottomBars(visible) {
  const d = visible ? '' : 'none';
  ['vctl','syncbar','subbar'].forEach(id => {
    const el = document.getElementById(id);
    if (el && id !== 'syncbar') el.style.display = d;
  });
}

// ── PLAYER KİLİT / AÇMA ──

function _lockPlayerForHost() {
  const player = document.getElementById('player');
  player.classList.add('wrtc-mode');
  player.classList.add('visible');
  const vw = document.getElementById('vwrap');
  vw.addEventListener('mousemove', pShow);
  vw.addEventListener('touchstart', pTouchShow, {passive:true});
  document.getElementById('btn-pp').style.display = 'none';
  document.getElementById('btn-back10').style.display = 'none';
  document.getElementById('btn-fwd10').style.display = 'none';
  document.getElementById('spd-btn').style.display = 'none';
  document.getElementById('time-txt').innerHTML = '<span class="live-dot-txt">🔴 CANLI</span>';
  // Host preview muted başlıyor — vol slider ile kazara unmute olmasını engelle
  document.querySelector('.vol-row').style.display = 'none';
}

function _lockPlayerForViewer() {
  const player = document.getElementById('player');
  player.classList.add('wrtc-mode');
  player.classList.add('visible');
  const vw = document.getElementById('vwrap');
  vw.addEventListener('mousemove', pShow);
  vw.addEventListener('touchstart', pTouchShow, {passive:true});
  // btn-pp: canlı modda pause/play (pause → durdur, play → live devam)
  document.getElementById('btn-pp').style.display = '';
  document.getElementById('btn-pp').onclick = () => {
    const v = document.querySelector('#vcont video');
    if (!v) return;
    if (v.paused) v.play().catch(() => {});
    else v.pause();
  };
  document.getElementById('btn-fwd10').style.display = 'none';
  document.getElementById('spd-btn').style.display = 'none';
  document.getElementById('time-txt').innerHTML = '<span class="live-dot-txt">🔴 CANLI</span>';
  // -10s butonu buffer moduna geçer
  document.getElementById('btn-back10').onclick = () => rewindWebRTC(10);
}

function _unlockPlayer() {
  const player = document.getElementById('player');
  player.classList.remove('wrtc-mode', 'visible');
  const vw = document.getElementById('vwrap');
  vw.removeEventListener('mousemove', pShow);
  vw.removeEventListener('touchstart', pTouchShow);
  document.getElementById('btn-pp').style.display = '';
  document.getElementById('btn-pp').onclick = pPlay;
  document.getElementById('btn-back10').style.display = '';
  document.getElementById('btn-fwd10').style.display = '';
  document.getElementById('btn-fwd10').onclick = () => pSeek(10);
  document.getElementById('spd-btn').style.display = '';
  document.getElementById('time-txt').textContent = '0:00 / 0:00';
  document.getElementById('btn-back10').onclick = () => pSeek(-10);
  document.querySelector('.vol-row').style.display = '';
}

function _appendVolControl(vid) {
  const existing = document.getElementById('webrtc-vol');
  if (existing) existing.remove();
  const bar = document.createElement('div');
  bar.id = 'webrtc-vol';
  bar.className = 'webrtc-vol';
  bar.innerHTML = `
    <svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor"><path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02z"/></svg>
    <input type="range" min="0" max="1" step="0.05" value="${vid.volume}" oninput="document.querySelector('#vcont video').volume=parseFloat(this.value)">
  `;
  document.getElementById('player').querySelector('.ctrl-row').appendChild(bar);
}

// ── DVR BUFFER (Son 60sn) ──

function _startBuffer(stream) {
  _recChunks = []; _recTimes = []; _recFirstChunk = null;
  // Geri sarma kaydı videoyu yeniden sıkıştırır; telefonda ve zayıf cihazda yayını dondurur
  if (matchMedia('(pointer: coarse)').matches || (navigator.hardwareConcurrency || 4) < 4) return;
  const mime = ['video/webm;codecs=vp8,opus','video/webm']
    .find(m => MediaRecorder.isTypeSupported(m));
  if (!mime) return;
  try {
    _recorder = new MediaRecorder(stream, { mimeType: mime });
  } catch(e) { return; }

  _recorder.ondataavailable = e => {
    if (!e.data || e.data.size === 0) return;
    const now = Date.now();
    if (!_recFirstChunk) _recFirstChunk = e.data;
    _recChunks.push(e.data);
    _recTimes.push(now);
    const cutoff = now - 62000;
    while (_recTimes.length > 2 && _recTimes[1] < cutoff) {
      _recChunks.shift(); _recTimes.shift();
    }
  };
  _recorder.start(1000);
}

function _stopBuffer() {
  if (_recorder && _recorder.state !== 'inactive') _recorder.stop();
  _recorder = null;
  _recChunks = []; _recTimes = []; _recFirstChunk = null;
}

// ── DVR KONTROL ──

function rewindWebRTC(secs) {
  if (_recChunks.length < 3) { toast(_recorder ? 'Henüz yeterli buffer yok (birkaç sn bekle)' : 'Bu cihazda canlı yayın geri sarılamıyor'); return; }
  _isViewerLive = false;

  if (_rewindUrl) URL.revokeObjectURL(_rewindUrl);
  const chunks = _recFirstChunk && _recChunks[0] !== _recFirstChunk
    ? [_recFirstChunk, ..._recChunks]
    : [..._recChunks];
  _rewindUrl = URL.createObjectURL(new Blob(chunks, { type: 'video/webm' }));

  const vcont = document.getElementById('vcont');
  vcont.innerHTML = '';
  const vid = document.createElement('video');
  vid.src = _rewindUrl;
  vid.style.cssText = 'width:100%;height:100%;object-fit:contain;background:#000';
  vcont.appendChild(vid);

  vid.addEventListener('loadedmetadata', () => {
    const target = Math.max(0, vid.duration - secs);
    // İki adımlı seek: önce pos=0 (garantili keyframe), sonra hedef
    vid.currentTime = 0;
    const onFirstSeek = () => {
      vid.removeEventListener('seeked', onFirstSeek);
      if (target > 0.5) {
        if (vid.fastSeek) vid.fastSeek(target);
        else vid.currentTime = target;
      }
      vid.play().catch(() => {});
      document.getElementById('time-txt').textContent = '';
    };
    vid.addEventListener('seeked', onFirstSeek);
  });

  // Player kontrollerini buffer modu için aç (canControl bypass)
  document.getElementById('btn-pp').style.display = '';
  document.getElementById('btn-fwd10').style.display = '';
  document.getElementById('btn-pp').onclick = () => {
    if (vid.paused) vid.play().catch(() => {}); else vid.pause();
  };
  document.getElementById('btn-fwd10').onclick = () => {
    vid.currentTime = Math.min(vid.duration || 0, vid.currentTime + 10);
  };
  document.getElementById('btn-back10').onclick = () => {
    vid.currentTime = Math.max(0, vid.currentTime - 10);
  };

  // Seekbar (pBind yok buffer modda → elle ekle)
  const _pw = document.getElementById('prog-wrap');
  if (_pw._bufCleanup) _pw._bufCleanup();
  const _onMd = e => {
    e.stopPropagation();
    const r = _pw.getBoundingClientRect();
    vid.currentTime = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * vid.duration;
  };
  const _onTs = e => {
    e.stopPropagation(); e.preventDefault();
    const r = _pw.getBoundingClientRect();
    vid.currentTime = Math.max(0, Math.min(1, (e.touches[0].clientX - r.left) / r.width)) * vid.duration;
  };
  _pw.addEventListener('mousedown', _onMd);
  _pw.addEventListener('touchstart', _onTs, {passive: false});
  _pw._bufCleanup = () => {
    _pw.removeEventListener('mousedown', _onMd);
    _pw.removeEventListener('touchstart', _onTs);
    _pw._bufCleanup = null;
  };

  // Minimal RAF time update (pBind yerine — sync göndermeden)
  if (_raf) cancelAnimationFrame(_raf);
  function _bufRaf() { pUpdateTime(vid); _raf = requestAnimationFrame(_bufRaf); }
  _raf = requestAnimationFrame(_bufRaf);
  vid.addEventListener('play', () => {
    document.getElementById('ico-play').style.display = 'none';
    document.getElementById('ico-pause').style.display = '';
  });
  vid.addEventListener('pause', () => {
    document.getElementById('ico-play').style.display = '';
    document.getElementById('ico-pause').style.display = 'none';
  });

  _showGoLiveBtn();
  document.getElementById('webrtc-badge').innerHTML =
    `📺 Buffer modunda izliyorsun`;
}

function goLiveWebRTC() {
  if (!_liveStream) return;
  _isViewerLive = true;
  if (_rewindUrl) { URL.revokeObjectURL(_rewindUrl); _rewindUrl = null; }
  const _pw = document.getElementById('prog-wrap');
  if (_pw && _pw._bufCleanup) _pw._bufCleanup();

  const vcont = document.getElementById('vcont');
  vcont.innerHTML = '';
  const vid = document.createElement('video');
  vid.autoplay = true; vid.playsInline = true; vid.muted = true;
  vid.srcObject = _liveStream;
  vid.style.cssText = 'width:100%;height:100%;object-fit:contain;background:#000';
  vcont.appendChild(vid);
  vid.play().catch(() => {});
  _showUnmuteBtn(vid);

  // Player'ı tekrar viewer canlı moduna al
  document.getElementById('btn-pp').style.display = '';
  document.getElementById('btn-pp').onclick = () => {
    const v = document.querySelector('#vcont video');
    if (!v) return;
    if (v.paused) v.play().catch(() => {});
    else v.pause();
  };
  document.getElementById('btn-fwd10').style.display = 'none';
  document.getElementById('btn-back10').onclick = () => rewindWebRTC(10);
  document.getElementById('time-txt').innerHTML = '<span class="live-dot-txt">🔴 CANLI</span>';

  _hideGoLiveBtn();
  _showWebRTCBadge(null, false);
  const badge = document.getElementById('webrtc-badge');
  if (badge) badge.innerHTML = '📺 Canlıya döndün · İzleyici Modu';
  setTimeout(() => {
    const b = document.getElementById('webrtc-badge');
    if (b) b.innerHTML = `📺 Ekranı Paylaşıyor &nbsp;·&nbsp; Sadece İzleyici Modu`;
  }, 2000);
}

function _showGoLiveBtn() {
  let btn = document.getElementById('webrtc-golive');
  if (!btn) {
    btn = document.createElement('button');
    btn.id = 'webrtc-golive';
    btn.className = 'webrtc-golive';
    btn.onclick = goLiveWebRTC;
    document.getElementById('vwrap').appendChild(btn);
  }
  btn.textContent = '🔴 Canlıya Dön';
}

function _hideGoLiveBtn() {
  const btn = document.getElementById('webrtc-golive');
  if (btn) btn.remove();
}

// ── UNMUTE OVERLAY ──

function _showUnmuteBtn(vid) {
  const existing = document.getElementById('webrtc-unmute');
  if (existing) existing.remove();
  const btn = document.createElement('button');
  btn.id = 'webrtc-unmute';
  btn.className = 'webrtc-unmute';
  btn.innerHTML = '🔇 Sesi Aç';
  btn.onclick = () => {
    vid.muted = false;
    vid.volume = 1;
    btn.remove();
  };
  document.getElementById('vwrap').appendChild(btn);
}

// ── BADGE ──

function _showWebRTCBadge(hostName, isSharing) {
  _hideWebRTCBadge();
  const badge = document.createElement('div');
  badge.id = 'webrtc-badge';
  if (isSharing) {
    badge.className = 'webrtc-badge sharing';
    badge.textContent = '📺 Ekran Paylaşılıyor';
  } else {
    badge.className = 'webrtc-badge viewing';
    badge.innerHTML = hostName
      ? `📺 <strong>${esc(hostName)}</strong> Ekranı Paylaşıyor &nbsp;·&nbsp; Sadece İzleyici Modu`
      : '📺 Sadece İzleyici Modu';
  }
  document.getElementById('vwrap').appendChild(badge);
}

function _hideWebRTCBadge() {
  const b = document.getElementById('webrtc-badge');
  if (b) b.remove();
}
