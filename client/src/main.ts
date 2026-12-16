// First: an older install's links and settings, before the app reads the address or the settings.
import './app/older/start';
import { isDevMode } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { App } from './app/app';
import { appConfig } from './app/app.config';

bootstrapApplication(App, appConfig).catch((err) => console.error(err));

// Lets the browser install the app (see public/sw.js). Browsers allow a service worker only on a
// secure context (https, or http://127.0.0.1 and localhost); elsewhere, such as plain http to a
// Tailscale address, the app simply runs without one.
if ('serviceWorker' in navigator && window.isSecureContext && !isDevMode()) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch((err: unknown) => console.warn('No service worker:', err));
  });
}
