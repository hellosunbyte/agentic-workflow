import { useState } from 'react';
import { createBrowserRouter, createMemoryRouter, Navigate, RouterProvider } from 'react-router';
import type { RouteObject } from 'react-router';
import { AppLayout } from './layouts/AppLayout';
import { ProjectLayout } from './layouts/ProjectLayout';
import { CanvasPage } from './pages/Canvas';
import { DecisionsPage } from './pages/Decisions';
import { NewProjectPage } from './pages/NewProject';
import { GitHubAppsPage } from './pages/GitHubApps';
import { ProjectsPage } from './pages/Projects';
import { SettingsPage } from './pages/Settings';
import { StaffPage } from './pages/Staff';
import { ConnectionsPage } from './pages/Connections';
import { TasksPage } from './pages/Tasks';
import { ProjectSettingsPage } from './pages/ProjectSettings';
import { LiveProvider } from './lib/live';

export const routes: RouteObject[] = [
  {
    element: <AppLayout />,
    children: [
      { index: true, element: <Navigate to="/projects" replace /> },
      { path: 'projects', element: <ProjectsPage /> },
      { path: 'new', element: <NewProjectPage /> },
      { path: 'decisions', element: <DecisionsPage /> },
      { path: 'settings', element: <SettingsPage /> },
      { path: 'staff', element: <Navigate to="/staff/members" replace /> },
      { path: 'staff/members', element: <StaffPage /> },
      { path: 'staff/connections', element: <ConnectionsPage /> },
      { path: 'staff/github', element: <GitHubAppsPage /> },
      {
        path: 'projects/:projectId',
        element: <ProjectLayout />,
        children: [
          { index: true, element: <Navigate to="canvas" replace /> },
          { path: 'canvas', element: <CanvasPage /> },
          { path: 'tasks', element: <TasksPage /> },
          { path: 'decisions', element: <DecisionsPage /> },
          { path: 'settings', element: <ProjectSettingsPage /> },
        ],
      },
    ],
  },
];

export function App({ initialPath }: { initialPath?: string }) {
  const [router] = useState(() =>
    initialPath ? createMemoryRouter(routes, { initialEntries: [initialPath] }) : createBrowserRouter(routes),
  );
  return (
    <LiveProvider>
      <RouterProvider router={router} />
    </LiveProvider>
  );
}
