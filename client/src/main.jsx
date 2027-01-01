import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App';
import { AuthProvider } from './auth/AuthContext';
import { ThemeProvider } from './branding/theme/ThemeProvider';
import { RouteAnnouncer } from './components/RouteAnnouncer';
import './branding/theme/global.css';
import './branding/theme/refinements.css';
import './branding/theme/auth-recovery.css';
import './branding/theme/learner-records.css';
import './branding/theme/premium-controls.css';
import './branding/theme/course-import.css';
import './branding/theme/time.css';

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ThemeProvider>
      <BrowserRouter>
        <RouteAnnouncer />
        <AuthProvider><App /></AuthProvider>
      </BrowserRouter>
    </ThemeProvider>
  </React.StrictMode>,
);
