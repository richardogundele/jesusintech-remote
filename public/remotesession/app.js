const $ = id => document.getElementById(id);
const endpoint = '/api/remote-session';
// Must match termsVersion in netlify/functions/remote-session.mjs and the date on the terms in index.html.
const TERMS_VERSION = '2026-12-06';
let id, secret, role, isGuide;
let pc, channel, stream, currentPath, drawing = false, tool = 'point';
let signalId, activeOfferId, lastPointer = 0, ended = false;
let guideName = null, memberName = '', deadline = null, codeDeadline = null, codeExpired = false;
let icePromise, statsTimer, lastStats = null;
// Present only inside the JITRemote desktop app, which can carry out remote mouse and keyboard input.
const remoteApp = window.jitRemote || null;
const guideOnMac = /mac/i.test(navigator.userAgentData?.platform || navigator.platform || '');
const guidePlatformSelf = guideOnMac ? 'mac' : 'other';
let memberCaps = null, controlling = false, controlPending = false, lastControlMove = 0, wheelX = 0, wheelY = 0;
// Sharer side: whether control is turned on, the helper's platform, and whether the sharer pressed Stop
// (so control only comes back when they tap Allow again).
let memberGranted = false, guidePlatform = 'other', memberStopped = false;
// Sharer side: what is shared ('screen' or 'window' in the app, null in a browser) and, when control could
// not start, why, so the helper can be told as soon as the connection opens.
let sharedTarget = null, controlRefusal = null;
let pollTimer = null, pointerTimer = null;
let localMicTrack = null, micMuted = false, micError = null;
const heldKeys = new Set();
const stage = $('screen-stage');

function status(message) { $('status').textContent = message; }
function who() { return memberName || 'the other person'; }
function setLive(live) {
  $('live-dot').classList.toggle('live', live);
  $('screen-label').textContent = live ? (isGuide ? 'Screen sharing live' : 'Your screen is shared') : 'Waiting for screen share';
  if (isGuide) $('empty-state').classList.toggle('hidden', live);
  // Full screen is only useful to the helper viewing the shared screen.
  $('fullscreen').classList.toggle('hidden', !(live && isGuide));
  if (!live && document.fullscreenElement === stage) document.exitFullscreen?.();
}
function remember(name, value) { try { value == null ? sessionStorage.removeItem(name) : sessionStorage.setItem(name, value); } catch { /* Storage can be unavailable. */ } }
function recall(name) { try { return sessionStorage.getItem(name); } catch { return null; } }
function clock(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600), m = Math.floor(total / 60) % 60, s = total % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}
function formatCode(code) { return code.replace(/(\d{3})(?=\d)/g, '$1 '); }

