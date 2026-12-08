import { accessSync, constants, statSync } from "node:fs";
import { delimiter, join } from "node:path";
import { criticCli } from "../config.ts";
import { PeerloopError } from "../types.ts";
import type { Config } from "../types.ts";

export function onPath(bin: string, env: Record<string, string | undefined> = process.env): boolean {
  return (env.PATH ?? "").split(delimiter).some((dir) => {
    if (!dir) return false;
    const file = join(dir, bin);
    try {
      accessSync(file, constants.X_OK);
      return statSync(file).isFile();
    } catch {
      return false;
    }
  });
}

export function requireVendorClis(config: Config, need: ("builder" | "critic" | "roborev")[], env?: Record<string, string | undefined>): void {
  const piRole = (need.includes("builder") && config.builder.backend === "pi") || ((need.includes("critic") || need.includes("roborev")) && config.critic.backend === "pi");
  if (config.backend === "pi" || piRole) throw new PeerloopError("the pi backend is not available yet; use auto or vendor-cli", 2);
  const bins = { builder: "claude", critic: criticCli(config), roborev: "roborev" };
  const missing = [...new Set(need.map((role) => bins[role]))].filter((bin) => !onPath(bin, env));
  if (missing.length) throw new PeerloopError(`not found on PATH: ${missing.join(", ")}`, 2);
}
