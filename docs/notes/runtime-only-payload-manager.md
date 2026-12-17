# Operating a payload without a catalogue

A **Runtime-only Payload Manager** presents its payload functions through the
MAVLink-M generic payload protocol without publishing a payload catalogue, so
it needs no MAVLink FTP server and no metadata files. Clients can still
discover, monitor, arm, disarm, activate, and deactivate its functions.

References are to the generic payload guide
(<https://mavlink-m.dronecode.org/en/services/generic_payload.html>, "GP") and
the payload catalogue guide
(<https://mavlink-m.dronecode.org/en/services/payload_metadata.html>, "PM").

## How it works

1. **The manager names its dialect release.** It sends `PAYLOAD_CATALOGUE_STATUS`
   after startup, on every change, and on request, with state `UNAVAILABLE`, its
   real `definition_manifest_sha256`, and zero catalogue revision and CRC. The
   digest is how a Client learns which release's meanings the payload uses
   (field meanings, enum values, flag bits). A Client that supports that
   release "interprets the payload messages, with or without the catalogue"
   (PM, Versions).
2. **Functions describe themselves at runtime.** `PAYLOAD_INFO` carries each
   function's identity, type, activation pattern, and capability flags. The
   flags list the generic operations the function accepts (GP, Discovery).
3. **Generic operations need no metadata.** A Client sends
   `PAYLOAD_OPERATION_REQUEST` with the generic operation (`ARM`, `DISARM`,
   `ACTIVATE`, `DEACTIVATE`, `RESET`, `RUN_SELF_TEST`) and the profile fields
   zero. The manager answers with `PAYLOAD_OPERATION_STATUS` after the same
   processing order as any request (GP, Operations; Processing Order).
4. **State is reported as usual.** `PAYLOAD_STATE`, and `PAYLOAD_RESOURCE` for
   a function with finite uses, are queried, streamed, and renewed exactly as
   for any Payload Manager (GP, Querying and Streaming Reports; Report Renewal
   and Display).
5. **Component Metadata is not offered.** A request for `COMPONENT_METADATA` is
   answered `UNSUPPORTED`.

## What the manager must still implement

- `HEARTBEAT`, so routers deliver messages addressed to it.
- `PAYLOAD_CATALOGUE_STATUS` with the manifest digest. Without it, a Client
  interprets no payload values and sends only stops (PM, Versions).
- `PAYLOAD_INFO`, advertising `DISARM` for any function that can report
  `ARMED`, and `DEACTIVATE` for any function that can report `ACTIVE`.
- A time basis Clients can use for requests: answer `TIMESYNC` from the clock
  used for `INSTANCE_MONOTONIC` timestamps, or provide trusted UTC. Without
  either, every request other than a stop is rejected `EXPIRED`.
- The full runtime behaviour: the processing order, request records and
  repeat handling, the stop exceptions, and renewal of non-safe states.

## What is given up

- **Inhibitions and measurements.** The `INHIBIT` and `MEASUREMENT` capability
  flags require the catalogue's inventories, so the function cannot set them.
- **Profile operations and events.** Payload-specific actions, properties, and
  bound events are declared only in a catalogue.
- **Cancelling generic operations.** Cancellability is declared in the
  catalogue's `genericOperations` entry (GP, Cancellation), so a cancel is
  answered `UNSUPPORTED`. An arm or activate cannot be cancelled, only stopped
  with `DISARM` or `DEACTIVATE`, which always remain available.
- **Longer labels and descriptions.** Clients show only the short labels in
  `PAYLOAD_INFO`.

## Status in the dialect

The dialect does not say whether a Payload Manager must publish a catalogue,
and `PAYLOAD_CATALOGUE_STATUS` has no state meaning "this manager never has a
catalogue"; `UNAVAILABLE` is the closest. Nothing in the dialect forbids a
Runtime-only Payload Manager, and its behaviour above follows the dialect's
existing rules for a catalogue that is unavailable. A connector specification
that adopts this mode should state it explicitly, for example:

> A Payload Manager may omit the payload catalogue. Such a Payload Manager
> sends `PAYLOAD_CATALOGUE_STATUS` with state `UNAVAILABLE` and its definition
> manifest digest, answers `COMPONENT_METADATA` requests with `UNSUPPORTED`,
> supports generic operations only, and does not advertise the `INHIBIT` or
> `MEASUREMENT` capability flags.