function clearMarks() { $('marks').replaceChildren(); $('pointer').classList.add('hidden'); currentPath = null; clearTimeout(pointerTimer); }
function mark(event, x, y) {
  if (!['point', 'start', 'move', 'finish'].includes(event) || !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) return;
  const px = Math.round(x * 1000), py = Math.round(y * 1000);
  if (event === 'point') {
    $('pointer').style.left = `${x * 100}%`;
    $('pointer').style.top = `${y * 100}%`;
    $('pointer').classList.remove('hidden');
    // A pointer that has stopped moving fades out rather than sitting on the screen.
    clearTimeout(pointerTimer);
    pointerTimer = setTimeout(() => $('pointer').classList.add('hidden'), 4000);
  } else if (event === 'start') {
    currentPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    // The zero-length first segment shows as a dot, so a single click still leaves a mark.
    for (const [name, value] of Object.entries({ d: `M ${px} ${py} L ${px} ${py}`, fill: 'none', stroke: '#ffb53e', 'stroke-width': '5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'vector-effect': 'non-scaling-stroke' })) currentPath.setAttribute(name, value);
    $('marks').append(currentPath);
    while ($('marks').childElementCount > 200) $('marks').firstElementChild.remove();
  } else if (event === 'move' && currentPath) currentPath.setAttribute('d', `${currentPath.getAttribute('d')} L ${px} ${py}`);
  else if (event === 'finish') currentPath = null;
}
// In the desktop app, with a whole screen shared, the helper's pointer and drawings go onto the screen itself.
function overlayActive() { return Boolean(remoteApp?.annotate) && sharedTarget === 'screen'; }
function sendData(message) { if (channel?.readyState === 'open' && channel.bufferedAmount < 200_000) channel.send(JSON.stringify(message)); }
// The helper's own pointer dot is left out when the sharer's screen shows it: it comes back in the video.
function annotation(event, x, y) { if (!(event === 'point' && memberCaps?.overlay)) mark(event, x, y); sendData({ type: 'annotation', event, x, y }); }

// ---- Helper side: receiving and showing control state ----
function selectTool(next) {
  tool = next;
  document.querySelectorAll('[data-tool]').forEach(item => item.classList.toggle('selected', item.dataset.tool === next));
  stage.classList.toggle('controlling', next === 'control');
}
function setGuideControl(granted, reason) {
  controlling = granted; controlPending = false;
  if (granted) {
    selectTool('control');
    stage.focus();
    status(`You are in control of ${who()}'s screen. Choose Pointer to just point and draw.`);
  } else {
    if (tool === 'control') selectTool('point');
    status(controlOffMessage(reason));
  }
}
// Why the helper is not in control, in words they can act on.
function controlOffMessage(reason) {
  const name = who();
  if (reason === 'member-stopped') return `${name} took back control. They can tap Allow again on their screen to let you back in.`;
  if (reason === 'guide-released') return `You handed control back. Point or draw and ${name} sees it on their screen. Choose Take control to take over again.`;
  if (reason === 'needs-accessibility') return `${name} can share but their Mac is not letting JITRemote control it yet. Ask them to turn on JITRemote under System Settings > Privacy & Security > Accessibility, then tap Allow again. You can still view, point and draw.`;
  if (reason === 'no-screen') return `${name} shared a single window. Ask them to share their entire screen so you can control it.`;
  if (reason === 'disconnected') return 'The connection dropped for a moment, so control was switched off. Choose Take control to carry on.';
  if (reason === 'display-removed') return `${name}'s shared screen was disconnected. Ask them to share again.`;
  return `Control is off. You can still view, point and draw. Choose Take control to ask again.`;
}
function sendInput(event) { if (controlling) sendData({ type: 'input', event }); }
function showControlAvailability() {
  const canControl = Boolean(memberCaps?.canControl);
  $('control-tool').classList.toggle('hidden', !canControl);
  $('control-section').classList.remove('hidden');
  $('control-note').textContent = canControl
    ? `${who()} is using the JITRemote desktop app. Once they tap Allow on their screen, you can control their mouse and keyboard.${memberCaps.overlay ? ' Your pointer and drawings show on their screen.' : ''}`
    : memberCaps?.app
      ? `${who()} shared a single window, so you can view and point but not control. Ask them to share their entire screen.`
      : `${who()} is sharing from a browser, so you can view, point and draw but not control. For full control they need the free JITRemote desktop app (Windows or Mac).`;
  if (canControl && !controlling) status(`Connected. Waiting for ${who()} to tap Allow on their screen.`);
  else if (!canControl && memberCaps?.app) status(`Connected. ${who()} shared a single window, so you can view, point and draw. To control their computer, ask them to share their entire screen.`);
  else if (!canControl) status(`Connected. ${who()} is sharing from a web browser, so you can view, point, draw and talk, but not control. To control their computer, ask them to open the free JITRemote desktop app and send you a new code.`);
}

// ---- Sharer side: turning control on and off ----
function releaseHeldKeys() {
  for (const code of [...heldKeys]) { heldKeys.delete(code); sendData({ type: 'input', event: { kind: 'key', action: 'up', code } }); }
}
function memberControlledMessage() { return `${guideName} can now see and control your screen. Press Stop control (or Ctrl+Alt+Esc) to take over at any time.`; }
function showAllowButton(label) {
  $('share').textContent = label;
  $('share').classList.remove('hidden');
  $('share').disabled = false;
}
// Turn control on for the helper. viaAllow means the sharer tapped Allow (that is the consent, and the app
// clears any earlier Stop); otherwise it is the helper re-taking control, which the app refuses after a Stop.
// Enforcement lives in the app process (allowControl / requestControl); this only relays the request.
async function memberTurnOnControl(viaAllow) {
  const result = await (viaAllow ? remoteApp.allowControl(guideName, guidePlatform) : remoteApp.requestControl(guideName, guidePlatform));
  // Older copies of the app answer true or false; newer ones answer { granted, reason }.
  const granted = result === true || result?.granted === true;
  const reason = granted ? null : (result?.reason || (viaAllow ? 'blocked' : 'member-stopped'));
  memberGranted = granted;
  controlRefusal = reason;
  if (viaAllow && granted) memberStopped = false;
  sendData({ type: 'control-state', granted, reason });
  if (granted) { $('share').classList.add('hidden'); status(memberControlledMessage()); }
  else if (reason === 'needs-accessibility') {
    showAllowButton(`Allow ${guideName} to control my screen`);
    status(`${guideName} can see your screen but cannot control it yet. Turn on JITRemote under System Settings > Privacy & Security > Accessibility, then tap Allow again.`);
  } else if (viaAllow) status(`${guideName} can see your screen. Control could not start. Stop and share your entire screen to try again.`);
  return granted;
}
// The app told us control ended (sharer pressed Stop or the hotkey, or the helper let go).
remoteApp?.onControlChanged(state => {
  if (state.granted) return;
  memberGranted = false;
  memberStopped = state.reason === 'member-stopped' || state.reason === 'disconnected';
  sendData({ type: 'control-state', granted: false, reason: state.reason });
  if (ended || !stream) return;
  if (state.reason === 'member-stopped') { showAllowButton(`Allow ${guideName} to control again`); status(`Control is back with you. ${guideName} can still see your screen. Tap Allow to let them control again.`); }
  else status(`${guideName} can see your screen. Their pointer and drawings show on your screen.`);
});
// The computer refused the helper's clicks or keys (an administrator window, for example): tell them.
remoteApp?.onInputProblem?.(() => sendData({ type: 'control-problem' }));

function handleData(raw) {
  try {
    const message = JSON.parse(raw);
    if (!isGuide) {
      if (message.type === 'annotation') { if (overlayActive()) remoteApp.annotate({ event: message.event, x: message.x, y: message.y }); else mark(message.event, message.x, message.y); }
      if (message.type === 'clear') { clearMarks(); remoteApp?.clearMarks?.(); }
      if (message.type === 'guide-info') { guidePlatform = message.platform === 'mac' ? 'mac' : 'other'; if (memberGranted) remoteApp?.setGuidePlatform(guidePlatform); }
      // The helper re-takes control after pointing: the app refuses this if the sharer has pressed Stop.
      if (message.type === 'control-request') {
        if (!stream) sendData({ type: 'control-state', granted: false, reason: 'sharing-stopped' });
        else memberTurnOnControl(false);
      }
      if (message.type === 'control-release') remoteApp?.revoke('guide-released');
      if (message.type === 'input') remoteApp?.input(message.event);
      return;
    }
    // Helper side.
    if (message.type === 'hello') { memberCaps = { app: Boolean(message.app), canControl: Boolean(message.canControl), overlay: Boolean(message.overlay) }; if (memberCaps.overlay) $('pointer').classList.add('hidden'); showControlAvailability(); }
    if (message.type === 'control-state') setGuideControl(Boolean(message.granted), message.reason);
    if (message.type === 'control-problem' && controlling) status(`${who()}'s computer is not accepting your mouse and keyboard right now. If an administrator window or a security prompt is open there, they need to handle it themselves.`);
    if (message.type === 'stop') { setGuideControl(false, 'sharing-stopped'); closePeer(); status(`${who()} stopped sharing.`); }
  } catch { /* Ignore malformed peer messages. */ }
}
function bindChannel(next) {
  channel = next;
  channel.onmessage = event => handleData(event.data);
  channel.onopen = async () => {
    if (isGuide) { sendData({ type: 'guide-info', platform: guidePlatformSelf }); status(`Connected to ${who()}.`); }
    else {
      sendData({ type: 'hello', app: Boolean(remoteApp), canControl: sharedTarget === 'screen', overlay: overlayActive() });
      if (memberGranted) sendData({ type: 'control-state', granted: true });
      else if (controlRefusal) sendData({ type: 'control-state', granted: false, reason: controlRefusal });
    }
  };
  channel.onclose = () => {
    if (ended) return;
    if (isGuide) { setGuideControl(false, 'sharing-stopped'); setLive(false); status(`${who()} disconnected. Waiting for them to share again…`); }
    else remoteApp?.revoke('disconnected');
    pollSoon();
  };
}

// Connection quality from WebRTC stats: round trip and packet loss decide the rating; frame rate is shown
// but not rated, because browsers send few frames while a shared screen is still.
function showQuality(rating, label, detail) {
  $('quality').classList.remove('hidden', 'good', 'fair', 'poor');
  if (rating) $('quality').classList.add(rating);
  $('quality-label').textContent = label;
  $('quality-detail').textContent = detail || '';
}
async function sampleStats() {
  if (!pc) return;
  if (pc.connectionState === 'disconnected') { showQuality('poor', 'Reconnecting…'); return; }
  if (pc.connectionState !== 'connected') return;
  const report = await pc.getStats();
  let pair, video, local;
  report.forEach(stat => {
    if (stat.type === 'transport' && stat.selectedCandidatePairId) pair = report.get(stat.selectedCandidatePairId);
    if (stat.type === (isGuide ? 'inbound-rtp' : 'outbound-rtp') && stat.kind === 'video') video = stat;
  });
  if (!pair) report.forEach(stat => { if (stat.type === 'candidate-pair' && stat.nominated && stat.state === 'succeeded') pair = stat; });
  if (pair) local = report.get(pair.localCandidateId);
  const rtt = pair?.currentRoundTripTime != null ? Math.round(pair.currentRoundTripTime * 1000) : null;
  const bytes = video ? (isGuide ? video.bytesReceived : video.bytesSent) : null;
  const now = { at: performance.now(), bytes, lost: video?.packetsLost ?? 0, received: video?.packetsReceived ?? 0 };
  let kbps = null, loss = 0;
  if (lastStats && bytes != null && lastStats.bytes != null) {
    kbps = Math.round(((bytes - lastStats.bytes) * 8) / (now.at - lastStats.at));
    const lostNow = now.lost - lastStats.lost, receivedNow = now.received - lastStats.received;
    if (isGuide && lostNow + receivedNow > 0) loss = lostNow / (lostNow + receivedNow);
  }
  lastStats = now;
  const rating = rtt > 400 || loss > 0.05 ? 'poor' : rtt > 200 || loss > 0.02 ? 'fair' : 'good';
  const parts = [];
  if (video?.framesPerSecond != null) parts.push(`${Math.round(video.framesPerSecond)} fps`);
  if (kbps != null) parts.push(kbps >= 1000 ? `${(kbps / 1000).toFixed(1)} Mbps` : `${kbps} kbps`);
  if (rtt != null) parts.push(`${rtt} ms`);
  if (local) parts.push(local.candidateType === 'relay' ? 'via relay' : 'direct');
  showQuality(rating, { good: 'Good connection', fair: 'Fair connection', poor: 'Poor connection' }[rating], parts.join(' · '));
}

function closePeer() {
  if (channel) { channel.onclose = null; channel.close(); channel = null; }
  if (pc) { pc.onconnectionstatechange = null; pc.close(); pc = null; }
  clearInterval(statsTimer); lastStats = null;
  $('quality').classList.add('hidden');
  $('screen-video').srcObject = null;
  setLive(false); clearMarks();
  // End the voice call with the connection.
  localMicTrack?.stop(); localMicTrack = null; micMuted = false; micError = null;
  const callAudio = $('call-audio'); if (callAudio) callAudio.srcObject = null;
  $('mute').classList.add('hidden'); $('mute').classList.remove('muted', 'off');
}
function iceServers() {
  icePromise ||= api('ice').then(result => result.iceServers).catch(error => { icePromise = null; throw error; });
  return icePromise;
}
async function makePeer() {
  const servers = await iceServers();
  closePeer();
  const next = new RTCPeerConnection({ iceServers: servers });
  pc = next;
  next.onconnectionstatechange = () => {
    if (next.connectionState === 'failed') { showQuality('poor', 'Connection failed'); status('Connection failed. Try again, or switch to another network.'); }
    // A lost connection can leave the data channel open for a while; never leave the helper in control meanwhile.
    if (!isGuide && (next.connectionState === 'disconnected' || next.connectionState === 'failed')) remoteApp?.revoke('disconnected');
    if (next.connectionState === 'connected') sampleStats();
    else pollSoon();
  };
  statsTimer = setInterval(() => sampleStats().catch(() => {}), 2000);
  // Audio tracks are the voice call (both ways); video is the shared screen (helper only).
  next.ontrack = event => {
    if (event.track.kind === 'audio') { playCallAudio(event); return; }
    $('screen-video').srcObject = event.streams[0]; setLive(true);
  };
  if (isGuide) next.ondatachannel = event => bindChannel(event.channel);
  return next;
}
// ---- Voice call: a two-way audio track rides the same connection as the screen ----
async function enableMic() {
  if (localMicTrack) return localMicTrack;
  try {
    const mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    localMicTrack = mic.getAudioTracks()[0];
    localMicTrack.enabled = !micMuted;
    micError = null;
  } catch (error) { localMicTrack = null; micError = error?.name || 'Error'; /* No mic: you can still hear the other side. */ }
  return localMicTrack;
}
// Finds the call's one audio line. Its receiver always carries a track of the right kind, even
// before any media has arrived, so this works on both sides without waiting for a live connection.
function audioTransceiver() { return pc?.getTransceivers().find(t => t.receiver.track?.kind === 'audio'); }
// Tries the mic (again, if it failed before) and, once a transceiver exists, puts it on the call —
// no renegotiation needed, since the audio line was already offered either way.
async function attachMic() {
  await enableMic();
  const audioTx = audioTransceiver();
  if (audioTx && localMicTrack) { audioTx.direction = 'sendrecv'; try { await audioTx.sender.replaceTrack(localMicTrack); } catch { /* keep going without a live mic */ } }
  showCall();
}
function playCallAudio(event) {
  const el = $('call-audio');
  if (el) { el.srcObject = event.streams[0] || new MediaStream([event.track]); el.play().catch(() => {}); }
  showCall();
}
function micErrorMessage() {
  if (micError === 'NotAllowedError' || micError === 'PermissionDeniedError' || micError === 'SecurityError') return 'Microphone blocked for JITRemote. Allow it, then click to try again.';
  if (micError === 'NotFoundError' || micError === 'DevicesNotFoundError') return 'No microphone found. Click to try again.';
  if (micError) return 'Could not start your microphone. Click to try again.';
  return 'Your microphone is off — you can still hear the other side. Click to try again.';
}
function showCall() {
  $('mute').classList.remove('hidden');
  $('mute').disabled = false;
  if (!localMicTrack) { $('mute').classList.add('off'); $('mute').classList.remove('muted'); $('mute').textContent = 'Mic off'; $('mute').title = micErrorMessage(); return; }
  $('mute').classList.remove('off');
  updateMuteUI();
}
function updateMuteUI() {
  $('mute').classList.toggle('muted', micMuted);
  $('mute').textContent = micMuted ? 'Unmute' : 'Mute';
  $('mute').title = micMuted ? 'Unmute your microphone' : 'Mute your microphone';
}
// Signalling sends one complete description, so wait for candidates. Relay candidates can be slow; after
// the wait, send whatever has been gathered rather than failing.
function waitForIce(connection) {
  if (connection.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise(resolve => {
    const done = () => { clearTimeout(timer); connection.removeEventListener('icegatheringstatechange', check); resolve(); };
    const check = () => { if (connection.iceGatheringState === 'complete') done(); };
    const timer = setTimeout(done, 8000);
    connection.addEventListener('icegatheringstatechange', check);
  });
}
async function api(action, data = {}) {
  const options = { headers: { Authorization: `Bearer ${secret}` }, cache: 'no-store' };
  let url = endpoint;
  if (action === 'poll') url += `?id=${encodeURIComponent(id)}&role=${role}`;
  else { options.method = 'POST'; options.headers['Content-Type'] = 'application/json'; options.body = JSON.stringify({ action, id, role, ...data }); }
  const response = await fetch(url, options);
  // A busy or rate-limited server can answer without JSON; that is a failed request, not a broken page.
  let result = {};
  try { result = await response.json(); } catch { /* no JSON body */ }
  if (!response.ok) throw new Error(result.error || (response.status === 429 ? 'The server is busy. Trying again…' : 'Session request failed'));
  return result;
}

function guideConnected(name) {
  guideName = name;
  $('people-name').textContent = name;
  if (isGuide) return;
  remember(`remote-code-${id}`, null);
  $('code-state').classList.add('hidden');
  iceServers().catch(() => {});
  // The sharer taps one button to share and let the helper in.
  showAllowButton(remoteApp ? `Allow ${name} to see and control my screen` : `Share my screen with ${name}`);
  $('share-note').textContent = 'Close banking, payment and private apps first. Never share passwords, security codes or bank details, and stop at any time.';
  status(`${name} is connected. Tap the button below to share your screen${remoteApp ? ' and let them help' : ''}.`);
}
function stopCapture() {
  stream?.getTracks().forEach(track => track.stop());
  stream = null;
  sharedTarget = null; memberGranted = false; controlRefusal = null;
  if (!isGuide) { $('screen-video').srcObject = null; clearMarks(); }
  remoteApp?.shareEnded();
}
function memberSessionEnded(message) {
  $('code').textContent = '––– ––– ––– –––';
  $('copy-code')?.classList.add('hidden');
  $('code-label') && ($('code-label').textContent = '');
  $('code-expiry').textContent = message;
  $('code-state').classList.remove('hidden');
  $('new-code').classList.remove('hidden');
  $('share').classList.add('hidden');
  $('end').classList.add('hidden');
  $('screen-label').textContent = 'Session ended';
  $('live-dot').classList.remove('live');
}
function showCodeExpired() {
  codeExpired = true; ended = true;
  stopCapture();
  memberSessionEnded('This code expired before anyone connected.');
  status('Your code expired. Generate a new one to try again.');
}
async function poll() {
  pollTimer = null;
  if (ended) return;
  try {
    const result = await api('poll');
    if (result.ended) { finish('The session has ended.'); return; }
    if (result.expiresIn != null) { deadline = Date.now() + result.expiresIn; codeDeadline = null; }
    if (result.codeExpiresIn != null) codeDeadline = Date.now() + result.codeExpiresIn;
    if (isGuide && result.memberName && result.memberName !== memberName) { memberName = result.memberName; $('people-name').textContent = memberName; }
    if (!isGuide && result.guideName && result.guideName !== guideName) guideConnected(result.guideName);
    if (isGuide && result.guideName && !guideName) { guideName = result.guideName; }
    const signal = result.signal;
    if (isGuide && signal?.signalId && signal.signalId !== activeOfferId) {
      const offerId = signal.signalId;
      const connection = await makePeer();
      await connection.setRemoteDescription(signal.description);
      // Voice call: attach our mic to the audio line so it's two-way.
      try { await attachMic(); } catch { /* Voice is optional; never block seeing the screen. */ }
      const answer = await connection.createAnswer();
      await connection.setLocalDescription(answer);
      await waitForIce(connection);
      await api('answer', { signalId: offerId, description: connection.localDescription.toJSON() });
      activeOfferId = offerId;
      status(`${who()} is sharing. Connecting video…`);
    }
    if (!isGuide && pc && signal?.signalId && signal.signalId === signalId && !pc.remoteDescription) await pc.setRemoteDescription(signal.description);
  } catch (error) {
    if (error.message === 'Code expired') { showCodeExpired(); return; }
    if (['Session expired', 'Session ended', 'Session access denied'].includes(error.message)) { finish(error.message); return; }
    status(error.message);
  }
  // Once the two computers are talking directly, the server only needs an occasional check for the end of
  // the session or a new share. Any drop goes straight back to quick checks (see pollSoon).
  if (!ended) pollTimer = setTimeout(poll, pc?.connectionState === 'connected' && channel?.readyState === 'open' ? 8000 : isGuide ? 1800 : 2400);
}
// Check the server now rather than at the next slow tick. A check already under way schedules its own next one.
function pollSoon() {
  if (ended || pollTimer == null) return;
  clearTimeout(pollTimer);
  pollTimer = setTimeout(poll, 300);
}
function finish(message, panelMessage = 'Generate a new code to start a new session.') {
  ended = true;
  stopCapture();
  if (isGuide) setGuideControl(false);
  closePeer();
  remember(`remote-code-${id}`, null);
  $('timer').classList.add('hidden');
  if (isGuide) showEnded(message);
  else if (!codeExpired) memberSessionEnded(panelMessage);
  status(message);
}
// Helper's clean end-of-session view: a clear "ended" card with one way forward,
// and none of the live chrome (frozen frame, tools, quality, End button).
function showEnded(detail) {
  $('ended-detail').textContent = detail;
  $('screen-video').srcObject = null;
  $('empty-state').classList.add('hidden');
  $('code-state').classList.add('hidden');
  $('ended-state').classList.remove('hidden');
  $('guide-tools').classList.add('hidden');
  $('quality').classList.add('hidden');
  $('fullscreen').classList.add('hidden');
  $('end').classList.add('hidden');
  document.querySelector('.screen-footer')?.classList.add('hidden');
  $('screen-label').textContent = 'Session ended';
  $('live-dot').classList.remove('live');
  if (document.fullscreenElement) document.exitFullscreen?.();
}

// The sharer taps Allow / Share: pick the screen, start sharing, and (in the app) turn control on.
async function share() {
  if (ended || !guideName || !stream && $('share').disabled) return;
  // Already sharing a whole screen (re-allow after a Stop): just turn control back on.
  if (stream && remoteApp && sharedTarget === 'screen') { await memberTurnOnControl(true); return; }
  // Sharing a single window and asked for the whole screen instead: start the share again.
  if (stream) { stopCapture(); closePeer(); }
  $('share').disabled = true;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 20 }, audio: false });
    sharedTarget = remoteApp ? await remoteApp.sharedTarget() : null;
    stream.getVideoTracks()[0].onended = () => { stopCapture(); if (!ended) { memberSessionEnded('You stopped sharing. Generate a new code to start again.'); ended = true; api('end').catch(() => {}); status('You stopped sharing.'); } };
    status('Preparing a secure connection…');
    const connection = await makePeer();
    bindChannel(connection.createDataChannel('guide', { ordered: true }));
    for (const track of stream.getTracks()) connection.addTrack(track, stream);
    // Voice call: always offer a two-way audio line (with our mic if we have one), so either side can talk.
    try { await enableMic(); connection.addTransceiver(localMicTrack || 'audio', { direction: 'sendrecv' }); showCall(); } catch { /* Voice is optional; never block the screen share. */ }
    const offer = await connection.createOffer();
    await connection.setLocalDescription(offer);
    await waitForIce(connection);
    const result = await api('offer', { description: connection.localDescription.toJSON() });
    signalId = result.signalId;
    $('code-state').classList.add('hidden');
    $('share').classList.add('hidden');
    setLive(true);
    // Without the on-screen overlay, show the sharer what is being shared so the helper's pointer and
    // drawings have something to sit on.
    if (!overlayActive()) $('screen-video').srcObject = stream;
    if (remoteApp && sharedTarget === 'screen') {
      await memberTurnOnControl(true);
    } else if (remoteApp) {
      showAllowButton(`Share my entire screen so ${guideName} can control it`);
      status(`You shared a single window, so ${guideName} can see it, point and draw, but not control it. For control, share your entire screen.`);
    } else {
      status(`Your screen is shared. ${guideName} can see it, and their pointer and drawings show on the preview below. They cannot click or type.`);
    }
  } catch (error) {
    stopCapture();
    showAllowButton(remoteApp ? `Allow ${guideName} to see and control my screen` : `Share my screen with ${guideName}`);
    status(error.name === 'NotAllowedError' ? 'Sharing was cancelled. Tap the button when you are ready.' : error.message);
  }
}

