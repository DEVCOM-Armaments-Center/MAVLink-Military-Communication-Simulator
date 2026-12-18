# Payload Connector Simulator

A browser simulator of the MAVLink-M generic payload protocol across a drone-to-payload connector. It shows each MAVLink message that goes between a Client and a Payload Manager, frame by frame, with the rule that causes it.

Use it to see how the protocol works and what each side must implement. It is not a library to build on.

## Use the simulator

The site opens on **Learn**, which plays Lesson 1. Each message stops for a short time, and a Bubble on its arrow tells what the message is and why it is sent. **Build** is the simulator with the blocks:

1. Open **Build** and select an Example.
2. Push **Play**, or push **Next** for one message at a time. As in Learn, a Bubble on each arrow tells what the message is, from its rule.
3. Select a message to see its fields, its bytes and its rule.
4. Change the Project with the blocks, in four steps: Payload Manager, Payloads, Clients, Run.
5. Use the top bar to add Connector Faults during a run, set the Router, link speed and landed state, and share or export the Project. The **Requirements** tab beside the diagram lists what each side must implement.

The **About** page gives the compatibility statement, the firmware presets and what is out of scope. [GLOSSARY.md](GLOSSARY.md) defines the terms.

## Run it locally

Node 24 or later is necessary.

```sh
npm ci
npm run dev
```

## Checks

CI runs these checks before it builds the site:

| Command | Checks |
| --- | --- |
| `npm run check:library` | The generated MAVLink library agrees with the vendored release. |
| `npm run check:scenarios` | Each Example runs, and each built-in Scenario meets its checkpoints. |
| `npm run check:obligations` | Each implementation item of the specification has a requirement in the simulator. |
| `npm run check:blocks` | Each Example and Scenario goes through the blocks with no change. |
| `npm run check:lessons` | Each Lesson matches `lesson.schema.json`, and its text points only at messages that its run sends and at fields that those messages have. |
| `npm run build` | The TypeScript compiles and the site builds. |

## Layout

| Path | Contents |
| --- | --- |
| `index.html`, `about.html` | The pages. |
| `src/` | The engine (parties, request processing, streams, faults) and the page (diagram, detail, blocks). |
| `examples/` | Example Projects, one JSON file each. |
| `scenarios/` | Built-in Scenarios with their checkpoints. A Scenario can have a Situation, which changes its Example for that run only. |
| `lessons/` | Lessons, one JSON file each, valid against `lesson.schema.json`. |
| `presets.json` | Router and firmware presets. |
| `project.schema.json` | The schema of a Project. |
| `mavlink/` | The generated MAVLink library. See [mavlink/README.md](mavlink/README.md). |
| `release/` | The vendored MAVLink-M release files and their checksums. |
| `scripts/` | The CI checks. |
| `docs/notes/` | Notes that the site publishes. |

To add an Example or change a preset, edit its JSON file. The page reads these files when it builds.
