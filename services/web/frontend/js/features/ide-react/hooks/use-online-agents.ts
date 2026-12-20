import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { omitBy } from 'lodash'
import { useConnectionContext } from '@/features/ide-react/context/connection-context'
import { useIdeReactContext } from '@/features/ide-react/context/ide-react-context'
import type { OnlineUser } from '@/features/ide-react/context/online-users-context'
import useSocketListener from '@/features/ide-react/hooks/use-socket-listener'
import { getJSON } from '@/infrastructure/fetch-json'
import { debugConsole } from '@/utils/debugging'
import getMeta from '@/utils/meta'

// Sent by the MCP module each time an agent does something in the project
type ActiveAgent = {
  id: string
  user_id: string
  name: string
  agent_name: string
  doc_id?: string
  row?: number
  column?: number
  expires_in: number
}

type OnlineAgent = OnlineUser & { expiresAt: number }

/**
 * The AI agents that are working in the project. Agents have no connection that
 * could be closed, so each of them disappears a while after its last action.
 */
export function useOnlineAgents(): Record<string, OnlineAgent> {
  const { t } = useTranslation()
  const { socket } = useConnectionContext()
  const { projectId, eventEmitter } = useIdeReactContext()
  const [agents, setAgents] = useState<Record<string, OnlineAgent>>({})

  const addAgent = useCallback(
    ({
      expires_in: expiresIn,
      agent_name: agentName,
      name,
      ...agent
    }: ActiveAgent) => {
      setAgents(agents => ({
        ...agents,
        [agent.id]: {
          ...agent,
          email: '',
          name: agentName
            ? t('mcp_agent_of_person_named', { person: name, agent: agentName })
            : t('mcp_agent_of_person', { person: name }),
          isAgent: true,
          expiresAt: Date.now() + expiresIn,
        },
      }))
    },
    [t]
  )

  useSocketListener(socket, 'mcp:agent-active', addAgent)

  // The agents that were there before this page was opened
  useEffect(() => {
    if (!getMeta('ol-ExposedSettings')?.mcpEnabled) return
    const handleProjectJoined = () => {
      getJSON<{ agents: ActiveAgent[] }>(`/project/${projectId}/mcp-agents`)
        .then(({ agents }) => agents.forEach(addAgent))
        .catch(debugConsole.error)
    }
    eventEmitter.on('project:joined', handleProjectJoined)
    return () => {
      eventEmitter.off('project:joined', handleProjectJoined)
    }
  }, [addAgent, eventEmitter, projectId])

  useEffect(() => {
    const times = Object.values(agents).map(agent => agent.expiresAt)
    if (times.length === 0) return
    const timer = window.setTimeout(
      () => {
        const now = Date.now()
        setAgents(agents => omitBy(agents, agent => agent.expiresAt <= now))
      },
      Math.max(0, Math.min(...times) - Date.now()) + 10
    )
    return () => {
      window.clearTimeout(timer)
    }
  }, [agents])

  return agents
}
