# Payload Connector Simulator

A browser simulator that shows the communication between a Client and a
Payload Manager across a drone-payload connector, following the MAVLink-M
generic payload service. The dialect stays the source of truth; terms here
follow its meanings.

## Parties

**Client**:
The component that discovers, monitors, and operates payload functions: a ground station, or the drone's own software.
_Avoid_: GCS (when the drone is the client), controller, master

**Payload Manager**:
The MAVLink component that presents one or more payloads and owns their payload and function identifiers. It sits on the payload side of the connector, as the parent connector specification requires, so demating the payload takes it down too.
_Avoid_: payload controller, payload driver, server

**Connector**:
The physical and logical link between the drone and the payload, over which MAVLink travels.
_Avoid_: port, interface (alone), device interface

**Router**:
A pass-through node (the drone) that forwards MAVLink between the Client's link and the Connector without presenting any payload.
_Avoid_: gateway (a Gateway re-presents a payload; a Router does not)

**Runtime-only Payload Manager**:
A Payload Manager that publishes no catalogue and runs no MAVLink FTP; its functions are described only by what it reports at runtime, and operated only with generic operations.
_Avoid_: basic payload, lite payload, dumb payload

**Catalogue Payload Manager**:
A Payload Manager that publishes a catalogue (and an events file when it has events) for Clients to download.
_Avoid_: full payload, smart payload, metadata payload

## What is presented

**Payload**:
One item of equipment presented by a Payload Manager, identified by its payload identifier and its current instance epoch.
_Avoid_: store, device, module

**Function**:
One capability of a Payload, with its own activation pattern and capability flags; the unit that is discovered, reported on, and operated.
_Avoid_: feature, capability (alone), sub-payload

**Device**:
The simulated hardware behind a Payload Manager, whose responses are scripted by Device Behaviours.
_Avoid_: payload (when meaning the hardware's behaviour)

## Simulation

**Device Behaviour**:
A declarative rule for how the Device responds to an operation or acts on its own over time, such as taking two seconds to arm or developing a fault.
_Avoid_: hook, callback, plugin

**Scenario**:
A scripted sequence of Client actions, Device Behaviours, and Connector faults that replays in the simulator.
_Avoid_: test case, script, demo

**Project**:
One saved simulator setup: the Payload Managers and their catalogues, Device Behaviours, Scenarios, Clients, and Router settings.
_Avoid_: config, workspace, save file

**Example**:
A Project shipped with the simulator as a starting point.
_Avoid_: template, preset (presets are Router settings), demo

**Situation**:
A change that a Scenario makes to its Example's Project for that run only, such as a second Client, a Router in front, or a Client without TIMESYNC. Edge cases come from Situations, not from extra Examples.
_Avoid_: variant, override, mode

**Connector Fault**:
A degradation applied to the Connector: a dropped, delayed, or duplicated message, or the link going down. A restart, a demate or a payload replacement is not a Connector Fault: it happens to the Payload Manager or its payload, and the fault list names it so.
_Avoid_: error, failure (alone)

## Guidance

**Learn**:
The part of the site that plays Lessons with explanations. It is always one tab away from Build.
_Avoid_: tutorial mode, course page

**Build**:
The part of the site where a visitor makes a Project with blocks and watches its run beside them, with the engineer's tools (faults, vehicle settings, requirements, export).
_Avoid_: sandbox, editor (alone), playground

**Lesson**:
A guided run of one Scenario in Learn, or of more than one in order when its topic needs more than one payload, with a written explanation of what each message is and why it is sent. A main Lesson can have short "More cases" Lessons under it.
_Avoid_: tutorial, module, chapter

**Bubble**:
The explanation anchored to the message arrow that is playing: the message name, what it is and why it is sent.
_Avoid_: tooltip, popup, card

**Quiz mode**:
An optional setting in Learn that stops a Lesson before key messages and asks the visitor to predict what comes next.
_Avoid_: test, exam, assessment
