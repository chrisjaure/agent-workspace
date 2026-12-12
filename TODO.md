# Pending Tasks

<!--
Instructions:
- Task headers have an immutable identifier N, a summary, and a date.
- Task bodies are written by humans.
- Completed tasks are removed, and the commit message includes the commit that resolved them.
-->

## 1: Better permission system -- 2026-11-27

After using it for a couple days, I found the current pi permission plugin to be more annoying than safe, with too many prompts and speed bumps. Probably a container would be the safest method as explained in [Run Pi in an isolated environment](https://docs.pi.dev/latest/containerization). That will increase complexity though. Maybe the current plugin is a good enough default, and users can add more advanced permissions if they want?

## 2: Visualize customizations on a gentle slope of malleability -- 2026-11-29

Try to the different types of customizations that can be achieved with this workspace in a similar ways as [A gentle slope from user to creator](https://www.inkandswitch.com/essay/malleable-software/#a-gentle-slope-from-user-to-creator).

## 3: Teach in layers -- 2026-11-29

I want to expose the user to each layer successively so they can see why each layer is necessary for themselves and only proceed when they're ready. This will help them gain intellectual control over the system. I know this is vague. Needs more thought.

## 4. Agent primitive -- 2026-12-11

Pi has no concept of agents (harness with isolated context and specialized instructions that can communicate with other agents), but agents have become a primitive compositional element in today's ecosystem used to unlock more capabilities. There are plugins for Pi but they seem to bake in a lot of assumptions, for example, around specific agents or agent coordination. It also adds a lot of complexity in terms of UI. I can get by without one, but then I become a meatbag transmitting messages between Pi sessions. A simple solution needs more thought to define attributes of a good primitive and nothing more.

## 5. Malleable knowledge surface -- 2026-12-12

Not quite sure what to call this, but aside from a malleable workspace surface, I'm feeling the need for another type of surface focused on persisting and exploring knowledge. The terminal comes with inherent limitations and a high bar.

I would want to compose other malleable software. Some options:
- [SilverBullet](https://github.com/silverbulletmd/silverbullet) -- I'm using this for my own personal notes. It aligns very well with the philosophy. Tailoring power comes from Lua.
- [marimo](https://marimo.io/) -- I'm also using this for an AI pipeline. Tailoring power comes from Python.

First I need to define use cases and constraints.
