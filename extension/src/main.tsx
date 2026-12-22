import '@fontsource-variable/alexandria';
import '@fontsource/ibm-plex-sans-arabic/400.css';
import '@fontsource/ibm-plex-sans-arabic/500.css';
import '@fontsource/ibm-plex-sans-arabic/600.css';
import './styles.css';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { loadContacts } from './contacts.ts';
import { loadDecisions } from './decisions.ts';
import { loadPrefs } from './i18n.ts';

function Root() {
  // A plain re-render applies a new language; remounting would discard a message being written.
  const [, refresh] = useState(0);
  return <App onPrefs={() => refresh((n) => n + 1)} />;
}
await Promise.all([loadPrefs(), loadContacts(), loadDecisions()]);
createRoot(document.getElementById('root')!).render(<Root />);
