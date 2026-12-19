# mcp

A remote [Model Context Protocol](https://modelcontextprotocol.io) server at
`/mcp`. Users connect their own agent (Claude, Codex, Cursor, …) to read, edit
and compile their projects. Nothing is installed on the user's computer.

Enabled with `MCP_ENABLED=true`; off by default. It does not need the git bridge.

| Variable | Default | Purpose |
| --- | --- | --- |
| `MCP_ENABLED` | `false` | Turns the module on |
| `MCP_COMPILE_WAIT` | `75` | Seconds after which `compile` answers "still compiling" instead of keeping the request open. Keep it below the timeout of your reverse proxy. |

## Access

Every request carries an MCP token: `Authorization: Bearer olm_…`. Tokens are
created by a logged-in user and stored as a hash.

| Method | Path | |
| --- | --- | --- |
| GET | `/user/mcp-tokens` | List tokens |
| POST | `/user/mcp-tokens` | Create: `name`, `permissions` (see below), `projectIds` (a list, or `null` for all projects), `expiresInDays` (1–365) |
| DELETE | `/user/mcp-tokens/:token_id` | Revoke |

Every token can read and compile. `permissions` adds to that:

| Permission | Allows |
| --- | --- |
| `write` | Edit and suggest, comment, change files and project settings |
| `create` | Create projects |
| `share` | Invite, change and remove members of the user's own projects |

- A token works only for `/mcp`. It is not a session and gives no access to
  account settings or administration.
- It never allows more than the user may do in the editor. Site admins get no
  special access; reviewers can only comment and suggest changes.
- Tools that need a missing permission are not offered at all.
- There is no tool to delete a project or to turn on link sharing.
- It stops working when it is revoked or expires, and when the user is suspended
  or deleted.
- Every tool call is logged with user, token, project, path and outcome, without
  content.

## Tools

| | |
| --- | --- |
| Read | `list_projects`, `get_project`, `read_file`, `search_project`, `get_file_link` |
| Edit | `edit_file`, `rewrite_file` |
| Files | `create_file`, `get_upload_link`, `move_file`, `delete_file` |
| Compile | `compile`, `get_compile_result`, `get_compile_log`, `get_pdf` |
| Comments | `list_comments`, `add_comment`, `reply_comment`, `resolve_comment` |
| Projects | `create_project`, `update_project` |
| Members | `list_members`, `invite_member`, `set_member_role`, `remove_member` |

Edits go through document-updater like those of the editor, so collaborators see
them at once. They are based on a version of the document: if somebody types at
the same moment, the edit is applied again to the new text, never over it. The
history shows them as "via MCP". They can be recorded as tracked changes, and by
default follow the track-changes setting of the project.

Comments are written in the user's name and end with "(via MCP)". They reuse the
handlers of the token-api module, which need not be enabled.

Files are transferred outside the protocol, with plain HTTP requests that need
no token: `get_pdf` and `get_file_link` return a link to download from,
`get_upload_link` one to `PUT` a file to (once). The links work for 15 minutes
and end with the token or the user's access.

## Protocol

Streamable HTTP with plain JSON answers: no sessions and no event stream.
Serves clients that open with `initialize` (2025-03-26 to 2025-11-25) and
clients without a handshake (2026-07-28).
