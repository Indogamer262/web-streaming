(() => {
  'use strict';

  // WebRTC config: empty iceServers works directly on LAN and Tailscale without external STUN
  const RTC_CONFIG = {
    iceServers: []
  };

  // Views
  const viewMenu = document.getElementById('view-menu');
  const viewClient = document.getElementById('view-client');
  const viewSharerSetup = document.getElementById('view-sharer-setup');
  const viewSharerActive = document.getElementById('view-sharer-active');

  // Menu buttons
  const btnRoleSharer = document.getElementById('btn-role-sharer');
  const btnRoleClient = document.getElementById('btn-role-client');

  // Client elements
  const remoteVideo = document.getElementById('remote-video');
  const noSignalEl = document.getElementById('no-signal');
  const btnUnmute = document.getElementById('btn-unmute');
  const btnClientBack = document.getElementById('btn-client-back');

  // Sharer setup elements
  const setupTitle = document.getElementById('setup-title');
  const setupMessage = document.getElementById('setup-message');
  const formPassword = document.getElementById('form-password');
  const inputPassword = document.getElementById('input-password');
  const passwordError = document.getElementById('password-error');
  const btnSubmitPassword = document.getElementById('btn-submit-password');
  const btnSetupBackForm = document.getElementById('btn-setup-back-form');
  const conflictActions = document.getElementById('conflict-actions');
  const btnTakeoverPrompt = document.getElementById('btn-takeover-prompt');
  const btnConflictBack = document.getElementById('btn-conflict-back');
  const noticeActions = document.getElementById('notice-actions');
  const btnRetryCapture = document.getElementById('btn-retry-capture');
  const btnNoticeBack = document.getElementById('btn-notice-back');

  // Active sharer elements
  const localPreview = document.getElementById('local-preview');
  const sharerAudioBadge = document.getElementById('sharer-audio-badge');
  const sharerClientsBadge = document.getElementById('sharer-clients-badge');
  const btnStopShare = document.getElementById('btn-stop-share');

  // State
  let ws = null;
  let currentRole = null; // null | 'client' | 'sharer'
  let pendingTakeover = false;
  let localStream = null;
  let clientPeer = null;
  let activeSharerPeerId = null;
  const sharerPeers = new Map(); // clientId -> RTCPeerConnection
  let clientIdleTimer = null;

  function showView(target) {
    [viewMenu, viewClient, viewSharerSetup, viewSharerActive].forEach((el) => {
      el.classList.toggle('active', el === target);
    });
  }

  function wsSend(payload) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
      return true;
    }
    return false;
  }

  function connectWebSocket() {
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${protocol}//${window.location.host}`;
    ws = new WebSocket(url);

    ws.addEventListener('open', () => {
      // Re-sync client role automatically if connection dropped while watching
      if (currentRole === 'client') {
        wsSend({ type: 'join-client' });
      }
    });

    ws.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      handleServerMessage(msg);
    });

    ws.addEventListener('close', () => {
      if (currentRole === 'sharer') {
        cleanupSharerLocal();
        showNoticeView(
          'Koneksi Terputus',
          'Koneksi ke server terputus. Silakan kembali ke menu utama.'
        );
      } else if (currentRole === 'client') {
        resetClientVideo();
      }
      setTimeout(connectWebSocket, 1500);
    });
  }

  function handleServerMessage(msg) {
    switch (msg.type) {
      case 'sharer-status': {
        if (!msg.passwordConfigured) {
          showNoticeView(
            'Konfigurasi Belum Lengkap',
            'SHARE_PASSWORD belum diisi pada file .env di server.'
          );
          return;
        }
        if (msg.hasActiveSharer) {
          showConflictWarning();
        } else {
          showPasswordPrompt(false);
        }
        break;
      }

      case 'sharer-auth-result': {
        btnSubmitPassword.disabled = false;
        if (msg.ok) {
          attemptScreenCapture();
          return;
        }
        if (msg.reason === 'sharer-exists') {
          showConflictWarning();
          return;
        }
        passwordError.textContent = msg.message || 'Password salah.';
        passwordError.classList.remove('hidden');
        inputPassword.select();
        break;
      }

      case 'sharer-conflict': {
        cleanupSharerLocal();
        showConflictWarning();
        break;
      }

      case 'sharer-started': {
        const clientIds = Array.isArray(msg.clients) ? msg.clients : [];
        clientIds.forEach((clientId) => {
          createOfferForClient(clientId);
        });
        updateSharerClientsBadge();
        break;
      }

      case 'client-joined': {
        if (currentRole === 'sharer' && localStream && msg.clientId) {
          createOfferForClient(msg.clientId);
        }
        break;
      }

      case 'client-left': {
        if (msg.clientId) {
          closeSharerPeer(msg.clientId);
        }
        break;
      }

      case 'taken-over': {
        cleanupSharerLocal();
        currentRole = null;
        showNoticeView(
          'Stream Dihentikan',
          msg.message || 'Stream anda telah diambil alih oleh perangkat lain'
        );
        break;
      }

      case 'sharer-available': {
        if (currentRole === 'client') {
          activeSharerPeerId = msg.sharerId;
        }
        break;
      }

      case 'no-signal': {
        if (currentRole === 'client') {
          resetClientVideo();
        }
        break;
      }

      case 'signal': {
        handleRtcSignal(msg.senderId, msg.data);
        break;
      }

      default:
        break;
    }
  }

  // --------------------
  // Setup & Notice UI
  // --------------------

  function hideAllSetupSections() {
    setupMessage.classList.add('hidden');
    formPassword.classList.add('hidden');
    passwordError.classList.add('hidden');
    conflictActions.classList.add('hidden');
    noticeActions.classList.add('hidden');
    btnRetryCapture.classList.add('hidden');
  }

  function showPasswordPrompt(isTakeover) {
    pendingTakeover = isTakeover;
    hideAllSetupSections();
    setupTitle.textContent = isTakeover ? 'Ambil Alih Stream' : 'Password Share Screen';
    setupMessage.textContent = isTakeover
      ? 'Masukkan password untuk memutus sharer saat ini dan mengambil alih layar.'
      : 'Masukkan password untuk memulai share screen.';
    setupMessage.classList.remove('hidden');
    formPassword.classList.remove('hidden');
    inputPassword.value = '';
    btnSubmitPassword.disabled = false;
    btnSubmitPassword.textContent = isTakeover ? 'Ambil Alih & Share' : 'Mulai Share';
    showView(viewSharerSetup);
    setTimeout(() => inputPassword.focus(), 30);
  }

  function showConflictWarning() {
    hideAllSetupSections();
    setupTitle.textContent = 'Sharer Sedang Aktif';
    setupMessage.textContent =
      'Sudah ada perangkat lain yang sedang melakukan share screen.';
    setupMessage.classList.remove('hidden');
    conflictActions.classList.remove('hidden');
    showView(viewSharerSetup);
  }

  function showNoticeView(title, message, allowRetryCapture = false) {
    hideAllSetupSections();
    setupTitle.textContent = title;
    setupMessage.textContent = message;
    setupMessage.classList.remove('hidden');
    noticeActions.classList.remove('hidden');
    if (allowRetryCapture) {
      btnRetryCapture.classList.remove('hidden');
    }
    showView(viewSharerSetup);
  }

  function returnToMenu() {
    if (currentRole === 'sharer') {
      wsSend({ type: 'stop-sharer' });
      cleanupSharerLocal();
    } else if (currentRole === 'client') {
      wsSend({ type: 'leave-role' });
      resetClientVideo();
    }
    currentRole = null;
    pendingTakeover = false;
    showView(viewMenu);
  }

  // --------------------
  // Sharer Logic
  // --------------------

  async function requestDisplayStream() {
    const richConstraints = {
      video: {
        frameRate: { ideal: 60, max: 60 }
      },
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false
      },
      systemAudio: 'include',
      windowAudio: 'system',
      surfaceSwitching: 'include'
    };

    try {
      return await navigator.mediaDevices.getDisplayMedia(richConstraints);
    } catch (err) {
      // Fallback if browser rejects Chromium-specific hints or audio constraints
      if (err && (err.name === 'TypeError' || err.name === 'OverconstrainedError')) {
        try {
          return await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
        } catch {
          return await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
        }
      }
      throw err;
    }
  }

  async function attemptScreenCapture() {
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== 'function') {
      showNoticeView(
        'Browser Tidak Mendukung / Butuh Secure Context',
        'Fitur share screen hanya berjalan di localhost (misal via socat/SSH tunnel) atau HTTPS.'
      );
      return;
    }

    try {
      const stream = await requestDisplayStream();
      localStream = stream;
      currentRole = 'sharer';

      const hasAudio = stream.getAudioTracks().length > 0;
      sharerAudioBadge.textContent = hasAudio ? 'Audio: Aktif' : 'Audio: Tidak ada';

      localPreview.srcObject = stream;
      showView(viewSharerActive);
      updateSharerClientsBadge();

      // Stop sharing when user clicks browser's native "Stop sharing" button
      const [videoTrack] = stream.getVideoTracks();
      if (videoTrack) {
        videoTrack.addEventListener('ended', () => {
          if (currentRole === 'sharer') {
            returnToMenu();
          }
        });
      }

      wsSend({ type: 'start-sharer' });
    } catch (err) {
      const cancelled = err && (err.name === 'NotAllowedError' || err.name === 'AbortError');
      showNoticeView(
        'Share Screen Dibatalkan',
        cancelled
          ? 'Pemilihan layar dibatalkan atau izin tidak diberikan oleh browser.'
          : `Gagal menangkap layar: ${err.message || err.name}`,
        true
      );
    }
  }

  function createOfferForClient(clientId) {
    if (!localStream) {
      return;
    }

    closeSharerPeer(clientId);

    const pc = new RTCPeerConnection(RTC_CONFIG);
    sharerPeers.set(clientId, pc);
    updateSharerClientsBadge();

    localStream.getTracks().forEach((track) => {
      pc.addTrack(track, localStream);
    });

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        wsSend({
          type: 'signal',
          targetId: clientId,
          data: { candidate: event.candidate }
        });
      }
    };

    pc.onconnectionstatechange = () => {
      if (
        pc.connectionState === 'failed' ||
        pc.connectionState === 'closed' ||
        pc.connectionState === 'disconnected'
      ) {
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
          closeSharerPeer(clientId);
        }
      }
    };

    pc.createOffer()
      .then((offer) => pc.setLocalDescription(offer))
      .then(() => {
        wsSend({
          type: 'signal',
          targetId: clientId,
          data: { sdp: pc.localDescription }
        });
      })
      .catch((err) => {
        console.error('Failed to create offer:', err);
        closeSharerPeer(clientId);
      });
  }

  function closeSharerPeer(clientId) {
    const pc = sharerPeers.get(clientId);
    if (pc) {
      pc.onicecandidate = null;
      pc.onconnectionstatechange = null;
      pc.close();
      sharerPeers.delete(clientId);
    }
    updateSharerClientsBadge();
  }

  function updateSharerClientsBadge() {
    sharerClientsBadge.textContent = `Client: ${sharerPeers.size}`;
  }

  function cleanupSharerLocal() {
    for (const clientId of Array.from(sharerPeers.keys())) {
      closeSharerPeer(clientId);
    }
    if (localStream) {
      localStream.getTracks().forEach((track) => track.stop());
      localStream = null;
    }
    localPreview.srcObject = null;
  }

  // --------------------
  // Client Logic
  // --------------------

  function enterClientMode() {
    currentRole = 'client';
    resetClientVideo();
    showView(viewClient);
    revealClientControlsBriefly();
    wsSend({ type: 'join-client' });
  }

  function resetClientVideo() {
    if (clientPeer) {
      clientPeer.ontrack = null;
      clientPeer.onicecandidate = null;
      clientPeer.onconnectionstatechange = null;
      clientPeer.close();
      clientPeer = null;
    }
    activeSharerPeerId = null;
    remoteVideo.srcObject = null;
    remoteVideo.muted = false;
    btnUnmute.classList.add('hidden');
    noSignalEl.classList.remove('hidden');
  }

  function createClientPeer(sharerId) {
    resetClientVideo();
    activeSharerPeerId = sharerId;

    const pc = new RTCPeerConnection(RTC_CONFIG);
    clientPeer = pc;

    pc.ontrack = (event) => {
      const [stream] = event.streams;
      if (!stream) {
        return;
      }
      if (remoteVideo.srcObject !== stream) {
        remoteVideo.srcObject = stream;
      }
      noSignalEl.classList.add('hidden');
      tryPlayRemoteVideo();
    };

    pc.onicecandidate = (event) => {
      if (event.candidate && activeSharerPeerId) {
        wsSend({
          type: 'signal',
          targetId: activeSharerPeerId,
          data: { candidate: event.candidate }
        });
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        resetClientVideo();
      }
    };

    return pc;
  }

  async function tryPlayRemoteVideo() {
    try {
      remoteVideo.muted = false;
      await remoteVideo.play();
      btnUnmute.classList.add('hidden');
    } catch {
      // Browser blocked unmuted autoplay; play muted and show unmute button
      try {
        remoteVideo.muted = true;
        await remoteVideo.play();
        btnUnmute.classList.remove('hidden');
      } catch (err) {
        console.error('Video play failed:', err);
      }
    }
  }

  function revealClientControlsBriefly() {
    viewClient.classList.add('controls-visible');
    clearTimeout(clientIdleTimer);
    clientIdleTimer = setTimeout(() => {
      viewClient.classList.remove('controls-visible');
    }, 2500);
  }

  // --------------------
  // Shared WebRTC Signal Handler
  // --------------------

  async function handleRtcSignal(senderId, data) {
    if (!senderId || !data) {
      return;
    }

    if (currentRole === 'client') {
      if (data.sdp && data.sdp.type === 'offer') {
        const pc = createClientPeer(senderId);
        try {
          await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          wsSend({
            type: 'signal',
            targetId: senderId,
            data: { sdp: pc.localDescription }
          });
        } catch (err) {
          console.error('Failed handling offer:', err);
        }
      } else if (data.candidate && clientPeer && senderId === activeSharerPeerId) {
        try {
          await clientPeer.addIceCandidate(new RTCIceCandidate(data.candidate));
        } catch (err) {
          console.error('Failed adding client ICE candidate:', err);
        }
      }
      return;
    }

    if (currentRole === 'sharer') {
      const pc = sharerPeers.get(senderId);
      if (!pc) {
        return;
      }
      if (data.sdp && data.sdp.type === 'answer') {
        try {
          await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
        } catch (err) {
          console.error('Failed setting answer:', err);
        }
      } else if (data.candidate) {
        try {
          await pc.addIceCandidate(new RTCIceCandidate(data.candidate));
        } catch (err) {
          console.error('Failed adding sharer ICE candidate:', err);
        }
      }
    }
  }

  // --------------------
  // Event Listeners
  // --------------------

  btnRoleClient.addEventListener('click', () => {
    enterClientMode();
  });

  btnRoleSharer.addEventListener('click', () => {
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== 'function') {
      showNoticeView(
        'Browser Tidak Mendukung / Butuh Secure Context',
        'Fitur share screen hanya berjalan di localhost (misal via socat/SSH tunnel) atau HTTPS.'
      );
      return;
    }
    if (!wsSend({ type: 'check-sharer-status' })) {
      showNoticeView(
        'Menghubungkan...',
        'Koneksi ke server belum siap. Coba lagi sebentar.'
      );
    }
  });

  formPassword.addEventListener('submit', (event) => {
    event.preventDefault();
    const password = inputPassword.value;
    passwordError.classList.add('hidden');
    btnSubmitPassword.disabled = true;

    const sent = wsSend({
      type: 'authorize-sharer',
      password,
      takeover: pendingTakeover
    });

    if (!sent) {
      btnSubmitPassword.disabled = false;
      passwordError.textContent = 'Koneksi server terputus.';
      passwordError.classList.remove('hidden');
    }
  });

  btnTakeoverPrompt.addEventListener('click', () => {
    showPasswordPrompt(true);
  });

  btnRetryCapture.addEventListener('click', () => {
    attemptScreenCapture();
  });

  btnSetupBackForm.addEventListener('click', returnToMenu);
  btnConflictBack.addEventListener('click', returnToMenu);
  btnNoticeBack.addEventListener('click', returnToMenu);
  btnStopShare.addEventListener('click', returnToMenu);
  btnClientBack.addEventListener('click', returnToMenu);

  btnUnmute.addEventListener('click', async () => {
    remoteVideo.muted = false;
    try {
      await remoteVideo.play();
      btnUnmute.classList.add('hidden');
    } catch (err) {
      console.error('Unmute failed:', err);
    }
  });

  viewClient.addEventListener('mousemove', revealClientControlsBriefly);
  viewClient.addEventListener('touchstart', revealClientControlsBriefly, { passive: true });

  connectWebSocket();
})();
