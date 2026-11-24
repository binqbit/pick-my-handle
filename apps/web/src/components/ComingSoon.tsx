interface ComingSoonProps {
  title: string;
  description: string;
  emoji?: string;
}

/** Placeholder for pages/features that are planned but not yet implemented. */
export function ComingSoon({ title, description, emoji = '🕸️' }: ComingSoonProps) {
  return (
    <div className="pmh-soon">
      <span className="emoji">{emoji}</span>
      <h2>{title}</h2>
      <p>{description}</p>
      <span className="tag">Coming soon</span>
    </div>
  );
}
