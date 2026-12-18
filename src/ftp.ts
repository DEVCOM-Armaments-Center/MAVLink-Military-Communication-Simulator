// MAVLink FTP over the Connector: a read-only server for a Payload Manager's files, a Client's
// download of one file, and the grouping of a run's FTP frames into transfers for the log.
// https://mavlink.io/en/services/ftp.html; transfer profile: PM #retrieving-the-catalogue-and-profiles.
import { componentKey } from './codec.ts';
import { BITS_PER_BYTE, type Io, type LogEntry } from './engine.ts';
import { ROUTER } from './router.ts';
import { PM, type Rule } from './rules.ts';

export const FTP_RULES = {
  transfer: {
    text: 'The Client reads metadata files over MAVLink FTP from the component that advertised them. It makes not more than three attempts in sequence, each of not more than 120 s. It stops an attempt after 10 s with no reply, and uses a limited backoff. Then it waits for at least one verification period before the next series.',
    href: `${PM}#retrieving-the-catalogue-and-profiles`,
    reading: 'Values that the simulator selected: the Client sends a request with no reply again, without changes, after 1 s. The server answers a repeated sequence number with its last reply. The backoff is 1 s, then 2 s.',
  },
} satisfies Record<string, Rule>;

const OP = { TerminateSession: 1, OpenFileRO: 4, ReadFile: 5, ACK: 128, NAK: 129 } as const;
const NAK_EOF = 6;
const NAK_FILE_NOT_FOUND = 10;
export const DATA_MAX = 239; // payload[251] less the 12-byte header
const ATTEMPT_MS = 120000; // MAVLink FTP: total per attempt
const IDLE_MS = 10000; // MAVLink FTP: idle timeout
const RESEND_MS = 1000; // the simulator's: a request with no reply is sent again after this, plus a round trip of full frames
const FRAME_BYTES = 263; // a FILE_TRANSFER_PROTOCOL frame at its longest, unsigned
const ATTEMPTS = 3;
const BACKOFF_MS = 1000; // doubled after each failed attempt

interface Packet { seq: number; session: number; opcode: number; size: number; reqOpcode: number; offset: number; data: number[] }
interface Peer { system: number; component: number }

function pack(p: Packet): number[] {
  const out = new Array(251).fill(0);
  out[0] = p.seq & 0xff; out[1] = p.seq >> 8; out[2] = p.session; out[3] = p.opcode; out[4] = p.size; out[5] = p.reqOpcode;
  for (let i = 0; i < 4; i++) out[8 + i] = (p.offset >>> (8 * i)) & 0xff;
  out.splice(12, p.data.length, ...p.data);
  return out;
}

/** The FTP packet in a FILE_TRANSFER_PROTOCOL payload, which may be cut at its trailing zeros. */
function unpack(b: number[]): Packet {
  b = [...b];
  while (b.length < 251) b.push(0);
  const size = b[4];
  return { seq: b[0] | (b[1] << 8), session: b[2], opcode: b[3], size, reqOpcode: b[5], offset: (b[8] | (b[9] << 8) | (b[10] << 16) | (b[11] << 24)) >>> 0, data: b.slice(12, 12 + size) };
}

// The library gives a parsed payload as a string; the log shows it as hex (codec.ts).
const bytes = (m: any) => Array.from(m.payload as string, (c) => c.charCodeAt(0));
const hex = (h: string) => (h.match(/../g) ?? []).map((x) => parseInt(x, 16));

const send = (io: Io, to: Peer, p: Packet, rule: Rule) =>
  io.send('FILE_TRANSFER_PROTOCOL', { target_network: 0, target_system: to.system, target_component: to.component, payload: pack(p) }, rule);
const forMe = (m: any, me: Peer) => m._name === 'FILE_TRANSFER_PROTOCOL' && m.target_system === me.system && m.target_component === me.component;

