// v2.0.js assigns these three names without declaring them. An ES module is strict,
// so the assignment throws unless the globals exist first. Import this before v2.0.js.
const g = globalThis as any;
g.mavlink20 = g.MAVLinkSigning = g.MAVLink20Processor = undefined;
