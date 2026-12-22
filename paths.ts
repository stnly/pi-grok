import { homedir } from "node:os";
import { join } from "node:path";

/** pi's agent directory: PI_CODING_AGENT_DIR when set, else ~/.pi/agent. */
export function agentDir(): string {
	const configured = process.env.PI_CODING_AGENT_DIR?.trim();
	return configured ? configured : join(homedir(), ".pi", "agent");
}
