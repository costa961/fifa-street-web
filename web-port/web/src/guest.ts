// The friend's page, /join on the server (no login, no game files): shows the host's game and sends this player's buttons.
// The room is in the address after '#', which browsers don't send to servers.
import { attachPad, type PadState } from './input';
import { setupControls } from './controls';
import { RoomLink, call, packPad, type Room, type Signal } from './room';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const startEl = $('start'), stageEl = $('stage'), statusEl = $('status'), statsEl = $('fps');
const video = $<HTMLVideoElement>('video'), sound = new Audio(), join = $<HTMLButtonElement>('join'), showStats = $<HTMLInputElement>('showStats');
const status = (s: string, error = false) => { statusEl.textContent = s; statusEl.classList.toggle('error', error); };
const roomName = location.hash.slice(1);

let link: RoomLink | null = null, pc: RTCPeerConnection | null = null, pads: RTCDataChannel | null = null;
let attempt = '', early: RTCIceCandidateInit[] = [], sequence = 0;

async function onSignal(m: Signal, ice: RTCIceServer[]) {
  if (m.sdp) {
    pc?.close();
    attempt = m.s;
    early = [];
    const c = pc = new RTCPeerConnection({ iceServers: ice });
    (window as unknown as { guestPeer: RTCPeerConnection }).guestPeer = c;   // for the browser's console
    c.onicecandidate = e => link?.send({ s: m.s, ice: e.candidate?.toJSON() ?? null });
    c.ontrack = e => {
      // shown as soon as it arrives: no waiting for smoothness
      if ('jitterBufferTarget' in e.receiver) (e.receiver as unknown as { jitterBufferTarget: number }).jitterBufferTarget = 0;
      const el = e.track.kind === 'video' ? video : sound;
      el.srcObject = e.streams[0];
      void el.play().catch(() => {});
    };
    c.ondatachannel = e => {
      pads = e.channel;
      pads.binaryType = 'arraybuffer';
      sequence = 0;
      pads.onmessage = r => pad.rumble(...(new Uint16Array(r.data as ArrayBuffer) as unknown as [number, number]));
    };
    c.onconnectionstatechange = () => {
      if (c !== pc) return;
      if (c.connectionState === 'connected') status('');
      if (c.connectionState === 'disconnected' || c.connectionState === 'failed') status('The connection is interrupted. Trying again...');
    };
    await c.setRemoteDescription(m.sdp);
    const answer = await c.createAnswer();
    // stereo is asked for by the side that listens
    answer.sdp = answer.sdp!.replace(/(a=fmtp:\d+ [^\r\n]*useinbandfec=1)/g, '$1;stereo=1;maxaveragebitrate=160000');
    await c.setLocalDescription(answer);
    link?.send({ s: m.s, sdp: c.localDescription!.toJSON() });
    for (const x of early.splice(0)) await c.addIceCandidate(x);
  } else if (m.ice && m.s === attempt) {
    if (pc?.remoteDescription) await pc.addIceCandidate(m.ice); else early.push(m.ice);
  }
}

const sendPad = (p: PadState) => {
  // a full queue means a stuck connection: old buttons are worth nothing
  if (pads?.readyState === 'open' && pads.bufferedAmount < 256) pads.send(packPad(++sequence, p));
};
let pad: { rumble(strong: number, weak: number): void };

join.onclick = async () => {
  join.disabled = true;
  status('Joining...');
  const slot = `fifastreet-room-${roomName}`;
  try {
    const room = await call<Room>(`/${encodeURIComponent(roomName)}/join`, { key: sessionStorage.getItem(slot) ?? undefined });
    room.room = roomName;
    sessionStorage.setItem(slot, room.key);
    startEl.hidden = true;
    stageEl.hidden = false;
    pad = attachPad(sendPad);
    status('Waiting for your friend to start the game...');
    link = new RoomLink(room, id => { if (!id && pc?.connectionState !== 'connected') status('Waiting for your friend...'); },
      m => void onSignal(m, room.ice).catch(e => status(String(e), true)),
      () => { if (pc?.connectionState !== 'connected') status('The room was closed. Ask for a new link.', true); });
    if (showStats.checked) stats();
  } catch (e) {
    join.disabled = false;
    status((e as Error).message, true);
  }
};
window.addEventListener('pagehide', () => { pc?.close(); link?.leave(); });

function stats() {
  statsEl.hidden = false;
  setInterval(async () => {
    let fps = 0, ping = 0, relayed = false;
    const all = await pc?.getStats();
    all?.forEach(r => {
      if (r.type === 'inbound-rtp' && r.kind === 'video') fps = r.framesPerSecond ?? 0;
      if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded') {
        ping = (r.currentRoundTripTime ?? 0) * 1000;
        relayed = all.get(r.localCandidateId)?.candidateType === 'relay' || all.get(r.remoteCandidateId)?.candidateType === 'relay';
      }
    });
    statsEl.textContent = `${Math.round(fps)} fps, ${Math.round(ping)} ms${relayed ? ', through the server' : ''}`;
  }, 1000);
}

function toggleFullscreen() {
  if (document.fullscreenElement) void document.exitFullscreen();
  else void stageEl.requestFullscreen({ navigationUI: 'hide' }).then(() =>
    (navigator as unknown as { keyboard?: { lock(k: string[]): Promise<void> } }).keyboard?.lock(['Escape'])).catch(() => {});
}
window.addEventListener('keydown', e => {
  if (e.code === 'KeyF' && !e.repeat && !stageEl.hidden) { e.preventDefault(); toggleFullscreen(); }
});
stageEl.addEventListener('dblclick', toggleFullscreen);
setupControls();

if (!/^[\w-]{12}$/.test(roomName)) {
  join.disabled = true;
  status('This address has no room in it. Open the link your friend sent you.', true);
}
window.addEventListener('hashchange', () => location.reload());
