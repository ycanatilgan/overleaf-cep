import AuthorizationManager from '../../../../app/src/Features/Authorization/AuthorizationManager.mjs'
import PrivilegeLevels from '../../../../app/src/Features/Authorization/PrivilegeLevels.mjs'
import Errors from '../../../../app/src/Features/Errors/Errors.js'
import { McpToolError } from './McpErrors.mjs'

/**
 * The user's level on a project: members only, so no site-admin shortcut and
 * no legacy public access. One message for "does not exist", "not a member"
 * and "not covered by the token", so that project ids cannot be probed.
 */
export async function getProjectLevel(grant, projectId) {
  const noAccess = () =>
    new McpToolError(
      'Project not found, or this connection has no access to it. Use list_projects to see the available projects.'
    )
  if (grant.projectIds && !grant.projectIds.has(projectId)) throw noAccess()
  let level
  try {
    level = await AuthorizationManager.promises.getPrivilegeLevelForProject(
      grant.userId,
      projectId,
      null,
      { ignoreSiteAdmin: true, ignorePublicAccess: true }
    )
  } catch (err) {
    if (err instanceof Errors.NotFoundError) throw noAccess()
    throw err
  }
  if (!level || level === PrivilegeLevels.NONE) throw noAccess()
  return level
}

/** Throws unless content may be changed. Reviewers may only suggest. */
export async function getWriteLevel(grant, projectId) {
  const level = await getProjectLevel(grant, projectId)
  if (!grant.permissions.has('write')) {
    throw new McpToolError(
      'This connection is read-only: the user did not allow it to edit projects.'
    )
  }
  if (level === PrivilegeLevels.READ_ONLY) {
    throw new McpToolError('The user can only view this project, not edit it.')
  }
  return level
}
