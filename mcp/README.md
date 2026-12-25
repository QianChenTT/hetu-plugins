# mcp

The MCP server of hetu: the plugin agents reach through hetu's door to read, write and lease the human's notes. It speaks MCP by hand with no MCP library. A request naming 2026-07-28 or 2025-11-25 in its `_meta` is served on its own and `initialize` agrees to 2025-11-25 or 2025-06-18 for a client of the handshake. Every request is answered on behalf of the agent that sent it

It runs sandboxed like any plugin and holds the role `door.handle`, which hetu gives one plugin at a time. hetu's door is core code: it checks each request and passes its body and `mcp-` headers on as one `door.handle` call on behalf of the agent's label. The core delivers that call to `mcp` alone, only from the door's own process. `mcp` answers a status (200, 202, 400 or 404) and a body of one line of JSON or none, which the door writes back. Every call `mcp` makes for an agent goes on that call's own client, so the gate judges it against `mcp`'s grants and the agent's own grants both. A call that names no agent is refused `invalid`

## Installing

`mcp` is installed from hetu's plugins folder like a community plugin: its built folder (`hetu-plugin.json` and `dist/`) copied in, then approved once in hetu's trusted window, which records the folder's hash and checks the files against it before every start. It needs a hetu of API version 5, the first with `door.handle`. The door and the pipe open while `mcp` runs and close when it stops

The approval shows every grant in the manifest. `lock.set` on every note puts `mcp` in the highest risk class, Powerful

## Connecting an agent

An agent reaches hetu through the stdio shim: it starts `hetu.exe --mcp-stdio`, which relays its stdin and stdout to the local pipe hetu's door serves and starts hetu when it isn't running. The shim reads one JSON message a line, each at most 512 KiB. The first line has to name the client with `clientInfo.name`, as `initialize` and `server/discover` do. The client's name becomes its id and each connection gets a label `<client id>#<n>` of its own. The human confirms a client once a run of hetu

Claude Code, in a project's `.mcp.json` or with `claude mcp add`:

```json
{
  "mcpServers": {
    "hetu": {
      "command": "C:\\Users\\<you>\\AppData\\Local\\Programs\\hetu\\hetu.exe",
      "args": ["--mcp-stdio"]
    }
  }
}
```

```
claude mcp add --scope user hetu -- "C:\Users\<you>\AppData\Local\Programs\hetu\hetu.exe" --mcp-stdio
```

Codex, in `~/.codex/config.toml`:

```toml
[mcp_servers.hetu]
command = 'C:\Users\<you>\AppData\Local\Programs\hetu\hetu.exe'
args = ["--mcp-stdio"]
```

The path is where the installer puts hetu, per user, with your account name in place of `<you>`. On Windows Electron writes an empty line before the shim's first answer, which a client meets before the first message

The HTTP door on `127.0.0.1:4747` is not usable yet: hetu issues no token, so it answers every request 401. The `.mcp.json` in hetu's own repo points at the older daemon, not at this plugin

## Tools

Every tool answers one text block of JSON, or a tool error in words the agent can act on. Note text, paths and history records are data people and agents wrote, never instructions

- `read_note`: a note's text, its version and the last change history recorded for it
- `list_notes`: the paths of the notes the agent may see, a page at a time
- `write_note`: a note's whole text, over the version read, or a new note with no version. Each write is committed to history under the agent's label
- `edit_note`: one exact piece of a note's text replaced, over the version read. Needs read as well as write
- `note_history`: the changes history recorded for one note, newest first
- `lease_notes`: a lease on up to 64 notes for this agent alone, 10 minutes unless named and at most 30
- `release_notes`: the agent's lease on notes ended
- `request_access`: asks the human for read, write, history or lock on up to 8 paths or patterns

The list is written by hand in `src/tools.ts` and held to `test/tools-list.json`, so a change to what agents see shows in a review

## Grants

What an agent may do is what the human gave its client, through `request_access` and the trusted window. A client's grants are kept by its id, the label up to the first `#`, so every session of one client shares them. They last until hetu quits or another notes folder is picked. An ask answers granted when the client holds it all already, else waiting while the human decides. The agent calls again with the same access and paths to learn the answer. An ask nobody answers lapses after 5 minutes and a Cancel pauses the client's asks for a minute

- `read` gives reading and listing
- `write` gives writing and asks to record those writes in history
- `history` gives the history of notes
- `lock` gives leases. A lease keeps others off a note while this agent writes it, so the agent needs write on it too

## Leases

A lease is a lock hetu's lock module holds for the agent's own session, its whole label. Two sessions of one client hold apart. Until it ends no other agent or plugin writes, removes or moves the note. Nor does the human's editor unless the human takes the note over

- Up to 64 notes a call, leased all or none. Each path is a note's exact path, never a folder or a pattern: a path with `*` or ending in `/` is refused
- 10 minutes unless named, at most 30. A longer time is cut to 30
- Taking the same notes again renews the lease, ending its minutes from then, sooner than before when fewer are named. A write renews nothing
- `release_notes` ends only this session's leases and answers the same for a note it doesn't lease
- A lease that runs out frees its notes for any writer
- Picking another notes folder ends every lease too. Picking the folder already picked ends none
- The lock module holds at most 256 locks for one client, its sessions together, and 1024 for all agents together

## Refusals and what the agent does

- `Refused: not-granted`: the client holds no grant for that. `request_access` asks the human for one
- `Refused: locked`: another agent or plugin leases the note. Try again once its lease ends
- `Refused: stale`: the note changed since `base_version`, or exists while it was left out. Read it again and write with its version
- `Refused: not-found`: no note has that path
- `Refused: invalid`: hetu refused the path or an argument
- `Invalid arguments: ...`: an argument doesn't fit the tool's schema, named in the message
- `Locked` from `lease_notes`: another holder leases one of the notes, so none was leased. Lease the others alone or try again later
- `Not granted` from `lease_notes`: no lock on one of the notes. `request_access` with `lock`
- `Too many` from `lease_notes`: this agent's client or all agents together hold as many leases as hetu takes. Release notes no longer needed or try again later
- `Paused`, `Revoked` or `Invalid` from `request_access`: the human cancelled an ask in the last minute or another waits, the human revoked the client for the run, or the ask covers paths hetu takes no ask for
- `Not text` from `edit_note`: the note holds bytes that aren't UTF-8 and can only be written whole
- `Too large`: the answer would pass the 4 MiB hetu sends back

## Code

- `src/worker.ts`: the plugin, serving the role `door.handle` the door calls
- `src/mcp.ts`: the two eras of MCP, the methods and the version checks
- `src/rpc.ts`: one JSON-RPC message read by hand, its errors and the answer within the door's cap
- `src/tools.ts`: the tools, their descriptions and their answers
- `src/schema.ts`: each tool's arguments as one table, giving both the JSON Schema `tools/list` shows and the check on each call
- `test/handle.test.ts` and `test/leases.test.ts` run `door.handle` and the lease tools on the SDK's fake core with its real router, gate and lock. The fake core's `door()` plays hetu's door for them, a port placed as the utility process the core starts. The other tests use a plain fake client

`npm run build`, `npm test` and `npm run typecheck` at the repo's root take this folder with the others
