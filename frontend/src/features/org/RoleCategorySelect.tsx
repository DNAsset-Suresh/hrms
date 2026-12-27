import type { RoleCategory } from '../../services/api/org';

const CATEGORIES: readonly (readonly [RoleCategory, string])[] = [
  ['GOVERNANCE', 'Governance'],
  ['EXECUTIVE', 'Executive'],
  ['CORPORATE_ADMIN', 'Corporate Admin'],
  ['DEPARTMENT_HIERARCHY', 'Department Hierarchy'],
  ['BRANCH_LEADERSHIP', 'Branch Leadership'],
  ['BRANCH_FUNCTIONAL', 'Branch Functional'],
  ['BRANCH_WORKFORCE', 'Branch Workforce'],
];

export function RoleCategorySelect({
  id,
  value,
  onChange,
}: {
  readonly id: string;
  readonly value: RoleCategory;
  readonly onChange: (next: RoleCategory) => void;
}) {
  return (
    <div className="fld full">
      <label htmlFor={id}>Role category</label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value as RoleCategory)}>
        {CATEGORIES.map(([code, label]) => (
          <option key={code} value={code}>{label}</option>
        ))}
      </select>
    </div>
  );
}
