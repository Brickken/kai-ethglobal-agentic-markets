import { DashboardPanels, Details } from '../dashboard/DashboardPanels';
import { DashboardShell } from '../dashboard/DashboardShell';

export default function Home() {
  return (
    <DashboardShell>
      <DashboardPanels
        overview={<Details rows={[{ label: 'Agent service', value: 'Not connected' }]} />}
        mandate={<p>Connect an agent deployment to load the confirmed mandate.</p>}
      />
    </DashboardShell>
  );
}
