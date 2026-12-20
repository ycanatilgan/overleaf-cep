import { useTranslation } from 'react-i18next'
import OLButton from '@/shared/components/ol/ol-button'

/** The entry in the account settings. */
export default function McpSettingsWidget() {
  const { t } = useTranslation()
  return (
    <div className="d-flex justify-content-between align-items-center gap-3 p-3">
      <p className="mb-0">{t('mcp_connect_agent_info')}</p>
      <OLButton variant="secondary" href="/user/mcp" className="text-nowrap">
        {t('mcp_manage_agents')}
      </OLButton>
    </div>
  )
}
