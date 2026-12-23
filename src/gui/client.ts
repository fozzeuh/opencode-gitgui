import type { Rpc } from "@opencode/plugin/rpc"
import type { GitGraphRpc } from "../rpc"
import { PLUGIN_ID } from "../shared/ids"

type Methods = typeof GitGraphRpc.methods
type Method = Exclude<keyof Methods, "ping">
type Input<M extends Method> = Omit<Rpc.Output<Methods[M]["input"]>, "directory">
export type Result<M extends Method> = Rpc.Output<Methods[M]["output"]>

/**
 * Switching workspaces boots a new server/location, and the panel's first
 * calls can land before the plugin has registered on it ("RPC is
 * unavailable") or while the bridge connection is being rebuilt ("Peer
 * disconnected"). Those failures are transient: retry read-only calls
 * with backoff instead of surfacing an error the user must refresh away.
 * Write actions are never retried automatically — a dropped connection
 * cannot prove the action did not run, and the panel already confirms
 * writes explicitly.
 */
const RETRY_DELAYS = [0.3, 0.6, 1.2, 2.4, 4.8]
const TRANSIENT =
  /unavailable|peer disconnected|connection dropped|connection closed/i
const READ_ONLY = new Set<Method>([
  "history", "branches", "tags", "status", "remotes", "branchesContaining",
  "commitFiles", "commitFileDiff", "commitBody", "commitPatch", "issues",
])

function wait(seconds: number): Promise<void> {
  return new Promise((resolve) => {
    task.delay(seconds, () => {
      resolve()
    })
  })
}

/** Keep the same server and worktree even if another tab becomes active mid-call. */
export function gitClient(server: ServerService, serverId: string, directory: string) {
  async function attempt<M extends Method>(method: M, args: Input<M>): Promise<Result<M>> {
    // The server validates the POST body as `Rpc.Input` (`{ input: ... }`),
    // and `Server.RpcAsync` builds that envelope around its third argument.
    // Passing a pre-wrapped `{ input: ... }` here double-wraps the body and
    // Desktop 2.6.4 rejects it with `400 rpc.invalid_input: Missing key at
    // ["directory"]`.
    const response = await server.RpcAsync(PLUGIN_ID, method, { ...args, directory }, {
      directory, server: serverId, timeout: 130,
    })
    const body = response.json
    if (!response.ok) {
      if (body?.type === "rpc.internal") {
        throw new Error(`Git ${method} failed. Check the repository and working tree, then refresh.`)
      }
      throw new Error(body?.message || response.error || `Git ${method} failed (HTTP ${response.status}).`)
    }
    // The HTTP API wraps results in `output`. Some hosts unwrap the response.
    const result = body?.output ?? body?.data?.output ?? body
    if (!result || typeof result !== "object") throw new Error(`Invalid Git ${method} response.`)
    return result
  }

  return async function call<M extends Method>(method: M, args: Input<M>): Promise<Result<M>> {
    if (!directory) throw new Error("Open a session in a Git repository.")
    for (let retries = 0; ; retries += 1) {
      try {
        return await attempt(method, args)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (!READ_ONLY.has(method) || retries >= RETRY_DELAYS.length || !TRANSIENT.test(message)) {
          throw error
        }
        await wait(RETRY_DELAYS[retries]!)
      }
    }
  }
}

export type GitClient = ReturnType<typeof gitClient>
