import AuthorizationManager from '../../../../app/src/Features/Authorization/AuthorizationManager.mjs'
import PrivilegeLevels from '../../../../app/src/Features/Authorization/PrivilegeLevels.mjs'
import CollaboratorsGetter from '../../../../app/src/Features/Collaborators/CollaboratorsGetter.mjs'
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

function requirePermission(grant, permission, message) {
  if (!grant.permissions.has(permission)) throw new McpToolError(message)
}

function requireWritePermission(grant) {
  requirePermission(
    grant,
    'write',
    'This connection is read-only: the user did not allow it to edit projects.'
  )
}

function requireOwnerLevel(level) {
  if (level !== PrivilegeLevels.OWNER) {
    throw new McpToolError('Only the owner of the project can do this.')
  }
}

/** Throws unless text may be changed. Reviewers may only suggest. */
export async function getWriteLevel(grant, projectId) {
  const level = await getProjectLevel(grant, projectId)
  requireWritePermission(grant)
  if (level === PrivilegeLevels.READ_ONLY) {
    throw new McpToolError('The user can only view this project, not edit it.')
  }
  return level
}

/** Throws unless files and settings may be changed: not for reviewers. */
export async function requireEditor(grant, projectId) {
  const level = await getWriteLevel(grant, projectId)
  if (level === PrivilegeLevels.REVIEW) {
    throw new McpToolError(
      'The user is a reviewer in this project: they can comment and suggest changes to the text, but not change files or settings.'
    )
  }
}

export async function requireOwner(grant, projectId) {
  requireOwnerLevel(await getWriteLevel(grant, projectId))
}

/** Throws unless the project may be shared with others. */
export async function requireSharing(grant, projectId) {
  const level = await getProjectLevel(grant, projectId)
  requirePermission(
    grant,
    'share',
    'The user did not allow this connection to share projects.'
  )
  requireOwnerLevel(level)
}

/**
 * The level of a user who may see the people and comments in a project. As in
 * the editor, somebody who only has a view link and was not invited may not.
 */
export async function getMemberLevel(grant, projectId) {
  const level = await getProjectLevel(grant, projectId)
  if (
    level === PrivilegeLevels.READ_ONLY &&
    AuthorizationManager.isRestrictedUser(
      grant.userId,
      level,
      await CollaboratorsGetter.promises.userIsTokenMember(
        grant.userId,
        projectId
      ),
      await CollaboratorsGetter.promises.isUserInvitedMemberOfProject(
        grant.userId,
        projectId
      )
    )
  ) {
    throw new McpToolError(
      'The user opened this project with a view link, which does not include its members and comments.'
    )
  }
  return level
}

/** Every member may comment, as in the editor, if the token allows writing. */
export async function getCommentLevel(grant, projectId) {
  const level = await getMemberLevel(grant, projectId)
  requireWritePermission(grant)
  return level
}
