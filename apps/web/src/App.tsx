import { AppLayout, PageHeader } from './components';

// Placeholder home until sign-in (M1-6) provides the session, tenant and real navigation.
export function App() {
  return (
    <AppLayout navItems={[{ label: 'Home', href: '/', active: true }]}>
      <PageHeader
        title="MachineCare"
        description="Sign-in arrives in milestone M1 (task M1-6). Until then this page only shows the layout."
      />
    </AppLayout>
  );
}
