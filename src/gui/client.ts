import type { Rpc } from "@opencode/plugin/rpc"
import type { GitGraphRpc } from "../rpc"
import { PLUGIN_ID } from "../shared/ids"

type Methods = typeof GitGraphRpc.methods
type Method = Exclude<keyof Methods, "ping">
type Input<M extends Method> = Omit<Rpc.Output<Methods[M]["input"]>, "directory">
export type Result<M extends Method> = Rpc.Output<Methods[M]["output"]>

/** Keep the same server and worktree even if another tab becomes active mid-call. */
export function gitClient(server: ServerService, serverId: string, directory: string) {
  return async function call<M extends Method>(method: M, args: Input<M>): Promise<Result<M>> {
    if (!directory) throw new Error("Open a session in a Git repository.")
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
}

export type GitClient = ReturnType<typeof gitClient>
