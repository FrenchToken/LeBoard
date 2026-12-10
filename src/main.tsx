import { setBoardSettings } from '../shared/board-settings';
import { applyLearningDisplay } from './lib/learningDisplay';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { applyTheme, readThemePreference } from './lib/theme';
import { applyLocale, readLocale } from './i18n/locale';
import { loadLocaleMessages } from './i18n';
import { applyObserverParam, isObserver, startUiTelemetry } from './lib/uiTelemetry';
import { startClientReliability } from './lib/clientReliability';
import { initializeColumns } from './lib/columns';
import { displayPreferences } from './lib/displayPreferences';
import { authStore } from './lib/auth';
import './styles/system/tokens.css';
import './styles/auth-gate.css';
import './styles/app.css';
import './styles/attention.css';
import './styles/chats.css';
import './styles/companion.css';
import './styles/chat-thread.css';
import './styles/terminal.css';
import './styles/personal.css';
import './styles/artifacts.css';
import './styles/documents.css';
import './styles/work.css';
import './styles/kickoff.css';
import './styles/plan.css';
import './styles/native-chat.css';
import './styles/t3-timeline.css';
import './styles/aids.css';
import './styles/main-agents.css';
import './styles/simple.css';
import './styles/question-card.css';
import './styles/decision-card.css';
import './styles/review-card.css';
import './styles/source-peek.css';
import './styles/card-ref.css';
import './styles/columns.css';
import './styles/page-notes.css';
import './styles/note-outbox.css';

import './styles/system/components.css';
import './styles/system/shell.css';
import './styles/system/pages.css';
import { applyShape, readShape } from './lib/display';
import { installUiSoundListeners } from './lib/uiSound';

// Establish observer mode and visual attributes immediately before awaiting network boot.
applyObserverParam();
const initialLocale = readLocale();
applyTheme(readThemePreference());
applyLocale(initialLocale);

const [settingsResponse] = await Promise.all([
  fetch('/api/display-settings'),
  displayPreferences.hydrate().catch(() => undefined),
  authStore.hydrate().catch(() => undefined),
  loadLocaleMessages(initialLocale),
]);
if (!settingsResponse.ok) throw new Error('Board display settings could not be loaded.');
const settings = await settingsResponse.json();
setBoardSettings(settings);
applyLearningDisplay(settings);

// Server choices win before any page reads its saved view.
applyShape(readShape());

initializeColumns();
startClientReliability();

startUiTelemetry();
installUiSoundListeners();
// A simulated user sees that it cannot change anything.
if (isObserver()) document.documentElement.dataset.observer = '1';

const root = document.getElementById('root');
if (!root) throw new Error('#root element not found.');
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
