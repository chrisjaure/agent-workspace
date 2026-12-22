// Subagents extension entry point (Pi auto-discovery:
// extensions/subagents/index.ts). Composes the two halves of subagent
// delegation, which each stay inert when not applicable: agent-tools.ts
// registers delegate_agent in root sessions (skipped at depth 1), and
// agent-receiver.ts serves A2A in launched subagent panes (inert unless
// the launcher set AGENT_A2A_PORT). All other modules in this directory
// are internal libraries, not standalone extensions.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import registerAgentReceiver from "./agent-receiver.ts";
import registerAgentTools from "./agent-tools.ts";

export default function (pi: ExtensionAPI): void {
	registerAgentTools(pi);
	registerAgentReceiver(pi);
}
