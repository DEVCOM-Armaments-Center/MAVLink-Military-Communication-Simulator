import { commit, pins, version } from '../release/mavlink-m-0.0.0-manifest.json';
import { MAVLink20Processor, mavlink20, mavlinkReady } from './mavlink';

const $ = (id: string) => document.getElementById(id)!;

// shortcut: the vendored package is a local rehearsal build; drop "rehearsal" when a published release is vendored.
$('release').textContent =
  `MAVLink-M ${version}: a rehearsal build of dialect commit ${commit.slice(0, 7)}, not an official release. ` +
  `Upstream definitions pinned at mavlink ${pins.mavlink.slice(0, 7)}, generator pymavlink ${pins.pymavlink.slice(0, 7)}.`;

const hex = (bytes: number[]) => bytes.map((b) => b.toString(16).padStart(2, '0')).join(' ');

try {
  await mavlinkReady();
  // A ground station's HEARTBEAT: system 42, component 191, sequence 7.
  const tx = new MAVLink20Processor(null, 42, 191);
  tx.seq = 7;
  const frame: number[] = new mavlink20.messages.heartbeat(
    mavlink20.MAV_TYPE_GCS, mavlink20.MAV_AUTOPILOT_INVALID, 0, 0, mavlink20.MAV_STATE_ACTIVE,
  ).pack(tx);
  const [m] = new MAVLink20Processor(null, 1, 1).parseBuffer(Uint8Array.from(frame));
  if (m._id !== mavlink20.MAVLINK_MSG_ID_HEARTBEAT) throw new Error(m._reason);

  const rows = [
    ['source', `system ${m._header.srcSystem}, component ${m._header.srcComponent}, sequence ${m._header.seq}`],
    ...m.fieldnames.map((f: string) => [f, String(m[f])]),
  ];
  const table = document.createElement('table');
  for (const [k, v] of rows) table.insertRow().append(...[k, v].map((text) => Object.assign(document.createElement('td'), { textContent: text })));
  const para = (...nodes: (string | Node)[]) => { const p = document.createElement('p'); p.append(...nodes); return p; };
  $('heartbeat').replaceChildren(
    para('Encoded to MAVLink 2 frame bytes: ', Object.assign(document.createElement('code'), { textContent: hex(frame) })),
    para(`Decoded back as ${m._name}:`), table,
  );
} catch (e) {
  $('heartbeat').textContent = `The MAVLink library failed: ${e}`;
}
