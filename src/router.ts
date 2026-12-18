// The Router: the drone as a pass-through node. It forwards frames unchanged between links, one
// party on each, and presents no payload. Built with the dialect it routes every message by its
// target; otherwise it knows only the upstream definitions.
import wire from '../release/mavlink-m-0.0.0-wire.json' with { type: 'json' };
import { parse } from './codec.ts';
import type { RouterDecl } from './project.ts';
import { type Rule, RULES } from './rules.ts';

/** The party id of the Router in the log and in checkpoints. */
export const ROUTER = 'router';

/** What a Router that is not built with the dialect can decode: the upstream messages of the release's wire table. */
const UPSTREAM = new Set(wire.messages.filter((m) => m.upstream).map((m) => m.id));

export function router(decl: RouterDecl) {
  /** The link each component was last heard on, by `system/component`: learned from the packet source of every frame. */
  const routes = new Map<string, string>();
  return {
    /** Where a frame that arrived on `link` goes: the links it is forwarded on, or why it is forwarded on none. */
    forward(frame: number[], link: string, links: string[]): { to: string[]; rule: Rule; lost?: string } {
      routes.set(`${frame[5]}/${frame[6]}`, link); // MAVLink 2 header: system and component ID
      const others = links.filter((l) => l !== link);
      const id = frame[7] | (frame[8] << 8) | (frame[9] << 16);
      if (decl.behaviour === 'broadcast-undecodable' && !UPSTREAM.has(id)) return { to: others, rule: RULES.routerBroadcast };
      if (decl.behaviour === 'drop-undecodable' && !UPSTREAM.has(id)) return { to: [], rule: RULES.routerDrop, lost: 'the Router cannot decode it' };
      const { target_system: system = 0, target_component: component = 0 } = parse(frame);
      if (!system) return { to: others, rule: RULES.routing };
      const to = others.filter((l) => [...routes].some(([key, at]) => at === l && (key === `${system}/${component}` || (!component && key.startsWith(`${system}/`)))));
      return to.length ? { to, rule: RULES.routing } : { to, rule: RULES.routing, lost: `the Router has no route to ${system}/${component}` };
    },
  };
}
