# mcp

A remote [Model Context Protocol](https://modelcontextprotocol.io) server at
`/mcp`. Users connect their own agent (Claude, Codex, Cursor, …) to read, edit
and compile their projects. Nothing is installed on the user's computer.

Enabled with `MCP_ENABLED=true`; off by default. It does not need the git bridge.

| Variable | Default | Purpose |
| --- | --- | --- |
| `MCP_ENABLED` | `false` | Turns the module on |
| `MCP_COMPILE_WAIT` | `75` | Seconds after which `compile` answers "still compiling" instead of keeping the request open. Keep it below the timeout of your reverse proxy. |
| `ENABLE_PDF_CONVERSIONS` | `false` | Offers `view_pdf`. A setting of the compile service, which renders the pages in the image `PDFTOCAIRO_IMAGE` (any image with `pdftocairo` and the user of the TeX image). |

## Rate limits

Agents have no limits of their own. Compiles, uploads and new projects count
together with what the user does in the editor, against the same limits, and
invitations use the limit of the site as well. A call of `view_pdf` counts as a
compile, a zip as one upload.

A reverse proxy that limits the editor's routes more strictly cannot see what a
request to `/mcp` does. Its limits can be repeated here as `uses/seconds`, e.g.
`15/60`; they are off by default:

| Variable | Counts |
| --- | --- |
| `MCP_RATE_LIMIT_COMPILE`, `MCP_RATE_LIMIT_UPLOAD` | Per user |
| `MCP_RATE_LIMIT_COMPILE_PROJECT`, `MCP_RATE_LIMIT_UPLOAD_PROJECT` | Per project |

## Connecting an agent

Users find the address and instructions at `/user/mcp` (linked from the account
settings). The agent opens the browser, the user logs in and chooses projects and
permissions, and the agent receives its own token (OAuth 2.1 with PKCE). The same
page lists the connected agents and disconnects them.

| Path | Needs | |
| --- | --- | --- |
| `/mcp` | token | The MCP endpoint |
| `/mcp/download/:id`, `/mcp/upload/:id` | link | File transfer |
| `/.well-known/oauth-protected-resource[/mcp]`, `/.well-known/oauth-authorization-server` | – | Discovery |
| `/mcp/oauth/register`, `/mcp/oauth/token`, `/mcp/oauth/revoke` | – | For OAuth clients |
| `/user/mcp`, `/user/mcp/authorize`, `/user/mcp-tokens` | session | For the user |

If the site is behind a proxy with its own login, let the paths without a session
through; those with a session can stay behind it. The public address of the site
(`OVERLEAF_SITE_URL`) must be the one that agents use.

- Clients register themselves. Nothing is stored for them: the client id is the
  signed registration. Client ID metadata documents are not supported, because the
  server would have to fetch addresses given by strangers.
- Access tokens last one hour. Refresh tokens change with every use; using an old
  one again ends the connection. So does not using a connection for 90 days.
- For agents that cannot open a browser, the user can create a token on the same
  page and configure the agent to send `Authorization: Bearer olm_…`.

Tokens are stored as hashes.

## Access

Every token can read and compile. Anything more is a permission of
its own. The browser pages preselect all projects and permissions:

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
| Files | `create_file`, `create_folder`, `get_upload_link`, `move_file`, `delete_file` |
| Compile | `compile`, `get_compile_result`, `get_compile_log`, `get_pdf`, `view_pdf` |
| Check | `check_bibliography`, `count_words` |
| History | `list_changes`, `show_change` |
| Comments | `list_comments`, `add_comment`, `reply_comment`, `resolve_comment` |
| Projects | `create_project`, `copy_project`, `update_project` |
| Members | `list_members`, `list_online`, `invite_member`, `set_member_role`, `remove_member` |

Edits go through document-updater like those of the editor, so collaborators see
them at once. They are based on a version of the document: if somebody types at
the same moment, the edit is applied again to the new text, never over it.
`rewrite_file` needs the version that the agent has read and is refused when the
file has changed since. The
history shows them as "via MCP". They can be recorded as tracked changes, and by
default follow the track-changes setting of the project.

An agent is shown among the people who are online, with a badge, until two
minutes after its last call, and its cursor is where it made its last edit.
Agents are kept apart from the connections of the real-time service, which
decide, for example, when a project is flushed.

Comments are written in the user's name and end with "(via MCP)". They reuse the
handlers of the token-api module, which need not be enabled.

Files are transferred outside the protocol, with plain HTTP requests that need
no token: `get_pdf` and `get_file_link` return a link to download from,
`get_upload_link` one to `PUT` a file to (once). A folder or project is downloaded
as a zip, and a zip of up to 200 files can be uploaded and unpacked: either all
of it fits or nothing is changed. The links work for 15 minutes
and end with the token or the user's access.

## Protocol

Streamable HTTP with plain JSON answers: no sessions and no event stream.
Serves clients that open with `initialize` (2025-03-26 to 2025-11-25) and
clients without a handshake (2026-07-28).
