import { accessSync, constants, statSync } from "node:fs";
import { delimiter, join } from "node:path";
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

export function requireVendorClis(config: Config, need: ("claude" | "gemini")[], env?: Record<string, string | undefined>): void {
  const piRole = (need.includes("claude") && config.builder.backend === "pi") || (need.includes("gemini") && config.critic.backend === "pi");
  if (config.backend === "pi" || piRole) throw new PeerloopError("the pi backend is not available yet; use auto or vendor-cli", 2);
  const bins = need.map((bin) => (bin === "gemini" && config.critic.backend === "agy" ? "agy" : bin));
  const missing = bins.filter((bin) => !onPath(bin, env));
  if (missing.length) throw new PeerloopError(`not found on PATH: ${missing.join(", ")}`, 2);
}
