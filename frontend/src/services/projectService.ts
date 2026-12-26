// frontend/src/services/projectService.ts
// Projects, access and admin locks come from the server, which also enforces them.
import { MasterType, MigrationProject, UserPermission } from '../types';
import { api, enc, errorMessage, ws } from '../lib/api';

export const MASTERS: MasterType[] = ['Material Master', 'Vendor Master', 'Customer Master', 'BOM Master', 'Routing Master', 'Production Version'];
export const LOCK_EVENT = 'project_lock_updated';

export interface ProjectEntry {
  project_name: string;
  masters: MasterType[];
  locks: Record<string, boolean>;
}

// In-memory lock cache so screens can read lock state synchronously after a refresh.
// It is only a display hint: the server refuses changes to locked projects regardless.
const lockCache: Record<string, Record<string, boolean>> = {};

function cacheLocks(entries: { project_name: string; locks: Record<string, boolean> }[]) {
  entries.forEach((e) => {
    const k = e.project_name.trim();
    lockCache[k] = { ...(lockCache[k] || {}), ...e.locks };
  });
}

function notifyLocks() {
  try {
    window.dispatchEvent(new Event(LOCK_EVENT));
  } catch {
    /* ignore */
  }
}

export async function fetchProjectEntries(): Promise<ProjectEntry[]> {
  const entries = await api<ProjectEntry[]>('/api/projects');
  cacheLocks(entries);
  return entries;
}

export async function fetchProjects(): Promise<MigrationProject[]> {
  try {
    const entries = await fetchProjectEntries();
    return entries.flatMap((e) => e.masters.map((m) => ({ project_name: e.project_name, master_type: m })));
  } catch {
    return [];
  }
}

// userId and role are kept for compatibility; the server works them out from the session.
export async function fetchProjectsAndModulesForUser(_userId?: string, _role?: string): Promise<{
  projects: string[];
  allowedMastersMap: Record<string, MasterType[]>;
}> {
  const projects: string[] = [];
  const allowedMastersMap: Record<string, MasterType[]> = {};
  try {
    for (const e of await fetchProjectEntries()) {
      projects.push(e.project_name);
      allowedMastersMap[e.project_name] = e.masters;
    }
  } catch (err) {
    console.error('Error fetching projects:', err);
  }
  return { projects, allowedMastersMap };
}

export async function createProject(projectName: string, masterType: MasterType): Promise<{ success: boolean; error: string | null }> {
  try {
    await api('/api/projects', { body: { project_name: projectName, master_type: masterType } });
    return { success: true, error: null };
  } catch (err) {
    return { success: false, error: errorMessage(err) };
  }
}

export async function fetchAllPermissions(): Promise<{
  permissions: UserPermission[];
  userMap: Record<string, string>;
}> {
  const [perms, users] = await Promise.all([
    api<(UserPermission & { username: string })[]>('/api/admin/permissions'),
    api<{ id: string; username: string; role: string }[]>('/api/admin/users')
  ]);
  const userMap: Record<string, string> = {};
  users.filter((u) => u.role === 'User').forEach((u) => (userMap[u.id] = u.username));
  return { permissions: perms, userMap };
}

export async function grantUserPermissions(userId: string, projects: string[], modules: MasterType[]): Promise<number> {
  try {
    const res = await api<{ granted: number }>('/api/admin/permissions', {
      body: { user_id: userId, projects, masters: modules }
    });
    return res.granted;
  } catch (err) {
    console.error('Error granting permissions:', err);
    return 0;
  }
}

export async function revokePermission(permissionId: string): Promise<boolean> {
  try {
    await api(`/api/admin/permissions/${enc(permissionId)}`, { method: 'DELETE' });
    return true;
  } catch {
    return false;
  }
}

export function isProjectMasterLocked(projectName: string, masterType: MasterType): boolean {
  if (!projectName || !masterType) return false;
  return Boolean(lockCache[projectName.trim()]?.[masterType]);
}

export async function isProjectMasterLockedAsync(projectName: string, masterType: MasterType): Promise<boolean> {
  if (!projectName || !masterType) return false;
  try {
    const { locked } = await api<{ locked: boolean }>(`${ws(projectName, masterType)}/state`);
    const k = projectName.trim();
    lockCache[k] = { ...(lockCache[k] || {}), [masterType]: locked };
    return locked;
  } catch {
    return isProjectMasterLocked(projectName, masterType);
  }
}

export function isProjectLocked(projectName: string, masterType?: MasterType): boolean {
  if (!projectName) return false;
  if (masterType) return isProjectMasterLocked(projectName, masterType);
  return MASTERS.some((m) => isProjectMasterLocked(projectName, m));
}

export async function fetchProjectMasterLockStatuses(): Promise<Record<string, Record<string, boolean>>> {
  try {
    cacheLocks(await api<ProjectEntry[]>('/api/admin/projects'));
  } catch {
    // not an admin: refresh what this user can see
    try {
      await fetchProjectEntries();
    } catch {
      /* offline */
    }
  }
  return JSON.parse(JSON.stringify(lockCache));
}

export async function fetchProjectLockStatuses(): Promise<Record<string, boolean>> {
  const all = await fetchProjectMasterLockStatuses();
  const out: Record<string, boolean> = {};
  Object.keys(all).forEach((p) => (out[p] = Object.values(all[p]).some(Boolean)));
  return out;
}

export async function setProjectMasterLockStatus(projectName: string, masterType: MasterType, locked: boolean): Promise<boolean> {
  try {
    const k = projectName.trim();
    await api('/api/admin/locks', { body: { project_name: k, master_type: masterType, locked } });
    lockCache[k] = { ...(lockCache[k] || {}), [masterType]: locked };
    notifyLocks();
    return true;
  } catch (err) {
    console.warn('Error setting lock:', err);
    return false;
  }
}

export async function setProjectLockStatus(projectName: string, locked: boolean): Promise<boolean> {
  try {
    const k = projectName.trim();
    await api('/api/admin/locks', { body: { project_name: k, locked } });
    lockCache[k] = Object.fromEntries(MASTERS.map((m) => [m, locked]));
    notifyLocks();
    return true;
  } catch {
    return false;
  }
}

export async function fetchProjectCounts(projectName: string): Promise<Record<string, number>> {
  return api(`/api/admin/projects/${enc(projectName)}/counts`);
}

export async function deleteProject(projectName: string): Promise<{ success: boolean; error: string | null }> {
  try {
    const clean = projectName.trim();
    await api(`/api/admin/projects/${enc(clean)}`, { method: 'DELETE', body: { confirm: clean } });
    delete lockCache[clean];
    return { success: true, error: null };
  } catch (err) {
    return { success: false, error: errorMessage(err) };
  }
}