/** A read-only MAVLink FTP server of `files()` (path to bytes, read when a file is opened). Returns true for a frame it handled. */
export function ftpServer(me: Peer, files: () => Record<string, Uint8Array>) {
  const sessions = new Map<number, Uint8Array>();
  let next = 0;
  /** Each peer's last request sequence number and the reply to it, to answer a resent request again unchanged. */
  const last = new Map<string, { seq: number; reply: Packet }>();
  return (m: any, io: Io): boolean => {
    if (!forMe(m, me)) return false;
    const r = unpack(bytes(m));
    const from = { system: m._header.srcSystem, component: m._header.srcComponent };
    const peer = componentKey(from.system, from.component);
    const before = last.get(peer);
    if (before?.seq === r.seq) return send(io, from, before.reply, FTP_RULES.transfer), true; // a resend: its reply was lost
    const reply = (fields: Partial<Packet>) => {
      const p = { seq: r.seq + 1, session: r.session, size: 0, offset: r.offset, data: [], reqOpcode: r.opcode, opcode: OP.ACK, ...fields };
      last.set(peer, { seq: r.seq, reply: p });
      send(io, from, p, FTP_RULES.transfer);
    };
    const nak = (code: number) => reply({ opcode: OP.NAK, size: 1, data: [code] });
    if (r.opcode === OP.OpenFileRO) {
      const file = files()[String.fromCharCode(...r.data)];
      if (!file) return nak(NAK_FILE_NOT_FOUND), true;
      const session = next++ & 0xff;
      sessions.set(session, file); // the snapshot opened is the one read, as a published file is replaced in one step
      reply({ session, size: 4, offset: 0, data: [0, 8, 16, 24].map((s) => (file.length >>> s) & 0xff) });
    } else if (r.opcode === OP.ReadFile) {
      const file = sessions.get(r.session);
      if (!file || r.offset >= file.length) return nak(NAK_EOF), true;
      const data = Array.from(file.subarray(r.offset, r.offset + Math.min(r.size || DATA_MAX, DATA_MAX)));
      reply({ size: data.length, data });
    } else if (r.opcode === OP.TerminateSession) {
      sessions.delete(r.session);
      reply({});
    } else nak(7); // UnknownCommand
    return true;
  };
}

/**
 * A Client's download of one file: open, read it in order, terminate. An attempt that runs past
 * 120 s is abandoned; after three attempts `done` gets undefined. Feed every received frame to
 * `receive`; it returns true for a frame of this download.
 */
export function ftpDownload(io: Io, me: Peer, server: Peer, path: string, done: (bytes: Uint8Array | undefined) => void) {
  let seq = 0;
  let attempt = 0;
  let session = -1;
  let size = 0;
  let got: number[] = [];
  let finished = false;
  /** Whether an attempt is running; false during a backoff, so that its timers and late replies do nothing. */
  let active = false;
  /** When the last reply arrived, for the idle timeout. */
  let heardMs = 0;
  const request = (p: Partial<Packet>) => {
    const packet = { seq: ++seq, session: session < 0 ? 0 : session, size: 0, offset: 0, data: [], reqOpcode: 0, opcode: 0, ...p };
    send(io, server, packet, FTP_RULES.transfer);
    const mine = attempt;
    // No reply: send it again unchanged, until the idle timeout ends the attempt.
    const resend = () => io.after(RESEND_MS + (2 * FRAME_BYTES * BITS_PER_BYTE * 1000) / io.bitsPerSecond, () => {
      if (!active || mine !== attempt || seq !== packet.seq) return;
      if (io.now - heardMs >= IDLE_MS) return fail();
      send(io, server, packet, FTP_RULES.transfer);
      resend();
    });
    resend();
  };
  const start = () => {
    const mine = ++attempt;
    active = true;
    session = -1; got = [];
    heardMs = io.now;
    const name = Array.from(new TextEncoder().encode(path));
    request({ opcode: OP.OpenFileRO, size: name.length, data: name });
    io.after(ATTEMPT_MS, () => {
      if (!active || mine !== attempt) return;
      if (session >= 0) request({ opcode: OP.TerminateSession });
      fail();
    });
  };
  const fail = () => {
    active = false;
    if (attempt < ATTEMPTS) io.after(BACKOFF_MS * 2 ** (attempt - 1), start);
    else { finished = true; done(undefined); }
  };
  start();
  return (m: any): boolean => {
    if (finished || !forMe(m, me) || m._header.srcSystem !== server.system || m._header.srcComponent !== server.component) return false;
    const r = unpack(bytes(m));
    if (!active || r.seq !== seq + 1) return true; // a reply to an abandoned attempt, or a repeat
    heardMs = io.now;
    if (r.opcode === OP.NAK) return fail(), true;
    if (r.reqOpcode === OP.OpenFileRO) {
      session = r.session;
      size = r.data[0] | (r.data[1] << 8) | (r.data[2] << 16) | (r.data[3] << 24);
    } else if (r.reqOpcode === OP.ReadFile) got.push(...r.data);
    else if (r.reqOpcode === OP.TerminateSession) {
      finished = true;
      active = false;
      done(Uint8Array.from(got));
      return true;
    }
    if (got.length < size) request({ opcode: OP.ReadFile, offset: got.length, size: DATA_MAX });
    else request({ opcode: OP.TerminateSession });
    return true;
  };
}

