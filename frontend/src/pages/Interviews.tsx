import { PageHead } from '../components/ui';
import { AssignedInterviewsPanel } from '../features/recruitment/AssignedInterviewsPanel';

export function Interviews() {
  return (
    <>
      <PageHead
        title="Interviews"

      />
      <AssignedInterviewsPanel />
    </>
  );
}
