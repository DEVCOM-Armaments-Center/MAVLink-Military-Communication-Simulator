// The rule behind each simulated behaviour, linked to the published documentation.
const GP = 'https://mavlink-m.dronecode.org/en/services/generic_payload.html';
const PM = 'https://mavlink-m.dronecode.org/en/services/payload_metadata.html';

export interface Rule {
  text: string;
  href: string;
  /** Set where the simulator reads a point the specification does not settle. */
  reading?: string;
}

const RUNTIME_ONLY =
  'The simulator’s reading of a point the specification does not settle: the dialect has no catalogue state for a ' +
  'Payload Manager that never publishes a catalogue. A Runtime-only Payload Manager here answers COMPONENT_METADATA ' +
  'with UNSUPPORTED and sends PAYLOAD_CATALOGUE_STATUS with state UNAVAILABLE, its real definition manifest digest, ' +
  'zero catalogue revision and CRC, and unknown payload and function counts.';

export const RULES = {
  heartbeat: { text: 'HEARTBEAT describes the Payload Manager component, not the functions behind it.', href: `${GP}#payload-manager-payloads-and-functions` },
  announce: { text: 'The Payload Manager sends PAYLOAD_CATALOGUE_STATUS and each function’s PAYLOAD_INFO after startup and whenever they change.', href: `${GP}#discovery`, reading: RUNTIME_ONLY },
  discover: { text: 'A Client requests COMPONENT_METADATA from each component, then PAYLOAD_CATALOGUE_STATUS and PAYLOAD_INFO for all functions.', href: `${GP}#discovery` },
  unsupported: { text: 'A command, message, or command mode that is not supported is answered UNSUPPORTED.', href: `${GP}#command-results`, reading: RUNTIME_ONLY },
  accepted: { text: 'A valid command that was carried out is answered ACCEPTED; one COMMAND_ACK for each command.', href: `${GP}#command-results` },
  catalogueStatus: { text: 'A solicited PAYLOAD_CATALOGUE_STATUS is answered within 1000 ms, addressed to the requester.', href: `${PM}#publishing-the-catalogue`, reading: RUNTIME_ONLY },
  payloadInfo: { text: 'An accepted query is answered with one PAYLOAD_INFO for every matching current function.', href: `${GP}#querying-and-streaming-reports` },
} satisfies Record<string, Rule>;
