import '@fontsource-variable/alexandria';
import '@fontsource/ibm-plex-sans-arabic/400.css';
import '@fontsource/ibm-plex-sans-arabic/500.css';
import '@fontsource/ibm-plex-sans-arabic/600.css';
import './styles.css';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { App, type View } from './App.tsx';
import { loadContacts } from './contacts.ts';
import { loadDecisions } from './decisions.ts';
import { watchFresh } from './fresh.ts';
import { loadPrefs } from './i18n.ts';

function Root() {
  // A plain re-render applies a new language; remounting would discard a message being written.
  const [, refresh] = useState(0);
  return <App resume={resume} onPrefs={() => refresh((n) => n + 1)} />;
}
await Promise.all([loadPrefs(), loadContacts(), loadDecisions()]);
void watchFresh();
// Set when an update reloaded the app: carry on exactly where the user was.
const resume = location.hash === '#resume' ? (await chrome.storage.local.get<{ view?: View }>('view')).view : undefined;
if (location.hash) history.replaceState(null, '', location.pathname);
createRoot(document.getElementById('root')!).render(<Root />);
