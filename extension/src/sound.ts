/// Runs in a hidden document: a service worker cannot play sound. The worker closes it when the message arrives.
import { chime } from './chime.ts';

void chime().catch(() => 'failed').then((chimed) => chrome.runtime.sendMessage({ chimed })).catch(() => {});
