import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import getMeta from '@/utils/meta'
import OLFormCheckbox from '@/shared/components/ol/ol-form-checkbox'
import OLFormControl from '@/shared/components/ol/ol-form-control'
import { McpAccess, McpPermission } from '../../../types/api'

const FILTER_FROM = 8

/** Everything is allowed until the user takes something away. */
export function useAccess() {
  const { permissions } = getMeta('ol-mcp')
  const [access, setAccess] = useState<McpAccess>({
    permissions,
    projectIds: null,
  })
  const reset = () => setAccess({ permissions, projectIds: null })
  return [access, setAccess, reset] as const
}

export function isComplete({ projectIds }: McpAccess) {
  return projectIds === null || projectIds.length > 0
}

type Props = {
  access: McpAccess
  onChange: (access: McpAccess) => void
  disabled?: boolean
}

/** Which projects an agent may use, and what it may do there. */
export default function AccessFields({ access, onChange, disabled }: Props) {
  const { t } = useTranslation()
  const { projects, permissions } = getMeta('ol-mcp')
  const [filter, setFilter] = useState('')
  const [selected, setSelected] = useState<string[]>(access.projectIds ?? [])

  const labels: Record<McpPermission, string> = {
    write: t('mcp_permission_write'),
    create: t('mcp_permission_create'),
    share: t('mcp_permission_share'),
  }
  const descriptions: Record<McpPermission, string> = {
    write: t('mcp_permission_write_info'),
    create: t('mcp_permission_create_info'),
    share: t('mcp_permission_share_info'),
  }

  const select = (projectIds: string[]) => {
    setSelected(projectIds)
    onChange({ ...access, projectIds })
  }

  const shown = projects.filter(project =>
    project.name.toLocaleLowerCase().includes(filter.toLocaleLowerCase())
  )

  return (
    <>
      <fieldset disabled={disabled} className="mb-4">
        <legend className="h5">{t('mcp_which_projects')}</legend>
        <OLFormCheckbox
          type="radio"
          name="mcp-projects"
          id="mcp-projects-all"
          label={t('mcp_all_projects')}
          description={t('mcp_all_projects_info')}
          checked={access.projectIds === null}
          onChange={() => onChange({ ...access, projectIds: null })}
        />
        <OLFormCheckbox
          type="radio"
          name="mcp-projects"
          id="mcp-projects-selected"
          label={t('mcp_selected_projects')}
          checked={access.projectIds !== null}
          onChange={() => select(selected)}
        />
        {access.projectIds !== null && (
          <div className="ms-4 mb-2">
            {projects.length >= FILTER_FROM && (
              <OLFormControl
                type="search"
                className="mb-2"
                aria-label={t('mcp_filter_projects')}
                placeholder={t('mcp_filter_projects')}
                value={filter}
                onChange={event => setFilter(event.target.value)}
              />
            )}
            <div style={{ maxHeight: 240, overflowY: 'auto' }}>
              {shown.map(({ id, name }) => (
                <OLFormCheckbox
                  key={id}
                  id={`mcp-project-${id}`}
                  label={name}
                  checked={selected.includes(id)}
                  onChange={() =>
                    select(
                      selected.includes(id)
                        ? selected.filter(other => other !== id)
                        : [...selected, id]
                    )
                  }
                />
              ))}
              {projects.length === 0 && (
                <p className="small">{t('mcp_no_projects')}</p>
              )}
            </div>
          </div>
        )}
      </fieldset>

      <fieldset disabled={disabled} className="mb-4">
        <legend className="h5">{t('mcp_what_is_allowed')}</legend>
        <p className="small">{t('mcp_always_allowed')}</p>
        {permissions.map(permission => (
          <div key={permission} className="mb-2">
            <OLFormCheckbox
              id={`mcp-permission-${permission}`}
              label={labels[permission]}
              aria-describedby={`mcp-permission-${permission}-info`}
              checked={access.permissions.includes(permission)}
              onChange={event =>
                onChange({
                  ...access,
                  permissions: event.target.checked
                    ? [...access.permissions, permission]
                    : access.permissions.filter(other => other !== permission),
                })
              }
            />
            <div
              id={`mcp-permission-${permission}-info`}
              className="small ms-4"
            >
              {descriptions[permission]}
            </div>
          </div>
        ))}
      </fieldset>
    </>
  )
}
