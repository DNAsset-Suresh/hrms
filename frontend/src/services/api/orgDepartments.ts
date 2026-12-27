import { patch, post } from '../api';
import type { DepartmentOut, TeamOut } from './org';
import { toQueryString } from './queryString';

export interface DepartmentUpdate {
  readonly department_name?: string;
  readonly parent_department_id?: string | null;
}

export const departmentsPath = (params: {
  readonly company_id?: string;
  readonly branch_id?: string;
}): string => `/org/departments${toQueryString({ ...params, limit: 200 })}`;

export const teamsPath = (params: { readonly company_id?: string }): string =>
  `/org/teams${toQueryString({ ...params, limit: 200 })}`;

export const updateDepartment = (id: string, payload: DepartmentUpdate): Promise<DepartmentOut> =>
  patch<DepartmentOut>(`/org/departments/${id}`, payload);

export const closeDepartment = (id: string): Promise<DepartmentOut> =>
  post<DepartmentOut>(`/org/departments/${id}/close`);

export const renameTeam = (id: string, teamName: string): Promise<TeamOut> =>
  patch<TeamOut>(`/org/teams/${id}`, { team_name: teamName });

export const closeTeam = (id: string): Promise<TeamOut> => post<TeamOut>(`/org/teams/${id}/close`);
