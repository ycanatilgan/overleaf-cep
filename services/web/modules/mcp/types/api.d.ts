export type McpPermission = 'write' | 'create' | 'share'

/** What the user allows an agent. */
export type McpAccess = {
  permissions: McpPermission[]
  // null: all projects, including future ones
  projectIds: string[] | null
}

export type McpToken = McpAccess & {
  id: string
  name: string
  isConnection: boolean
  accessTokenPartial: string
  createdAt: string
  expiresAt: string
  lastUsedAt: string | null
}

export type McpProject = { id: string; name: string }

/** The content of the ol-mcp meta tag. */
export type McpPageData = {
  url: string
  email: string
  permissions: McpPermission[]
  projects: McpProject[]
  // Set when an agent asks for access.
  request?: Record<string, string>
  client?: { name: string; kind: 'local' | 'web' | 'app'; host?: string }
  invalidRequest?: boolean
}
