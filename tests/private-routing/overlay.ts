import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

/** Generate the only permitted differences from committed candidate bytes. */
export function expectedOverlay() {
  const out = new Map<string, string>();
  const read = (path: string) =>
    execFileSync("git", ["show", "HEAD:" + path], { encoding: "utf8" });
  const path = "apps/web/src/features/agent-routing/",
    entry = "packages/contexts/agent-routing/src/index.ts";
  const input = read(path + "routing-inputs.ts");
  const fixture = read(
    "tests/private-routing/fixtures/controlled-inputs.ts",
  ).replace(
    "../../../apps/web/src/features/agent-routing/routing-adapter.ts",
    "./routing-adapter",
  );
  const off = input.indexOf("// Admission is owned");
  assert.ok(off > 0);
  out.set(path + "qualification-inputs.ts", fixture);
  out.set(
    path + "routing-inputs.ts",
    `import {fixture,originTime,type Scenario} from "./qualification-inputs";\n` +
      input.slice(0, off) +
      `
let scenario:Scenario="verified",clock=originTime;let catalogue=fixture(scenario);
const listeners=new Set<()=>void>();
Object.defineProperty(window,"__qaRoutingInputs",{value:{
  choose(s:Scenario){scenario=s;clock=originTime;catalogue=fixture(s);for(const notify of listeners){notify();}},
  time(t:number){clock=t;}
}});
export const routingInputs:RoutingInputs={read:()=>catalogue,now:()=>clock,subscribe:fn=>{listeners.add(fn);return ()=>{listeners.delete(fn);};}};
`,
  );
  const current = read(entry);
  const line =
    /export\s*\{\s*assessRouting\s*\}\s*from\s*"\.\/application\/assess-routing\.use-case\.js";/u;
  assert.match(current, line);
  out.set(
    entry,
    current.replace(
      line,
      `import { assessRouting as evaluate } from "./application/assess-routing.use-case.js";
export function assessRouting(...args: Parameters<typeof evaluate>): ReturnType<typeof evaluate> {
 const observer=globalThis as typeof globalThis & {__qaObserveArguments?:(args: Parameters<typeof evaluate>)=>void};
 observer.__qaObserveArguments?.(args);
 return evaluate(...args);
}`,
    ),
  );

  return out;
}
