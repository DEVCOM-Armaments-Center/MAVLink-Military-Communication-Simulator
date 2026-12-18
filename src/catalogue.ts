// The catalogue of a Catalogue Payload Manager: when one is needed, the document it publishes,
// its exact bytes and CRC, and the checks the dialect's catalogue schema and rules impose.
// PM #publishing-the-catalogue, #binding-entries-to-functions, #runtime-changes.
import Ajv from 'ajv';
import schema from '../release/payloads.schema.json' with { type: 'json' };
import type { FunctionDecl, PayloadDecl, PayloadManagerDecl, Project } from './project.ts';
import { EVENTS_PATH, EVENTS_TYPE, eventIds } from './events.ts';
import { profileRefs } from './profiles.ts';
import { MANIFEST_SHA256 } from './release.ts';
import { MANIFEST_FILE, RELEASE_VERSION } from './release.ts';
import { DIGEST, PM, type Rule } from './rules.ts';


export const CATALOGUE_TYPE = 53000; // COMP_METADATA_TYPE_PAYLOAD_CATALOGUE
export const GENERAL_PATH = '/component_metadata/general.json';
// Uncompressed .json is as valid as .json.xz (PM #retrieving-the-catalogue-and-profiles) and needs no XZ encoder.
export const CATALOGUE_PATH = '/component_metadata/payloads.json';
// shortcut: the rehearsal release's manifest has no published URI yet; this is where a GitHub release would serve it.
const MANIFEST_URI = `https://github.com/Dronecode/mavlink-military/releases/download/v${RELEASE_VERSION}/${MANIFEST_FILE}`;

export const CATALOGUE_RULES = {
  needed: {
    text: 'If a function advertises the inhibition or measurement capability, its catalogue entry lists its inventory and the matching service binding.',
    href: `${PM}#binding-entries-to-functions`,
  },
  schema: { text: 'A catalogue validates against the supported schema. It also obeys the rules that the schema gives but cannot check.', href: `${PM}#validating-documents` },
  binding: { text: 'Every current function has exactly one matching catalogue entry.', href: `${PM}#binding-entries-to-functions` },
  metadata: { text: 'The Payload Manager answers a request for COMPONENT_METADATA with the URI and CRC of its general metadata file. This file lists the catalogue at a stable URI without fileCrc.', href: `${PM}#publishing-the-catalogue` },
  status: { text: 'PAYLOAD_CATALOGUE_STATUS reports AVAILABLE with the revision, CRC and counts of the catalogue after startup, after each change, and when requested.', href: `${PM}#publishing-the-catalogue`, reading: DIGEST },
  change: { text: 'At each change, the Payload Manager puts a complete replacement file at the stable URI. Then it sends an AVAILABLE status with the new revision, CRC and counts.', href: `${PM}#runtime-changes`, reading: DIGEST },
  lease: {
    text: 'A Client polls PAYLOAD_CATALOGUE_STATUS at least one time in each verification period. Only a solicited AVAILABLE reply starts or renews the inventory lease. This reply must agree with a waiting request and with the validated file. The lease expires three periods after the Client sent that request.',
    href: `${PM}#catalogue-status-and-the-inventory-lease`,
    reading: 'Simulator interpretation: the simulated Client is equivalent to a ground station that keeps its session values in persistent storage. For this reason, it never uses a session again after a restart, and its replies can confirm the lease. Its verification period and response timeout are 10 s.',
  },
  constraint: { text: 'Each member of a catalogue constraint names a capability-profile binding in this catalogue, and an action or property that its profile declares.', href: `${PM}#capability-profiles` },
  profile: { text: 'A capability profile validates against the supported schema. The profiles bound to one function do not use the same identifiers.', href: `${PM}#capability-profiles` },
  removal: { text: 'If possible, the Payload Manager first reports PAYLOAD_STATE with availability NOT_PRESENT. Then it removes the entries from the next catalogue.', href: `${PM}#runtime-changes` },
} satisfies Record<string, Rule>;

const flagged = (f: FunctionDecl, flag: 'INHIBIT' | 'MEASUREMENT') => f.capabilityFlags.includes(`PAYLOAD_CAPABILITY_FLAGS_${flag}`);

/** Why a manager needs a catalogue, one reason per feature; empty when it can stay Runtime-only. */
export function catalogueReasons(m: PayloadManagerDecl): string[] {
  return m.payloads.flatMap((p) => p.functions.flatMap((f) => [
    ...(['INHIBIT', 'MEASUREMENT'] as const).filter((flag) => flagged(f, flag))
      .map((flag) => `${p.label}: ${f.label} advertises ${flag}, so a catalogue must list its ${flag === 'INHIBIT' ? 'inhibition' : 'measurement'} records.`),
    ...(f.profiles?.length ? [`${p.label}: ${f.label} has profile actions or properties, so a catalogue must reference its capability profiles.`] : []),
  ]));
}

