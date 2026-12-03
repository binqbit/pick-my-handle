import { StageHeader } from '../ui/StageHeader.js';
import { StageEmpty } from '../ui/StageEmpty.js';

/** Brand stage: a minimal "coming soon" placeholder. Hue comes from `data-stage`. */
export function BrandPage() {
  return (
    <div className="brand-stage">
      <StageHeader stage="brand" title="Brand" />
      <StageEmpty
        variant="soon"
        stage="brand"
        title="Brand setup"
        text="Dress up each claimed account: add a custom or generated avatar (previewed before it's used), a description, and links. One of the three independent per-account statuses."
      />
    </div>
  );
}
