# Pending Tasks

<!--
Instructions:
- Task headers have a UUID identifier assigned at creation, a summary, and a date. UUIDs are never reused, so references to a task stay unambiguous after other tasks are resolved and removed.
- Task bodies are written by humans.
- Completed tasks are removed, and the commit message includes the commit that resolved them.
-->

## 675fd34b-939f-4f50-881d-5efcbb03eda8: Better permission system -- 2026-11-27

After using it for a couple days, I found the current pi permission plugin to be more annoying than safe, with too many prompts and speed bumps. Probably a container would be the safest method as explained in [Run Pi in an isolated environment](https://docs.pi.dev/latest/containerization). That will increase complexity though. Maybe the current plugin is a good enough default, and users can add more advanced permissions if they want?

## 7ab78e6b-b352-48c5-a6c2-a3c93d72513e: Teach in layers -- 2026-11-29

I want to expose the user to each layer successively so they can see why each layer is necessary for themselves and only proceed when they're ready. This will help them gain intellectual control over the system. I know this is vague. Needs more thought.

## a9bc2321-1d40-40a3-b08c-83f3def880a0: Agent primitive -- 2026-12-11

Pi has no concept of agents (harness with isolated context and specialized instructions that can communicate with other agents), but agents have become a primitive compositional element in today's ecosystem used to unlock more capabilities. There are plugins for Pi but they seem to bake in a lot of assumptions, for example, around specific agents or agent coordination. It also adds a lot of complexity in terms of UI. I can get by without one, but then I become a meatbag transmitting messages between Pi sessions. A simple solution needs more thought to define attributes of a good primitive and nothing more.

## 996319e6-2685-4284-a05d-6f4485a26d16: Agent effort control -- 2026-12-20

The intent is to control how much effort (tokens, cost, wall-clock) a delegated agent spends on a task. Evidence motivating it: the first real reviewer delegation ran 17 assistant turns and 57 tool calls (615,889 tokens, $0.51) where the advisor spends one turn. `max_turns` (agent primitive slice 6) is a poor proxy: it counts assistant rounds only (tool calls within a turn are not counted), so turns of wildly different token cost count equally, and the agent is never told its budget.

The core problem is not where in a turn an abort lands, or which unit the budget counts: it is aborting after the agent has done substantial work but before it has returned a reply, so the spend is stranded in the subagent's context and never reaches the caller. Any budget (tokens, wall-clock, or turns) therefore needs a soft threshold well before the hard stop that prompts the agent to stop gathering work and return what it already has as a partial reply; the hard abort is only a backstop if the agent ignores the wrap-up prompt.

Open directions: measure spend in tokens (per-turn usage is visible to the receiver) or wall-clock (the job deadline already exists) rather than rounds; make any budget visible to the agent so it can pace itself; and give the agent a wrap-up opportunity at the soft threshold instead of discarding its work at a hard abort. Stopgap in place: both shipped definitions (`reviewer`, `architect`) set a temporary `max_turns: 40` so effort is bounded by default, marked temporary in each definition. It inherits the stranded-work problem above; removing it waits on the soft-threshold wrap-up mechanism landing. `thinking` remains the only other effort knob.

## 8d557e88-fbd0-480f-9b4a-9dd950e34e5a: Receiver settle-after-abort race -- 2026-12-20

On client disconnect, the receiver calls `ctx.abort()` and immediately resolves the running job's settle promise, so `runJob()` clears `activeJob` and the next queued job can dispatch while the aborted turn is still winding down (Pi's `abort()` is fire-and-forget; the aborted run reaches `agent_settled` asynchronously). Late `turn_end`/settle events from the aborted job can then land in the next job's window: budget counting and settle attribution can cross jobs, and a disconnected running job can return a partial reply as success because nothing checks `job.cancelled` after the race. The timeout path has the same shape (`abort()` then reject).

Direction: release the queue from the actual terminal transition. After aborting (disconnect, timeout, or budget), wait for the real `agent_settled` (bounded by a grace period past the deadline) before clearing `activeJob`, and give the aborted job an explicit cancelled outcome instead of a reply. Needs a receiver test with a queued second job behind a disconnect-aborted first job, asserting no cross-job turn counting or settle theft.