/** The Project with a catalogue added to each manager whose features need one; managers that have one, or need none, are unchanged. */
export function withCatalogues(project: Project): Project {
  return {
    ...project,
    payloadManagers: project.payloadManagers.map((m) => (m.catalogue || !catalogueReasons(m).length ? m : { ...m, catalogue: catalogueDocument(m, m.payloads, 1) })),
  };
}

/** A catalogue entry made from a payload's runtime declarations, with placeholder inventories for the features that need them. */
function payloadEntry(p: PayloadDecl): any {
  return {
    payloadId: p.payloadId, instanceEpoch: '1', label: p.label, description: p.label,
    functions: p.functions.map((f) => ({
      functionId: f.functionId, descriptorRevision: 1, label: f.label, description: f.label,
      ...((flagged(f, 'INHIBIT') || flagged(f, 'MEASUREMENT')) && {
        serviceBindings: [...(flagged(f, 'INHIBIT') ? [{ service: 'payload-inhibit' }] : []), ...(flagged(f, 'MEASUREMENT') ? [{ service: 'payload-measurement' }] : [])],
      }),
      // One placeholder record per inventory, for the visitor to edit in the catalogue's form.
      ...(flagged(f, 'INHIBIT') && { inhibitions: [{ inhibitId: 1, label: 'Inhibition 1', description: 'Placeholder added with the catalogue: describe the condition.', prevents: ['activate'] }] }),
      ...(flagged(f, 'MEASUREMENT') && { measurements: [{ measurementId: 1, measurementKind: 1, label: 'Temperature', description: 'Placeholder added with the catalogue: describe the part measured.' }] }),
    })),
  };
}

/** A function's catalogue entry, from the catalogue section or made from its declarations; undefined for a Runtime-only manager. */
export function functionEntry(m: PayloadManagerDecl, p: PayloadDecl, functionId: number): any {
  if (!m.catalogue) return undefined;
  const entry = m.catalogue.payloads?.find((e: any) => e.payloadId === p.payloadId) ?? payloadEntry(p);
  return entry.functions.find((f: any) => f.functionId === functionId);
}

/**
 * The document a manager publishes for its current payloads: its catalogue section's entries, or
 * ones made from the declarations for payloads it lacks, with the run's runtime values.
 */
export function catalogueDocument(m: PayloadManagerDecl, current: PayloadDecl[], revision: number, managerEpoch = 1n, instanceEpoch = (_payloadId: number) => 1n,
  descriptorRevision = (_payloadId: number, _functionId: number) => 1): any {
  const section = m.catalogue?.payloads ?? [];
  const bound = new Set(current.flatMap((p) => p.functions.flatMap((f) => profileRefs(p.payloadId, f).map((r) => r.instanceKey))));
  // A constraint naming a binding that is gone is removed with it (PM #runtime-changes).
  const constraints = (m.catalogue?.constraints ?? []).filter((c: any) => c.members.every((x: any) => bound.has(x.instanceKey)));
  const events = eventIds(m.componentId, current);
  return {
    schemaVersion: 1,
    definitionManifest: { uri: MANIFEST_URI, sha256: MANIFEST_SHA256 },
    managerEpoch: String(managerEpoch),
    catalogueRevision: revision,
    payloads: current.map((p) => {
      const entry = section.find((e: any) => e.payloadId === p.payloadId) ?? payloadEntry(p);
      const ids = new Set(p.functions.map((f) => f.functionId));
      return {
        ...entry, instanceEpoch: String(instanceEpoch(p.payloadId)),
        functions: entry.functions.filter((f: any) => ids.has(f.functionId)).map((f: any) => {
          const refs = profileRefs(p.payloadId, p.functions.find((d) => d.functionId === f.functionId)!, events);
          // A function whose profiles bind an event lists the events service (PM #event-bindings).
          const needsEvents = refs.some((r) => r.eventScope) && !f.serviceBindings?.some((b: any) => b.service === 'events');
          return {
            ...f, descriptorRevision: descriptorRevision(p.payloadId, f.functionId), ...(refs.length && { capabilityProfiles: refs }),
            ...(needsEvents && { serviceBindings: [...(f.serviceBindings ?? []), { service: 'events' }] }),
          };
        }),
      };
    }),
    ...(constraints.length && { constraints }),
  };
}

/** The exact bytes a document is published as. */
export const fileBytes = (doc: unknown) => new TextEncoder().encode(JSON.stringify(doc));

/**
 * The general metadata file: lists the catalogue at its stable URI, and with `events` the events metadata, each
 * without fileCrc since both can change while the manager runs (PM #publishing-the-catalogue, #event-bindings).
 */
export const generalMetadata = (events = false) => fileBytes({
  version: 1,
  metadataTypes: [{ type: CATALOGUE_TYPE, uri: `mftp://${CATALOGUE_PATH}` }, ...(events ? [{ type: EVENTS_TYPE, uri: `mftp://${EVENTS_PATH}` }] : [])],
});

