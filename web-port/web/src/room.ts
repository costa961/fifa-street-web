// One side of a room on the server (tools/rooms.mjs): who is there, and messages to the other side.
// Then the pad packets the friend's page sends to the host's over the data channel.
import type { PadState } from './input';

export interface Room { room: string; key: string; ice: RTCIceServer[] }
/** WebRTC set-up messages. `s` names the connection attempt, so that late ones of an older attempt are dropped. */
export type Signal = { s: string; sdp?: RTCSessionDescriptionInit; ice?: RTCIceCandidateInit | null };

export async function call<T>(path: string, body: unknown): Promise<T> {
  let r: Response;
  try {
    r = await fetch(`/api/rooms${path}`, { method: 'POST', body: JSON.stringify(body) });
  } catch { throw new Error('The server does not answer.'); }
  const value = await r.json().catch(() => ({})) as T & { error?: string };
  if (!r.ok) throw new Error(value.error ?? `The server answered ${r.status}.`);
  return value;
}

export class RoomLink {
  private events: EventSource;
  private last: Promise<unknown> = Promise.resolve();
  constructor(private at: Room, onPeer: (id: string | null) => void, onSignal: (m: Signal) => void, onClosed: () => void) {
    this.events = new EventSource(this.url('events'));
    this.events.onmessage = e => {
      const v = JSON.parse(e.data as string) as { t: 'peer'; id: string | null } | { t: 'msg'; m: Signal };
      if (v.t === 'peer') onPeer(v.id); else onSignal(v.m);
    };
    // the browser retries a broken connection by itself; an error answer (the room is gone) ends it
    this.events.onerror = () => { if (this.events.readyState === EventSource.CLOSED) onClosed(); };
  }
  private url(action: string) { return `/api/rooms/${this.at.room}/${action}?key=${this.at.key}`; }
  /** In order: a candidate must not overtake its description. */
  send(m: Signal) {
    this.last = this.last.then(() => fetch(this.url('send'), { method: 'POST', body: JSON.stringify(m) })).catch(() => {});
  }
  /** Stops listening; the place in the room stays. */
  close() { this.events.close(); }
  leave() {
    this.close();
    navigator.sendBeacon(this.url('leave'));
  }
}

// ---- pad packets: u32 sequence, then the state; vibration the other way: two u16 ----
export const PAD_PACKET = 16;
export function packPad(sequence: number, [, buttons, lt, rt, lx, ly, rx, ry]: PadState): ArrayBuffer {
  const v = new DataView(new ArrayBuffer(PAD_PACKET));
  v.setUint32(0, sequence);
  v.setUint16(4, buttons);
  v.setUint8(6, lt); v.setUint8(7, rt);
  v.setInt16(8, lx); v.setInt16(10, ly); v.setInt16(12, rx); v.setInt16(14, ry);
  return v.buffer;
}
export function unpackPad(b: ArrayBuffer): { sequence: number; pad: PadState } | null {
  if (b.byteLength !== PAD_PACKET) return null;
  const v = new DataView(b);
  return { sequence: v.getUint32(0), pad: [1, v.getUint16(4), v.getUint8(6), v.getUint8(7), v.getInt16(8), v.getInt16(10), v.getInt16(12), v.getInt16(14)] };
}
