import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { ToastProvider } from './components/Toast';
import { EpisodeStudioPage } from './pages/EpisodeStudioPage';
import { HomeStagePage } from './pages/HomeStagePage';

export const App: React.FC = () => {
  return (
    <ToastProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<HomeStagePage />} />
          <Route
            path="/project/:projectId/season/:seasonId/episode/:episodeId"
            element={<EpisodeStudioPage />}
          />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </ToastProvider>
  );
};