/** MAVLink's CRC-32 (XML catalogue_file_crc): reflected 0xEDB88320, initial value 0, no final XOR. */
export function crc32(bytes: Uint8Array): number {
  let crc = 0;
  for (const b of bytes) {
    crc ^= b;
    for (let k = 0; k < 8; k++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return crc >>> 0;
}

let ajv: Ajv | undefined;
let validate: ReturnType<Ajv['compile']> | undefined;

/** Why a manager's catalogue section cannot be published: the dialect's schema, then the rules it cannot enforce. */
export function catalogueRefusals(m: PayloadManagerDecl): { text: string; rule: Rule }[] {
  const doc = m.catalogue;
  if (!doc) return [];
  ajv ??= new Ajv({ allErrors: true, strict: false });
  validate ??= ajv.compile(schema);
  if (!validate(doc)) return validate.errors!.map((e) => ({ text: `${m.name}: catalogue${e.instancePath} ${e.message}.`, rule: CATALOGUE_RULES.schema }));
  const out: { text: string; rule: Rule }[] = [];
  const profile = ajv.getSchema(`${schema.$id}#/definitions/capabilityProfileDocument`)!;
  for (const p of m.payloads) for (const f of p.functions) {
    const seen = new Set<string>();
    for (const d of f.profiles ?? []) {
      const where = `${m.name}, ${p.label}: ${f.label}'s profile ${d.profileId ?? '?'}`;
      if (!profile(d)) for (const e of profile.errors!) out.push({ text: `${where}${e.instancePath} ${e.message}.`, rule: CATALOGUE_RULES.profile });
      // Repeated within a profile, or colliding across the profiles bound to the function (the composition rule).
      for (const id of [...(d.properties ?? []).map((x: any) => `property ${x.propertyId}`), ...(d.actions ?? []).map((x: any) => `action ${x.actionId}`)]) {
        if (seen.has(id)) out.push({ text: `${where} repeats ${id}.`, rule: CATALOGUE_RULES.profile });
        seen.add(id);
      }
    }
  }
  const declared = new Map(m.payloads.flatMap((p) => p.functions.flatMap((f) => (f.profiles ?? []).map((d) => [`${p.payloadId}.${f.functionId}.${d.profileId}`, d] as const))));
  for (const c of doc.constraints ?? []) for (const x of c.members) {
    const d: any = declared.get(x.instanceKey);
    const keys = d && (x.actionKey ? (d.actions ?? []).map((a: any) => a.actionKey) : (d.properties ?? []).map((q: any) => q.propertyKey));
    if (!keys?.includes(x.actionKey ?? x.propertyKey)) out.push({ text: `${m.name}: constraint ${c.constraintKey} names ${x.actionKey ?? x.propertyKey} on ${x.instanceKey}, which no bound profile declares.`, rule: CATALOGUE_RULES.constraint });
  }
  const entries = (list: any[], key: string, id: number) => list.filter((e) => e[key] === id).length;
  for (const p of m.payloads) {
    const n = entries(doc.payloads, 'payloadId', p.payloadId);
    if (n !== 1) { out.push({ text: `${m.name}: payload ${p.payloadId} has ${n} catalogue entries, not one.`, rule: CATALOGUE_RULES.binding }); continue; }
    const entry = doc.payloads.find((e: any) => e.payloadId === p.payloadId);
    for (const f of p.functions) {
      const fn = entry.functions.filter((e: any) => e.functionId === f.functionId);
      if (fn.length !== 1) { out.push({ text: `${m.name}, ${p.label}: function ${f.functionId} has ${fn.length} catalogue entries, not one.`, rule: CATALOGUE_RULES.binding }); continue; }
      for (const [flag, list, service] of [['INHIBIT', 'inhibitions', 'payload-inhibit'], ['MEASUREMENT', 'measurements', 'payload-measurement']] as const) {
        if (flagged(f, flag) && !(fn[0][list] && fn[0].serviceBindings?.some((b: any) => b.service === service))) {
          out.push({ text: `${m.name}, ${p.label}: ${f.label} advertises ${flag} but its catalogue entry lists no ${list} or no ${service} binding.`, rule: CATALOGUE_RULES.needed });
        }
      }
    }
  }
  for (const e of doc.payloads) {
    const p = m.payloads.find((d) => d.payloadId === e.payloadId);
    if (!p) out.push({ text: `${m.name}: the catalogue lists payload ${e.payloadId}, which the manager does not present.`, rule: CATALOGUE_RULES.binding });
    else for (const f of e.functions) {
      if (!p.functions.some((d) => d.functionId === f.functionId)) out.push({ text: `${m.name}, ${p.label}: the catalogue lists function ${f.functionId}, which the payload does not present.`, rule: CATALOGUE_RULES.binding });
    }
  }
  return out;
}
