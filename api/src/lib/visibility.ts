import type { AuthUser } from '../middleware/auth.js';

export type VisibleEntity = 'lead' | 'contact' | 'company' | 'opportunity' | 'activity';

/**
 * Single shared SQL visibility predicate used by EVERY query, search, count, Kanban, timeline, and relationship view.
 * Enforces module access + share_scope (PRIVATE | TEAM | ORG) + team_members (is_manager) + opportunity_team.
 */
export function visibleTo(
  user: AuthUser,
  entity: VisibleEntity,
  alias: string,
  addParam: (value: unknown) => string
): string {
  // Module-level deny before adding parameters
  if (user.role === 'marketing_user' && entity === 'opportunity') {
    return 'FALSE';
  }
  if (user.role === 'support_user' && (entity === 'lead' || entity === 'opportunity')) {
    return 'FALSE';
  }

  const orgParam = addParam(user.orgId);
  const orgFilter = `${alias}.org_id = ${orgParam} AND ${alias}.archived_at IS NULL`;

  if (user.role === 'marketing_user') {
    if (entity === 'activity') {
      return `${orgFilter} AND ${alias}.opportunity_id IS NULL`;
    }
    return orgFilter;
  }

  if (user.role === 'support_user') {
    if (entity === 'activity') {
      return `${orgFilter} AND ${alias}.opportunity_id IS NULL`;
    }
    return orgFilter;
  }

  const userParam = addParam(user.id);

  // crm_admin does NOT read hidden CRM records (only own)
  if (user.role === 'crm_admin') {
    return `${orgFilter} AND ${alias}.owner_id = ${userParam}`;
  }

  // sales_rep and sales_manager:
  // 1) owner_id = user.id
  // 2) share_scope = 'ORG'
  // 3) share_scope = 'TEAM' and user is a member of record's team
  // 4) share_scope = 'PRIVATE' and user is a manager of record's team (team_members.is_manager = true)
  // 5) opportunity_team collaborator (for opportunities and opportunity-linked activities)
  const teamClause = `
    (${alias}.share_scope = 'ORG')
    OR (${alias}.owner_id = ${userParam})
    OR (${alias}.share_scope = 'TEAM' AND ${alias}.team_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM team_members tm
      WHERE tm.org_id = ${alias}.org_id AND tm.team_id = ${alias}.team_id AND tm.user_id = ${userParam}
    ))
    OR (${alias}.share_scope = 'PRIVATE' AND ${alias}.team_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM team_members tm
      WHERE tm.org_id = ${alias}.org_id AND tm.team_id = ${alias}.team_id AND tm.user_id = ${userParam} AND tm.is_manager = true
    ))
  `;

  if (entity === 'opportunity') {
    return `${orgFilter} AND (${teamClause} OR EXISTS (
      SELECT 1 FROM opportunity_team ot
      WHERE ot.org_id = ${alias}.org_id AND ot.opportunity_id = ${alias}.id AND ot.user_id = ${userParam}
    ))`;
  }

  if (entity === 'activity') {
    return `${orgFilter} AND (${teamClause} OR (${alias}.opportunity_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM opportunity_team ot
      WHERE ot.org_id = ${alias}.org_id AND ot.opportunity_id = ${alias}.opportunity_id AND ot.user_id = ${userParam}
    )))`;
  }

  return `${orgFilter} AND (${teamClause})`;
}