/** One MAVLink FTP session in the log, for one collapsible group. */
export interface Transfer {
  client: string;
  server: string;
  path: string;
  /** The file's size from the open reply, and the data bytes read. */
  bytes: number;
  read: number;
  frames: number;
  startMs: number;
  endMs: number;
  /** Link speed when the transfer started. */
  bitsPerSecond: number;
}

/** Groups the log's FTP frames into transfers: an OpenFileRO starts one between two parties, and their FTP frames join it. Tags each entry. */
export function transfers(log: LogEntry[], speedAt: (ms: number) => number): Transfer[] {
  const out: Transfer[] = [];
  const open = new Map<string, number>(); // party pair to transfer index
  for (const e of log) {
    if (e.name !== 'FILE_TRANSFER_PROTOCOL') continue;
    const p = unpack(hex(e.fields.payload as string));
    // The session's two components, by MAVLink identity: through a Router a frame is logged on both of its hops.
    const pair = [componentKey(e.frame[5], e.frame[6]), componentKey(e.fields.target_system, e.fields.target_component)].sort().join('|');
    const onward = e.from === ROUTER;
    if (p.opcode === OP.OpenFileRO && !onward) {
      open.set(pair, out.length);
      out.push({ client: e.from, server: e.to[0], path: String.fromCharCode(...p.data), bytes: 0, read: 0, frames: 0, startMs: e.sentMs, endMs: e.receivedMs, bitsPerSecond: speedAt(e.sentMs) });
    }
    const i = open.get(pair);
    if (i === undefined) continue;
    const t = out[i];
    e.transfer = i;
    t.endMs = e.receivedMs;
    if (onward) {
      if (p.opcode === OP.OpenFileRO && e.to.length) t.server = e.to[0]; // the Router's hop names the server
      continue; // a frame is counted on its first hop
    }
    t.frames++;
    if (p.opcode === OP.ACK && p.reqOpcode === OP.OpenFileRO) t.bytes = p.data[0] | (p.data[1] << 8) | (p.data[2] << 16) | (p.data[3] << 24);
    if (p.opcode === OP.ACK && p.reqOpcode === OP.ReadFile) t.read += p.size;
  }
  return out;
}

/** A short description of one FTP frame, for its arrow label. */
export function describe(payloadHex: string): string {
  const p = unpack(hex(payloadHex));
  const name = Object.entries(OP).find(([, v]) => v === p.opcode)?.[0] ?? `opcode ${p.opcode}`;
  if (p.opcode === OP.OpenFileRO) return `${name}(${String.fromCharCode(...p.data)})`;
  if (p.opcode === OP.ReadFile) return `${name}(offset ${p.offset})`;
  const req = Object.entries(OP).find(([, v]) => v === p.reqOpcode)?.[0] ?? '';
  return p.opcode === OP.ACK && p.reqOpcode === OP.ReadFile ? `ACK(${p.size} bytes at ${p.offset})` : `${name}(${req})`;
}

/** One FTP frame's header and data, named as the MAVLink FTP specification names them, for the detail area. */
export function decode(payloadHex: string): [string, string][] {
  const p = unpack(hex(payloadHex));
  const op = (n: number) => {
    const known = Object.entries(OP).find(([, v]) => v === n);
    return known ? `${n} (${known[0]})` : String(n);
  };
  const text = p.data.every((b) => b >= 32 && b < 127);
  return [
    ['seq_number', String(p.seq)], ['session', String(p.session)], ['opcode', op(p.opcode)], ['size', String(p.size)],
    ['req_opcode', p.reqOpcode ? op(p.reqOpcode) : '0'], ['offset', String(p.offset)],
    ['data', !p.data.length ? '(none)' : text ? JSON.stringify(String.fromCharCode(...p.data)) : `${p.data.length} bytes`],
  ];
}
