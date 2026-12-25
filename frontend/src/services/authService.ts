// frontend/src/services/authService.ts
// Sign-in and user administration now run on the server; passwords are never compared in the browser.
import type { AppUser } from '../types';
import { api, errorMessage, setToken } from '../lib/api';

export async function loginUser(username: string, password: string): Promise<{ user: AppUser | null; error: string | null }> {
  try {
    const res = await api<{ token: string; user: AppUser }>('/api/auth/login', { body: { username, password } });
    setToken(res.token);
    return { user: res.user, error: null };
  } catch (err) {
    return { user: null, error: errorMessage(err) };
  }
}

export async function fetchCurrentUser(): Promise<AppUser> {
  return api<AppUser>('/api/auth/me');
}

export async function changePassword(currentPassword: string, newPassword: string): Promise<void> {
  const res = await api<{ token: string }>('/api/auth/change-password', {
    body: { current_password: currentPassword, new_password: newPassword }
  });
  setToken(res.token);
}

export interface AdminUser extends AppUser {
  failed_attempts?: number;
}

export async function fetchAllUsers(): Promise<AdminUser[]> {
  try {
    return await api<AdminUser[]>('/api/admin/users');
  } catch {
    return [];
  }
}

export async function createUser(username: string, password: string, role: 'Admin' | 'User'): Promise<{ success: boolean; error: string | null }> {
  try {
    await api('/api/admin/users', { body: { username, password, role } });
    return { success: true, error: null };
  } catch (err) {
    return { success: false, error: errorMessage(err) };
  }
}

async function userIdFor(usernameOrId: string): Promise<string | null> {
  const users = await fetchAllUsers();
  const u = users.find((x) => x.id === usernameOrId) || users.find((x) => x.username === usernameOrId);
  return u ? u.id : null;
}

export async function updateUserStatusDetailed(username: string, is_locked: boolean): Promise<{ ok: boolean; error?: string }> {
  try {
    const id = await userIdFor(username);
    if (!id) return { ok: false, error: 'User not found.' };
    await api(`/api/admin/users/${id}`, { method: 'PATCH', body: { is_locked } });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

export async function updateUserStatus(username: string, is_locked: boolean): Promise<boolean> {
  return (await updateUserStatusDetailed(username, is_locked)).ok;
}

export async function resetUserPasswordDetailed(username: string, newPassword: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const id = await userIdFor(username);
    if (!id) return { ok: false, error: 'User not found.' };
    await api(`/api/admin/users/${id}/reset-password`, { body: { new_password: newPassword } });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

export async function resetUserPassword(username: string, newPassword: string): Promise<boolean> {
  return (await resetUserPasswordDetailed(username, newPassword)).ok;
}
