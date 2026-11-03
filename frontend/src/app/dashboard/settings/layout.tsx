import SettingsNavigation from './SettingsNavigation';

export default function SettingsLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="page-container settings-page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Administration</p>
          <h1>Settings</h1>
          <p className="page-subtitle">Manage client access and review account activity.</p>
        </div>
      </header>
      <SettingsNavigation />
      {children}
    </div>
  );
}
