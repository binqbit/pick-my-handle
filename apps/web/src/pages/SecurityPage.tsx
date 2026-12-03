import { StageHeader } from '../ui/StageHeader.js';
import { StageEmpty } from '../ui/StageEmpty.js';

/** Security stage: a minimal "coming soon" placeholder. Hue comes from `data-stage`. */
export function SecurityPage() {
  return (
    <div className="security-stage">
      <StageHeader stage="security" title="Security" />
      <StageEmpty
        variant="soon"
        stage="security"
        title="Security recommendations"
        text="Per-account guidance for two-factor authentication and account recovery. One of the three independent statuses tracked per account."
      />
    </div>
  );
}
