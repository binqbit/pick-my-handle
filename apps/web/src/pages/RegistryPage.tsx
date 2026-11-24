import { ComingSoon } from '../components/ComingSoon.js';

export function RegistryPage() {
  return (
    <ComingSoon
      emoji="🗂️"
      title="Accounts registry"
      description="Import and export your accounts (service, handle, URL, login, statuses). Exports contain only a password-manager reference — never secrets."
    />
  );
}
