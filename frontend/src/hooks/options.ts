import { useGet } from './data';
import type { EmployeeOption } from '../types';
export type EmpOpt = EmployeeOption;
export function useEmployeeOptions(enabled = true) {
  const q = useGet<{ items: EmpOpt[] }>(enabled ? '/employees/options' : null);
  const items = q.data?.items || [];
  return { items, opts: (blank?: string) => [...(blank !== undefined ? [['', blank] as [string, string]] : []), ...items.map((e) => [e.id, `${e.name} (${e.code})`] as [string, string])] };
}
export function useWorkLocationOptions(enabled = true) {
  const q = useGet<{ items: any[] }>(enabled ? '/work-locations' : null);
  const items = q.data?.items || [];
  return {
    items,
    opts: (blank?: string) => [
      ...(blank !== undefined ? [['', blank] as [string, string]] : []),
      ...items.map((w) => [w.id, `${w.name}${w.active === false ? ' (Inactive)' : ''}`] as [string, string]),
    ],
  };
}
export function useSettings() {
  return useGet<any>('/admin/settings');
}
export function useStorage() {
  const q = useGet<{ enabled: boolean; maxBytes: number; types: Record<string, string[]> }>('/files/status');
  return q.data;
}
