# 0019. Session agentId handles for subagent conversations

Status: accepted Date: 2026-12-25 (PR #47)

Provenance: 01a2ad6c-ac59-7570-88e8-7e45ae296931

## Context

To continue a conversation with a subagent, the caller had to copy a long internal ID (a context ID) from one call to the next. Results also included other internal IDs and addresses that callers never use. This caused four problems:

- The long IDs were easy to copy wrongly.
- A caller could send a follow-up meant for one conversation while naming a different type of subagent, and it would silently go to the wrong conversation.
- Stopping work only stopped the most recently sent piece of work in a conversation. If an earlier piece was still running, with a second one queued behind it, the earlier piece could no longer be stopped at all.
- If a request was sent but its confirmation was lost, the caller saw a different status than for an ordinary "run in the background" request, even though both mean the same thing: the work may already be running, the reply will arrive later, and the request must not be sent again, because that would do the work twice.

## Decision

Conversations are now addressed by a short name assigned by the session itself, such as `worker-1`. It is returned with the first reply in a conversation and can be used for follow-ups, for stopping work, and to label delivered replies. The long internal IDs stay inside the extension and are no longer included in results returned to callers. This changes part of ADR 0003 (how a conversation is continued); the rest of that decision stands.

- The name is looked up only in the session that created it. A name that session does not know is rejected right away, before any subagent is started. The session also remembers which type of subagent the conversation belongs to, so a follow-up may leave out the type; if a caller gives a type that disagrees with the stored one, the call is rejected.
- Stopping a conversation stops all work currently running in the background for it. If no work is being watched, it stops the most recent piece of work sent. Replies for stopped work are not delivered. If stopping fails part-way, work that was not confirmed stopped still has its reply delivered as usual.
- A lost confirmation and an ordinary background request now return the same status (`working`). Internally the extension still tells them apart, because it needs to know that a reply is still coming.
- Saved state is only read in its current form. State saved by older versions is thrown away and cleaned up instead of being converted, because these formats are new and have never been released. Upgrading therefore requires closing any running subagent windows first (see the known limitations in the architecture doc).

## Alternatives considered

- Keep copying the long internal IDs: rejected; they are easy to copy wrongly, and every result exposes internal details callers do not need.
- Include the long internal IDs in results: rejected; the extra fields are noise and buy the caller nothing it acts on.
- Always continue the most recently started conversation (a "follow-up" flag): rejected; a caller could then only continue the last agent of a given type, which breaks working with several subagents in parallel.
- Work out the subagent type from the name itself (`worker-1` gives `worker`): rejected; reading meaning out of a display name is brittle when the session can simply remember the type alongside the name.
- Stop only the most recently sent piece of work: rejected; earlier work still running in the same conversation would become unstoppable while it keeps using resources.
- Keep a separate status for a lost confirmation: rejected; the caller does the same thing either way (do not send the request again; the reply arrives later), so one status is less confusing.
- Convert state saved by older versions: rejected; the formats are new and unreleased, and converting only part of the state would leave restored work with no name and no way to stop it. The repository rule against keeping old formats also applies.

## Consequences

- Using a different name that does exist still continues that other conversation: the name is copied by the model between calls, so a wrong copy can still go to the wrong conversation. Names that do not exist in the session are now rejected instead of being treated as new conversations.
- Names only work in the session that created them. Only that session can continue or stop the conversation by name, and a name is useless once the session has ended.
- Long internal IDs may still appear inside error messages (for example when two IDs disagree); only the result fields leave them out.
- Revisit this if a need arises for names that work across sessions, or for acting on the internal IDs directly.