function tick() {
  const now = Date.now();
  if (deadline && !ended) {
    const left = deadline - now;
    $('timer').classList.remove('hidden');
    $('timer').classList.toggle('warn', left < 5 * 60 * 1000);
    $('timer').textContent = `${clock(left)} left`;
    if (left <= 0) { api('end').catch(() => {}); finish('Your session time is up.', 'Your session time is up. Generate a new code to keep going.'); }
  }
  if (!isGuide && codeDeadline && !stream && !codeExpired && !ended) {
    const left = codeDeadline - now;
    $('code-expiry').textContent = `Share this code with someone you trust. It works once and expires in ${clock(left)}.`;
    if (left <= 0) showCodeExpired();
  }
}

function enterSession() {
  $('start').classList.add('hidden'); $('session').classList.remove('hidden');
  $('role-label').textContent = isGuide ? 'HELPER VIEW' : 'SHARING VIEW';
  $('session-title').textContent = 'Your remote session';
  const steps = isGuide
    ? ['Wait for the other person to tap Allow.', 'View their screen, point, draw, or take control.', 'Use Mute for voice and End session when finished.']
    : ['Share your 12-digit code with someone you trust.', 'Verify their name and tap Allow when they connect.', 'Press Stop control (or Ctrl+Alt+Esc) anytime.'];
  $('steps').replaceChildren(...steps.map(text => Object.assign(document.createElement('li'), { textContent: text })));
  if (isGuide) {
    $('guide-tools').classList.remove('hidden'); stage.classList.add('guide-active'); stage.tabIndex = 0;
    $('people-title').textContent = 'Connected to';
    $('people-name').textContent = memberName || 'Connecting…';
    $('empty-state').classList.remove('hidden');
    status('Waiting for them to tap Allow and share their screen…');
  } else {
    $('empty-state').classList.add('hidden');
    $('people-title').textContent = 'Connected helper';
    $('people-name').textContent = 'Waiting for someone to enter your code…';
    const code = recall(`remote-code-${id}`);
    $('code').textContent = code ? formatCode(code) : '––– ––– ––– –––';
    $('code-state').classList.remove('hidden');
    status('Waiting for your helper to enter the 12-digit code…');
  }
  setInterval(tick, 1000);
  poll();
}
function resume() {
  const params = new URLSearchParams(location.search);
  id = params.get('session');
  role = params.get('role') === 'guide' ? 'guide' : 'member';
  isGuide = role === 'guide';
  secret = location.hash.slice(1);
  if (!/^[A-Za-z0-9_-]{32}$/.test(id) || !/^[A-Za-z0-9_-]{32}$/.test(secret)) { $('start-status').textContent = 'This session link is invalid.'; return; }
  enterSession();
}

