import type { PersonalRole } from '../../shared/personal-agents';
import { Redirect, paths } from '../router';
import { roleEntryId } from '../lib/personalAgents';

/*
 * `/roles/coach`, `/roles/tutor`: earlier addresses of a role's chat. They lead to the role's main-agent page
 * (replaced, not stacked; `#reply` kept), which follows the role to the conversation the server binds it to now.
 * An old `?segment=` is dropped. Opening it reads; it never starts anything.
 */
export function RoleView({ role }: { role: PersonalRole; segment: string | null }) {
  return <Redirect to={`${paths.mainAgent(roleEntryId(role))}${window.location.hash}`} />;
}
