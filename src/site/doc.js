import '@fontsource-variable/ibm-plex-sans';
import '@fontsource/ibm-plex-mono/400.css';
import './site.css';
import { initConsent } from './consent.js';

// The cookie policy's "change preferences" button uses [data-consent-open], handled here.
initConsent();
