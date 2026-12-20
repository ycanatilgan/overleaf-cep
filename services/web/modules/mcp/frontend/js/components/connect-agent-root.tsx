import { useTranslation } from 'react-i18next'
import getMeta from '@/utils/meta'
import useWaitForI18n from '@/shared/hooks/use-wait-for-i18n'
import Notification from '@/shared/components/notification'
import OLCol from '@/shared/components/ol/ol-col'
import OLPageContentCard from '@/shared/components/ol/ol-page-content-card'
import OLRow from '@/shared/components/ol/ol-row'
import AuthorizeAgent from './authorize-agent'
import ManageAgents from './manage-agents'

export default function ConnectAgentRoot() {
  const { isReady } = useWaitForI18n()
  if (!isReady) {
    return null
  }
  return (
    <div className="container">
      <OLRow>
        <OLCol lg={{ span: 8, offset: 2 }}>
          <OLPageContentCard>
            <Content />
          </OLPageContentCard>
        </OLCol>
      </OLRow>
    </div>
  )
}

function Content() {
  const { t } = useTranslation()
  const { request, client, invalidRequest } = getMeta('ol-mcp')

  if (invalidRequest) {
    return (
      <>
        <h1 className="h3">{t('mcp_connect_agent')}</h1>
        <Notification type="error" content={t('mcp_invalid_request')} />
      </>
    )
  }
  if (request && client) {
    return <AuthorizeAgent request={request} client={client} />
  }
  return <ManageAgents />
}
