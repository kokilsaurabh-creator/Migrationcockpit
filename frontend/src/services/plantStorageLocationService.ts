// frontend/src/services/plantStorageLocationService.ts
import { api, enc, errorMessage, ws } from '../lib/api';

export interface PlantSLocMapping {
  id?: string;
  project_name: string;
  plant_code: string;
  storage_location_code: string;
  created_at?: string;
}

/** All Plant to Storage Location mappings of a project, for XML generation (no longer capped at 1,000 rows). */
export async function fetchPlantSLocMappings(projectName: string): Promise<PlantSLocMapping[]> {
  if (!projectName) return [];
  return api<PlantSLocMapping[]>(`${ws(projectName, 'Material Master')}/storage-locations`);
}

/** Admin list (any project). */
export async function fetchPlantSLocMappingsAdmin(projectName: string): Promise<PlantSLocMapping[]> {
  if (!projectName) return [];
  try {
    return await api<PlantSLocMapping[]>(`/api/admin/storage-locations?project=${enc(projectName)}`);
  } catch (err) {
    console.error('Error fetching Plant-SLoc mappings:', err);
    return [];
  }
}

export async function uploadPlantSLocMappingsBatch(
  projectName: string,
  items: { plant_code: string; storage_location_code: string }[]
): Promise<{ addedCount: number; error?: string }> {
  if (!projectName || items.length === 0) return { addedCount: 0 };
  try {
    const res = await api<{ added: number }>('/api/admin/storage-locations', {
      body: { project_name: projectName, rows: items },
      compress: true
    });
    return { addedCount: res.added };
  } catch (err) {
    return { addedCount: 0, error: errorMessage(err) };
  }
}

export async function deletePlantSLocMapping(id: string): Promise<boolean> {
  try {
    await api(`/api/admin/storage-locations/${enc(String(id))}`, { method: 'DELETE' });
    return true;
  } catch {
    return false;
  }
}

export async function clearProjectPlantSLocMappings(projectName: string): Promise<boolean> {
  try {
    await api(`/api/admin/storage-locations?project=${enc(projectName)}`, { method: 'DELETE' });
    return true;
  } catch {
    return false;
  }
}

function download(content: string, filename: string) {
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.setAttribute('href', url);
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function downloadPlantSLocCsvTemplate(): void {
  download('Plant Code,Storage Location Code\n1000,0001\n1000,0002\n2000,0001\n2000,0002\n',
    'Plant_Storage_Location_Mapping_Template.csv');
}

export function exportPlantSLocMappingsCsv(projectName: string, items: PlantSLocMapping[]): void {
  const q = (v: string) => `"${String(v || '').replace(/"/g, '""')}"`;
  let csv = 'Plant Code,Storage Location Code,Created At\n';
  items.forEach((i) => (csv += `${q(i.plant_code)},${q(i.storage_location_code)},${q(i.created_at || '')}\n`));
  download(csv, `${projectName}_Plant_Storage_Location_Mappings.csv`);
}
