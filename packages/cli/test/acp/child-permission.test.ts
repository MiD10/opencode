import { describe, expect, test } from "bun:test"
import { makeSession, permissionAsked, startSession, succeeded, turn } from "./wire-fixture"

// Aone 90190253: a child session's permission.asked used to be dropped whenever the child was not
// registered in openChildren (its session.created was missed), leaving the ask pending forever and
// hanging the whole turn. These cases pin the forwarding, parentage verification and timeout fallback.

const childMeta = (id: string, parentID: string, depth: number) => ({
  "opencode/child-session": { id, parentID, depth, title: `Session ${id}` },
})

describe("acp unregistered child permission asks", () => {
  test("forwards an ask from a child whose session.created was never observed", async () => {
    await using acp = await startSession({
      onPrompt: ({ sessionID, id }) =>
        turn(
          sessionID,
          id,
          permissionAsked("ses_orphan", "perm_orphan", { action: "read", metadata: { path: "/workspace/notes.md" } }),
          succeeded(sessionID),
        ),
      permission: () => ({ outcome: { outcome: "selected", optionId: "once" } }),
    })
    acp.server.sessions.set("ses_orphan", makeSession("ses_orphan", { parentID: acp.sessionId }))

    expect((await acp.prompt(acp.sessionId, "hello")).stopReason).toBe("end_turn")
    expect(acp.permissions).toMatchObject([
      {
        sessionId: acp.sessionId,
        toolCall: { _meta: childMeta("ses_orphan", acp.sessionId, 1) },
        options: [
          { optionId: "once", kind: "allow_once" },
          { optionId: "always", kind: "allow_always" },
          { optionId: "reject", kind: "reject_once" },
        ],
      },
    ])
    expect(acp.server.replies).toEqual([{ sessionID: "ses_orphan", requestID: "perm_orphan", decision: "once" }])
  })

  test("verifies a grandchild parent chain before forwarding its ask", async () => {
    await using acp = await startSession({
      onPrompt: ({ sessionID, id }) =>
        turn(
          sessionID,
          id,
          permissionAsked("ses_grandchild", "perm_deep", { action: "read" }),
          succeeded(sessionID),
        ),
      permission: () => ({ outcome: { outcome: "selected", optionId: "once" } }),
    })
    acp.server.sessions.set("ses_middle", makeSession("ses_middle", { parentID: acp.sessionId }))
    acp.server.sessions.set("ses_grandchild", makeSession("ses_grandchild", { parentID: "ses_middle" }))

    expect((await acp.prompt(acp.sessionId, "hello")).stopReason).toBe("end_turn")
    expect(acp.permissions).toMatchObject([
      { sessionId: acp.sessionId, toolCall: { _meta: childMeta("ses_grandchild", "ses_middle", 2) } },
    ])
    expect(acp.server.replies).toEqual([{ sessionID: "ses_grandchild", requestID: "perm_deep", decision: "once" }])
  })

  test("never forwards asks from unrelated sessions", async () => {
    await using acp = await startSession({
      onPrompt: ({ sessionID, id }) =>
        turn(
          sessionID,
          id,
          permissionAsked("ses_stranger", "perm_stranger", { action: "read" }),
          permissionAsked("ses_ghost", "perm_ghost", { action: "read" }),
          succeeded(sessionID),
        ),
      permission: () => ({ outcome: { outcome: "selected", optionId: "once" } }),
    })
    acp.server.sessions.set("ses_stranger", makeSession("ses_stranger", {}))

    expect((await acp.prompt(acp.sessionId, "hello")).stopReason).toBe("end_turn")
    expect(acp.permissions).toEqual([])
    expect(acp.server.replies).toEqual([])
  })

  test("an unanswered ask times out and is replied as reject instead of hanging", async () => {
    await using acp = await startSession({
      askTimeout: "100 millis",
      onPrompt: ({ sessionID, id }) =>
        turn(
          sessionID,
          id,
          permissionAsked("ses_orphan", "perm_stuck", { action: "read" }),
          succeeded(sessionID),
        ),
      permission: () => new Promise(() => {}),
    })
    acp.server.sessions.set("ses_orphan", makeSession("ses_orphan", { parentID: acp.sessionId }))

    expect((await acp.prompt(acp.sessionId, "hello")).stopReason).toBe("end_turn")
    await acp.until(() => acp.server.replies.length === 1, "timeout reject reply")
    expect(acp.server.replies).toEqual([{ sessionID: "ses_orphan", requestID: "perm_stuck", decision: "reject" }])
  })
})
