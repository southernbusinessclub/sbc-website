/** A row of officer_positions: a role with a stable key and a renameable title. */
export interface OfficerRole {
  key: string;
  title: string;
  reports_to: string | null;
  leads: boolean;
  sort: number;
}

function joinTitles(titles: string[]): string {
  if (titles.length <= 2) return titles.join(" and ");
  return `${titles.slice(0, -1).join(", ")} and ${titles[titles.length - 1]}`;
}

/**
 * A role's full name where two can share a title, matching the database's
 * officer_position_name(): "Vice President (oversees Treasurer and Marketing Director)".
 */
export function roleName(role: OfficerRole, roles: OfficerRole[]): string {
  const reports = roles
    .filter((r) => r.reports_to === role.key)
    .sort((a, b) => a.sort - b.sort || a.title.localeCompare(b.title))
    .map((r) => r.title);
  return reports.length ? `${role.title} (oversees ${joinTitles(reports)})` : role.title;
}

export function sortRoles(roles: OfficerRole[]): OfficerRole[] {
  return [...roles].sort((a, b) => a.sort - b.sort || a.title.localeCompare(b.title));
}
