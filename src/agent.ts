import type { Format } from "./format.ts";
import { agentVariableOf } from "./terminal.ts";

type Env = Readonly<Record<string, string | undefined>>;

// The format when no flag names one: PLAUTUS_FORMAT, else `agent` for
// a coding agent, with a stderr line saying why, else `human`.
export function defaultFormat(
  env: Env,
  formats: readonly Format[],
): { format: Format; notice?: string } | { error: string } {
  const chosen = env.PLAUTUS_FORMAT;
  if (chosen !== undefined && chosen !== "") {
    const format = formats.find((f) => f === chosen);
    if (format === undefined) {
      return {
        error: `plautus: PLAUTUS_FORMAT takes ${formats.join(", ")}, not ${JSON.stringify(chosen)}`,
      };
    }
    return { format };
  }
  const agent = agentVariableOf(env);
  if (agent === undefined) return { format: "human" };
  return {
    format: "agent",
    notice: `plautus: ${agent} is set, so --format agent; pass --format or set PLAUTUS_FORMAT for another.`,
  };
}
