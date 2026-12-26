// The host's side of a match with a friend: the game's picture and sound go to the friend's browser,
// the friend's buttons come back as controller 2. The game itself plays its local two-player match.
import { NO_PAD, type PadState, type RemotePad } from './input';
import { RoomLink, call, unpackPad, type Room, type Signal } from './room';

const MAX_HEIGHT = 720, MAX_BITRATE = 8_000_000;
/** No packet for this long: the friend's buttons are let go (a hidden page sends none). */
const SILENCE_MS = 500;

export class Friend implements RemotePad {
  private link: RoomLink | null = null;
  private media: { canvas: HTMLCanvasElement; stream: MediaStream } | null = null;
  private pc: RTCPeerConnection | null = null;
  private pads: RTCDataChannel | null = null;
  private attempt = '';
  private early: RTCIceCandidateInit[] = [];
  private peer: string | null = null;
  private ice: RTCIceServer[] = [];
  private pad: PadState = NO_PAD;
  private pressed = 0;       // buttons seen since the game last looked: a tap between two frames counts
  private heardAt = 0;
  private sequence = -1;
  private retry = 0;

  constructor(private say: (s: string) => void, private log: (s: string) => void, private closed: () => void) {}

  /** Opens a room (or takes `old` back after a reload). */
  async open(old: Partial<Room>): Promise<Room> {
    const room = await call<Room>('', { room: old.room, key: old.key });
    this.link?.close();   // not leave(): it may be the same room
    this.drop();
    this.ice = room.ice;
    this.link = new RoomLink(room, id => this.onPeer(id), m => void this.onSignal(m).catch(e => this.log(`[friend] ${String(e)}`)),
      () => { this.link = null; this.say('The room was closed by the server.'); this.closed(); });
    return room;
  }

  /** The game is running: what the friend sees and hears. */
  start(canvas: HTMLCanvasElement, sound: MediaStream) {
    const stream = canvas.captureStream();
    for (const t of stream.getVideoTracks()) t.contentHint = 'motion';
    for (const t of sound.getAudioTracks()) { t.contentHint = 'music'; stream.addTrack(t); }
    this.media = { canvas, stream };
    if (this.peer) void this.connect();
  }

  // ---- RemotePad ----
  state(): PadState | null {
    if (this.pads?.readyState !== 'open') return null;
    if (performance.now() - this.heardAt > SILENCE_MS) { this.pressed = 0; return [1, 0, 0, 0, 0, 0, 0, 0]; }
    const p: PadState = [...this.pad];
    p[1] |= this.pressed;
    this.pressed = 0;
    return p;
  }
  rumble(strong: number, weak: number) {
    if (this.pads?.readyState === 'open') this.pads.send(new Uint16Array([strong, weak]));
  }

  // ---- the connection ----
  private onPeer(id: string | null) {
    // away from the server isn't away from the match: that connection has its own state
    if (!id || (id === this.peer && this.pc)) return;
    this.peer = id;
    if (this.media) void this.connect(); else this.say('Your friend is here. Press Play.');
  }

  private drop() {
    clearTimeout(this.retry);
    this.pc?.close();
    this.pc = this.pads = null;
    this.early = [];
    this.pressed = 0;
  }

  private async connect() {
    this.drop();
    const s = this.attempt = crypto.randomUUID(), { canvas, stream } = this.media!;
    const pc = this.pc = new RTCPeerConnection({ iceServers: this.ice });
    (window as unknown as { hostPeer: RTCPeerConnection }).hostPeer = pc;   // for the browser's console
    pc.onicecandidate = e => this.link?.send({ s, ice: e.candidate?.toJSON() ?? null });
    pc.onconnectionstatechange = () => {
      if (pc !== this.pc) return;
      this.log(`[friend] ${pc.connectionState}`);
      if (pc.connectionState === 'connected') this.say('Your friend is playing as controller 2.');
      if (pc.connectionState === 'disconnected') this.say('The connection to your friend is interrupted...');
      if (pc.connectionState === 'failed') this.again();
    };
    const pads = this.pads = pc.createDataChannel('pad', { ordered: false, maxRetransmits: 0 });
    pads.binaryType = 'arraybuffer';
    this.sequence = -1;
    this.pad = [1, 0, 0, 0, 0, 0, 0, 0];
    pads.onmessage = e => {
      const p = e.data instanceof ArrayBuffer ? unpackPad(e.data) : null;
      if (!p || p.sequence <= this.sequence) return;
      this.sequence = p.sequence;
      this.pad = p.pad;
      this.pressed |= p.pad[1];
      this.heardAt = performance.now();
    };
    // the friend closed the page, or left
    pads.onclose = () => {
      if (pads !== this.pads) return;
      this.say('Your friend left. The link still works.');
      this.drop();
      this.peer = null;
    };
    for (const t of stream.getTracks()) {
      // a stream each: in one, the picture would wait for the sound to be in step with it
      const sender = pc.addTrack(t, new MediaStream([t]));
      if (t.kind === 'video') this.limit(pc, sender, canvas);
    }
    // H.264 first: the codec most graphics chips encode
    const video = pc.getTransceivers().find(t => t.sender.track?.kind === 'video')!;
    const h264 = (c: { mimeType: string }) => c.mimeType.toLowerCase() === 'video/h264' ? 0 : 1;
    video.setCodecPreferences([...RTCRtpReceiver.getCapabilities('video')?.codecs ?? []].sort((a, b) => h264(a) - h264(b)));
    await pc.setLocalDescription();
    if (pc === this.pc) this.link?.send({ s, sdp: pc.localDescription!.toJSON() });
    // no answer (its page was just closing): once more if it is still there
    this.retry = window.setTimeout(() => { if (pc === this.pc && pc.connectionState !== 'connected') this.again(); }, 20000);
  }
  private again() {
    this.say('Connecting to your friend again...');
    this.drop();
    this.retry = window.setTimeout(() => { if (!this.pc && this.peer) void this.connect(); }, 1000);
  }

  /** The picture sent: at most 720 lines, whatever the window's size, and frames before sharpness. */
  private limit(pc: RTCPeerConnection, sender: RTCRtpSender, canvas: HTMLCanvasElement) {
    let set = 0;
    const apply = () => {
      if (pc.connectionState === 'closed') return clearInterval(timer);
      const scale = Math.max(1, canvas.height / MAX_HEIGHT), p = sender.getParameters();
      if (scale === set || !p.encodings?.length) return;
      p.degradationPreference = 'maintain-framerate';
      Object.assign(p.encodings[0], { maxBitrate: MAX_BITRATE, maxFramerate: 60, scaleResolutionDownBy: scale, priority: 'high', networkPriority: 'high' });
      sender.setParameters(p).then(() => { set = scale; }, () => {});
    };
    const timer = setInterval(apply, 1000);
  }

  private async onSignal(m: Signal) {
    const pc = this.pc;
    if (!pc || m.s !== this.attempt) return;
    if (m.sdp) {
      await pc.setRemoteDescription(m.sdp);
      for (const c of this.early.splice(0)) await pc.addIceCandidate(c);
    } else if (m.ice) {
      if (pc.remoteDescription) await pc.addIceCandidate(m.ice); else this.early.push(m.ice);
    }
  }
}