$('request').addEventListener('click', async () => {
  const name = $('member-name').value.trim();
  if (!name) { $('start-status').textContent = 'Please type your name first so your helper knows who you are.'; $('member-name').focus(); return; }
  if (!$('agree-terms').checked) {
    $('start-status').textContent = 'Please read the safety notice and tick the box to agree to the terms of use.';
    document.querySelector('.terms-box').classList.add('needs-agree');
    $('agree-terms').focus();
    return;
  }
  $('request').disabled = true;
  try {
    const response = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'request', name, agreed: TERMS_VERSION }), cache: 'no-store' });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not generate a code');
    remember(`remote-code-${result.id}`, result.code);
    history.replaceState(null, '', `/remote/?session=${encodeURIComponent(result.id)}#${result.memberKey}`);
    resume();
  } catch (error) { $('start-status').textContent = error.message; $('request').disabled = false; }
});
$('agree-terms').addEventListener('change', () => {
  document.querySelector('.terms-box').classList.remove('needs-agree');
  if ($('agree-terms').checked && $('start-status').textContent.includes('terms of use')) $('start-status').textContent = '';
});
// Open the full terms in place. No hash change: the session secret lives in the URL hash.
document.querySelectorAll('#open-terms, .terms-link').forEach(link => link.addEventListener('click', event => {
  event.preventDefault();
  $('terms').open = true;
  $('terms').scrollIntoView({ behavior: 'smooth', block: 'start' });
}));
$('join-code').addEventListener('input', event => {
  const digits = event.target.value.replace(/\D/g, '').slice(0, 12);
  event.target.value = formatCode(digits);
});
$('join-form').addEventListener('submit', async event => {
  event.preventDefault();
  const helperName = $('helper-name').value.trim();
  const code = $('join-code').value.replace(/\D/g, '');
  if (!helperName) { $('start-status').textContent = 'Please enter your name so the other person knows who is connecting.'; $('helper-name').focus(); return; }
  if (code.length !== 12) { $('start-status').textContent = 'Enter the 12-digit session code.'; $('join-code').focus(); return; }
  try { if ($('remember-name')?.checked) localStorage.setItem('jitremote-helper-name', helperName); else localStorage.removeItem('jitremote-helper-name'); } catch { /* storage unavailable */ }
  $('join').disabled = true;
  try {
    const response = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'join', code, name: helperName }), cache: 'no-store' });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not connect');
    memberName = result.memberName || '';
    history.replaceState(null, '', `/remote/?session=${encodeURIComponent(result.id)}&role=guide#${result.guideKey}`);
    resume();
  } catch (error) { $('start-status').textContent = error.message; $('join').disabled = false; }
});
$('new-code').addEventListener('click', () => { history.replaceState(null, '', '/remote'); location.reload(); });
$('restart').addEventListener('click', () => { history.replaceState(null, '', '/remote'); location.reload(); });
$('mute').addEventListener('click', async () => {
  if (!localMicTrack) { $('mute').disabled = true; $('mute').textContent = 'Checking…'; await attachMic(); return; }
  micMuted = !micMuted;
  localMicTrack.enabled = !micMuted;
  updateMuteUI();
});
$('share').addEventListener('click', share);
$('stop-share').addEventListener('click', () => { stopCapture(); sendData({ type: 'stop' }); ended = true; api('end').catch(() => {}); memberSessionEnded('You stopped sharing. Generate a new code to start again.'); status('You stopped sharing.'); });
$('end').addEventListener('click', async () => {
  let confirmed = true;
  try { await api('end'); } catch { confirmed = false; }
  finish(confirmed ? 'Session ended.' : 'Your view is closed, but the server could not confirm that the session ended.');
});
$('clear').addEventListener('click', () => { clearMarks(); sendData({ type: 'clear' }); });
// Full screen enlarges the shared screen. The stage keeps the video's aspect
// ratio while full screen (see styles.css), so pointer/draw/control stay exact.
$('fullscreen').addEventListener('click', () => {
  if (document.fullscreenElement === stage) document.exitFullscreen?.();
  else stage.requestFullscreen?.().catch(() => {});
});
document.addEventListener('fullscreenchange', () => {
  const on = document.fullscreenElement === stage;
  $('fullscreen').innerHTML = on ? '<span aria-hidden="true">⤢</span> Exit full screen' : '<span aria-hidden="true">⤢</span> Full screen';
  $('fullscreen').setAttribute('aria-label', on ? 'Exit full screen' : 'Enter full screen');
});
document.querySelectorAll('[data-tool]').forEach(button => button.addEventListener('click', () => {
  const next = button.dataset.tool;
  if (next === 'control') {
    if (controlling || controlPending || !memberCaps?.canControl) return;
    controlPending = true;
    sendData({ type: 'control-request', guidePlatform: guidePlatformSelf });
    status(`Asking ${who()} for control…`);
    return;
  }
  if (controlling || controlPending) { sendData({ type: 'control-release' }); setGuideControl(false, 'guide-released'); }
  selectTool(next);
}));
function position(event) { const rect = stage.getBoundingClientRect(); return { x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)), y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)) }; }
$('marks').addEventListener('pointerdown', event => {
  if (!isGuide || channel?.readyState !== 'open') return;
  if (controlling) { event.preventDefault(); stage.focus(); event.target.setPointerCapture(event.pointerId); sendInput({ kind: 'down', button: event.button, ...position(event) }); return; }
  if (tool !== 'draw') return;
  drawing = true; event.target.setPointerCapture(event.pointerId); const { x, y } = position(event); annotation('start', x, y);
});
$('marks').addEventListener('pointermove', event => {
  if (!isGuide || channel?.readyState !== 'open') return;
  if (controlling) { if (performance.now() - lastControlMove > 16) { lastControlMove = performance.now(); sendInput({ kind: 'move', ...position(event) }); } return; }
  const { x, y } = position(event); if (drawing) annotation('move', x, y); else if (tool === 'point' && performance.now() - lastPointer > 40) { lastPointer = performance.now(); annotation('point', x, y); }
});
$('marks').addEventListener('pointerup', event => {
  if (controlling) { sendInput({ kind: 'up', button: event.button, ...position(event) }); return; }
  if (!drawing) return; drawing = false; const { x, y } = position(event); annotation('finish', x, y);
});
$('marks').addEventListener('contextmenu', event => { if (controlling) event.preventDefault(); });
// Trackpads send many small wheel deltas; add them up into whole wheel notches of about 100 pixels.
stage.addEventListener('wheel', event => {
  if (!controlling) return;
  event.preventDefault();
  const scale = event.deltaMode === 1 ? 40 : event.deltaMode === 2 ? 800 : 1;
  wheelX += event.deltaX * scale; wheelY += event.deltaY * scale;
  const ticksX = Math.trunc(wheelX / 100), ticksY = Math.trunc(wheelY / 100);
  if (!ticksX && !ticksY) return;
  wheelX -= ticksX * 100; wheelY -= ticksY * 100;
  sendInput({ kind: 'wheel', ticksX, ticksY, ...position(event) });
}, { passive: false });
stage.addEventListener('keydown', event => {
  if (!controlling || !event.code) return;
  event.preventDefault();
  heldKeys.add(event.code);
  sendInput({ kind: 'key', action: 'down', code: event.code });
});
stage.addEventListener('keyup', event => {
  if (!controlling || !event.code) return;
  event.preventDefault();
  heldKeys.delete(event.code);
  sendInput({ kind: 'key', action: 'up', code: event.code });
  // macOS never sends keyup for keys pressed while Command is held, so let go of them with Command.
  if (event.code === 'MetaLeft' || event.code === 'MetaRight') releaseHeldKeys();
});
stage.addEventListener('blur', () => { if (controlling) releaseHeldKeys(); });
$('screen-video').addEventListener('loadedmetadata', () => { const video = $('screen-video'); if (video.videoWidth && video.videoHeight) { stage.style.aspectRatio = `${video.videoWidth}/${video.videoHeight}`; stage.style.setProperty('--ar', video.videoWidth / video.videoHeight); } });
// Inside the desktop app, hide download and web-landing sections so the app stays clean and focused.
if (remoteApp) {
  $('get-app').classList.add('hidden');
  document.querySelectorAll('.web-only').forEach(el => el.classList.add('hidden'));
} else {
  // Browser: the sharer can share (view, point, draw & voice) but can't be controlled — lead with the free desktop app.
  $('get-support-intro').classList.add('hidden');
  $('get-support-app-first').classList.remove('hidden');
  $('view-only-note').classList.remove('hidden');
  if (/mac/i.test(navigator.userAgentData?.platform || navigator.userAgent)) { $('download-mac').classList.replace('secondary', 'primary'); $('download-win').classList.replace('primary', 'secondary'); }
}
// Pre-fill a remembered helper name, and let the sharer copy their code.
try { const saved = localStorage.getItem('jitremote-helper-name'); if (saved) { $('helper-name').value = saved; $('remember-name').checked = true; } } catch { /* storage unavailable */ }
$('copy-code')?.addEventListener('click', async () => {
  const digits = $('code').textContent.replace(/\D/g, '');
  if (digits.length !== 12) return;
  try { await navigator.clipboard.writeText(digits); $('copy-code').textContent = 'Copied'; setTimeout(() => { $('copy-code').textContent = 'Copy code'; }, 2000); }
  catch { status('Could not copy — read the code aloud instead.'); }
});
if (new URLSearchParams(location.search).get('session')) resume();
