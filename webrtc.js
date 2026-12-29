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

let _pc = null;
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

async function startScreenShare() {
  if (!S.isHost) { toast('Sadece oda sahibi ekran paylaşabilir'); return; }
  if (!S.fbReady) { toast('Firebase bağlı değil'); return; }

  try {
    _localStream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: 30 },
      audio: true
    });
  } catch (e) {
    toast('Ekran erişimi reddedildi');
    return;
  }

  destroyHls();
  // Eski video explicit durdur (çift ses önlemi)
  const _ov = document.querySelector('#vcont video');
  if (_ov) { _ov.pause(); _ov.srcObject = null; _ov.src = ''; }
  _wRef = S.db.ref('rooms/' + S.room + '/webrtc');
  await _wRef.remove();

  _pc = new RTCPeerConnection(ICE_CFG);
  _localStream.getTracks().forEach(t => _pc.addTrack(t, _localStream));

  _pc.onicecandidate = e => {
    if (e.candidate) _wRef.child('ice_host').push(e.candidate.toJSON());
  };

  const offer = await _pc.createOffer();
  await _pc.setLocalDescription(offer);
  await _wRef.child('offer').set({ sdp: offer.sdp, type: offer.type });
  await _wRef.child('active').set({ hostId: S.myId, hostName: S.user, ts: Date.now() });

  _wRef.child('answer').on('value', async snap => {
    const d = snap.val();
    if (!d || !_pc || _pc.remoteDescription) return;
    await _pc.setRemoteDescription(new RTCSessionDescription(d));
  });

  _wRef.child('ice_viewer').on('child_added', snap => {
    const d = snap.val();
    if (d && _pc) _pc.addIceCandidate(new RTCIceCandidate(d)).catch(() => {});
  });

  _localStream.getVideoTracks()[0].onended = () => stopScreenShare();

  _showWebRTCLocal(_localStream);
  const btn = document.getElementById('btn-webrtc-share');
  btn.textContent = '⏹ Paylaşımı Durdur';
  btn.classList.add('active');
  toast('Ekran paylaşımı başladı');
}

async function stopScreenShare() {
  if (!S.isHost) { toast('Sadece oda sahibi paylaşımı durdurabilir'); return; }
  if (_localStream) { _localStream.getTracks().forEach(t => t.stop()); _localStream = null; }
  if (_pc) { _pc.close(); _pc = null; }
  if (_wRef) { _wRef.remove(); _wRef = null; }
  _hideWebRTC();
  const btn = document.getElementById('btn-webrtc-share');
  if (btn) { btn.textContent = '📺 Ekran Paylaşımı Başlat'; btn.classList.remove('active'); }
  toast('Ekran paylaşımı durduruldu');
}

// ── VIEWER ──

async function _viewerJoinWebRTC(hostName) {
  if (_pc) return;
  _wRef = S.db.ref('rooms/' + S.room + '/webrtc');
  _pc = new RTCPeerConnection(ICE_CFG);

  _pc.ontrack = e => _showWebRTCRemote(e.streams[0], hostName);

  _pc.onicecandidate = e => {
    if (e.candidate) _wRef.child('ice_viewer').push(e.candidate.toJSON());
  };

  _pc.onconnectionstatechange = () => {
    if (_pc && (_pc.connectionState === 'disconnected' || _pc.connectionState === 'failed')) {
      _hideWebRTC();
    }
  };

  _wRef.child('offer').once('value', async snap => {
    const d = snap.val();
    if (!d || !_pc) return;
    await _pc.setRemoteDescription(new RTCSessionDescription(d));
    const answer = await _pc.createAnswer();
    await _pc.setLocalDescription(answer);
    await _wRef.child('answer').set({ sdp: answer.sdp, type: answer.type });
  });

  _wRef.child('ice_host').on('child_added', snap => {
    const d = snap.val();
    if (d && _pc) _pc.addIceCandidate(new RTCIceCandidate(d)).catch(() => {});
  });
}

function _viewerLeaveWebRTC() {
  _stopBuffer();
  if (_pc) { _pc.close(); _pc = null; }
  if (_wRef) { _wRef.off(); _wRef = null; }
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
  _setBottomBars(false);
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
  document.getElementById('btn-pp').onclick = null;
  document.getElementById('btn-back10').style.display = '';
  document.getElementById('btn-fwd10').style.display = '';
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
  const mime = ['video/webm;codecs=vp9,opus','video/webm;codecs=vp8,opus','video/webm']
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
  if (_recChunks.length < 3) { toast('Henüz yeterli buffer yok (birkaç sn bekle)'); return; }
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
