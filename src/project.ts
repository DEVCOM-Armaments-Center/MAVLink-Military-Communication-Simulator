// The Project and Scenario documents (project.schema.json, version 1). The Project JSON
// is the only contract between the editors and the engine.

export interface Project {
  version: 1;
  name: string;
  description?: string;
  payloadManagers: PayloadManagerDecl[];
  clients: ClientDecl[];
  connector: { kind: 'direct' };
}

/** A Payload Manager described by its runtime declarations: a Runtime-only Payload Manager. */
export interface PayloadManagerDecl {
  id: string;
  name: string;
  systemId: number;
  componentId: number;
  payloads: PayloadDecl[];
}

export interface PayloadDecl {
  payloadId: number;
  label: string;
  category: string; // PAYLOAD_CATEGORY entry name
  functions: FunctionDecl[];
}

export interface FunctionDecl {
  functionId: number;
  label: string;
  type: string; // PAYLOAD_FUNCTION_TYPE entry name
  activationPattern: string; // PAYLOAD_ACTIVATION_PATTERN entry name
  capabilityFlags: string[]; // PAYLOAD_CAPABILITY_FLAGS entry names
}

export interface ClientDecl {
  id: string;
  name: string;
  systemId: number;
  componentId: number;
}

export interface Scenario {
  name: string;
  description?: string;
  /** Link to the specification sequence this Scenario reproduces. */
  rule?: string;
  /** Virtual time at which the run ends, in milliseconds. */
  untilMs: number;
  checkpoints?: Checkpoint[];
}

/**
 * Checked in order: each one must be met at or after the log entry that met the one before.
 * `message` matches a logged message by name, parties and decoded field values;
 * `belief` matches part of a Client's belief after a log entry.
 */
export type Checkpoint = { label: string } & (
  | { message: { name: string; from?: string; to?: string; fields?: Record<string, unknown> } }
  | { belief: { client: string; expect: Record<string, unknown> } }
);
