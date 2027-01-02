<!-- This document is human-created. Agents are banned from modifying it. -->

# Why Does This Exist?

Inspired by the [malleable systems mission](https://malleable.systems/mission/), I want to create a composable collection of tools that allow an agent and a human to collaborate in a workspace that either can modify to suit the task at hand.

I'm also inspired by [Toyota's Production System](https://global.toyota/en/company/vision-and-philosophy/production-system/) and its approach to human/machine interaction (Jidoka): "'automation with a human touch', where human wisdom is added to automation." A human must maintain control and agency and not be reduced to simply monitoring an agent.

Finally, I also realize it's impossible to adopt large systems without understanding each component. I see a lot of that today with massive collections of agent workflows and cross-dependencies on many skills and tools. Everyone shares their own way of doing it but leaves out how they got there. That story and evolution is important for intellectual control over the system. With this workspace, I aim to teach in layers.

---

With that said, this workspace _is_ my own personal way of working and may contain Pi extensions or Zellij layouts that don't work for you. This is fine! Consider it more of a template that you can copy if you like. The tools in this workspace are flexible.

My task now is to remove unreasonable assumptions (like needless coupling to a specific tool) that add friction to the malleable nature of the workspace.

## My Workflow

The main layout is an agent and a terminal. This agent is special because it knows how to modify its environment. I always keep this agent open, and as I work, I ask it to tweak or remember things. I consider this agent to be my collaborator.

From there, I can open a new tab and get a similar layout but for a specific task. One tab = one task. The agent is the main entry point into the work for that task, but I have access to a terminal to verify its work.

## Rationale

Secondary requirements beyond malleability.

### Why a TUI and not a GUI?

I did consider a web-based GUI, since that's one of the most malleable and user-friendly surfaces available, but TUIs are an alluring ideal due to their portability. I was impressed by Zellij because it brings a lot of user-friendly features typically found in GUIs, like contextual hints and intuitive mouse controls. **Can a TUI be used by anyone?** Let's find out!

It's still worth exploring a GUI, but right now, a TUI may be enough at least to iterate on initially. The recently released [Pi Roam](https://pi.dev/roam) is an experiment in this direction and may be a better fit if you prefer a GUI.

### Why local agents and not remote agents?

While remote agents aren't _unsupported_, the focus of this workspace is local agents. I think the friction and constraints of using local agents is a good kind of friction because, as humans, we pay a big price for context switching.

In my experience, I found less fulfillment in my work as a software engineer when I managed more than 2-3 agents simultaneously. I lost intellectual control, opportunities for deep work, and chances to enter the flow state. It is not my goal to design a system where humans have to _actively_ steer **more** agents untethered from a computer (e.g. remote session sharing on a phone).

However, there is more to explore in the area of _passive_ steering. If that can be done well, I will add it to this workspace.

### Self-contained & disposable

To keep this portable, I want the workspace to be self-contained and not conflict with system configuration. This makes it easy to try and throw away.

### Workarounds, not perfection

Friction won't be totally removed, but there should at least be a workaround. Keybindings not working with your terminal or OS? Change them in Zellij. There should be a knob or lever to adjust most settings to avoid blockers.

### Amplification & legible feedback

AI amplifies human action. A metaphor I've been using to think about this is rigging from 3D animation. Rigging removed the need for animators to hand-animate every part of a model because a rig amplifies the animator's intent: move a hand, and the rest of the skeleton moves with it in realistic and bounded ways. The bounds come from the rig itself based on parameters and constraints that the animator has already baked in, and the animator can immediately play back the result and spot unnatural movements.

AI agents amplify intent in a similar way. The software equivalents of a rig's constraints are lint rules and formatters, tests, types, contracts, architecture boundaries, permission rules, and CI gates. Some of these guardrails are deterministic, but some can also utilize other AI agents for enforcement, like a review agent. Even with these bounds, validation is a huge cost. The tools we have now show us only lines of code changed, but reviewing those take a lot of human effort. We can't quickly answer simple questions like, "Is this PR coherent with the architecture in the codebase?" We can't see the "shape" of a PR in the same way an animator sees a walk cycle.

A malleable surface is a place to experiment with both sides of that loop: steering intent through higher-level controls and perceiving results at a glance. An overview can expose anomalies and point attention to where code review and human judgement matter most, but the underlying code must stay inspectable in layers to support human intellectual control.

### Make me a better human

One question I ask myself when doing _anything_ is: "Does this make me a better human?" Of course, to understand that, I need to understand what a good human is, and those answers come from philosophy (my two favorites are Stoicism and Personalism).

I ask a similar question when using AI. If I had to stop using AI, would I be better having used it? Am I gaining any skills or practical knowledge? Is it helping me grow in virtue? Is it helping me focus on what's most important to me?

I want to build a system around AI that makes the answers to these questions simple and obvious. I admit this is the least developed requirement, but perhaps the most important. I have no idea what this looks like in practice, and it needs a lot of exploration.

## Bundled Tools

### Why [Pi](https://pi.dev/)?

> Pi is a minimal agent harness. Adapt Pi to your workflows, not the other way around.

There is a lot of power to be unlocked when an agent can modify its own harness, and as a software engineer, tweaking my workflow at this level has become a fulfilling aspect of my work.

#### Choosing Extensions

I follow a these criteria when adding Pi extensions:

- They should be easy to configure within the Pi directory; no external configuration files.
- They should be customizable; if I find a useful but rigid extension, I will vendor and modify it.
- They should not bloat context by adding infrequently used tools or skills.

See the [Pi extension inventory](../pi/README.md#extensions) for the current extensions and why I've chosen them.

### Why [Zellij](https://zellij.dev/)?

> Zellij is designed around the philosophy that one must not sacrifice simplicity for power, taking pride in its great experience out of the box as well as the advanced features it places at its users' fingertips.

I'm still evaluating Zellij for the general surface, but compared to other environments or terminal multiplexers, Zellij gets a lot right. I especially like the discoverable UX it provides in combination with advanced capabilities. It has a [very gentle slope from user to creator](https://www.inkandswitch.com/essay/malleable-software/#a-gentle-slope-from-user-to-creator). Combined with its programmatic controls, it acts as a great collaborative surface for humans and agents.

I do want to note that Zellij does fall short on an important malleable principle: modifying in the context of use. A separate toolchain is required to compile Zellij plugins. This breaks the flow and lengthens the feedback loop of contextual, iterative modification, and it could lead to the replacement of Zellij with a surface that's more malleable.
