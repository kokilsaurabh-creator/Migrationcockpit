// frontend/src/services/sapAdminService.ts
// SAP tenant settings are stored on the server with passwords encrypted. Passwords are never sent back.
import type { SAPProjectConfig, ProjectConfigCreatePayload, TestConnectionPayload, TestConnectionResult } from '../types';
import { api, enc, errorMessage } from '../lib/api';

const MASK = '••••••••';
const real = (pw?: string | null) => (pw && pw !== MASK ? pw : undefined);

export async function fetchSAPProjects(): Promise<SAPProjectConfig[]> {
  return api<SAPProjectConfig[]>('/api/admin/sap-tenants');
}

export async function saveSAPProject(payload: ProjectConfigCreatePayload): Promise<SAPProjectConfig> {
  return api<SAPProjectConfig>('/api/admin/sap-tenants', {
    method: 'PUT',
    body: {
      project_name: payload.project_name,
      project_id: payload.project_id,
      base_url: payload.base_url,
      bp_comm_user: payload.bp_comm_user,
      bp_password: real(payload.bp_password),
      material_comm_user: payload.material_comm_user,
      material_password: real(payload.material_password),
      custom_pan_endpoint: payload.custom_pan_endpoint || null,
      pan_comm_user: payload.pan_comm_user || null,
      pan_password: real(payload.pan_password)
    }
  });
}

export async function deleteSAPProject(projectName: string): Promise<void> {
  await api(`/api/admin/sap-tenants/${enc(projectName)}`, { method: 'DELETE' });
}

export async function testSAPConnection(payload: TestConnectionPayload & { project_name?: string }): Promise<TestConnectionResult> {
  try {
    return await api<TestConnectionResult>('/api/admin/sap-tenants/test', {
      body: {
        project_name: payload.project_name,
        project_id: payload.project_id,
        service_type: payload.service_type,
        base_url: payload.base_url || undefined,
        comm_user: payload.comm_user || undefined,
        password: real(payload.password),
        custom_pan_endpoint: payload.custom_pan_endpoint || undefined
      }
    });
  } catch (err) {
    return { success: false, service_type: payload.service_type, message: errorMessage(err), status_code: 0 };
  }
}
