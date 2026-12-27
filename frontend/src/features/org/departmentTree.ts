import type { DepartmentOut } from '../../services/api/org';

export interface DepartmentNode {
  readonly department: DepartmentOut;
  readonly children: readonly DepartmentNode[];
}

/** Nests a branch's departments; one whose parent is not in the list is shown at the top. */
export function buildDepartmentTree(departments: readonly DepartmentOut[]): DepartmentNode[] {
  const ids = new Set(departments.map((d) => d.department_id));
  const nodesUnder = (parentId: string | null): DepartmentNode[] =>
    departments
      .filter((d) => {
        const parent = d.parent_department_id;
        return parentId === null ? parent === null || !ids.has(parent) : parent === parentId;
      })
      .map((department) => ({ department, children: nodesUnder(department.department_id) }));
  return nodesUnder(null);
}

/** Departments that may become the parent: not the department itself and nothing below it. */
export function possibleParents(
  departments: readonly DepartmentOut[],
  movingId: string,
): DepartmentOut[] {
  const blocked = new Set([movingId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const d of departments) {
      const parent = d.parent_department_id;
      if (parent !== null && blocked.has(parent) && !blocked.has(d.department_id)) {
        blocked.add(d.department_id);
        grew = true;
      }
    }
  }
  return departments.filter((d) => !blocked.has(d.department_id));
}
